//! 任务是独立受众的签名请求，不能走群消息与补传接口。
use super::*;
mod tree;
use crate::api::Submission;
pub use tree::child;

const RESERVE: i64 = 8192;
const TOKEN_LIMIT: i64 = 32768;
const CALL_LIMIT: i64 = 8;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Permission {
    pub room: String,
    pub epoch: i64,
    pub requester: String,
    pub agent: String,
    pub allow: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Scope {
    pub requester: String,
    pub agent: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TaskView {
    pub assistants: Vec<Assistant>,
    pub owner: String,
    pub goal: String,
    pub deliverable: String,
    pub root: String,
    pub parent: Option<String>,
    pub calls: i64,
    pub charged: i64,
    pub approved: Option<bool>,
    pub expires_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Challenge {
    pub id: String,
    pub run: String,
    pub turn: String,
    pub root: String,
    pub task: String,
    pub requester: String,
    pub target: String,
    pub host: String,
    pub room: String,
    pub workspace: String,
    pub generation: i64,
    pub epoch: i64,
    pub action: String,
    pub fingerprint: String,
    pub nonce: String,
    pub expires_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Approval {
    pub challenge: Challenge,
    pub allow: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cancel {
    pub id: String,
    pub room: String,
    pub requester: String,
    pub epoch: i64,
    pub run: Option<String>,
}

impl Work {
    pub fn challenge(&self, report: &Report) -> Result<Challenge> {
        let s = &self.slot;
        let event = self.envelope.open(&self.public)?;
        let d = event.delegation.ok_or(Error::Denied)?;
        if report.id != s.id || s.task.as_ref() != Some(&d.task) || s.role != Role::Task {
            return Err(Error::Denied);
        }
        Ok(Challenge {
            id: s.id.clone(),
            run: report.run.clone(),
            turn: report.turn.clone(),
            root: d.root,
            task: d.task,
            requester: s.sender.clone(),
            target: s.target.clone(),
            host: s.host.clone(),
            room: s.room.clone(),
            workspace: d.workspace,
            generation: d.generation,
            epoch: s.epoch,
            action: "text_only_v1".into(),
            fingerprint: self.fingerprint()?,
            nonce: self.challenge_nonce.clone().ok_or(Error::Missing)?,
            expires_ms: s.expires_ms,
        })
    }
}

pub(crate) fn scopes(db: &Connection, room: &str, viewer: &str) -> Result<Vec<Scope>> {
    let mut q=db.prepare("SELECT s.requester,d.actor FROM task_scope s JOIN devices d ON d.device=s.host
        JOIN members m ON m.room=s.room AND m.device=?2 WHERE s.room=?1 AND (m.role='owner' OR s.requester=?2)
        ORDER BY s.requester,d.actor")?;
    let rows = q
        .query_map(params![room, viewer], |r| {
            Ok(Scope {
                requester: r.get(0)?,
                agent: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}
fn host_for(db: &Connection, room: &str, agent: &str) -> Result<String> {
    db.query_row("SELECT d.device FROM members m JOIN devices d USING(device) JOIN agent_hosts a USING(device)
       WHERE m.room=?1 AND m.role='agent' AND d.actor=?2 AND d.enabled AND a.active AND a.tasks",
       params![room,agent],|r|r.get(0)).optional()?.ok_or(Error::Denied)
}
fn has(db: &Connection, room: &str, user: &str, host: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM task_scope WHERE room=?1 AND requester=?2 AND host=?3)",
        params![room, user, host],
        |r| r.get(0),
    )?)
}
pub(super) fn authorized(db: &Connection, slot: &Slot, now: i64) -> Result<bool> {
    tree::active(db, slot, now)
}

impl Hub {
    pub fn permission(&self, token: &str, p: &Permission) -> Result<()> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        let who = principal(&tx, token)?;
        let grant = membership(&tx, &p.room, &who.device)?;
        if grant.role != "owner" || membership(&tx, &p.room, &p.requester)?.role == "agent" {
            return Err(Error::Denied);
        }
        if grant.epoch != p.epoch {
            return Err(Error::Stale);
        }
        let host = if p.allow {
            host_for(&tx, &p.room, &p.agent)?
        } else {
            // 暂停只阻止新增授权，不能阻止房主撤销已经授予的委派关系。
            tx.query_row(
                "SELECT s.host FROM task_scope s JOIN devices d ON d.device=s.host
                WHERE s.room=?1 AND s.requester=?2 AND d.actor=?3",
                params![p.room, p.requester, p.agent],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::Denied)?
        };
        if p.allow
            && tx.query_row(
                "SELECT count(*)>=64 FROM task_scope WHERE room=?1",
                [&p.room],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(Error::Rate);
        }
        let stmt = if p.allow {
            "INSERT OR IGNORE INTO task_scope VALUES(?1,?2,?3)"
        } else {
            "DELETE FROM task_scope WHERE room=?1 AND requester=?2 AND host=?3"
        };
        if tx.execute(stmt, params![p.room, p.requester, host])? != 1 {
            return Err(Error::Conflict);
        }
        tx.execute("UPDATE rooms SET epoch=epoch+1 WHERE id=?1", [&p.room])?;
        tx.commit()?;
        Ok(())
    }
}

pub fn task_key(room: &str, message: &str) -> String {
    // 两个严格受限的 ID 都不能含空字节。
    digest(format!("task-v1\0{room}\0{message}"))
}
pub fn prompt(event: &Event) -> Result<String> {
    let task = event.delegation.as_ref().ok_or(Error::Invalid)?;
    let text = format!(
        "{}\n\n交付物要求（仅文字）\n{}",
        event.text, task.deliverable
    );
    let limit = if task.assistants.is_empty() {
        PROMPT_LIMIT
    } else {
        // 多方协作还需为下级交付物预留输入空间。
        2048
    };
    if text.len() > limit || task.deliverable.contains('\0') {
        return Err(Error::Invalid);
    }
    Ok(text)
}
pub(super) fn validate(
    db: &Connection,
    who: &Access,
    grant: &Grant,
    e: &Event,
    now: i64,
) -> Result<String> {
    let d = e.delegation.as_ref().ok_or(Error::Denied)?;
    if e.author != who.actor
        || e.device != who.device
        || e.kind != Kind::TaskRequest
        || grant.role == "agent"
        || e.reply_to.is_some()
        || d.parent.is_some()
        || d.root != d.task
        || d.task != e.event_id
        || e.epoch != grant.epoch
        || policy(db, &e.room)? == Mode::Paused
    {
        return Err(Error::Denied);
    }
    if !(now - 60_000..=now + 60_000).contains(&e.created_ms)
        || d.expires_ms <= now
        || d.expires_ms > now + TASK_MS
        || d.expires_ms > e.created_ms + TASK_MS
    {
        return Err(Error::Stale);
    }
    prompt(e)?;
    tree::check_plan(db, e, &who.device, now)?;
    let host = host_for(db, &e.room, &e.recipients[0])?;
    let cfg = binding(db, &host, now)?.ok_or(Error::Denied)?;
    if !has(db, &e.room, &who.device, &host)?
        || cfg.workspace != d.workspace
        || cfg.generation != d.generation
        || !cfg.accepts_tasks
    {
        return Err(Error::Denied);
    }
    if routing::queue_full(db, &host, now)?
        || db.query_row(
            "SELECT count(*)>=6 FROM task_requests WHERE owner=?1
        AND parent IS NULL AND created_ms>?2",
            params![who.device, now - 60_000],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err(Error::Rate);
    }
    Ok(host)
}

impl Hub {
    pub fn task(&self, token: &str, input: &Submission) -> Result<Card> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        let who = principal(&tx, token)?;
        let e = input.envelope.open(&who.public)?;
        let grant = membership(&tx, &e.room, &who.device)?;
        let now = now_ms();
        let id = task_key(&e.room, &e.event_id);
        let old: Option<String> = tx
            .query_row("SELECT body FROM task_requests WHERE id=?1", [&id], |r| {
                r.get(0)
            })
            .optional()?;
        if let Some(body) = old {
            if e.epoch != grant.epoch || input.envelope.body != body {
                return Err(Error::Conflict);
            }
            let (s, state) = execution::slot(&tx, &id)?;
            return execution::card(&tx, s, state, now);
        }
        let host = validate(&tx, &who, &grant, &e, now)?;
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE room=?1 AND event_id=?2)",
            params![e.room, e.event_id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::Conflict);
        }
        routing::consume(
            &tx,
            &e,
            &input.envelope.body,
            input.live.as_deref().ok_or(Error::Denied)?,
            now,
        )?;
        let d = e.delegation.ok_or(Error::Invalid)?;
        tx.execute("INSERT INTO offers(id,room,message,sender,target,host,role,task,workspace,generation,epoch,created_ms,expires_ms)
            VALUES(?1,?2,?3,?4,?5,?6,'task',?7,?8,?9,?10,?11,?12)",
            params![id,e.room,e.event_id,e.device,e.recipients[0],host,d.task,d.workspace,d.generation,e.epoch,now,d.expires_ms])?;
        tx.execute("INSERT INTO task_requests(id,room,root,parent,owner,depth,task,message,body,signature,challenge,created_ms)
            VALUES(?1,?2,?3,NULL,?4,0,?5,?6,?7,?8,?9,?10)",
            params![id,e.room,d.root,e.device,d.task,e.event_id,input.envelope.body,input.envelope.signature,nonce()?,now])?;
        let (slot, state) = execution::slot(&tx, &id)?;
        let view = execution::card(&tx, slot, state, now)?;
        tx.commit()?;
        Ok(view)
    }

    pub fn approve(&self, token: &str, input: &Attestation) -> Result<()> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        let who = principal(&tx, token)?;
        let choice: Approval = input.read(&who.device, &who.public)?;
        let now = now_ms();
        let (slot, state) = execution::slot(&tx, &choice.challenge.id)?;
        if slot.role != Role::Task
            || who.device != slot.host
            || state != State::WaitingApproval
            || now >= slot.expires_ms
            || !execution::authorized(&tx, &slot, now)?
            || execution::pending_cancel(&tx, &slot.id)?
        {
            return Err(Error::Denied);
        }
        let (report, _) = execution::previous(&tx, &slot.id)?.ok_or(Error::Missing)?;
        let work = execution::original(&tx, slot)?;
        if work.challenge(&report)? != choice.challenge {
            return Err(Error::Denied);
        }
        if tx.execute(
            "INSERT OR IGNORE INTO approvals VALUES(?1,?2,?3,?4,?5)",
            params![report.id, choice.allow, input.body, input.signature, now],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        tx.commit()?;
        Ok(())
    }

    pub fn cancel(&self, token: &str, input: &Attestation) -> Result<Card> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        let who = principal(&tx, token)?;
        let request: Cancel = input.read(&who.device, &who.public)?;
        let now = now_ms();
        let (s, state) = execution::slot(&tx, &request.id)?;
        let grant = membership(&tx, &s.room, &who.device)?;
        if request.requester != who.device
            || (s.sender != who.device
                && (s.role != Role::Task || tree::owner(&tx, &s.id)? != who.device))
            || request.epoch != grant.epoch
            || request.room != s.room
            || !execution::can_check(&tx, &s, &grant)?
        {
            return Err(Error::Denied);
        }
        let last = execution::previous(&tx, &s.id)?;
        if request
            .run
            .as_ref()
            .is_some_and(|r| last.as_ref().map(|v| &v.0.run) != Some(r))
        {
            return Err(Error::Conflict);
        }
        if !state.terminal() {
            if s.role == Role::Task {
                tree::cancel_descendants(&tx, &s, now)?;
            }
            tx.execute(
                "INSERT OR IGNORE INTO cancellations VALUES(?1,?2)",
                params![s.id, now],
            )?;
        }
        let view = execution::card(&tx, s, state, now)?;
        tx.commit()?;
        Ok(view)
    }
}

pub(super) fn original(db: &Connection, slot: Slot) -> Result<Work> {
    let (body, signature, public, challenge_nonce) = db.query_row(
        "SELECT body,signature,public,challenge FROM task_requests t
        JOIN devices d ON d.device=?2 WHERE t.id=?1",
        params![slot.id, slot.sender],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    Ok(Work {
        slot,
        envelope: Envelope { body, signature },
        public,
        challenge_nonce,
        sources: vec![],
    })
}

fn usage(db: &Connection, room: &str, root: &str) -> Result<(i64, i64)> {
    Ok(db.query_row(
        "SELECT count(*),coalesce(sum(coalesce(actual,reserved)),0)
        FROM reservations JOIN task_requests USING(id) WHERE room=?1 AND root=?2",
        params![room, root],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

pub(super) fn view(db: &Connection, s: &Slot) -> Result<TaskView> {
    let work = original(db, s.clone())?;
    let e = work.envelope.open(&work.public)?;
    let d = e.delegation.ok_or(Error::Invalid)?;
    let (calls, charged) = usage(db, &s.room, &d.root)?;
    let approved = db
        .query_row("SELECT allowed FROM approvals WHERE id=?1", [&s.id], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(TaskView {
        assistants: d.assistants,
        owner: tree::owner(db, &s.id)?,
        goal: e.text,
        deliverable: d.deliverable,
        root: d.root,
        parent: d.parent,
        calls,
        charged,
        approved,
        expires_ms: s.expires_ms,
    })
}

pub(super) fn account(db: &Connection, s: &Slot, prior: State, r: &Report, now: i64) -> Result<()> {
    if r.state.terminal() {
        tree::finish(db, s, r.state)?
    }
    if r.state == State::Running && prior != State::Running {
        tree::concurrency(db, s)?;
        let approved = db
            .query_row("SELECT allowed FROM approvals WHERE id=?1", [&s.id], |r| {
                r.get::<_, bool>(0)
            })
            .optional()?;
        if prior != State::WaitingApproval || now >= s.expires_ms || approved != Some(true) {
            return Err(Error::Denied);
        }
        let root: String =
            db.query_row("SELECT root FROM task_requests WHERE id=?1", [&s.id], |r| {
                r.get(0)
            })?;
        let (calls, tokens) = usage(db, &s.room, &root)?;
        if calls >= CALL_LIMIT || tokens + RESERVE > TOKEN_LIMIT {
            return Err(Error::Rate);
        }
        db.execute(
            "INSERT INTO reservations VALUES(?1,?2,NULL,?3)",
            params![s.id, RESERVE, now],
        )?;
    }
    if let Some(usage) = r.usage {
        let spent = i64::from(usage.input) + i64::from(usage.output);
        if spent > 0 {
            db.execute(
                "UPDATE reservations SET actual=?2 WHERE id=?1 AND actual IS NULL",
                params![s.id, spent],
            )?;
        }
    }
    Ok(())
}
