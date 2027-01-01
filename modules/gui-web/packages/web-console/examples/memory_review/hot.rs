//! CZ-M03。容量覆盖所有驻留记录、元数据、向量及长度前缀。长期原文和淘汰审计归 SQLite。
//! 按提交代次重建。单读临时工作区和 SQLite 页缓存单独计入进程占用。
use super::*;
use rusqlite::params;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Policy {
    Fifo,
    Value,
    WithoutTrust,
    WithoutAge,
    WithoutDensity,
    WithoutUniqueness,
}

const VECTOR_BYTES: usize = retrieval::DIM * 4;

struct Packed<'a> {
    item: &'a Record,
    json: Vec<u8>,
    score: f64,
    terms: [f64; 4],
}

impl Packed<'_> {
    fn size(&self) -> usize {
        4 + self.json.len() + VECTOR_BYTES
    }
}

fn rank(docs: &[Record], policy: Policy) -> Vec<Packed<'_>> {
    let mut counts = BTreeMap::new();
    for doc in docs {
        *counts.entry(&doc.text).or_insert(0usize) += 1;
    }
    let mut entries = Vec::new();
    for (order, doc) in docs.iter().enumerate() {
        let json = serde_json::to_vec(doc).expect("合成记录可序列化");
        let bytes = 4 + json.len() + VECTOR_BYTES;
        let distinct = doc
            .text
            .chars()
            .filter(|c| c.is_alphanumeric())
            .collect::<BTreeSet<_>>()
            .len();
        let density = (32.0 * distinct as f64 / bytes as f64).min(1.0);
        let trust = f64::from(doc.confidence());
        let age = NOW.saturating_sub(doc.created) as f64 / DAY as f64;
        let freshness = 0.5_f64.powf(age / 7.0);
        let uniqueness = 1.0 / counts[&doc.text] as f64;
        let terms = [trust, freshness, density, uniqueness];
        let score = match policy {
            Policy::Fifo => order as f64,
            Policy::Value => terms.iter().sum(),
            Policy::WithoutAge => trust + density + uniqueness,
            Policy::WithoutTrust => freshness + density + uniqueness,
            Policy::WithoutUniqueness => trust + freshness + density,
            Policy::WithoutDensity => trust + freshness + uniqueness,
        };
        entries.push(Packed {
            item: doc,
            json,
            score,
            terms,
        });
    }
    entries.sort_by(|a, b| {
        b.item
            .pinned()
            .cmp(&a.item.pinned())
            .then(b.score.total_cmp(&a.score))
            .then(a.item.id.cmp(&b.item.id))
    });
    entries
}

/// 在本地向量对照中复用旧 FIFO / 价值排序。增强档提高可靠代码历史和唯一长期事实权重。
pub(super) fn local_order(docs: &[Record], fifo: bool, protected: bool) -> Vec<usize> {
    let mut priority = rank(docs, if fifo { Policy::Fifo } else { Policy::Value });
    if protected {
        let score = |item: &Packed<'_>| {
            let [trust, freshness, density, unique] = item.terms;
            let stable = if item.item.source == "code" { 1.0 } else { 0.0 };
            2.0 * trust + 0.25 * freshness + density + 1.5 * unique + stable
        };
        priority.sort_by(|a, b| {
            b.item
                .pinned()
                .cmp(&a.item.pinned())
                .then(score(b).total_cmp(&score(a)))
                .then(a.item.id.cmp(&b.item.id))
        });
    }
    let index: BTreeMap<_, _> = docs.iter().enumerate().map(|(i, d)| (&d.id, i)).collect();
    priority
        .into_iter()
        .map(|row| index[&row.item.id])
        .collect()
}

struct Hot<'a> {
    db: &'a Connection,
    policy: Policy,
    bytes: Box<[u8]>,
    used: usize,
    epoch: Option<i64>,
    refetch: bool,
    loads: u64,
    accepted: usize,
    skipped: usize,
}

