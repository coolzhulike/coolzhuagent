//! 专用 AI 只能从已核对的本机身份手动启动。进程退出后不保存“开启”决定。
use super::*;
use crate::{
    api::Contact,
    dispatch::Approval,
    host::{Config, Worker},
    protocol::Error,
};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::{task::JoinHandle, time::timeout};

pub(super) struct Service {
    config: Config,
    worker: Arc<Worker>,
    online: Arc<AtomicBool>,
    job: JoinHandle<()>,
}
impl Drop for Service {
    fn drop(&mut self) {
        self.job.abort()
    }
}

impl App {
    pub(super) async fn start_agent(
        &self,
        profile: &Profile,
        config: Config,
    ) -> anyhow::Result<()> {
        let mut current = self.service.lock().await;
        if current.as_ref().is_some_and(|s| !s.job.is_finished()) {
            return Err(Error::Conflict.into());
        }
        current.take();
        let client = profile.client()?;
        let device = profile.device()?;
        let contacts: Vec<Contact> = client.call("contacts", &()).await?;
        let host = contacts
            .into_iter()
            .find(|c| c.device == device && c.is_agent)
            .and_then(|c| c.host)
            .ok_or(Error::Denied)?;
        if !host.active
            || host.generation != config.generation
            || host.workspace != config.workspace
            || (config.accept_tasks && !host.tasks)
        {
            return Err(Error::Denied.into());
        }
        let worker = Arc::new(
            Worker::open(
                &self.directory.root.join("agent.db"),
                Arc::new(profile.identity()?),
                client,
                config.clone(),
            )
            .await?,
        );
        let online = Arc::new(AtomicBool::new(true));
        let agent = worker.clone();
        let status = online.clone();
        let job = tokio::spawn(async move {
            let mut errors = 0;
            loop {
                let delay = match agent.cycle().await {
                    Ok(work) => {
                        errors = 0;
                        status.store(true, Ordering::Release);
                        if work {
                            80
                        } else {
                            850
                        }
                    }
                    Err(_) => {
                        status.store(false, Ordering::Release);
                        errors += 1;
                        // 长时间失联或旧世代不在后台无限重试，需要本机复核后再开。
                        if errors >= 3 {
                            break;
                        }
                        1500
                    }
                };
                tokio::time::sleep(Duration::from_millis(delay)).await
            }
            let _ = timeout(Duration::from_secs(2), agent.stop()).await;
        });
        *current = Some(Service {
            config,
            worker,
            online,
            job,
        });
        Ok(())
    }

    pub(super) async fn stop_agent(&self) -> bool {
        let mut current = self.service.lock().await;
        let Some(mut service) = current.take() else {
            return true;
        };
        service.job.abort();
        let _ = (&mut service.job).await;
        // 只报告租约是否释放，不能代替任务的终态确认。
        matches!(
            timeout(Duration::from_secs(3), service.worker.stop()).await,
            Ok(Ok(()))
        )
    }

    pub(super) async fn agent_state(&self) -> anyhow::Result<Value> {
        let current = self.service.lock().await;
        let Some(s) = current.as_ref() else {
            return Ok(json!({"active":false,"connected":false,"reviews":[]}));
        };
        let active = !s.job.is_finished();
        let mut connected = active && s.online.load(Ordering::Acquire);
        let reviews = if connected {
            match timeout(Duration::from_secs(2), s.worker.reviews()).await {
                Ok(Ok(items)) => items,
                _ => {
                    connected = false;
                    vec![]
                }
            }
        } else {
            vec![]
        };
        Ok(json!({"active":active,"connected":connected,"config":s.config,"reviews":reviews}))
    }

