//! 与会话正文必须同成同败的附加写入。事务成功后才更新读缓存。
use crate::{
    api_error, chat_submissions,
    memory_index_store::{self, Replacement},
    session_config_journal, session_snapshots, sqlite_api_error, ApiResult, StatusCode,
};
use rusqlite::{params, Transaction};
use std::path::Path;

#[derive(Clone, Copy)]
pub(super) enum SessionWrite<'a> {
    Plain,
    Config(&'a str),
    Join(chat_submissions::Join<'a>),
    Replace(Replacement<'a>),
    Consolidate {
        session: &'a str,
        sources: &'a [String],
        outputs: &'a [String],
    },
}

impl<'a> SessionWrite<'a> {
    pub(super) fn memory(session: &'a str, entity: Option<&'a str>, bead: &'a str) -> Self {
        match entity {
            Some(entity) => Self::Replace(Replacement {
                session,
                entity,
                bead,
            }),
            None => Self::Plain,
        }
    }

    pub(super) fn apply(self, tx: &Transaction<'_>) -> ApiResult<()> {
        match self {
            Self::Plain => Ok(()),
            Self::Config(operation) => session_config_journal::commit(tx, operation)
                .map_err(|message| api_error(StatusCode::CONFLICT, &message)),
            Self::Join(join) => join.register(tx),
            Self::Replace(replacement) => {
                require_bead(tx, replacement.session, replacement.bead)?;
                replacement.apply(tx).map_err(sqlite_api_error)
            }
            Self::Consolidate {
                session,
                sources,
                outputs,
            } => {
                for bead in outputs {
                    require_bead(tx, session, bead)?;
                }
                for source in sources {
                    let superseded: bool = tx
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM memory_meta
                            WHERE session_id=?1 AND bead_id=?2 AND status='superseded')",
                            params![session, source],
                            |row| row.get(0),
                        )
                        .map_err(sqlite_api_error)?;
                    if superseded {
                        return Err(api_error(
                            StatusCode::CONFLICT,
                            "记忆来源已被替代，撤销本次巩固",
                        ));
                    }
                }
                memory_index_store::mark_beads_superseded(tx, session, sources)
                    .map_err(sqlite_api_error)
            }
        }
    }

    pub(super) fn committed(self, db: &Path) {
        match self {
            Self::Replace(Replacement { session, .. }) | Self::Consolidate { session, .. } => {
                session_snapshots::invalidate_superseded(db, session)
            }
            _ => {}
        }
    }
}

fn require_bead(tx: &Transaction<'_>, session: &str, bead: &str) -> ApiResult<()> {
    let exists: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM memory_beads WHERE session_id=?1 AND id=?2)",
            params![session, bead],
            |row| row.get(0),
        )
        .map_err(sqlite_api_error)?;
    if !exists {
        return Err(api_error(
            StatusCode::CONFLICT,
            "新记忆未保留，未替代旧记忆",
        ));
    }
    Ok(())
}
