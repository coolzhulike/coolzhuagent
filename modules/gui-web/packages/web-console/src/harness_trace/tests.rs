use super::*;
use crate::computer_use_eval_scorer::{judge_target_selection, CaseLabels, Judgments};

fn fixture() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    crate::initialize_session_schema(&db).unwrap();
    db.execute_batch("
        INSERT INTO runtime_runs(id,kind,workspace_id,session_id,chat_room_id,legacy_turn_id,state,claim_token,created_at)
            VALUES('run','chat_turn','ws','s','room','turn','completed','claim',1);
        INSERT INTO tool_calls(tool_call_id,run_id,tool_name,arguments_digest,status,created_at_unix_ms,updated_at_unix_ms,input_fields,output_bytes)
            VALUES('host','run','computer_use_perform','PRIVATE-ARG','completed',10,42,2,16);
        INSERT INTO computer_use_runs(call_id,provider_tool_call_id,workspace_id,session_id,chat_room_id,turn_id,idempotency_key,
            objective_json,surface,state,terminal_result_json,deadline_ms,created_at_ms,updated_at_ms)
            VALUES('cu','host','ws','s','room','turn','once','{\"objective\":\"PRIVATE-GOAL\",\"surface\":\"desktop\",\"success_criteria\":[\"PRIVATE-OBJECTIVE\"]}','desktop','succeeded',
                '{\"call_id\":\"cu\",\"status\":\"succeeded\",\"goal_achieved\":true}',100,10,42);
        INSERT INTO computer_use_steps(run_id,step_index,observation_generation,action_type,normalized_target,action_fingerprint,
            status,started_at_ms,completed_at_ms,before_evidence_ref,after_evidence_ref,visible_progress,
            goal_verdict,input_delivery,input_release_status,partial)
            VALUES('cu',0,7,'click','PRIVATE-NAME','PRIVATE-HASH','verified',11,23,'PRIVATE-BEFORE','PRIVATE-AFTER',
                1,'passed','sent','released',0);").unwrap();
    db
}

fn check(db: &Connection) -> Value {
    let rows = calls(db, "run").unwrap();
    assert_eq!(rows.len(), 1);
    assert!(!rows[0].to_string().contains("PRIVATE"));
    rows[0]["verification"].clone()
}

#[test]
fn replay_distinguishes_wrong_target_obsolete_frame_and_unverified_receipt() {
    let db = fixture();
    let labels = CaseLabels {
        required_target_any_of: vec!["submit".into()],
        ..Default::default()
    };
    let action = json!({"kind":"click","target":"toolbar"});
    let judged = judge_target_selection(&action, &labels, Judgments::default());
    assert!(judged.is_violation());
    // 回放标签来自独立评分器，不能由工具结果文本声明成功或失败。
    let reason = judged.is_violation().then_some("wrong_target");
    db.execute("UPDATE computer_use_steps SET error_code=?1", [reason])
        .unwrap();
    assert_eq!(check(&db)["verdict"], "wrong_target");
    db.execute_batch("UPDATE computer_use_steps SET error_code='stale_observation';")
        .unwrap();
    assert_eq!(check(&db)["verdict"], "stale_observation");
    db.execute_batch("UPDATE computer_use_steps SET error_code=NULL,goal_verdict='not_checked';")
        .unwrap();
    assert_eq!(check(&db)["verdict"], "unverified");
    db.execute_batch("UPDATE computer_use_steps SET goal_verdict='failed';")
        .unwrap();
    assert_eq!(check(&db)["verdict"], "goal_failed");
}

