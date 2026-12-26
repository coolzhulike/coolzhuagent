//! 任务内编号、旧库迁移、派发与收尾必须共享同一个工作项身份。
use super::{scope, store::*, team_tools, FusionRole, FusionToolScope};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::Path;

fn plan(path: &Path, task: &str) {
    fusion_task_insert(path, task, "team", "room", "ws", None, None, "{}").unwrap();
    fusion_work_items_replace(
        path,
        task,
        &[
            json!({"title":task, "acceptance_criteria":[task]}),
            json!({"id":"shared", "title":format!("check-{task}"), "depends_on":["wi-1"]}),
        ],
    )
    .unwrap();
}

fn item(path: &Path, task: &str, id: &str) -> FusionWorkItemRow {
    fusion_work_items_for_task(path, task)
        .unwrap()
        .into_iter()
        .find(|item| item.id == id)
        .expect("本任务应有该工作项")
}

async fn invoke(path: &Path, task: &str, run: &str, name: &str, args: Value) -> String {
    let host = FusionToolScope {
        team_id: "team".into(),
        room_id: "room".into(),
        workspace_id: "ws".into(),
        db_path: path.to_owned(),
        role: FusionRole::Host,
        brief_id: None,
        task_id: (!task.is_empty()).then(|| task.into()),
        host_web_access: false,
        querier_is_separate: true,
        task_title_hint: None,
        run_id: run.into(),
    };
    let response = scope(host, team_tools::execute(name, &args)).await.unwrap();
    super::clear_run_task(run);
    response.status
}

#[test]
fn local_numbers_survive_reopen_and_invalid_replan() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("session.db");
    plan(&db, "a");
    plan(&db, "b");
    for task in ["a", "b"] {
        assert_eq!(item(&db, task, "wi-1").title, task);
        assert_eq!(
            item(&db, task, "wi-1").acceptance_json,
            json!([task]).to_string()
        );
        assert_eq!(item(&db, task, "shared").title, format!("check-{task}"));
    }
    assert!(fusion_work_items_replace(
        &db,
        "a",
        &[
            json!({"title":"first"}),
            json!({"id":" wi-1 ","title":"collision"}),
        ]
    )
    .is_err());
    assert_eq!(item(&db, "a", "wi-1").title, "a");
    assert_eq!(item(&db, "b", "wi-1").title, "b");
}

#[tokio::test]
async fn verdicts_and_dependencies_are_scoped_to_the_task() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("session.db");
    plan(&db, "a");
    plan(&db, "b");
    let dispatch = json!({"work_item_id":"shared","to":"executor","objective":"check"});
    assert_eq!(
        invoke(
            &db,
            "a",
            "run-a",
            "team_accept",
            json!({"work_item_id":"wi-1","verdict":"accept"})
        )
        .await,
        "ok"
    );
    assert_eq!(
        invoke(&db, "b", "run-b", "team_dispatch", dispatch.clone()).await,
        "failed"
    );
    assert_eq!(
        invoke(&db, "a", "run-a", "team_dispatch", dispatch).await,
        "ok"
    );
    assert_eq!(item(&db, "a", "shared").status, "running");
    assert_eq!(item(&db, "b", "shared").status, "pending");
    assert_eq!(
        invoke(
            &db,
            "b",
            "run-b",
            "team_accept",
            json!({"work_item_id":"wi-1","verdict":"rework","reason":"retry"})
        )
        .await,
        "ok"
    );
    assert_eq!(item(&db, "a", "wi-1").status, "done");
    assert_eq!(item(&db, "a", "wi-1").retry_count, 0);
    assert_eq!(item(&db, "b", "wi-1").retry_count, 1);
    assert_eq!(
        invoke(
            &db,
            "a",
            "run-a",
            "team_accept",
            json!({"work_item_id":"shared","verdict":"accept"})
        )
        .await,
        "ok"
    );
    assert_eq!(fusion_task_get(&db, "a").unwrap().unwrap().status, "done");
    assert_ne!(fusion_task_get(&db, "b").unwrap().unwrap().status, "done");
}

