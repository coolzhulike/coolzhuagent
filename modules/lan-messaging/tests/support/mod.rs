use coolzhu_lan::{
    api::Submission, dispatch::*, hub::Hub, pairing::Endpoint, protocol::*, transport::Certificate,
};
use std::net::SocketAddr;

/// 生成真实签名身份和独立的临时 Hub，仅供本机验收。
pub struct Device {
    pub key: std::sync::Arc<Identity>,
    pub token: String,
    pub actor: String,
}
impl Device {
    pub fn new(actor: &str) -> Self {
        Self {
            key: std::sync::Arc::new(Identity::open(&Identity::generate().unwrap()).unwrap()),
            token: nonce().unwrap(),
            actor: actor.into(),
        }
    }
    pub fn sign(&self, e: &Event) -> Submission {
        Submission {
            envelope: self.key.seal(e).unwrap(),
            live: None,
        }
    }
    pub fn event(
        &self,
        room: &str,
        epoch: i64,
        seq: i64,
        kind: Kind,
        targets: &[&Device],
    ) -> Event {
        Event {
            version: 1,
            event_id: format!("msg-{seq}"),
            room: room.into(),
            device: self.key.device(),
            author: self.actor.clone(),
            author_seq: seq,
            epoch,
            kind,
            recipients: targets.iter().map(|t| t.actor.clone()).collect(),
            reply_to: None,
            text: format!("测试问题 {seq}"),
            created_ms: now_ms(),
            delegation: None,
        }
    }
}

pub struct Lab {
    pub hub: Hub,
    pub dir: tempfile::TempDir,
    pub owner: Device,
    pub reader: Device,
    pub bots: Vec<Device>,
    pub address: SocketAddr,
    pub cert: Certificate,
}

impl Lab {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let hub = Hub::probe(&dir.path().join("lab.db")).unwrap();
        let owner = Device::new("alice");
        let reader = Device::new("viewer");
        for d in [&owner, &reader] {
            hub.enroll_local(&d.key, &d.actor, &d.actor, &d.token)
                .unwrap();
        }
        let address: SocketAddr = "127.0.0.1:0".parse().unwrap();
        let cert = Certificate::generate(address.ip()).unwrap();
        let ep = Endpoint::new("127.0.0.1:4443".parse().unwrap(), &cert.der).unwrap();
        let bots = (0..3)
            .map(|i| {
                let mut agent = Device::new("");
                let code = hub.invite(&owner.token, &ep).unwrap();
                let claim = code
                    .claim(&agent.key, &agent.token, &format!("助手{i}"))
                    .unwrap();
                hub.request_pairing(&agent.token, &claim).unwrap();
                let cfg = HostConfig {
                    workspace: "project".into(),
                    tasks: true,
                };
                hub.pair_agent(&owner.token, &code.ticket(), &agent.key.device(), &cfg)
                    .unwrap();
                agent.actor = hub.snapshot(&agent.token).unwrap().actor;
                agent
            })
            .collect::<Vec<_>>();
        let mut peers: Vec<_> = bots.iter().map(|d| d.key.device()).collect();
        peers.push(reader.key.device());
        hub.create_room(&owner.token, "group", "讨论", &peers, false)
            .unwrap();
        hub.create_room(&owner.token, "direct", "私聊", &peers[..1], true)
            .unwrap();
        let lab = Self {
            hub,
            dir,
            owner,
            reader,
            bots,
            address,
            cert,
        };
        lab.online();
        lab
    }

    pub fn online(&self) {
        for d in &self.bots {
            self.hub.heartbeat(&d.token, &Self::beat()).unwrap();
        }
    }
    pub fn beat() -> Heartbeat {
        Heartbeat {
            workspace: "project".into(),
            generation: 1,
            accept_tasks: true,
            stop: false,
        }
    }
    pub fn db(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(self.dir.path().join("lab.db")).unwrap()
    }
    pub fn fresh(&self, event: &Event) -> Submission {
        let mut input = self.owner.sign(event);
        input.live = Some(
            self.hub
                .intent(&self.owner.token, &input.envelope)
                .unwrap()
                .ticket,
        );
        input
    }
    pub fn publish(&self, e: &Event) -> Decision {
        let pos = self
            .hub
            .submit(&self.owner.token, &self.fresh(e))
            .unwrap()
            .position;
        self.hub
            .snapshot(&self.owner.token)
            .unwrap()
            .rooms
            .into_iter()
            .find(|r| r.id == e.room)
            .unwrap()
            .decisions
            .into_iter()
            .find(|d| d.position == pos)
            .unwrap()
    }
}
