use crate::{
    api::*,
    pairing::{name, room_capacity},
    protocol::*,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{
    path::Path,
    sync::{Arc, Mutex},
};
use tokio::sync::broadcast;

#[derive(Clone)]
pub struct Hub {
    pub(crate) db: Arc<Mutex<Connection>>,
    pub(crate) changes: broadcast::Sender<Notice>,
    per_minute: i64,
}

pub(crate) struct Access {
    pub device: String,
    pub actor: String,
    pub public: String,
}
pub(crate) struct Grant {
    pub role: String,
    pub epoch: i64,
    pub floor: i64,
    pub direct: bool,
}

pub(crate) fn principal(db: &Connection, token: &str) -> Result<Access> {
    if token.len() != 43 || !id(token) {
        return Err(Error::Identity);
    }
    db.query_row(
        "SELECT device,actor,public FROM devices WHERE token_hash=?1 AND enabled=1",
        [digest(token)],
        |r| {
            Ok(Access {
                device: r.get(0)?,
                actor: r.get(1)?,
                public: r.get(2)?,
            })
        },
    )
    .optional()?
    .ok_or(Error::Identity)
}

pub(crate) fn membership(db: &Connection, room: &str, device: &str) -> Result<Grant> {
    db.query_row(
        "SELECT m.role,r.epoch,m.floor,r.direct FROM members m JOIN rooms r ON r.id=m.room
        JOIN devices d ON d.device=m.device WHERE m.room=?1 AND m.device=?2 AND d.enabled=1",
        params![room, device],
        |r| {
            Ok(Grant {
                role: r.get(0)?,
                epoch: r.get(1)?,
                floor: r.get(2)?,
                direct: r.get(3)?,
            })
        },
    )
    .optional()?
    .ok_or(Error::Denied)
}

struct Writer<'a> {
    db: &'a Connection,
    who: &'a Access,
    grant: &'a Grant,
}
impl RoomPolicy for Writer<'_> {
    fn authorize(&self, e: &Event) -> Result<()> {
        if self.who.device != e.device || self.who.actor != e.author {
            return Err(Error::Identity);
        }
        if self.grant.epoch != e.epoch {
            return Err(Error::Stale);
        }
        if e.kind == Kind::Notice && self.grant.role != "owner" {
            return Err(Error::Denied);
        }
        if (self.grant.direct || e.recipients.len() > 3)
            && matches!(e.kind, Kind::AskGroup | Kind::AskSummary)
        {
            return Err(Error::Invalid);
        }
        // 任务与 AI 输出必须经专门接纳层。仅有群成员身份不允许直接写入。
        if e.kind.task() || e.kind == Kind::Answer || self.grant.role == "agent" {
            return Err(Error::Denied);
        }
        for target in &e.recipients {
            if !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM members m JOIN devices d USING(device)
                WHERE m.room=?1 AND d.actor=?2 AND d.enabled=1 AND m.role='agent')",
                params![e.room, target],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(Error::Denied);
            }
        }
        if let Some(original) = &e.reply_to {
            let body: String = self
                .db
                .query_row(
                    "SELECT body FROM visible_events WHERE room=?1 AND event_id=?2 AND viewer=?3",
                    params![e.room, original, self.who.device],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or(Error::Missing)?;
            let prev: Event = serde_json::from_str(&body)?;
            if matches!(e.kind, Kind::Edit | Kind::Retract) {
                if prev.device != e.device
                    || !prev.kind.mutable_message()
                    || e.author_seq <= prev.author_seq
                {
                    return Err(Error::Denied);
                }
                if self.db.query_row("SELECT EXISTS(SELECT 1 FROM events WHERE room=?1 AND original=?2 AND kind='retract')",
                    params![e.room,original],|r|r.get::<_,bool>(0))?{return Err(Error::Conflict)}
            }
        }
        Ok(())
    }
}

pub(crate) fn authorize_message(
    db: &Connection,
    who: &Access,
    grant: &Grant,
    event: &Event,
) -> Result<()> {
    Writer { db, who, grant }.authorize(event)
}

