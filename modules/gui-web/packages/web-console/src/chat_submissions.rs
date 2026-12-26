//! 聊天提交的持久收据。只保存作用域、内容摘要和运行引用，重试不回放消息或工具。
//! 预读用于快速返回旧收据，最终判决与新运行的写入共用一个 IMMEDIATE 事务。
use crate::chat_run_admission::ChatRunReceipt;
use crate::{
    active_workspace_path, api_error, chat_turn_status_from_runtime_state,
    default_session_sqlite_path, initialize_session_schema, open_session_connection,
    sqlite_api_error, workspace_activity, workspace_identity, ApiResult, ChatTurnStatus,
    SendMessageRequest, SendMessageResponse, DEFAULT_CHAT_ROOM_ID,
};
use axum::{
    extract::{Path as RoutePath, Query},
    http::StatusCode,
    Json,
};
use runtime::{MessageSubmissionKey, SubmissionDecision, SubmissionRecord};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Debug)]
pub(super) enum Admission<T> {
    New(T),
    Replay(ChatRunReceipt),
}

pub(super) fn migrate(connection: &Connection) -> rusqlite::Result<()> {
    // 不能跟随运行清理级联删除，否则旧请求会被重新执行。
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS chat_submissions (
            scope TEXT NOT NULL,
            client_message_id TEXT NOT NULL,
            content_digest TEXT NOT NULL,
            run_id TEXT NOT NULL,
            turn_id TEXT NOT NULL,
            PRIMARY KEY(scope, client_message_id)
        ) WITHOUT ROWID;",
    )?;
    let current: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if current < 36 {
        connection.execute_batch("PRAGMA user_version = 36;")?;
    }
    Ok(())
}

pub(super) fn validate_id(id: &str) -> ApiResult<()> {
    if !(1..=128).contains(&id.len())
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
        || matches!(id, "." | "..")
    {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "client_message_id 格式无效",
        ));
    }
    Ok(())
}

pub(super) fn scope(workspace: &str, session: Option<&str>, room: Option<&str>, targets: &[String]) -> String {
    let room = room
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_CHAT_ROOM_ID);
    // 目标先后顺序影响接力。使用结构化编码，避免标识中的分隔符导致不同作用域重叠。
    let mut ids = Vec::new();
    for id in targets.iter().map(|id| id.trim()).filter(|s| !s.is_empty()) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    serde_json::json!([workspace, session.unwrap_or(""), room, ids]).to_string()
}

fn make_key(
    workspace: &str,
    id: &str,
    payload: &SendMessageRequest,
    relay: bool,
) -> ApiResult<MessageSubmissionKey> {
    validate_id(id)?;
    let bytes = serde_json::to_vec(&(
        payload.text.trim(),
        payload.selected_message_ids.as_deref().unwrap_or_default(),
        payload.attachments.as_deref().unwrap_or_default(),
        payload.native_browser_panel,
        relay,
    ))
    .map_err(|_| api_error(StatusCode::BAD_REQUEST, "无法计算提交摘要"))?;
    Ok(MessageSubmissionKey::new(
        id,
        scope(
            workspace,
            payload.session_id.as_deref(),
            payload.chat_room_id.as_deref(),
            &payload.target_agent_ids,
        ),
        format!("{:x}", Sha256::digest(bytes)),
    ))
}

fn open(path: &Path) -> ApiResult<crate::session_db::PooledConnection> {
    let connection = open_session_connection(path).map_err(sqlite_api_error)?;
    initialize_session_schema(&connection).map_err(sqlite_api_error)?;
    Ok(connection)
}

fn read(
    connection: &Connection,
    scope: &str,
    id: &str,
) -> ApiResult<Option<(SubmissionRecord, ChatRunReceipt)>> {
    connection
        .query_row(
            "SELECT s.content_digest,s.run_id,s.turn_id,r.state
         FROM chat_submissions s LEFT JOIN runtime_runs r ON r.id=s.run_id
         WHERE s.scope=?1 AND s.client_message_id=?2",
            params![scope, id],
            |row| {
                let run_id: String = row.get(1)?;
                let state: Option<String> = row.get(3)?;
                Ok((
                    SubmissionRecord {
                        content_digest: row.get(0)?,
                        receipt_id: run_id.clone(),
                    },
                    ChatRunReceipt {
                        turn_id: row.get(2)?,
                        run_id,
                        status: state
                            .as_deref()
                            .and_then(chat_turn_status_from_runtime_state)
                            .unwrap_or(ChatTurnStatus::CommitPending),
                    },
                ))
            },
        )
        .optional()
        .map_err(sqlite_api_error)
}

pub(super) fn lookup(
    connection: &Connection,
    key: &MessageSubmissionKey,
) -> ApiResult<Option<ChatRunReceipt>> {
    let existing = read(connection, &key.scope, &key.client_message_id)?;
    match key.decide(existing.as_ref().map(|(record, _)| record)) {
        SubmissionDecision::RejectConflict { .. } => Err(api_error(
            StatusCode::CONFLICT,
            "此提交编号已用于不同内容，请确认原消息后再发送",
        )),
        SubmissionDecision::ReturnExistingReceipt { .. } => {
            Ok(existing.map(|(_, receipt)| receipt))
        }
        SubmissionDecision::New => Ok(None),
    }
}

