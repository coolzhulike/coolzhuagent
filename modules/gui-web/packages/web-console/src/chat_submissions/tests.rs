use super::*;
use crate::{
    admit_chat_runtime_run, finalize_chat_runtime_run_sqlite, start_chat_runtime_run_sqlite,
};
use serde_json::json;
use std::sync::{Arc, Barrier};

fn request(text: &str) -> SendMessageRequest {
    serde_json::from_value(json!({
        "session_id":"s", "chat_room_id":"r", "target_agent_ids":["agent-a", "agent-b"],
        "text":text, "client_message_id":"same-1"
    }))
    .unwrap()
}

fn key(text: &str) -> MessageSubmissionKey {
    make_key("ws", "same-1", &request(text), false).unwrap()
}

fn claim(
    db: &Path,
    key: &MessageSubmissionKey,
    run: &str,
) -> ApiResult<Admission<crate::RuntimeRunRecord>> {
    admit_chat_runtime_run(
        db,
        run,
        &format!("claim-{run}"),
        "ws",
        Some("s"),
        "r",
        &format!("turn-{run}"),
        Some(key),
    )
}

fn count(connection: &Connection, table: &str) -> i64 {
    connection
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
}

#[test]
fn replay_survives_reopening_and_does_not_resubmit_after_retention() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("chat.db");
    let original = key("用户的原文不能存在收据中");
    assert!(matches!(
        claim(&db, &original, "one").unwrap(),
        Admission::New(_)
    ));
    assert!(start_chat_runtime_run_sqlite(&db, "one", "claim-one").unwrap());
    finalize_chat_runtime_run_sqlite(&db, "one", "claim-one", ChatTurnStatus::Completed).unwrap();
    {
        let connection = open(&db).unwrap();
        connection
            .execute("UPDATE runtime_runs SET created_at=1 WHERE id='one'", [])
            .unwrap();
        let digest: String = connection
            .query_row("SELECT content_digest FROM chat_submissions", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(digest.len(), 64);
        assert!(digest.bytes().all(|c| c.is_ascii_hexdigit()));
    }
    let Admission::Replay(receipt) = claim(&db, &original, "two").unwrap() else {
        panic!("重复执行");
    };
    assert_eq!(receipt.run_id, "one");
    assert_eq!(receipt.turn_id, "turn-one");
    assert_eq!(receipt.status, ChatTurnStatus::Completed);
    assert_eq!(
        claim(&db, &key("改写"), "three").unwrap_err().0,
        StatusCode::CONFLICT
    );
    let connection = open(&db).unwrap();
    assert_eq!(count(&connection, "runtime_runs"), 1);
    connection
        .execute("DELETE FROM runtime_run_events WHERE run_id='one'", [])
        .unwrap();
    connection
        .execute("DELETE FROM runtime_runs WHERE id='one'", [])
        .unwrap();
    let Admission::Replay(receipt) = claim(&db, &original, "four").unwrap() else {
        panic!("清理后重新执行");
    };
    assert_eq!(receipt.run_id, "one");
    assert_eq!(receipt.status, ChatTurnStatus::CommitPending);
    assert_eq!(count(&connection, "runtime_runs"), 0);
}

#[test]
fn failed_accept_event_rolls_back_run_and_receipt_together() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("chat.db");
    let connection = open(&db).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER fail_accept BEFORE INSERT ON runtime_run_events
        BEGIN SELECT RAISE(ABORT,'fault'); END;",
        )
        .unwrap();
    assert!(claim(&db, &key("原文"), "one").is_err());
    assert_eq!(count(&connection, "chat_submissions"), 0);
    assert_eq!(count(&connection, "runtime_runs"), 0);
    connection
        .execute_batch("DROP TRIGGER fail_accept;")
        .unwrap();
    assert!(matches!(
        claim(&db, &key("原文"), "two").unwrap(),
        Admission::New(_)
    ));
}

#[test]
fn concurrent_writers_share_one_execution_and_one_receipt() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("chat.db");
    let connection = open(&db).unwrap();
    let gate = Arc::new(Barrier::new(4));
    let handles: Vec<_> = (0..4)
        .map(|i| {
            let (gate, db) = (gate.clone(), db.clone());
            std::thread::spawn(move || {
                gate.wait();
                match claim(&db, &key("并发"), &format!("run-{i}")).unwrap() {
                    Admission::New(run) => (true, run.id),
                    Admission::Replay(receipt) => (false, receipt.run_id),
                }
            })
        })
        .collect();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|entry| entry.0).count(), 1);
    assert!(results.iter().all(|entry| entry.1 == results[0].1));
    for table in ["runtime_runs", "runtime_run_events", "chat_submissions"] {
        assert_eq!(count(&connection, table), 1, "{table}");
    }
}

