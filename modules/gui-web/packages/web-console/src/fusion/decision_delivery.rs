//! 领取只表示待投递。加入活动运行时，调用方持有该运行的入队锁，直到事务提交且事件入队。
//! 新运行则在建立真实运行记录之后、启动编排器之前绑定。
use super::store;
use crate::{api_error, sqlite_api_error, u64_to_i64, unix_timestamp_millis, ApiResult};
use axum::http::StatusCode;
use rusqlite::{params, TransactionBehavior};
use std::path::Path;

pub(super) struct Delivery<'a> {
    pub path: &'a Path,
    pub decision: &'a str,
    pub task: &'a str,
}

impl Delivery<'_> {
    /// 等待房间接纳锁时连接可能中断。只在等待期间补偿，正常返回后由调用方完成绑定或拒绝。
    pub async fn await_admission<T>(&self, admit: impl std::future::Future<Output = T>) -> T {
        struct OnCancel<'a>(Option<&'a Delivery<'a>>);
        impl Drop for OnCancel<'_> {
            fn drop(&mut self) {
                if let Some(pending) = self.0 {
                    let _ = pending.reject("接纳前连接中断，可用同一答案重试");
                }
            }
        }
        let mut guard = OnCancel(Some(self));
        let result = admit.await;
        guard.0 = None;
        result
    }

    pub fn activate(&self, run: &str) -> ApiResult<()> {
        let mut db = store::connection_for(self.path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sqlite_api_error)?;
        let now = u64_to_i64(unix_timestamp_millis());
        let changed = tx
            .execute(
                "UPDATE fusion_decision_resumes SET state='running',run_id=?3,fail_reason=NULL,
                 finished_at=NULL,updated_at=?4
               WHERE decision_id=?1 AND task_id=?2 AND state='claimed'
                 AND EXISTS (
                     SELECT 1 FROM runtime_runs r JOIN fusion_tasks t ON t.id=?2
                     WHERE r.id=?3 AND r.kind='chat_turn' AND r.state IN ('accepted','running')
                       AND r.workspace_id=t.workspace_id AND r.chat_room_id=t.room_id
                       AND t.room_id=fusion_decision_resumes.room_id
                       AND t.team_id=fusion_decision_resumes.team_id
                 )",
                params![self.decision, self.task, run, now],
            )
            .map_err(sqlite_api_error)?;
        if changed != 1 {
            return Err(api_error(StatusCode::CONFLICT, "续跑领取或目标运行已失效"));
        }
        let moved = tx.execute(
            "UPDATE fusion_tasks SET status='executing',updated_at=?2
             WHERE id=?1 AND finished_at IS NULL AND status IN ('awaiting_user','planning','executing')",
            params![self.task, now],
        ).map_err(sqlite_api_error)?;
        if moved != 1 {
            // 事务回滚，不能留下一条可被目标运行收尾的 running 决策。
            return Err(api_error(
                StatusCode::CONFLICT,
                "任务已取消或完成，续跑未启动",
            ));
        }
        tx.commit().map_err(sqlite_api_error)
    }

    /// 只释放仍归本次领取的记录。其他路径已取消或收尾时保留其结果。
    pub fn reject(&self, reason: &str) -> ApiResult<()> {
        if !store::fusion_decision_resume_fail(self.path, self.decision, reason)? {
            return Err(api_error(
                StatusCode::CONFLICT,
                "续跑状态已变化，请刷新决策卡片",
            ));
        }
        Ok(())
    }

    /// 只用于新运行已经完成绑定、实际启动却失败的情形。
    pub fn start_failed(&self, run: &str) -> ApiResult<()> {
        let mut db = store::connection_for(self.path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sqlite_api_error)?;
        let now = u64_to_i64(unix_timestamp_millis());
        let changed = tx.execute(
            "UPDATE fusion_decision_resumes SET state='failed',fail_reason='Fusion 运行启动冲突',
                updated_at=?4,finished_at=?4
             WHERE decision_id=?1 AND task_id=?2 AND run_id=?3 AND state='running'",
            params![self.decision, self.task, run, now],
        ).map_err(sqlite_api_error)?;
        if changed != 1 {
            return Err(api_error(
                StatusCode::CONFLICT,
                "续跑已由其他路径处理，请刷新决策卡片",
            ));
        }
        tx.execute(
            "UPDATE fusion_tasks SET status='awaiting_user', updated_at=?2
             WHERE id=?1 AND status='executing' AND finished_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM fusion_decision_resumes WHERE task_id=?1 AND state='running')",
            params![self.task, now],
        ).map_err(sqlite_api_error)?;
        tx.commit().map_err(sqlite_api_error)
    }
}
