//! 只认本工程接纳的运行和宿主消息摘要。角色、来源、时间都从原始记录确定。
use super::*;
use crate::{ChatMessageDto, FrozenParentContext, PreparedChatDispatch};
use sha2::{Digest, Sha256};

pub(super) fn digest(role: &str, kind: &str, content: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(json!([role, kind, content]).to_string().as_bytes())
    )
}

pub(crate) fn proof(message: &ChatMessageDto) -> Value {
    json!({"id":message.id,"digest":digest(&message.role,&message.kind,&message.content)})
}

// 工具消息有时也以 assistant 角色入库，不能按显示作者或正文里的调用编号推断归属。
// 多目标聚合结果缺少独立工具消息到 Agent 的映射，暂不作为可登记证据。
pub(crate) fn tool_outputs(
    parent: Option<&FrozenParentContext>,
    dispatch: &PreparedChatDispatch,
    messages: &[ChatMessageDto],
) {
    let [agent] = dispatch.targets.as_slice() else {
        return;
    };
    let Some(run) = parent.and_then(|p| p.parent_run_id.as_deref()) else {
        return;
    };
    let tools: Vec<_> = messages
        .iter()
        .filter(|m| m.kind == "tool-result")
        .map(proof)
        .collect();
    if tools.is_empty() {
        return;
    }
    if crate::append_runtime_run_event(
        &dispatch.db_path,
        run,
        "chat.tool_outputs",
        json!({"agent_id":agent.id,"messages":tools}),
    )
    .is_err()
    {
        crate::diag_log("[MEMORY] 未能登记工具消息来源，本轮不作为工具证据");
    }
}

pub(super) struct Source {
    pub room: String,
    pub timestamp: i64,
    pub kind: &'static str,
    pub digest: String,
    pub offset: usize,
}

pub(super) fn resolve(db: &Connection, ws: &str, session: &str, req: &Record) -> ApiResult<Source> {
    let rejected = || api_error(StatusCode::CONFLICT, "找不到唯一且可核实的消息来源");
    let row=db.query_row(
        "SELECT r.chat_room_id,m.created_at,m.role,m.kind,m.content FROM runtime_runs r
         JOIN chat_room_messages m ON m.room_id=r.chat_room_id
         JOIN chat_rooms live ON live.id=m.room_id
         JOIN sessions s ON s.id=?4 AND m.created_at>=s.context_reset_at
         WHERE r.id=?1 AND r.workspace_id=?2 AND m.id=?3 AND r.kind='chat_turn' AND r.state='completed'",
        params![req.run_id,ws,req.message_id,session],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,
            r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?))).optional().map_err(sqlite_api_error)?;
    let (room, timestamp, role, kind, content) = row.ok_or_else(rejected)?;
    if !crate::chat_run_admission::target_is_admitted_on(db, &req.run_id, session)
        .map_err(sqlite_api_error)?
    {
        return Err(rejected());
    }
    let (kind_name, event) = match (role.as_str(), kind.as_str()) {
        ("user", "text") => ("user_rule", "chat.source_messages"),
        ("assistant" | "tool", "tool-result") => ("tool_evidence", "chat.tool_outputs"),
        ("assistant", "assistant-reply") => ("assistant_inference", "chat.context_outputs"),
        _ => return Err(rejected()),
    };
    let fingerprint = digest(&role, &kind, &content);
    let verified: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM runtime_run_events e,
        json_each(e.payload_json,'$.messages') stamp WHERE e.run_id=?1 AND e.event_type=?2
        AND (e.event_type='chat.source_messages' OR json_extract(e.payload_json,'$.agent_id')=?3)
        AND json_extract(stamp.value,'$.id')=?4 AND json_extract(stamp.value,'$.digest')=?5
        AND COALESCE(json_extract(stamp.value,'$.deleted'),0)=0",
            params![req.run_id, event, session, req.message_id, fingerprint],
            |r| r.get(0),
        )
        .map_err(sqlite_api_error)?;
    if verified != 1 || req.revoke && kind_name != "user_rule" {
        return Err(rejected());
    }
    let offset = content
        .find(&req.quote)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "引用必须逐字来自选定消息"))?;
    Ok(Source {
        room,
        timestamp,
        kind: kind_name,
        digest: fingerprint,
        offset,
    })
}
