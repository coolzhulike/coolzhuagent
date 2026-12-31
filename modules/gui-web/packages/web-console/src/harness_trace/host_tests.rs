use super::{
    calls,
    host::Observation,
    verifier::{self, Check},
};
use crate::{
    tool_dispatch_settlement::ToolDispatchSettlement as Settlement,
    tool_invocation_identity::ModelToolIdentity, FrozenParentContext, ToolOutcome,
    ToolOutcomeStatus,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

struct Fixture {
    _dir: tempfile::TempDir,
    db: PathBuf,
    parent: FrozenParentContext,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("fixture.sqlite");
        let ws = crate::workspace_identity(dir.path());
        crate::create_chat_runtime_run_sqlite(&db, "run", "claim", &ws, Some("a"), "room", "turn")
            .unwrap();
        crate::start_chat_runtime_run_sqlite(&db, "run", "claim").unwrap();
        let mut parent = FrozenParentContext::new(
            "verify",
            &ws,
            Some("room"),
            Some("a"),
            Some("turn"),
            Some("run"),
        )
        .unwrap();
        parent.runtime_db_path = Some(db.clone());
        let fixture = Self {
            _dir: dir,
            db,
            parent,
        };
        fixture
            .open()
            .execute_batch(
                "INSERT INTO sessions(id,name,provider,model,api_key_ref,created_at,updated_at)
            VALUES('a','agent','local','fixture','',0,0);",
            )
            .unwrap();
        fixture
    }
    fn open(&self) -> Connection {
        Connection::open(&self.db).unwrap()
    }
    fn admit(&self, source: &str, name: &str) -> (String, Settlement) {
        let owner = identity(source);
        let id = owner.execution_id.clone();
        let mut receipt = Settlement::admit_with_source(
            self.db.clone(),
            id.clone(),
            Some("run".into()),
            name.into(),
            "digest".into(),
            None,
            Some(&owner),
        )
        .unwrap();
        receipt.observation = Observation::capture(
            Some(&self.parent),
            Some("room"),
            Some("a"),
            Some("turn"),
            &id,
        );
        assert!(receipt.observation.is_some());
        (id, receipt)
    }
    fn verify(&self, id: &str) -> Value {
        calls(&self.open(), "run")
            .unwrap()
            .into_iter()
            .find(|c| c["call_id"] == id)
            .unwrap()["verification"]
            .clone()
    }
}

fn identity(key: &str) -> ModelToolIdentity {
    ModelToolIdentity::from_source(Some("run"), key, "same-provider-id").unwrap()
}

fn result(tool: &str, output: String) -> ToolOutcome {
    ToolOutcome {
        call_id: "internal".into(),
        tool_name: tool.into(),
        status: ToolOutcomeStatus::Ok,
        output: Value::String(output),
        summary_text: "PRIVATE".into(),
        elapsed_ms: 0,
        permission_gate: runtime::PermissionGateReport::deny(
            runtime::PermissionMode::ReadOnly,
            "placeholder",
        ),
        evidence: None,
    }
}
fn execute(tool: &str, input: &Value) -> ToolOutcome {
    result(tool, tools::execute_tool(tool, input).unwrap())
}