#[tokio::test]
async fn cancellation_and_sweep_preserve_another_tasks_live_brief() {
    for action in ["task", "run", "sweep"] {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("session.db");
        for task in ["a", "b"] {
            plan(&db, task);
            let input = json!({"work_item_id":"wi-1","to":"executor","objective":task});
            assert_eq!(invoke(&db, task, task, "team_dispatch", input).await, "ok");
            let brief = fusion_briefs_queued(&db, "room", "team")
                .unwrap()
                .pop()
                .unwrap();
            assert_eq!(brief.task_id.as_deref(), Some(task));
            assert!(fusion_brief_claim(&db, &brief.id, task).unwrap());
        }
        match action {
            "task" => assert_eq!(fusion_briefs_cancel_for_task(&db, "a", None).unwrap(), 1),
            "run" => assert_eq!(
                fusion_briefs_cancel_for_run(&db, "room", "team", "a").unwrap(),
                1
            ),
            _ => assert_eq!(
                fusion_recovery_sweep(&db, &["b".into()])
                    .unwrap()
                    .work_items,
                1
            ),
        }
        assert_eq!(item(&db, "a", "wi-1").status, "pending");
        assert_eq!(item(&db, "b", "wi-1").status, "running");
    }
}

#[test]
fn upgrading_v34_preserves_history_and_delivery_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("session.db");
    {
        let c = Connection::open(&db).unwrap();
        apply_session_migration_v31(&c).unwrap();
        apply_session_migration_v33(&c).unwrap();
        apply_session_migration_v34(&c).unwrap();
        c.execute_batch("
            INSERT INTO fusion_work_items(id,task_id,title,status,retry_count,last_evidence_json,created_at,updated_at)
            VALUES('wi-1','legacy','old','done',2,'[42]',1,2);
            INSERT INTO fusion_recovery_notices(id,room_id,team_id,status,created_at,delivered_run_id,delivered_at)
            VALUES('n','room','team','delivered',1,'owner',5);
            INSERT INTO fusion_decision_resumes(decision_id,task_id,room_id,team_id,state,answer_json,created_at,updated_at,finished_at)
            VALUES('d','legacy','room','team','done','{}',1,2,3);
        ").unwrap();
    }
    plan(&db, "new");
    let legacy = item(&db, "legacy", "wi-1");
    assert_eq!(
        (
            legacy.title.as_str(),
            legacy.retry_count,
            legacy.status.as_str()
        ),
        ("old", 2, "done")
    );
    assert_eq!(item(&db, "new", "wi-1").title, "new");
    let c = Connection::open(&db).unwrap();
    assert_eq!(
        c.query_row(
            "SELECT last_evidence_json FROM fusion_work_items WHERE task_id='legacy' AND id='wi-1'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "[42]"
    );
    assert_eq!(
        c.query_row(
            "SELECT delivered_run_id FROM fusion_recovery_notices WHERE id='n'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "owner"
    );
    assert_eq!(
        c.query_row(
            "SELECT finished_at FROM fusion_decision_resumes WHERE decision_id='d'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        3
    );
}

#[tokio::test]
async fn bound_run_wins_over_latest_task_and_only_claims_its_own_queue() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("session.db");
    plan(&db, "a");
    plan(&db, "z");
    let run = "bound-first-plan";
    super::bind_run_task(run, "a");
    let args = json!({"work_item_id":" wi-1 ","to":"executor","objective":"first"});
    assert_eq!(invoke(&db, "", run, "team_dispatch", args).await, "ok");
    let queued = fusion_briefs_queued_for_run(&db, "room", "team", Some(run)).unwrap();
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].task_id.as_deref(), Some("a"));
    assert!(
        fusion_briefs_queued_for_run(&db, "room", "team", Some("other"))
            .unwrap()
            .is_empty()
    );
    assert!(!fusion_brief_claim(&db, &queued[0].id, "other").unwrap());
    assert_eq!(
        fusion_recovery_sweep(&db, &[run.into()])
            .unwrap()
            .work_items,
        0
    );
    assert_eq!(item(&db, "a", "wi-1").status, "running");
    assert_eq!(item(&db, "z", "wi-1").status, "pending");
    assert_eq!(fusion_recovery_sweep(&db, &[]).unwrap().work_items, 1);
    let notices = fusion_recovery_notices_claim(&db, "room", "team", "next").unwrap();
    assert_eq!(notices.len(), 1);
    let data: Value = serde_json::from_str(&notices[0].payload_json).unwrap();
    assert_eq!(data["work_items"], json!(["wi-1"]));
    assert_eq!(
        data["work_item_refs"],
        json!([{"task_id":"a","work_item_id":"wi-1"}])
    );
}
