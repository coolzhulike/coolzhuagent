use super::*;

impl Terminal {
    /// 只允许一个同步器执行网络对账。本地命令与网络等待相互独立。
    pub async fn sync(&self) -> anyhow::Result<()> {
        let _writer = self.network.lock().await;
        if self.lock()?.status == "revoked" {
            return Ok(());
        }
        if let Err(err) = self.reconcile().await {
            let mut local = self.lock()?;
            if local.status == "revoked" {
                return Ok(());
            }
            match err.downcast_ref::<Failure>() {
                Some(Failure::Refused(401)) => local.unauthorized()?,
                Some(Failure::Refused(403 | 412)) => {
                    // 处理拉取过程中授权变化的窗口，不保留已知失效的活动快照。
                    local.cache = None;
                    local.status = "refresh";
                    local.view.remember(None)?;
                }
                Some(Failure::Refused(429)) => local.status = "limited",
                Some(_) => local.status = "offline",
                None => {
                    local.status = "error";
                    return Err(err);
                }
            }
        }
        Ok(())
    }

    async fn reconcile(&self) -> anyhow::Result<()> {
        let state: Snapshot = self.client.call("state", &()).await?;
        anyhow::ensure!(
            state.device == self.key.device() && state.rooms.len() <= 32,
            "Hub 设备或范围不一致"
        );
        // 房间快照独立生效。通讯录暂不可用时，不能回到已退出的房间。
        let (contacts, failure) = match self.client.call("contacts", &()).await {
            Ok(contacts) => (contacts, None),
            Err(err @ Failure::Refused(401)) => return Err(err.into()),
            Err(err) => (Vec::new(), Some(err)),
        };
        let rooms = state.rooms.clone();
        let cache = Cache { state, contacts };
        {
            let mut local = self.lock()?;
            // 并发命令可能先收到了设备撤销。延迟到达的快照不得恢复旧身份。
            if local.status == "revoked" {
                return Ok(());
            }
            local.view.remember(Some(&serde_json::to_string(&cache)?))?;
            local.cache = Some(cache);
        }
        if let Some(err) = failure {
            return Err(err.into());
        }
        for room in rooms {
            let me = room
                .members
                .iter()
                .find(|m| m.device == self.key.device())
                .ok_or(Error::Denied)?;
            let mut after = self.lock()?.view.cursor(&room.id)?;
            let sent = self.flush(&room).await?;
            if sent || after.max(me.floor) < room.latest {
                for _ in 0..10 {
                    let page: Page = self
                        .client
                        .call(
                            "changes",
                            &Pull {
                                room: room.id.clone(),
                                after,
                            },
                        )
                        .await?;
                    if page.more && page.items.is_empty() {
                        return Err(Error::Missing.into());
                    }
                    after = self.lock()?.view.apply_page(&room.id, after, &page.items)?;
                    if !page.more {
                        break;
                    }
                }
            }
            // ACK 丢失时即使本次拉取为空，也按本地已提交游标补报。
            let stats = self.lock()?.view.stats(&room.id, me.floor)?;
            if stats.preferences.share_read && stats.seen > me.read.max(me.floor) {
                self.ack(&room.id, stats.seen, true).await?;
            }
            if after > me.durable.max(me.floor)
                && !(stats.preferences.share_read && stats.seen == after)
            {
                self.ack(&room.id, after, false).await?;
            }
        }
        let mut local = self.lock()?;
        if local.status == "revoked" {
            return Ok(());
        }
        local.status = if local.retry_at > now_ms() {
            "limited"
        } else {
            "online"
        };
        Ok(())
    }
    async fn ack(&self, room: &str, position: i64, read: bool) -> anyhow::Result<()> {
        Ok(self
            .client
            .call::<_, ()>(
                "acks",
                &Ack {
                    room: room.into(),
                    position,
                    read,
                },
            )
            .await?)
    }

    async fn flush(&self, room: &Room) -> anyhow::Result<bool> {
        let mut sent = false;
        if self.lock()?.retry_at > now_ms() {
            return Ok(false);
        }
        let queued = self.lock()?.view.pending(&room.id)?;
        for envelope in queued {
            let event = envelope.open(&self.key.public())?;
            if event.room != room.id {
                return Err(Error::Denied.into());
            }
            let request = Submission {
                envelope,
                live: None,
            };
            let outcome = match self.client.call::<_, Received>("events", &request).await {
                Ok(receipt) => {
                    anyhow::ensure!(
                        receipt.event_id == event.event_id && receipt.position > 0,
                        "回执与请求不符"
                    );
                    sent = true;
                    "accepted"
                }
                Err(Failure::Refused(429)) => {
                    self.lock()?.retry_at = now_ms() + 5000;
                    break;
                }
                Err(err @ Failure::Refused(403)) => {
                    // 本条已被明确拒绝，停止重投。成员可能刚刚变化，重新获取快照后再发后续消息。
                    self.lock()?.view.settle(
                        &room.id,
                        &event.event_id,
                        &request.envelope.body,
                        "denied",
                    )?;
                    return Err(err.into());
                }
                Err(Failure::Refused(412)) => "stale",
                Err(Failure::Refused(400 | 409 | 413 | 422 | 424)) => "denied",
                Err(other) => return Err(other.into()),
            };
            self.lock()?
                .view
                .settle(&room.id, &event.event_id, &request.envelope.body, outcome)?;
        }
        Ok(sent)
    }
}

impl Terminal {
    /// 只有刚刚从界面确认的、首次写入的消息可联网申请即时派发。
    /// 失败仍保留普通消息。后续 sync 只以历史身份重投原 ID。
    pub(super) async fn instant(
        &self,
        room: String,
        epoch: i64,
        event_id: String,
        draft: Draft,
    ) -> anyhow::Result<Value> {
        let _writer = self.network.lock().await;
        let (envelope, new) = {
            let mut local = self.lock()?;
            let (_, r, _) = local.room(&room)?;
            let addressed = matches!(
                draft.kind,
                Kind::Mention | Kind::AskGroup | Kind::AskSummary
            );
            let direct_ai = draft.kind == Kind::Normal
                && r.direct
                && r.members.iter().any(|m| m.role == "agent");
            if local.status != "online" || !(addressed || direct_ai) {
                return Err(Error::Denied.into());
            }
            local.queue(&self.key, room.clone(), epoch, event_id.clone(), draft)?
        };
        let mut accepted = false;
        if new {
            let response = async {
                let intent: crate::dispatch::Intent = self.client.call("intent", &envelope).await?;
                let request = Submission {
                    envelope,
                    live: Some(intent.ticket),
                };
                let receipt: Received = self.client.call("events", &request).await?;
                Ok((request, receipt))
            }
            .await;
            match response {
                Ok((request, receipt)) if receipt.event_id == event_id && receipt.position > 0 => {
                    self.lock()?.view.settle(
                        &room,
                        &event_id,
                        &request.envelope.body,
                        "accepted",
                    )?;
                    accepted = true;
                }
                Err(err @ Failure::Refused(401)) => return Err(err.into()),
                _ => {}
            }
        }
        Ok(json!({"event_id":event_id,"new":new,"hub_received":accepted}))
    }
}
