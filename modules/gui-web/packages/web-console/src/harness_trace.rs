//! 轨迹从宿主登记、派发收尾和动作验收联合读取。只读投影，不授予重试资格。
pub(crate) mod host;
pub(crate) mod verifier;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) fn migrate(db: &Connection) -> rusqlite::Result<()> {
    let columns = db
        .prepare("PRAGMA table_info(tool_calls)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for field in ["input_fields", "output_bytes"] {
        if !columns.iter().any(|name| name == field) {
            db.execute_batch(&format!(
                "ALTER TABLE tool_calls ADD COLUMN {field} INTEGER"
            ))?;
        }
    }
    if !columns.iter().any(|name| name == "host_check") {
        db.execute_batch("ALTER TABLE tool_calls ADD COLUMN host_check TEXT")?;
    }
    db.execute_batch("CREATE INDEX IF NOT EXISTS idx_cu_host_call
        ON computer_use_runs(provider_tool_call_id, workspace_id, chat_room_id, session_id, turn_id);")?;
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 37 {
        db.execute_batch("PRAGMA user_version=37;")?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Verdict {
    Verified,
    WrongTarget,
    StaleObservation,
    GoalFailed,
    ExecutionFailed,
    DeliveryUnknown,
    Unverified,
}

#[derive(Serialize)]
struct Step {
    step: i64,
    observation_generation: i64,
    before_evidence: bool,
    after_evidence: bool,
    visible_progress: bool,
    delivery_settled: bool,
    elapsed_ms: Option<i64>,
    verdict: Verdict,
}

fn elapsed(start: i64, end: Option<i64>) -> Option<i64> {
    end?.checked_sub(start).filter(|ms| *ms >= 0)
}

// 只接受宿主写入的结构化错误码。工具输出中的“已完成”或页面文本都不能判定结果。
fn read_step(row: &rusqlite::Row<'_>) -> rusqlite::Result<Step> {
    use Verdict::*;
    let started = row.get(5)?;
    let duration = elapsed(started, row.get(6)?);
    let code: Option<String> = row.get(7)?;
    let delivery: Option<String> = row.get(8)?;
    let release: Option<String> = row.get(9)?;
    let goal: Option<String> = row.get(10)?;
    let partial: Option<bool> = row.get(11)?;
    let status: String = row.get(12)?;
    let before = row.get(2)?;
    let after = row.get(3)?;
    let settled = matches!(
        (delivery.as_deref(), release.as_deref()),
        (Some("sent"), Some("released" | "not_needed")) | (Some("not_sent"), Some("not_needed"))
    );
    let verdict = match code.as_deref() {
        Some("stale_observation" | "stale_snapshot") => StaleObservation,
        Some("wrong_target" | "target_mismatch") => WrongTarget,
        _ if !settled || duration.is_none() || partial == Some(true) => DeliveryUnknown,
        Some(_) => ExecutionFailed,
        None if goal.as_deref() == Some("failed") => GoalFailed,
        None if goal.as_deref() == Some("passed") && status == "verified" && before && after => {
            Verified
        }
        _ => Unverified,
    };
    Ok(Step {
        step: row.get(0)?,
        observation_generation: row.get(1)?,
        before_evidence: before,
        after_evidence: after,
        visible_progress: row.get(4)?,
        delivery_settled: settled && duration.is_some() && partial != Some(true),
        elapsed_ms: duration,
        verdict,
    })
}

#[derive(Serialize)]
struct Verification {
    expected: &'static str,
    criteria_count: Option<usize>,
    verdict: Verdict,
    input_fields: Option<usize>,
    output_bytes: Option<usize>,
    elapsed_ms: Option<i64>,
    steps: Vec<Step>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host: Option<host::View>,
}

// 旧版本的 provider 原始编号可以重复。关联使用宿主执行编号并复核整个运行作用域。
// 缺失或有歧义时不猜测，不向调用方暴露目标、截图路径、页面文本或错误原文。
fn computer_steps(
    db: &Connection,
    run: &str,
    call: &str,
) -> rusqlite::Result<(bool, Option<usize>, Vec<Step>)> {
    let mut query = db.prepare_cached(
        "SELECT c.call_id,
            CASE WHEN json_valid(c.terminal_result_json) THEN COALESCE(
                c.state='succeeded'
                AND json_extract(c.terminal_result_json,'$.call_id')=c.call_id
                AND json_extract(c.terminal_result_json,'$.status')='succeeded'
                AND json_type(c.terminal_result_json,'$.goal_achieved')='true',0) ELSE 0 END,
            c.objective_json,c.surface
         FROM runtime_runs r JOIN computer_use_runs c ON c.workspace_id=r.workspace_id
         AND c.chat_room_id=r.chat_room_id AND c.session_id=r.session_id AND c.turn_id=r.legacy_turn_id
         WHERE r.id=?1 AND c.provider_tool_call_id=?2 LIMIT 2")?;
    let pairs = query
        .query_map(params![run, call], |r| {
            // 只有合法的宿主请求才有可判定的目标。数组长度本身不能证明验收条件有效。
            let surface = r.get::<_, String>(3)?;
            let criteria =
                serde_json::from_str::<computer_use::ComputerUseRequest>(&r.get::<_, String>(2)?)
                    .ok()
                    .filter(|request| {
                        request.validate().is_ok()
                            && matches!(surface.as_str(), "desktop" | "browser")
                            && (request.surface == computer_use::ComputerUseSurface::Auto
                                || request.surface.as_str() == surface)
                    })
                    .map(|request| request.success_criteria.len());
            Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, criteria))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let [(cu, success, criteria)] = pairs.as_slice() else {
        return Ok((false, None, vec![]));
    };
    let mut query = db.prepare_cached(
        "SELECT step_index,observation_generation,
            COALESCE(trim(before_evidence_ref) NOT IN ('','null','[]','{}'),0),
            COALESCE(trim(after_evidence_ref) NOT IN ('','null','[]','{}'),0),
            visible_progress,started_at_ms,completed_at_ms,error_code,input_delivery,input_release_status,
            goal_verdict,partial,status FROM computer_use_steps WHERE run_id=?1 ORDER BY step_index")?;
    let steps = query
        .query_map([cu], read_step)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok((*success, *criteria, steps))
}

#[derive(Serialize)]
pub(super) struct Call {
    call_id: String,
    pub tool_name: String,
    pub status: String,
    pub started_at: i64,
    pub updated_at: i64,
    verification: Verification,
}

impl Call {
    pub(super) fn settled_verdict(&self) -> Option<Verdict> {
        let v = &self.verification;
        (matches!(self.status.as_str(), "completed" | "failed")
            && v.elapsed_ms.is_some()
            && v.criteria_count.unwrap_or(0) > 0
            && !v.steps.is_empty()
            && v.steps.iter().all(|s| s.delivery_settled))
        .then_some(v.verdict)
    }
}

const CALL_SQL: &str = "SELECT tool_call_id,tool_name,status,created_at_unix_ms,updated_at_unix_ms,input_fields,output_bytes,
         arguments_digest, CASE WHEN typeof(host_check)='text' AND length(CAST(host_check AS BLOB))<=1024 THEN host_check END
         FROM tool_calls WHERE run_id=?1";

fn read_call(db: &Connection, run: &str, row: &rusqlite::Row<'_>) -> rusqlite::Result<Call> {
    use Verdict::*;
    let id: String = row.get(0)?;
    let name: String = row.get(1)?;
    let status: String = row.get(2)?;
    let start: i64 = row.get(3)?;
    let end: i64 = row.get(4)?;
    let cu = matches!(
        name.replace('-', "_").as_str(),
        "computer_use_perform" | "computer_use.perform"
    );
    let (succeeded, criteria_count, steps) = if cu {
        computer_steps(db, run, &id)?
    } else {
        (false, None, vec![])
    };
    let host = host::project(
        db,
        run,
        &id,
        &name,
        &status,
        &row.get::<_, String>(7)?,
        row.get(8)?,
    )?;
    let proof = host.as_ref().and_then(|entry| entry.proof);
    let criteria_count = criteria_count.or_else(|| proof.map(|_| 1));
    let last = steps.last().map(|s| s.verdict);
    let verdict = match (status.as_str(), last) {
        ("unknown" | "timed_out_outcome_unknown" | "cancelled_outcome_unknown", _) => {
            DeliveryUnknown
        }
        _ if proof.is_some_and(|check| check.interrupted) => DeliveryUnknown,
        ("completed", None) if !cu && end >= start && proof.is_some() => {
            if proof.is_some_and(|check| check.passed) {
                Verified
            } else {
                GoalFailed
            }
        }
        (_, Some(v @ (StaleObservation | WrongTarget))) => v,
        _ if steps.iter().any(|s| !s.delivery_settled) => DeliveryUnknown,
        ("completed", Some(Verified))
            if succeeded && end >= start && criteria_count.unwrap_or(0) > 0 =>
        {
            Verified
        }
        (_, Some(GoalFailed)) => GoalFailed,
        ("failed", _) | (_, Some(ExecutionFailed)) => ExecutionFailed,
        _ => Unverified,
    };
    let pending = matches!(status.as_str(), "awaiting_approval" | "dispatched");
    let verification = Verification {
        expected: if cu {
            "computer_use_goal"
        } else if let Some(check) = proof {
            match check.check {
                verifier::Check::FileContent => "file_content",
                verifier::Check::ArtifactVersion => "artifact_version",
                verifier::Check::ProcessExit => "process_exit",
                verifier::Check::TestExit => "test_exit",
            }
        } else {
            "independent_check"
        },
        verdict,
        criteria_count,
        input_fields: row.get(5)?,
        output_bytes: row.get(6)?,
        elapsed_ms: elapsed(start, (!pending).then_some(end)),
        steps,
        host,
    };

    Ok(Call {
        call_id: id,
        tool_name: name,
        status,
        started_at: start,
        updated_at: end,
        verification,
    })
}

pub(super) fn find(db: &Connection, run: &str, id: &str) -> rusqlite::Result<Option<Call>> {
    use rusqlite::OptionalExtension;
    db.prepare_cached(&format!("{CALL_SQL} AND tool_call_id=?2"))?
        .query_row(params![run, id], |row| read_call(db, run, row))
        .optional()
}

pub(super) fn calls(db: &Connection, run: &str) -> rusqlite::Result<Vec<Value>> {
    let mut tools = db.prepare_cached(&format!(
        "{CALL_SQL} ORDER BY created_at_unix_ms,tool_call_id"
    ))?;
    let rows = tools.query_map([run], |row| read_call(db, run, row).map(|item| json!(item)))?;
    rows.collect()
}

#[cfg(test)]
mod host_tests;
#[cfg(test)]
mod tests;
