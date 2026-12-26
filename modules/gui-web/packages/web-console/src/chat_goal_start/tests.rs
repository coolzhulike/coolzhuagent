use super::*;
use crate::{
    append_runtime_run_events, create_chat_runtime_run_sqlite, create_goal_sqlite,
    default_goal_trigger_plan, finalize_chat_runtime_run_sqlite, insert_goal_event_connection,
    set_goal_plan_sqlite, start_chat_runtime_run_sqlite, workspace_activity, CreateGoalRequest,
};
use std::{path::Path, sync::Barrier};

fn source(db: &Path, room: &str, message: &str) -> Source {
    Source {
        db: db.to_owned(),
        workspace: "ws".into(),
        room: room.into(),
        message: message.into(),
        pin: Arc::new(workspace_activity::pin_workspace().unwrap()),
    }
}

fn chat(source: &Source, run: &str, status: ChatTurnStatus) {
    let db = &source.db;
    let token = format!("token-{run}");
    create_chat_runtime_run_sqlite(
        db,
        run,
        &token,
        &source.workspace,
        None,
        &source.room,
        &format!("turn-{run}"),
    )
    .unwrap();
    append_runtime_run_events(
        db,
        run,
        &[(
            "chat.source_messages",
            json!({"message_ids":[source.message]}),
        )],
    )
    .unwrap();
    assert!(start_chat_runtime_run_sqlite(db, run, &token).unwrap());
    finalize_chat_runtime_run_sqlite(db, run, &token, status).unwrap();
}

fn plan(source: &Source, ready: bool) -> String {
    let goal = create_goal_sqlite(
        &source.db,
        &source.workspace,
        &source.room,
        CreateGoalRequest {
            title: format!("测试任务 {}", source.message),
            chat_room_id: Some(source.room.clone()),
            max_iterations: Some(20),
            background: Some(true),
            originating_user_msg_id: Some(source.message.clone()),
            completion_condition: None,
        },
    )
    .unwrap();
    set_goal_plan_sqlite(
        &source.db,
        &source.workspace,
        &goal.id,
        default_goal_trigger_plan(&goal.title),
    )
    .unwrap();
    let connection = open_session_connection(&source.db).unwrap();
    insert_goal_event_connection(
        &connection,
        &goal.id,
        "goal-role-consultation",
        "本轮角色协商",
        json!({
            "roles_ready":ready, "originating_user_msg_id":source.message,
        }),
    )
    .unwrap();
    goal.id
}

#[test]
fn completion_only_claims_the_originating_goal_in_the_same_workspace_and_room() {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("goals.db");
    let a = source(&db, "room-a", "message-a");
    let b = source(&db, "room-b", "message-b");
    let goal = plan(&a, true);
    chat(&a, "run-a", ChatTurnStatus::Completed);
    chat(&b, "run-b", ChatTurnStatus::Completed);
    assert_eq!(b.claim("run-b").unwrap(), None);
    assert_eq!(a.claim("run-b").unwrap(), None);
    assert_eq!(
        source(&db, "room-b", "message-a").claim("run-a").unwrap(),
        None
    );
    let mut other = source(&db, "room-a", "message-a");
    other.workspace = "other".into();
    assert_eq!(other.claim("run-a").unwrap(), None);
    assert_eq!(a.claim("run-a").unwrap(), Some(goal));
}

#[test]
fn two_concurrent_finishes_and_reopen_claim_exactly_once() {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("goals.db");
    let a = Arc::new(source(&db, "room", "message"));
    let goal = plan(&a, true);
    chat(&a, "run", ChatTurnStatus::Completed);
    let gate = Arc::new(Barrier::new(2));
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let (a, gate) = (a.clone(), gate.clone());
            std::thread::spawn(move || {
                gate.wait();
                a.claim("run").unwrap()
            })
        })
        .collect();
    let ids: Vec<_> = handles
        .into_iter()
        .filter_map(|h| h.join().unwrap())
        .collect();
    assert_eq!(ids, [goal.clone()]);
    drop(a);
    assert!(source(&db, "room", "message")
        .claim("run")
        .unwrap()
        .is_none());
    let connection = open_session_connection(&db).unwrap();
    let count: i64 = connection.query_row(
        "SELECT count(*) FROM goal_events WHERE goal_id=?1 AND event_type='goal-chat-start-claimed'",
        [goal], |row| row.get(0),
    ).unwrap();
    assert_eq!(count, 1);
}

#[test]
fn ambiguous_goals_for_one_origin_require_an_explicit_choice() {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("ambiguous.db");
    let origin = source(&db, "room", "duplicate");
    let id = plan(&origin, true);
    chat(&origin, "run", ChatTurnStatus::Completed);
    let connection = open_session_connection(&db).unwrap();
    connection.execute(
        "INSERT INTO goals(id, workspace_id, chat_room_id, title, status, max_iterations,
           current_iteration, background, originating_user_msg_id, completion_condition_json, created_at, updated_at)
         SELECT 'other', workspace_id, chat_room_id, title, status, max_iterations,
           current_iteration, background, originating_user_msg_id, completion_condition_json, created_at, updated_at
           FROM goals WHERE id=?1",
        [id],
    ).unwrap();
    assert!(origin.claim("run").unwrap().is_none());
}

#[test]
fn unready_stopped_and_failed_turns_never_start_automatically() {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("goals.db");
    for (name, status) in [
        ("unready", ChatTurnStatus::Completed),
        ("paused", ChatTurnStatus::Completed),
        ("manual", ChatTurnStatus::Completed),
        ("cancelled", ChatTurnStatus::Completed),
        ("failed", ChatTurnStatus::Failed),
        ("interrupted", ChatTurnStatus::Interrupted),
    ] {
        let origin = source(&db, "room", name);
        let goal = plan(&origin, name != "unready");
        chat(&origin, name, status);
        let connection = open_session_connection(&db).unwrap();
        if matches!(name, "paused" | "cancelled") {
            connection
                .execute("UPDATE goals SET status=?1 WHERE id=?2", [name, &goal])
                .unwrap();
        }
        if name == "manual" {
            insert_goal_event_connection(
                &connection,
                &goal,
                "goal-loop-started",
                "手动启动",
                json!({}),
            )
            .unwrap();
        }
        assert!(origin.claim(name).unwrap().is_none(), "{name}");
    }
}
