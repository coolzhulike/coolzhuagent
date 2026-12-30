//! 当前工程的插件管理与 SKILL 选用；目录状态和模型可执行权限分开呈现。
use super::*;
use plugins::{PluginKind, PluginSummary};

pub(super) fn routes() -> Router {
    Router::new()
        .route("/api/extension-market/access", get(session_access))
        .route("/api/extension-market/plugins", get(list_plugins))
        .route("/api/extension-market/plugins/install", post(install_plugin))
        .route("/api/plugins/install", post(install_plugin))
        .route("/api/extension-market/plugins/action", post(plugin_action))
        .merge(skill_catalog::routes())
        .merge(dsh_market::routes())
}

#[derive(Serialize, Deserialize)]
struct PluginEntry {
    id: String,
    name: String,
    version: String,
    description: String,
    source: String,
    enabled: bool,
    installed: bool,
    kind: String,
    installable: bool,
    manageable: bool,
    loaded_in_chat: bool,
    dsh: bool,
    dsh_source_sha256: Option<String>,
}

fn plugin_entry(summary: PluginSummary, installed: bool, loaded: bool) -> PluginEntry {
    let metadata = summary.metadata;
    let name = metadata.dsh.as_ref().map_or_else(|| metadata.name.clone(), |p| p.receipt.name.clone());
    let dsh = metadata.dsh.is_some();
    let dsh_source_sha256 = metadata.dsh.as_ref().and_then(|package| package.source_fingerprint().ok());
    PluginEntry {
        id: metadata.id,
        name,
        version: metadata.version,
        description: metadata.description,
        source: metadata.source,
        enabled: summary.enabled,
        installed,
        kind: metadata.kind.to_string(),
        installable: false,
        manageable: installed && metadata.kind != PluginKind::Builtin,
        loaded_in_chat: loaded,
        dsh,
        dsh_source_sha256,
    }
}

pub(super) fn manager(workspace: &Path) -> ApiResult<plugins::PluginManager> {
    let loader = runtime::ConfigLoader::default_for(workspace);
    let config = loader.load().map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR,
        &format!("插件配置读取失败：{error}")))?;
    Ok(runtime::plugin_manager_for_workspace(workspace, &loader, &config))
}

fn plugin_error(error: plugins::PluginError) -> ApiError {
    api_error(StatusCode::BAD_REQUEST, &format!("插件操作失败：{error}"))
}

fn assert_workspace(expected: &str, workspace: &Path) -> ApiResult<()> {
    if expected != workspace_identity(workspace) {
        return Err(api_error(StatusCode::CONFLICT, "工程目录已切换，请刷新后再操作"));
    }
    Ok(())
}

#[derive(Deserialize)]
struct AccessQuery {
    room_id: String,
    session_id: String,
}

// 只展示此刻可向模型提供的工具。不会创建运行、签发授权或调用插件。
// 真正执行时仍由本轮快照、审批和工具执行器复核。
#[derive(Default, Serialize)]
struct ExtensionAccess {
    skill: bool,
    plugins: BTreeMap<String, usize>,
    restricted: std::collections::BTreeSet<String>,
    reason: Option<String>,
}

fn resolve_access(
    definitions: &[ToolDefinition],
    bindings: &[(String, String)],
    permission: PermissionMode,
) -> ExtensionAccess {
    let available = definitions.iter()
        .map(|tool| tool.name.as_str())
        .collect::<HashSet<_>>();
    let mut result = ExtensionAccess {
        skill: available.contains("Skill") && required_permission_for_tool("Skill") <= permission,
        ..Default::default()
    };
    for (plugin, name) in bindings {
        if !available.contains(name.as_str()) {
            continue;
        }
        if required_permission_for_tool(name) > permission {
            result.restricted.insert(plugin.clone());
        } else {
            *result.plugins.entry(plugin.clone()).or_default() += 1;
        }
    }
    result
}