/// 在读取可能已删除的附件、会话或模型配置之前先查收据。接纳阶段重新核对捕获的工程。
pub(super) fn prepare(
    payload: &mut SendMessageRequest,
    relay: bool,
) -> ApiResult<Admission<Option<MessageSubmissionKey>>> {
    let Some(id) = payload.client_message_id.as_deref() else {
        return Ok(Admission::New(None));
    };
    let _pin =
        workspace_activity::pin_workspace().map_err(|e| api_error(StatusCode::CONFLICT, &e))?;
    let workspace = workspace_identity(&active_workspace_path());
    if payload
        .expected_workspace_id
        .as_deref()
        .is_some_and(|expected| expected != workspace)
    {
        return Err(api_error(
            StatusCode::CONFLICT,
            "服务当前工程已变化，未提交本轮",
        ));
    }
    let key = make_key(&workspace, id, payload, relay)?;
    if let Some(receipt) = lookup(&*open(&default_session_sqlite_path())?, &key)? {
        return Ok(Admission::Replay(receipt));
    }
    payload.expected_workspace_id = Some(workspace);
    Ok(Admission::New(Some(key)))
}

pub(super) fn insert(
    tx: &rusqlite::Transaction<'_>,
    key: &MessageSubmissionKey,
    run: &str,
    turn: &str,
) -> ApiResult<()> {
    tx.execute(
        "INSERT INTO chat_submissions(scope,client_message_id,content_digest,run_id,turn_id)
         VALUES(?1,?2,?3,?4,?5)",
        params![
            key.scope,
            key.client_message_id,
            key.content_digest,
            run,
            turn
        ],
    )
    .map_err(sqlite_api_error)?;
    Ok(())
}

#[derive(serde::Deserialize)]
pub(super) struct ReceiptQuery {
    expected_workspace_id: String,
    session_id: Option<String>,
    chat_room_id: Option<String>,
    target_agent_ids: String,
}

pub(super) async fn receipt(
    RoutePath(id): RoutePath<String>,
    Query(query): Query<ReceiptQuery>,
) -> ApiResult<Json<ChatRunReceipt>> {
    validate_id(&id)?;
    let _pin =
        workspace_activity::pin_workspace().map_err(|e| api_error(StatusCode::CONFLICT, &e))?;
    let workspace = workspace_identity(&active_workspace_path());
    if workspace != query.expected_workspace_id {
        return Err(api_error(
            StatusCode::CONFLICT,
            "服务当前工程已变化，请切回原工程查看",
        ));
    }
    let targets: Vec<String> = serde_json::from_str(&query.target_agent_ids)
        .map_err(|_| api_error(StatusCode::BAD_REQUEST, "无效的目标列表"))?;
    let scope = scope(
        &workspace,
        query.session_id.as_deref(),
        query.chat_room_id.as_deref(),
        &targets,
    );
    read(&*open(&default_session_sqlite_path())?, &scope, &id)?
        .map(|(_, receipt)| Json(receipt))
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "当前作用域尚无本次提交收据"))
}

pub(super) fn replay(receipt: ChatRunReceipt) -> Json<SendMessageResponse> {
    Json(SendMessageResponse {
        execution_failed: receipt.status == ChatTurnStatus::Failed,
        runtime: Some(receipt),
        accepted_agent_ids: Vec::new(),
        messages: Vec::new(),
        tasks: Vec::new(),
        request_bindings: Vec::new(),
        notes: vec!["已返回原提交收据，未重复执行。".into()],
    })
}

pub(super) type Events = std::pin::Pin<
    Box<
        dyn futures_core::Stream<
                Item = Result<axum::response::sse::Event, std::convert::Infallible>,
            > + Send,
    >,
>;

pub(super) fn replay_events(receipt: ChatRunReceipt) -> Events {
    // 不发 started，重连页面不能因此取得原运行的中断控制权。
    let data = serde_json::json!({
        "replayed": true, "turn_id": receipt.turn_id, "run_id": receipt.run_id, "status": receipt.status,
    });
    Box::pin(futures_util::stream::iter([Ok(crate::sse_json_event(
        "done", &data,
    ))]))
}

/// Fusion 追问复用已存在的运行。将收据和用户消息放入同一会话写事务。
#[derive(Clone, Copy)]
pub(super) struct Join<'a> {
    pub key: &'a MessageSubmissionKey,
    pub run: &'a str,
    pub turn: &'a str,
}

impl Join<'_> {
    pub(super) fn register(self, tx: &rusqlite::Transaction<'_>) -> ApiResult<()> {
        let live: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM runtime_runs WHERE id=?1 AND legacy_turn_id=?2 AND state IN ('accepted','running'))",
            params![self.run, self.turn], |row| row.get(0),
        ).map_err(sqlite_api_error)?;
        if !live {
            return Err(api_error(
                StatusCode::CONFLICT,
                "Fusion 运行已结束，未写入追问",
            ));
        }
        insert(tx, self.key, self.run, self.turn)
    }

    pub(super) fn persist(
        self,
        db: &Path,
        room: &str,
        session: Option<&str>,
        message: crate::ChatMessageDto,
    ) -> ApiResult<Admission<()>> {
        let mut store = crate::session_store()
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "会话存储不可用"))?;
        if store.path != db || !store.state.chat_rooms.iter().any(|r| r.id == room) {
            return Err(api_error(StatusCode::NOT_FOUND, "原工程或聊天室已不存在"));
        }
        // 唯一键竞争失败会撤销暂存的消息。在读回收据前释放会话锁。
        let result =
            store.append_chat_dispatch_with_join(room, session, &[], vec![message], Some(self));
        drop(store);
        match result {
            Ok(1) => Ok(Admission::New(())),
            Ok(_) => Err(api_error(StatusCode::CONFLICT, "追问消息未写入")),
            Err(error) => match lookup(&*open(db)?, self.key)? {
                Some(receipt) => Ok(Admission::Replay(receipt)),
                None => Err(error),
            },
        }
    }
}

#[cfg(test)]
mod tests;
