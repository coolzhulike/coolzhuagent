//! 只接受真人签名名单内、由已审批父运行形成的固定子请求。
use super::*;

pub fn child(parent: &Event, worker: &str, device: &str, target: &str) -> Result<Event> {
    let p = parent.delegation.as_ref().ok_or(Error::Denied)?;
    if parent.kind != Kind::TaskRequest || parent.recipients != [worker] {
        return Err(Error::Denied);
    }
    let (index, selected) = p
        .assistants
        .iter()
        .enumerate()
        .find(|(_, a)| a.agent == target && a.via.is_none())
        .ok_or(Error::Denied)?;
    let assistants = p
        .assistants
        .iter()
        .filter(|a| a.via.as_deref() == Some(target))
        .map(|a| Assistant {
            agent: a.agent.clone(),
            generation: a.generation,
            via: None,
        })
        .collect();
    let task = digest(serde_json::to_vec(&(
        "child-v1",
        &parent.room,
        &p.root,
        &p.task,
        target,
    ))?);
    let e = Event {
        version: 1,
        event_id: task.clone(),
        room: parent.room.clone(),
        device: device.into(),
        author: worker.into(),
        author_seq: index as i64 + 1,
        epoch: parent.epoch,
        kind: Kind::TaskRequest,
        recipients: vec![target.into()],
        reply_to: None,
        text: parent.text.clone(),
        created_ms: parent.created_ms,
        delegation: Some(Delegation {
            root: p.root.clone(),
            parent: Some(p.task.clone()),
            task,
            workspace: p.workspace.clone(),
            generation: selected.generation,
            expires_ms: p.expires_ms,
            deliverable: p.deliverable.clone(),
            assistants,
        }),
    };
    e.validate()?;
    Ok(e)
}

pub(super) fn owner(db: &Connection, id: &str) -> Result<String> {
    Ok(
        db.query_row("SELECT owner FROM task_requests WHERE id=?1", [id], |r| {
            r.get(0)
        })?,
    )
}
pub(super) fn check_plan(db: &Connection, e: &Event, owner: &str, now: i64) -> Result<()> {
    let d = e.delegation.as_ref().ok_or(Error::Invalid)?;
    if !d.assistants.is_empty() && prompt(e)?.len() > 2048 {
        return Err(Error::Invalid);
    }
    for a in &d.assistants {
        let device = host_for(db, &e.room, &a.agent)?;
        let cfg = binding(db, &device, now)?.ok_or(Error::Denied)?;
        if !has(db, &e.room, owner, &device)?
            || !cfg.accepts_tasks
            || cfg.generation != a.generation
            || cfg.workspace != d.workspace
            || device == e.device
            || routing::queue_full(db, &device, now)?
        {
            return Err(Error::Denied);
        }
    }
    Ok(())
}

pub(super) fn active(db: &Connection, s: &Slot, now: i64) -> Result<bool> {
    let user = owner(db, &s.id)?;
    if !has(db, &s.room, &user, &s.host)? {
        return Ok(false);
    }
    let mut current = s.id.clone();
    for depth in 0..=2 {
        let parent: Option<String> = db.query_row(
            "SELECT parent FROM task_requests WHERE id=?1",
            [&current],
            |r| r.get(0),
        )?;
        let Some(parent) = parent else {
            return Ok(true);
        };
        if depth == 2 {
            return Ok(false);
        }
        current = task_key(&s.room, &parent);
        let (p, state) = execution::slot(db, &current)?;
        let Some(cfg) = binding(db, &p.host, now)? else {
            return Ok(false);
        };
        if !cfg.accepts_tasks
            || state != State::Running
            || p.epoch != s.epoch
            || p.workspace != s.workspace
            || p.generation != cfg.generation
            || p.deadline() <= now
            || !has(db, &s.room, &user, &p.host)?
        {
            return Ok(false);
        }
    }
    Ok(false)
}