fn current_access(query: &AccessQuery, snapshot: &session_config_service::Snapshot) -> ApiResult<ExtensionAccess> {
    use agent_session_backend::AgentSessionBackend;
    let blocked = |reason: &str| Ok(ExtensionAccess { reason: Some(reason.to_owned()), ..Default::default() });
    let agent = &snapshot.agent;
    let settings = &snapshot.parameters;
    if !agent.enabled || !agent.selectable || agent.system {
        return blocked("此会话不可用于普通聊天");
    }
    let backend = AgentSessionBackend::for_provider(&agent.provider);
    if backend.validate(settings.backend_kind).is_err() {
        return blocked("会话后端配置不一致，请检查模型设置");
    }
    if backend != AgentSessionBackend::LlmHttp {
        return blocked("此会话后端未开放本地扩展工具");
    }
    let (model, tools, _) = chat_room_capabilities_sqlite(&default_session_sqlite_path(), &query.room_id)
        .map_err(sqlite_api_error)?;
    if !model { return blocked("聊天室已关闭模型调用"); }
    if !tools { return blocked("聊天室已关闭工具调用"); }
    if !settings.enable_llm_tools.unwrap_or_else(llm_tools_enabled) {
        return blocked("模型工具调用未开启");
    }
    if settings.llm_tool_exposure.as_deref().map(normalize_llm_tool_exposure)
        .unwrap_or_else(llm_tool_exposure_mode) == "dispatch-only" {
        return blocked("此会话只开放语义调度入口");
    }
    let room = Some(query.room_id.as_str());
    let definitions = llm_tool_definitions_for_session(&query.session_id, room).unwrap_or_default();
    let mut bindings = Vec::new();
    if definitions.iter().any(|tool| plugin_runtime::is_plugin_name(&tool.name)) {
        let workspace = active_workspace_path();
        for tool in manager(&workspace)?.aggregated_tools().map_err(plugin_error)? {
            if let Ok(name) = plugin_runtime::exposed_name(&tool.definition().name) {
                bindings.push((tool.plugin_id().to_string(), name));
            }
        }
        if let Ok(dsh) = dsh_web::model_bindings(&workspace) {
            for binding in dsh.into_values() {
                bindings.push((binding.snapshot.plugin_id, binding.definition.name));
            }
        }
    }
    Ok(resolve_access(&definitions, &bindings, llm_tool_permission_for_room(room)))
}

async fn session_access(headers: HeaderMap, axum::extract::Query(query): axum::extract::Query<AccessQuery>)
    -> ApiResult<Json<JsonValue>>
{
    tokio::task::spawn_blocking(move || {
        let service = session_config_service::SessionConfigService::new(session_store(), &headers)?;
        chat_room_name_for_permission(&query.room_id)?;
        let snapshot = service.read(query.session_id.clone())?;
        let access = current_access(&query, &snapshot)?;
        Ok(Json(json!({
            "workspace_id": workspace_identity(&active_workspace_path()),
            "session_id": query.session_id,
            "room_id": query.room_id,
            "access": access,
        })))
    }).await.map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "扩展可用状态读取中断"))?
}

#[derive(Serialize)]
struct PluginListResponse {
    workspace_id: String,
    plugins: Vec<PluginEntry>,
    candidates: Vec<PluginCandidate>,
    runtime_error: Option<String>,
}

fn plugin_catalog(workspace: &Path, manager: &plugins::PluginManager) -> ApiResult<PluginListResponse> {
    let installed = manager.list_installed_plugins().map_err(plugin_error)?
        .into_iter().map(|item| item.metadata.id).collect::<HashSet<_>>();
    let runtime_error = plugin_runtime::definitions(workspace, &[]).err();
    let mut loaded = if runtime_error.is_none() {
        manager.aggregated_tools().map_err(plugin_error)?.into_iter()
            .map(|tool| tool.plugin_id().to_string()).collect::<HashSet<_>>()
    } else { HashSet::new() };
    if let Ok(bindings) = dsh_web::model_bindings(workspace) {
        loaded.extend(bindings.into_values().map(|binding| binding.snapshot.plugin_id));
    }
    let plugins: Vec<PluginEntry> = manager.list_plugins().map_err(plugin_error)?.into_iter()
        .map(|mut item| { let is_installed = installed.contains(&item.metadata.id);
            let is_loaded = loaded.contains(&item.metadata.id);
            if item.metadata.dsh.is_some() {
                item.enabled = manager.dsh_snapshot(&item.metadata.id, &workspace_identity(workspace))
                    .ok().flatten().is_some();
            }
            plugin_entry(item, is_installed, is_loaded) }).collect();
    Ok(PluginListResponse { workspace_id: workspace_identity(workspace),
        plugins, candidates: local_plugin_candidates(workspace), runtime_error })
}

#[derive(Serialize)]
struct PluginCandidate {
    id: String,
    name: String,
    version: String,
    description: String,
    source: String,
}

fn local_plugin_candidates(workspace: &Path) -> Vec<PluginCandidate> {
    let source = workspace.join(".coolzhu").join("plugins");
    let Ok(root) = source.canonicalize() else { return Vec::new(); };
    child_directories(&root).into_iter().filter_map(|directory| {
        let canonical = directory.canonicalize().ok()?;
        if !canonical.starts_with(&root) { return None; }
        let manifest = plugins::load_plugin_from_directory(&canonical).ok()?;
        Some(PluginCandidate { id: format!("plugin.{}", manifest.name), name: manifest.name,
            version: manifest.version, description: manifest.description,
            source: "当前工程本地目录".into() })
    }).collect()
}

