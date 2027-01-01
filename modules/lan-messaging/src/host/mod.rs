//! 本地、显式启用的文本宿主。网络消息不持有本机模型配置和执行命令。
mod children;
#[cfg(test)]
mod cost;
mod ledger;
mod model;
mod review;
pub use review::Review;

use crate::{
    api::Snapshot,
    dispatch::*,
    protocol::*,
    transport::{Client, Failure},
};
use ledger::{Entry, Ledger};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{Mutex, MutexGuard},
    time::Duration,
};
use tokio::{
    sync::watch,
    time::{Instant, MissedTickBehavior},
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub port: u16,
    pub model: String,
    pub workspace: String,
    pub generation: i64,
    pub accept_tasks: bool,
}
impl Config {
    fn heartbeat(&self) -> Heartbeat {
        Heartbeat {
            workspace: self.workspace.clone(),
            generation: self.generation,
            accept_tasks: self.accept_tasks,
            stop: false,
        }
    }
    fn validate(&self) -> Result<()> {
        if self.port < 1024
            || self.generation < 1
            || !id(&self.workspace)
            || self.workspace.len() > 48
            || self.model.is_empty()
            || self.model.len() > 96
            || !self
                .model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.:/".contains(&b))
        {
            return Err(Error::Invalid);
        }
        Ok(())
    }
}

pub struct Worker {
    ledger: Mutex<Ledger>,
    cycle: tokio::sync::Mutex<()>,
    key: std::sync::Arc<Identity>,
    actor: String,
    client: Client,
    config: Config,
}

impl Worker {
    pub async fn open(
        path: &Path,
        key: std::sync::Arc<Identity>,
        client: Client,
        config: Config,
    ) -> anyhow::Result<Self> {
        config.validate()?;
        let snap: Snapshot = client.call("state", &()).await?;
        if snap.device != key.device() {
            return Err(Error::Identity.into());
        }
        let ledger = Ledger::open(path, &key)?;
        let worker = Self {
            ledger: Mutex::new(ledger),
            cycle: Default::default(),
            actor: snap.actor,
            config,
            key,
            client,
        };
        worker.pulse(false).await?;
        Ok(worker)
    }

