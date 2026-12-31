//! 应用层会话后端身份；会话型协议不能进入 HTTP 模型循环。
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum AgentSessionBackend {
    LlmHttp,
    // 旧配置可读取并保留历史，永远不能回退到 HTTP 或订阅。
    #[serde(alias = "devin_acp", alias = "devin_cloud")]
    Retired,
    OpenaiSubscription,
}

impl AgentSessionBackend {
    pub(super) fn for_provider(provider: &str) -> Self {
        match provider.trim().to_ascii_lowercase().as_str() {
            "devin" | "devin_acp" | "devin-acp" | "devin_cloud" | "devin-cloud" | "devinacp" | "devincloud" | "retired" => Self::Retired,
            "openai_subscription" => Self::OpenaiSubscription,
            _ => Self::LlmHttp,
        }
    }

    // 早期版本把接入信息分存在会话和工程配置里。任一处已停用都只保留历史。
    pub(super) fn for_saved(provider: &str, settings: &super::SessionModelLimitOverride) -> Self {
        if settings.backend_kind == Some(Self::Retired)
            || settings.protocol.as_deref().is_some_and(|value| Self::for_provider(value) == Self::Retired)
        {
            return Self::Retired;
        }
        Self::for_provider(provider)
    }

    pub(super) fn validate(self, configured: Option<Self>) -> Result<(), &'static str> {
        if self == Self::Retired || configured == Some(Self::Retired) {
            Err("该会话接入方式已停用，请重新选择本地模型、API 或订阅。")
        } else if configured.is_some_and(|kind| kind != self) {
            Err("服务商与保存的会话后端不一致，请重新载入并保存连接配置。")
        } else {
            Ok(())
        }
    }

    pub(super) fn require_http(self) -> Result<(), api::ApiError> {
        match self {
            Self::LlmHttp => Ok(()),
            Self::OpenaiSubscription => Err(api::ApiError::UnsupportedCapability{capability:"OpenAI 订阅使用官方 CLI 聊天会话；当前未开放 Goal、工具或内部模型委派。".into()}),
            Self::Retired => Err(api::ApiError::UnsupportedCapability {
                capability: "该会话接入方式已停用，请重新配置会话。".into(),
            }),
        }
    }
}

/// 本地与 API 共用 HTTP 流，订阅由独立的账号协议确认完成。
pub(crate) enum ModelStream {
    Http(api::MessageStream),
    OpenAi(crate::openai_subscription::TextStream),
}
impl ModelStream {
    pub(crate) async fn next_event(&mut self) -> Result<Option<api::StreamEvent>, api::ApiError> {
        match self {
            Self::Http(stream) => stream.next_event().await,
            Self::OpenAi(stream) => stream.next().await,
        }
    }
    pub(crate) fn protocol_completed(&self) -> bool {
        match self {
            Self::Http(stream) => {
                stream.inflight_status().terminal_fact
                    == Some(api::TerminationFact::ProtocolCompletion)
            }
            Self::OpenAi(stream) => stream.completed,
        }
    }
}

/// 工具规划只允许使用已冻结的 HTTP 配置。
pub(super) fn dispatch_internal(
    agent: &super::AgentSessionDto, request: api::MessageRequest,
    parent: Option<&super::FrozenParentContext>, room: Option<&str>, turn: &str, call: &str, kind: &str,
    schema: Option<serde_json::Value>, has_images: bool,
) -> Result<tokio::sync::oneshot::Receiver<Result<api::MessageResponse, api::ApiError>>, api::ApiError> {
    let settings = super::session_model_settings_for(&agent.id);
    let backend = AgentSessionBackend::for_saved(&agent.provider, &settings);
    backend.validate(settings.backend_kind)
        .map_err(|message| api::ApiError::UnsupportedCapability { capability: message.into() })?;
    backend.require_http()?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let client = super::provider_client_for_agent(agent).and_then(|client| {
        match api::ResponseFormat::for_qwen38(&agent.model, schema, has_images) {
            Some(format) => client.with_response_format(format), None => Ok(client),
        }
    });
    let client = super::request_usage::observe_in_workspace_with_run(client, &agent.id, room,
        Some(turn), Some(call), kind,
        parent.and_then(|p| p.runtime_db_path.as_deref().map(|db| (p.workspace_id.as_str(), db))),
        parent.and_then(|p| p.parent_run_id.as_deref()))?;
    // HTTP 迟到结果继续记账；调用者退出等待不能使它成为动作来源。
    tokio::spawn(async move { let _ = sender.send(client.send_message(&request).await); });
    Ok(receiver)
}