impl<'a> Hot<'a> {
    fn new(db: &'a Connection, cap: usize, policy: Policy) -> rusqlite::Result<Self> {
        db.execute_batch("
            CREATE TABLE IF NOT EXISTS cache_version(id INTEGER PRIMARY KEY CHECK(id=1),epoch INTEGER NOT NULL);
            INSERT OR IGNORE INTO cache_version VALUES(1,0);
            CREATE TRIGGER IF NOT EXISTS cache_added AFTER INSERT ON document BEGIN
                UPDATE cache_version SET epoch=epoch+1; END;
            CREATE TRIGGER IF NOT EXISTS cache_removed AFTER DELETE ON document BEGIN
                UPDATE cache_version SET epoch=epoch+1; END;
            CREATE TRIGGER IF NOT EXISTS cache_changed AFTER UPDATE ON document BEGIN
                UPDATE cache_version SET epoch=epoch+1; END;
            CREATE TRIGGER IF NOT EXISTS vector_obsolete AFTER UPDATE OF body ON document
                WHEN json_extract(OLD.body,'$.text') IS NOT json_extract(NEW.body,'$.text')
                BEGIN UPDATE document SET vector=NULL WHERE id=NEW.id; END;
            CREATE TABLE IF NOT EXISTS evictions(epoch INTEGER,policy TEXT,capacity INTEGER,id TEXT,
                bytes INTEGER,score REAL,trust REAL,freshness REAL,density REAL,uniqueness REAL,reason TEXT);
        ")?;
        Ok(Self {
            db,
            policy,
            bytes: vec![0; cap].into_boxed_slice(),
            used: 0,
            epoch: None,
            refetch: false,
            loads: 0,
            accepted: 0,
            skipped: 0,
        })
    }

    fn rebuild(&mut self, db: &Connection, epoch: i64) -> rusqlite::Result<()> {
        self.epoch = None;
        self.bytes.fill(0);
        self.used = 0;
        self.accepted = 0;
        self.skipped = 0;
        self.refetch = false;
        let docs = fixture::read(db, true)?;
        let mut audit =
            db.prepare_cached("INSERT INTO evictions VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)")?;
        for row in rank(&docs, self.policy) {
            if row.size() > self.bytes.len() - self.used {
                self.skipped += 1;
                self.refetch |= row.item.pinned();
                let [trust, freshness, density, unique] = row.terms;
                let reason = if row.item.pinned() {
                    "protected_refetch"
                } else if row.size() > self.bytes.len() {
                    "oversize"
                } else {
                    "capacity"
                };
                audit.execute(params![
                    epoch,
                    json!(self.policy).as_str(),
                    self.bytes.len(),
                    row.item.id,
                    row.size(),
                    row.score,
                    trust,
                    freshness,
                    density,
                    unique,
                    reason
                ])?;
                continue;
            }
            let body = self.used + 4;
            let vec_start = body + row.json.len();
            let end = vec_start + VECTOR_BYTES;
            self.bytes[self.used..body].copy_from_slice(&(row.json.len() as u32).to_le_bytes());
            self.bytes[body..vec_start].copy_from_slice(&row.json);
            self.bytes[vec_start..end].copy_from_slice(&runtime::encode_vector(&row.item.vector));
            self.used = end;
            self.accepted += 1;
        }
        Ok(())
    }

    fn unpack(&self) -> Option<Vec<Record>> {
        let mut raw = &self.bytes[..self.used];
        let mut items = Vec::with_capacity(self.accepted);
        while !raw.is_empty() {
            let size = u32::from_le_bytes(raw.get(..4)?.try_into().ok()?) as usize;
            let offset = 4usize.checked_add(size)?;
            let end = offset.checked_add(VECTOR_BYTES)?;
            let mut doc: Record = serde_json::from_slice(raw.get(4..offset)?).ok()?;
            if !doc.eligible() {
                return None;
            }
            doc.vector = runtime::decode_vector(raw.get(offset..end)?);
            items.push(doc);
            raw = &raw[end..];
        }
        (items.len() == self.accepted).then_some(items)
    }

    fn read(&mut self) -> rusqlite::Result<Vec<Record>> {
        let db = self.db;
        let tx = db.unchecked_transaction()?;
        let epoch = tx.query_row("SELECT epoch FROM cache_version WHERE id=1", [], |r| {
            r.get(0)
        })?;
        let mut hot = if self.epoch == Some(epoch) {
            self.unpack()
        } else {
            None
        };
        let refresh = hot.is_none();
        if refresh {
            self.rebuild(&tx, epoch)?;
            hot = self.unpack();
        }
        let rows = if self.refetch || hot.is_none() {
            fixture::read(&tx, true)?
        } else {
            hot.unwrap_or_default()
        };
        tx.commit()?;
        if refresh {
            self.epoch = Some(epoch);
            self.loads += 1;
        }
        Ok(rows)
    }
}

type AnyResult<T> = Result<T, Box<dyn std::error::Error>>;

fn fingerprint(hot: &Hot<'_>) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(&hot.bytes[..hot.used]))
}

// 重启进程只读打开磁盘原件，在内存备份上重建并审计。不能依赖上一进程的热数据。
pub fn verify_reopen(path: &std::path::Path, capacity: usize) -> AnyResult<()> {
    let src = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut db = Connection::open_in_memory()?;
    {
        let copy = rusqlite::backup::Backup::new(&src, &mut db)?;
        if !matches!(copy.step(-1)?, rusqlite::backup::StepResult::Done) {
            return Err("临时库复制未完成".into());
        }
    }
    let mut hot = Hot::new(&db, capacity, Policy::Value)?;
    assert!(hot.read()?.iter().any(|d| d.id == "approval"));
    print!("{}", fingerprint(&hot));
    Ok(())
}

pub fn run(db: &Connection, path: &std::path::Path, capacity: usize) -> AnyResult<()> {
    for policy in [
        Policy::Fifo,
        Policy::Value,
        Policy::WithoutTrust,
        Policy::WithoutAge,
        Policy::WithoutDensity,
        Policy::WithoutUniqueness,
    ] {
        let begin = Instant::now();
        let mut hot = Hot::new(db, capacity, policy)?;
        hot.read()?;
        let cold = begin.elapsed().as_micros();
        let checksum = fingerprint(&hot);
        let mut restart = None;
        if policy == Policy::Value {
            let child = std::process::Command::new(std::env::current_exe()?)
                .arg("--verify-restart")
                .arg(path)
                .arg((capacity / 1024).to_string())
                .output()?;
            if !child.status.success() || child.stdout != checksum.as_bytes() {
                return Err("重启进程未能从持久层复原".into());
            }
            restart = Some(true);
        }
        let audit_count: i64 = db.query_row(
            "SELECT count(*) FROM evictions WHERE policy=?1 AND capacity=?2",
            params![json!(policy).as_str(), capacity],
            |r| r.get(0),
        )?;
        assert_eq!(hot.skipped as i64, audit_count);
        for (split, cases) in [
            ("dev", fixture::cases()),
            ("validation", fixture::validation()),
        ] {
            let mut output = score(Method::Small, RUNS, &cases, || hot.read())?;
            assert_eq!(hot.loads, 1);
            assert_eq!(fingerprint(&hot), checksum);
            output["split"] = json!(split);
            output["cache"] = json!({"policy":policy,"capacity_bytes":capacity,"used_bytes":hot.used,
                "control_bytes":std::mem::size_of_val(&hot),"kept":hot.accepted,"audit_count":audit_count,
                "cold_us":cold,"restart_verified":restart,"refetch":hot.refetch});
            println!("{}", output);
        }
    }
    add_distinct_rows(db)?;
    let (mut probe, unbounded) = pressure(db, capacity, RUNS)?;
    probe["unbounded_hits"] = unbounded["hits"].clone();
    println!("{}", probe);
    Ok(())
}

// 反例负载。压入一批新近、可信、每条都不同的记录，暴露仅靠重复笔记测不出的容量损失。
fn add_distinct_rows(db: &Connection) -> rusqlite::Result<()> {
    let tx = db.unchecked_transaction()?;
    for i in 0..240 {
        let mut doc = fixture::make(
            &format!("shift-{i}"),
            &format!("dispatch.{i}"),
            &format!("用户确认第 {i} 个货架的物料检验已经完成，等待分拣运送到下游库区。"),
            "user",
        );
        doc.created = NOW - 10;
        tx.execute(
            "INSERT INTO document(id,body,vector) VALUES(?1,?2,?3)",
            params![
                doc.id,
                json!(doc).to_string(),
                runtime::encode_vector(&retrieval::embed(&doc.text))
            ],
        )?;
    }
    tx.commit()
}

fn pressure(db: &Connection, capacity: usize, runs: usize) -> rusqlite::Result<(Value, Value)> {
    let mut hot = Hot::new(db, capacity, Policy::Value)?;
    let cases = fixture::validation();
    let unbounded = evaluate(db, Method::Small, runs, &cases)?;
    let start = Instant::now();
    hot.read()?;
    let cold = start.elapsed().as_micros();
    let mut output = score(Method::Small, runs, &cases, || hot.read())?;
    let disk = (hot.skipped > 0 && !hot.refetch).then_some(db);
    let fallback = score_with_fallback(Method::Small, runs, &cases, || hot.read(), disk)?;
    output["unbounded_to_prompt"] = unbounded["to_prompt"].clone();
    output["fallback"] = fallback;
    output["split"] = json!("pressure");
    output["cache"] = json!({"policy":"value","capacity_bytes":capacity,"used_bytes":hot.used,
        "control_bytes":std::mem::size_of_val(&hot),"kept":hot.accepted,"audit_count":hot.skipped,
        "cold_us":cold,"refetch":hot.refetch});
    Ok((output, unbounded))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn db() -> Connection {
        let mut db = Connection::open_in_memory().unwrap();
        fixture::prepare(&mut db).unwrap();
        db
    }

    #[test]
    fn distinct_recent_rows_expose_capacity_losses_without_deleting_old_material() {
        let db = db();
        add_distinct_rows(&db).unwrap();
        let (small, full) = pressure(&db, 128 * 1024, 1).unwrap();
        let (large, full_after) = pressure(&db, 512 * 1024, 1).unwrap();
        assert_eq!(full["cases"], full_after["cases"]);
        assert_eq!(large["hits"], full["hits"]);
        assert_eq!(small["fallback"]["hits"], full["hits"]);
        assert_eq!(small["fallback"]["wrong"], full["wrong"]);
        assert!(small["fallback"]["cold_reads"].as_u64().unwrap() > 0);
        assert_eq!(large["fallback"]["cold_reads"], 0);
        assert!(small["cache"]["audit_count"].as_u64().unwrap() > 0);
        assert!(small["hits"].as_u64().unwrap() <= large["hits"].as_u64().unwrap());
        assert!(small["cases"]
            .as_array()
            .unwrap()
            .iter()
            .all(|case| case["selected"]
                .as_array()
                .unwrap()
                .contains(&json!("approval"))));
    }

    #[test]
    fn both_capacities_account_for_all_resident_bytes_and_all_evictions() {
        let db = db();
        let count = fixture::read(&db, true).unwrap().len();
        for cap in [128 * 1024, 512 * 1024] {
            for policy in [
                Policy::Fifo,
                Policy::Value,
                Policy::WithoutTrust,
                Policy::WithoutDensity,
                Policy::WithoutAge,
                Policy::WithoutUniqueness,
            ] {
                let mut hot = Hot::new(&db, cap, policy).unwrap();
                let docs = hot.read().unwrap();
                let accounted: usize = docs
                    .iter()
                    .map(|d| 4 + serde_json::to_vec(d).unwrap().len() + VECTOR_BYTES)
                    .sum();
                assert_eq!(accounted, hot.used);
                assert!(hot.used <= cap);
                assert_eq!(docs.len() + hot.skipped, count);
                assert_eq!(hot.skipped == 0, cap == 512 * 1024);
                assert!(docs.iter().any(|d| d.id == "approval"));
                assert_eq!(hot.read().unwrap().len(), docs.len());
                assert_eq!(hot.loads, 1);
                let audit:usize=db.query_row("SELECT COUNT(*) FROM evictions
                    WHERE capacity=?1 AND policy=?2 AND reason='capacity' AND bytes>0 AND uniqueness>0",
                    params![cap,json!(policy).as_str()],|r|r.get(0)).unwrap();
                assert_eq!(audit, hot.skipped);
                assert_eq!(fixture::read(&db, true).unwrap().len(), count);
            }
        }
    }

    #[test]
    fn transaction_visibility_invalidation_and_reopen_follow_durable_records() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("one.sqlite3");
        {
            let mut connection = Connection::open(&path).unwrap();
            fixture::prepare(&mut connection).unwrap();
            let writer = Connection::open(&path).unwrap();
            let mut cache = Hot::new(&connection, 512 * 1024, Policy::Value).unwrap();
            assert!(cache.read().unwrap().iter().any(|d| d.id == "port"));
            writer
                .execute_batch("BEGIN;DELETE FROM document WHERE id='port';ROLLBACK;")
                .unwrap();
            assert!(cache.read().unwrap().iter().any(|d| d.id == "port"));
            assert_eq!(cache.loads, 1);
            writer
                .execute_batch(
                    "BEGIN;
                UPDATE document SET body=json_set(body,'$.state','revoked') WHERE id='port';
                UPDATE document SET body=json_set(body,'$.text','new location') WHERE id='atlas';
                DELETE FROM document WHERE id='cache';COMMIT;",
                )
                .unwrap();
            let after = cache.read().unwrap();
            assert!(after.iter().all(|r| r.id != "port" && r.id != "cache"));
            assert_eq!(
                after.iter().find(|r| r.id == "atlas").unwrap().vector,
                retrieval::embed("new location")
            );
            assert_eq!(cache.loads, 2);
        }
        let reopened = Connection::open(path).unwrap();
        let mut fresh = Hot::new(&reopened, 512 * 1024, Policy::Value).unwrap();
        assert!(!fresh
            .read()
            .unwrap()
            .iter()
            .any(|r| r.id == "port" || r.id == "cache"));
        let independent = db();
        let mut other = Hot::new(&independent, 512 * 1024, Policy::Value).unwrap();
        assert!(other.read().unwrap().iter().any(|r| r.id == "port"));
    }

