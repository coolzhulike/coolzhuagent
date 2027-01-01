//! Windows 独立本机窗口。局域网证书和管理能力不交给浏览器。
mod agent;
mod panel;
mod vault;
use crate::{
    hub::Hub,
    pairing::{Endpoint, Invitation},
    protocol::{nonce, now_ms},
    terminal::{Command, Profile, Terminal},
    transport::{serve, Certificate, Listener},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::Mutex;
use vault::{Directory, Vault};

struct Hosting {
    hub: Hub,
    _server: Listener,
}
struct Active {
    vault: Vault,
    terminal: Terminal,
    hosting: Option<Hosting>,
}
impl Active {
    fn admin(&self) -> anyhow::Result<(&Hub, &str)> {
        let host = self
            .hosting
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("当前设备不是管理端"))?;
        Ok((&host.hub, self.vault.profile.token()))
    }
    fn info(&self) -> anyhow::Result<Value> {
        let p = &self.vault.profile;
        Ok(
            json!({"ready":true,"hosting":self.hosting.is_some(),"address":p.endpoint.addr,
            "device":p.device()?,"fingerprint":p.endpoint.fingerprint()?}),
        )
    }
}
struct Preview {
    code: Invitation,
    profile: Profile,
}
struct App {
    directory: Directory,
    active: Mutex<Option<Arc<Active>>>,
    preview: Mutex<Option<Preview>>,
    service: Mutex<Option<agent::Service>>,
    stop: tokio::sync::Notify,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Info {},
    Start {
        address: SocketAddr,
        label: String,
        trust: bool,
    },
    Preview {
        code: String,
    },
    Join {
        ticket: String,
        label: String,
        trust: bool,
        device: String,
    },
    Reapply {
        code: String,
        label: String,
        trust: bool,
    },
    Invite {},
    Candidates {},
    Decide {
        ticket: String,
        approve: Option<String>,
    },
    PairAgent {
        ticket: String,
        device: String,
        config: crate::dispatch::HostConfig,
    },
    Fence {
        device: String,
        generation: i64,
        active: bool,
    },
    StartAgent {
        config: crate::host::Config,
        confirmed: bool,
    },
    StopAgent {},
    AgentState {},
    DecideTask {
        data: crate::dispatch::Approval,
    },
    Revoke {
        device: String,
    },
    Terminal {
        command: Command,
    },
    Stop {},
}

impl App {
    async fn open(path: &Path) -> anyhow::Result<Self> {
        let directory = Directory::open(path)?;
        let active = if let Some(vault) = directory.read()? {
            let p = &vault.profile;
            let terminal = Terminal::open(&directory.root.join("client.db"), p)?;
            let hosting = if let Some(key) = &vault.hub_key {
                let hub = Hub::open(&directory.root.join("hub.db"))?;
                hub.candidates(p.token())?;
                let cert = Certificate {
                    der: p.endpoint.der()?,
                    key: B64.decode(key)?,
                };
                let listener = serve(hub.clone(), p.endpoint.addr, &cert).await?;
                Some(Hosting {
                    hub,
                    _server: listener,
                })
            } else {
                None
            };
            Some(Arc::new(Active {
                vault,
                terminal,
                hosting,
            }))
        } else {
            None
        };
        Ok(Self {
            directory,
            active: Mutex::new(active),
            preview: Mutex::new(None),
            service: Mutex::new(None),
            stop: Default::default(),
        })
    }

    async fn host(&self, address: SocketAddr, label: &str, trust: bool) -> anyhow::Result<Value> {
        let mut active = self.active.lock().await;
        anyhow::ensure!(
            trust && active.is_none() && crate::pairing::name(label, 96),
            "需确认信任并填写有效设备名"
        );
        let cert = Certificate::generate(address.ip())?;
        // 监听失败时目录仍能重新配置，不留下用不上的正式库。
        let reserved = tokio::net::TcpListener::bind(address).await?;
        let addr = reserved.local_addr()?;
        let endpoint = Endpoint::new(addr, &cert.der)?;
        let profile = Profile::generate(endpoint)?;
        let root = &self.directory.root;
        let hub = Hub::open(&root.join("hub.db"))?;
        profile.initialize(&hub, label)?;
        let terminal = Terminal::open(&root.join("client.db"), &profile)?;
        let vault = Vault {
            version: 1,
            profile,
            hub_key: Some(B64.encode(&cert.key)),
        };
        self.directory.save(&vault)?;
        let listener = crate::transport::serve_bound(hub.clone(), reserved, &cert).await?;
        let instance = Arc::new(Active {
            vault,
            terminal,
            hosting: Some(Hosting {
                hub,
                _server: listener,
            }),
        });
        let info = instance.info()?;
        *active = Some(instance);
        Ok(info)
    }

