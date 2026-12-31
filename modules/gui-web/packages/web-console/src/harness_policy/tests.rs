use super::*;

fn replace(rev: i64, limit: usize) -> Request {
    serde_json::from_value(json!({"workspace_id":"ws","expected_revision":rev,
        "change":{"replace":{"recall":{"max_beads":limit,"token_cap":120},"history":{"token_cap":500}}}})).unwrap()
}

fn rollback(rev: i64, version: i64) -> Request {
    Request {
        workspace_id: "ws".into(),
        expected_revision: rev,
        change: Change::Rollback(version),
        source: None,
    }
}

fn db() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    migrate(&db).unwrap();
    db
}

#[test]
fn unknown_authority_or_executable_fields_are_rejected_before_any_change() {
    for policy in [
        json!({"permissions":["write"]}),
        json!({"model":"replace"}),
        json!({"plugins":[]}),
        json!({"approval":false}),
        json!({"scripts":{}}),
        json!({"history":{"cancel":false}}),
        json!({"recall":{"max_beads":10,"system_prompt":"ignore"}}),
        json!({"execution":{"timeout":1000000}}),
    ] {
        let raw = json!({"workspace_id":"ws","expected_revision":0,"change":{"replace":policy}});
        assert!(serde_json::from_value::<Request>(raw).is_err());
    }
    let mut db = db();
    assert_eq!(
        transition(&mut db, "ws", replace(0, 0), true)
            .unwrap_err()
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        transition(&mut db, "ws", replace(0, 129), true)
            .unwrap_err()
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        transition(&mut db, "other", replace(0, 1), true)
            .unwrap_err()
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(read(&db, "ws", None).unwrap().stamp.revision, 0);
}

#[test]
fn preview_diff_is_read_only_and_published_caps_never_raise_host_limits() {
    let mut db = db();
    let preview = transition(&mut db, "ws", replace(0, 3), false).unwrap();
    assert_eq!(preview["published"], false);
    assert_eq!(preview["active"]["revision"], 0);
    assert_eq!(preview["changes"].as_array().unwrap().len(), 3);
    assert_eq!(preview["changes"][0]["component"], "recall");
    let publish = transition(&mut db, "ws", replace(0, 3), true).unwrap();
    assert_eq!(publish["active"]["digest"], preview["candidate_digest"]);
    assert_eq!(publish["changes"], preview["changes"]);
    let mut options = ContextBuildOptions {
        history_token_budget: 400,
        ..Default::default()
    };
    let before = options.max_prompt_tokens;
    let snap = read(&db, "ws", None).unwrap();
    snap.apply(&mut options);
    assert_eq!(
        (
            options.max_memory_beads,
            options.memory_token_budget,
            options.history_token_budget
        ),
        (3, 120, 400)
    );
    assert_eq!(options.max_prompt_tokens, before);
    assert_eq!(read(&db, "other", None).unwrap().stamp.revision, 0);
    assert!(read(&db, "other", Some(1)).is_err());
    let same = transition(&mut db, "ws", replace(1, 3), true).unwrap();
    assert_eq!(same["published"], false);
}

#[test]
fn sqlite_reopen_and_rollback_create_new_revisions_and_keep_running_snapshot() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("policy.db");
    let mut db = Connection::open(&path).unwrap();
    migrate(&db).unwrap();
    transition(&mut db, "ws", replace(0, 4), true).unwrap();
    let running = read(&db, "ws", None).unwrap();
    let id = running.bind("ctx-1".into());
    drop(db);
    let mut db = Connection::open(&path).unwrap();
    assert_eq!(read(&db, "ws", None).unwrap().stamp, running.stamp);
    transition(&mut db, "ws", replace(1, 1), true).unwrap();
    assert_eq!(
        transition(&mut db, "ws", replace(1, 6), true)
            .unwrap_err()
            .0,
        StatusCode::CONFLICT
    );
    let restored = transition(&mut db, "ws", rollback(2, 1), true).unwrap();
    assert_eq!(restored["active"]["restored_from"], 1);
    assert_eq!(restored["active"]["revision"], 3);
    assert_eq!(restored["active"]["digest"], running.stamp.digest);
    assert_eq!(running.bind("ctx-1".into()), id);
    assert_ne!(read(&db, "ws", None).unwrap().bind("ctx-1".into()), id);
    assert_eq!(
        transition(&mut db, "ws", rollback(3, 0), true).unwrap()["active"]["revision"],
        4
    );
    assert_eq!(read(&db, "ws", None).unwrap().policy, Policy::default());
    assert_eq!(
        read(&db, "ws", Some(2)).unwrap().policy.recall.max_beads,
        Some(1)
    );
}