#[test]
fn independent_readback_rejects_success_after_replacement_and_cross_scope_replay() {
    let f = Fixture::new();
    let root = f.db.parent().unwrap();
    let path = root.join("PRIVATE.txt");
    let input = json!({"path":path,"content":"PRIVATE-token"});
    let actual = execute("write_file", &input);
    let check = || verifier::registry(root, &input, &actual).unwrap();
    assert!(check().passed);
    let (a, mut first) = f.admit("first", "write_file");
    first.observation.as_mut().unwrap().proof(check());
    first.finish("completed").unwrap();
    std::fs::write(&path, b"another").unwrap();
    assert!(!check().passed);
    let (b, mut second) = f.admit("second", "write_file");
    second.observation.as_mut().unwrap().proof(check());
    second.finish("completed").unwrap();
    assert_eq!(f.verify(&a)["verdict"], "verified");
    assert_eq!(f.verify(&b)["verdict"], "goal_failed");
    assert_eq!(f.verify(&b)["expected"], "file_content");
    assert_eq!(f.verify(&b)["host"]["passed"], false);
    let db = f.open();
    let raw: String = db
        .query_row(
            "SELECT host_check FROM tool_calls WHERE tool_call_id=?1",
            [&a],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!raw.contains("PRIVATE") && raw.len() <= super::host::MAX_BYTES);
    assert!(!calls(&db, "run")
        .unwrap()
        .iter()
        .any(|c| c.to_string().contains("PRIVATE")));
    db.execute(
        "UPDATE tool_calls SET host_check=?1 WHERE tool_call_id=?2",
        params![raw, b],
    )
    .unwrap();
    assert_eq!(f.verify(&b)["verdict"], "unverified");
    for field in [
        "workspace_id",
        "chat_room_id",
        "session_id",
        "legacy_turn_id",
    ] {
        let original: String = db
            .query_row(&format!("SELECT {field} FROM runtime_runs"), [], |r| {
                r.get(0)
            })
            .unwrap();
        db.execute(&format!("UPDATE runtime_runs SET {field}='elsewhere'"), [])
            .unwrap();
        assert_eq!(f.verify(&a)["verdict"], "unverified");
        db.execute(&format!("UPDATE runtime_runs SET {field}=?1"), [original])
            .unwrap();
    }
    for broken in [
        "{".to_string(),
        raw.replace("true", "false"),
        "x".repeat(2048),
    ] {
        db.execute(
            "UPDATE tool_calls SET host_check=?1 WHERE tool_call_id=?2",
            params![broken, a],
        )
        .unwrap();
        assert_eq!(f.verify(&a)["verdict"], "unverified");
    }
}

#[test]
fn edit_artifact_requires_independent_version_and_bounded_readback() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("artifact.txt");
    std::fs::write(&file, "旧 旧").unwrap();
    let mut input = json!({"path":file,"old_string":"旧","new_string":"新","replace_all":true,
        "expected_version":runtime::file_content_version("旧 旧".as_bytes()).sha256});
    let edited = execute("edit_file", &input);
    let proof = verifier::registry(root.path(), &input, &edited).unwrap();
    assert!(proof.passed && proof.check == Check::ArtifactVersion);
    let other = tempfile::tempdir().unwrap();
    assert!(verifier::registry(other.path(), &input, &edited).is_none());
    std::fs::write(&file, "新 旧").unwrap();
    assert!(
        !verifier::registry(root.path(), &input, &edited)
            .unwrap()
            .passed
    );
    std::fs::write(&file, vec![0u8; 1024 * 1024 + 1]).unwrap();
    assert!(verifier::registry(root.path(), &input, &edited).is_none());
    input["expected_version"] = json!("old");
    assert!(verifier::registry(root.path(), &input, &edited).is_none());
}

#[test]
fn spill_integrity_cannot_validate_an_unchecked_tool() {
    let f = Fixture::new();
    let (id, mut settlement) = f.admit("long", "read_file");
    let text = "PRIVATE-data".repeat(1100);
    let output = crate::tool_result_spill::with_observation(
        text.clone(),
        Some(&f.db),
        false,
        settlement.observation.as_mut(),
    );
    assert!(output.ends_with(&text));
    settlement.finish("completed").unwrap();
    assert_eq!(f.verify(&id)["host"]["saved_artifact"], true);
    assert_eq!(f.verify(&id)["verdict"], "unverified");
    let root = f.db.parent().unwrap().join("tool-results");
    let blob = crate::content_blob_store::put(&root, text.as_bytes(), "txt").unwrap();
    std::fs::write(&blob.path, "lost").unwrap();
    assert_eq!(verifier::stored(&root, &blob, text.as_bytes()), Some(false));
}

fn process_sample(
    root: &Path,
    command: &str,
    code: Option<i32>,
    interrupted: bool,
) -> (Value, ToolOutcome) {
    let input = json!({"command":command,"cwd":root});
    let receipt = runtime::ProcessExecutionReceipt {
        id: "process".into(),
        shell: "shell".into(),
        command: command.into(),
        cwd: root.canonicalize().unwrap().to_string_lossy().into_owned(),
        timeout_ms: 100,
        started_at_unix_ms: 10,
        finished_at_unix_ms: 11,
        exit_code: code,
        interrupted,
    };
    let output = json!({"executionReceipt":receipt,"interrupted":interrupted,"stdout":"all tests passed PRIVATE"});
    (input, result("PowerShell", output.to_string()))
}

