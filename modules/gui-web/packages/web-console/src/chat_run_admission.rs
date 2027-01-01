//! 聊天传输共享的真实运行接纳与非流式收尾；模型、工具和权限仍由既有执行链负责。
use std::{path::PathBuf, sync::Arc};
use crate::chat_submissions::Admission;
use crate::{ApiResult, ChatTurnCancellation, ChatTurnGuard, ChatTurnStatus, FrozenParentContext,
    PreparedChatDispatch, SendMessageResponse, root_execution_budget::{self, RootExecutionBudget}};

#[derive(Debug, serde::Serialize)]
pub(crate) struct ChatRunReceipt {
    pub(crate) turn_id: String,
    pub(crate) run_id: String,
    pub(crate) status: ChatTurnStatus,
}

pub(crate) struct AcceptedChatRun {
    pub(crate) turn_id: String,
    pub(crate) run_id: String,
    pub(crate) claim_token: String,
    pub(crate) db_path: PathBuf,
    pub(crate) cancellation: Arc<ChatTurnCancellation>,
    pub(crate) root_budget: RootExecutionBudget,
    pub(crate) parent: Option<FrozenParentContext>,
    pub(crate) guard: ChatTurnGuard,
}

pub(super) fn record_sources(
    db: &rusqlite::Connection,
    run: &crate::RuntimeRunRecord,
    events: &mut Vec<crate::RuntimeRunEventDto>,
    messages: Option<(&'static str, serde_json::Value)>,
    targets: serde_json::Value,
) -> ApiResult<Arc<crate::harness_policy::Snapshot>> {
    let snapshot = crate::harness_policy::capture_on(db, &run.workspace_id);
    let policy = ("chat.harness_policy", serde_json::json!(snapshot.stamp));
    let target = ("chat.target_agents", targets);
    for (kind, payload) in [Some(policy), messages, Some(target)].into_iter().flatten() {
        events.push(crate::append_runtime_run_event_deferred(db, &run.id, kind, payload)
            .map_err(crate::sqlite_api_error)?);
    }
    Ok(Arc::new(snapshot))
}

/// 在任何模型/工具执行之前建 durable run。SSE 和非流式使用同一个入口与 Drop 收尾。
pub(crate) fn accept(result: &PreparedChatDispatch, entry: &'static str) -> ApiResult<Admission<AcceptedChatRun>> {
    let root_budget = root_execution_budget::current().unwrap_or_else(||
        RootExecutionBudget::for_session(result.conversation_session_id.as_deref()));
    if root_budget.is_expired() {
        return Err(crate::api_error(crate::StatusCode::REQUEST_TIMEOUT, root_execution_budget::EXPIRED_REASON));
    }
    let turn_id = crate::new_chat_turn_id();
    let db_path = result.db_path.clone();
    let workspace_id = result.workspace_id.clone();
    let (run_id, claim_token) = crate::new_runtime_run_identifiers()
        .map_err(|error| crate::api_error(crate::StatusCode::INTERNAL_SERVER_ERROR, &error))?;
    // 摘要计算放在写锁外。新运行、收据与策略及来源必须一起提交，重放不再采样。
    let messages = crate::chat_insights::source_messages_event(&result.messages);
    let targets = serde_json::json!({"agent_ids":result.targets.iter().map(|agent| &agent.id).collect::<Vec<_>>()});
    let harness = match crate::admit_chat_with_context(
        &db_path, &run_id, &claim_token, &workspace_id, result.conversation_session_id.as_deref(),
        &result.chat_room_id, &turn_id, result.submission.as_ref(),
        |db, run, events| record_sources(db, &run, events, messages, targets),
    )? {
        Admission::Replay(receipt) => return Ok(Admission::Replay(receipt)),
        Admission::New(snapshot) => snapshot,
    };
    // 注册新回合之前清扫：仅在本房间无任何未终态回合时移除 `live-` 孤儿残留。
    crate::sweep_orphan_room_live_messages(&result.chat_room_id);
    let cancellation = crate::register_chat_turn_with_run(&turn_id, Some(run_id.clone()),
        result.conversation_session_id.clone(), result.chat_room_id.clone());
    crate::mark_live_turn_active(&turn_id, &result.chat_room_id, cancellation.clone());
    let mut guard = ChatTurnGuard::new_runtime(turn_id.clone(), run_id.clone(), claim_token.clone(), db_path.clone())
        .with_workspace_pin(Arc::clone(&result.workspace_pin));
    if let Some(scope) = crate::chat_run_scope_for(&workspace_id, &result.chat_room_id,
        result.conversation_session_id.as_deref(), &turn_id, &run_id) {
        guard = guard.with_scope(scope);
    }
    let mut parent = crate::frozen_parent_context_at(entry, &workspace_id, Some(&result.chat_room_id),
        result.conversation_session_id.as_deref(), Some(&turn_id), Some(&run_id));
    if let Some(parent) = parent.as_mut() {
        parent.harness_policy = Some(Arc::clone(&harness));
        parent.root_budget = Some(root_budget.clone());
        parent.runtime_db_path = Some(db_path.clone());
        parent.computer_use_turn_scope = result.computer_use_turn_scope.clone();
        if parent.computer_use_turn_scope.native_browser() {
            parent.native_browser_binding = Some(crate::native_browser_host::capture_panel_binding(parent));
        }
        let require_http_snapshot = crate::real_llm_enabled()
            && crate::chat_room_capabilities_sqlite(&db_path, &result.chat_room_id)
                .map_err(crate::sqlite_api_error)?.0;
        let mut snapshots = std::collections::HashMap::new();
        for agent in &result.targets {
            // 会话型后端有独立生命周期，不能用HTTP快照捕获失败阻断其已授权聊天。
            let http = crate::agent_session_backend::AgentSessionBackend::for_provider(&agent.provider)
                == crate::agent_session_backend::AgentSessionBackend::LlmHttp;
            match crate::host_child_agent::HostModelSnapshot::capture(
                agent, Some(&result.chat_room_id), parent,
            ) {
                Ok(snapshot) => { snapshots.insert(agent.id.clone(), Arc::new(snapshot)); }
                Err(error) => {
                    if require_http_snapshot && http {
                        return Err(crate::api_error(crate::StatusCode::CONFLICT,
                            &format!("无法冻结本轮会话 {} 的模型配置，未执行模型或工具：{error}", agent.id)));
                    }
                    crate::diag_log(&format!("[HOST-AGENT] 接纳时无法解析会话 {} 的子执行配置：{error}", agent.id));
                }
            }
        }
        parent.host_model_snapshots = Arc::new(snapshots);
        crate::dsh_web::capture_target_permissions(&mut parent.dsh_permission, &parent.dsh_bindings,
            &workspace_id, &result.targets, &result.chat_room_id, &db_path);
        crate::harness_components::record(parent, &result.targets, &claim_token)?;
    }
    crate::execution_service::ExecutionService::bind_chat(&db_path, &workspace_id, &run_id,
        Arc::clone(&cancellation)).map_err(|error|crate::api_error(crate::StatusCode::CONFLICT,&error))?;
    Ok(Admission::New(AcceptedChatRun { turn_id, run_id, claim_token, db_path, cancellation, root_budget, parent, guard }))
}

/// 主会话与发送目标是不同职责；目标只能来自本轮接纳记录，不在工具调用时补造。
pub(crate) fn target_is_admitted_on(connection: &rusqlite::Connection, run_id: &str, agent_id: &str)
    -> rusqlite::Result<bool> {
    let (count, encoded): (i64, Option<String>) = connection.query_row(
        "SELECT count(*),max(payload_json) FROM runtime_run_events WHERE run_id=?1 AND event_type='chat.target_agents'",
        [run_id], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let selected = match (count, encoded) {
        // 兼容旧接纳：没有发送目标记录时只承认真实主会话，不能扩到其它 Agent。
        (0, _) => connection.query_row("SELECT EXISTS(SELECT 1 FROM runtime_runs WHERE id=?1 AND session_id=?2)",
            rusqlite::params![run_id,agent_id], |row| row.get::<_, bool>(0))?,
        (1, Some(encoded)) => serde_json::from_str::<serde_json::Value>(&encoded).ok()
            .and_then(|value| value["agent_ids"].as_array().cloned())
            .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(agent_id))),
        _ => false,
    };
    Ok(selected && connection.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1)",
        [agent_id], |row| row.get::<_, bool>(0))?)
}

