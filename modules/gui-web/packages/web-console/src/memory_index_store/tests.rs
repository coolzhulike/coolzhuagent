use super::*;
use crate::{AddMemoryBeadRequest, SessionStore, SessionStoreCapacity, SessionWrite};

fn fixture() -> (tempfile::TempDir, SessionStore, String) {
    let root = tempfile::tempdir().unwrap();
    let store = SessionStore::load_from_paths(
        root.path().join("memory.db"),
        root.path().join("memory.json"),
        SessionStoreCapacity::default(),
    );
    let session = store.state.sessions[0].id.clone();
    (root, store, session)
}

fn request(summary: &str) -> AddMemoryBeadRequest {
    serde_json::from_value(serde_json::json!({
        "summary": summary, "entity_key": "language", "kind": "preference", "layer": "L1",
    }))
    .unwrap()
}

#[test]
fn vector_batch_failure_rolls_back_all_changes_and_model_switch_reloads_from_disk() {
    let (_root, store, session) = fixture();
    let db = &store.path;
    save_memory_vectors(db, &session, "a", &[("old".into(), vec![1.0])]).unwrap();
    let connection = open_session_connection(db).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER reject_vector BEFORE INSERT ON memory_vectors WHEN NEW.bead_id='bad'
         BEGIN SELECT RAISE(ABORT, 'simulated write error'); END",
        )
        .unwrap();
    assert!(save_memory_vectors(
        db,
        &session,
        "b",
        &[("old".into(), vec![2.0]), ("bad".into(), vec![3.0]),]
    )
    .is_err());
    assert_eq!(load_memory_vectors(db, &session, "a")["old"], vec![1.0]);
    assert!(load_memory_vectors(db, &session, "b").is_empty());
    save_memory_vectors(db, &session, "b", &[("old".into(), vec![4.0])]).unwrap();
    assert_eq!(load_memory_vectors(db, &session, "b")["old"], vec![4.0]);
    assert!(load_memory_vectors(db, &session, "a").is_empty());
}

#[test]
fn replacement_and_content_roll_back_as_one_unit() {
    let (_root, mut store, session) = fixture();
    let _ = store
        .add_memory_bead(&session, request("使用中文"))
        .unwrap();
    let original = store.state.clone();
    let connection = open_session_connection(&store.path).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER reject_rule BEFORE INSERT ON memory_meta
         BEGIN SELECT RAISE(ABORT, 'reject replacement'); END",
        )
        .unwrap();
    assert!(store
        .add_memory_bead(&session, request("使用英语"))
        .is_err());
    assert_eq!(store.state, original);
    let active: String = connection
        .query_row(
            "SELECT b.summary FROM memory_meta m JOIN memory_beads b
         ON b.session_id=m.session_id AND b.id=m.bead_id
         WHERE m.session_id=?1 AND m.entity_key='language' AND m.status='active'",
            [&session],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(active, "使用中文");
    let ghost: i64 = connection
        .query_row(
            "SELECT count(*) FROM memory_beads WHERE summary='使用英语'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(ghost, 0);
    connection
        .execute_batch("DROP TRIGGER reject_rule;")
        .unwrap();
    let _ = store
        .add_memory_bead(&session, request("使用英语"))
        .unwrap();
    assert_eq!(load_superseded_bead_ids(&store.path, &session).len(), 1);
}

#[test]
fn consolidation_never_hides_sources_when_the_output_is_missing() {
    let (_root, mut store, session) = fixture();
    let _ = store
        .add_memory_bead(&session, request("真实来源"))
        .unwrap();
    let original = store.state.clone();
    let sources = vec![store.state.sessions[0].memory_beads[0].id.clone()];
    let outputs = vec!["dropped-output".into()];
    let action = SessionWrite::Consolidate {
        session: &session,
        sources: &sources,
        outputs: &outputs,
    };
    assert!(store.save_with_action(action).is_err());
    assert_eq!(store.state, original);
    assert!(load_superseded_bead_ids(&store.path, &session).is_empty());
}

#[test]
fn failed_supersede_batch_preserves_all_original_records() {
    let (_root, store, session) = fixture();
    let mut connection = open_session_connection(&store.path).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER reject_meta BEFORE INSERT ON memory_meta WHEN NEW.bead_id='bad'
         BEGIN SELECT RAISE(ABORT, 'reject partial update'); END",
        )
        .unwrap();
    let tx = connection.transaction().unwrap();
    assert!(mark_beads_superseded(&tx, &session, &["a".into(), "bad".into()]).is_err());
    drop(tx);
    assert!(load_superseded_bead_ids(&store.path, &session).is_empty());
}

#[test]
fn repeating_an_earlier_rule_restores_only_the_named_entity() {
    let (_root, mut store, session) = fixture();
    let db = store.path.clone();
    let active = |entity: &str| {
        let conn = open_session_connection(&db).unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT b.summary FROM memory_meta m JOIN memory_beads b
             ON b.session_id=m.session_id AND b.id=m.bead_id
             WHERE m.session_id=?1 AND m.entity_key=?2 AND m.status='active'",
            )
            .unwrap();
        let rows = stmt
            .query_map(params![session, entity], |row| row.get::<_, String>(0))
            .unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    for summary in ["使用中文", "使用英语", "使用中文"] {
        let _ = store.add_memory_bead(&session, request(summary)).unwrap();
        assert_eq!(active("language"), [summary]);
    }
    // 同一句话可以约束不同对象，它们的替代历史不能串联。
    let mut other = request("使用中文");
    other.entity_key = Some("documentation".into());
    let _ = store.add_memory_bead(&session, other).unwrap();
    let _ = store
        .add_memory_bead(&session, request("使用英语"))
        .unwrap();
    assert_eq!(active("language"), ["使用英语"]);
    assert_eq!(active("documentation"), ["使用中文"]);
    let conn = open_session_connection(&store.path).unwrap();
    let total: i64 = conn
        .query_row(
            "SELECT count(*) FROM memory_meta WHERE session_id=?1",
            [&session],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(total, 3);
}
