//! CLI 一次读取工程身份和可选目标。快照不触发 Git、诊断、凭据解析或聊天历史加载。
use crate::{
    active_workspace_path, api_error, display_path, session_store, workspace_activity,
    workspace_identity, ApiResult, PersistedSessionState, SCHEDULED_TASK_SYSTEM_ROOM_ID,
};
use axum::{http::StatusCode, Json};
use serde::Serialize;

#[derive(Serialize)]
struct Target {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
}

#[derive(Serialize)]
pub(super) struct Snapshot {
    app_name: &'static str,
    workspace: String,
    workspace_id: String,
    sessions: Vec<Target>,
    rooms: Vec<Target>,
}

fn targets(state: &PersistedSessionState) -> (Vec<Target>, Vec<Target>) {
    let sessions = state
        .sessions
        .iter()
        .map(|session| Target {
            id: session.id.clone(),
            name: session.name.clone(),
            model: Some(session.model.clone()),
        })
        .collect();
    let rooms = state
        .chat_rooms
        .iter()
        .filter(|room| room.id != SCHEDULED_TASK_SYSTEM_ROOM_ID)
        .map(|room| Target {
            id: room.id.clone(),
            name: room.name.clone(),
            model: None,
        })
        .collect();
    (sessions, rooms)
}

pub(super) async fn read() -> ApiResult<Json<Snapshot>> {
    let _pin = workspace_activity::pin_workspace()
        .map_err(|error| api_error(StatusCode::CONFLICT, &error))?;
    let workspace = active_workspace_path();
    let (sessions, rooms) = {
        let store = session_store()
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "会话存储锁已损坏"))?;
        targets(&store.state)
    };
    Ok(Json(Snapshot {
        app_name: "COOLZHU AGENT",
        workspace: display_path(&workspace),
        workspace_id: workspace_identity(&workspace),
        sessions,
        rooms,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_context_excludes_privileged_fields_and_system_room() {
        let mut session = crate::seed_session();
        session.api_key_ref = "hidden-key".into();
        session.endpoint = Some("hidden-endpoint".into());
        let room = crate::seed_chat_room();
        let mut system = room.clone();
        system.id = SCHEDULED_TASK_SYSTEM_ROOM_ID.into();
        let state = PersistedSessionState {
            sessions: vec![session.clone()],
            active_session_id: None,
            active_vision_session_id: None,
            chat_rooms: vec![room.clone(), system],
            active_chat_room_id: None,
        };
        let (sessions, rooms) = targets(&state);
        assert_eq!(
            serde_json::to_value(sessions).unwrap(),
            serde_json::json!([
                {"id": session.id, "name": session.name, "model": session.model}
            ])
        );
        assert_eq!(
            serde_json::to_value(rooms).unwrap(),
            serde_json::json!([
                {"id": room.id, "name": room.name}
            ])
        );
    }

    #[tokio::test]
    async fn git_queries_use_the_captured_project_directory() {
        let project = tempfile::tempdir().unwrap();
        let output = tokio::process::Command::new("git")
            .current_dir(project.path())
            .args(["init", "-q"])
            .output()
            .await
            .unwrap();
        assert!(output.status.success());
        let root = crate::git_output(project.path(), ["rev-parse", "--show-toplevel"])
            .await
            .unwrap();
        assert_eq!(
            std::path::Path::new(&root).canonicalize().unwrap(),
            project.path().canonicalize().unwrap()
        );
    }
}
