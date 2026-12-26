//! 记忆索引读写。缓存只反映完整查询和已提交的事实，索引失败不会改写用户正文。
use crate::{open_session_connection, session_snapshots, unix_timestamp_millis};
use rusqlite::{params, Transaction};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

/// 只有正文相同且归属于同一个实体时才能复用旧记忆。
pub(crate) fn entity_bead_ids(
    db: &Path,
    session: &str,
    entity: &str,
) -> rusqlite::Result<HashSet<String>> {
    let connection = open_session_connection(db)?;
    let mut stmt = connection
        .prepare("SELECT bead_id FROM memory_meta WHERE session_id=?1 AND entity_key=?2")?;
    let rows = stmt.query_map(params![session, entity], |row| row.get(0))?;
    rows.collect()
}

pub(crate) fn load_memory_vectors(
    db: &Path,
    session: &str,
    model: &str,
) -> HashMap<String, Vec<f32>> {
    session_snapshots::memory_vectors(db, session, model, || {
        let connection = open_session_connection(db)?;
        let mut stmt = connection.prepare(
            "SELECT bead_id, vec FROM memory_vectors WHERE session_id=?1 AND model_id=?2",
        )?;
        let rows = stmt.query_map(params![session, model], |row| {
            let blob: Vec<u8> = row.get(1)?;
            Ok((row.get::<_, String>(0)?, runtime::decode_vector(&blob)))
        })?;
        let mut map = HashMap::new();
        for row in rows {
            let (id, vector) = row?;
            if !vector.is_empty() {
                map.insert(id, vector);
            }
        }
        Ok(map)
    })
    .unwrap_or_default()
}

pub(crate) fn save_memory_vectors(
    db: &Path,
    session: &str,
    model: &str,
    entries: &[(String, Vec<f32>)],
) -> rusqlite::Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    let mut connection = open_session_connection(db)?;
    let tx = connection.transaction()?;
    let now = unix_timestamp_millis() as i64;
    {
        let mut stmt = tx.prepare(
            "INSERT INTO memory_vectors(session_id,bead_id,model_id,dim,vec,created_at)
             VALUES (?1,?2,?3,?4,?5,?6)
             ON CONFLICT(session_id,bead_id) DO UPDATE SET
             model_id=excluded.model_id, dim=excluded.dim, vec=excluded.vec, created_at=excluded.created_at",
        )?;
        for (id, vector) in entries {
            stmt.execute(params![
                session,
                id,
                model,
                vector.len() as i64,
                runtime::encode_vector(vector),
                now
            ])?;
        }
    }
    tx.commit()?;
    session_snapshots::invalidate_vectors(db, session);
    Ok(())
}

pub(crate) fn load_superseded_bead_ids(db: &Path, session: &str) -> HashSet<String> {
    session_snapshots::superseded_ids(db, session, || {
        let connection = open_session_connection(db)?;
        let mut stmt = connection.prepare(
            "SELECT bead_id FROM memory_meta WHERE session_id=?1 AND status='superseded'",
        )?;
        let rows = stmt.query_map([session], |row| row.get::<_, String>(0))?;
        rows.collect()
    })
    .unwrap_or_default()
}

pub(crate) fn mark_beads_superseded(
    tx: &Transaction<'_>,
    session: &str,
    ids: &[String],
) -> rusqlite::Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let now = unix_timestamp_millis() as i64;
    {
        let mut stmt = tx.prepare(
            "INSERT INTO memory_meta(session_id,bead_id,entity_key,status,updated_at)
             VALUES (?1,?2,NULL,'superseded',?3)
             ON CONFLICT(session_id,bead_id) DO UPDATE SET
             status='superseded',updated_at=excluded.updated_at",
        )?;
        for id in ids {
            stmt.execute(params![session, id, now])?;
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub(crate) struct Replacement<'a> {
    pub session: &'a str,
    pub entity: &'a str,
    pub bead: &'a str,
}

impl Replacement<'_> {
    /// 与正文使用同一个写事务，避免新记录保存失败后旧规则仍被隐藏。
    pub(crate) fn apply(self, tx: &Transaction<'_>) -> rusqlite::Result<()> {
        let now = unix_timestamp_millis() as i64;
        tx.execute(
            "UPDATE memory_meta SET status='superseded',updated_at=?1
             WHERE session_id=?2 AND entity_key=?3 AND status='active' AND bead_id<>?4",
            params![now, self.session, self.entity, self.bead],
        )?;
        tx.execute(
            "INSERT INTO memory_meta(session_id,bead_id,entity_key,status,updated_at)
             VALUES (?1,?2,?3,'active',?4)
             ON CONFLICT(session_id,bead_id) DO UPDATE SET
             entity_key=excluded.entity_key,status='active',updated_at=excluded.updated_at",
            params![self.session, self.bead, self.entity, now],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