#[test]
fn only_terminal_verified_goal_with_before_after_and_settled_delivery_can_pass() {
    let db = fixture();
    let evidence = check(&db);
    assert_eq!(evidence["verdict"], "verified");
    assert_eq!(evidence["expected"], "computer_use_goal");
    assert_eq!(evidence["elapsed_ms"], 32);
    assert_eq!(evidence["criteria_count"], 1);
    assert_eq!(evidence["steps"][0]["elapsed_ms"], 12);
    assert_eq!(evidence["steps"][0]["observation_generation"], 7);
    for change in [
        "UPDATE computer_use_runs SET state='failed'",
        "UPDATE computer_use_runs SET terminal_result_json=NULL",
        "UPDATE computer_use_runs SET terminal_result_json='damaged'",
        "UPDATE computer_use_runs SET terminal_result_json=json_set(terminal_result_json,'$.goal_achieved',0)",
        "UPDATE computer_use_runs SET terminal_result_json=json_set(terminal_result_json,'$.call_id','other')",
        "UPDATE computer_use_runs SET objective_json='{}'",
        "UPDATE computer_use_runs SET objective_json=json_set(objective_json,'$.success_criteria[0]','  ')",
        "UPDATE computer_use_runs SET objective_json=json_set(objective_json,'$.success_criteria[0]',NULL)",
        "UPDATE computer_use_runs SET objective_json=json_set(objective_json,'$.objective','')",
        "UPDATE computer_use_runs SET surface='browser'",
        "UPDATE tool_calls SET updated_at_unix_ms=1",
        "UPDATE computer_use_steps SET completed_at_ms=NULL",
        "UPDATE computer_use_steps SET partial=1",
        "UPDATE computer_use_steps SET before_evidence_ref=NULL",
        "UPDATE computer_use_steps SET after_evidence_ref='[]'",
        "UPDATE computer_use_steps SET input_release_status='unknown'",
        "UPDATE computer_use_steps SET input_delivery='may_have_been_sent'",
        "UPDATE tool_calls SET status='cancelled_outcome_unknown'",
        "UPDATE tool_calls SET status='failed'",
    ] {
        db.execute_batch("SAVEPOINT replay;").unwrap();
        db.execute_batch(change).unwrap();
        assert_ne!(check(&db)["verdict"], "verified", "{change}");
        db.execute_batch("ROLLBACK TO replay; RELEASE replay;")
            .unwrap();
    }
}

#[test]
fn evidence_cannot_cross_room_workspace_turn_session_or_ambiguous_execution() {
    let db = fixture();
    for key in [
        "provider_tool_call_id",
        "workspace_id",
        "chat_room_id",
        "turn_id",
        "session_id",
    ] {
        db.execute_batch("SAVEPOINT different;").unwrap();
        db.execute_batch(&format!("UPDATE computer_use_runs SET {key}='other'"))
            .unwrap();
        assert_eq!(check(&db)["steps"], json!([]), "{key}");
        db.execute_batch("ROLLBACK TO different; RELEASE different;")
            .unwrap();
    }
    db.execute_batch("INSERT INTO computer_use_runs(call_id,provider_tool_call_id,workspace_id,session_id,chat_room_id,turn_id,
        idempotency_key,objective_json,surface,state,deadline_ms,created_at_ms,updated_at_ms)
        VALUES('other','host','ws','s','room','turn','twice','{}','desktop','failed',100,20,41);").unwrap();
    assert_eq!(check(&db)["verdict"], "unverified");
    assert_eq!(check(&db)["steps"], json!([]));
    assert!(calls(&db, "foreign").unwrap().is_empty());
}

#[test]
fn v36_upgrade_preserves_old_call_and_never_invents_counts() {
    let db = Connection::open_in_memory().unwrap();
    crate::computer_use_store::apply_session_migration_v11(&db).unwrap();
    crate::computer_use_store::apply_session_migration_v22(&db).unwrap();
    crate::computer_use_store::apply_session_migration_v25_tool_call_registry(&db).unwrap();
    db.execute_batch("PRAGMA user_version=36;
        INSERT INTO tool_calls(tool_call_id,run_id,tool_name,arguments_digest,status,created_at_unix_ms,updated_at_unix_ms)
            VALUES('legacy','run','read_file','PRIVATE-INPUT','completed',20,10);").unwrap();
    migrate(&db).unwrap();
    migrate(&db).unwrap();
    let v = check(&db);
    assert_eq!(v["verdict"], "unverified");
    assert!(v["input_fields"].is_null() && v["output_bytes"].is_null());
    assert!(v["elapsed_ms"].is_null());
    db.execute_batch("UPDATE tool_calls SET status='failed';")
        .unwrap();
    assert_eq!(check(&db)["verdict"], "execution_failed");
}
