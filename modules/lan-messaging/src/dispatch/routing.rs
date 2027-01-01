use super::*;

#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    Silent(&'static str),
    Reply(Vec<String>),
}

/// 上游完成身份、签名、成员与有效期核验。策略不读正文。
pub trait AgentDispatcher {
    fn decide(&self, e: &Event) -> Route;
}
pub struct Deterministic<'a> {
    pub human: bool,
    pub live: bool,
    pub direct: bool,
    pub dm_agent: Option<&'a str>,
    pub mode: Mode,
}

impl AgentDispatcher for Deterministic<'_> {
    fn decide(&self, e: &Event) -> Route {
        use Route::*;
        if !self.human {
            return Silent("non_human");
        }
        match e.kind {
            Kind::Notice => return Silent("notice"),
            Kind::Normal if !self.direct => return Silent("not_mentioned"),
            Kind::Normal if self.dm_agent.is_none() => return Silent("human_only"),
            Kind::Normal | Kind::Mention | Kind::AskGroup | Kind::AskSummary => {}
            _ => return Silent("state_only"),
        }
        if !self.live {
            return Silent("history");
        }
        if self.mode == Mode::Paused {
            return Silent("paused");
        }
        match e.kind {
            Kind::Normal => Reply(vec![self.dm_agent.unwrap_or_default().to_owned()]),
            Kind::Mention if e.recipients.len() == 1 => Reply(e.recipients.clone()),
            Kind::AskGroup | Kind::AskSummary
                if !self.direct
                    && self.mode == Mode::AskGroup
                    && (1..=3).contains(&e.recipients.len()) =>
            {
                Reply(e.recipients.clone())
            }
            Kind::AskGroup | Kind::AskSummary => Silent("not_enabled"),
            _ => Silent("target_missing"),
        }
    }
}

impl Hub {
    pub fn intent(&self, token: &str, envelope: &Envelope) -> Result<Intent> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        let who = principal(&tx, token)?;
        let e = envelope.open(&who.public)?;
        let grant = membership(&tx, &e.room, &who.device)?;
        let now = now_ms();
        if !(now - 60_000..=now + 60_000).contains(&e.created_ms) {
            return Err(Error::Stale);
        }
        if e.kind == Kind::TaskRequest {
            tasks::validate(&tx, &who, &grant, &e, now)?;
        } else {
            if !matches!(
                e.kind,
                Kind::Normal | Kind::Mention | Kind::AskGroup | Kind::AskSummary
            ) {
                return Err(Error::Denied);
            }
            crate::hub::authorize_message(&tx, &who, &grant, &e)?;
        }
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE room=?1 AND event_id=?2 UNION ALL SELECT 1 FROM task_requests WHERE room=?1 AND message=?2)",
            params![e.room, e.event_id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::Conflict);
        }
        let intent = issue(&tx, &who, envelope, now)?;
        tx.commit()?;
        Ok(intent)
    }
}

pub(super) fn issue(
    db: &Connection,
    who: &Access,
    envelope: &Envelope,
    now: i64,
) -> Result<Intent> {
    db.execute(
        "DELETE FROM intents WHERE expires_ms<=?1 OR expires_ms>?2",
        params![now, now + TICKET_MS],
    )?;
    let count: i64 = db.query_row(
        "SELECT count(*) FROM intents WHERE device=?1",
        [&who.device],
        |r| r.get(0),
    )?;
    if count >= 8 {
        return Err(Error::Rate);
    }
    let ticket = nonce()?;
    let expires_ms = now + TICKET_MS;
    db.execute("INSERT INTO intents VALUES(?1,?2,?3,?4)
        ON CONFLICT(device,body_hash) DO UPDATE SET ticket=excluded.ticket,expires_ms=excluded.expires_ms",
        params![digest(&ticket),who.device,digest(&envelope.body),expires_ms])?;
    Ok(Intent { ticket, expires_ms })
}

