//! 切房只改选择指针。房间创建、历史编辑和显式兼容导出仍走完整的会话保存事务。
use super::{
    api_error, is_scheduled_task_system_room, open_session_connection, session_config_journal,
    session_writer, sqlite_api_error, ApiResult, ChatRoomSummaryDto, SessionStore, StatusCode,
};
use rusqlite::{params, TransactionBehavior};

impl SessionStore {
    pub(super) fn activate_chat_room(&mut self, room_id: &str) -> ApiResult<ChatRoomSummaryDto> {
        if is_scheduled_task_system_room(room_id) {
            return Err(api_error(
                StatusCode::BAD_REQUEST,
                "历史定时任务消息请在任务页查看",
            ));
        }
        let summary = self
            .state
            .chat_rooms
            .iter()
            .find(|room| room.id == room_id)
            .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "聊天室不存在"))?
            .summary(true);
        let clean =
            self.history_edits.is_empty() && self.committed_state.as_ref() == Some(&self.state);
        if clean
            && self.writer.is_some()
            && std::env::var_os("COOLZHU_EXPORT_LEGACY_SESSION_JSON").is_none()
        {
            self.commit_room_selection(room_id)?;
        } else {
            self.state.active_chat_room_id = Some(room_id.to_owned());
            self.save()?;
        }
        Ok(summary)
    }

    fn commit_room_selection(&mut self, id: &str) -> ApiResult<()> {
        let conflict = |message: String| api_error(StatusCode::CONFLICT, &message);
        let writer = self
            .writer
            .as_ref()
            .ok_or_else(|| conflict("会话写者未就绪".into()))?;
        let epoch = writer.epoch().map_err(conflict)?;
        let mut connection = open_session_connection(&self.path).map_err(sqlite_api_error)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sqlite_api_error)?;
        session_writer::check_epoch(&tx, epoch).map_err(conflict)?;
        session_config_journal::ensure_resolved_on(&tx).map_err(conflict)?;
        if self.state.active_chat_room_id.as_deref() == Some(id) {
            // 重复选择不写库，也不能在写者已失效、目标删除或选择指针已变化时返回成功。
            let current: bool = tx
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM metadata JOIN chat_rooms ON chat_rooms.id=metadata.value
                     WHERE metadata.key='active_chat_room_id' AND metadata.value=?1)",
                    [id],
                    |row| row.get(0),
                )
                .map_err(sqlite_api_error)?;
            if !current {
                return Err(conflict("房间或当前选择已变化，请刷新列表后重试".into()));
            }
            return tx.commit().map_err(sqlite_api_error);
        }
        let updated = tx
            .execute(
                "UPDATE metadata SET value=?1
             WHERE key='active_chat_room_id' AND value=?2
             AND EXISTS (SELECT 1 FROM chat_rooms WHERE id=?1)",
                params![id, self.state.active_chat_room_id.as_deref().unwrap_or("")],
            )
            .map_err(sqlite_api_error)?;
        if updated != 1 {
            return Err(conflict("房间或当前选择已变化，请刷新列表后再切换".into()));
        }
        tx.commit().map_err(sqlite_api_error)?;
        // 提交前不改变内存。提交后只同步这一个字段，避免复制全部历史。
        self.state.active_chat_room_id = Some(id.to_owned());
        if let Some(committed) = &mut self.committed_state {
            committed.active_chat_room_id = self.state.active_chat_room_id.clone();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{metadata_value, CreateChatRoomRequest, SessionStoreCapacity};

    fn store_at(root: &std::path::Path) -> SessionStore {
        SessionStore::load_from_paths(
            root.join("selection.db"),
            root.join("selection.json"),
            SessionStoreCapacity::default(),
        )
    }

    fn fixture() -> (tempfile::TempDir, SessionStore, String, String) {
        let root = tempfile::tempdir().unwrap();
        let mut store = store_at(root.path());
        let first = store.active_chat_room_id().unwrap();
        let next = store
            .create_chat_room(CreateChatRoomRequest {
                name: Some("新房间".into()),
            })
            .unwrap()
            .id;
        (root, store, first, next)
    }

    #[test]
    fn selection_only_updates_metadata_and_survives_reopening() {
        let (root, mut store, first, next) = fixture();
        let connection = open_session_connection(&store.path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE changed_keys(k TEXT);
             CREATE TRIGGER selection_update AFTER UPDATE ON metadata
               BEGIN INSERT INTO changed_keys VALUES (NEW.key); END;
             CREATE TRIGGER forbid_full_save BEFORE INSERT ON metadata
               BEGIN SELECT RAISE(ABORT, 'unexpected full save'); END;",
            )
            .unwrap();
        for id in [&first, &first, &next, &first] {
            let summary = store.activate_chat_room(id).unwrap();
            assert_eq!(&summary.id, id);
            assert!(summary.active);
            assert_eq!(store.committed_state.as_ref(), Some(&store.state));
        }
        let changes: i64 = connection
            .query_row(
                "SELECT count(*) FROM changed_keys WHERE k='active_chat_room_id'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(changes, 3);
        connection
            .execute_batch("DROP TRIGGER forbid_full_save;")
            .unwrap();
        drop(connection);
        drop(store);
        assert_eq!(store_at(root.path()).active_chat_room_id(), Some(first));
    }

    #[test]
    fn active_selection_also_validates_ownership_and_pending_configuration() {
        for setup in ["epoch", "pointer", "missing", "journal"] {
            let (root, mut store, first, active) = fixture();
            let connection = open_session_connection(&store.path).unwrap();
            match setup {
                "epoch" => {
                    connection
                        .execute(
                            "UPDATE metadata SET value='stale' WHERE key='session_writer_epoch'",
                            [],
                        )
                        .unwrap();
                }
                "pointer" => {
                    connection
                        .execute(
                            "UPDATE metadata SET value=?1 WHERE key='active_chat_room_id'",
                            [&first],
                        )
                        .unwrap();
                }
                "missing" => {
                    connection
                        .execute("DELETE FROM chat_rooms WHERE id=?1", [&active])
                        .unwrap();
                }
                "journal" => {
                    let config = root.path().join("config.json");
                    std::fs::write(&config, "{}").unwrap();
                    session_config_journal::begin(&store.path, &config, "{}", "{}").unwrap();
                }
                _ => unreachable!(),
            }
            let before = metadata_value(&connection, "active_chat_room_id").unwrap();
            assert!(store.activate_chat_room(&active).is_err(), "{setup}");
            if setup != "missing" {
                assert!(store.activate_chat_room(&first).is_err(), "{setup}");
            }
            assert_eq!(store.active_chat_room_id().as_ref(), Some(&active));
            assert_eq!(
                metadata_value(&connection, "active_chat_room_id").unwrap(),
                before
            );
            assert_eq!(store.committed_state.as_ref(), Some(&store.state));
        }
    }

    #[test]
    fn failed_or_stale_selection_never_publishes_a_new_room() {
        for setup in [
            Some("CREATE TRIGGER denied BEFORE UPDATE ON metadata BEGIN SELECT RAISE(ABORT, 'write failed'); END"),
            Some("UPDATE metadata SET value='stale' WHERE key='session_writer_epoch'"),
            None,
        ] {
            let (_root, mut store, first, next) = fixture();
            let connection = open_session_connection(&store.path).unwrap();
            if let Some(sql) = setup {
                connection.execute_batch(sql).unwrap();
            } else {
                connection.execute("DELETE FROM chat_rooms WHERE id=?1", [&first]).unwrap();
            }
            assert!(store.activate_chat_room(&first).is_err());
            assert_eq!(store.active_chat_room_id().as_deref(), Some(next.as_str()));
            assert_eq!(store.committed_state.as_ref(), Some(&store.state));
            assert_eq!(metadata_value(&connection, "active_chat_room_id").unwrap(), Some(next));
        }
    }

    #[test]
    fn deleting_room_and_diagnostics_rolls_back_together_and_never_changes_a_second_project() {
        let (root_a, mut a, id, _) = fixture();
        let (_root_b, b, other_id, _) = fixture();
        assert_eq!(id, other_id);
        let db_a = open_session_connection(&a.path).unwrap();
        let db_b = open_session_connection(&b.path).unwrap();
        for db in [&db_a, &db_b] {
            db.execute(
                "INSERT INTO chat_room_diagnostics(room_id,updated_at) VALUES (?1,1)
                 ON CONFLICT(room_id) DO UPDATE SET updated_at=1",
                [&id],
            )
            .unwrap();
        }
        let present = |db: &rusqlite::Connection| {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM chat_room_diagnostics d JOIN chat_rooms r ON r.id=d.room_id
                 WHERE d.room_id=?1)", [&id], |row| row.get::<_, bool>(0),
            ).unwrap()
        };
        db_a.execute_batch(
            "CREATE TRIGGER reject_delete BEFORE DELETE ON chat_rooms
             BEGIN SELECT RAISE(ABORT, 'room in use'); END",
        )
        .unwrap();
        assert!(a
            .delete_chat_room_with_attachment_dir(&id, root_a.path(), None)
            .is_err());
        assert!(present(&db_a) && present(&db_b));
        db_a.execute_batch("DROP TRIGGER reject_delete;").unwrap();
        a.delete_chat_room_with_attachment_dir(&id, root_a.path(), None)
            .unwrap();
        let remaining: i64 = db_a
            .query_row(
                "SELECT COUNT(*) FROM chat_room_diagnostics WHERE room_id=?1",
                [&id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0);
        assert!(present(&db_b));
    }

    #[test]
    #[ignore = "在同一进程中比较两条持久化路径，单独运行以排除并发测试的影响"]
    fn compare_room_switch_lock_time() {
        let (_root, store, first, second) = fixture();
        let tracked = crate::TrackedSessionStore::new(store);
        let mut samples = [[Vec::new(), Vec::new()], [Vec::new(), Vec::new()]];
        // 每个算法都交替选中两个房间，ABBA 顺序抵消一部分预热和先后顺序影响。
        for round in 0..55 {
            for fast in [false, true, true, false] {
                let start = std::time::Instant::now();
                let mut store = tracked.lock().unwrap();
                let acquired = std::time::Instant::now();
                let target = if store.active_chat_room_id().as_ref() == Some(&first) {
                    &second
                } else {
                    &first
                };
                if fast {
                    store.activate_chat_room(target).unwrap();
                } else {
                    store.state.active_chat_room_id = Some(target.clone());
                    store.save().unwrap();
                }
                assert_eq!(store.state.active_chat_room_id.as_ref(), Some(target));
                drop(store);
                let finished = std::time::Instant::now();
                if round >= 5 {
                    let [wait, held] = &mut samples[usize::from(fast)];
                    wait.push(acquired.duration_since(start).as_nanos());
                    held.push(finished.duration_since(acquired).as_nanos());
                }
            }
        }
        for (mode, [mut wait, mut held]) in ["full", "selection"].into_iter().zip(samples) {
            wait.sort_unstable();
            held.sort_unstable();
            assert_eq!(held.len(), 100);
            println!(
                "room-switch mode={mode} samples=100 wait_ns_p50={} wait_ns_p95={} held_us_p50={} held_us_p95={}",
                wait[49], wait[94], held[49] / 1000, held[94] / 1000
            );
        }
    }

    #[test]
    fn unsaved_edits_are_preserved_on_room_switch() {
        let (root, mut store, first, next) = fixture();
        let name = "待保存的房间名称";
        store
            .state
            .chat_rooms
            .iter_mut()
            .find(|room| room.id == next)
            .unwrap()
            .name = name.into();
        store.activate_chat_room(&first).unwrap();
        drop(store);
        let reloaded = store_at(root.path());
        assert_eq!(reloaded.active_chat_room_id(), Some(first));
        assert_eq!(
            reloaded
                .state
                .chat_rooms
                .iter()
                .find(|room| room.id == next)
                .unwrap()
                .name,
            name
        );
    }
}
