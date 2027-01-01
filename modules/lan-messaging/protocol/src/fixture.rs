//! 两种传输使用同一批有序标识和合成正文。只由隔离探针调用。
use super::*;
use std::collections::BTreeSet;

pub const ROOM: &str = "bench";
pub const COUNT: usize = 1000;
pub const PHASES: [(usize, usize); 3] = [(0, 400), (400, 800), (800, 1000)];

pub fn sample(device: &str, i: usize) -> Event {
    Event {
        version: 1,
        event_id: format!("m-{i:04}"),
        room: ROOM.into(),
        device: device.into(),
        author: if i.is_multiple_of(2) { "alice" } else { "bob" }.into(),
        author_seq: (i / 2 + 1) as i64,
        epoch: 1,
        kind: Kind::Normal,
        recipients: Vec::new(),
        reply_to: None,
        text: format!("合成局域网消息 {i:04} · LAN / 🐼"),
        created_ms: 1_800_000_000_000 + i as i64,
        delegation: None,
    }
}

/// 同样的 20% 重发，10% 首次投递遗漏，最后补足缺口。只改变应用层输入调度。
pub fn schedule(phase: usize, seed: u32) -> Vec<usize> {
    let (a, b) = PHASES[phase];
    let mut order = (a..b).collect::<Vec<_>>();
    order.sort_by_cached_key(|i| digest(format!("{seed}-{i}")));
    let mut out = Vec::new();
    let mut late = Vec::new();
    for (j, i) in order.into_iter().enumerate() {
        if j % 10 == 0 {
            late.push(i);
            continue;
        }
        out.push(i);
        if j % 5 == 1 {
            out.push(i)
        }
    }
    out.extend(late);
    out
}

pub fn verify_history(view: &Replica, keys: [&str; 2]) -> Result<String> {
    let rows = view.history(ROOM, COUNT + 1)?;
    if rows.len() != COUNT {
        return Err(Error::Missing);
    }
    let mut ids = BTreeSet::new();
    for row in rows {
        let i = row
            .event_id
            .strip_prefix("m-")
            .and_then(|s| s.parse::<usize>().ok())
            .ok_or(Error::Invalid)?;
        if i >= COUNT || row != sample(keys[i % 2], i) || !ids.insert(row.event_id) {
            return Err(Error::Conflict);
        }
    }
    Ok(digest(serde_json::to_vec(&ids)?))
}

pub fn timings(values: &mut [u128]) -> serde_json::Value {
    values.sort_unstable();
    if values.is_empty() {
        return serde_json::Value::Null;
    }
    let q = |p: usize| values[(p * values.len()).div_ceil(100) - 1];
    serde_json::json!({"n":values.len(),"p50_us":q(50),"p95_us":q(95)})
}