#[test]
fn zero_exit_requires_foreground_matching_process_and_no_interruption() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let (mut input, mut ok) = process_sample(root, "cargo test --locked", Some(0), false);
    let checked = verifier::registry(root, &input, &ok).unwrap();
    assert!(checked.passed && checked.check == Check::TestExit);
    input["command"] = json!("other");
    assert!(verifier::registry(root, &input, &ok).is_none());
    input["command"] = json!("cargo test --locked");
    ok.tool_name = "mcp__fake".into();
    assert!(verifier::registry(root, &input, &ok).is_none());
    let (input, compound) = process_sample(root, "cargo test; exit 0", Some(0), false);
    assert_eq!(
        verifier::registry(root, &input, &compound).unwrap().check,
        Check::ProcessExit
    );
    let (input, missing) = process_sample(root, "cargo test", None, false);
    assert!(verifier::registry(root, &input, &missing).is_none());
    for (code, interrupted) in [(None, true), (Some(0), true), (Some(7), false)] {
        let (input, outcome) = process_sample(root, "cargo test", code, interrupted);
        assert!(!verifier::registry(root, &input, &outcome).unwrap().passed);
    }
}

#[cfg(windows)]
#[test]
fn real_process_status_is_not_parsed_from_the_command_output() {
    let root = tempfile::tempdir().unwrap();
    for code in [0, 4] {
        let input = json!({"command":format!("Write-Output 'exitCode=0'; exit {code}"),"cwd":root.path(),"timeout":15});
        let proof =
            verifier::registry(root.path(), &input, &execute("PowerShell", &input)).unwrap();
        assert_eq!(proof.exit_code, Some(code));
        assert_eq!(proof.passed, code == 0);
    }
}

#[tokio::test]
async fn parallel_children_share_provider_id_but_never_settle_each_other() {
    use crate::execution_service::{ExecutionService, ExecutionSpec, Source, TurnRunner};
    use std::sync::Arc;
    let f = Fixture::new();
    let (a, mut one) = f.admit("a", "Agent");
    let (b, mut two) = f.admit("b", "Agent");
    let ws = f.parent.workspace_id.as_str().to_owned();
    let spec = |id: &str| ExecutionSpec {
        id: format!("child-execution:{id}"),
        workspace_id: ws.clone(),
        room_id: "room".into(),
        session_id: "a".into(),
        provider: "OpenAI".into(),
        model: "fixture".into(),
        source: Source::SessionTool,
        source_id: id.into(),
        parent_run_id: Some("run".into()),
        parent_execution_id: None,
        call_id: Some(id.into()),
        summary: "PRIVATE".into(),
        deadline_ms: crate::unix_timestamp_millis() as u64 + 20_000,
    };
    let rendezvous = tokio::sync::Barrier::new(2);
    let cancel = Arc::new(crate::ChatTurnCancellation::new());
    let finished = tokio::sync::Notify::new();
    let first = TurnRunner::run(
        &f.db,
        spec(&a),
        Arc::new(crate::ChatTurnCancellation::new()),
        async {
            rendezvous.wait().await;
            let id = spec(&b).id;
            assert!(ExecutionService::cancel(&f.db, "wrong", &id).is_err());
            ExecutionService::cancel(&f.db, &ws, &id).unwrap();
            finished.notify_one();
            Ok::<_, String>("PRIVATE")
        },
        |s| s.to_string(),
    );
    let other = TurnRunner::run(
        &f.db,
        spec(&b),
        cancel.clone(),
        async {
            rendezvous.wait().await;
            finished.notified().await;
            assert!(cancel.is_requested());
            Err::<(), _>("停止等待".to_string())
        },
        |_| String::new(),
    );
    let (first, other) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        tokio::join!(first, other)
    })
    .await
    .unwrap();
    assert!(first.is_ok() && other.is_err());
    one.finish("completed").unwrap();
    two.finish("cancelled_outcome_unknown").unwrap();
    assert_eq!(f.verify(&a)["host"]["child_state"], "completed");
    assert_eq!(f.verify(&a)["verdict"], "unverified");
    assert_eq!(f.verify(&b)["host"]["child_id"], spec(&b).id);
    assert_eq!(f.verify(&b)["host"]["child_state"], "unknown");
    assert_eq!(f.verify(&b)["verdict"], "delivery_unknown");
    assert!(!f.verify(&a).to_string().contains("PRIVATE"));
    assert!(two.finish("completed").is_err());
    let db = f.open();
    db.execute(
        "UPDATE execution_index SET state='completed' WHERE id=?1",
        [spec(&b).id],
    )
    .unwrap();
    assert_eq!(f.verify(&b)["host"]["child_state"], "unknown");
    db.execute(
        "UPDATE execution_index SET spec_json=?1 WHERE id=?2",
        params![serde_json::to_string(&spec(&b)).unwrap(), spec(&a).id],
    )
    .unwrap();
    assert!(f.verify(&a)["host"]["child_id"].is_null());
    let replay = TurnRunner::run(
        &f.db,
        spec(&a),
        cancel,
        async { panic!("重复任务不应进入执行") },
        |_: &()| String::new(),
    )
    .await;
    assert!(replay.is_err());
}

