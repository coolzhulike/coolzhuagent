//! 工程切换与仍使用工程配置/消息投影的任务共享一把短时锁。
//! Pin 本身不持 MutexGuard；最后一个持有者收尾后才允许切换或重载工程。
use std::sync::{Mutex, OnceLock};

#[derive(Default)]
struct WorkspaceAccess { executions: usize, changing: bool, configuration_scope: Option<String> }
fn access() -> &'static Mutex<WorkspaceAccess> {
    static ACCESS: OnceLock<Mutex<WorkspaceAccess>> = OnceLock::new();
    ACCESS.get_or_init(|| Mutex::new(WorkspaceAccess::default()))
}

#[derive(Debug)]
pub(crate) struct WorkspacePin { configuration_scope: String }
impl WorkspacePin {
    // 非凭据的配置页版本标识；工程ID由持pin的调用方读取。
    pub(crate) fn configuration_scope(&self, workspace_id: &str) -> String {
        format!("{workspace_id}:{}", self.configuration_scope)
    }
}
impl Drop for WorkspacePin {
    fn drop(&mut self) {
        if let Ok(mut access) = access().lock() {
            access.executions = access.executions.saturating_sub(1);
        }
    }
}
pub(crate) fn pin_workspace() -> Result<WorkspacePin, String> {
    let mut access = access().lock().map_err(|_| "工程执行状态不可用")?;
    if access.changing { return Err("工程正在切换或重载，请稍后重试".into()); }
    if access.configuration_scope.is_none() {
        access.configuration_scope = Some(super::random_hex_identifier(16, "配置加载标识")?);
    }
    let configuration_scope = access.configuration_scope.as_ref().unwrap().clone();
    access.executions = access.executions.checked_add(1).ok_or("工程活动任务数超过上限")?;
    Ok(WorkspacePin { configuration_scope })
}

/// 在请求进入队列前固定工程。SQLite 等锁、迁移和读取不占用异步执行线程。
/// 等待方取消时，已经开始的数据库操作仍由工作线程持有同一工程，直到事务结束。
pub(crate) async fn with_session_db<T: Send + 'static>(
    operation: impl FnOnce(&mut rusqlite::Connection, &str, i64) -> crate::ApiResult<T> + Send + 'static,
) -> crate::ApiResult<T> {
    let pin = pin_workspace().map_err(|e| crate::api_error(crate::StatusCode::CONFLICT, &e))?;
    tokio::task::spawn_blocking(move || {
        let _pin = pin;
        let workspace = crate::workspace_identity(&crate::active_workspace_path());
        let mut db = crate::open_session_connection(&crate::default_session_sqlite_path())
            .map_err(crate::sqlite_api_error)?;
        crate::initialize_session_schema(&db).map_err(crate::sqlite_api_error)?;
        operation(&mut db, &workspace, crate::unix_timestamp_millis() as i64)
    })
    .await
    .map_err(|_| crate::api_error(crate::StatusCode::INTERNAL_SERVER_ERROR, "会话库操作未完成"))?
}

pub(crate) struct WorkspaceChange { next_configuration_scope: String }
impl WorkspaceChange {
    // 仅在新工程配置与会话已全部装入后发布；失败切换不会作废当前草稿。
    pub(crate) fn commit(&self, workspace_id: &str) -> Result<String, String> {
        let mut access = access().lock().map_err(|_| "工程执行状态不可用")?;
        access.configuration_scope = Some(self.next_configuration_scope.clone());
        Ok(format!("{workspace_id}:{}", self.next_configuration_scope))
    }
}
impl Drop for WorkspaceChange {
    fn drop(&mut self) {
        if let Ok(mut access) = access().lock() { access.changing = false; }
    }
}
pub(crate) fn begin_workspace_change() -> Result<WorkspaceChange, String> {
    let mut access = access().lock().map_err(|_| "工程执行状态不可用")?;
    if access.changing || access.executions != 0 {
        return Err("当前工程仍有聊天、视频或定时任务在执行或收尾，请完成或停止后再切换/重载工程".into());
    }
    let next_configuration_scope = super::random_hex_identifier(16, "配置加载标识")?;
    access.changing = true;
    Ok(WorkspaceChange { next_configuration_scope })
}
