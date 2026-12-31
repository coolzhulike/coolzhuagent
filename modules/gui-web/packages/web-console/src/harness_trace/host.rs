//! 归属在派发时冻结。只保存固定形状的独立回执，历史查询不重读用户文件。
use super::verifier::Proof;
use crate::{
    execution_service::{ExecutionSpec, Source},
    FrozenParentContext,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(super) const MAX_BYTES: usize = 1024;

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Executor {
    Registry,
    Dsh,
    Child,
    Other,
}

fn executor(name: &str) -> Executor {
    match name {
        "Agent" => Executor::Child,
        "write_file" | "edit_file" | "PowerShell" | "bash" | "read_file" => Executor::Registry,
        n if n.starts_with(crate::dsh_execution::PREFIX) => Executor::Dsh,
        _ => Executor::Other,
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Facts {
    agent_id: String,
    approval: bool,
    proof: Option<Proof>,
    saved_artifact: Option<bool>,
}

pub(crate) struct Observation {
    scope: String,
    facts: Facts,
}

fn digest<T: Serialize>(value: T) -> Option<String> {
    Some(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&value).ok()?)
    ))
}

fn identifier(text: &str) -> bool {
    (1..=160).contains(&text.len())
        && text
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".:_-".contains(&c))
}
fn call_key(id: &str) -> bool {
    id.strip_prefix("tool-")
        .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
}

impl Observation {
    pub(crate) fn capture(
        parent: Option<&FrozenParentContext>,
        room: Option<&str>,
        agent: Option<&str>,
        turn: Option<&str>,
        id: &str,
    ) -> Option<Self> {
        let parent = parent?;
        let agent = agent?;
        if !call_key(id)
            || !identifier(agent)
            || parent.room_id.as_deref() != room
            || parent.public_turn_id.as_deref() != turn
            || parent.parent_run_id.is_none()
        {
            return None;
        }
        let scope = digest((
            parent.workspace_id.as_str(),
            room?,
            parent.session_id.as_deref(),
            turn?,
        ))?;
        Some(Self {
            scope,
            facts: Facts {
                agent_id: agent.to_string(),
                approval: false,
                proof: None,
                saved_artifact: None,
            },
        })
    }

    pub(crate) fn proof(&mut self, proof: Proof) {
        self.facts.proof = Some(proof);
    }
    pub(crate) fn artifact(&mut self, saved: Option<bool>) {
        self.facts.saved_artifact = saved;
    }
    pub(crate) fn approval(&mut self) {
        self.facts.approval = true;
    }

    pub(crate) fn encode(
        &self,
        run: &str,
        id: &str,
        name: &str,
        arguments_digest: &str,
    ) -> Option<String> {
        let checksum = digest((
            "host-v1",
            &self.scope,
            run,
            id,
            name,
            arguments_digest,
            &self.facts,
        ))?;
        let json = serde_json::to_string(&(&self.facts, checksum)).ok()?;
        (json.len() <= MAX_BYTES).then_some(json)
    }
}

#[derive(Serialize)]
pub(super) struct View {
    workspace_id: String,
    agent_id: String,
    executor: Executor,
    approval_id: Option<String>,
    child_id: Option<String>,
    child_state: Option<&'static str>,
    #[serde(flatten)]
    pub proof: Option<Proof>,
    saved_artifact: Option<bool>,
}

fn child(
    db: &Connection,
    run: &str,
    id: &str,
    ws: &str,
    room: &str,
    agent: &str,
    status: &str,
) -> rusqlite::Result<Option<(String, &'static str)>> {
    let child_id = format!("child-execution:{id}");
    let row=db.query_row("SELECT spec_json,state,finished_ms>=started_ms
        FROM execution_index WHERE workspace_id=?1 AND id=?2 AND length(CAST(spec_json AS BLOB))<=65536",
        params![ws,child_id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,Option<bool>>(2)?))).optional()?;
    let Some((spec, state, finished)) = row else {
        return Ok(None);
    };
    let Ok(spec) = serde_json::from_str::<ExecutionSpec>(&spec) else {
        return Ok(None);
    };
    if spec.source != Source::SessionTool
        || spec.id != child_id
        || spec.workspace_id != ws
        || spec.room_id != room
        || spec.session_id != agent
        || spec.source_id != id
        || spec.parent_run_id.as_deref() != Some(run)
        || spec.call_id.as_deref() != Some(id)
    {
        return Ok(None);
    }
    // interrupted 只证明父端结束等待。未取得 worker 退出和资源释放证据时不能升级为 cancelled。
    let label = match (status, state.as_str(), finished) {
        ("completed", "completed", Some(true)) => "completed",
        ("failed", "failed", Some(true)) => "failed",
        ("dispatched", "running", None) => "running",
        _ => "unknown",
    };
    Ok(Some((child_id, label)))
}

pub(super) fn project(
    db: &Connection,
    run: &str,
    id: &str,
    name: &str,
    status: &str,
    arguments_digest: &str,
    raw: Option<String>,
) -> rusqlite::Result<Option<View>> {
    let Some(raw) = raw.filter(|s| s.len() <= MAX_BYTES && call_key(id)) else {
        return Ok(None);
    };
    let Ok((facts, checksum)) = serde_json::from_str::<(Facts, String)>(&raw) else {
        return Ok(None);
    };
    let executor = executor(name);
    if !identifier(&facts.agent_id)
        || facts.approval && executor != Executor::Dsh
        || facts.proof.is_some_and(|p| !p.valid_for(name))
    {
        return Ok(None);
    }
    let row=db.query_row("SELECT workspace_id,chat_room_id,session_id,legacy_turn_id FROM runtime_runs
        WHERE id=?1 AND kind='chat_turn' AND chat_room_id IS NOT NULL AND legacy_turn_id IS NOT NULL",
        [run],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,String>(3)?))).optional()?;
    let Some((ws, room, session, turn)) = row else {
        return Ok(None);
    };
    let scope = digest((&ws, &room, &session, &turn));
    if digest(("host-v1", scope, run, id, name, arguments_digest, &facts)) != Some(checksum)
        || !crate::chat_run_admission::target_is_admitted_on(db, run, &facts.agent_id)?
    {
        return Ok(None);
    }
    let child = if executor == Executor::Child {
        child(db, run, id, &ws, &room, &facts.agent_id, status)?
    } else {
        None
    };
    let (child_id, child_state) = child.unzip();
    Ok(Some(View {
        workspace_id: ws,
        agent_id: facts.agent_id,
        executor,
        approval_id: facts.approval.then(|| id.to_string()),
        child_id,
        child_state,
        proof: facts.proof,
        saved_artifact: facts.saved_artifact,
    }))
}