#[test]
fn approval_reference_belongs_to_frozen_dispatch_even_after_drop_or_late_result() {
    let f = Fixture::new();
    let (a, mut first) = f.admit("first", "dsh__code__test");
    let (b, second) = f.admit("second", "dsh__code__test");
    first.handoff_approval().unwrap();
    drop(second);
    assert_eq!(f.verify(&a)["host"]["approval_id"], a);
    assert_eq!(f.verify(&a)["verdict"], "unverified");
    assert!(f.verify(&b)["host"]["approval_id"].is_null());
    assert_eq!(f.verify(&b)["verdict"], "delivery_unknown");
    assert!(first.finish("completed").is_err());
    let owner = identity("first");
    assert!(Settlement::admit_with_source(
        f.db.clone(),
        a.clone(),
        Some("run".into()),
        "dsh__code__test".into(),
        "another".into(),
        None,
        Some(&owner)
    )
    .is_err());
    let db = f.open();
    db.execute(
        "UPDATE tool_calls SET host_check=(SELECT host_check FROM tool_calls WHERE tool_call_id=?1)
        WHERE tool_call_id=?2",
        params![a, b],
    )
    .unwrap();
    assert!(f.verify(&b)["host"].is_null());
    assert!(
        Observation::capture(Some(&f.parent), Some("room"), Some("a"), Some("other"), &a).is_none()
    );
}

#[tokio::test]
async fn registry_dispatch_persists_real_file_verification_with_the_terminal_call() {
    struct Workspace(PathBuf);
    impl Drop for Workspace {
        fn drop(&mut self) {
            crate::workspace_state().lock().unwrap().current = self.0.clone();
        }
    }
    let _guard = crate::tests::config_test_guard();
    let _open = crate::tests::DevOpenPermissionsTestGuard::enable();
    let f = Fixture::new();
    let root = f.db.parent().unwrap();
    let _workspace = Workspace(std::mem::replace(
        &mut crate::workspace_state().lock().unwrap().current,
        root.into(),
    ));
    let input = json!({"path":root.join("out.txt"),"content":"PRIVATE"});
    let result = crate::tool_invocation_identity::scope(
        "dispatch".into(),
        crate::run_model_tool_dispatch_for_session_with_identity(
            "write_file",
            &input,
            Some("a"),
            Some("same-provider-id"),
            Some("turn"),
            Some("room"),
            Some(&f.parent),
            None,
        ),
    )
    .await
    .unwrap();
    assert_eq!(result.status, "ok", "{:?}", result.notes);
    let trace = f.verify(&identity("dispatch").execution_id);
    assert_eq!(trace["host"]["agent_id"], "a", "{trace}");
    assert_eq!(trace["verdict"], "verified", "{trace}");
}

#[cfg(windows)]
#[test]
fn interrupted_real_process_cannot_pass_an_action_check() {
    use runtime::managed_process::{with_execution_control, ExecutionControl};
    let f = Fixture::new();
    let root = f.db.parent().unwrap();
    let ready = root.join("started");
    let input = json!({"command":"[IO.File]::WriteAllText((Join-Path (Get-Location) 'started'), 'ready'); Start-Sleep -Seconds 15","cwd":root,"timeout":20});
    let control = ExecutionControl::new(Some(std::time::Duration::from_secs(10)), None);
    let cancel = control.clone();
    let outcome = std::thread::scope(|scope| {
        let worker =
            scope.spawn(|| with_execution_control(control, || execute("PowerShell", &input)));
        let start = std::time::Instant::now();
        while !ready.is_file() && !worker.is_finished() && start.elapsed().as_secs() < 8 {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        cancel.cancel();
        worker.join().unwrap()
    });
    assert!(ready.is_file());
    let proof = verifier::registry(root, &input, &outcome).unwrap();
    assert!(proof.interrupted && !proof.passed);
    let (id, mut receipt) = f.admit("interrupted", "PowerShell");
    receipt.observation.as_mut().unwrap().proof(proof);
    receipt.finish("failed").unwrap();
    assert_eq!(f.verify(&id)["verdict"], "delivery_unknown");
}
