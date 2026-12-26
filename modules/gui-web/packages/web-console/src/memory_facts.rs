//! 带来源的事实与普通摘要分开管理。只保存引用和版本，读取时复核原消息。
//! 工具和助手分别记录观察与推断，不能覆盖用户期望，也不授权任何工具调用。
use crate::{api_error, sqlite_api_error, ApiResult, MemoryBeadDto, StatusCode};
use axum::{
    extract::{Path as AxumPath, Query},
    Json,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
mod sources;
pub(super) use sources::{proof, tool_outputs};

pub(super) fn migrate(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS memory_facts(
            workspace_id TEXT NOT NULL, session_id TEXT NOT NULL, entity_key TEXT NOT NULL,
            version INTEGER NOT NULL, source TEXT NOT NULL, run_id TEXT NOT NULL, room_id TEXT NOT NULL,
            message_id TEXT NOT NULL, digest TEXT NOT NULL, quote_start INTEGER NOT NULL, quote_bytes INTEGER NOT NULL,
            scope TEXT NOT NULL, submission_id TEXT, source_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
            effective_at INTEGER NOT NULL, expires_at INTEGER, revoked INTEGER NOT NULL,
            PRIMARY KEY(workspace_id,session_id,entity_key,version),
            UNIQUE(workspace_id,session_id,entity_key,room_id,message_id),
            FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS idx_submissions_run ON chat_submissions(run_id);")?;
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 39 {
        db.execute_batch("PRAGMA user_version=39;")?;
    }
    Ok(())
}

#[derive(Deserialize, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Scope {
    Project,
    Room,
    Submission,
}

impl Scope {
    fn name(self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::Room => "room",
            Self::Submission => "submission",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    workspace_id: String,
    entity_key: String,
    expected_version: i64,
    run_id: String,
    message_id: String,
    quote: String,
    scope: Scope,
    client_message_id: Option<String>,
    effective_at: Option<i64>,
    expires_at: Option<i64>,
    #[serde(default)]
    revoke: bool,
}

fn check_key(key: &str) -> ApiResult<()> {
    if key.is_empty()
        || key.len() > 128
        || !key
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | '/'))
    {
        return Err(api_error(StatusCode::BAD_REQUEST, "对象标识无效"));
    }
    Ok(())
}

fn current_version(db: &Connection, ws: &str, session: &str, key: &str) -> rusqlite::Result<i64> {
    db.query_row(
        "SELECT COALESCE(MAX(version),0) FROM memory_facts
        WHERE workspace_id=?1 AND session_id=?2 AND entity_key=?3",
        params![ws, session, key],
        |r| r.get(0),
    )
}

fn receipt_scope(ws: &str, session: &str, room: &str) -> String {
    crate::chat_submissions::scope(ws, Some(session), Some(room), &[session.to_owned()])
}

fn record(db: &mut Connection, ws: &str, session: &str, req: Record, now: i64) -> ApiResult<Value> {
    check_key(&req.entity_key)?;
    if ws != req.workspace_id {
        return Err(api_error(StatusCode::CONFLICT, "工程已切换"));
    }
    if req.quote.trim().is_empty()
        || req.quote.chars().count() > 240
        || req.quote.chars().any(char::is_control)
    {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "请选择 1 至 240 个可见字符",
        ));
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(sqlite_api_error)?;
    let source = sources::resolve(&tx, ws, session, &req)?;
    let effective = req.effective_at.unwrap_or(source.timestamp);
    if effective < 0
        || req
            .expires_at
            .is_some_and(|end| end <= effective || end <= now || req.revoke)
        || (req.scope == Scope::Submission) != req.client_message_id.is_some()
        || req.scope == Scope::Submission && req.expires_at.is_none() && !req.revoke
    {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "有效期或单次提交作用域无效",
        ));
    }
    if let Some(id) = req.client_message_id.as_deref() {
        crate::chat_submissions::validate_id(id)?;
        let used: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM chat_submissions WHERE scope=?1 AND client_message_id=?2)",
            params![receipt_scope(ws,session,&source.room),id],|r|r.get(0)).map_err(sqlite_api_error)?;
        if used {
            return Err(api_error(
                StatusCode::CONFLICT,
                "已经接纳的提交不能追补单次规则",
            ));
        }
    }
    let current = current_version(&tx, ws, session, &req.entity_key).map_err(sqlite_api_error)?;
    let stale: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM memory_facts
        WHERE workspace_id=?1 AND session_id=?2 AND entity_key=?3 AND
            ((room_id=?4 AND message_id=?5) OR (source=?6 AND source_at>=?7
             AND (scope='project' OR (room_id=?4 AND
                 ((scope='room' AND ?8 IN ('room','submission')) OR
                  (scope='submission' AND submission_id=?9)))))))",
            params![
                ws,
                session,
                req.entity_key,
                source.room,
                req.message_id,
                source.kind,
                source.timestamp,
                req.scope.name(),
                req.client_message_id
            ],
            |r| r.get(0),
        )
        .map_err(sqlite_api_error)?;
    if effective < source.timestamp || stale || current != req.expected_version {
        return Err(api_error(
            StatusCode::CONFLICT,
            "消息已登记、早于当前来源或版本已变化",
        ));
    }
    let version = current
        .checked_add(1)
        .ok_or_else(|| api_error(StatusCode::CONFLICT, "事实版本达到上限"))?;
    let inserted = tx.execute("INSERT INTO memory_facts(workspace_id,session_id,entity_key,version,source,run_id,room_id,
        message_id,digest,quote_start,quote_bytes,scope,submission_id,source_at,received_at,effective_at,expires_at,revoked)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
        params![ws,session,req.entity_key,version,source.kind,req.run_id,source.room,req.message_id,
        source.digest,source.offset,req.quote.len(),req.scope.name(),req.client_message_id,source.timestamp,now,
        effective,req.expires_at,req.revoke]).map_err(sqlite_api_error)?;
    if inserted != 1 {
        return Err(api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "未写入事实版本",
        ));
    }
    tx.commit().map_err(sqlite_api_error)?;
    Ok(
        json!({"entity_key":req.entity_key,"source":source.kind,"version":version,
        "received_at":now,"effective_at":effective,"expires_at":req.expires_at,"revoked":req.revoke}),
    )
}