async fn list_plugins() -> ApiResult<Json<PluginListResponse>> {
    let workspace = active_workspace_path();
    tokio::task::spawn_blocking(move || {
        let manager = manager(&workspace)?;
        Ok(Json(plugin_catalog(&workspace, &manager)?))
    }).await.map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "插件目录任务中断"))?
}

#[derive(Deserialize)]
struct PluginMutation {
    expected_workspace: String,
    id: String,
    #[serde(default)]
    action: String,
}

fn find_candidate_path(workspace: &Path, id: &str) -> ApiResult<PathBuf> {
    let name = id.strip_prefix("plugin.").ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "插件 id 无效"))?;
    let root = workspace.join(".coolzhu").join("plugins").canonicalize()
        .map_err(|_| api_error(StatusCode::NOT_FOUND, "当前工程无本地插件候选目录"))?;
    let matches = child_directories(&root).into_iter().filter_map(|path| {
        let canonical = path.canonicalize().ok()?;
        if !canonical.starts_with(&root) { return None; }
        let manifest = plugins::load_plugin_from_directory(&canonical).ok()?;
        (manifest.name == name).then_some(canonical)
    }).collect::<Vec<_>>();
    match matches.as_slice() {
        [path] => Ok(path.clone()),
        [] => Err(api_error(StatusCode::NOT_FOUND, "当前工程未找到该插件候选")),
        _ => Err(api_error(StatusCode::CONFLICT, "当前工程有同名插件候选，请先整理目录")),
    }
}

async fn install_plugin(Json(payload): Json<PluginMutation>) -> ApiResult<Json<PluginListResponse>> {
    let workspace = active_workspace_path();
    assert_workspace(&payload.expected_workspace, &workspace)?;
    tokio::task::spawn_blocking(move || {
        let source = find_candidate_path(&workspace, &payload.id)?;
        let mut manager = manager(&workspace)?;
        manager.install(&source.to_string_lossy()).map_err(plugin_error)?;
        // 从事务后的登记状态重新读取，不凭请求成功猜测启用或已加载。
        Ok(Json(plugin_catalog(&workspace, &manager)?))
    }).await.map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "插件安装任务中断"))?
}

async fn plugin_action(Json(payload): Json<PluginMutation>) -> ApiResult<Json<PluginListResponse>> {
    let workspace = active_workspace_path();
    assert_workspace(&payload.expected_workspace, &workspace)?;
    tokio::task::spawn_blocking(move || {
        let mut manager = manager(&workspace)?;
        match payload.action.as_str() {
            "enable" => manager.enable(&payload.id).map_err(plugin_error)?,
            "disable" => manager.disable(&payload.id).map_err(plugin_error)?,
            "update" => { manager.update(&payload.id).map_err(plugin_error)?; },
            "uninstall" => manager.uninstall(&payload.id).map_err(plugin_error)?,
            _ => return Err(api_error(StatusCode::BAD_REQUEST, "插件操作无效")),
        }
        Ok(Json(plugin_catalog(&workspace, &manager)?))
    }).await.map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "插件管理任务中断"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_status_requires_session_exposure_and_room_permission() {
        let mut plugin = skill_catalog::definition();
        plugin.name = "plugin__format".into();
        let mut community = skill_catalog::definition();
        community.name = "dsh__preview".into();
        let definitions = vec![skill_catalog::definition(), plugin, community];
        let bindings = vec![
            ("one".to_owned(), "plugin__format".to_owned()),
            ("two".to_owned(), "dsh__preview".to_owned()),
            ("missing".to_owned(), "plugin__not_in_session".to_owned()),
        ];
        let read = resolve_access(&definitions, &bindings, PermissionMode::WorkspaceWrite);
        assert!(read.skill);
        assert!(read.plugins.is_empty());
        assert!(read.restricted.contains("one") && read.restricted.contains("two"));
        assert!(!read.restricted.contains("missing"));
        let full = resolve_access(&definitions, &bindings, PermissionMode::DangerFullAccess);
        assert_eq!(full.plugins.len(), 2);
        assert_eq!(full.plugins["one"], 1);
        assert!(!full.plugins.contains_key("missing"));
        assert!(!resolve_access(&[], &bindings, PermissionMode::DangerFullAccess).skill);
    }

}
