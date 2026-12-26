//! 在普通进程中运行实际读缓存和记忆索引。只使用临时库与合成记录，不启动模型或后端。
//! cargo run -p coolzhu-web-console --example session_cache_baseline --offline
#![cfg(not(test))]

#[allow(dead_code)]
#[path = "../src/memory_index_store.rs"]
mod memory_index_store;
#[path = "../src/session_snapshots.rs"]
mod session_snapshots;

use rusqlite::{params, Connection};
use std::{cell::Cell, path::Path, time::Instant};

// 房间缓存仅依赖消息标识和排序字段。合成负载用于验证覆盖和测量复制开销。
#[derive(Clone, PartialEq, Debug)]
struct PersistedChatMessage {
    id: String,
    created_at: u64,
    content: String,
}

fn open_session_connection(path: &Path) -> rusqlite::Result<Connection> {
    Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
}

fn unix_timestamp_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

fn read_room(db: &Path, room: &str, reads: &Cell<usize>) -> Vec<PersistedChatMessage> {
    session_snapshots::room_messages(db, room, || {
        reads.set(reads.get() + 1);
        let connection = open_session_connection(db)?;
        let mut stmt = connection.prepare(
            "SELECT id,created_at,content FROM messages WHERE room=?1 ORDER BY created_at,id",
        )?;
        let rows = stmt.query_map([room], |row| {
            Ok(PersistedChatMessage {
                id: row.get(0)?,
                created_at: row.get(1)?,
                content: row.get(2)?,
            })
        })?;
        rows.collect()
    })
    .unwrap()
}

fn setup(path: &Path, count: usize) -> rusqlite::Result<Connection> {
    let mut connection = Connection::open(path)?;
    connection.execute_batch(
        "CREATE TABLE messages(room TEXT,id TEXT,created_at INTEGER,content TEXT, PRIMARY KEY(room,id));
         CREATE TABLE memory_vectors(session_id TEXT,bead_id TEXT,model_id TEXT,dim INTEGER,vec BLOB,created_at INTEGER, PRIMARY KEY(session_id,bead_id));
         CREATE TABLE memory_meta(session_id TEXT,bead_id TEXT,entity_key TEXT,status TEXT,updated_at INTEGER, PRIMARY KEY(session_id,bead_id));"
    )?;
    let tx = connection.transaction()?;
    for i in 0..count {
        tx.execute(
            "INSERT INTO messages VALUES ('room',?1,?2,?3)",
            params![i.to_string(), i, "a".repeat(128)],
        )?;
    }
    tx.commit()?;
    Ok(connection)
}

fn verify_memory(db: &Path, other: &Path) -> rusqlite::Result<()> {
    use memory_index_store::*;
    // 冷写不能用一批增量覆盖未知的磁盘快照。
    save_memory_vectors(db, "s", "model-a", &[("one".into(), vec![1.0])])?;
    save_memory_vectors(db, "s", "model-a", &[("two".into(), vec![2.0])])?;
    assert_eq!(load_memory_vectors(db, "s", "model-a").len(), 2);
    assert_eq!(
        session_snapshots::memory_vectors(db, "s", "model-a", || panic!("缺少向量热命中"))?.len(),
        2
    );
    assert!(load_memory_vectors(db, "other", "model-a").is_empty());
    assert!(load_memory_vectors(other, "s", "model-a").is_empty());
    assert!(load_memory_vectors(db, "s", "model-b").is_empty());
    save_memory_vectors(db, "s", "model-b", &[("two".into(), vec![3.0])])?;
    assert_eq!(load_memory_vectors(db, "s", "model-b")["two"], vec![3.0]);
    assert_eq!(load_memory_vectors(db, "s", "model-a").len(), 1);

    let mut connection = open_session_connection(db)?;
    connection.execute_batch(
        "CREATE TRIGGER deny_bad BEFORE INSERT ON memory_vectors WHEN NEW.bead_id='bad'
        BEGIN SELECT RAISE(ABORT,'stop'); END;",
    )?;
    assert!(save_memory_vectors(
        db,
        "s",
        "model-a",
        &[("one".into(), vec![8.0]), ("bad".into(), vec![9.0])]
    )
    .is_err());
    assert_eq!(load_memory_vectors(db, "s", "model-a")["one"], vec![1.0]);
    assert!(load_superseded_bead_ids(db, "s").is_empty());
    let tx = connection.transaction()?;
    mark_beads_superseded(&tx, "s", &["one".into()])?;
    tx.commit()?;
    session_snapshots::invalidate_superseded(db, "s");
    assert!(load_superseded_bead_ids(db, "s").contains("one"));
    assert!(
        session_snapshots::superseded_ids(db, "s", || panic!("缺少替代标记热命中"))?
            .contains("one")
    );
    assert!(load_superseded_bead_ids(other, "s").is_empty());
    assert!(load_superseded_bead_ids(db, "other").is_empty());
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if let Some(db) = std::env::args_os().nth(1) {
        let db = Path::new(&db);
        let reads = Cell::new(0);
        assert_eq!(read_room(db, "room", &reads)[0].content, "updated");
        assert_eq!(reads.get(), 1);
        assert_eq!(
            memory_index_store::load_memory_vectors(db, "s", "model-a")["one"],
            vec![1.0]
        );
        assert!(memory_index_store::load_superseded_bead_ids(db, "s").contains("one"));
        return Ok(());
    }
    for count in [100, 1_000, 5_000] {
        measure_room(count)?;
    }
    Ok(())
}