#[derive(Debug, Serialize)]
struct Fact {
    version: i64,
    source: String,
    scope: String,
    run_id: String,
    message_id: String,
    room_id: String,
    source_at: i64,
    received_at: i64,
    effective_at: i64,
    expires_at: Option<i64>,
    state: &'static str,
    #[serde(skip)]
    value: Option<String>,
}

#[derive(Default, Serialize)]
struct Resolved {
    user_rule: Option<Fact>,
    tool_evidence: Option<Fact>,
    assistant_inference: Option<Fact>,
}

impl Resolved {
    fn compare(&self) -> &'static str {
        let (Some(user), Some(tool)) = (&self.user_rule, &self.tool_evidence) else {
            return "unknown";
        };
        if tool.source_at < user.effective_at.max(user.source_at) {
            return "unknown";
        }
        match (&user.value, &tool.value) {
            (Some(a), Some(b)) if a == b => "matches",
            (Some(_), Some(_)) => "differs",
            _ => "unknown",
        }
    }
}

struct View<'a> {
    ws: &'a str,
    session: &'a str,
    room: Option<&'a str>,
    run: Option<&'a str>,
    now: i64,
}

// 先按生效时间、作用域和版本决定哪一条控制当前值，再校验来源。
// 已撤销或失去来源的最新版会阻挡历史值。到期的临时例外才让位给长期规则。
fn resolve(
    db: &Connection,
    view: &View<'_>,
    key: Option<&str>,
    only_rules: bool,
) -> rusqlite::Result<BTreeMap<String, Resolved>> {
    let submission: Option<String> = match (view.room, view.run) {
        (Some(room), Some(run)) => db
            .query_row(
                "SELECT client_message_id FROM chat_submissions
            WHERE run_id=?1 AND scope=?2",
                params![run, receipt_scope(view.ws, view.session, room)],
                |r| r.get(0),
            )
            .optional()?,
        _ => None,
    };
    let mut stmt = db.prepare_cached(
        "WITH ranked AS (
            SELECT f.*,ROW_NUMBER() OVER(PARTITION BY entity_key,source ORDER BY
                CASE scope WHEN 'submission' THEN 2 WHEN 'room' THEN 1 ELSE 0 END DESC,version DESC) AS rank
            FROM memory_facts f
            WHERE workspace_id=?1 AND session_id=?2 AND (?3 IS NULL OR entity_key=?3)
            AND (NOT ?4 OR source='user_rule') AND received_at<=?5 AND effective_at<=?5 AND (expires_at IS NULL OR expires_at>?5)
            AND (scope='project' OR (room_id=?6 AND (scope='room' OR (scope='submission' AND submission_id=?7))))
         )
         SELECT f.entity_key,f.version,f.source,f.scope,f.run_id,f.message_id,f.room_id,
             f.source_at,f.received_at,f.effective_at,f.expires_at,f.revoked,f.digest,f.quote_start,f.quote_bytes,
             m.role,m.kind,m.content
         FROM ranked f LEFT JOIN chat_rooms live ON f.room_id=live.id
         LEFT JOIN chat_room_messages m ON m.room_id=live.id AND m.id=f.message_id AND m.created_at=f.source_at
         WHERE f.rank=1")?;
    let mut rows = stmt.query(params![
        view.ws,
        view.session,
        key,
        only_rules,
        view.now,
        view.room,
        submission
    ])?;
    let mut result = BTreeMap::<String, Resolved>::new();
    while let Some(r) = rows.next()? {
        let revoked = r.get::<_, bool>(11)?;
        let body: Option<String> = r.get(17)?;
        let value = if let Some(text) = body.filter(|_| !revoked) {
            let role: String = r.get(15)?;
            let kind: String = r.get(16)?;
            let offset: usize = r.get(13)?;
            if sources::digest(&role, &kind, &text) == r.get::<_, String>(12)? {
                offset
                    .checked_add(r.get(14)?)
                    .and_then(|end| text.get(offset..end))
                    .map(str::to_owned)
            } else {
                None
            }
        } else {
            None
        };
        let item = Fact {
            version: r.get(1)?,
            source: r.get(2)?,
            scope: r.get(3)?,
            run_id: r.get(4)?,
            message_id: r.get(5)?,
            room_id: r.get(6)?,
            source_at: r.get(7)?,
            received_at: r.get(8)?,
            effective_at: r.get(9)?,
            expires_at: r.get(10)?,
            state: if revoked {
                "revoked"
            } else if value.is_some() {
                "active"
            } else {
                "unknown"
            },
            value,
        };
        let resolution = result.entry(r.get(0)?).or_default();
        match item.source.as_str() {
            "user_rule" => resolution.user_rule = Some(item),
            "tool_evidence" => resolution.tool_evidence = Some(item),
            "assistant_inference" => resolution.assistant_inference = Some(item),
            _ => {}
        }
    }
    Ok(result)
}

