use super::*;

#[derive(Serialize, Clone)]
pub struct Review {
    pub assistants: Vec<Assistant>,
    pub challenge: Challenge,
    pub goal: String,
    pub deliverable: String,
    pub actor: String,
}

impl Worker {
    /// 只能从执行机器的面板调用。签名从不返回申请端。
    pub async fn reviews(&self) -> anyhow::Result<Vec<Review>> {
        let waiting = self.local()?.waiting(&self.key)?;
        let mut reviews = Vec::new();
        for entry in waiting {
            if self.local()?.choice(&entry.report.id)?.is_some() {
                continue;
            }
            if !matches!(
                self.state(&entry.work.slot).await,
                Ok(State::WaitingApproval)
            ) {
                continue;
            }
            let event =
                entry
                    .work
                    .verify(&self.key.device(), &self.actor, &self.config.heartbeat())?;
            let d = event.delegation.ok_or(Error::Invalid)?;
            reviews.push(Review {
                assistants: d.assistants,
                challenge: entry.work.challenge(&entry.report)?,
                goal: event.text,
                deliverable: d.deliverable,
                actor: event.author,
            });
        }
        Ok(reviews)
    }

    pub async fn decide(&self, approval: &Approval) -> anyhow::Result<()> {
        let entry = self.local()?.read(&approval.challenge.id, &self.key)?;
        if self.state(&entry.work.slot).await? != State::WaitingApproval {
            return Err(Error::Denied.into());
        }
        self.local()?.choose(approval, &self.key)?;
        Ok(())
    }

    pub(super) async fn drain_reviews(&self) -> anyhow::Result<bool> {
        let items = self.local()?.waiting(&self.key)?;
        for mut entry in items {
            let slot = &entry.work.slot;
            match self.state(slot).await {
                Ok(State::CancelRequested) => {
                    entry.report.stopped = true;
                    self.update(&mut entry, State::Cancelled).await?;
                    return Ok(true);
                }
                Ok(State::WaitingApproval) => {}
                Ok(State::Expired) => {
                    self.update(&mut entry, State::Expired).await?;
                    return Ok(true);
                }
                Err(err) if matches!(err.downcast_ref::<Failure>(), Some(Failure::Unknown)) => {
                    return Err(err)
                }
                _ => {
                    // 成员或工作区已变化。终止本机等待。失去查证资格后不得索取旧任务的详情。
                    if let Err(e) = self.update(&mut entry, State::Rejected).await {
                        if !matches!(
                            e.downcast_ref::<Failure>(),
                            Some(Failure::Refused(403 | 412 | 424))
                        ) {
                            return Err(e);
                        }
                        self.local()?.sent(&entry.report.id, entry.report.seq)?;
                    }
                    return Ok(true);
                }
            }
            let Some(proof) = self.local()?.choice(&slot.id)? else {
                continue;
            };
            let approval: Approval = proof.read(&self.key.device(), &self.key.public())?;
            if entry.work.challenge(&entry.report)? != approval.challenge {
                return Err(Error::Conflict.into());
            }
            // 决定送达结果不明时失败关闭，不能对一次批准生成两次运行。
            let result = self.client.call::<_, ()>("approval", &proof).await;
            if !approval.allow || result.is_err() {
                self.update(&mut entry, State::Rejected).await?;
                return Ok(true);
            }
            let event =
                entry
                    .work
                    .verify(&self.key.device(), &self.actor, &self.config.heartbeat())?;
            self.execute(&mut entry, prompt(&event)?).await?;
            return Ok(true);
        }
        Ok(false)
    }
}
