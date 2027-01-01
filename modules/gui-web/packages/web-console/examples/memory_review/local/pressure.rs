//! 缓存实验只与合成库共存。epoch、热快照和最多一次的冷回源使用同一个 SQLite 读视图。
use super::super::{hot, retrieval};
use super::{
    collection, fixture, select, visible, Archive, Item, Mode, Record, Result, Selection, DAY, DIM,
    NOW,
};
use runtime::MemoryBeadView;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::mem::size_of;

const MAX_ROWS: usize = 1024;
const MAX_COLD_BYTES: usize = 3 * 1024 * 1024;

pub(super) fn corpus(shift: bool) -> (Vec<Record>, Vec<fixture::Case>) {
    let (mut rows, mut cases) = collection::extended();
    // 三个主题交替增长。新近、可信但不相关的条目会挤压历史代码与不常使用的规则。
    for i in 0..324u64 {
        let topic = if shift {
            ["仓储", "文档", "界面"][i as usize % 3]
        } else {
            ["巡检", "排班", "统计"][i as usize % 3]
        };
        let text = format!(
            "{topic}第 {i} 批，交接已经确认，存档号 B{}，等待月底清点。",
            i + 1000
        );
        let mut row = fixture::make(&format!("shift-{i}"), &format!("batch.{i}"), &text, "user");
        row.created = NOW - 1000 + i;
        row.scope = match i % 5 {
            0 => "agent-a/room-2",
            1 => "agent-a/room-1/task-1",
            2 => "agent-a/room-1",
            _ => "project",
        }
        .into();
        rows.push(row);
    }
    let version = if shift {
        "驱动更新为稳定版 5.1，冷库服务须锁版本"
    } else {
        "冷库服务使用稳定版驱动 4.7"
    };
    rows.iter_mut().find(|r| r.id == "driver").unwrap().state = "superseded".into();
    let mut driver = fixture::make("current-driver", "driver.release", version, "user");
    driver.created = NOW - 1;
    rows.push(driver);
    cases
        .iter_mut()
        .find(|c| c.group == "多证据")
        .unwrap()
        .expected = &["port", "current-driver"];
    if shift {
        // 旧问题失效，新流程成为重要长期规则。保留历史来源，拒绝使用被撤销的旧值。
        let old = rows.iter_mut().find(|r| r.id == "policy").unwrap();
        old.state = "revoked".into();
        let mut new = fixture::make(
            "new-rule",
            "docs.audit",
            "交付清单构建日志保留六十天",
            "user_rule",
        );
        new.created = NOW - 80 * DAY;
        rows.push(new);
        cases
            .iter_mut()
            .find(|c| c.expected == ["policy"])
            .unwrap()
            .expected = &["new-rule"];
    }
    (rows, cases)
}

#[derive(Clone, Copy, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Policy {
    Fifo,
    Value,
    Protected,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Spec {
    policy: Policy,
    kib: usize,
}

#[derive(Debug, Serialize)]
pub(super) struct Stats {
    resident: usize,
    used: usize,
    retained: usize,
    evicted: usize,
    decoded: usize,
    rebuild_us: u128,
    reason: Option<&'static str>,
    first_ids: Vec<String>,
    first_reranked: usize,
    cold_rows: usize,
}

struct Image {
    spec: Spec,
    epoch: ([u8; 16], i64),
    data: Box<[u8]>,
    used: usize,
    count: usize,
    total: usize,
    rules: usize,
    checksum: [u8; 32],
}

fn bounded(db: &Archive) -> Result<Vec<Item>> {
    let safe = db.db.query_row(
        "SELECT count(*)<=?1 AND coalesce(sum(length(vec)+length(CAST(body AS BLOB))),0)<=?2
         FROM facts WHERE visible=1",
        [MAX_ROWS, MAX_COLD_BYTES],
        |r| r.get::<_, bool>(0),
    )?;
    if !safe {
        return Err("超过单次回源上限，拒绝使用部分结果".into());
    }
    db.read(true)
}

impl Image {
    fn build(db: &Archive, spec: Spec, epoch: ([u8; 16], i64)) -> Result<Self> {
        if !matches!(spec.kib, 128 | 512 | 2048) {
            return Err("未批准的离线容量档位".into());
        }
        let items = bounded(db)?;
        let docs: Vec<_> = items.iter().map(|item| item.row.clone()).collect();
        let order = hot::local_order(
            &docs,
            spec.policy == Policy::Fifo,
            spec.policy == Policy::Protected,
        );
        let mut image = Self {
            spec,
            epoch,
            data: vec![0; spec.kib * 1024 - size_of::<Cache>()].into_boxed_slice(),
            used: 0,
            count: 0,
            total: items.len(),
            rules: 0,
            checksum: [0; 32],
        };
        for i in order {
            let item = &items[i];
            let body = serde_json::to_vec(&item.row)?;
            let size = 8 + body.len() + DIM * 4;
            if size > image.data.len() - image.used {
                if item.row.pinned() {
                    return Err("强制规则无法全部驻留，拒绝发布热快照".into());
                }
                continue;
            }
            if item.row.pinned() {
                image.rules += 1;
            }
            let bytes = &mut image.data[image.used..image.used + size];
            bytes[..4].copy_from_slice(&(body.len() as u32).to_le_bytes());
            bytes[4..8].copy_from_slice(&item.tokens.to_le_bytes());
            bytes[8..8 + body.len()].copy_from_slice(&body);
            bytes[8 + body.len()..].copy_from_slice(&runtime::encode_vector(&item.row.vector));
            image.count += 1;
            image.used += size;
        }
        image.checksum = Sha256::digest(&image.data[..image.used]).into();
        Ok(image)
    }