impl Hub {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(include_str!("dispatch/schema.sql"))?;
        Ok(Self {
            db: Arc::new(Mutex::new(db)),
            changes: broadcast::channel(256).0,
            per_minute: 60,
        })
    }

    /// 仅对独立实验数据库放宽合成负载的频率。生产入口不接受此参数。
    pub fn probe(path: &Path) -> Result<Self> {
        if path.exists() {
            return Err(Error::Conflict);
        }
        let mut hub = Self::open(path)?;
        hub.per_minute = 2400;
        Ok(hub)
    }

    pub(crate) fn connection(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.db.lock().map_err(|_| Error::Missing)
    }

    /// 本机初始化或合成夹具使用。远端没有任意添加成员的接口。
    pub fn enroll_local(
        &self,
        key: &Identity,
        actor: &str,
        label: &str,
        token: &str,
    ) -> Result<()> {
        if !id(actor) || !id(token) || token.len() != 43 || !name(label, 96) {
            return Err(Error::Invalid);
        }
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO devices(device,actor,label,public,token_hash) VALUES(?1,?2,?3,?4,?5)",
            params![key.device(), actor, label, key.public(), digest(token)],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO local_operator(id,device) VALUES(1,?1)",
            [key.device()],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn create_room(
        &self,
        token: &str,
        room: &str,
        title: &str,
        others: &[String],
        direct: bool,
    ) -> Result<()> {
        if !id(room)
            || !name(title, 128)
            || others.iter().any(|d| d.len() != 64 || !id(d))
            || others
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != others.len()
            || others.len() >= 64
            || (direct && others.len() != 1)
        {
            return Err(Error::Invalid);
        }
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let owner = principal(&tx, token)?;
        if crate::dispatch::host_exists(&tx, &owner.device)? {
            return Err(Error::Denied);
        }
        if others.contains(&owner.device) {
            return Err(Error::Invalid);
        }
        let n = tx.execute(
            "INSERT OR IGNORE INTO rooms VALUES(?1,?2,?3,1)",
            params![room, title, direct],
        )?;
        if n != 1 {
            return Err(Error::Conflict);
        }
        for device in std::iter::once(&owner.device).chain(others) {
            room_capacity(&tx, device)?;
            let role = if device == &owner.device {
                "owner"
            } else if crate::dispatch::host_exists(&tx, device)? {
                "agent"
            } else {
                "member"
            };
            if tx.execute(
                "INSERT INTO members(room,device,role,floor) SELECT ?1,device,?3,0 FROM devices
              WHERE device=?2 AND enabled=1",
                params![room, device, role],
            )? != 1
            {
                return Err(Error::Denied);
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn change_member(
        &self,
        token: &str,
        room: &str,
        device: &str,
        expected: i64,
        add: bool,
    ) -> Result<()> {
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let owner = principal(&tx, token)?;
        let grant = membership(&tx, room, &owner.device)?;
        if grant.role != "owner" || device == owner.device || grant.direct {
            return Err(Error::Denied);
        }
        if grant.epoch != expected {
            return Err(Error::Stale);
        }
        if add {
            room_capacity(&tx, device)?;
            let added=tx.execute("INSERT OR IGNORE INTO members(room,device,role,floor)
              SELECT ?1,device,CASE WHEN EXISTS(SELECT 1 FROM agent_hosts WHERE device=?2) THEN 'agent' ELSE 'member' END,(SELECT coalesce(max(position),0) FROM events WHERE room=?1)
              FROM devices WHERE device=?2 AND enabled=1 AND (SELECT count(*) FROM members WHERE room=?1)<64",
              params![room,device])?;
            if added != 1 {
                return Err(Error::Conflict);
            }
        } else if tx.execute(
            "DELETE FROM members WHERE room=?1 AND device=?2",
            params![room, device],
        )? != 1
        {
            return Err(Error::Denied);
        }
        tx.execute("UPDATE rooms SET epoch=epoch+1 WHERE id=?1", [room])?;
        tx.commit()?;
        let _ = self.changes.send(Notice {
            room: room.to_owned(),
            position: 0,
        });
        Ok(())
    }

    pub fn submit(&self, token: &str, input: &Submission) -> Result<Received> {
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let who = principal(&tx, token)?;
        let e = input.envelope.open(&who.public)?;
        if e.author != who.actor || e.device != who.device {
            return Err(Error::Identity);
        }
        let grant = membership(&tx, &e.room, &who.device)?;
        let old = tx
            .query_row(
                "SELECT position,body FROM events WHERE room=?1 AND event_id=?2",
                params![e.room, e.event_id],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        if let Some((position, body)) = old {
            if position <= grant.floor || body != input.envelope.body {
                return Err(Error::Conflict);
            }
            return Ok(Received {
                position,
                event_id: e.event_id,
                duplicate: true,
            });
        }
        authorize_message(&tx, &who, &grant, &e)?;
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM task_requests WHERE room=?1 AND message=?2)",
            params![e.room, e.event_id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::Conflict);
        }
        let now = now_ms();
        let count: i64 = tx.query_row(
            "SELECT count(*) FROM events WHERE device=?1 AND at_ms>=?2",
            params![e.device, now - 60000],
            |r| r.get(0),
        )?;
        if count >= self.per_minute {
            return Err(Error::Rate);
        }
        let kind = serde_json::to_value(e.kind)?;
        let n=tx.execute("INSERT OR IGNORE INTO events(room,event_id,device,author_seq,kind,original,body,signature,at_ms)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![e.room,e.event_id,e.device,e.author_seq,
             kind.as_str().ok_or(Error::Invalid)?,e.reply_to,input.envelope.body,input.envelope.signature,now])?;
        if n != 1 {
            return Err(Error::Conflict);
        }
        let position = tx.last_insert_rowid();
        crate::dispatch::record(&tx, &e, &grant, input, position, now)?;
        tx.commit()?;
        let _ = self.changes.send(Notice {
            room: e.room,
            position,
        });
        Ok(Received {
            position,
            event_id: e.event_id,
            duplicate: false,
        })
    }

    pub fn pull(&self, token: &str, pull: &Pull) -> Result<Page> {
        if pull.after < 0 || !id(&pull.room) {
            return Err(Error::Invalid);
        }
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let who = principal(&tx, token)?;
        let grant = membership(&tx, &pull.room, &who.device)?;
        // 仅允许从已下发的前缀续传。回读旧页和重新加入后的授权下界均可安全重试。
        let delivered: i64 = tx.query_row(
            "SELECT delivered FROM members WHERE room=?1 AND device=?2",
            params![pull.room, who.device],
            |r| r.get(0),
        )?;
        if pull.after > delivered.max(grant.floor) {
            return Err(Error::Missing);
        }
        let mut items = Vec::new();
        let mut more = false;
        {
            let mut query = tx.prepare(
                "SELECT position,body,signature,public FROM visible_events JOIN devices USING(device)
                WHERE room=?1 AND position>?2 AND viewer=?3 ORDER BY position LIMIT 101",
            )?;
            let rows = query.query_map(
                params![pull.room, pull.after.max(grant.floor), who.device],
                |r| {
                    Ok(Delivery {
                        position: r.get(0)?,
                        public: r.get(3)?,
                        envelope: Envelope {
                            body: r.get(1)?,
                            signature: r.get(2)?,
                        },
                    })
                },
            )?;
            let mut size = 64;
            for row in rows {
                let item = row?;
                size += serde_json::to_vec(&item)?.len() + 1;
                if size > PAGE_MAX || items.len() >= 100 {
                    more = true;
                    break;
                }
                items.push(item)
            }
        }
        if let Some(last) = items.last() {
            tx.execute(
                "UPDATE members SET delivered=max(delivered,?3) WHERE room=?1 AND device=?2",
                params![pull.room, who.device, last.position],
            )?;
        }
        tx.commit()?;
        Ok(Page { items, more })
    }

    pub fn ack(&self, token: &str, ack: &Ack) -> Result<()> {
        let mut conn = self.connection()?;
        let db = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let who = principal(&db, token)?;
        if ack.position <= 0 {
            return Err(Error::Invalid);
        }
        let previous: i64 = db
            .query_row(
                "SELECT max(floor,CASE WHEN ?3 THEN read_at ELSE durable END)
             FROM members WHERE room=?1 AND device=?2",
                params![ack.room, who.device, ack.read],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::Denied)?;
        let n = db.execute(
            "UPDATE members SET durable=max(durable,?3),
            read_at=CASE WHEN ?4 THEN max(read_at,?3) ELSE read_at END
            WHERE room=?1 AND device=?2 AND delivered>=?3 AND floor<?3 AND
            EXISTS(SELECT 1 FROM visible_events WHERE room=?1 AND viewer=?2 AND position=?3
                   AND (NOT ?4 OR kind NOT IN ('edit','retract')))",
            params![ack.room, who.device, ack.position, ack.read],
        )?;
        if n != 1 {
            return Err(Error::Denied);
        }
        db.execute(
            "UPDATE audience SET saved=1,opened=max(opened,?4)
            WHERE device=?1 AND opened=0 AND position>?5 AND position<=?3
              AND position IN (SELECT position FROM visible_events WHERE room=?2 AND viewer=?1 AND position>?5 AND position<=?3)",
            params![who.device, ack.room, ack.position, ack.read,previous],
        )?;
        db.commit()?;
        Ok(())
    }

    pub fn snapshot(&self, token: &str) -> Result<Snapshot> {
        let db = self.connection()?;
        let who = principal(&db, token)?;
        let now = now_ms();
        db.execute(
            "UPDATE devices SET seen=?2 WHERE device=?1 AND seen<?3",
            params![who.device, now, now - 5000],
        )?;
        let mut query = db.prepare(
            "SELECT id,title,direct,epoch,coalesce(
                (SELECT position FROM visible_events WHERE room=rooms.id AND viewer=?1
                 ORDER BY position DESC LIMIT 1), members.floor)
            FROM rooms JOIN members ON room=id
            WHERE device=?1 ORDER BY id LIMIT 128",
        )?;
        let mut rooms = query
            .query_map([&who.device], |r| {
                Ok(Room {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    direct: r.get(2)?,
                    epoch: r.get(3)?,
                    latest: r.get(4)?,
                    members: Vec::new(),
                    receipts: Vec::new(),
                    policy: Default::default(),
                    decisions: Vec::new(),
                    permissions: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut peers = db.prepare(
            "SELECT d.device,d.actor,d.label,m.role,d.seen,m.durable,m.read_at,m.floor FROM members m
            JOIN devices d USING(device) WHERE m.room=?1 AND d.enabled=1 ORDER BY d.actor",
        )?;
        let mut receipts=db.prepare("SELECT s.position,count(a.device),coalesce(sum(a.saved),0),coalesce(sum(a.opened),0)
            FROM (SELECT position FROM events WHERE room=?1 AND device=?2 AND position>
                (SELECT floor FROM members WHERE room=?1 AND device=?2) ORDER BY position DESC LIMIT 64) s
            LEFT JOIN audience a ON a.position=s.position GROUP BY s.position ORDER BY s.position DESC")?;
        for room in &mut rooms {
            room.permissions = crate::dispatch::scopes(&db, &room.id, &who.device)?;
            room.policy = crate::dispatch::policy(&db, &room.id)?;
            room.decisions = crate::dispatch::recent(&db, &room.id, &who.device)?;
            room.receipts = receipts
                .query_map(params![room.id, who.device], |r| {
                    Ok(Receipt {
                        position: r.get(0)?,
                        total: r.get(1)?,
                        saved: r.get(2)?,
                        read: r.get(3)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            room.members = peers
                .query_map([&room.id], |r| {
                    Ok(Member {
                        device: r.get(0)?,
                        actor: r.get(1)?,
                        label: r.get(2)?,
                        role: r.get(3)?,
                        online: (now - 30000..=now).contains(&r.get(4)?),
                        durable: r.get(5)?,
                        read: r.get(6)?,
                        floor: r.get(7)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
        }
        for room in &mut rooms {
            for member in &mut room.members {
                if member.role == "agent" {
                    member.online = crate::dispatch::binding(&db, &member.device, now)?
                        .is_some_and(|host| host.online);
                }
            }
        }
        Ok(Snapshot {
            device: who.device,
            actor: who.actor,
            rooms,
        })
    }

    pub(crate) fn may_notify(&self, token: &str, notice: &Notice) -> bool {
        if notice.position == 0 {
            return self.authorized(token, &notice.room);
        }
        self.connection().ok().is_some_and(|db| {
            principal(&db, token).is_ok_and(|who| {
                db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM visible_events WHERE room=?1 AND position=?2 AND viewer=?3)",
                    params![notice.room, notice.position, who.device],
                    |r| r.get::<_,bool>(0),
                ).unwrap_or(false)
            })
        })
    }

    pub fn authorized(&self, token: &str, room: &str) -> bool {
        self.connection().ok().is_some_and(|db| {
            principal(&db, token).is_ok_and(|who| membership(&db, room, &who.device).is_ok())
        })
    }
}