fn measure_room(count: usize) -> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    let db = root.path().join("cache.db");
    let other = root.path().join("other.db");
    let reads = Cell::new(0);
    let connection = setup(&db, count)?;
    drop(setup(&other, 1)?);
    let cold = read_room(&db, "room", &reads);
    assert_eq!(cold.len(), count);
    assert_eq!(read_room(&db, "room", &reads), cold);
    assert_eq!(reads.get(), 1);
    assert_eq!(read_room(&other, "room", &reads).len(), 1);
    assert!(read_room(&db, "other", &reads).is_empty());
    let mut updated = cold[0].clone();
    updated.content = "updated".into();
    connection.execute(
        "UPDATE messages SET content=?1 WHERE room='room' AND id=?2",
        params![updated.content, updated.id],
    )?;
    session_snapshots::room_messages_upsert_cached(&db, "room", vec![updated.clone()]);
    let expected = read_room(&db, "room", &reads);
    assert_eq!(expected[0], updated);
    assert_eq!(reads.get(), 3);
    verify_memory(&db, &other)?;

    // 仅估算一份合成返回值已预留的堆空间，不包括分配器开销、缓存索引和进程其他内存。
    let heap_bytes = expected.capacity() * std::mem::size_of::<PersistedChatMessage>()
        + expected
            .iter()
            .map(|m| m.id.capacity() + m.content.capacity())
            .sum::<usize>();
    let mut metrics = serde_json::json!({"rows":count, "samples":100,
        "result_heap_capacity_bytes":heap_bytes,
        "payload_bytes":expected.iter().map(|m|m.content.len()).sum::<usize>()});
    for (label, cold_read) in [("cold", true), ("warm", false)] {
        let before = reads.get();
        let mut times = Vec::new();
        for _ in 0..100 {
            if cold_read {
                session_snapshots::room_messages_invalidate(&db, "room");
            }
            let start = Instant::now();
            let result = read_room(&db, "room", &reads);
            times.push(start.elapsed().as_nanos() as u64);
            assert_eq!(result, expected);
        }
        times.sort_unstable();
        let loads = reads.get() - before;
        assert_eq!(loads, if cold_read { 100 } else { 0 });
        metrics[label] =
            serde_json::json!({"p50_us":times[49]/1000,"p95_us":times[94]/1000,"sql_reads":loads});
    }
    session_snapshots::room_messages_invalidate_all(&db);
    let _ = read_room(&other, "room", &reads);
    assert_eq!(reads.get(), 103);
    session_snapshots::room_messages_invalidate_everywhere();
    let _ = read_room(&other, "room", &reads);
    assert_eq!(reads.get(), 104);
    let status = std::process::Command::new(std::env::current_exe()?)
        .arg(&db)
        .status()?;
    assert!(status.success());
    metrics["restart_verified"] = true.into();
    println!("{metrics}");
    Ok(())
}
