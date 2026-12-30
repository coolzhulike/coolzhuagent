//! 记录已落库回复与运行的归属，供历史消息定位和跨房间隔离检查使用。
use rusqlite::params;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};

#[derive(serde::Serialize)]
struct MessageStamp {
    id: String,
    digest: String,
    source: bool,
    deleted: bool,
}

fn digest(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}

fn stamp(message: &crate::PersistedChatMessage, source: bool) -> MessageStamp {
    MessageStamp {
        id: message.id.clone(),
        source,
        deleted: false,
        digest: digest(
            serde_json::to_string(&if message.attachments.is_empty() {
                json!([&message.role, &message.kind, &message.content])
            } else {
                json!([&message.role, &message.kind, &message.content, &message.attachments])
            })
                .expect("消息摘要可以编码")
                .as_bytes(),
        ),
    }
}

/// 宿主先持久化真实回复，再登记消息 ID 与摘要。无需依赖模型自报或显示名称。
pub(crate) fn record_outputs(
    path: &Path,
    run_id: &str,
    room_id: &str,
    agent_id: &str,
    ids: &[String],
) -> rusqlite::Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let connection = rusqlite::Connection::open(path)?;
    let mut query = connection.prepare(
        "SELECT id,author,role,target,content,kind,attachments_json,created_at
        FROM chat_room_messages WHERE room_id=?1 AND id IN (SELECT value FROM json_each(?2))",
    )?;
    let messages = query
        .query_map(
            params![room_id, serde_json::to_string(ids).unwrap()],
            crate::persisted_message_from_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let stamps = messages
        .iter()
        .map(|message| stamp(message, false))
        .collect::<Vec<_>>();
    crate::append_runtime_run_event(
        path,
        run_id,
        "chat.context_outputs",
        json!({"agent_id":agent_id,"messages":stamps}),
    )
    .map(|_| ())
}

/// 使用回复生成时已经确定的 Agent 身份，不按显示作者归属；记录失败不改写真实执行终态。
pub(crate) fn record_replies(
    parent: Option<&crate::FrozenParentContext>,
    room_id: &str,
    replies: &[crate::AutoHandoffCandidate],
) {
    let Some((path, run_id)) = parent.and_then(|parent| {
        Some((
            parent.runtime_db_path.as_deref()?,
            parent.parent_run_id.as_deref()?,
        ))
    }) else {
        return;
    };
    let mut owned = BTreeMap::<&str, Vec<String>>::new();
    for reply in replies {
        owned
            .entry(&reply.from_agent_id)
            .or_default()
            .push(reply.assistant_message_id.clone());
    }
    for (agent, ids) in owned {
        if let Err(error) = record_outputs(path, run_id, room_id, agent, &ids) {
            crate::diag_log(&format!("[CHAT-CONTEXT] 回复归属记录未确认：{error}"));
        }
    }
}
