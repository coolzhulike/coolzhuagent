//! 工程级策略版本。只有可收紧的历史与召回参数可以发布，执行权限、工具、
//! 可执行代码、模型和宿主预算不进入快照。发布与版本历史共用一个 SQLite 事务。
use crate::{api_error, sqlite_api_error, ApiResult, ContextBuildOptions, StatusCode};
use axum::{extract::Query, Json};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

pub(super) fn migrate(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS harness_policies(
            workspace_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
            body TEXT NOT NULL, digest TEXT NOT NULL, restored_from INTEGER, created_at INTEGER NOT NULL,
            PRIMARY KEY(workspace_id,revision)
        ) WITHOUT ROWID;")?;
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 38 {
        db.execute_batch("PRAGMA user_version=38;")?;
    }
    Ok(())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
struct Recall {
    max_beads: Option<usize>,
    token_cap: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
struct History {
    token_cap: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
struct Policy {
    recall: Recall,
    history: History,
}

impl Policy {
    fn validate(&self) -> ApiResult<()> {
        if self
            .recall
            .max_beads
            .is_some_and(|n| !(1..=128).contains(&n))
            || self
                .recall
                .token_cap
                .is_some_and(|n| !(1..=65536).contains(&n))
            || self
                .history
                .token_cap
                .is_some_and(|n| !(256..=1_000_000).contains(&n))
        {
            return Err(api_error(StatusCode::BAD_REQUEST, "策略参数超出可选范围"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Stamp {
    pub revision: i64,
    pub fallback: bool,
    pub digest: String,
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct Snapshot {
    pub workspace_id: String,
    #[serde(flatten)]
    pub stamp: Stamp,
    policy: Policy,
    restored_from: Option<i64>,
    created_at: Option<i64>,
}

fn digest(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.as_bytes()))
}

fn encode(policy: &Policy) -> String {
    serde_json::to_string(policy).expect("只包含有界整数与枚举的策略可序列化")
}

impl Snapshot {
    fn baseline(workspace: &str, revision: i64, fallback: bool) -> Self {
        let policy = Policy::default();
        Self {
            workspace_id: workspace.into(),
            stamp: Stamp {
                revision,
                fallback,
                digest: digest(&encode(&policy)),
            },
            policy,
            restored_from: None,
            created_at: None,
        }
    }

    pub(super) fn apply(&self, options: &mut ContextBuildOptions) {
        if let Some(n) = self.policy.recall.max_beads {
            options.max_memory_beads = options.max_memory_beads.min(n);
        }
        if let Some(n) = self.policy.recall.token_cap {
            options.memory_token_budget = options.memory_token_budget.min(n);
        }
        if let Some(n) = self.policy.history.token_cap {
            options.history_token_budget = options.history_token_budget.min(n);
        }
    }

    pub(super) fn bind(&self, id: String) -> String {
        if self.stamp.revision == 0 && !self.stamp.fallback {
            return id;
        }
        let seed = format!(
            "{id}|{}|{}|{}",
            self.stamp.revision, self.stamp.digest, self.stamp.fallback
        );
        format!("ctx-{:016x}", crate::hash_bytes(seed.as_bytes()))
    }
}

// 最新行损坏时回到内建基线，并保留损坏行版本用于比较后修复。绝不跳过撤销版本、
// 偷偷恢复更早的候选。读取具体历史版本失败时禁止用于回滚。
pub(super) fn read(db: &Connection, ws: &str, version: Option<i64>) -> ApiResult<Snapshot> {
    if version == Some(0) {
        return Ok(Snapshot::baseline(ws, 0, false));
    }
    let row = db
        .query_row(
            "SELECT revision,body,digest,restored_from,created_at FROM harness_policies
         WHERE workspace_id=?1 AND (?2 IS NULL OR revision=?2) ORDER BY revision DESC LIMIT 1",
            params![ws, version],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()
        .map_err(sqlite_api_error)?;
    let Some((revision, body, checksum, restored_from, created_at)) = row else {
        return if version.is_some() {
            Err(api_error(StatusCode::NOT_FOUND, "本工程没有该策略版本"))
        } else {
            Ok(Snapshot::baseline(ws, 0, false))
        };
    };
    let parsed = serde_json::from_str::<Policy>(&body)
        .ok()
        .filter(|p| p.validate().is_ok() && digest(&body) == checksum);
    match parsed {
        Some(policy) => Ok(Snapshot {
            workspace_id: ws.into(),
            stamp: Stamp {
                revision,
                fallback: false,
                digest: checksum,
            },
            policy,
            restored_from,
            created_at: Some(created_at),
        }),
        None if version.is_none() => Ok(Snapshot::baseline(ws, revision, true)),
        None => Err(api_error(
            StatusCode::CONFLICT,
            "历史策略已损坏，不允许恢复",
        )),
    }
}

pub(super) fn capture_on(db: &Connection, ws: &str) -> Snapshot {
    read(db, ws, None).unwrap_or_else(|_| Snapshot::baseline(ws, 0, true))
}

pub(super) fn capture(path: &Path, ws: &str) -> Snapshot {
    crate::open_session_connection(path)
        .map(|db| capture_on(&db, ws))
        .unwrap_or_else(|_| Snapshot::baseline(ws, 0, true))
}

pub(super) fn for_run(db: &Connection, run: &str) -> rusqlite::Result<Option<Stamp>> {
    let (count,body):(i64,Option<String>)=db.query_row(
        "SELECT COUNT(*), MAX(payload_json) FROM runtime_run_events WHERE run_id=?1 AND event_type='chat.harness_policy'",
        [run],|r|Ok((r.get(0)?,r.get(1)?)))?;
    if count != 1 {
        return Ok(None);
    }
    Ok(body.and_then(|b| serde_json::from_str::<Stamp>(&b).ok()))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    Replace(Policy),
    Rollback(i64),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    workspace_id: String,
    expected_revision: i64,
    change: Change,
}

fn changes(old: &Policy, new: &Policy) -> Vec<Value> {
    let left = json!(old);
    let right = json!(new);
    let mut result = vec![];
    for section in ["recall", "history"] {
        for (key, value) in left[section].as_object().expect("策略组件是对象") {
            if *value != right[section][key] {
                result.push(json!({"component":section,"field":key,"before":value,"after":right[section][key]}));
            }
        }
    }
    result
}

fn transition(db: &mut Connection, ws: &str, request: Request, publish: bool) -> ApiResult<Value> {
    if ws != request.workspace_id {
        return Err(api_error(
            StatusCode::CONFLICT,
            "工程已切换，请重新读取策略",
        ));
    }
    let behavior = if publish {
        rusqlite::TransactionBehavior::Immediate
    } else {
        rusqlite::TransactionBehavior::Deferred
    };
    let tx = db
        .transaction_with_behavior(behavior)
        .map_err(sqlite_api_error)?;
    crate::session_config_journal::ensure_resolved_on(&tx)
        .map_err(|e| api_error(StatusCode::CONFLICT, &e))?;
    let before = read(&tx, ws, None)?;
    if before.stamp.revision != request.expected_revision {
        return Err(api_error(StatusCode::CONFLICT, "策略已变化，请重新比较"));
    }
    let (policy, restore) = match request.change {
        Change::Replace(policy) => (policy, None),
        Change::Rollback(id) => (read(&tx, ws, Some(id))?.policy, Some(id)),
    };
    policy.validate()?;
    let diff = changes(&before.policy, &policy);
    let body = encode(&policy);
    let checksum = digest(&body);
    let changed = before.stamp.fallback || !diff.is_empty();
    let after = if publish && changed {
        let revision = before
            .stamp
            .revision
            .checked_add(1)
            .ok_or_else(|| api_error(StatusCode::CONFLICT, "策略版本已达上限"))?;
        tx.execute("INSERT INTO harness_policies(workspace_id,revision,body,digest,restored_from,created_at)
            VALUES(?1,?2,?3,?4,?5,?6)",params![ws,revision,body,checksum,restore,crate::unix_timestamp_millis()]).map_err(sqlite_api_error)?;
        let saved = read(&tx, ws, Some(revision))?;
        if saved.policy != policy || saved.stamp.digest != checksum {
            return Err(api_error(
                StatusCode::CONFLICT,
                "新策略回读不一致，已取消发布",
            ));
        }
        saved
    } else {
        before
    };
    tx.commit().map_err(sqlite_api_error)?;
    Ok(
        json!({"published":publish && changed,"changes":diff,"candidate_digest":checksum,"active":after}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Lookup {
    revision: Option<i64>,
}

pub(super) async fn get(Query(lookup): Query<Lookup>) -> ApiResult<Json<Snapshot>> {
    let _pin = crate::workspace_activity::pin_workspace()
        .map_err(|e| api_error(StatusCode::CONFLICT, &e))?;
    let db = crate::open_session_connection(&crate::default_session_sqlite_path())
        .map_err(sqlite_api_error)?;
    let ws = crate::workspace_identity(&crate::active_workspace_path());
    read(&db, &ws, lookup.revision).map(Json)
}

fn change(request: Request, publish: bool) -> ApiResult<Json<Value>> {
    let _pin = crate::workspace_activity::pin_workspace()
        .map_err(|e| api_error(StatusCode::CONFLICT, &e))?;
    let mut db = crate::open_session_connection(&crate::default_session_sqlite_path())
        .map_err(sqlite_api_error)?;
    let ws = crate::workspace_identity(&crate::active_workspace_path());
    transition(&mut db, &ws, request, publish).map(Json)
}
pub(super) async fn preview(Json(request): Json<Request>) -> ApiResult<Json<Value>> {
    change(request, false)
}
pub(super) async fn publish(Json(request): Json<Request>) -> ApiResult<Json<Value>> {
    change(request, true)
}

#[cfg(test)]
mod tests;
