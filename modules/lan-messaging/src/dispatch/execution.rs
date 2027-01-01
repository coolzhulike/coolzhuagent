//! 可信 Hub 只授予短期执行权和路由回执，原始请求与结果都须再次验签。
use super::*;
use crate::api::Notice;

pub const RUN_MS: i64 = 120_000;
pub const TEXT_LIMIT: usize = 6144;
pub const PROMPT_LIMIT: usize = 4096;

#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Offered,
    Accepted,
    WaitingApproval,
    Running,
    CancelRequested,
    Succeeded,
    Failed,
    Rejected,
    Expired,
    Cancelled,
    Unknown,
}
impl State {
    pub fn terminal(self) -> bool {
        matches!(
            self,
            Self::Succeeded
                | Self::Failed
                | Self::Rejected
                | Self::Expired
                | Self::Cancelled
                | Self::Unknown
        )
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Offered => "offered",
            Self::Accepted => "accepted",
            Self::WaitingApproval => "waiting_approval",
            Self::Running => "running",
            Self::CancelRequested => "cancel_requested",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Rejected => "rejected",
            Self::Expired => "expired",
            Self::Cancelled => "cancelled",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Reply,
    Summary,
    Task,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Slot {
    pub id: String,
    pub room: String,
    pub message: String,
    pub sender: String,
    pub target: String,
    pub host: String,
    pub role: Role,
    pub task: Option<String>,
    pub workspace: String,
    pub generation: i64,
    pub epoch: i64,
    pub created_ms: i64,
    pub expires_ms: i64,
}
impl Slot {
    pub fn deadline(&self) -> i64 {
        self.created_ms.saturating_add(if self.role == Role::Task {
            600_000
        } else {
            RUN_MS
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Work {
    pub slot: Slot,
    pub envelope: Envelope,
    pub public: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub challenge_nonce: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<Source>,
}
impl Work {
    pub fn fingerprint(&self) -> Result<String> {
        Ok(digest(serde_json::to_vec(self)?))
    }
    pub fn verify(&self, device: &str, actor: &str, config: &Heartbeat) -> Result<Event> {
        let slot = &self.slot;
        let e = self.envelope.open(&self.public)?;
        if slot.host != device
            || slot.target != actor
            || slot.workspace != config.workspace
            || slot.generation != config.generation
            || slot.sender != e.device
            || e.room != slot.room
            || e.event_id != slot.message
            || e.epoch != slot.epoch
            || !id(&slot.id)
            || slot.sender == slot.host
            || !id(&slot.target)
            || slot.expires_ms <= slot.created_ms
            || slot.expires_ms > slot.created_ms.saturating_add(TASK_MS)
            || (slot.role == Role::Task && !self.sources.is_empty())
            || (slot.role != Role::Task && self.challenge_nonce.is_some())
            || (slot.role != Role::Task && slot.task.is_some())
            || config.stop
        {
            return Err(Error::Denied);
        }
        match slot.role {
            Role::Task
                if e.kind == Kind::TaskRequest
                    && config.accept_tasks
                    && e.recipients == [actor] =>
            {
                let d = e.delegation.as_ref().ok_or(Error::Denied)?;
                if Some(&d.task) != slot.task.as_ref()
                    || d.expires_ms != slot.expires_ms
                    || d.generation != config.generation
                    || d.workspace != config.workspace
                    || self.challenge_nonce.is_none()
                {
                    return Err(Error::Denied);
                }
                tasks::prompt(&e)?;
            }
            Role::Summary => {
                self.summary_input(&e)?;
            }
            Role::Reply
                if e.kind == Kind::Normal
                    || (matches!(e.kind, Kind::Mention | Kind::AskGroup | Kind::AskSummary)
                        && e.recipients.iter().any(|id| id == actor)) =>
            {
                self.reply_input(&e)?;
            }
            _ => return Err(Error::Denied),
        }
        Ok(e)
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Usage {
    pub input: u32,
    pub output: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Report {
    pub id: String,
    pub fingerprint: String,
    pub run: String,
    pub turn: String,
    pub seq: i64,
    pub state: State,
    pub text: String,
    pub usage: Option<Usage>,
    pub answer: Option<Envelope>,
    pub started: bool,
    pub stopped: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatusQuery {
    pub room: String,
    #[serde(default)]
    pub id: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Card {
    pub detail: Option<TaskView>,
    pub slot: Slot,
    pub state: State,
    pub run: Option<String>,
    pub turn: Option<String>,
    pub seq: i64,
    pub text: String,
    pub usage: Option<Usage>,
    pub started: bool,
    pub updated_ms: i64,
}

pub(super) fn slot(db: &Connection, id: &str) -> Result<(Slot, State)> {
    if !crate::protocol::id(id) {
        return Err(Error::Invalid);
    }
    let mut q=db.prepare("SELECT id,room,message,sender,target,host,role,task,workspace,generation,epoch,created_ms,expires_ms,state
        FROM offers WHERE id=?1")?;
    let mut rows = q.query([id])?;
    let r = rows.next()?.ok_or(Error::Missing)?;
    let role = serde_json::from_value(serde_json::Value::String(r.get(6)?))?;
    let state = serde_json::from_value(serde_json::Value::String(r.get(13)?))?;
    Ok((
        Slot {
            id: r.get(0)?,
            room: r.get(1)?,
            message: r.get(2)?,
            sender: r.get(3)?,
            target: r.get(4)?,
            host: r.get(5)?,
            role,
            task: r.get(7)?,
            workspace: r.get(8)?,
            generation: r.get(9)?,
            epoch: r.get(10)?,
            created_ms: r.get(11)?,
            expires_ms: r.get(12)?,
        },
        state,
    ))
}
pub(super) fn original(db: &Connection, slot: Slot) -> Result<Work> {
    if slot.role == Role::Task {
        return tasks::original(db, slot);
    }
    let (body, signature, public) = db
        .query_row(
            "SELECT body,signature,public FROM events JOIN devices USING(device)
        WHERE room=?1 AND event_id=?2 AND device=?3",
            params![slot.room, slot.message, slot.sender],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or(Error::Missing)?;
    Ok(Work {
        sources: if slot.role == Role::Reply {
            quote::material(db, &slot)?
        } else {
            summary::material(db, &slot)?
        },
        slot,
        envelope: Envelope { body, signature },
        public,
        challenge_nonce: None,
    })
}
pub(super) fn pending_cancel(db: &Connection, id: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM cancellations WHERE id=?1)",
        [id],
        |r| r.get(0),
    )?)
}

pub(super) fn authorized(db: &Connection, slot: &Slot, now: i64) -> Result<bool> {
    let Some(host) = binding(db, &slot.host, now)? else {
        return Ok(false);
    };
    let same: bool = db.query_row(
        "SELECT EXISTS(
        SELECT 1 FROM rooms r JOIN members a ON a.room=r.id JOIN members b ON b.room=r.id
        JOIN devices sender ON sender.device=a.device JOIN devices worker ON worker.device=b.device
        WHERE r.id=?1 AND r.epoch=?2 AND a.device=?3 AND b.device=?4 AND b.role='agent'
        AND worker.actor=?5 AND sender.enabled=1 AND worker.enabled=1)",
        params![slot.room, slot.epoch, slot.sender, slot.host, slot.target],
        |r| r.get(0),
    )?;
    if slot.role != Role::Task
        && db.query_row(
            "SELECT EXISTS(SELECT 1 FROM events
          WHERE room=?1 AND kind IN ('edit','retract') AND
          (original=?2 OR original=(SELECT original FROM events WHERE room=?1 AND event_id=?2)))",
            params![slot.room, slot.message],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Ok(false);
    }
    Ok(same
        && host.online
        && host.generation == slot.generation
        && host.workspace == slot.workspace
        && (slot.role != Role::Task || (host.accepts_tasks && tasks::authorized(db, slot, now)?))
        && policy(db, &slot.room)? != Mode::Paused
        && slot.created_ms <= now
        && now < slot.deadline())
}

pub(super) fn previous(db: &Connection, id: &str) -> Result<Option<(Report, i64)>> {
    let row: Option<(String, i64)> = db
        .query_row(
            "SELECT record,recorded_ms FROM reports WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    row.map(|(value, at)| Ok((serde_json::from_str(&value)?, at)))
        .transpose()
}

pub(super) fn can_check(db: &Connection, s: &Slot, grant: &Grant) -> Result<bool> {
    if s.role == Role::Task {
        return Ok(db.query_row(
            "SELECT EXISTS(SELECT 1 FROM task_audience WHERE id=?1)",
            [&s.id],
            |r| r.get(0),
        )?);
    }
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM events WHERE room=?1 AND event_id=?2 AND position>?3)",
        params![s.room, s.message, grant.floor],
        |r| r.get(0),
    )?)
}

pub(super) fn card(db: &Connection, slot: Slot, mut state: State, now: i64) -> Result<Card> {
    let known = previous(db, &slot.id)?;
    let last = known.as_ref().map(|(report, _)| report);
    let updated_ms = known.as_ref().map_or(slot.created_ms, |(_, at)| *at);
    if !state.terminal() {
        state = if matches!(
            state,
            State::Offered | State::WaitingApproval | State::Accepted
        ) && now >= slot.expires_ms
        {
            State::Expired
        } else if now < slot.deadline()
            && pending_cancel(db, &slot.id)?
            && binding(db, &slot.host, now)?
                .is_some_and(|h| h.online && h.generation == slot.generation)
        {
            State::CancelRequested
        } else if !authorized(db, &slot, now)? {
            State::Unknown
        } else {
            state
        };
    }
    Ok(Card {
        detail: if slot.role == Role::Task {
            Some(tasks::view(db, &slot)?)
        } else {
            None
        },
        slot,
        state,
        run: last.map(|r| r.run.clone()),
        turn: last.map(|r| r.turn.clone()),
        seq: last.map_or(0, |r| r.seq),
        text: last.map_or_else(String::new, |r| r.text.clone()),
        usage: last.and_then(|r| r.usage),
        started: last.is_some_and(|r| r.started),
        updated_ms,
    })
}

impl Hub {
    pub fn work(&self, token: &str, request: &Heartbeat) -> Result<Vec<Work>> {
        let mut guard = self.connection()?;
        let db = guard.transaction()?;
        let who = principal(&db, token)?;
        let now = now_ms();
        let cfg = binding(&db, &who.device, now)?.ok_or(Error::Denied)?;
        if request.stop
            || !cfg.online
            || cfg.generation != request.generation
            || cfg.workspace != request.workspace
        {
            return Err(Error::Denied);
        }
        summary::prepare(&db, &who.device, now)?;
        let mut q = db.prepare(
            "SELECT id FROM offers WHERE host=?1 AND state='offered' AND expires_ms>?2
            ORDER BY created_ms,id LIMIT 16",
        )?;
        let ids = q.query_map(params![who.device, now], |r| r.get::<_, String>(0))?;
        let mut result = Vec::new();
        for id in ids {
            let (s, _) = slot(&db, &id?)?;
            if authorized(&db, &s, now)? {
                result.push(original(&db, s)?);
            }
            if result.len() == 4 {
                break;
            }
        }
        drop(q);
        db.commit()?;
        Ok(result)
    }

    /// 仅在本人仍可见的成员范围中查询。房主和 Hub 管理员没有隐式旁观权限。
    pub fn activity(&self, token: &str) -> Result<Vec<Card>> {
        let db = self.connection()?;
        let who = principal(&db, token)?;
        let now = now_ms();
        let mut q = db.prepare(
            "SELECT o.id FROM task_audience a JOIN offers o USING(id)
            JOIN members m ON m.room=a.room AND m.device=?1
            WHERE a.owner=?1 OR o.sender=?1 OR o.host=?1
            ORDER BY (o.created_ms>?2 AND (o.state='running' OR
              (o.state IN ('offered','accepted','waiting_approval') AND o.expires_ms>?3))) DESC,
              o.created_ms DESC,o.id LIMIT 32",
        )?;
        let mut rows = q.query(params![who.device, now - 600_000, now])?;
        let mut result = vec![];
        while let Some(row) = rows.next()? {
            let (s, state) = slot(&db, &row.get::<_, String>(0)?)?;
            result.push(card(&db, s, state, now)?);
        }
        Ok(result)
    }

    pub fn status(&self, token: &str, query: &StatusQuery) -> Result<Vec<Card>> {
        let db = self.connection()?;
        let who = principal(&db, token)?;
        let grant = membership(&db, &query.room, &who.device)?;
        let mut q=db.prepare("SELECT id FROM offers
            WHERE room=?1 AND (sender=?2 OR host=?2 OR EXISTS(SELECT 1 FROM task_requests t WHERE t.id=offers.id AND t.owner=?2)) AND (?3 IS NULL OR id=?3)
            AND ((role='task' AND EXISTS(SELECT 1 FROM task_audience WHERE id=offers.id)) OR (role<>'task' AND EXISTS(SELECT 1 FROM events WHERE room=?1 AND event_id=offers.message AND position>?4)))
            ORDER BY created_ms DESC,id LIMIT 32")?;
        let ids = q.query_map(
            params![query.room, who.device, query.id, grant.floor],
            |r| r.get::<_, String>(0),
        )?;
        let mut cards = Vec::new();
        let now = now_ms();
        for id in ids {
            let (s, state) = slot(&db, &id?)?;
            cards.push(card(&db, s, state, now)?)
        }
        Ok(cards)
    }

    pub fn report(&self, token: &str, input: &Attestation) -> Result<Card> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        let now = now_ms();
        let who = principal(&tx, token)?;
        let report: Report = input.read(&who.device, &who.public)?;
        let (s, state) = slot(&tx, &report.id)?;
        if who.device != s.host || who.actor != s.target {
            return Err(Error::Denied);
        }
        let grant = membership(&tx, &s.room, &who.device)?;
        if !can_check(&tx, &s, &grant)? {
            return Err(Error::Denied);
        }
        let host = binding(&tx, &who.device, now)?.ok_or(Error::Denied)?;
        if !host.active || s.generation != host.generation || s.workspace != host.workspace {
            return Err(Error::Stale);
        }
        let work = original(&tx, s.clone())?;
        if report.fingerprint != work.fingerprint()? {
            return Err(Error::Conflict);
        }
        let last = previous(&tx, &s.id)?;
        if let Some((old, _)) = &last {
            if old == &report {
                return card(&tx, s, state, now);
            }
            if old.run != report.run || old.turn != report.turn || old.seq >= report.seq {
                return Err(Error::Conflict);
            }
        }
        if state.terminal() {
            return Err(Error::Conflict);
        }
        let allowed = authorized(&tx, &s, now)?;
        let cancelled = pending_cancel(&tx, &s.id)?;
        check_report(
            &s,
            last.as_ref().map(|x| &x.0),
            &report,
            state,
            now,
            allowed,
            cancelled,
        )?;
        if report.state == State::Running && state != State::Running {
            let n: i64 = tx.query_row(
                "SELECT count(*) FROM offers WHERE host=?1 AND state='running' AND created_ms>?2",
                params![s.host, now - 600_000],
                |r| r.get(0),
            )?;
            if n >= 2 {
                return Err(Error::Rate);
            }
        }
        if s.role == Role::Task {
            tasks::account(&tx, &s, state, &report, now)?
        }
        let notice = match &report.answer {
            Some(answer) => Some(store_answer(&tx, &s, &who, answer, &report.text, now)?),
            None => None,
        };
        tx.execute(
            "INSERT INTO reports(id,host,run,turn,seq,recorded_ms,record,proof)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
            ON CONFLICT(id) DO UPDATE SET seq=excluded.seq,recorded_ms=excluded.recorded_ms,
                record=excluded.record,proof=excluded.proof",
            params![
                s.id,
                s.host,
                report.run,
                report.turn,
                report.seq,
                now,
                input.body,
                input.signature
            ],
        )?;
        tx.execute(
            "UPDATE offers SET state=?2 WHERE id=?1",
            params![s.id, report.state.as_str()],
        )?;
        let view = card(&tx, s, report.state, now)?;
        tx.commit()?;
        if let Some(notice) = notice {
            let _ = self.changes.send(notice);
        }
        Ok(view)
    }
}

fn check_report(
    slot: &Slot,
    old: Option<&Report>,
    r: &Report,
    prior: State,
    now: i64,
    allowed: bool,
    cancelled: bool,
) -> Result<()> {
    use State::*;
    if matches!(r.state, Accepted | WaitingApproval) && r.stopped
        || !id(&r.run)
        || !id(&r.turn)
        || r.seq <= 0
        || r.seq > 1024
        || r.text.len() > TEXT_LIMIT
        || r.text.contains('\0')
        || (r.started && !matches!(r.state, Running | Succeeded | Failed | Unknown | Cancelled))
        || old.is_some_and(|p| p.started && !r.started)
        || r.usage.is_some() && (!r.started || !r.state.terminal())
        || !matches!(r.state, Running | Succeeded) && !r.text.is_empty()
        || r.answer.is_some() != (r.state == Succeeded && slot.role != Role::Task)
    {
        return Err(Error::Invalid);
    }
    if (!allowed || cancelled)
        && !matches!(r.state, Unknown | Failed | Rejected | Cancelled | Expired)
    {
        return Err(Error::Denied);
    }
    let ok = match r.state {
        Accepted => prior == Offered && now < slot.expires_ms && r.seq == 1,
        WaitingApproval => {
            slot.role == Role::Task && prior == Accepted && now < slot.expires_ms && !r.started
        }
        Running => {
            (prior == Running
                || (now < slot.expires_ms
                    && match slot.role {
                        Role::Task => prior == WaitingApproval,
                        Role::Reply | Role::Summary => prior == Accepted,
                    }))
                && r.started
                && !r.stopped
        }
        Succeeded => prior == Running && r.started && r.stopped && !r.text.trim().is_empty(),
        Failed => !r.started || r.stopped,
        Rejected => !r.started,
        Cancelled => cancelled && r.stopped,
        Expired => !r.started && now >= slot.expires_ms,
        Unknown => true,
        _ => false,
    };
    if !ok {
        return Err(Error::Denied);
    }
    Ok(())
}

fn store_answer(
    db: &Connection,
    s: &Slot,
    who: &Access,
    answer: &Envelope,
    text: &str,
    now: i64,
) -> Result<Notice> {
    let e = answer.open(&who.public)?;
    if e.author != who.actor
        || e.device != s.host
        || e.room != s.room
        || e.kind != Kind::Answer
        || e.epoch != s.epoch
        || e.reply_to.as_deref() != Some(&s.message)
        || e.text != text
    {
        return Err(Error::Denied);
    }
    if db.execute("INSERT OR IGNORE INTO events(room,event_id,device,author_seq,kind,original,body,signature,at_ms)
        VALUES(?1,?2,?3,?4,'answer',?5,?6,?7,?8)",
        params![e.room,e.event_id,e.device,e.author_seq,s.message,answer.body,answer.signature,now])?!=1{
        return Err(Error::Conflict)
    }
    Ok(Notice {
        room: e.room,
        position: db.last_insert_rowid(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admission_deadline_blocks_late_starts_but_not_existing_progress() {
        for role in [Role::Reply, Role::Summary, Role::Task] {
            let slot = Slot {
                id: "id".into(),
                room: "room".into(),
                message: "message".into(),
                sender: "sender".into(),
                target: "target".into(),
                host: "host".into(),
                role,
                task: (role == Role::Task).then(|| "task".into()),
                workspace: "work".into(),
                generation: 1,
                epoch: 1,
                created_ms: 1,
                expires_ms: 100,
            };
            let waiting = if role == Role::Task {
                State::WaitingApproval
            } else {
                State::Accepted
            };
            let report = Report {
                id: slot.id.clone(),
                fingerprint: "digest".into(),
                run: nonce().unwrap(),
                turn: nonce().unwrap(),
                seq: 3,
                state: State::Running,
                text: String::new(),
                usage: None,
                answer: None,
                started: true,
                stopped: false,
            };
            let submit = |prior, now| check_report(&slot, None, &report, prior, now, true, false);
            assert!(submit(waiting, 99).is_ok());
            assert!(submit(waiting, 100).is_err(), "{role:?}");
            assert!(submit(State::Running, 101).is_ok());
        }
    }
}