#[test]
fn scope_and_payload_are_independent_and_unambiguous() {
    let data = request("文字");
    let original = key("文字");
    for id in ["", " ", ".", "../a", "a/b", &"x".repeat(129)] {
        assert!(make_key("ws", id, &data, false).is_err(), "{id}");
    }
    assert!(crate::chat_request_fingerprint(&data).is_none());
    assert_ne!(
        original.scope,
        make_key("ws2", "same-1", &data, false).unwrap().scope
    );
    assert_ne!(
        original.content_digest,
        make_key("ws", "same-1", &data, true)
            .unwrap()
            .content_digest
    );
    for (field, value) in [
        ("session_id", json!("s2")),
        ("chat_room_id", json!("r2")),
        ("target_agent_ids", json!(["agent-b", "agent-a"])),
        ("target_agent_ids", json!(["agent-a,agent-b"])),
    ] {
        let mut obj = json!({"session_id":"s", "chat_room_id":"r", "target_agent_ids":["agent-a","agent-b"],"text":"文字"});
        obj[field] = value;
        let other = make_key("ws", "same-1", &serde_json::from_value(obj).unwrap(), false).unwrap();
        assert_ne!(other.scope, original.scope);
    }
    let mut changed = request("文字");
    changed.selected_message_ids = Some(vec!["other".into()]);
    assert_ne!(
        original.content_digest,
        make_key("ws", "same-1", &changed, false)
            .unwrap()
            .content_digest
    );
    let mut changed = request("文字");
    changed.native_browser_panel = true;
    assert_ne!(
        original.content_digest,
        make_key("ws", "same-1", &changed, false)
            .unwrap()
            .content_digest
    );
}

#[test]
fn policy_scope_and_receipt_commit_together_and_replay_never_recaptures() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("chat.db");
    let connection = open(&db).unwrap();
    let submit = key("同一条消息");
    let register = |id: &str| {
        crate::admit_chat_with_context(
            &db,
            id,
            "claim",
            "ws",
            Some("s"),
            "r",
            &format!("turn-{id}"),
            Some(&submit),
            |tx, run, events| {
                crate::chat_run_admission::record_sources(
                    tx,
                    &run,
                    events,
                    Some(("chat.source_messages", json!({"message_ids":["m1"]}))),
                    json!({"agent_ids":["agent-a"]}),
                )
            },
        )
    };
    for (kind, reject) in [
        ("chat.harness_policy", "ABORT,'故障'"),
        ("chat.source_messages", "IGNORE"),
        ("chat.target_agents", "ABORT,'故障'"),
    ] {
        connection
            .execute_batch(&format!(
                "CREATE TRIGGER refuse_event BEFORE INSERT ON runtime_run_events
            WHEN NEW.event_type='{kind}' BEGIN SELECT RAISE({reject}); END;"
            ))
            .unwrap();
        assert!(register("bad").is_err());
        for table in ["runtime_runs", "runtime_run_events", "chat_submissions"] {
            assert_eq!(count(&connection, table), 0, "{kind} {table}");
        }
        connection
            .execute_batch("DROP TRIGGER refuse_event;")
            .unwrap();
    }
    let Admission::New(snapshot) = register("ok").unwrap() else {
        panic!("应能重试")
    };
    let persisted = crate::harness_policy::for_run(&connection, "ok")
        .unwrap()
        .unwrap();
    assert_eq!(persisted, snapshot.stamp);
    assert_eq!(count(&connection, "runtime_run_events"), 4);
    connection
        .execute_batch(
            "INSERT INTO harness_policies(workspace_id,revision,digest,body,created_at)
         VALUES('ws',1,'damaged','{}',20);",
        )
        .unwrap();
    assert!(
        crate::harness_policy::capture_on(&connection, "ws")
            .stamp
            .fallback
    );
    let Admission::Replay(receipt) = register("ignored").unwrap() else {
        panic!("不应新建运行")
    };
    assert_eq!(receipt.run_id, "ok");
    assert_eq!(count(&connection, "runtime_runs"), 1);
    assert_eq!(count(&connection, "runtime_run_events"), 4);
    assert_eq!(
        crate::harness_policy::for_run(&connection, "ok")
            .unwrap()
            .unwrap(),
        persisted
    );
}