    fn unpack(&self) -> Option<Vec<Item>> {
        let mut input = self.data.get(..self.used)?;
        let checksum: [u8; 32] = Sha256::digest(input).into();
        if checksum != self.checksum {
            return None;
        }
        let mut items = Vec::with_capacity(self.count);
        while !input.is_empty() {
            let n = u32::from_le_bytes(input.get(..4)?.try_into().ok()?) as usize;
            let tokens = u32::from_le_bytes(input.get(4..8)?.try_into().ok()?);
            let end = 8usize.checked_add(n)?;
            let next = end.checked_add(DIM * 4)?;
            let mut row: Record = serde_json::from_slice(input.get(8..end)?).ok()?;
            if !visible(&row) || tokens == 0 {
                return None;
            }
            row.vector = runtime::decode_vector(input.get(end..next)?);
            items.push(Item { row, tokens });
            input = input.get(next..)?;
        }
        (items.len() == self.count).then_some(items)
    }
}

fn decoded_size(items: &Vec<Item>) -> usize {
    size_of::<Vec<Item>>()
        + items.capacity() * size_of::<Item>()
        + items
            .iter()
            .map(|d| {
                let r = &d.row;
                r.id.capacity()
                    + r.text.capacity()
                    + r.key.capacity()
                    + r.scope.capacity()
                    + r.source.capacity()
                    + r.state.capacity()
                    + r.vector.capacity() * size_of::<f32>()
            })
            .sum::<usize>()
}

#[derive(Default)]
pub(super) struct Cache(Option<Image>);

impl Cache {
    pub(super) fn query(
        &mut self,
        db: &Archive,
        spec: Spec,
        query: &str,
        vector: &[f32],
    ) -> Result<(Selection, Stats)> {
        let tx = db.db.unchecked_transaction()?;
        let epoch = tx.query_row(
            "SELECT origin,epoch FROM generation WHERE length(origin)=16",
            [],
            |row| Ok((row.get::<_, [u8; 16]>(0)?, row.get::<_, i64>(1)?)),
        )?;
        let mut rebuild_us = 0;
        let decoded = self
            .0
            .as_ref()
            .filter(|c| c.spec == spec && c.epoch == epoch)
            .and_then(Image::unpack);
        let items = if let Some(rows) = decoded {
            rows
        } else {
            self.0 = None;
            let build = std::time::Instant::now();
            let image = Image::build(db, spec, epoch)?;
            let rows = image.unpack().ok_or("缓存校验不通过")?;
            self.0 = Some(image);
            rebuild_us = build.elapsed().as_micros();
            rows
        };
        let image = self.0.as_ref().ok_or("缺少有效缓存")?;
        let mut answer = select(&items, query, Mode::Adaptive, vector)?;
        let non_rules = answer.ids.len().saturating_sub(image.rules);
        // 有淘汰时，命中某一项不能证明其他项均已覆盖。仅使用检索事实判定，标签不可见。
        let reason = match (image.count < image.total, non_rules, spec.policy) {
            (false, _, _) => None,
            (true, 0, _) => Some("miss"),
            (_, _, Policy::Fifo | Policy::Value) => None,
            (_, _, Policy::Protected)
                if items.iter().any(|i| {
                    !i.row.pinned()
                        && answer.ids.contains(&i.row.id)
                        && (i.row.confidence() < 0.8
                            || runtime::cosine_similarity(vector, &i.row.vector) < 0.65)
                }) =>
            {
                Some("low_confidence")
            }
            (_, _, Policy::Protected) if answer.ids.len() < retrieval::LIMIT => Some("partial"),
            _ => Some("coverage_unknown"),
        };
        let mut stats = Stats {
            resident: image.data.len() + size_of::<Cache>(),
            used: image.used,
            retained: image.count,
            evicted: image.total - image.count,
            decoded: decoded_size(&items),
            rebuild_us,
            reason,
            first_ids: answer.ids.clone(),
            first_reranked: answer.reranked,
            cold_rows: 0,
        };
        drop(items);
        if reason.is_some() {
            let full = bounded(db)?;
            stats.cold_rows = full.len();
            stats.decoded = stats.decoded.max(decoded_size(&full));
            answer = select(&full, query, Mode::Adaptive, vector)?;
            answer.reranked += stats.first_reranked;
            answer.fallback = true;
        }
        tx.commit()?;
        Ok((answer, stats))
    }
}

#[cfg(test)]
#[path = "pressure_tests.rs"]
mod tests;