pub(super) fn validate_session_input(
    payload: &super::UpsertSessionRequest,
    provider: &str,
) -> super::ApiResult<()> {
    use AgentSessionBackend as B;
    match B::for_provider(provider) {
        B::LlmHttp => Ok(()),
        B::OpenaiSubscription => super::openai_subscription::validate_input(payload),
        B::Retired => Err(super::api_error(axum::http::StatusCode::BAD_REQUEST,
            "该接入方式已停用。请选择本地模型、API 或订阅。")),
    }
}
pub(super) fn validate_parameters(
    settings: &super::SessionModelLimitOverride,
    agent: &super::AgentSessionDto,
) -> super::ApiResult<()> {
    let invalid = |message: &str| super::api_error(axum::http::StatusCode::BAD_REQUEST, message);
    let backend = AgentSessionBackend::for_saved(&agent.provider, settings);
    backend.validate(settings.backend_kind).map_err(invalid)?;
    if backend == AgentSessionBackend::LlmHttp {
        return Ok(());
    }
    let expected = "openai_subscription";
    if settings
        .protocol
        .as_deref()
        .is_some_and(|value| value != expected)
    {
        return Err(invalid("订阅会话不能使用 HTTP 模型协议。"));
    }
    if settings
        .base_url
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty())
        || settings
            .endpoint
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        || settings.temperature.is_some()
        || settings.top_p.is_some()
        || settings.thinking_budget.is_some()
        || settings
            .reasoning_mode
            .as_deref()
            .is_some_and(|value| value != "auto")
        || settings.context_window != 0
        || settings.max_output_tokens != 0
        || settings.supports_multimodal == Some(true)
        || agent.model_type != "text"
    {
        return Err(invalid(
            "订阅会话使用账号默认参数，请清空 HTTP 连接、采样、容量和思考覆盖设置。",
        ));
    }
    if settings.enable_llm_tools == Some(true) || settings.computer_use_enabled == Some(true)
        || settings.tool_allowlist.as_ref().is_some_and(|tools| !tools.is_empty())
    {
        return Err(invalid("OpenAI 订阅暂未开放宿主工具。"));
    }
    if settings
        .turn_timeout_ms
        .is_some_and(|value| !(60_000..=86_400_000).contains(&value))
    {
        return Err(invalid("每轮任务总时限必须为 1 分钟至 24 小时"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent() -> super::super::AgentSessionDto {
        super::super::AgentSessionDto {
            id: "devin-config-test".into(),
            name: "配置测试".into(),
            display_name: "配置测试".into(),
            avatar: None,
            model: "gpt-test-alias".into(),
            model_type: "text".into(),
            provider: "devin".into(),
            base_url: None,
            endpoint: None,
            reasoning_effort: "auto".into(),
            api_key_status: "CLI 登录（未检查）".into(),
            selectable: true,
            enabled: true,
            system: false,
            default_timeout_ms: 20_000,
            memory_beads: Vec::new(),
        }
    }

    #[test]
    fn devin_never_falls_back_to_http_even_with_an_openai_model() {
        for provider in ["devin", "Devin", "devin_acp", "devin-acp", "devin_cloud"] {
            assert!(
                AgentSessionBackend::for_provider(provider)
                    .require_http()
                    .is_err()
            );
        }
        for provider in ["OpenAI", "custom", "智谱 AI", "DeepSeek", "ClawAPI"] {
            assert!(
                AgentSessionBackend::for_provider(provider)
                    .require_http()
                    .is_ok()
            );
        }
    }

    #[test]
    fn legacy_documents_allow_derived_backend_but_explicit_mismatch_is_rejected() {
        assert!(AgentSessionBackend::OpenaiSubscription.validate(None).is_ok());
        assert!(
            AgentSessionBackend::OpenaiSubscription
                .validate(Some(AgentSessionBackend::LlmHttp))
                .is_err()
        );
        assert!(serde_json::from_str::<AgentSessionBackend>("\"future_backend\"").is_err());
    }

    #[test]
    fn retired_config_can_be_read_but_cannot_be_submitted_or_dispatched() {
        for name in ["devin_acp", "devin_cloud"] {
            let settings: crate::SessionModelLimitOverride = serde_json::from_value(
                serde_json::json!({"backend_kind": name, "protocol": name})).unwrap();
            assert_eq!(settings.backend_kind, Some(AgentSessionBackend::Retired));
            assert!(validate_parameters(&settings, &agent()).is_err());
            assert!(AgentSessionBackend::LlmHttp.validate(settings.backend_kind).is_err());
            let input = serde_json::from_value(serde_json::json!({"provider": name, "model": "gpt-5"})).unwrap();
            assert!(validate_session_input(&input, name).is_err());
        }
    }
    #[test]
    fn retired_sessions_preserve_history_without_blocking_new_connections() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = crate::SessionStore::load_from_paths(
            dir.path().join("sessions.sqlite3"),
            dir.path().join("legacy.json"),
            crate::SessionStoreCapacity::default(),
        );
        let mut previous = crate::seed_session();
        previous.provider = "devin".into();
        previous.id = "inactive-account".into();
        store.state.sessions = vec![previous.clone()];
        store.state.active_session_id = Some(previous.id.clone());
        assert!(!previous.to_agent_session(true).selectable);
        assert_eq!(previous.summary(true).backend_kind, AgentSessionBackend::Retired);
        assert!(store.fork_session(&previous.id, crate::SessionForkRequest {
            name: None, before: None,
        }).is_err());
        assert!(store.ensure_goal_role_sessions(vec!["planner".into()]).is_err());
        for i in 0..crate::MAX_USER_SESSIONS {
            let mut current = crate::seed_session();
            current.id = format!("current-{i}");
            current.provider = "custom".into();
            assert!(!store.at_session_limit());
            store.state.sessions.push(current);
        }
        assert!(store.at_session_limit());
        assert!(store.find_session(&previous.id).is_some());
        let old_config: crate::SessionModelLimitOverride = serde_json::from_value(
            serde_json::json!({"protocol": "devin_acp"})
        ).unwrap();
        let current = &store.state.sessions[1];
        assert_eq!(current.summary_with_model_settings(false, old_config.clone()).backend_kind,
            AgentSessionBackend::Retired);
        assert!(!current.to_agent_session_with_model_settings(old_config).enabled);
    }

    #[test]
    fn agent_dto_exposes_backend_identity_without_credentials() {
        let dto = serde_json::to_value(agent()).unwrap();
        assert_eq!(dto["backend_kind"], "retired");
        assert!(dto.get("api_key_ref").is_none());
        assert!(dto.get("api_key").is_none());
    }

    #[tokio::test]
    async fn devin_internal_call_without_chat_run_rejects_before_demo_reply_or_tool_intent_fallback() {
        let response = super::super::agent_chat_response_within_root(
            &agent(),
            "执行命令并修改本地文件",
            0,
            &[],
            &[],
            None,
            None,
            None,
        )
        .await;
        assert!(response.execution_failed);
        assert!(!response.used_real_model);
        assert!(!response.tool_write_executed);
        assert!(response.tool_requests.is_empty());
        assert!(
            response.model_tool_calls_executed,
            "沿用根超时的阻止意图兜底控制标记"
        );
        assert!(response.context_usage.is_none());
        assert!(response.answer_text.contains("接入方式已停用"));
    }

    #[tokio::test]
    async fn devin_model_entries_reject_before_image_preprocessing_and_tool_loop() {
        let image_urls = vec!["https://invalid.example/test-image.png".into()];
        assert!(
            super::super::call_agent_model_with_tool_loop(
                &agent(),
                "测试",
                &image_urls,
                &[],
                None,
                None,
                None,
                None,
            )
            .await
            .is_err()
        );
        assert!(
            super::super::stream_agent_model(
                &agent(),
                "测试",
                &image_urls,
                &[],
                None,
                "test-turn",
                None,
                None,
                None,
            )
            .await
            .is_err()
        );
    }

    #[tokio::test]
    async fn openai_nonstream_chat_uses_subscription_protocol_and_keeps_http_guard() {
        let _guard = crate::tests::config_test_guard();
        let mut agent = agent();
        agent.provider = "openai_subscription".into();
        // 无父运行时应由订阅协议拒绝，而非误入 HTTP 委派检查或返回模拟答案。
        let response = crate::agent_chat_response_within_root(
            &agent, "验收", 0, &[], &[], None, None, None,
        ).await;
        assert!(response.execution_failed);
        assert!(response.answer_text.contains("订阅会话缺少冻结运行身份"), "{}", response.answer_text);
        assert!(!response.used_real_model);
        assert!(response.tool_requests.is_empty());
        assert!(response.model_tool_calls_executed);
        assert!(AgentSessionBackend::OpenaiSubscription.require_http().is_err());
        assert!(crate::call_agent_model_with_tool_loop(
            &agent, "验收", &[], &[], None, None, None, None,
        ).await.is_err());
    }

    #[tokio::test]
    async fn openai_nonstream_chat_preserves_text_only_rejection_before_sending() {
        let mut agent = agent();
        agent.provider = "openai_subscription".into();
        let response = crate::agent_chat_response_within_root(
            &agent, "图片验收", 1, &["https://invalid.example/test-image.png".into()],
            &[], None, None, None,
        ).await;
        assert!(response.execution_failed);
        assert!(response.answer_text.contains("尚未发送本轮图片"), "{}", response.answer_text);
        assert!(!response.used_real_model);
        assert!(!response.tool_write_executed);
        assert!(response.model_tool_calls_executed);
    }
}
