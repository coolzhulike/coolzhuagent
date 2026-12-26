//! 每次登记及召回都复核两个独立运行。摘要绑定请求、动作、前后证据和宿主验收。
//! 数据库中已有的目标文本、截图引用和外部响应不复制到经验库。
use super::*;
use crate::harness_trace::{self, Verdict};
use computer_use::ComputerUseRequest;
use rusqlite::OptionalExtension;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct Scope {
    pub session_id: String,
    pub room_id: String,
    pub tool_name: String,
    pub surface: String,
    pub action_type: String,
    pub problem: Verdict,
    pub policy: harness_policy::Stamp,
}

impl Scope {
    pub fn is_failure(&self) -> bool {
        matches!(
            self.problem,
            Verdict::WrongTarget
                | Verdict::StaleObservation
                | Verdict::GoalFailed
                | Verdict::ExecutionFailed
        )
    }

    pub fn selector(&self) -> String {
        digest(&json!([
            self.session_id,
            self.room_id,
            self.tool_name,
            self.surface,
            self.action_type,
            self.problem
        ]))
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct Proof {
    pub scope: Scope,
    fingerprint: String,
}

pub(super) struct Evidence {
    pub scope: Scope,
    objective: String,
    fingerprint: String,
    start: i64,
    end: i64,
}

pub(super) fn load(
    db: &Connection,
    ws: &str,
    id: &Reference,
) -> rusqlite::Result<Option<Evidence>> {
    let Some(call) = harness_trace::find(db, &id.run_id, &id.call_id)? else {
        return Ok(None);
    };
    let Some(problem) = call.settled_verdict() else {
        return Ok(None);
    };
    let Some(policy) = harness_policy::for_run(db, &id.run_id)?.filter(|p| !p.fallback) else {
        return Ok(None);
    };
    // find 已经排除同一宿主编号关联多个动作执行的歧义。
    let mut stmt=db.prepare_cached(
        "SELECT r.session_id,r.chat_room_id,c.surface,c.objective_json,s.action_type,c.call_id,
            s.action_fingerprint,s.before_evidence_ref,s.after_evidence_ref,c.terminal_result_json,r.state
         FROM runtime_runs r JOIN computer_use_runs c ON c.workspace_id=r.workspace_id
              AND c.chat_room_id=r.chat_room_id AND c.session_id=r.session_id AND c.turn_id=r.legacy_turn_id
         JOIN computer_use_steps s ON s.run_id=c.call_id
         JOIN chat_rooms room ON room.id=r.chat_room_id JOIN sessions a ON a.id=r.session_id
         WHERE r.id=?1 AND c.provider_tool_call_id=?2 AND r.workspace_id=?3
           AND r.kind='chat_turn' AND r.state IN ('completed','failed')
           AND c.surface IN ('browser','desktop')
           AND c.state IN ('failed','succeeded')
         ORDER BY s.step_index DESC LIMIT 1")?;
    let raw = stmt
        .query_row(params![id.run_id, id.call_id, ws], |r| {
            let detail = json!([
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, Option<String>>(9)?
            ]);
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                detail,
                r.get::<_, String>(10)?,
            ))
        })
        .optional()?;
    let Some((session_id, room_id, surface, input, action_type, detail, state)) = raw else {
        return Ok(None);
    };
    let Ok(request) = serde_json::from_str::<ComputerUseRequest>(&input) else {
        return Ok(None);
    };
    if request.validate().is_err()
        || (problem == Verdict::Verified && state != "completed")
        || action_type.is_empty()
        || !action_type
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Ok(None);
    }
    let objective = digest(&json!(request));
    let fingerprint = digest(&json!([id, call, detail, objective, state]));
    let scope = Scope {
        session_id,
        room_id,
        tool_name: call.tool_name,
        surface,
        action_type,
        problem,
        policy,
    };
    Ok(Some(Evidence {
        scope,
        objective,
        fingerprint,
        start: call.started_at,
        end: call.updated_at,
    }))
}

pub(super) fn pair(
    db: &Connection,
    ws: &str,
    lesson: &Lesson,
    now: i64,
) -> rusqlite::Result<Option<Proof>> {
    if lesson.failed.run_id == lesson.verified.run_id {
        return Ok(None);
    }
    let Some(failure) = load(db, ws, &lesson.failed)? else {
        return Ok(None);
    };
    let Some(success) = load(db, ws, &lesson.verified)? else {
        return Ok(None);
    };
    let mut expected = failure.scope.clone();
    expected.problem = Verdict::Verified;
    if !failure.scope.is_failure()
        || success.scope != expected
        || failure.objective != success.objective
        || success.start <= failure.end
        || success.end > now
    {
        return Ok(None);
    }
    Ok(Some(Proof {
        scope: failure.scope,
        fingerprint: digest(&json!([failure.fingerprint, success.fingerprint])),
    }))
}
