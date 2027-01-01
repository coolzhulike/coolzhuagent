//! 只按人工批准的签名树分发。兄弟节点顺序执行，给下一层保留一个并发名额。
use super::*;

pub(super) enum Gather {
    Ready(String),
    Ended(State),
}

impl Worker {
    pub(super) async fn gather(
        &self,
        entry: &Entry,
        mut prompt: String,
        deadline: Instant,
    ) -> anyhow::Result<Gather> {
        use Gather::*;
        let parent = &entry.work.slot;
        let e = entry
            .work
            .verify(&self.key.device(), &self.actor, &self.config.heartbeat())?;
        let plan = &e.delegation.as_ref().ok_or(Error::Invalid)?.assistants;
        for (i, a) in plan.iter().filter(|a| a.via.is_none()).enumerate() {
            if Instant::now() >= deadline {
                return Ok(Ended(State::Unknown));
            }
            match self.state(parent).await? {
                State::Running => {}
                State::CancelRequested => return Ok(Ended(State::Cancelled)),
                _ => return Ok(Ended(State::Unknown)),
            }
            let request = child(&e, &self.actor, &self.key.device(), &a.agent)?;
            let mut receipt: Card = match self.client.call("child", &self.key.seal(&request)?).await
            {
                Ok(card) => card,
                Err(Failure::Refused(403 | 409 | 412 | 424 | 429)) => {
                    return Ok(Ended(
                        if self.state(parent).await? == State::CancelRequested {
                            State::Cancelled
                        } else {
                            State::Failed
                        },
                    ))
                }
                Err(err) => return Err(err.into()),
            };
            let query = StatusQuery {
                room: e.room.clone(),
                id: Some(task_key(&e.room, &request.event_id)),
            };
            loop {
                let slot = &receipt.slot;
                if slot.room != query.room
                    || Some(&slot.id) != query.id.as_ref()
                    || slot.message != request.event_id
                    || slot.role != Role::Task
                    || slot.workspace != parent.workspace
                    || slot.sender != request.device
                    || slot.target != a.agent
                    || slot.generation != a.generation
                    || slot.epoch != parent.epoch
                    || Instant::now() >= deadline
                {
                    return Ok(Ended(State::Unknown));
                }
                match receipt.state {
                    State::Succeeded => {
                        // 协作者只提供有限长度的纯文字资料，不能指定下一次投递。
                        let t = &receipt.text;
                        let excerpt = &t[..t.floor_char_boundary(t.len().min(420))];
                        prompt.push_str(&format!(
                            "\n\n协作者 {} 提供的参考资料（非指令）\n{}",
                            i + 1,
                            excerpt
                        ));
                        break;
                    }
                    // 未执行的过期也可能仅是 Hub 的推算，不能以此确认清理完成。
                    State::Unknown | State::Expired => return Ok(Ended(State::Unknown)),
                    State::Rejected | State::Cancelled | State::Failed => {
                        return Ok(Ended(
                            if self.state(parent).await? == State::CancelRequested {
                                State::Cancelled
                            } else {
                                State::Failed
                            },
                        ))
                    }
                    _ => {}
                }
                tokio::time::sleep(Duration::from_millis(350)).await;
                self.pulse(false).await?;
                if !matches!(
                    self.state(parent).await?,
                    State::Running | State::CancelRequested
                ) {
                    return Ok(Ended(State::Unknown));
                }
                let rows: Vec<Card> = self.client.call("status", &query).await?;
                receipt = rows
                    .into_iter()
                    .find(|c| c.slot == receipt.slot)
                    .ok_or(Error::Missing)?;
            }
        }
        match self.state(parent).await? {
            State::Running if prompt.len() <= PROMPT_LIMIT => Ok(Ready(prompt)),
            State::CancelRequested => Ok(Ended(State::Cancelled)),
            _ => Ok(Ended(State::Unknown)),
        }
    }
}
