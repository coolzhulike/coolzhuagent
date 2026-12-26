//! 仅由成功提交终态的聊天触发。目标列表、断线重连、历史回放不经过此入口。
use super::{
    broadcast_goal_event, diag_log, initialize_session_schema,
    insert_goal_event_connection_deferred, open_session_connection, sqlite_api_error,
    start_goal_loop_at, workspace_activity::WorkspacePin, ApiResult, ChatTurnStatus,
    PreparedChatDispatch,
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde_json::json;
use std::{path::PathBuf, sync::Arc};

pub(super) struct Source {
    db: PathBuf,
    workspace: String,
    room: String,
    message: String,
    pin: Arc<WorkspacePin>,
}

impl Source {
    pub fn capture(dispatch: &PreparedChatDispatch) -> Option<Self> {
        dispatch.goal_trigger.as_ref()?;
        let message = dispatch
            .messages
            .iter()
            .find(|message| message.role == "user")?;
        Some(Self {
            db: dispatch.db_path.clone(),
            workspace: dispatch.workspace_id.clone(),
            room: dispatch.chat_room_id.clone(),
            message: message.id.clone(),
            pin: dispatch.workspace_pin.clone(),
        })
    }

    /// 只消费本次聊天新建、角色就绪且从未启动过的计划。使用 Goal 事件作为持久领取记录。
    /// 检查和领取在同一写事务中，避免两个结束通知重复拉起后台循环。
    fn claim(&self, run: &str) -> ApiResult<Option<String>> {
        let mut connection = open_session_connection(&self.db).map_err(sqlite_api_error)?;
        initialize_session_schema(&connection).map_err(sqlite_api_error)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sqlite_api_error)?;
        let goal: Option<String> = tx.query_row(
            "SELECT g.id FROM goals g
             WHERE g.workspace_id=?1 AND g.chat_room_id=?2 AND g.originating_user_msg_id=?3
               AND g.status='planning' AND g.background=1 AND g.current_iteration=0
               AND g.cancelled_at IS NULL
               AND NOT EXISTS (
                   SELECT 1 FROM goals other
                   WHERE other.workspace_id=g.workspace_id AND other.chat_room_id=g.chat_room_id
                     AND other.originating_user_msg_id=g.originating_user_msg_id AND other.id<>g.id)
               AND EXISTS (SELECT 1 FROM goal_phases WHERE goal_id=g.id AND status='pending')
               AND EXISTS (
                   SELECT 1 FROM runtime_runs r JOIN runtime_run_events e ON e.run_id=r.id
                   JOIN json_each(e.payload_json,'$.message_ids') m
                   WHERE r.id=?4 AND r.kind='chat_turn' AND r.state='completed'
                     AND r.workspace_id=?1 AND r.chat_room_id=?2
                     AND e.event_type='chat.source_messages' AND m.value=?3)
               AND EXISTS (
                   SELECT 1 FROM goal_events WHERE goal_id=g.id AND event_type='goal-role-consultation'
                   AND json_extract(payload_json,'$.roles_ready')=1
                   AND json_extract(payload_json,'$.originating_user_msg_id')=?3)
               AND NOT EXISTS (
                   SELECT 1 FROM goal_events WHERE goal_id=g.id AND event_type IN
                     ('goal-chat-start-claimed','goal-loop-started','goal-loop-stop-requested','goal-loop-stopped'))",
            params![self.workspace, self.room, self.message, run],
            |row| row.get(0),
        ).optional().map_err(sqlite_api_error)?;
        let Some(goal) = goal else {
            return Ok(None);
        };
        let event = insert_goal_event_connection_deferred(
            &tx, &goal, "goal-chat-start-claimed", "已领取本轮聊天触发的目标。",
            json!({ "run_id": run, "chat_room_id": self.room, "originating_user_msg_id": self.message }),
        ).map_err(sqlite_api_error)?;
        tx.commit().map_err(sqlite_api_error)?;
        broadcast_goal_event(event);
        Ok(Some(goal))
    }
}

pub(super) fn after_chat(source: Option<Source>, run: &str, status: ChatTurnStatus) {
    let Some(source) = source.filter(|_| status == ChatTurnStatus::Completed) else {
        return;
    };
    match source.claim(run) {
        Ok(Some(goal)) => {
            start_goal_loop_at(source.db, source.workspace, goal, 20, source.pin);
        }
        Ok(None) => {}
        Err(error) => {
            diag_log(&format!(
                "聊天 {run} 的目标启动登记失败，保留目标供手动启动。{}",
                error.1.error
            ));
        }
    }
}

#[cfg(test)]
mod tests;