    fn local(&self) -> Result<MutexGuard<'_, Ledger>> {
        self.ledger.lock().map_err(|_| Error::Missing)
    }
    async fn pulse(&self, stop: bool) -> anyhow::Result<()> {
        let host: Host = self
            .client
            .call(
                "heartbeat",
                &Heartbeat {
                    stop,
                    ..self.config.heartbeat()
                },
            )
            .await?;
        anyhow::ensure!(
            host.generation == self.config.generation
                && host.workspace == self.config.workspace
                && (stop || host.online)
                && (!self.config.accept_tasks || host.tasks),
            "宿主授权已变化"
        );
        Ok(())
    }

    pub async fn stop(&self) -> anyhow::Result<()> {
        self.pulse(true).await
    }
    async fn deliver(&self, entry: &Entry) -> anyhow::Result<Card> {
        let receipt = self.local()?.proof(&entry.report.id)?;
        let ack: Card = self.client.call("runs", &receipt).await?;
        anyhow::ensure!(
            ack.slot == entry.work.slot
                && ack.seq == entry.report.seq
                && ack.run.as_deref() == Some(&entry.report.run)
                && ack.turn.as_deref() == Some(&entry.report.turn),
            "宿主收据不匹配"
        );
        self.local()?.sent(&ack.slot.id, ack.seq)?;
        Ok(ack)
    }
    async fn update(&self, entry: &mut Entry, state: State) -> anyhow::Result<Card> {
        entry.report.state = state;
        if !matches!(state, State::Running | State::Succeeded) {
            entry.report.text.clear();
            entry.report.answer = None;
        }
        self.local()?.save(entry, &self.key)?;
        self.deliver_checked(entry).await
    }

    async fn deliver_checked(&self, entry: &mut Entry) -> anyhow::Result<Card> {
        let initial = self.deliver(entry).await;
        // 刚刚检查完状态后仍可能有取消请求先于终态入库。仅在已收到终止证据后确认。
        if entry.report.state == State::Succeeded
            && entry.report.stopped
            && matches!(
                initial
                    .as_ref()
                    .err()
                    .and_then(|e| e.downcast_ref::<Failure>()),
                Some(Failure::Refused(403))
            )
            && self.state(&entry.work.slot).await? == State::CancelRequested
        {
            entry.report.state = State::Cancelled;
            entry.report.answer = None;
            entry.report.text.clear();
            self.local()?.save(entry, &self.key)?;
            return self.deliver(entry).await;
        }
        initial
    }
    async fn flush(&self) -> anyhow::Result<()> {
        let ids = self.local()?.pending()?;
        for id in ids {
            let mut entry = self.local()?.read(&id, &self.key)?;
            if !entry.report.state.terminal() {
                entry.report.state = if entry.report.started {
                    State::Unknown
                } else {
                    State::Rejected
                };
                entry.report.text.clear();
                self.local()?.save(&mut entry, &self.key)?;
            }
            if let Err(err) = self.deliver_checked(&mut entry).await {
                if matches!(
                    err.downcast_ref::<Failure>(),
                    Some(Failure::Refused(403 | 409 | 412 | 424))
                ) {
                    // 永久围栏或终态冲突只保留本机原记录，不改写 Hub、不阻塞其他运行。
                    self.local()?.sent(&id, entry.report.seq)?;
                } else {
                    return Err(err);
                }
            }
        }
        Ok(())
    }

    /// 每次只接纳一个新运行。并发调用不会共用可重复消费的本机执行权。
    pub async fn cycle(&self) -> anyhow::Result<bool> {
        let _exclusive = self.cycle.lock().await;
        self.pulse(false).await?;
        self.flush().await?;
        if self.drain_reviews().await? {
            return Ok(true);
        }
        let beat = self.config.heartbeat();
        let work: Vec<Work> = self.client.call("work", &beat).await?;
        for candidate in work {
            let e = candidate.verify(&self.key.device(), &self.actor, &beat)?;
            let now = now_ms();
            if now < candidate.slot.created_ms - 10_000 || now >= candidate.slot.expires_ms {
                continue;
            }
            let Some(mut entry) = self.local()?.admit(candidate, &self.key)? else {
                continue;
            };
            if self.state(&entry.work.slot).await? == State::CancelRequested {
                entry.report.stopped = true;
                self.update(&mut entry, State::Cancelled).await?;
                return Ok(true);
            }
            if self.deliver(&entry).await?.state != State::Accepted {
                return Ok(true);
            }
            if entry.work.slot.role == Role::Task {
                self.update(&mut entry, State::WaitingApproval).await?;
                return Ok(true);
            }
            let prompt = if entry.work.slot.role == Role::Summary {
                entry.work.summary_input(&e)?.0
            } else {
                entry.work.reply_input(&e)?
            };
            if prompt.len() > PROMPT_LIMIT {
                self.update(&mut entry, State::Rejected).await?;
                return Ok(true);
            }
            self.execute(&mut entry, prompt).await?;
            return Ok(true);
        }
        Ok(false)
    }

    async fn state(&self, slot: &Slot) -> anyhow::Result<State> {
        let request = StatusQuery {
            room: slot.room.clone(),
            id: Some(slot.id.clone()),
        };
        let rows: Vec<Card> = self.client.call("status", &request).await?;
        Ok(rows
            .into_iter()
            .find(|c| &c.slot == slot)
            .ok_or(Error::Missing)?
            .state)
    }

    async fn execute(&self, entry: &mut Entry, prompt: String) -> anyhow::Result<()> {
        let s = entry.work.slot.clone();
        let remaining = (s.deadline() - now_ms()).clamp(0, 600_000);
        let deadline = Instant::now() + Duration::from_millis(remaining as u64);
        entry.report.started = true;
        let claim = self.update(entry, State::Running).await;
        match claim {
            Ok(card) if card.state == State::Running && Instant::now() < deadline => {}
            Err(ref err)
                if matches!(
                    err.downcast_ref::<Failure>(),
                    Some(Failure::Refused(403 | 429))
                ) =>
            {
                // 明确拒绝，未消费执行权。断连或不确定时不可据此宣称未开始。
                entry.report.started = false;
                entry.report.stopped = true;
                let state = match self.state(&s).await? {
                    State::CancelRequested => State::Cancelled,
                    State::Expired => State::Expired,
                    _ => State::Rejected,
                };
                self.update(entry, state).await?;
                return Ok(());
            }
            _ => {
                self.update(entry, State::Unknown).await?;
                return Ok(());
            }
        }
        let prompt = if s.role == Role::Task {
            match self
                .gather(entry, prompt, deadline)
                .await
                .unwrap_or(children::Gather::Ended(State::Unknown))
            {
                children::Gather::Ready(text) => text,
                children::Gather::Ended(state) => {
                    entry.report.stopped = state != State::Unknown;
                    self.update(entry, state).await?;
                    return Ok(());
                }
            }
        } else {
            prompt
        };
        let deadline = deadline.min(Instant::now() + Duration::from_millis(RUN_MS as u64));
        let (send, changes) = watch::channel(String::new());
        let mut timer = tokio::time::interval(Duration::from_millis(700));
        timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
        timer.tick().await;
        let infer = model::infer(&self.config, prompt, send);
        tokio::pin!(infer);
        let mut cancel = false;
        let end = loop {
            tokio::select! {
                biased;
                _=tokio::time::sleep_until(deadline)=>break model::End::Unknown,
                outcome=&mut infer=>break outcome,
                _=timer.tick()=>{
                    if self.pulse(false).await.is_err(){break model::End::Unknown}
                    match self.state(&s).await{
                        Ok(State::Running)=>{},
                        Ok(State::CancelRequested)=>cancel=true,
                        _=>break model::End::Unknown,
                    }
                    let latest=changes.borrow().clone();
                    if !cancel && entry.report.text!=latest{
                        entry.report.text=latest;
                        if self.update(entry,State::Running).await.is_err(){break model::End::Unknown}
                    }
                }
            }
        };
        match end {
            model::End::Unknown => {
                self.update(entry, State::Unknown).await?;
            }
            model::End::Failed(usage) => {
                entry.report.stopped = true;
                entry.report.usage = usage;
                self.update(
                    entry,
                    if cancel {
                        State::Cancelled
                    } else {
                        State::Failed
                    },
                )
                .await?;
            }
            model::End::Complete(text, usage) => {
                entry.report.stopped = true;
                entry.report.usage = usage;
                // 收到模型终止帧后再检查取消。结果与同一条签名回复一并持久化。
                let state = self.state(&s).await;
                if cancel || matches!(state, Ok(State::CancelRequested)) {
                    self.update(entry, State::Cancelled).await?;
                } else if Instant::now() < deadline
                    && (matches!(state, Ok(State::Running))
                        || matches!(
                            state
                                .as_ref()
                                .err()
                                .and_then(|e| e.downcast_ref::<Failure>()),
                            Some(Failure::Unknown)
                        ))
                {
                    // 最终帧已确认，网络中断时保留同一张签名收据。Hub 仍会检查权限和取消。
                    let text = if s.role == Role::Summary {
                        let e = entry.work.envelope.open(&entry.work.public)?;
                        let label = entry.work.summary_input(&e)?.1;
                        let limit =
                            text.floor_char_boundary(text.len().min(TEXT_LIMIT - label.len()));
                        label + &text[..limit]
                    } else {
                        text
                    };
                    if s.role != Role::Task {
                        let answer = Event {
                            version: 1,
                            event_id: nonce()?,
                            room: s.room,
                            device: self.key.device(),
                            author: self.actor.clone(),
                            author_seq: entry.serial,
                            epoch: s.epoch,
                            kind: Kind::Answer,
                            recipients: vec![],
                            reply_to: Some(s.message),
                            text: text.clone(),
                            created_ms: now_ms(),
                            delegation: None,
                        };
                        entry.report.answer = Some(self.key.seal(&answer)?);
                    }
                    entry.report.text = text;
                    self.update(entry, State::Succeeded).await?;
                } else {
                    self.update(entry, State::Unknown).await?;
                }
            }
        }
        Ok(())
    }
}
