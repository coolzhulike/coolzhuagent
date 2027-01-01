//! 即时派发只在首次接纳消息的事务中运行。同步和回执没有执行入口。
mod binding;
mod execution;
pub use execution::*;
mod quote;
mod routing;
mod summary;
pub use summary::Source;
mod tasks;
pub use tasks::*;

use crate::{
    hub::Hub,
    hub::{membership, principal, Access, Grant},
    protocol::*,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub(crate) use binding::{binding, check_workspace};
pub(crate) use routing::record;
pub use routing::{AgentDispatcher, Deterministic, Route};

pub const LEASE_MS: i64 = 15_000;
const TICKET_MS: i64 = 10_000;
pub const OFFER_MS: i64 = 30_000;
pub const TASK_MS: i64 = 300_000;
pub const MAX_QUEUE: i64 = 16;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct HostConfig {
    pub workspace: String,
    pub tasks: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Heartbeat {
    pub workspace: String,
    pub generation: i64,
    pub accept_tasks: bool,
    #[serde(default)]
    pub stop: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Host {
    pub workspace: String,
    pub generation: i64,
    pub active: bool,
    pub online: bool,
    pub tasks: bool,
    pub accepts_tasks: bool,
}

#[derive(Default, Copy, Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Mentions,
    Paused,
    AskGroup,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    pub room: String,
    pub epoch: i64,
    pub mode: Mode,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Decision {
    pub position: i64,
    pub reason: String,
    pub targets: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Intent {
    pub ticket: String,
    pub expires_ms: i64,
}

pub(crate) fn host_exists(db: &Connection, device: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM agent_hosts WHERE device=?1)",
        [device],
        |r| r.get(0),
    )?)
}

pub(crate) fn policy(db: &Connection, room: &str) -> Result<Mode> {
    let mode: Option<String> = db
        .query_row("SELECT mode FROM room_policy WHERE room=?1", [room], |r| {
            r.get(0)
        })
        .optional()?;
    match mode.as_deref() {
        None | Some("mentions") => Ok(Mode::Mentions),
        Some("ask_group") => Ok(Mode::AskGroup),
        Some("paused") => Ok(Mode::Paused),
        _ => Err(Error::Denied),
    }
}

pub(crate) fn recent(db: &Connection, room: &str, device: &str) -> Result<Vec<Decision>> {
    let mut q = db.prepare(
        "SELECT e.position,d.reason,d.targets FROM events e
        JOIN decisions d USING(position) JOIN members m ON e.room=m.room AND e.device=m.device
        WHERE e.room=?1 AND e.device=?2 AND e.position>m.floor ORDER BY e.position DESC LIMIT 32",
    )?;
    let mut rows = q.query(params![room, device])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        result.push(Decision {
            position: row.get(0)?,
            reason: row.get(1)?,
            targets: serde_json::from_str(&row.get::<_, String>(2)?)?,
        });
    }
    Ok(result)
}
