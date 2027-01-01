//! 聊天接纳期间固定每个目标的宿主组件清单。所有摘要仅供审计，不作为执行授权。
use crate::{
    api_error,
    harness_policy::{Snapshot, Stamp},
    sqlite_api_error, AgentSessionDto, ApiResult, FrozenParentContext, StatusCode,
};
use axum::{extract::Query, Json};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

const EVENT: &str = "chat.harness_components";
const MAX_BYTES: usize = 256 * 1024;
const MAX_TARGETS: usize = 64;

pub(super) fn digest<T: Serialize>(source: &T) -> String {
    let mut hash = Sha256::new();
    serde_json::to_writer(&mut hash, source).expect("只对已解析的宿主配置计算摘要");
    format!("{:x}", hash.finalize())
}

fn valid_digest(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Component {
    SystemPrompt,
    Rules,
    MemoryPolicy,
    ToolGuidance,
    Skills,
    Subagent,
    Scripts,
    Plugins,
}
use Component::*;

const ORDER: [Component; 8] = [
    SystemPrompt,
    Rules,
    MemoryPolicy,
    ToolGuidance,
    Skills,
    Subagent,
    Scripts,
    Plugins,
];
impl Component {
    fn boundary(self) -> &'static str {
        match self {
            SystemPrompt | ToolGuidance => "read_only",
            MemoryPolicy => "bounded_policy",
            _ => "review_required",
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum State {
    Active,
    Inactive,
    Unavailable,
}
use State::*;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Entry {
    component: Component,
    boundary: String,
    state: State,
    digest: Option<String>,
}

impl Entry {
    fn new(component: Component, state: State, digest: Option<String>) -> Self {
        Self {
            component,
            boundary: component.boundary().into(),
            state,
            digest,
        }
    }
    fn active(component: Component, value: &impl Serialize) -> Self {
        Self::new(component, Active, Some(digest(value)))
    }
    fn optional(component: Component, digest: Option<String>) -> Self {
        Self::new(
            component,
            if digest.is_some() { Active } else { Inactive },
            digest,
        )
    }
    fn missing(component: Component) -> Self {
        Self::new(component, Unavailable, None)
    }
    fn valid(&self, expected: Component) -> bool {
        self.component == expected
            && self.boundary == expected.boundary()
            && match self.state {
                Active => self.digest.as_deref().is_some_and(valid_digest),
                Inactive => {
                    self.digest.is_none()
                        && matches!(
                            self.component,
                            Rules | Skills | Subagent | Scripts | Plugins
                        )
                }
                Unavailable => self.digest.is_none(),
            }
    }
}

type Entries = [Entry; 8];
type Targets = BTreeMap<String, Entries>;

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Manifest {
    version: u8,
    policy: Stamp,
    targets: Targets,
    digest: String,
}

#[derive(Serialize)]
struct Scope<'a> {
    workspace_id: &'a str,
    room_id: &'a str,
    session_id: Option<&'a str>,
    run_id: &'a str,
    turn_id: &'a str,
}

impl Manifest {
    fn checksum(&self, scope: &Scope<'_>) -> String {
        digest(&(
            "components",
            self.version,
            scope,
            &self.policy,
            &self.targets,
        ))
    }
    fn valid(&self, scope: &Scope<'_>, policy: &Stamp, ids: &[String]) -> bool {
        self.version == 1
            && self.policy == *policy
            && self.policy.revision >= 0
            && valid_digest(&self.policy.digest)
            && !self.targets.is_empty()
            && self.targets.len() <= MAX_TARGETS
            && ids.len() == self.targets.len()
            && self
                .targets
                .keys()
                .all(|id| ids.contains(id) && !id.trim().is_empty() && id.len() <= 256)
            && self
                .targets
                .values()
                .all(|entries| entries.iter().zip(ORDER).all(|(e, c)| e.valid(c)))
            && self.digest == self.checksum(scope)
    }
}

fn capture_target(
    agent: &AgentSessionDto,
    parent: &FrozenParentContext,
    policy: &Snapshot,
    scope: &Scope<'_>,
) -> Entries {
    let db = parent.runtime_db_path.as_deref();
    let host = parent.host_model_snapshots.get(&agent.id).filter(|host| {
        host.agent_session_id() == agent.id
            && crate::workspace_identity(&host.workspace_root) == scope.workspace_id
    });
    let prompt = Entry::active(SystemPrompt, &crate::agent_prompt_base(agent, "", ""));
    let rules = match db.and_then(|db| {
        crate::memory_facts::rules(
            db,
            scope.workspace_id,
            &agent.id,
            Some(scope.room_id),
            Some(scope.run_id),
        )
        .ok()
    }) {
        None => Entry::missing(Rules),
        Some(rules) if rules.sources.is_empty() => Entry::optional(Rules, None),
        Some(rules) => Entry::active(
            Rules,
            &(
                &rules.sources,
                rules
                    .active
                    .iter()
                    .map(|b| (&b.id, &b.summary))
                    .collect::<Vec<_>>(),
            ),
        ),
    };
    let memory = match db
        .and_then(|db| crate::open_session_connection(db).ok())
        .and_then(|db| {
            db.query_row(
                "SELECT memory_mode FROM memory_settings WHERE session_id=?1",
                [&agent.id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
        }) {
        Some(mode) if !policy.stamp.fallback => {
            let mut options =
                crate::context_build_options_for_agent_with_floor_and_room(agent, None, None);
            policy.apply(&mut options);
            Entry::active(
                MemoryPolicy,
                &(
                    crate::normalize_memory_mode(mode.as_deref()),
                    &policy.stamp.digest,
                    options.max_memory_beads,
                    options.memory_token_budget,
                    options.history_token_budget,
                ),
            )
        }
        _ => Entry::missing(MemoryPolicy),
    };
    let (guide, subagent, plugins) = if let Some(host) = host {
        let instruction =
            crate::agent_tool_usage_instruction(crate::agent_computer_use_prompt_enabled(agent));
        let mut definitions = BTreeMap::new();
        let mut interfaces = BTreeMap::new();
        for tool in &host.parent_definitions {
            let fingerprint = digest(&(&tool.description, &tool.input_schema));
            if crate::plugin_runtime::is_plugin_name(&tool.name) {
                interfaces.insert(&tool.name, fingerprint);
            } else {
                definitions.insert(&tool.name, fingerprint);
            }
        }
        (
            Entry::active(ToolGuidance, &(instruction, definitions)),
            Entry::optional(
                Subagent,
                host.permits_parent_agent().then(|| host.profile_digest()),
            ),
            Entry::optional(
                Plugins,
                (!interfaces.is_empty()).then(|| digest(&interfaces)),
            ),
        )
    } else {
        (
            Entry::missing(ToolGuidance),
            Entry::missing(Subagent),
            Entry::missing(Plugins),
        )
    };
    let settings = crate::session_model_settings_for(&agent.id);
    let skills = match crate::skill_catalog::guidance_digest(&agent.id, &settings) {
        Ok(value) => Entry::optional(Skills, value),
        Err(()) => Entry::missing(Skills),
    };
    let scripts = Entry::optional(
        Scripts,
        crate::dispatch_hooks::config_digest(scope.workspace_id).map(str::to_owned),
    );
    [
        prompt, rules, memory, guide, skills, subagent, scripts, plugins,
    ]
}

// 在既有接纳事务生成 run 后才有实际 host_model_snapshots。重复提交走回放分支，不采样当前配置。
pub(super) fn record(
    parent: &FrozenParentContext,
    targets: &[AgentSessionDto],
    claim: &str,
) -> ApiResult<()> {
    let (Some(db), Some(policy), Some(run), Some(room), Some(turn)) = (
        parent.runtime_db_path.as_ref(),
        parent.harness_policy.as_deref(),
        parent.parent_run_id.as_deref(),
        parent.room_id.as_deref(),
        parent.public_turn_id.as_deref(),
    ) else {
        return Ok(());
    };
    let ws = parent.workspace_id.as_str();
    if targets.is_empty()
        || targets.len() > MAX_TARGETS
        || ws != policy.workspace_id
        || crate::workspace_identity(&crate::active_workspace_path()) != ws
    {
        return Ok(());
    }
    let scope = Scope {
        workspace_id: ws,
        room_id: room,
        session_id: parent.session_id.as_deref(),
        run_id: run,
        turn_id: turn,
    };
    let entries = targets
        .iter()
        .map(|a| (a.id.clone(), capture_target(a, parent, policy, &scope)))
        .collect::<Targets>();
    if entries.len() != targets.len() {
        return Ok(());
    }
    let mut manifest = Manifest {
        version: 1,
        policy: policy.stamp.clone(),
        targets: entries,
        digest: String::new(),
    };
    manifest.digest = manifest.checksum(&scope);
    if serde_json::to_vec(&manifest).map_or(true, |v| v.len() > MAX_BYTES) {
        return Ok(());
    }
    let mut db = crate::open_session_connection(db).map_err(sqlite_api_error)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(sqlite_api_error)?;
    let live:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM runtime_runs WHERE id=?1 AND workspace_id=?2
        AND chat_room_id=?3 AND session_id IS ?4 AND legacy_turn_id=?5 AND claim_token=?6 AND kind='chat_turn'
        AND NOT EXISTS(SELECT 1 FROM runtime_run_events WHERE run_id=?1 AND event_type=?7))",
        params![run,ws,room,scope.session_id,turn,claim,EVENT],|r|r.get(0)).map_err(sqlite_api_error)?;
    if !live {
        return Ok(());
    }
    let event = crate::append_runtime_run_event_deferred(&tx, run, EVENT, json!(manifest))
        .map_err(sqlite_api_error)?;
    tx.commit().map_err(sqlite_api_error)?;
    crate::broadcast_runtime_run_event(event);
    Ok(())
}

fn event(db: &Connection, run: &str, kind: &str) -> rusqlite::Result<Option<String>> {
    let (n,body):(i64,Option<String>)=db.query_row("SELECT count(*),
        MAX(CASE WHEN typeof(payload_json)='text' AND length(CAST(payload_json AS BLOB))<=?3 THEN payload_json END)
        FROM runtime_run_events WHERE run_id=?1 AND event_type=?2",params![run,kind,MAX_BYTES],|r|Ok((r.get(0)?,r.get(1)?)))?;
    Ok(if n == 1 { body } else { None })
}

fn read(
    db: &Connection,
    ws: &str,
    room: &str,
    run: &str,
) -> rusqlite::Result<Option<(Option<String>, Manifest)>> {
    let Some(raw) = event(db, run, EVENT)? else {
        return Ok(None);
    };
    let Ok(manifest) = serde_json::from_str::<Manifest>(&raw) else {
        return Ok(None);
    };
    let Some((session,turn))=db.query_row("SELECT session_id,legacy_turn_id FROM runtime_runs
        WHERE id=?1 AND workspace_id=?2 AND chat_room_id=?3 AND kind='chat_turn' AND legacy_turn_id IS NOT NULL",
        params![run,ws,room],|r|Ok((r.get::<_,Option<String>>(0)?,r.get::<_,String>(1)?))).optional()? else{return Ok(None);};
    let scope = Scope {
        workspace_id: ws,
        room_id: room,
        session_id: session.as_deref(),
        run_id: run,
        turn_id: &turn,
    };
    let Some(stamp) = crate::harness_policy::for_run(db, run)? else {
        return Ok(None);
    };
    #[derive(Deserialize)]
    struct Admitted {
        agent_ids: Vec<String>,
    }
    let Some(targets) = event(db, run, "chat.target_agents")?
        .and_then(|s| serde_json::from_str::<Admitted>(&s).ok())
    else {
        return Ok(None);
    };
    Ok(manifest
        .valid(&scope, &stamp, &targets.agent_ids)
        .then_some((session, manifest)))
}

pub(super) fn for_run(
    db: &Connection,
    ws: &str,
    room: &str,
    run: &str,
) -> rusqlite::Result<Option<Manifest>> {
    Ok(read(db, ws, room, run)?.map(|(_, manifest)| manifest))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Dependency {
    room_id: String,
    run_id: String,
    agent_id: String,
    digest: String,
    component: Component,
}

fn conflict() -> crate::ApiError {
    api_error(
        StatusCode::CONFLICT,
        "组件来源、归属或版本无法确认，请重新核对运行轨迹",
    )
}

impl Dependency {
    pub(super) fn verify(&self, db: &Connection, ws: &str, current: &Stamp) -> ApiResult<()> {
        if current.fallback || self.component != MemoryPolicy || !valid_digest(&self.digest) {
            return Err(conflict());
        }
        let manifest = for_run(db, ws, &self.room_id, &self.run_id)
            .map_err(sqlite_api_error)?
            .ok_or_else(conflict)?;
        let entries = manifest.targets.get(&self.agent_id).ok_or_else(conflict)?;
        if manifest.digest != self.digest
            || manifest.policy != *current
            || entries.iter().any(|entry| entry.state == Unavailable)
        {
            return Err(conflict());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Compare {
    workspace_id: String,
    room_id: String,
    agent_id: String,
    from_run_id: String,
    to_run_id: String,
}

fn compare(db: &Connection, ws: &str, request: &Compare) -> ApiResult<Value> {
    if request.workspace_id != ws {
        return Err(conflict());
    }
    let get = |id: &str| {
        read(db, ws, &request.room_id, id)
            .map_err(sqlite_api_error)?
            .ok_or_else(conflict)
    };
    let (session, from) = get(&request.from_run_id)?;
    let (other, to) = get(&request.to_run_id)?;
    if session != other {
        return Err(conflict());
    }
    let before = from.targets.get(&request.agent_id).ok_or_else(conflict)?;
    let after = to.targets.get(&request.agent_id).ok_or_else(conflict)?;
    let changes = before
        .iter()
        .zip(after)
        .map(|(a, b)| {
            let status = if a.state == Unavailable || b.state == Unavailable {
                "unknown"
            } else if a == b {
                "same"
            } else {
                "changed"
            };
            json!({"component":a.component,"status":status,"before":a,"after":b})
        })
        .collect::<Vec<_>>();
    Ok(json!({"from_digest":from.digest,"to_digest":to.digest,"changes":changes}))
}

pub(super) async fn diff(Query(request): Query<Compare>) -> ApiResult<Json<Value>> {
    crate::workspace_activity::with_session_db(move |db, ws, _| {
        let tx = db.transaction().map_err(sqlite_api_error)?;
        let value = compare(&tx, ws, &request)?;
        tx.commit().map_err(sqlite_api_error)?;
        Ok(Json(value))
    })
    .await
}

#[cfg(test)]
mod tests;