    async fn join(
        &self,
        ticket: String,
        device: String,
        label: String,
        trust: bool,
    ) -> anyhow::Result<Value> {
        let mut active = self.active.lock().await;
        anyhow::ensure!(
            trust && active.is_none() && crate::pairing::name(&label, 96),
            "请先确认指纹和设备名"
        );
        let Preview { code, profile } = self
            .preview
            .lock()
            .await
            .take()
            .ok_or_else(|| anyhow::anyhow!("请重新核对邀请"))?;
        anyhow::ensure!(
            code.ticket() == ticket && profile.device()? == device && code.expires_ms > now_ms(),
            "已过期或指纹发生变化"
        );
        let terminal = Terminal::open(&self.directory.root.join("client.db"), &profile)?;
        let vault = Vault {
            version: 1,
            profile,
            hub_key: None,
        };
        self.directory.save(&vault)?;
        let instance = Arc::new(Active {
            vault,
            terminal,
            hosting: None,
        });
        *active = Some(instance.clone());
        drop(active);
        instance.vault.profile.request(&code, &label).await?;
        instance.info()
    }

    async fn handle(&self, action: Action) -> anyhow::Result<Value> {
        let current = self.active.lock().await.clone();
        let required = || {
            current
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("请先配置本机"))
        };
        match action {
            Action::Info {} => match current {
                Some(active) => active.info(),
                None => Ok(json!({"ready":false})),
            },
            Action::Start {
                address,
                label,
                trust,
            } => self.host(address, &label, trust).await,
            Action::Preview { code } => {
                anyhow::ensure!(current.is_none(), "本机已有身份");
                let code = Invitation::parse(&code)?;
                let profile = Profile::generate(code.target.clone())?;
                let view = json!({"address":code.target.addr,"fingerprint":code.target.fingerprint()?,
                    "expires_ms":code.expires_ms,"ticket":code.ticket(),"device":profile.device()?});
                *self.preview.lock().await = Some(Preview { code, profile });
                Ok(view)
            }
            Action::Join {
                ticket,
                device,
                label,
                trust,
            } => self.join(ticket, device, label, trust).await,
            Action::Reapply { code, label, trust } => {
                let session = required()?;
                anyhow::ensure!(trust && session.hosting.is_none(), "需确认信任");
                session
                    .vault
                    .profile
                    .request(&Invitation::parse(&code)?, &label)
                    .await?;
                Ok(Value::Null)
            }
            Action::Invite {} => {
                let instance = required()?;
                let (hub, admin) = instance.admin()?;
                let invitation = hub.invite(admin, &instance.vault.profile.endpoint)?;
                let code = invitation.code();
                let qr = qrcode::QrCode::new(code.as_bytes())?
                    .render::<qrcode::render::svg::Color>()
                    .min_dimensions(420, 420)
                    .build();
                Ok(
                    json!({"code":code,"ticket":invitation.ticket(),"expires_ms":invitation.expires_ms,"qr":B64_STD.encode(qr)}),
                )
            }
            Action::Candidates {} => {
                let (hub, admin) = required()?.admin()?;
                Ok(json!(hub.candidates(admin)?))
            }
            Action::Decide { ticket, approve } => {
                let (hub, admin) = required()?.admin()?;
                hub.decide(admin, &ticket, approve.as_deref())?;
                Ok(Value::Null)
            }
            Action::PairAgent {
                ticket,
                device,
                config,
            } => {
                let (hub, admin) = required()?.admin()?;
                hub.pair_agent(admin, &ticket, &device, &config)?;
                Ok(Value::Null)
            }
            Action::Fence {
                device,
                generation,
                active,
            } => {
                let (hub, admin) = required()?.admin()?;
                hub.fence(admin, &device, generation, active)?;
                Ok(Value::Null)
            }
            Action::StartAgent { config, confirmed } => {
                let instance = required()?;
                anyhow::ensure!(
                    confirmed && instance.hosting.is_none(),
                    crate::protocol::Error::Denied
                );
                self.start_agent(&instance.vault.profile, config).await?;
                Ok(Value::Null)
            }
            Action::AgentState {} => self.agent_state().await,
            Action::StopAgent {} => Ok(json!({"released":self.stop_agent().await})),
            Action::DecideTask { data } => {
                self.decide_task(data).await?;
                Ok(Value::Null)
            }
            Action::Revoke { device } => {
                let (hub, admin) = required()?.admin()?;
                hub.revoke(admin, &device)?;
                Ok(Value::Null)
            }
            Action::Terminal { command } => required()?.terminal.invoke(command).await,
            Action::Stop {} => {
                self.stop.notify_one();
                Ok(Value::Null)
            }
        }
    }
}
use base64::engine::general_purpose::STANDARD as B64_STD;

pub async fn run() -> anyhow::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let mut dir = None;
    let mut print = false;
    while let Some(arg) = args.next() {
        if arg == "--data" {
            dir = Some(PathBuf::from(
                args.next()
                    .ok_or_else(|| anyhow::anyhow!("需要指定设备目录"))?,
            ));
        } else if arg == "--print-url" {
            print = true;
        } else if arg == "--help" {
            println!("coolzhu-lan [--data 独立本机目录] [--print-url]");
            return Ok(());
        } else {
            anyhow::bail!("未知启动参数")
        }
    }
    let path = match dir {
        Some(p) => p,
        None => PathBuf::from(
            std::env::var_os("LOCALAPPDATA").ok_or_else(|| anyhow::anyhow!("缺少本地应用目录"))?,
        )
        .join("CoolzhuAgent/LAN"),
    };
    panel::serve_panel(Arc::new(App::open(&path).await?), print).await
}
