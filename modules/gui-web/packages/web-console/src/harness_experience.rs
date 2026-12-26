//! 人工审阅的操作经验。只向匹配的失败轨迹展示建议，不写用户记忆，不调工具。
//! 最新版本一旦失效就停止建议。撤销通过追加版本保留审阅历史。
use crate::{api_error, harness_policy, sqlite_api_error, ApiResult, StatusCode};
use axum::{extract::Query, Json};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

mod evidence;
const CANDIDATE_LIMIT: usize = 32;

pub(super) fn migrate(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS harness_experiences(
        workspace_id TEXT NOT NULL,lesson_key TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>0),
        selector TEXT, body TEXT,digest TEXT NOT NULL,created_at INTEGER NOT NULL,
        PRIMARY KEY(workspace_id,lesson_key,version)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_harness_experiences_scope
        ON harness_experiences(workspace_id,selector,lesson_key,version);")?;
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 40 {
        db.execute_batch("PRAGMA user_version=40;")?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reference {
    run_id: String,
    call_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Lesson {
    failed: Reference,
    verified: Reference,
    cause: String,
    steps: Vec<String>,
    expires_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct Entry {
    lesson: Lesson,
    proof: evidence::Proof,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    Register(Lesson),
    Retire,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    workspace_id: String,
    key: String,
    expected_version: i64,
    change: Change,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Lookup {
    workspace_id: String,
    key: Option<String>,
    before: Option<i64>,
    run_id: Option<String>,
    call_id: Option<String>,
}

fn digest(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
}

fn check_key(key: &str) -> ApiResult<()> {
    if key.is_empty()
        || key.len() > 96
        || !key
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(api_error(StatusCode::BAD_REQUEST, "经验标识无效"));
    }
    Ok(())
}

fn check_text(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 240 && !value.chars().any(char::is_control)
}

fn version_on(db: &Connection, ws: &str, key: &str) -> rusqlite::Result<i64> {
    db.query_row("SELECT COALESCE(MAX(version),0) FROM harness_experiences WHERE workspace_id=?1 AND lesson_key=?2",
        params![ws,key],|r|r.get(0))
}

fn publish(db: &mut Connection, ws: &str, request: Request, now: i64) -> ApiResult<Value> {
    if ws != request.workspace_id {
        return Err(api_error(StatusCode::CONFLICT, "工程已切换"));
    }
    let key = request.key;
    check_key(&key)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(sqlite_api_error)?;
    let current = version_on(&tx, ws, &key).map_err(sqlite_api_error)?;
    if current != request.expected_version {
        return Err(api_error(StatusCode::CONFLICT, "经验版本已变化"));
    }
    let version = current
        .checked_add(1)
        .ok_or_else(|| api_error(StatusCode::CONFLICT, "经验版本达到上限"))?;
    let entry = match request.change {
        Change::Register(lesson) => {
            if lesson.expires_at <= now
                || !check_text(&lesson.cause)
                || !(1..=8).contains(&lesson.steps.len())
                || !lesson.steps.iter().all(|s| check_text(s))
            {
                return Err(api_error(
                    StatusCode::BAD_REQUEST,
                    "请提供原因、1 至 8 个改进步骤和有效截止时间",
                ));
            }
            let proof = evidence::pair(&tx, ws, &lesson, now)
                .map_err(sqlite_api_error)?
                .ok_or_else(|| {
                    api_error(
                        StatusCode::CONFLICT,
                        "缺少同一目标、范围与策略下先失败后通过的独立验收记录",
                    )
                })?;
            if proof.scope.policy != harness_policy::read(&tx, ws, None)?.stamp {
                return Err(api_error(StatusCode::CONFLICT, "验收所用策略已失效"));
            }
            Some(Entry { lesson, proof })
        }
        Change::Retire => {
            if current == 0 {
                return Err(api_error(StatusCode::NOT_FOUND, "没有可撤销的经验"));
            }
            None
        }
    };
    let selector = entry.as_ref().map(|e| e.proof.scope.selector());
    let body = entry.as_ref().map(|e| json!(e).to_string());
    let checksum = digest(&json!([ws, key, version, selector, body, now]));
    tx.execute("INSERT INTO harness_experiences(workspace_id,lesson_key,version,selector,body,digest,created_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7)",params![ws,key,version,selector,body,checksum,now]).map_err(sqlite_api_error)?;
    tx.commit().map_err(sqlite_api_error)?;
    Ok(json!({"key":key,"version":version,"retired":entry.is_none(),"created_at":now}))
}

struct Stored {
    key: String,
    version: i64,
    created_at: i64,
    entry: Option<Entry>,
    damaged: bool,
}

impl Stored {
    fn read(ws: &str, r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        let key = r.get::<_, String>(0)?;
        let version = r.get::<_, i64>(1)?;
        let selector = r.get::<_, Option<String>>(2)?;
        let body = r.get::<_, Option<String>>(3)?;
        let created_at = r.get::<_, i64>(4)?;
        let expected = digest(&json!([ws, key, version, selector, body, created_at]));
        let entry = body
            .as_ref()
            .and_then(|s| serde_json::from_str::<Entry>(s).ok());
        let damaged = r.get::<_, String>(5)? != expected
            || (body.is_some() && entry.is_none())
            || entry.as_ref().map(|e| e.proof.scope.selector()) != selector;
        Ok(Self {
            key,
            version,
            created_at,
            entry,
            damaged,
        })
    }

    fn status(
        &self,
        db: &Connection,
        ws: &str,
        policy: &harness_policy::Stamp,
        now: i64,
    ) -> ApiResult<&'static str> {
        if self.damaged {
            return Ok("damaged");
        }
        let Some(entry) = &self.entry else {
            return Ok("retired");
        };
        if entry.lesson.expires_at <= now {
            return Ok("expired");
        }
        if &entry.proof.scope.policy != policy || policy.fallback {
            return Ok("policy_changed");
        }
        if evidence::pair(db, ws, &entry.lesson, self.created_at)
            .map_err(sqlite_api_error)?
            .as_ref()
            != Some(&entry.proof)
        {
            return Ok("evidence_changed");
        }
        Ok("eligible")
    }
    fn review(&self, status: &str) -> Value {
        json!({"key":self.key,"version":self.version,"created_at":self.created_at,"status":status})
    }
}

fn history(
    db: &Connection,
    ws: &str,
    key: &str,
    before: Option<i64>,
    now: i64,
) -> ApiResult<Value> {
    check_key(key)?;
    let current = version_on(db, ws, key).map_err(sqlite_api_error)?;
    let policy = harness_policy::read(db, ws, None)?.stamp;
    let mut stmt=db.prepare_cached("SELECT lesson_key,version,selector,body,created_at,digest FROM harness_experiences
        WHERE workspace_id=?1 AND lesson_key=?2 AND (?3 IS NULL OR version<?3) ORDER BY version DESC LIMIT 64")
        .map_err(sqlite_api_error)?;
    let rows = stmt
        .query_map(params![ws, key, before], |r| Stored::read(ws, r))
        .map_err(sqlite_api_error)?;
    let mut revisions = Vec::new();
    for row in rows {
        let item = row.map_err(sqlite_api_error)?;
        let status = if item.damaged {
            "damaged"
        } else if current != item.version {
            "superseded"
        } else {
            item.status(db, ws, &policy, now)?
        };
        let mut review = item.review(status);
        if let Some(e) = item.entry.filter(|_| !item.damaged) {
            review["scope"] = json!(e.proof.scope);
            review["lesson"] = json!(e.lesson);
        }
        revisions.push(review);
    }
    Ok(json!({"version":current,"history":revisions}))
}

// 同一来源任务不自荐。范围取自新运行的独立失败记录，不接受客户端自报的标签。
fn recall(db: &Connection, ws: &str, target: &Reference, now: i64) -> ApiResult<Value> {
    let Some(actual) = evidence::load(db, ws, target).map_err(sqlite_api_error)? else {
        return Err(api_error(StatusCode::CONFLICT, "没有可核实的操作结果"));
    };
    let policy = harness_policy::read(db, ws, None)?.stamp;
    if policy != actual.scope.policy || !actual.scope.is_failure() {
        let status = if policy != actual.scope.policy {
            "policy_changed"
        } else {
            "no_failure"
        };
        return Ok(json!({"status":status,"reviews":[],"suggestions":[]}));
    }
    let mut stmt = db
        .prepare_cached(
            "SELECT lesson_key,version,selector,body,created_at,digest FROM harness_experiences h
        WHERE workspace_id=?1 AND selector=?2 AND NOT EXISTS(
            SELECT 1 FROM harness_experiences n WHERE n.workspace_id=h.workspace_id
             AND n.lesson_key=h.lesson_key AND n.version>h.version)
        ORDER BY lesson_key LIMIT ?3",
        )
        .map_err(sqlite_api_error)?;
    let rows = stmt
        .query_map(
            params![ws, actual.scope.selector(), CANDIDATE_LIMIT + 1],
            |r| Stored::read(ws, r),
        )
        .map_err(sqlite_api_error)?;
    let mut reviews = Vec::new();
    let mut eligible = Vec::new();
    let mut blocked = false;
    for row in rows {
        let candidate = row.map_err(sqlite_api_error)?;
        if reviews.len() == CANDIDATE_LIMIT {
            return Ok(json!({"status":"too_many","reviews":reviews,"suggestions":[]}));
        }
        let mut status = candidate.status(db, ws, &policy, now)?;
        if status == "damaged" {
            blocked = true
        }
        if status == "eligible" {
            if let Some(e) = &candidate.entry {
                if e.lesson.failed.run_id == target.run_id
                    || e.lesson.verified.run_id == target.run_id
                {
                    status = "source_task";
                } else if e.proof.scope == actual.scope {
                    eligible.push((candidate.key.clone(), candidate.version, e.lesson.clone()));
                }
            }
        }
        reviews.push(candidate.review(status));
    }
    // 冲突时只返回可审阅的版本号，绝不按时间或字典序武断地选一条。
    let conflict = eligible
        .windows(2)
        .any(|pair| pair[0].2.steps != pair[1].2.steps || pair[0].2.cause != pair[1].2.cause);
    let status = if blocked {
        "damaged"
    } else if conflict {
        "conflict"
    } else if eligible.is_empty() {
        "no_match"
    } else {
        "suggested"
    };
    let suggestions = if status == "suggested" {
        eligible
            .into_iter()
            .map(|(key, version, lesson)| json!({"key":key,"version":version,"lesson":lesson}))
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    Ok(json!({"status":status,"scope":actual.scope,"reviews":reviews,"suggestions":suggestions}))
}

fn inspect(db: &Connection, ws: &str, query: Lookup, now: i64) -> ApiResult<Value> {
    if ws != query.workspace_id {
        return Err(api_error(StatusCode::CONFLICT, "工程已切换"));
    }
    let tx = db.unchecked_transaction().map_err(sqlite_api_error)?;
    match (query.key, query.before, query.run_id, query.call_id) {
        (Some(key), before, None, None) => history(&tx, ws, &key, before, now),
        (None, None, Some(run_id), Some(call_id)) => {
            recall(&tx, ws, &Reference { run_id, call_id }, now)
        }
        _ => Err(api_error(
            StatusCode::BAD_REQUEST,
            "按经验标识查历史，或按运行编号与调用编号查建议",
        )),
    }
}

async fn on_workspace(
    f: impl FnOnce(&mut Connection, &str, i64) -> ApiResult<Value> + Send + 'static,
) -> ApiResult<Json<Value>> {
    tokio::task::spawn_blocking(move || {
        let _pin = crate::workspace_activity::pin_workspace()
            .map_err(|e| api_error(StatusCode::CONFLICT, &e))?;
        let mut db = crate::open_session_connection(&crate::default_session_sqlite_path())
            .map_err(sqlite_api_error)?;
        let ws = crate::workspace_identity(&crate::active_workspace_path());
        f(&mut db, &ws, crate::unix_timestamp_millis() as i64).map(Json)
    })
    .await
    .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "经验读取失败"))?
}

pub(super) async fn get(Query(query): Query<Lookup>) -> ApiResult<Json<Value>> {
    on_workspace(move |db, ws, now| inspect(db, ws, query, now)).await
}

pub(super) async fn post(Json(request): Json<Request>) -> ApiResult<Json<Value>> {
    on_workspace(move |db, ws, now| publish(db, ws, request, now)).await
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod trials;
