use super::*;
use rusqlite::{params, Connection};
use std::path::Path;
const SPEC: Spec = Spec {
    policy: Policy::Protected,
    kib: 128,
};

fn vector(id: usize) -> Vec<f32> {
    let mut v = vec![0.; DIM];
    v[id] = 1.;
    v
}

fn archive(path: &Path, tag: &str) -> Archive {
    let mut docs = vec![fixture::make(
        "rule",
        "release",
        "发布须单独审批",
        "user_rule",
    )];
    for i in 0..120 {
        docs.push(fixture::make(
            &format!("other-{i}"),
            &format!("batch.{i}"),
            &format!("日常记录 {i}"),
            "user",
        ));
    }
    let mut old = fixture::make("second", "backup", "备份 归档", "summary");
    old.created = NOW - 40 * DAY;
    docs.push(old);
    docs.push(fixture::make(tag, "restore", "恢复 演练", "code"));
    let mut db = Archive::create(path, &docs).unwrap();
    let embeddings = docs
        .iter()
        .map(|r| {
            let v = if r.id == "second" || r.id == tag {
                vector(0)
            } else {
                vector(1)
            };
            super::super::Embedding {
                id: r.id.clone(),
                tokens: 10,
                vector: super::super::STANDARD.encode(runtime::encode_vector(&v)),
            }
        })
        .collect();
    db.index(embeddings).unwrap();
    db
}

use base64::Engine;

#[test]
fn nonempty_partial_hit_is_rechecked_once_against_the_same_snapshot() {
    let root = tempfile::tempdir().unwrap();
    let db = archive(&root.path().join("test"), "first");
    let mut cache = Cache::default();
    let (result, stats) = cache
        .query(&db, SPEC, "恢复 演练 备份 归档", &vector(0))
        .unwrap();
    assert_eq!(stats.reason, Some("partial"));
    assert!(stats.first_ids.contains(&"first".into()));
    assert!(!stats.first_ids.contains(&"second".into()));
    assert!(result.ids.contains(&"second".into()));
    assert_eq!(stats.cold_rows, 123);
    assert_eq!(stats.retained + stats.evicted, 123);
    assert!(
        stats.resident <= 128 * 1024 && stats.used < stats.resident && stats.decoded > stats.used
    );
    let (_, weak) = cache.query(&db, SPEC, "恢复 演练", &vector(2)).unwrap();
    assert_eq!(weak.reason, Some("low_confidence"));
    let (cold, full) = cache
        .query(
            &db,
            Spec { kib: 512, ..SPEC },
            "恢复 演练 备份 归档",
            &vector(0),
        )
        .unwrap();
    assert_eq!(cold.ids, result.ids);
    assert_eq!(full.evicted, 0);
    assert_eq!(full.cold_rows, 0);
}

#[test]
fn same_epoch_on_another_archive_and_damaged_buffer_cannot_reuse_rows() {
    let root = tempfile::tempdir().unwrap();
    let a = archive(&root.path().join("a"), "a");
    let b = archive(&root.path().join("b"), "b");
    let mut cache = Cache::default();
    let spec = Spec { kib: 512, ..SPEC };
    let read = |cache: &mut Cache, db: &Archive| {
        cache
            .query(db, spec, "恢复 演练", &vector(0))
            .unwrap()
            .0
            .ids
    };
    let first = read(&mut cache, &a);
    assert!(first.contains(&"a".into()));
    cache.0.as_mut().unwrap().data[3] ^= 1;
    assert_eq!(read(&mut cache, &a), first);
    let second = read(&mut cache, &b);
    assert!(second.contains(&"b".into()) && !second.contains(&"a".into()));
    assert_eq!(read(&mut cache, &a), first);
}

#[test]
fn uncommitted_change_rollback_commit_revoke_and_offline_reopen_follow_sqlite() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("test");
    let db = archive(&path, "active");
    let mut writer = Connection::open(&path).unwrap();
    let mut cache = Cache::default();
    let query = |db: &Archive, cache: &mut Cache| {
        cache
            .query(db, Spec { kib: 512, ..SPEC }, "恢复 演练", &vector(0))
            .unwrap()
            .0
            .ids
    };
    let initial = query(&db, &mut cache);
    assert!(initial.contains(&"active".into()));
    for commit in [false, true] {
        let tx = writer.transaction().unwrap();
        tx.execute(
            "UPDATE facts SET visible=0,body=json_set(body,'$.state','revoked') WHERE id='active'",
            [],
        )
        .unwrap();
        assert_eq!(query(&db, &mut cache), initial);
        if commit {
            tx.commit().unwrap();
        } else {
            tx.rollback().unwrap();
        }
        assert_eq!(query(&db, &mut cache).contains(&"active".into()), !commit);
    }
    let after = query(&db, &mut cache);
    drop(db);
    drop(writer);
    let db = Archive {
        db: Connection::open(&path).unwrap(),
    };
    assert_eq!(query(&db, &mut Cache::default()), after);
    assert_eq!(
        db.db
            .query_row("SELECT count(*) FROM facts", [], |r| r.get::<_, usize>(0))
            .unwrap(),
        123
    );
    assert_eq!(
        db.db
            .query_row(
                "SELECT json_extract(body,'$.state') FROM facts WHERE id='active'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
        "revoked"
    );
}

#[test]
fn too_many_rows_or_oversized_rule_fail_closed_without_using_stale_memory() {
    let root = tempfile::tempdir().unwrap();
    let db = archive(&root.path().join("test"), "active");
    let mut cache = Cache::default();
    cache.query(&db, SPEC, "恢复", &vector(0)).unwrap();
    db.db
        .execute(
            "UPDATE facts SET body=json_set(body,'$.text',?1) WHERE id='rule'",
            ["x".repeat(140 * 1024)],
        )
        .unwrap();
    assert!(cache.query(&db, SPEC, "恢复", &vector(0)).is_err());
    assert!(cache.0.is_none());
    let tx = db.db.unchecked_transaction().unwrap();
    for i in 0..MAX_ROWS {
        tx.execute(
            "INSERT INTO facts SELECT ?1,body,visible,vec,tokens FROM facts WHERE id='active'",
            params![format!("excess-{i}")],
        )
        .unwrap();
    }
    tx.commit().unwrap();
    assert!(bounded(&db).is_err());
    assert!(cache.query(&db, SPEC, "恢复", &vector(0)).is_err());
}

#[test]
fn both_pressure_sets_keep_all_raw_sources_and_distinguish_the_latest_policy() {
    for shift in [true, false] {
        let (docs, cases) = corpus(shift);
        assert!(docs.len() > 800 && cases.len() == 22);
        let rules: Vec<_> = docs
            .iter()
            .filter(|r| visible(r) && r.pinned())
            .map(|r| r.id.as_str())
            .collect();
        assert!(rules.contains(&"approval"));
        assert_eq!(rules.contains(&"new-rule"), shift);
        assert!(!docs.iter().find(|r| r.id == "driver").unwrap().eligible());
        assert!(cases
            .iter()
            .flat_map(|c| c.expected)
            .all(|id| docs.iter().any(|d| visible(d) && d.id == *id)));
    }
}