pub(super) fn concurrency(db: &Connection, s: &Slot) -> Result<()> {
    let (root, depth): (String, i64) = db.query_row(
        "SELECT root,depth FROM task_requests WHERE id=?1",
        [&s.id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if depth > 0
        && db.query_row(
            "SELECT count(*)>=2 FROM task_requests t JOIN offers o USING(id)
        WHERE t.room=?1 AND t.root=?2 AND t.depth>0 AND o.state='running'",
            params![s.room, root],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err(Error::Rate);
    }
    Ok(())
}

pub(super) fn cancel_descendants(db: &Connection, s: &Slot, now: i64) -> Result<()> {
    db.execute(
        "WITH RECURSIVE branch(task) AS
        (SELECT task FROM task_requests WHERE id=?1 UNION SELECT t.task FROM task_requests t
            JOIN branch b ON t.parent=b.task WHERE t.room=?2)
        INSERT OR IGNORE INTO cancellations(id,requested_ms)
            SELECT id,?3 FROM task_requests WHERE room=?2 AND task IN branch",
        params![s.id, s.room, now],
    )?;
    Ok(())
}

pub(super) fn finish(db: &Connection, s: &Slot, state: State) -> Result<()> {
    if !matches!(state, State::Succeeded | State::Cancelled | State::Failed) {
        return Ok(());
    }
    let (total, ok, stopped): (usize, usize, usize) = db.query_row(
        "SELECT count(*),count(*) FILTER(WHERE o.state='succeeded'),
        count(*) FILTER(WHERE o.state IN ('succeeded','failed','cancelled','expired','rejected'))
        FROM task_requests t JOIN offers o USING(id) WHERE t.room=?1 AND t.parent=?2",
        params![s.room, s.task],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    if stopped != total {
        return Err(Error::Denied);
    }
    if state == State::Succeeded {
        let work = original(db, s.clone())?;
        let e = work.envelope.open(&work.public)?;
        let expected = e
            .delegation
            .ok_or(Error::Missing)?
            .assistants
            .iter()
            .filter(|a| a.via.is_none())
            .count();
        if expected != ok {
            return Err(Error::Denied);
        }
    }
    Ok(())
}

impl Hub {
    pub fn child(&self, token: &str, input: &Envelope) -> Result<Card> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        let who = principal(&tx, token)?;
        let e = input.open(&who.public)?;
        if who.device != e.device || who.actor != e.author || e.kind != Kind::TaskRequest {
            return Err(Error::Denied);
        }
        let grant = membership(&tx, &e.room, &who.device)?;
        if grant.role != "agent" || grant.epoch != e.epoch {
            return Err(Error::Denied);
        }
        let d = e.delegation.as_ref().ok_or(Error::Denied)?;
        let parent = d.parent.as_ref().ok_or(Error::Denied)?;
        let parent_id = task_key(&e.room, parent);
        let (p, state) = execution::slot(&tx, &parent_id)?;
        let now = now_ms();
        if p.host != who.device || p.target != who.actor || p.role != Role::Task {
            return Err(Error::Denied);
        }
        let work = original(&tx, p.clone())?;
        let prior = work.envelope.open(&work.public)?;
        if child(&prior, &who.actor, &who.device, &e.recipients[0])? != e {
            return Err(Error::Conflict);
        }
        let id = task_key(&e.room, &e.event_id);
        if let Some(body) = tx
            .query_row("SELECT body FROM task_requests WHERE id=?1", [&id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
        {
            if body != input.body {
                return Err(Error::Conflict);
            }
            let (slot, state) = execution::slot(&tx, &id)?;
            return execution::card(&tx, slot, state, now);
        }
        let user = owner(&tx, &parent_id)?;
        if state != State::Running
            || !execution::authorized(&tx, &p, now)?
            || execution::pending_cancel(&tx, &parent_id)?
            || now >= d.expires_ms
            || !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM approvals JOIN reservations USING(id)
                WHERE id=?1 AND allowed=1)",
                [&p.id],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(Error::Denied);
        }
        let depth: i64 = tx.query_row(
            "SELECT depth+1 FROM task_requests WHERE id=?1",
            [&p.id],
            |r| r.get(0),
        )?;
        let target = &e.recipients[0];
        let host = host_for(&tx, &e.room, target)?;
        let cfg = binding(&tx, &host, now)?.ok_or(Error::Denied)?;
        if !has(&tx, &e.room, &user, &host)?
            || !cfg.accepts_tasks
            || cfg.generation != d.generation
            || cfg.workspace != d.workspace
            || depth > 2
        {
            return Err(Error::Denied);
        }
        if routing::queue_full(&tx, &host, now)?
            || tx.query_row(
                "SELECT count(*)>=5 OR count(*) FILTER(WHERE o.target=?3)>0
            FROM task_requests t JOIN offers o USING(id) WHERE t.room=?1 AND t.root=?2",
                params![e.room, d.root, target],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(Error::Rate);
        }
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE room=?1 AND event_id=?2)",
            params![e.room, d.task],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::Conflict);
        }
        tx.execute("INSERT INTO offers(id,room,message,sender,target,host,role,task,workspace,generation,epoch,created_ms,expires_ms)
           VALUES(?1,?2,?3,?4,?5,?6,'task',?3,?7,?8,?9,?10,?11)",
            params![id,e.room,d.task,who.device,target,host,d.workspace,d.generation,p.epoch,p.created_ms,d.expires_ms])?;
        tx.execute("INSERT INTO task_requests(id,room,root,parent,owner,depth,task,message,body,signature,challenge,created_ms)
           VALUES(?1,?2,?3,?4,?5,?6,?7,?7,?8,?9,?10,?11)",params![id,e.room,d.root,parent,user,depth,d.task,input.body,input.signature,nonce()?,now])?;
        let (s, state) = execution::slot(&tx, &id)?;
        let card = execution::card(&tx, s, state, now)?;
        tx.commit()?;
        Ok(card)
    }
}
