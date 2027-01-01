use coolzhu_lan::{
    api::*,
    hub::Hub,
    pairing::{Endpoint, Invitation},
    protocol::*,
    transport::{serve, Certificate, Client, Failure},
};
use std::{net::SocketAddr, sync::Barrier};

struct Setup {
    admin: String,
    owner: Identity,
    hub: Hub,
    endpoint: Endpoint,
}
fn key() -> Identity {
    Identity::open(&Identity::generate().unwrap()).unwrap()
}
impl Setup {
    fn new(path: &std::path::Path) -> Self {
        let hub = Hub::open(path).unwrap();
        let admin = nonce().unwrap();
        let owner = key();
        hub.enroll_local(&owner, "alice", "管理员", &admin).unwrap();
        let addr: SocketAddr = "127.0.0.1:4443".parse().unwrap();
        let endpoint = Endpoint::new(addr, &Certificate::generate(addr.ip()).unwrap().der).unwrap();
        Self {
            admin,
            owner,
            hub,
            endpoint,
        }
    }
    fn invitation(&self) -> Invitation {
        self.hub.invite(&self.admin, &self.endpoint).unwrap()
    }
    fn register(&self) -> (Identity, String) {
        let (b, t) = (key(), nonce().unwrap());
        let invitation = self.invitation();
        let claim = invitation.claim(&b, &t, "写作平板").unwrap();
        self.hub.request_pairing(&t, &claim).unwrap();
        self.hub
            .decide(&self.admin, &invitation.ticket(), Some(&b.device()))
            .unwrap();
        (b, t)
    }
}

#[test]
fn only_verified_single_use_claims_are_visible_and_approval_grants_no_room() {
    let setup = Setup::new(":memory:".as_ref());
    let (h, admin) = (&setup.hub, &setup.admin);
    let inv = setup.invitation();
    let code = inv.code();
    let parsed = Invitation::parse(&code).unwrap();
    assert_eq!(
        parsed.target.fingerprint().unwrap(),
        setup.endpoint.fingerprint().unwrap()
    );
    assert!(Invitation::parse(&(code.clone() + ".evil")).is_err());
    assert!(Invitation::parse("https://example.invalid/").is_err());
    assert!(Endpoint::new(
        "8.8.8.8:8000".parse().unwrap(),
        &setup.endpoint.der().unwrap()
    )
    .is_err());
    let (b, t) = (key(), nonce().unwrap());
    assert!(parsed.claim(&b, &t, "administrator\u{202E}").is_err());
    let mut claim = parsed.claim(&b, &t, "平板").unwrap();
    assert!(h.request_pairing(&nonce().unwrap(), &claim).is_err());
    claim.label = "他人".into();
    assert!(h.request_pairing(&t, &claim).is_err());
    claim.label = "平板".into();
    h.request_pairing(&t, &claim).unwrap();
    assert!(h.request_pairing(&t, &claim).is_err());
    assert!(h.contacts(&t).is_err());
    assert!(h.snapshot(&t).is_err());
    assert!(h.candidates(&t).is_err());
    let waiting = h.candidates(admin).unwrap();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0].device, Some(b.device()));
    assert!(h
        .decide(admin, &inv.ticket(), Some(&setup.owner.device()))
        .is_err());
    h.decide(admin, &inv.ticket(), Some(&b.device())).unwrap();
    assert!(h.decide(admin, &inv.ticket(), Some(&b.device())).is_err());
    assert!(h.invite(&t, &setup.endpoint).is_err());
    assert!(h.revoke(&t, &setup.owner.device()).is_err());
    assert!(h.revoke(admin, &setup.owner.device()).is_err());
    assert_eq!(h.contacts(&t).unwrap().len(), 2);
    assert!(h.snapshot(&t).unwrap().rooms.is_empty());
}

