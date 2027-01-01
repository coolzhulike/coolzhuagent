use super::*;
use rusqlite::{params, OptionalExtension};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Message {
    pub event: Event,
    pub position: i64,
    /// 当前编辑或撤回版本的回执位置。分页和阅读进度始终使用上面的原消息位置。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision_position: Option<i64>,
    pub state: String,
    pub edited: bool,
    pub retracted: bool,
}

#[derive(Serialize, Deserialize)]
pub struct History {
    pub items: Vec<Message>,
    pub before: Option<i64>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preferences {
    pub pinned: bool,
    pub muted: bool,
    pub share_read: bool,
}
#[derive(Serialize, Deserialize)]
pub struct Stats {
    pub cursor: i64,
    pub seen: i64,
    pub unread: i64,
    pub pending: i64,
    pub failed: i64,
    pub preferences: Preferences,
}

impl Replica {
    pub fn cached(&self) -> Result<Option<String>> {
        Ok(self
            .db
            .query_row("SELECT snapshot FROM sync_cache WHERE id=1", [], |r| {
                r.get(0)
            })
            .optional()?)
    }
    pub fn remember(&self, snapshot: Option<&str>) -> Result<()> {
        if let Some(value) = snapshot {
            if value.len() > PAGE_MAX * 12 {
                return Err(Error::Invalid);
            }
            self.db.execute("INSERT INTO sync_cache VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot WHERE snapshot<>excluded.snapshot",[value])?;
        } else {
            self.db.execute("DELETE FROM sync_cache", [])?;
        }
        Ok(())
    }

    pub fn draft(&self, room: &str, mode: &str) -> Result<Option<String>> {
        Ok(self
            .db
            .query_row(
                "SELECT content FROM drafts WHERE room=?1 AND mode=?2",
                params![room, mode],
                |r| r.get(0),
            )
            .optional()?)
    }
    pub fn target_draft(
        &self,
        room: &str,
        original: &str,
        mode: &str,
        updated: &str,
    ) -> Result<bool> {
        if !id(room)
            || !matches!(mode, "mention" | "ask_group" | "ask_summary")
            || updated.len() > FRAME_MAX
            || updated.is_empty()
        {
            return Err(Error::Invalid);
        }
        Ok(self.db.execute(
            "UPDATE drafts SET mode=?3,content=?4
            WHERE room=?1 AND mode='normal' AND content=?2
            AND NOT EXISTS(SELECT 1 FROM drafts WHERE room=?1 AND mode=?3)",
            params![room, original, mode, updated],
        )? == 1)
    }
    pub fn save_draft(&self, room: &str, mode: &str, content: &str) -> Result<()> {
        if !id(room) || !id(mode) || content.len() > FRAME_MAX {
            return Err(Error::Invalid);
        }
        if content.is_empty() {
            self.db.execute(
                "DELETE FROM drafts WHERE room=?1 AND mode=?2",
                params![room, mode],
            )?;
        } else {
            self.db.execute(
                "INSERT OR REPLACE INTO drafts VALUES(?1,?2,?3)",
                params![room, mode, content],
            )?;
        }
        Ok(())
    }
    pub fn preferences(&self, room: &str, p: &Preferences) -> Result<()> {
        self.db.execute(
            "INSERT INTO preferences(room,pinned,muted,share_read) VALUES(?1,?2,?3,?4)
            ON CONFLICT(room) DO UPDATE SET pinned=?2,muted=?3,share_read=?4",
            params![room, p.pinned, p.muted, p.share_read],
        )?;
        Ok(())
    }
    pub fn mark_read(&self, room: &str, at: i64) -> Result<()> {
        if at <= 0
            || at > self.cursor(room)?
            || !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM inbox WHERE room=?1 AND position=?2
                 AND json_extract(body,'$.kind') NOT IN ('edit','retract'))",
                params![room, at],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(Error::Invalid);
        }
        self.db.execute(
            "INSERT INTO preferences(room,seen) VALUES(?1,?2)
            ON CONFLICT(room) DO UPDATE SET seen=max(seen,?2)",
            params![room, at],
        )?;
        Ok(())
    }
    pub fn stats(&self, room: &str, floor: i64) -> Result<Stats> {
        let (seen, preferences) = self
            .db
            .query_row(
                "SELECT seen,pinned,muted,share_read FROM preferences WHERE room=?1",
                [room],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        Preferences {
                            pinned: r.get(1)?,
                            muted: r.get(2)?,
                            share_read: r.get(3)?,
                        },
                    ))
                },
            )
            .optional()?
            .unwrap_or_default();
        let unread = self.db.query_row(
            "SELECT count(*) FROM inbox i WHERE i.room=?1 AND i.device<>?2 AND i.position>?3
            AND json_extract(i.body,'$.kind') NOT IN ('edit','retract','task_progress','audit')
            AND NOT EXISTS(SELECT 1 FROM inbox r
                WHERE r.room=i.room AND json_extract(r.body,'$.reply_to')=i.eid
                AND r.device=i.device AND r.seq>i.seq AND r.position>0
                AND json_extract(r.body,'$.kind')='retract')",
            params![room, self.owner, seen.max(floor)],
            |r| r.get(0),
        )?;
        let (pending,failed)=self.db.query_row("SELECT count(*) FILTER(WHERE state='pending'),count(*) FILTER(WHERE state<>'pending') FROM outbox WHERE room=?1 AND state<>'accepted'",[room],|r|Ok((r.get(0)?,r.get(1)?)))?;
        Ok(Stats {
            cursor: self.cursor(room)?,
            seen,
            preferences,
            unread,
            pending,
            failed,
        })
    }
    pub fn timeline(
        &self,
        room: &str,
        floor: i64,
        before: i64,
        query: &str,
        limit: usize,
    ) -> Result<History> {
        if !id(room)
            || floor < 0
            || before == i64::MIN
            || query.len() > 256
            || !(1..=60).contains(&limit)
        {
            return Err(Error::Invalid);
        }
        let mut s=self.db.prepare_cached("SELECT body,signature,public,position,state,change_body,change_signature,change_public,
            CASE WHEN change_body IS NOT NULL THEN
              (SELECT position FROM inbox r WHERE r.room=timeline.room AND r.eid=json_extract(timeline.change_body,'$.event_id'))
            END
            FROM timeline WHERE room=?1 AND ((position>?2 AND (?3<=0 OR position<?3)) OR (position=0 AND (?3=0 OR (?3<0 AND seq< -?3))))
            AND (?4='' OR instr(lower(shown),lower(?4))>0)
            ORDER BY (position=0) DESC,position DESC,seq DESC,eid DESC LIMIT ?5")?;
        let mut rows = s.query(params![room, floor, before, query, limit + 1])?;
        let mut items: Vec<Message> = Vec::new();
        let mut next = None;
        while let Some(row) = rows.next()? {
            if items.len() == limit {
                next = items.last().map(|m| {
                    if m.position == 0 {
                        -m.event.author_seq
                    } else {
                        m.position
                    }
                });
                break;
            }
            let mut event = Envelope {
                body: row.get(0)?,
                signature: row.get(1)?,
            }
            .open(&row.get::<_, String>(2)?)?;
            if event.room != room {
                return Err(Error::Denied);
            }
            let mut edited = false;
            let mut retracted = false;
            if let Some(body) = row.get::<_, Option<String>>(5)? {
                let update = Envelope {
                    body,
                    signature: row.get(6)?,
                }
                .open(&row.get::<_, String>(7)?)?;
                if update.device != event.device
                    || update.author != event.author
                    || update.room != room
                    || update.reply_to.as_ref() != Some(&event.event_id)
                    || update.author_seq <= event.author_seq
                    || !event.kind.mutable_message()
                {
                    return Err(Error::Denied);
                }
                match update.kind {
                    Kind::Edit => {
                        event.text = update.text;
                        edited = true;
                    }
                    Kind::Retract => {
                        event.text.clear();
                        retracted = true;
                    }
                    _ => return Err(Error::Invalid),
                }
            }
            items.push(Message {
                event,
                position: row.get(3)?,
                revision_position: row.get(8)?,
                state: row.get(4)?,
                edited,
                retracted,
            });
        }
        items.reverse();
        Ok(History {
            items,
            before: next,
        })
    }
}