    #[test]
    fn tiny_capacity_preserves_the_rule_in_sqlite_and_records_fallback() {
        let db = db();
        let mut hot = Hot::new(&db, 32, Policy::Value).unwrap();
        assert!(hot.read().unwrap().iter().any(|r| r.id == "approval"));
        assert_eq!(hot.used, 0);
        assert!(hot.refetch);
        let reason: String = db
            .query_row(
                "SELECT reason FROM evictions WHERE id='approval'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(reason, "protected_refetch");
        db.execute_batch(
            "UPDATE document SET body=json_set(body,'$.state','revoked') WHERE id='approval'",
        )
        .unwrap();
        assert!(!hot.read().unwrap().iter().any(|r| r.id == "approval"));
    }

    #[test]
    fn failed_audit_or_truncated_slots_cannot_publish_a_partial_snapshot() {
        let db = db();
        let mut hot = Hot::new(&db, 128 * 1024, Policy::Value).unwrap();
        let size = hot.read().unwrap().len();
        hot.bytes[..4].fill(255);
        assert_eq!(hot.read().unwrap().len(), size);
        assert_eq!(hot.loads, 2);
        db.execute_batch("UPDATE document SET body=json_set(body,'$.state','revoked') WHERE id='approval';
            CREATE TRIGGER deny_audit BEFORE INSERT ON evictions BEGIN SELECT RAISE(ABORT,'stop'); END;").unwrap();
        assert!(hot.read().is_err());
        assert!(hot.epoch.is_none());
        db.execute_batch("DROP TRIGGER deny_audit;").unwrap();
        assert!(!hot.read().unwrap().iter().any(|d| d.id == "approval"));
    }

    #[test]
    fn ranking_combines_density_trust_age_and_duplicates_without_access_frequency() {
        let mut older = fixture::make("old", "x", "same record", "summary");
        older.created = NOW - 30 * DAY;
        let recent = fixture::make("recent", "y", "same record", "user");
        let mut unique = recent.clone();
        unique.id = "unique".into();
        unique.text = "other record".into();
        let docs = vec![older, recent, unique];
        let value = rank(&docs, Policy::Value);
        assert_eq!(value[0].item.id, "unique");
        assert_eq!(value[2].item.id, "old");
        assert!(value[1].terms[0] > value[2].terms[0] && value[1].terms[1] > value[2].terms[1]);
        assert!(value[0].terms[3] > value[1].terms[3]);
        for option in [
            Policy::WithoutTrust,
            Policy::WithoutAge,
            Policy::WithoutDensity,
            Policy::WithoutUniqueness,
        ] {
            let trial = rank(&docs, option);
            assert!(
                trial.iter().map(|p| p.score).sum::<f64>()
                    < value.iter().map(|p| p.score).sum::<f64>()
            );
        }
    }
}