// 只在核对过当前来源的规则上生成引用，不能靠普通记忆的名称或来源字符串推断。
#[derive(Debug, Clone, Serialize)]
pub(super) struct RuleSource {
    entity_key: String,
    version: i64,
    scope: String,
    room_id: String,
    run_id: String,
    message_id: String,
}

pub(super) type RuleSources = BTreeMap<String, RuleSource>;

#[derive(Default)]
pub(super) struct Rules {
    pub active: Vec<MemoryBeadDto>,
    pub sources: RuleSources,
    suppressed: HashSet<String>,
    managed_messages: HashSet<String>,
}

impl Rules {
    pub(super) fn is_empty(&self) -> bool {
        self.managed_messages.is_empty()
    }
    pub(super) fn allows(&self, bead: &MemoryBeadDto) -> bool {
        !self.suppressed.contains(&bead.id)
            && !self.sources.contains_key(&bead.id)
            && !(bead.origin_table.as_deref() == Some("chat_room_messages")
                && bead
                    .origin_message_id
                    .as_ref()
                    .is_some_and(|id| self.managed_messages.contains(id)))
    }
}

fn rules_on(db: &Connection, view: &View<'_>) -> rusqlite::Result<Rules> {
    let mut out = Rules::default();
    let mut managed = db.prepare_cached(
        "SELECT message_id FROM memory_facts WHERE workspace_id=?1 AND session_id=?2",
    )?;
    out.managed_messages = managed
        .query_map(params![view.ws, view.session], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if out.managed_messages.is_empty() {
        return Ok(out);
    }
    let resolved_rules = resolve(db, view, None, true)?;
    if resolved_rules.is_empty() {
        return Ok(out);
    }
    // 同一会话一次读取旧实体索引，避免逐条规则扫描侧表。
    let mut legacy = db.prepare_cached(
        "SELECT bead_id,entity_key FROM memory_meta WHERE session_id=?1 AND entity_key IS NOT NULL",
    )?;
    let mut rows = legacy.query([view.session])?;
    while let Some(row) = rows.next()? {
        if resolved_rules.contains_key(&row.get::<_, String>(1)?) {
            out.suppressed.insert(row.get(0)?);
        }
    }
    for (key, resolved) in resolved_rules {
        let Some(user) = resolved.user_rule else {
            continue;
        };
        let Some(value) = user.value else {
            continue;
        };
        let summary = format!("{key} = {value}");
        let id = format!("fact-{}-{}", key, user.version);
        out.sources.insert(
            id.clone(),
            RuleSource {
                entity_key: key,
                version: user.version,
                scope: user.scope.clone(),
                room_id: user.room_id,
                run_id: user.run_id,
                message_id: user.message_id.clone(),
            },
        );
        out.active.push(MemoryBeadDto {
            id,
            kind: "preference".into(),
            layer: "L1".into(),
            source: format!("user-rule/{}@{}", user.scope, user.version),
            pinned: true,
            confidence: 1.0,
            created_at: user.effective_at as u64,
            origin_message_id: Some(user.message_id),
            origin_table: Some("chat_room_messages".into()),
            token_count: Some(crate::estimate_bead_tokens(&summary)),
            summary,
        });
    }
    out.active.sort_by_key(|b| std::cmp::Reverse(b.created_at));
    Ok(out)
}

pub(super) fn indexable(path: &Path, agent: &crate::AgentSessionDto) -> Vec<(String, String)> {
    let ws = crate::workspace_identity(&crate::active_workspace_path());
    let Ok(rules) = rules(path, &ws, &agent.id, None, None) else {
        return Vec::new();
    };
    let stale = crate::load_superseded_bead_ids(path, &agent.id);
    agent
        .memory_beads
        .iter()
        .filter(|b| {
            !b.layer.eq_ignore_ascii_case("L4") && rules.allows(b) && !stale.contains(&b.id)
        })
        .map(|b| (b.id.clone(), b.summary.clone()))
        .collect()
}

pub(super) fn rules(
    path: &Path,
    ws: &str,
    session: &str,
    room: Option<&str>,
    run: Option<&str>,
) -> rusqlite::Result<Rules> {
    if !path.exists() {
        return Ok(Rules::default());
    }
    let db = crate::open_session_connection(path)?;
    let tx = db.unchecked_transaction()?;
    let rules = rules_on(
        &tx,
        &View {
            ws,
            session,
            room,
            run,
            now: crate::unix_timestamp_millis() as i64,
        },
    )?;
    tx.commit()?;
    Ok(rules)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Lookup {
    workspace_id: String,
    entity_key: String,
    room_id: Option<String>,
    run_id: Option<String>,
}

fn inspect(db: &Connection, view: &View<'_>, key: &str) -> ApiResult<Value> {
    check_key(key)?;
    let tx = db.unchecked_transaction().map_err(sqlite_api_error)?;
    let version = current_version(&tx, view.ws, view.session, key).map_err(sqlite_api_error)?;
    let result = resolve(&tx, view, Some(key), false)
        .map_err(sqlite_api_error)?
        .remove(key)
        .unwrap_or_default();
    let value = result.user_rule.as_ref().and_then(|r| r.value.as_ref());
    let mut history = tx.prepare("SELECT version,source,scope,run_id,message_id,received_at,effective_at,expires_at,revoked
        FROM memory_facts WHERE workspace_id=?1 AND session_id=?2 AND entity_key=?3
        AND (scope='project' OR room_id=?4) ORDER BY version DESC LIMIT 64").map_err(sqlite_api_error)?;
    let entries = history.query_map(params![view.ws,view.session,key,view.room],|r|Ok(json!({
        "version":r.get::<_,i64>(0)?,"source":r.get::<_,String>(1)?,"scope":r.get::<_,String>(2)?,
        "run_id":r.get::<_,String>(3)?,"message_id":r.get::<_,String>(4)?,
        "received_at":r.get::<_,i64>(5)?,"effective_at":r.get::<_,i64>(6)?,
        "expires_at":r.get::<_,Option<i64>>(7)?,"revoked":r.get::<_,bool>(8)?
    }))).map_err(sqlite_api_error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(sqlite_api_error)?;
    Ok(
        json!({"entity_key":key,"version":version,"desired":value,"evidence":result,
        "comparison":result.compare(),"history":entries}),
    )
}

pub(super) async fn get(
    AxumPath(session): AxumPath<String>,
    Query(lookup): Query<Lookup>,
) -> ApiResult<Json<Value>> {
    crate::workspace_activity::with_session_db(move |db, ws, now| {
        if ws != lookup.workspace_id {
            return Err(api_error(StatusCode::CONFLICT, "工程已切换"));
        }
        inspect(
            db,
            &View {
                ws,
                session: &session,
                room: lookup.room_id.as_deref(),
                run: lookup.run_id.as_deref(),
                now,
            },
            &lookup.entity_key,
        )
    })
    .await
    .map(Json)
}

pub(super) async fn post(
    AxumPath(session): AxumPath<String>,
    Json(req): Json<Record>,
) -> ApiResult<Json<Value>> {
    crate::workspace_activity::with_session_db(move |db, ws, now| {
        record(db, ws, &session, req, now)
    })
    .await
    .map(Json)
}

#[cfg(test)]
mod tests;
