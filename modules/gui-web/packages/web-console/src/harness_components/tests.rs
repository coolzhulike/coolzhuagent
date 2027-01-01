use super::*;
use crate::multimodal_input::tests::IsolatedState;
use std::sync::Arc;

fn admission(
    state: &IsolatedState,
    run: &str,
    room: &str,
    session: &str,
    host: bool,
) -> (String, Vec<AgentSessionDto>, FrozenParentContext) {
    let db = crate::default_session_sqlite_path();
    let ws = crate::workspace_identity(&crate::active_workspace_path());
    let targets = vec![state.agent("target-text"), state.agent("default-vision")];
    let turn = format!("turn-{run}");
    crate::create_chat_runtime_run_sqlite(&db, run, "claim", &ws, Some(session), room, &turn)
        .unwrap();
    let mut parent = FrozenParentContext::new(
        "test",
        &ws,
        Some(room),
        Some(session),
        Some(&turn),
        Some(run),
    )
    .unwrap();
    parent.runtime_db_path = Some(db.clone());
    let policy = crate::harness_policy::capture(&db, &ws);
    crate::append_runtime_run_event(&db, run, "chat.harness_policy", json!(policy.stamp)).unwrap();
    crate::append_runtime_run_event(
        &db,
        run,
        "chat.target_agents",
        json!({"agent_ids":["target-text","default-vision"]}),
    )
    .unwrap();
    parent.harness_policy = Some(Arc::new(policy));
    if host {
        let snapshots = targets
            .iter()
            .map(|agent| {
                (
                    agent.id.clone(),
                    Arc::new(
                        crate::host_child_agent::HostModelSnapshot::capture(
                            agent,
                            Some(room),
                            &parent,
                        )
                        .unwrap(),
                    ),
                )
            })
            .collect();
        parent.host_model_snapshots = Arc::new(snapshots);
    }
    (ws, targets, parent)
}
fn request(ws: &str, run: &str) -> Compare {
    Compare {
        workspace_id: ws.into(),
        room_id: "one".into(),
        agent_id: "target-text".into(),
        from_run_id: "before".into(),
        to_run_id: run.into(),
    }
}

#[test]
fn snapshot_is_per_target_bound_to_the_original_scope_and_never_resampled() {
    let _guard = crate::tests::config_test_guard();
    let state = IsolatedState::install("http://127.0.0.1:1/v1");
    let (ws, mut agents, parent) = admission(&state, "before", "one", "primary", true);
    agents[0].name = "PRIVATE-PROMPT".into();
    let db = crate::open_session_connection(&crate::default_session_sqlite_path()).unwrap();
    record(&parent, &agents, "other").unwrap();
    assert!(for_run(&db, &ws, "one", "before").unwrap().is_none());
    record(&parent, &agents, "claim").unwrap();
    let a = for_run(&db, &ws, "one", "before").unwrap().unwrap();
    assert_eq!(a.targets.len(), 2);
    assert_ne!(a.targets["target-text"][0], a.targets["default-vision"][0]);
    assert!(!json!(a).to_string().contains("PRIVATE"));
    assert!(!json!(a).to_string().contains("127.0.0.1"));
    assert_eq!(a.targets["target-text"][2].boundary, "bounded_policy");
    assert_eq!(a.targets["target-text"][6].boundary, "review_required");
    for (_, mut targets, p) in [
        admission(&state, "after", "one", "primary", true),
        admission(&state, "wrong", "one", "elsewhere", true),
        admission(&state, "room", "two", "primary", true),
        admission(&state, "partial", "one", "primary", false),
    ] {
        targets[0].name = "new prompt".into();
        record(&p, &targets, "claim").unwrap();
    }
    record(&parent, &[], "claim").unwrap();
    agents[0].name = "new prompt".into();
    record(&parent, &agents, "claim").unwrap();
    assert_eq!(
        for_run(&db, &ws, "one", "before").unwrap().unwrap().digest,
        a.digest
    );
    let changes = compare(&db, &ws, &request(&ws, "after")).unwrap();
    assert_eq!(changes["changes"].as_array().unwrap().len(), 8);
    assert_eq!(changes["changes"][0]["status"], "changed");
    assert_eq!(changes["changes"][2]["status"], "same");
    assert_eq!(
        compare(&db, &ws, &request(&ws, "partial")).unwrap()["changes"][3]["status"],
        "unknown"
    );
    for bad in ["wrong", "room", "absent"] {
        assert!(compare(&db, &ws, &request(&ws, bad)).is_err());
    }
    let mut bad = request(&ws, "after");
    assert!(compare(&db, "wrong", &bad).is_err());
    bad.agent_id = "not-selected".into();
    assert!(compare(&db, &ws, &bad).is_err());
    let dep = Dependency {
        room_id: "one".into(),
        run_id: "before".into(),
        agent_id: "target-text".into(),
        digest: a.digest.clone(),
        component: MemoryPolicy,
    };
    dep.verify(&db, &ws, &a.policy).unwrap();
    let partial = for_run(&db, &ws, "one", "partial").unwrap().unwrap();
    assert!(Dependency {
        run_id: "partial".into(),
        digest: partial.digest,
        ..dep
    }
    .verify(&db, &ws, &a.policy)
    .is_err());
}