/// 普通聊天与接力采用相同的提交判决。内部调度使用无编号的兼容入口。
pub(crate) async fn dispatch(mut payload: crate::SendMessageRequest, relay: bool)
    -> ApiResult<crate::Json<SendMessageResponse>> {
    let submission = match crate::chat_submissions::prepare(&mut payload, relay)? {
        Admission::New(key) => key,
        Admission::Replay(receipt) => return Ok(crate::chat_submissions::replay(receipt)),
    };
    if !relay && crate::fusion::targets_include_fusion(&payload.target_agent_ids) {
        return crate::fusion::runtime::send(payload, submission).await;
    }
    let mut prepared = crate::prepare_chat_dispatch(payload)?;
    prepared.submission = submission;
    let dedup_key = prepared.dedup_key;
    let response = run_nonstream(prepared, relay).await;
    crate::release_dedup_key_on_failure(dedup_key, &response);
    response
}

pub(crate) async fn run_nonstream(result: PreparedChatDispatch, force_relay: bool)
    -> ApiResult<crate::Json<SendMessageResponse>> {
    let AcceptedChatRun { turn_id, run_id, claim_token, db_path, cancellation,
        root_budget, parent, mut guard } = match accept(&result, if force_relay { "chat-relay" } else { "chat-send" })? {
            Admission::New(run) => run,
            Admission::Replay(receipt) => return Ok(crate::chat_submissions::replay(receipt)),
        };
    let scoped_budget = root_budget.clone();
    root_execution_budget::scope(scoped_budget, Box::pin(async move {
        let accepted_agent_ids = result.targets.iter().map(|agent| agent.id.clone()).collect::<Vec<_>>();
        let initial_messages = result.messages.clone();
        let initial_tasks = result.tasks.clone();
        let goal_source = crate::chat_goal_start::Source::capture(&result);
        let work = async {
            if !crate::start_chat_runtime_run_sqlite(&db_path, &run_id, &claim_token).map_err(crate::sqlite_api_error)? {
                return Err(crate::api_error(crate::StatusCode::CONFLICT, "聊天运行已停止或不再属于当前执行者"));
            }
            // 用户输入先持久化；中断不会丢失输入，后续 append_once 沿用原消息 id 去重。
            crate::persist_chat_dispatch(&result.chat_room_id, result.conversation_session_id.as_deref(),
                &result.targets, result.messages.clone())?;
            crate::run_prepared_chat_dispatch(result, force_relay, parent).await
        };
        let outcome = crate::await_chat_turn(&cancellation,
            crate::CHAT_CANCELLATION.scope(cancellation.clone(), work)).await;
        let expired = root_budget.is_expired();
        let (mut response, requested) = match outcome {
            Ok(Ok(crate::Json(response))) => {
                let status = if response.execution_failed { ChatTurnStatus::Failed } else { ChatTurnStatus::Completed };
                (response, status)
            },
            failure => {
                let (reason, status) = if expired {
                    (root_execution_budget::EXPIRED_REASON.to_string(), ChatTurnStatus::Failed)
                } else if cancellation.is_timed_out() {
                    ("接力步骤执行时限已到，已停止本轮；可能发生的工具结果未确认，不自动重试。".to_string(), ChatTurnStatus::Failed)
                } else if cancellation.is_requested() {
                    ("本轮已停止；已经发生的工具结果仍保留，不自动重放。".to_string(), ChatTurnStatus::Interrupted)
                } else {
                    let detail = match failure {
                        Ok(Err(error)) => crate::api_error_message(error),
                        _ => "聊天执行等待已结束，结果未确认".to_string(),
                    };
                    (detail, ChatTurnStatus::Failed)
                };
                (SendMessageResponse { accepted_agent_ids, messages: initial_messages, tasks: initial_tasks,
                    notes: vec![reason], runtime: None, execution_failed: true, request_bindings: Vec::new() }, status)
            }
        };
        // 收尾不放进已到期的业务 timeout；提交失败明确返回 commit_pending。
        let status = guard.finish(if expired { ChatTurnStatus::Failed } else { requested });
        crate::chat_goal_start::after_chat(goal_source, &run_id, status);
        response.runtime = Some(ChatRunReceipt { turn_id, run_id, status });
        if status == ChatTurnStatus::Completed {
            crate::emit_backend_pet_event("chat.completed", Some("Chat response completed"), "chat");
        } else {
            crate::emit_backend_pet_event("chat.failed", response.notes.last().map(String::as_str), "chat");
        }
        Ok(crate::Json(response))
    })).await
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    // 过期预算必须在 durable runtime_run 建立前拒绝：库内不新增 run/事件，模型与工具零调用。
    #[tokio::test]
    async fn expired_root_budget_rejects_before_durable_run_side_effects() {
        let directory = tempfile::tempdir().unwrap();
        let db = directory.path().join("sessions.sqlite3");
        let connection = crate::open_session_connection(&db).unwrap();
        crate::initialize_session_schema(&connection).unwrap();
        let count = |table: &str| -> i64 {
            connection.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0)).unwrap()
        };
        assert_eq!(count("runtime_runs"), 0);
        assert_eq!(count("runtime_run_events"), 0);
        let dispatched = crate::PreparedChatDispatch {
            workspace_pin: Arc::new(crate::workspace_activity::pin_workspace().unwrap()),
            workspace_id: "w".into(),
            db_path: db.clone(),
            targets: Vec::new(),
            messages: Vec::new(),
            tasks: Vec::new(),
            user_content: String::new(),
            computer_use_turn_scope: crate::computer_use_turn_scope::ComputerUseTurnScope::default(),
            chat_room_id: "r".into(),
            conversation_session_id: None,
            attachment_count: 0,
            image_urls: Vec::new(),
            context_history: Vec::new(),
            context_rosters: BTreeMap::new(),
            calls_vision: false,
            calls_tool: false,
            reference_context: crate::ChatReferenceContext::new(Vec::new(), Vec::new(), "r".into(), "", &[]),
            goal_trigger: None,
            submission: None,
            dedup_key: None,
        };
        let expired = RootExecutionBudget::from_started_at(1, 1);
        assert!(expired.is_expired());
        // 真实 accept 入口：过期拒绝发生在建 run/落事件/登记回合之前。
        let outcome = root_execution_budget::scope(expired, async {
            accept(&dispatched, "chat-send")
        }).await;
        let (status, crate::Json(body)) = outcome.err().expect("过期预算必须拒绝接纳");
        assert_eq!(status, crate::StatusCode::REQUEST_TIMEOUT);
        assert_eq!(body.error, root_execution_budget::EXPIRED_REASON);
        assert_eq!(count("runtime_runs"), 0, "拒绝后不得新增 durable runtime_run");
        assert_eq!(count("runtime_run_events"), 0, "拒绝后不得新增 run 事件");
        assert_eq!(count("chat_room_messages"), 0, "拒绝后不得写入消息");
        assert_eq!(count("sessions"), 0, "拒绝后不得写入会话");
    }
}