impl Replica {
    pub fn submitted(&self, room: &str, id: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM outbox WHERE room=?1 AND eid=?2)",
            params![room, id],
            |r| r.get(0),
        )?)
    }
    pub fn check_edit(&self, room: &str, floor: i64, original: &str) -> Result<()> {
        let (original_frame, public) = self
            .db
            .query_row(
                "SELECT body,signature,public FROM timeline
             WHERE room=?1 AND eid=?2 AND device=?3 AND position>?4
             AND coalesce(json_extract(change_body,'$.kind'),'')<>'retract'",
                params![room, original, self.owner, floor],
                |r| {
                    Ok((
                        Envelope {
                            body: r.get(0)?,
                            signature: r.get(1)?,
                        },
                        r.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?
            .ok_or(Error::Denied)?;
        let prior = original_frame.open(&public)?;
        if prior.room != room
            || prior.device != self.owner
            || prior.event_id != original
            || !prior.kind.mutable_message()
        {
            return Err(Error::Denied);
        }
        Ok(())
    }
}

impl Replica {
    /// 第一次明确提交时登记摘要及查证提示。提示不包含任何能重发任务的材料。
    pub fn register_task(
        &self,
        room: &str,
        eid: &str,
        hash: &str,
        floor: i64,
    ) -> Result<Option<i64>> {
        if !id(room) || !id(eid) || hash.len() != 64 || floor < 0 {
            return Err(Error::Invalid);
        }
        let tx = self.db.unchecked_transaction()?;
        let added = tx.execute(
            "INSERT OR IGNORE INTO task_submissions(room,eid,digest) VALUES(?1,?2,?3)",
            params![room, eid, hash],
        )? == 1;
        if added {
            let seq = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO task_pending(seq,floor) VALUES(?1,?2)",
                params![seq, floor],
            )?;
            tx.commit()?;
            return Ok(Some(seq));
        }
        let old: String = tx.query_row(
            "SELECT digest FROM task_submissions WHERE room=?1 AND eid=?2",
            params![room, eid],
            |r| r.get(0),
        )?;
        if old != hash {
            return Err(Error::Conflict);
        }
        tx.commit()?;
        Ok(None)
    }
    pub fn pending_tasks(&self, room: &str, floor: i64) -> Result<Vec<String>> {
        let mut q = self.db.prepare_cached(
            "SELECT eid FROM task_pending p JOIN task_submissions s USING(seq)
             WHERE s.room=?1 AND p.floor=?2 ORDER BY p.seq DESC LIMIT 32",
        )?;
        let rows = q.query_map(params![room, floor], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    pub fn clear_task_hint(&self, room: &str, eid: &str) -> Result<()> {
        if !id(room) || !id(eid) {
            return Err(Error::Invalid);
        }
        self.db.execute(
            "DELETE FROM task_pending WHERE seq=(
            SELECT seq FROM task_submissions WHERE room=?1 AND eid=?2)",
            params![room, eid],
        )?;
        Ok(())
    }
}