    pub(super) async fn decide_task(&self, approval: Approval) -> anyhow::Result<()> {
        let current = self.service.lock().await;
        let s = current
            .as_ref()
            .filter(|s| {
                s.config.accept_tasks && !s.job.is_finished() && s.online.load(Ordering::Acquire)
            })
            .ok_or(Error::Denied)?;
        s.worker.decide(&approval).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dispatch::HostConfig;

    async fn pair(owner: &App, peer: &App, agent: bool) -> String {
        let invite = owner.handle(Action::Invite {}).await.unwrap();
        let preview = peer
            .handle(Action::Preview {
                code: invite["code"].as_str().unwrap().into(),
            })
            .await
            .unwrap();
        let ticket = preview["ticket"].as_str().unwrap().to_owned();
        let device = preview["device"].as_str().unwrap().to_owned();
        peer.handle(Action::Join {
            ticket: ticket.clone(),
            device: device.clone(),
            label: "测试设备".into(),
            trust: true,
        })
        .await
        .unwrap();
        let op = if agent {
            Action::PairAgent {
                ticket,
                device: device.clone(),
                config: HostConfig {
                    workspace: "lab".into(),
                    tasks: false,
                },
            }
        } else {
            Action::Decide {
                ticket,
                approve: Some(device.clone()),
            }
        };
        owner.handle(op).await.unwrap();
        device
    }
    fn start(confirmed: bool, accept_tasks: bool, generation: i64) -> Action {
        Action::StartAgent {
            confirmed,
            config: Config {
                port: 14776,
                model: "local-model".into(),
                workspace: "lab".into(),
                generation,
                accept_tasks,
            },
        }
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 3)]
    async fn only_the_confirmed_agent_can_start_and_never_restarts_itself() {
        let tmp = tempfile::tempdir().unwrap();
        let owner = App::open(&tmp.path().join("owner")).await.unwrap();
        owner
            .host("127.0.0.1:0".parse().unwrap(), "管理端", true)
            .await
            .unwrap();
        assert!(owner.handle(start(true, false, 1)).await.is_err());
        let human = App::open(&tmp.path().join("human")).await.unwrap();
        pair(&owner, &human, false).await;
        assert!(human.handle(start(true, false, 1)).await.is_err());
        assert!(!tmp.path().join("human/agent.db").exists());
        let dir = tmp.path().join("agent");
        let peer = App::open(&dir).await.unwrap();
        let device = pair(&owner, &peer, true).await;
        for invalid in [
            start(false, false, 1),
            start(true, true, 1),
            start(true, false, 2),
        ] {
            assert!(peer.handle(invalid).await.is_err());
        }
        let fence = |generation, active| Action::Fence {
            device: device.clone(),
            generation,
            active,
        };
        assert!(peer.handle(fence(1, false)).await.is_err());
        peer.handle(start(true, false, 1)).await.unwrap();
        assert!(peer.handle(start(true, false, 1)).await.is_err());
        let state = peer.handle(Action::AgentState {}).await.unwrap();
        assert_eq!(state["active"], true);
        assert_eq!(state["connected"], true);
        assert_eq!(state["config"]["port"], 14776);
        assert!(state.get("token").is_none());
        assert_eq!(
            peer.handle(Action::StopAgent {}).await.unwrap()["released"],
            true
        );
        assert_eq!(peer.agent_state().await.unwrap()["active"], false);
        let overview = owner
            .handle(Action::Terminal {
                command: Command::Sync {},
            })
            .await
            .unwrap();
        let contact = overview["contacts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["device"] == device)
            .unwrap();
        assert_eq!(contact["host"]["online"], false);
        assert!(!overview.to_string().contains("local-model"));
        owner.handle(fence(1, false)).await.unwrap();
        assert!(peer.handle(start(true, false, 1)).await.is_err());
        owner.handle(fence(2, true)).await.unwrap();
        assert!(peer.handle(start(true, false, 1)).await.is_err());
        peer.handle(start(true, false, 3)).await.unwrap();
        drop(peer);
        let reopened = App::open(&dir).await.unwrap();
        assert_eq!(reopened.agent_state().await.unwrap()["active"], false);
        assert!(reopened
            .agent_state()
            .await
            .unwrap()
            .get("config")
            .is_none());
    }

    #[test]
    fn local_configuration_cannot_choose_a_url_or_an_unconfirmed_default() {
        let mut json = json!({"op":"start_agent","config":{"workspace":"lab","model":"a","generation":1,
            "port":8080,"accept_tasks":false}});
        assert!(serde_json::from_value::<Action>(json.clone()).is_err());
        json["confirmed"] = true.into();
        assert!(serde_json::from_value::<Action>(json.clone()).is_ok());
        json["config"]["base_url"] = "https://example.invalid".into();
        assert!(serde_json::from_value::<Action>(json).is_err());
    }
}