#[test]
fn two_claimants_rejection_expiry_and_backpressure() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("hub.sqlite");
    let setup = Setup::new(&path);
    let (h, admin) = (&setup.hub, &setup.admin);
    let inv = setup.invitation();
    let barrier = Barrier::new(2);
    let claim = || {
        let k = key();
        let token = nonce().unwrap();
        let body = inv.claim(&k, &token, "访客").unwrap();
        barrier.wait();
        h.request_pairing(&token, &body).is_ok()
    };
    std::thread::scope(|scope| {
        let one = scope.spawn(claim);
        let two = scope.spawn(claim);
        assert_ne!(one.join().unwrap(), two.join().unwrap());
    });
    h.decide(admin, &inv.ticket(), None).unwrap();
    assert!(h.candidates(admin).unwrap().is_empty());
    assert_eq!(h.contacts(admin).unwrap().len(), 1);
    let device = key();
    let token = nonce().unwrap();
    let expired = setup.invitation();
    let body = expired.claim(&device, &token, "访客").unwrap();
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("UPDATE invitations SET expires_ms=0", [])
        .unwrap();
    assert!(h.request_pairing(&token, &body).is_err());
    let current = setup.invitation();
    h.request_pairing(&token, &current.claim(&device, &token, "访客").unwrap())
        .unwrap();
    db.execute("UPDATE invitations SET expires_ms=0", [])
        .unwrap();
    assert!(h
        .decide(admin, &current.ticket(), Some(&device.device()))
        .is_err());
    assert!(h.snapshot(&token).is_err());
    assert!(h.candidates(admin).unwrap().is_empty());
    for _ in 0..8 {
        setup.invitation();
    }
    assert!(matches!(h.invite(admin, &setup.endpoint), Err(Error::Rate)));
}

#[test]
fn lost_device_cannot_reuse_credentials_or_claim_again() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("hub.sqlite");
    let setup = Setup::new(&path);
    let (h, admin) = (&setup.hub, &setup.admin);
    let (b, t) = setup.register();
    let (c, u) = setup.register();
    h.create_room(admin, "group", "项目组", &[b.device(), c.device()], false)
        .unwrap();
    h.create_room(&t, "other", "对方创建", &[c.device()], false)
        .unwrap();
    h.create_room(&t, "dm", "私聊", &[setup.owner.device()], true)
        .unwrap();
    h.revoke(admin, &b.device()).unwrap();
    let reopened = Hub::open(&path).unwrap();
    assert!(reopened.snapshot(&t).is_err());
    let view = reopened.snapshot(&u).unwrap();
    assert_eq!(view.rooms.len(), 1);
    assert_eq!(view.rooms[0].epoch, 2);
    assert_eq!(view.rooms[0].members.len(), 2);
    assert_eq!(reopened.snapshot(admin).unwrap().rooms.len(), 1);
    let code = setup.invitation();
    let token = nonce().unwrap();
    assert!(reopened
        .request_pairing(&token, &code.claim(&b, &token, "失窃设备").unwrap())
        .is_err());
    assert!(reopened
        .request_pairing(&t, &code.claim(&key(), &t, "复用凭据").unwrap())
        .is_err());
}