#[test]
fn missing_or_repeated_components_corrupted_digest_and_cross_run_copy_are_never_filled_in() {
    let _guard = crate::tests::config_test_guard();
    let state = IsolatedState::install("http://127.0.0.1:1/v1");
    let (ws, targets, parent) = admission(&state, "before", "one", "primary", true);
    record(&parent, &targets, "claim").unwrap();
    let db = crate::open_session_connection(&crate::default_session_sqlite_path()).unwrap();
    let raw = event(&db, "before", EVENT).unwrap().unwrap();
    let mut short: Value = serde_json::from_str(&raw).unwrap();
    short["targets"]["target-text"]
        .as_array_mut()
        .unwrap()
        .pop();
    let mut duplicate: Value = serde_json::from_str(&raw).unwrap();
    duplicate["targets"]["target-text"][0] = duplicate["targets"]["target-text"][1].clone();
    for bad in [
        "{".into(),
        short.to_string(),
        duplicate.to_string(),
        raw.replace("read_only", "bounded_policy"),
        "x".repeat(MAX_BYTES + 1),
    ] {
        db.execute(
            "UPDATE runtime_run_events SET payload_json=?1 WHERE event_type=?2",
            params![bad, EVENT],
        )
        .unwrap();
        assert!(for_run(&db, &ws, "one", "before").unwrap().is_none());
    }
    db.execute(
        "UPDATE runtime_run_events SET payload_json=?1 WHERE event_type=?2",
        params![raw, EVENT],
    )
    .unwrap();
    let (_, _, other) = admission(&state, "after", "one", "primary", true);
    crate::append_runtime_run_event(
        other.runtime_db_path.as_ref().unwrap(),
        "after",
        EVENT,
        serde_json::from_str(&raw).unwrap(),
    )
    .unwrap();
    assert!(for_run(&db, &ws, "one", "after").unwrap().is_none());
    crate::append_runtime_run_event(
        other.runtime_db_path.as_ref().unwrap(),
        "before",
        EVENT,
        serde_json::from_str(&raw).unwrap(),
    )
    .unwrap();
    assert!(for_run(&db, &ws, "one", "before").unwrap().is_none());
}

#[test]
fn damaged_skill_selection_and_missing_skill_are_not_disabled_skills() {
    let _guard = crate::tests::config_test_guard();
    let state = IsolatedState::install("http://127.0.0.1:1/v1");
    let agent = state.agent("target-text");
    let mut settings = crate::session_model_settings_for(&agent.id);
    settings.enable_llm_tools = Some(true);
    settings.llm_tool_exposure = Some("all".into());
    let path = crate::active_workspace_path().join(".coolzhu/skill-enablement.json");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    assert_eq!(
        crate::skill_catalog::guidance_digest(&agent.id, &settings),
        Ok(None)
    );
    for bad in ["{", r#"{"target-text":["missing-for-fixture"]}"#] {
        std::fs::write(&path, bad).unwrap();
        assert!(crate::skill_catalog::guidance_digest(&agent.id, &settings).is_err());
    }
}

