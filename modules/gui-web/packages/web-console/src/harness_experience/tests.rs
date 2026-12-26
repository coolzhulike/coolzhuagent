use super::*;

pub(super) fn db() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    crate::initialize_session_schema(&db).unwrap();
    seed(&db);
    db
}

fn seed(db: &Connection) {
    db.execute_batch("INSERT INTO sessions(id,name,provider,model,api_key_ref,created_at,updated_at)
        VALUES('s','agent','local','fixture','',0,0);
        INSERT INTO chat_rooms(id,name,created_at,updated_at) VALUES('r','r',0,0),('other','other',0,0);").unwrap();
    action(db, 1, "r", "desktop", "提交表格", Some("wrong_target"));
    action(db, 2, "r", "desktop", "提交表格", None);
    action(db, 3, "r", "desktop", "关闭窗口", Some("wrong_target"));
}

pub(super) fn reference(n: i64) -> Reference {
    Reference {
        run_id: format!("run-{n}"),
        call_id: format!("host-{n}"),
    }
}

pub(super) fn action(
    db: &Connection,
    n: i64,
    room: &str,
    surface: &str,
    objective: &str,
    error: Option<&str>,
) {
    let id = reference(n);
    let cu = format!("cu-{n}");
    let t = n * 100;
    let ok = error.is_none();
    let state = if ok { "succeeded" } else { "failed" };
    let input =
        json!({"objective":objective,"success_criteria":["PRIVATE-GOAL"],"surface":surface});
    let terminal = json!({"call_id":cu,"status":state,"goal_achieved":ok});
    db.execute("INSERT INTO runtime_runs(id,kind,workspace_id,session_id,chat_room_id,legacy_turn_id,state,claim_token,created_at)
        VALUES(?1,'chat_turn','ws','s',?2,?1,'completed','claim',?3)",params![id.run_id,room,t]).unwrap();
    db.execute("INSERT INTO tool_calls(tool_call_id,run_id,tool_name,arguments_digest,status,created_at_unix_ms,updated_at_unix_ms)
        VALUES(?1,?2,'computer_use_perform','PRIVATE-ARG','completed',?3,?3+30)",params![id.call_id,id.run_id,t]).unwrap();
    db.execute("INSERT INTO computer_use_runs(call_id,provider_tool_call_id,workspace_id,session_id,chat_room_id,turn_id,
        idempotency_key,objective_json,surface,state,terminal_result_json,deadline_ms,created_at_ms,updated_at_ms)
        VALUES(?1,?2,'ws','s',?3,?4,?1,?5,?6,?7,?8,?9+100,?9,?9+30)",
        params![cu,id.call_id,room,id.run_id,input.to_string(),surface,state,terminal.to_string(),t]).unwrap();
    db.execute("INSERT INTO computer_use_steps(run_id,step_index,observation_generation,action_type,normalized_target,
        action_fingerprint,status,started_at_ms,completed_at_ms,before_evidence_ref,after_evidence_ref,visible_progress,
        goal_verdict,input_delivery,input_release_status,partial,error_code) VALUES(?1,0,7,'click','PRIVATE-NAME','PRIVATE-HASH',
        ?2,?3+1,?3+20,'PRIVATE-BEFORE','PRIVATE-AFTER',1,?4,'sent','released',0,?5)",
        params![cu,if ok {"verified"}else{"failed"},t,if ok {"passed"}else{"failed"},error]).unwrap();
    let stamp = harness_policy::read(db, "ws", None).unwrap().stamp;
    crate::append_runtime_run_event_deferred(db, &id.run_id, "chat.harness_policy", json!(stamp))
        .unwrap();
}

pub(super) fn register(key: &str, expected: i64, step: &str) -> Request {
    Request {
        workspace_id: "ws".into(),
        key: key.into(),
        expected_version: expected,
        change: Change::Register(Lesson {
            failed: reference(1),
            verified: reference(2),
            cause: "控件标签相似".into(),
            steps: vec![step.into()],
            expires_at: 2000,
        }),
    }
}
fn suggest(db: &Connection, n: i64) -> Value {
    recall(db, "ws", &reference(n), 1200).unwrap()
}

#[test]
fn ignored_retirement_does_not_report_success_or_hide_an_active_lesson() {
    let mut db = db();
    publish(&mut db, "ws", register("labels", 0, "核对标签"), 1000).unwrap();
    db.execute_batch(
        "CREATE TEMP TRIGGER ignore_retire BEFORE INSERT ON harness_experiences
        WHEN NEW.body IS NULL BEGIN SELECT RAISE(IGNORE); END;",
    )
    .unwrap();
    let mut retire = register("labels", 1, "核对标签");
    retire.change = Change::Retire;
    assert!(publish(&mut db, "ws", retire, 1100).is_err());
    assert_eq!(version_on(&db, "ws", "labels").unwrap(), 1);
    assert_eq!(suggest(&db, 3)["status"], "suggested");
}

#[test]
fn a_different_task_must_match_the_actual_failure_action_surface_and_room() {
    let mut db = db();
    action(&db, 4, "r", "browser", "新目标", Some("wrong_target"));
    action(&db, 5, "other", "desktop", "新目标", Some("wrong_target"));
    action(&db, 6, "r", "desktop", "新目标", Some("stale_observation"));
    action(&db, 7, "r", "desktop", "新目标", Some("wrong_target"));
    db.execute_batch("UPDATE computer_use_steps SET action_type='drag' WHERE run_id='cu-7'")
        .unwrap();
    let added = publish(&mut db, "ws", register("target", 0, "先定位按钮"), 1000).unwrap();
    assert_eq!(added["version"], 1);
    assert_eq!(suggest(&db, 1)["status"], "no_match");
    assert_eq!(suggest(&db, 2)["status"], "no_failure");
    for n in 4..=7 {
        assert_eq!(suggest(&db, n)["status"], "no_match", "{n}")
    }
    let suggestion = suggest(&db, 3);
    assert_eq!(suggestion["status"], "suggested");
    assert_eq!(suggestion["scope"]["problem"], "wrong_target");
    let lesson = &suggestion["suggestions"][0]["lesson"];
    assert_eq!(lesson["steps"][0], "先定位按钮");
    assert_eq!(lesson["verified"]["call_id"], "host-2");
    assert!(!suggestion.to_string().contains("PRIVATE"));
    assert!(!suggestion.to_string().contains("提交表格"));
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM memory_facts", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn expiry_retirement_and_conflict_never_promote_an_old_revision() {
    let mut db = db();
    publish(&mut db, "ws", register("a", 0, "定位"), 1000).unwrap();
    publish(&mut db, "ws", register("b", 0, "刷新"), 1001).unwrap();
    let conflict = suggest(&db, 3);
    assert_eq!(conflict["status"], "conflict");
    assert_eq!(conflict["reviews"].as_array().unwrap().len(), 2);
    assert_eq!(conflict["suggestions"], json!([]));
    let mut revoke = register("b", 1, "");
    revoke.change = Change::Retire;
    publish(&mut db, "ws", revoke, 1002).unwrap();
    assert_eq!(suggest(&db, 3)["suggestions"].as_array().unwrap().len(), 1);
    assert!(publish(&mut db, "ws", register("a", 0, "重放"), 1010).is_err());
    let mut updated = register("a", 1, "复核标签");
    if let Change::Register(lesson) = &mut updated.change {
        lesson.expires_at = 1300
    }
    publish(&mut db, "ws", updated, 1010).unwrap();
    assert_eq!(suggest(&db, 3)["suggestions"][0]["version"], 2);
    let expired = recall(&db, "ws", &reference(3), 1300).unwrap();
    assert_eq!(expired["suggestions"], json!([]));
    assert_eq!(expired["reviews"][0]["status"], "expired");
    let log = history(&db, "ws", "b", None, 1300).unwrap();
    assert_eq!(log["history"][0]["status"], "retired");
    assert_eq!(log["history"][1]["status"], "superseded");
    assert_eq!(
        history(&db, "ws", "a", Some(2), 1300).unwrap()["history"][0]["version"],
        1
    );
}

#[test]
fn both_typed_receipts_and_the_same_independent_objective_are_required() {
    let mut db = db();
    for change in [
        "UPDATE computer_use_runs SET objective_json=json_set(objective_json,'$.objective','其他目标') WHERE call_id='cu-2'",
        "UPDATE computer_use_runs SET state='cancelled' WHERE call_id='cu-1'",
        "UPDATE computer_use_runs SET terminal_result_json=NULL WHERE call_id='cu-2'",
        "UPDATE computer_use_steps SET input_delivery='unknown' WHERE run_id='cu-1'",
        "UPDATE computer_use_steps SET after_evidence_ref='[]' WHERE run_id='cu-2'",
        "UPDATE tool_calls SET status='timed_out_outcome_unknown' WHERE tool_call_id='host-1'",
        "UPDATE tool_calls SET created_at_unix_ms=129 WHERE tool_call_id='host-2'",
        "UPDATE runtime_runs SET workspace_id='other' WHERE id='run-2'",
        "DELETE FROM runtime_run_events WHERE run_id='run-1'",
        "UPDATE runtime_run_events SET payload_json='{}' WHERE run_id='run-2'",
        "UPDATE computer_use_steps SET goal_verdict='not_checked',error_code=NULL WHERE run_id='cu-1'",
        "UPDATE computer_use_steps SET action_type='drag' WHERE run_id='cu-2'",
    ] {
        let mut isolated=self::db();
        isolated.execute_batch(change).unwrap();
        assert_eq!(publish(&mut isolated,"ws",register("a",0,"复核"),1000).unwrap_err().0,StatusCode::CONFLICT,"{change}");
    }
    let mut same = register("a", 0, "复核");
    if let Change::Register(l) = &mut same.change {
        l.verified = reference(1)
    }
    assert!(publish(&mut db, "ws", same, 1000).is_err());
    assert!(publish(&mut db, "other", register("a", 0, "复核"), 1000).is_err());
    assert!(publish(&mut db, "ws", register("a", 0, "复核"), 220).is_err());
    assert!(publish(&mut db, "ws", register("a", 0, "复核"), 2000).is_err());
    assert!(publish(&mut db, "ws", register("a", 0, ""), 1000).is_err());
    assert_eq!(version_on(&db, "ws", "a").unwrap(), 0);
}

#[test]
fn edits_to_proof_and_policy_even_a_rollback_invalidate_suggestions() {
    let mut db = db();
    publish(&mut db, "ws", register("a", 0, "定位"), 1000).unwrap();
    for change in [
        "UPDATE computer_use_steps SET after_evidence_ref='altered' WHERE run_id='cu-2'",
        "UPDATE computer_use_steps SET action_fingerprint='changed' WHERE run_id='cu-1'",
        "DELETE FROM runtime_run_events WHERE run_id='run-1'",
        "DELETE FROM computer_use_steps WHERE run_id='cu-2'",
    ] {
        db.execute_batch("SAVEPOINT changed;").unwrap();
        db.execute_batch(change).unwrap();
        let result = suggest(&db, 3);
        assert_eq!(
            result["reviews"][0]["status"], "evidence_changed",
            "{change}"
        );
        assert_eq!(result["suggestions"], json!([]));
        db.execute_batch("ROLLBACK TO changed; RELEASE changed;")
            .unwrap();
    }
    let snapshot = harness_policy::read(&db, "ws", None).unwrap();
    db.execute(
        "INSERT INTO harness_policies(workspace_id,revision,body,digest,restored_from,created_at)
        VALUES('ws',1,?1,?2,0,1100)",
        params![
            r#"{"recall":{"max_beads":null,"token_cap":null},"history":{"token_cap":null}}"#,
            snapshot.stamp.digest
        ],
    )
    .unwrap();
    // 正文完全恢复默认，策略依旧是新的发布版本。
    let restored = harness_policy::read(&db, "ws", None).unwrap();
    assert!(!restored.stamp.fallback);
    assert_eq!(restored.stamp.digest, snapshot.stamp.digest);
    assert_eq!(suggest(&db, 3)["status"], "policy_changed");
    assert!(publish(&mut db, "ws", register("a", 1, "复核"), 1100).is_err());
}

#[test]
fn malformed_requests_and_corruption_cannot_supply_free_text_as_a_verdict() {
    let mut db = db();
    assert!(
        serde_json::from_value::<Lookup>(json!({"workspace_id":"ws","run_id":"run-3",
        "call_id":"host-3","problem":"wrong_target"}))
        .is_err()
    );
    let invalid = serde_json::from_value(json!({"workspace_id":"ws","run_id":"run-3",
        "call_id":"host-3","key":"a"}))
    .unwrap();
    assert_eq!(
        inspect(&db, "ws", invalid, 1200).unwrap_err().0,
        StatusCode::BAD_REQUEST
    );
    publish(&mut db, "ws", register("a", 0, "定位"), 1000).unwrap();
    publish(&mut db, "ws", register("b", 0, "定位"), 1001).unwrap();
    db.execute_batch("UPDATE harness_experiences SET body=json_set(body,'$.lesson.steps[0]','伪造') WHERE lesson_key='a';").unwrap();
    let result = suggest(&db, 3);
    assert_eq!(result["status"], "damaged");
    assert_eq!(result["suggestions"], json!([]));
    assert!(!history(&db, "ws", "a", None, 1200)
        .unwrap()
        .to_string()
        .contains("伪造"));
    assert!(recall(&db, "ws", &reference(999), 1200).is_err());
}

#[test]
fn a_conflict_beyond_the_read_limit_cannot_be_hidden_by_truncation() {
    let mut db = db();
    for i in 0..=CANDIDATE_LIMIT {
        publish(
            &mut db,
            "ws",
            register(
                &format!("k{i:02}"),
                0,
                if i < CANDIDATE_LIMIT {
                    "定位"
                } else {
                    "刷新"
                },
            ),
            1100,
        )
        .unwrap();
    }
    let result = suggest(&db, 3);
    assert_eq!(result["status"], "too_many");
    assert_eq!(result["suggestions"], json!([]));
}

#[tokio::test]
async fn handlers_read_the_persisted_scope_and_reject_changes_from_another_workspace() {
    let _lock = crate::tests::config_test_guard();
    let _state = crate::multimodal_input::tests::IsolatedState::install("http://127.0.0.1:1/v1");
    let ws = crate::workspace_identity(&crate::active_workspace_path());
    {
        let db = crate::open_session_connection(&crate::default_session_sqlite_path()).unwrap();
        crate::initialize_session_schema(&db).unwrap();
        seed(&db);
        db.execute(
            "UPDATE runtime_runs SET workspace_id=?1 WHERE workspace_id='ws'",
            [&ws],
        )
        .unwrap();
        db.execute(
            "UPDATE computer_use_runs SET workspace_id=?1 WHERE workspace_id='ws'",
            [&ws],
        )
        .unwrap();
    }
    let input = json!({"workspace_id":ws,"key":"target","expected_version":0,
        "change":{"register":{"cause":"按钮相近","steps":["确认可见标签"],"expires_at":crate::unix_timestamp_millis()+60000,
        "failed":reference(1),"verified":reference(2)}}});
    let Json(saved) = post(Json(serde_json::from_value(input).unwrap()))
        .await
        .unwrap();
    assert_eq!(saved["version"], 1);
    let query = json!({"workspace_id":ws,"run_id":"run-3","call_id":"host-3"});
    let Json(matched) = get(Query(serde_json::from_value(query.clone()).unwrap()))
        .await
        .unwrap();
    assert_eq!(matched["status"], "suggested");
    let stale =
        json!({"workspace_id":"other","key":"target","expected_version":1,"change":"retire"});
    assert_eq!(
        post(Json(serde_json::from_value(stale).unwrap()))
            .await
            .unwrap_err()
            .0,
        StatusCode::CONFLICT
    );
    let retire = json!({"workspace_id":ws,"key":"target","expected_version":1,"change":"retire"});
    let Json(retired) = post(Json(serde_json::from_value(retire).unwrap()))
        .await
        .unwrap();
    assert_eq!(retired["version"], 2);
    let Json(absent) = get(Query(serde_json::from_value(query).unwrap()))
        .await
        .unwrap();
    assert_eq!(absent["status"], "no_match");
}