#[tokio::test]
async fn pinned_request_waits_for_local_confirmation_before_group_and_leave() {
    let setup = Setup::new(":memory:".as_ref());
    let (h, admin) = (&setup.hub, &setup.admin);
    let cert = Certificate::generate(setup.endpoint.addr.ip()).unwrap();
    let server = serve(h.clone(), "127.0.0.1:0".parse().unwrap(), &cert)
        .await
        .unwrap();
    let target = Endpoint::new(server.addr, &cert.der).unwrap();
    let code = h.invite(admin, &target).unwrap();
    let (b, t) = (key(), nonce().unwrap());
    let who = Client::new(target.addr, &cert.der, t.clone()).unwrap();
    let claim = code.claim(&b, &t, "测试手机").unwrap();
    who.call::<_, ()>("pair", &claim).await.unwrap();
    assert!(matches!(
        who.call::<_, Snapshot>("state", &()).await,
        Err(Failure::Refused(401))
    ));
    assert!(matches!(
        who.call::<_, ()>("approve", &claim).await,
        Err(Failure::Refused(404))
    ));
    h.decide(admin, &code.ticket(), Some(&b.device())).unwrap();
    let contacts: Vec<Contact> = who.call("contacts", &()).await.unwrap();
    assert_eq!(contacts.len(), 2);
    let group = NewRoom {
        room: "group".into(),
        title: "群聊".into(),
        direct: false,
        others: vec![setup.owner.device()],
    };
    who.call::<_, ()>("rooms", &group).await.unwrap();
    let owner = Client::new(target.addr, &cert.der, admin.clone()).unwrap();
    let change = Change {
        room: "group".into(),
        device: b.device(),
        epoch: 1,
        add: false,
    };
    assert!(matches!(
        owner.call::<_, ()>("membership", &change).await,
        Err(Failure::Refused(403))
    ));
    let out = Leave {
        room: "group".into(),
        epoch: 1,
    };
    assert!(who.call::<_, ()>("leave", &out).await.is_err());
    owner.call::<_, ()>("leave", &out).await.unwrap();
    let state: Snapshot = who.call("state", &()).await.unwrap();
    assert_eq!(state.rooms[0].epoch, 2);
    assert_eq!(state.rooms[0].members.len(), 1);
    let change = Change {
        room: "group".into(),
        device: setup.owner.device(),
        epoch: 2,
        add: true,
    };
    who.call::<_, ()>("membership", &change).await.unwrap();
    assert!(matches!(
        who.call::<_, ()>("membership", &change).await,
        Err(Failure::Refused(412))
    ));
    who.call::<_, ()>(
        "rooms",
        &NewRoom {
            room: "dm".into(),
            direct: true,
            ..group
        },
    )
    .await
    .unwrap();
    who.call::<_, ()>(
        "leave",
        &Leave {
            room: "dm".into(),
            epoch: 1,
        },
    )
    .await
    .unwrap();
    assert_eq!(h.snapshot(admin).unwrap().rooms.len(), 1);
    h.revoke(admin, &b.device()).unwrap();
    assert!(matches!(
        who.call::<_, Snapshot>("state", &()).await,
        Err(Failure::Refused(401))
    ));
    server.close().await;
}

#[test]
fn room_cap_never_creates_partial_room_or_leaks_before_membership() {
    let setup = Setup::new(":memory:".as_ref());
    let (hub, admin) = (&setup.hub, &setup.admin);
    let (b, t) = setup.register();
    for i in 0..32 {
        hub.create_room(admin, &format!("group_{i}"), "聊天", &[], false)
            .unwrap();
    }
    assert!(matches!(
        hub.create_room(&t, "spill", "超限", &[setup.owner.device()], false),
        Err(Error::Rate)
    ));
    assert!(hub.snapshot(&t).unwrap().rooms.is_empty());
    assert_eq!(hub.snapshot(admin).unwrap().rooms.len(), 32);
    let mut event = fixture::sample(&setup.owner.device(), 0);
    event.room = "group_1".into();
    hub.submit(
        admin,
        &Submission {
            envelope: setup.owner.seal(&event).unwrap(),
            live: None,
        },
    )
    .unwrap();
    hub.change_member(admin, &event.room, &b.device(), 1, true)
        .unwrap();
    let state = hub.snapshot(&t).unwrap();
    let room = &state.rooms[0];
    let me = room
        .members
        .iter()
        .find(|m| m.device == b.device())
        .unwrap();
    assert_eq!(me.floor, room.latest);
    assert_eq!(me.floor, 1);
    assert!(hub
        .pull(
            &t,
            &Pull {
                room: event.room.clone(),
                after: 0
            }
        )
        .unwrap()
        .items
        .is_empty());
    event.epoch = 2;
    event.event_id = "reply".into();
    event.author_seq = 2;
    event.author = state.actor;
    event.device = b.device();
    event.reply_to = Some("m-0000".into());
    assert!(matches!(
        hub.submit(
            &t,
            &Submission {
                envelope: b.seal(&event).unwrap(),
                live: None
            }
        ),
        Err(Error::Missing)
    ));
}