#[test]
fn preview_and_publication_require_exact_origin_and_rollback_keeps_the_old_manifest() {
    use crate::harness_policy::{read, transition};
    let _guard = crate::tests::config_test_guard();
    let state = IsolatedState::install("http://127.0.0.1:1/v1");
    let (ws, agents, parent) = admission(&state, "before", "one", "primary", true);
    record(&parent, &agents, "claim").unwrap();
    let mut db = crate::open_session_connection(&crate::default_session_sqlite_path()).unwrap();
    let original = for_run(&db, &ws, "one", "before").unwrap().unwrap();
    let good = json!({"workspace_id":ws,"expected_revision":0,"change":{"replace":{"recall":{"max_beads":3}}},
        "source":{"room_id":"one","agent_id":"target-text","run_id":"before","component":"memory_policy","digest":original.digest}});
    for (field, bad) in [
        ("room_id", "wrong"),
        ("run_id", "wrong"),
        ("component", "plugins"),
        ("agent_id", "unknown"),
        ("digest", "tampered"),
    ] {
        let mut req = good.clone();
        req["source"][field] = json!(bad);
        for publish in [false, true] {
            let err = transition(
                &mut db,
                &ws,
                serde_json::from_value(req.clone()).unwrap(),
                publish,
            )
            .unwrap_err();
            assert_eq!(err.0, StatusCode::CONFLICT);
        }
    }
    let preview = transition(
        &mut db,
        &ws,
        serde_json::from_value(good.clone()).unwrap(),
        false,
    )
    .unwrap();
    assert_eq!(read(&db, &ws, None).unwrap().stamp.revision, 0);
    let actual = transition(
        &mut db,
        &ws,
        serde_json::from_value(good.clone()).unwrap(),
        true,
    )
    .unwrap();
    assert_eq!(actual["active"]["digest"], preview["candidate_digest"]);
    let mut stale = good;
    stale["expected_revision"] = json!(1);
    assert!(transition(&mut db, &ws, serde_json::from_value(stale).unwrap(), true).is_err());
    let rollback = serde_json::from_value(
        json!({"workspace_id":ws,"expected_revision":1,"change":{"rollback":0}}),
    )
    .unwrap();
    transition(&mut db, &ws, rollback, true).unwrap();
    let current = read(&db, &ws, None).unwrap();
    assert_eq!(current.stamp.revision, 2);
    assert_eq!(current.stamp.digest, original.policy.digest);
    assert_eq!(
        for_run(&db, &ws, "one", "before").unwrap().unwrap().digest,
        original.digest
    );
}

#[test]
fn concurrent_policy_writers_cannot_share_one_expected_revision() {
    use crate::harness_policy::{read, transition};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("parallel.sqlite");
    let db = Connection::open(&path).unwrap();
    crate::initialize_session_schema(&db).unwrap();
    let ready = std::sync::Barrier::new(2);
    let attempt = |n: usize| {
        let mut con = Connection::open(&path).unwrap();
        let proposal = serde_json::from_value(json!({"workspace_id":"ws","expected_revision":0,
            "change":{"replace":{"recall":{"max_beads":n}}}}))
        .unwrap();
        ready.wait();
        transition(&mut con, "ws", proposal, true).map_err(|e| e.0)
    };
    let (a, b) = std::thread::scope(|s| {
        let a = s.spawn(|| attempt(2));
        let b = s.spawn(|| attempt(5));
        (a.join().unwrap(), b.join().unwrap())
    });
    assert_ne!(a.is_ok(), b.is_ok());
    assert_eq!(a.err().or_else(|| b.err()), Some(StatusCode::CONFLICT));
    assert_eq!(read(&db, "ws", None).unwrap().stamp.revision, 1);
}