pub(super) fn consume(
    db: &Connection,
    e: &Event,
    body: &str,
    ticket: &str,
    now: i64,
) -> Result<()> {
    if ticket.len() != 43
        || db.execute(
            "DELETE FROM intents WHERE ticket=?1 AND device=?2
       AND body_hash=?3 AND expires_ms>?4 AND expires_ms<=?5",
            params![digest(ticket), e.device, digest(body), now, now + TICKET_MS],
        )? != 1
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

struct Target {
    actor: String,
    device: String,
    config: Host,
}

fn resolve(db: &Connection, e: &Event, actor: &str, now: i64) -> Result<Option<Target>> {
    let device: Option<String> = db
        .query_row(
            "SELECT device FROM members JOIN devices USING(device)
        WHERE room=?1 AND enabled=1 AND actor=?2 AND role='agent'",
            params![e.room, actor],
            |r| r.get(0),
        )
        .optional()?;
    let Some(device) = device else {
        return Ok(None);
    };
    let config = binding::binding(db, &device, now)?.ok_or(Error::Denied)?;
    Ok(Some(Target {
        actor: actor.to_string(),
        device,
        config,
    }))
}
pub(super) fn queue_full(db: &Connection, device: &str, now: i64) -> Result<bool> {
    Ok(db.query_row("SELECT count(*)>=?3 FROM offers WHERE host=?1 AND state IN ('offered','accepted','waiting_approval','ready') AND expires_ms>?2",
        params![device,now,MAX_QUEUE],|r|r.get(0))?)
}

fn plan(
    db: &Connection,
    e: &Event,
    grant: &Grant,
    live: bool,
    now: i64,
) -> Result<(&'static str, Vec<Target>)> {
    let dm: Option<String> = if grant.direct && e.kind == Kind::Normal {
        db.query_row(
            "SELECT actor FROM members JOIN devices USING(device)
            WHERE room=?1 AND role='agent' AND enabled=1",
            [&e.room],
            |r| r.get(0),
        )
        .optional()?
    } else {
        None
    };
    let router = Deterministic {
        human: grant.role != "agent",
        direct: grant.direct,
        dm_agent: dm.as_deref(),
        live,
        mode: policy(db, &e.room)?,
    };
    let actors = match router.decide(e) {
        Route::Silent(reason) => return Ok((reason, vec![])),
        Route::Reply(targets) => targets,
    };
    if let Some(reason) = quote::refusal(db, e)? {
        return Ok((reason, vec![]));
    }
    let mut resolved = Vec::new();
    for actor in actors {
        let Some(target) = resolve(db, e, &actor, now)? else {
            return Ok(("target_missing", vec![]));
        };
        if !target.config.online {
            return Ok(("unavailable", vec![]));
        }
        if queue_full(db, &target.device, now)? {
            return Ok(("busy", vec![]));
        }
        resolved.push(target)
    }
    Ok(("offered", resolved))
}

pub(crate) fn record(
    db: &Connection,
    e: &Event,
    grant: &Grant,
    input: &crate::api::Submission,
    position: i64,
    now: i64,
) -> Result<()> {
    if let Some(ticket) = &input.live {
        consume(db, e, &input.envelope.body, ticket, now)?;
    }
    let (reason, targets) = plan(db, e, grant, input.live.is_some(), now)?;
    let names = targets
        .iter()
        .map(|target| &target.actor)
        .collect::<Vec<_>>();
    db.execute(
        "INSERT INTO decisions VALUES(?1,?2,?3)",
        params![position, reason, serde_json::to_string(&names)?],
    )?;
    for (index, t) in targets.into_iter().enumerate() {
        let id = nonce()?;
        db.execute("INSERT INTO offers(id,room,message,sender,target,host,role,workspace,generation,epoch,created_ms,expires_ms)
            VALUES(?1,?2,?3,?4,?5,?6,'reply',?7,?8,?9,?10,?11)",
            params![id,e.room,e.event_id,e.device,t.actor,t.device,t.config.workspace,t.config.generation,e.epoch,now,now+OFFER_MS])?;
        if index == 0 && e.kind == Kind::AskSummary {
            summary::schedule(db, &id, now)?;
        }
    }
    Ok(())
}