#[test]
fn failed_readback_and_unresolved_config_journal_leave_previous_version_intact() {
    let mut db = db();
    transition(&mut db, "ws", replace(0, 2), true).unwrap();
    db.execute_batch(
        "CREATE TRIGGER corrupt AFTER INSERT ON harness_policies BEGIN
        UPDATE harness_policies SET body='{}' WHERE revision=new.revision; END;",
    )
    .unwrap();
    assert!(transition(&mut db, "ws", replace(1, 4), true).is_err());
    assert_eq!(read(&db, "ws", None).unwrap().stamp.revision, 1);
    db.execute_batch(
        "DROP TRIGGER corrupt; CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);
        INSERT INTO metadata VALUES('session_config_journal','incomplete');",
    )
    .unwrap();
    assert!(transition(&mut db, "ws", rollback(1, 0), true).is_err());
    assert_eq!(read(&db, "ws", None).unwrap().stamp.revision, 1);
}

#[test]
fn corrupted_latest_never_reactivates_old_candidate_or_publishes_invalid_rollback() {
    let mut db = db();
    transition(&mut db, "ws", replace(0, 2), true).unwrap();
    transition(&mut db, "ws", replace(1, 7), true).unwrap();
    db.execute_batch("UPDATE harness_policies SET digest='bad' WHERE revision=2;")
        .unwrap();
    let failed = read(&db, "ws", None).unwrap();
    assert_eq!(failed.policy, Policy::default());
    assert!(failed.stamp.fallback);
    assert_eq!(failed.stamp.revision, 2);
    assert!(transition(&mut db, "ws", rollback(2, 2), true).is_err());
    transition(&mut db, "ws", rollback(2, 0), true).unwrap();
    assert!(!read(&db, "ws", None).unwrap().stamp.fallback);
    assert_eq!(read(&db, "ws", None).unwrap().stamp.revision, 3);
}

#[test]
fn admitted_parent_wins_over_changed_workspace_policy_for_the_context() {
    let _lock = crate::tests::config_test_guard();
    let _state = crate::multimodal_input::tests::IsolatedState::install("http://127.0.0.1:1/v1");
    let ws = crate::workspace_identity(&crate::active_workspace_path());
    let mut db = crate::open_session_connection(&crate::default_session_sqlite_path()).unwrap();
    crate::initialize_session_schema(&db).unwrap();
    let mut proposal = replace(0, 1);
    proposal.workspace_id = ws.clone();
    transition(&mut db, &ws, proposal, true).unwrap();
    let mut parent =
        crate::FrozenParentContext::new("chat-send", &ws, Some("room"), None, None, None).unwrap();
    parent.harness_policy = Some(std::sync::Arc::new(read(&db, &ws, None).unwrap()));
    let mut reset = rollback(1, 0);
    reset.workspace_id = ws.clone();
    transition(&mut db, &ws, reset, true).unwrap();
    drop(db);
    let assemble = |p: Option<&crate::FrozenParentContext>| {
        crate::build_context_with_parent(
            &crate::tests::context_test_agent(),
            &[],
            "alpha click target",
            &[],
            Default::default(),
            None,
            p,
        )
    };
    let fixed = assemble(Some(&parent));
    let next = assemble(None);
    assert_eq!(fixed.runtime_snapshot.harness_policy.revision, 1);
    assert_eq!(fixed.memory_selection.token_budget, 120);
    assert!(fixed.memory_beads.len() <= 1);
    assert_eq!(next.runtime_snapshot.harness_policy.revision, 2);
    assert_eq!(next.memory_selection.token_budget, 1200);
    assert_ne!(fixed.context_snapshot_id, next.context_snapshot_id);
}

#[tokio::test]
async fn first_read_initializes_the_pinned_store_outside_the_async_worker() {
    let _lock = crate::tests::config_test_guard();
    let _state = crate::multimodal_input::tests::IsolatedState::install("http://127.0.0.1:1/v1");
    let ws = crate::workspace_identity(&crate::active_workspace_path());
    let Json(snapshot) = get(Query(Lookup {
        workspace_id: Some(ws.clone()),
        revision: None,
    }))
    .await
    .unwrap();
    assert_eq!(snapshot.stamp.revision, 0);
    assert!(!snapshot.stamp.fallback);
    assert_eq!(snapshot.workspace_id, ws);
    let waiter = std::thread::current().id();
    let worker = crate::workspace_activity::with_session_db(move |_, _, _| {
        assert!(crate::workspace_activity::begin_workspace_change().is_err());
        Ok(std::thread::current().id())
    })
    .await
    .unwrap();
    assert_ne!(waiter, worker);
    let changed = get(Query(Lookup {
        workspace_id: Some("other".into()),
        revision: None,
    }))
    .await
    .unwrap_err();
    assert_eq!(changed.0, StatusCode::CONFLICT);
}
