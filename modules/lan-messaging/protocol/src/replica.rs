use super::*;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::path::Path;

/// 单设备单库。游标仅由服务器已授权的、完整的有序页推进，接收单个包不跨越缺口。
pub struct Replica {
    pub(crate) db: Connection,
    pub(crate) owner: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Delivery {
    pub position: i64,
    pub public: String,
    pub envelope: Envelope,
}

impl Replica {
    pub fn open(path: &Path, owner: &str) -> Result<Self> {
        if !id(owner) {
            return Err(Error::Invalid);
        }
        let db = Connection::open(path)?;
        db.execute_batch("PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;
          CREATE TABLE IF NOT EXISTS holder(id INTEGER PRIMARY KEY CHECK(id=1),device TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS inbox (
              room TEXT NOT NULL, eid TEXT NOT NULL, device TEXT NOT NULL, seq INTEGER NOT NULL,
              position INTEGER NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL, public TEXT NOT NULL,
              PRIMARY KEY(room,eid),UNIQUE(room,device,seq));
          CREATE UNIQUE INDEX IF NOT EXISTS positions ON inbox(room,position) WHERE position>0;
          CREATE TABLE IF NOT EXISTS outbox(
              room TEXT, eid TEXT, state TEXT NOT NULL, PRIMARY KEY(room,eid),
              FOREIGN KEY(room,eid) REFERENCES inbox(room,eid));
          CREATE TABLE IF NOT EXISTS bookmarks(room TEXT PRIMARY KEY, position INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS drafts(room TEXT NOT NULL,mode TEXT NOT NULL,
              content TEXT NOT NULL,PRIMARY KEY(room,mode));")?;
        db.execute_batch(include_str!("timeline.sql"))?;
        db.execute("INSERT OR IGNORE INTO holder VALUES(1,?1)", [owner])?;
        if db.query_row("SELECT device FROM holder WHERE id=1", [], |r| {
            r.get::<_, String>(0)
        })? != owner
        {
            return Err(Error::Identity);
        }
        Ok(Self {
            db,
            owner: owner.into(),
        })
    }

    pub fn owner(&self) -> &str {
        &self.owner
    }

    fn insert(db: &Connection, pos: i64, signed: &Envelope, key: &str) -> Result<(bool, Event)> {
        if pos < 0 {
            return Err(Error::Invalid);
        }
        let e = signed.open(key)?;
        let existed = db
            .query_row(
                "SELECT body,position FROM inbox WHERE room=?1 AND eid=?2",
                params![e.room, e.event_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?;
        if let Some((body, old)) = existed {
            if body != signed.body || (pos > 0 && old > 0 && pos != old) {
                return Err(Error::Conflict);
            }
            if old == 0 && pos > 0 {
                db.execute(
                    "UPDATE inbox SET position=?3 WHERE room=?1 AND eid=?2",
                    params![e.room, e.event_id, pos],
                )?;
            }
            return Ok((false, e));
        }
        if db.execute(
            "INSERT OR IGNORE INTO inbox VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                e.room,
                e.event_id,
                e.device,
                e.author_seq,
                pos,
                signed.body,
                signed.signature,
                key
            ],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        Ok((true, e))
    }

    /// 只给当前设备分配序号。发件箱与消息在同一事务写入。
    pub fn queue(&mut self, key: &Identity, e: Event) -> Result<Envelope> {
        self.enqueue(key, e, None).map(|row| row.0)
    }

    /// 重复点击或上次响应丢失时保留原始时间、签名和序号。清稿只对完全匹配的草稿生效。
    pub fn enqueue(
        &mut self,
        key: &Identity,
        mut e: Event,
        draft: Option<(&str, &str)>,
    ) -> Result<(Envelope, bool)> {
        if key.device() != self.owner || e.device != self.owner {
            return Err(Error::Identity);
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let old = tx
            .query_row(
                "SELECT body,signature FROM inbox i JOIN outbox o USING(room,eid)
            WHERE i.room=?1 AND i.eid=?2",
                params![e.room, e.event_id],
                |r| {
                    Ok(Envelope {
                        body: r.get(0)?,
                        signature: r.get(1)?,
                    })
                },
            )
            .optional()?;
        if let Some(existing) = old {
            let original = existing.open(&key.public())?;
            e.created_ms = original.created_ms;
            e.author_seq = original.author_seq;
            if original != e {
                return Err(Error::Conflict);
            }
            return Ok((existing, false));
        }
        if tx.query_row(
            "SELECT count(*)>=512 FROM outbox WHERE room=?1 AND state='pending'",
            [&e.room],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::Rate);
        }
        let last: i64 = tx.query_row(
            "SELECT coalesce(max(seq),0) FROM inbox WHERE room=?1 AND device=?2",
            params![e.room, self.owner],
            |r| r.get(0),
        )?;
        e.author_seq = last.checked_add(1).ok_or(Error::Invalid)?;
        let signed = key.seal(&e)?;
        let (inserted, _) = Self::insert(&tx, 0, &signed, &key.public())?;
        if !inserted {
            return Err(Error::Conflict);
        }
        tx.execute(
            "INSERT INTO outbox VALUES(?1,?2,'pending')",
            params![e.room, e.event_id],
        )?;
        if let Some((mode, content)) = draft {
            tx.execute(
                "DELETE FROM drafts WHERE room=?1 AND mode=?2 AND content=?3",
                params![e.room, mode, content],
            )?;
        }
        tx.commit()?;
        Ok((signed, true))
    }

    pub fn pending(&self, room: &str) -> Result<Vec<Envelope>> {
        let mut s = self.db.prepare(
            "SELECT i.body,i.signature FROM outbox o JOIN inbox i USING(room,eid)
            WHERE room=?1 AND state='pending' ORDER BY i.seq LIMIT 100",
        )?;
        let rows = s.query_map([room], |r| {
            Ok(Envelope {
                body: r.get(0)?,
                signature: r.get(1)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn settle(&self, room: &str, eid: &str, expected: &str, state: &str) -> Result<()> {
        if !matches!(
            state,
            "accepted" | "stale" | "unknown" | "denied" | "expired"
        ) {
            return Err(Error::Invalid);
        }
        let n = self.db.execute(
            "UPDATE outbox SET state=?4 WHERE room=?1 AND eid=?2 AND state='pending'
            AND EXISTS(SELECT 1 FROM inbox WHERE room=?1 AND eid=?2 AND body=?3)",
            params![room, eid, expected, state],
        )?;
        if n != 1 {
            return Err(Error::Conflict);
        }
        Ok(())
    }

    pub fn apply_page(&mut self, room: &str, previous: i64, items: &[Delivery]) -> Result<i64> {
        if items.len() > 100 || previous < 0 {
            return Err(Error::Invalid);
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = position(&tx, room)?;
        if current != previous {
            return Err(Error::Conflict);
        }
        let mut last = previous;
        for row in items {
            if row.position <= last {
                return Err(Error::Conflict);
            }
            let (_, e) = Self::insert(&tx, row.position, &row.envelope, &row.public)?;
            if e.room != room {
                return Err(Error::Denied);
            }
            if e.device == self.owner {
                tx.execute("UPDATE outbox SET state='accepted' WHERE room=?1 AND eid=?2 AND state IN ('pending','unknown')",params![room,e.event_id])?;
            }
            last = row.position;
        }
        tx.execute(
            "INSERT OR REPLACE INTO bookmarks VALUES(?1,?2)",
            params![room, last],
        )?;
        tx.commit()?;
        Ok(last)
    }

    pub fn history(&self, room: &str, limit: usize) -> Result<Vec<Event>> {
        let mut s = self.db.prepare(
            "SELECT body,signature,public FROM inbox WHERE room=?1
            ORDER BY seq DESC,device DESC,eid DESC LIMIT ?2",
        )?;
        let rows = s.query_map(params![room, limit.min(5000)], |r| {
            Ok((
                Envelope {
                    body: r.get(0)?,
                    signature: r.get(1)?,
                },
                r.get::<_, String>(2)?,
            ))
        })?;
        let mut events = Vec::new();
        for row in rows {
            let (signed, public) = row?;
            events.push(signed.open(&public)?);
        }
        events.reverse();
        Ok(events)
    }
}

fn position(db: &Connection, room: &str) -> Result<i64> {
    Ok(db
        .query_row(
            "SELECT position FROM bookmarks WHERE room=?1",
            [room],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0))
}

impl EventStore for Replica {
    fn persist(
        &mut self,
        local: &str,
        position: i64,
        signed: &Envelope,
        public: &str,
    ) -> Result<bool> {
        if local != self.owner {
            return Err(Error::Identity);
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (new, _) = Self::insert(&tx, position, signed, public)?;
        tx.commit()?;
        Ok(new)
    }
    fn cursor(&self, room: &str) -> Result<i64> {
        position(&self.db, room)
    }
}
