use super::*;
use crate::dispatch::{task_key, Cancel, Card, Intent, Mode, StatusQuery, TASK_MS};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskDraft {
    #[serde(default)]
    pub assistants: Vec<Assistant>,
    pub event_id: String,
    pub room: String,
    pub epoch: i64,
    pub target: String,
    pub workspace: String,
    pub generation: i64,
    pub goal: String,
    pub deliverable: String,
    pub confirmed: bool,
}

impl Terminal {
    fn prepare_task(&self, data: &TaskDraft) -> Result<Option<Envelope>> {
        let local = self.lock()?;
        let (cache, room, me) = local.room(&data.room)?;
        if !data.confirmed
            || local.status != "online"
            || room.epoch != data.epoch
            || room.policy == Mode::Paused
            || me.role == "agent"
        {
            return Err(Error::Denied);
        }
        // 在占用原号前核对全部执行端。缓存只能提前排除无效计划，Hub 仍须独立复核。
        for (actor, generation) in std::iter::once((&data.target, data.generation))
            .chain(data.assistants.iter().map(|a| (&a.agent, a.generation)))
        {
            if !room
                .permissions
                .iter()
                .any(|p| p.requester == me.device && &p.agent == actor)
            {
                return Err(Error::Denied);
            }
            let host = cache
                .contacts
                .iter()
                .find(|p| &p.actor == actor)
                .and_then(|p| p.host.as_ref())
                .ok_or(Error::Missing)?;
            if !host.accepts_tasks
                || host.workspace != data.workspace
                || host.generation != generation
            {
                return Err(Error::Stale);
            }
        }
        let now = now_ms();
        let mut event = Event {
            version: 1,
            event_id: data.event_id.clone(),
            room: data.room.clone(),
            device: self.key.device(),
            author: cache.state.actor.clone(),
            author_seq: 1,
            epoch: room.epoch,
            kind: Kind::TaskRequest,
            recipients: vec![data.target.clone()],
            reply_to: None,
            text: data.goal.clone(),
            created_ms: now,
            delegation: Some(Delegation {
                assistants: data.assistants.clone(),
                root: data.event_id.clone(),
                parent: None,
                task: data.event_id.clone(),
                workspace: data.workspace.clone(),
                generation: data.generation,
                // 留出小量设备时钟偏差。Hub 始终按自己的有效窗口复核。
                expires_ms: now + TASK_MS - 15_000,
                deliverable: data.deliverable.clone(),
            }),
        };
        event.validate()?;
        crate::dispatch::prompt(&event)?;
        let hash = digest(serde_json::to_vec(data)?);
        let Some(seq) = local
            .view
            .register_task(&data.room, &data.event_id, &hash, me.floor)?
        else {
            return Ok(None);
        };
        event.author_seq = seq;
        Ok(Some(self.key.seal(&event)?))
    }

    pub(super) async fn task(&self, data: TaskDraft) -> anyhow::Result<Value> {
        let _guard = self.network.lock().await;
        if let Some(envelope) = self.prepare_task(&data)? {
            let intent: Intent = self.client.call("intent", &envelope).await?;
            let request = Submission {
                envelope,
                live: Some(intent.ticket),
            };
            let receipt: Card = self.client.call("tasks", &request).await?;
            self.confirm_request(&data.room, &data.event_id, &receipt)?;
            return Ok(serde_json::to_value(receipt)?);
        }
        let mut results = self.lookup_task(data.room, data.event_id).await?;
        Ok(serde_json::to_value(results.pop().ok_or(Error::Missing)?)?)
    }

    fn confirm_request(&self, room: &str, event_id: &str, receipt: &Card) -> Result<()> {
        let slot = &receipt.slot;
        if slot.room != room
            || slot.message != event_id
            || slot.id != task_key(room, event_id)
            || slot.sender != self.key.device()
            || slot.role != crate::dispatch::Role::Task
        {
            return Err(Error::Denied);
        }
        let local = self.lock()?;
        local.room(room)?;
        local.view.clear_task_hint(room, event_id)
    }
    pub(super) async fn lookup_task(
        &self,
        room: String,
        event_id: String,
    ) -> anyhow::Result<Vec<Card>> {
        self.lock()?.room(&room)?;
        let query = StatusQuery {
            id: Some(task_key(&room, &event_id)),
            room: room.clone(),
        };
        let cards: Vec<Card> = self.client.call("status", &query).await?;
        match cards.as_slice() {
            [] => {}
            [card] => self.confirm_request(&room, &event_id, card)?,
            _ => return Err(Error::Conflict.into()),
        }
        Ok(cards)
    }
    pub(super) async fn status(&self, data: StatusQuery) -> anyhow::Result<Value> {
        self.lock()?.room(&data.room)?;
        Ok(serde_json::to_value(
            self.client.call::<_, Vec<Card>>("status", &data).await?,
        )?)
    }

    pub(super) async fn cancel(
        &self,
        room: String,
        id: String,
        run: Option<String>,
    ) -> anyhow::Result<Value> {
        let epoch = self.lock()?.room(&room)?.1.epoch;
        let proof = self.key.attest(&Cancel {
            id,
            room,
            epoch,
            requester: self.key.device(),
            run,
        })?;
        Ok(serde_json::to_value(
            self.client.call::<_, Card>("cancel", &proof).await?,
        )?)
    }
}
