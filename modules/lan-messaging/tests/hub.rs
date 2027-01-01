use coolzhu_lan::{
    api::*,
    hub::Hub,
    protocol::{fixture::*, *},
    transport::{self, Certificate, Client, Failure},
};
use futures_util::StreamExt;
use std::{net::SocketAddr, time::Duration};

struct Lab {
    hub: Hub,
    keys: [Identity; 3],
    tokens: [String; 3],
}
impl Lab {
    fn new() -> Self {
        let hub = Hub::open(":memory:".as_ref()).unwrap();
        let keys = std::array::from_fn(|_| Identity::open(&Identity::generate().unwrap()).unwrap());
        let tokens = std::array::from_fn(|_| nonce().unwrap());
        for (i, name) in ["alice", "bob", "outsider"].iter().enumerate() {
            hub.enroll_local(&keys[i], name, name, &tokens[i]).unwrap()
        }
        hub.create_room(&tokens[0], ROOM, "项目讨论", &[keys[1].device()], false)
            .unwrap();
        Self { hub, keys, tokens }
    }
    fn frame(&self, e: &Event) -> Submission {
        Submission {
            envelope: self.keys[0].seal(e).unwrap(),
            live: None,
        }
    }
    fn frame_at(&self, i: usize) -> Submission {
        self.frame(&sample(&self.keys[0].device(), i * 2))
    }
    fn pull(&self, i: usize) -> Result<Page> {
        self.hub.pull(
            &self.tokens[i],
            &Pull {
                room: ROOM.into(),
                after: 0,
            },
        )
    }
}

#[test]
fn rejoin_requires_new_epoch_and_cannot_backfill_prior_messages() {
    let lab = Lab::new();
    let hub = &lab.hub;
    let t = &lab.tokens;
    let alice = lab.keys[0].device();
    let bob = lab.keys[1].device();
    let first = hub.submit(&t[0], &lab.frame_at(0)).unwrap();
    assert!(lab.pull(2).is_err());
    assert!(hub.change_member(&t[1], ROOM, &alice, 1, false).is_err());
    hub.change_member(&t[0], ROOM, &bob, 1, false).unwrap();
    assert!(lab.pull(1).is_err());
    assert!(hub.change_member(&t[0], ROOM, &bob, 1, true).is_err());
    assert!(matches!(
        hub.submit(&t[0], &lab.frame_at(1)),
        Err(Error::Stale)
    ));
    assert_eq!(
        hub.submit(&t[0], &lab.frame_at(0)).unwrap().position,
        first.position
    );
    let mut e = sample(&alice, 2);
    e.epoch = 2;
    hub.submit(&t[0], &lab.frame(&e)).unwrap();
    hub.change_member(&t[0], ROOM, &bob, 2, true).unwrap();
    assert!(lab.pull(1).unwrap().items.is_empty());
    e = sample(&alice, 4);
    e.epoch = 3;
    hub.submit(&t[0], &lab.frame(&e)).unwrap();
    assert_eq!(lab.pull(1).unwrap().items.len(), 1);
    assert_eq!(lab.pull(0).unwrap().items.len(), 3);
}

#[test]
fn exactly_one_ingest_for_simultaneous_submissions() {
    let lab = Lab::new();
    std::thread::scope(|scope| {
        let joins = (0..8)
            .map(|_| scope.spawn(|| lab.hub.submit(&lab.tokens[0], &lab.frame_at(0)).unwrap()))
            .collect::<Vec<_>>();
        let results = joins
            .into_iter()
            .map(|j| j.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results.iter().filter(|r| !r.duplicate).count(), 1);
        assert!(results.iter().all(|r| r.position == 1));
    });
    assert_eq!(lab.pull(1).unwrap().items.len(), 1);
    let mut e = sample(&lab.keys[0].device(), 0);
    e.text = "不同正文".into();
    assert!(matches!(
        lab.hub.submit(&lab.tokens[0], &lab.frame(&e)),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        lab.hub.submit(&lab.tokens[1], &lab.frame_at(1)),
        Err(Error::Identity)
    ));
    e.author = "bob".into();
    assert!(matches!(
        lab.hub.submit(&lab.tokens[0], &lab.frame(&e)),
        Err(Error::Identity)
    ));
}

#[test]
fn edit_and_retract_never_overwrite_the_original() {
    let lab = Lab::new();
    let t = &lab.tokens[0];
    lab.hub.submit(t, &lab.frame_at(0)).unwrap();
    let mut e = sample(&lab.keys[0].device(), 2);
    e.kind = Kind::Edit;
    e.reply_to = Some("m-0000".into());
    lab.hub.submit(t, &lab.frame(&e)).unwrap();
    let mut wrong = sample(&lab.keys[1].device(), 3);
    wrong.kind = Kind::Retract;
    wrong.text.clear();
    wrong.reply_to = e.reply_to.clone();
    assert!(lab
        .hub
        .submit(
            &lab.tokens[1],
            &Submission {
                envelope: lab.keys[1].seal(&wrong).unwrap(),
                live: None
            }
        )
        .is_err());
    e.kind = Kind::Retract;
    e.text.clear();
    e.event_id = nonce().unwrap();
    e.author_seq += 1;
    lab.hub.submit(t, &lab.frame(&e)).unwrap();
    e.kind = Kind::Edit;
    e.text = "尝试复活".into();
    e.event_id = nonce().unwrap();
    e.author_seq += 1;
    assert!(lab.hub.submit(t, &lab.frame(&e)).is_err());
    assert_eq!(lab.pull(0).unwrap().items.len(), 3);
    let page = lab.pull(1).unwrap();
    for revision in &page.items[1..] {
        let mut ack = Ack {
            room: ROOM.into(),
            position: revision.position,
            read: true,
        };
        assert!(lab.hub.ack(&lab.tokens[1], &ack).is_err());
        ack.read = false;
        lab.hub.ack(&lab.tokens[1], &ack).unwrap();
    }
    let snapshot = lab.hub.snapshot(t).unwrap();
    assert!(snapshot.rooms[0]
        .receipts
        .iter()
        .all(|r| r.saved == 1 && r.read == 0));
}

#[test]
fn pages_are_bounded_and_receipts_monotonic() {
    let lab = Lab::new();
    for i in 0..60 {
        let mut e = sample(&lab.keys[0].device(), i * 2);
        if i < 12 {
            e.text = "x".repeat(32000)
        }
        lab.hub.submit(&lab.tokens[0], &lab.frame(&e)).unwrap();
    }
    assert!(matches!(
        lab.hub.submit(&lab.tokens[0], &lab.frame_at(60)),
        Err(Error::Rate)
    ));
    let mut ack = Ack {
        room: ROOM.into(),
        position: 2,
        read: false,
    };
    assert!(lab.hub.ack(&lab.tokens[1], &ack).is_err());
    assert!(matches!(
        lab.hub.pull(
            &lab.tokens[1],
            &Pull {
                room: ROOM.into(),
                after: 59
            }
        ),
        Err(Error::Missing)
    ));
    let page = lab.pull(1).unwrap();
    assert!(page.more && !page.items.is_empty());
    assert!(serde_json::to_vec(&page).unwrap().len() <= PAGE_MAX);
    lab.hub.ack(&lab.tokens[1], &ack).unwrap();
    ack.read = true;
    ack.position = 1;
    lab.hub.ack(&lab.tokens[1], &ack).unwrap();
    let state = lab.hub.snapshot(&lab.tokens[0]).unwrap();
    let bob = &state.rooms[0].members[1];
    assert_eq!((bob.durable, bob.read), (2, 1));
    ack.position = 60;
    assert!(lab.hub.ack(&lab.tokens[1], &ack).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pinned_https_and_revoked_wss_never_expose_history() {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let lab = Lab::new();
    let addr: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let cert = Certificate::generate(addr.ip()).unwrap();
    assert!(Certificate::generate("0.0.0.0".parse().unwrap()).is_err());
    assert!(Certificate::generate("203.0.113.1".parse().unwrap()).is_err());
    let serve = transport::serve(lab.hub.clone(), addr, &cert)
        .await
        .unwrap();
    let client = |i: usize| Client::new(serve.addr, &cert.der, lab.tokens[i].clone()).unwrap();
    let bad = Client::new(
        serve.addr,
        &Certificate::generate(addr.ip()).unwrap().der,
        lab.tokens[0].clone(),
    )
    .unwrap();
    assert!(bad.connect().await.is_err());
    let unauth = Client::new(serve.addr, &cert.der, nonce().unwrap()).unwrap();
    assert!(matches!(
        unauth.call::<_, Snapshot>("state", &()).await,
        Err(Failure::Refused(401))
    ));
    let mut req = format!("wss://{}/lan/v1/watch", serve.addr)
        .into_client_request()
        .unwrap();
    req.headers_mut().insert(
        "authorization",
        format!("Bearer {}", lab.tokens[1]).parse().unwrap(),
    );
    let (mut socket, _) = tokio_tungstenite::client_async(req, client(1).connect().await.unwrap())
        .await
        .unwrap();
    let sender = client(0);
    let r: Received = sender.call("events", &lab.frame_at(0)).await.unwrap();
    let msg = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let notice: Notice = serde_json::from_str(msg.to_text().unwrap()).unwrap();
    assert_eq!(notice.position, r.position);
    assert!(!msg.to_text().unwrap().contains("合成"));
    lab.hub
        .change_member(&lab.tokens[0], ROOM, &lab.keys[1].device(), 1, false)
        .unwrap();
    let mut e = sample(&lab.keys[0].device(), 2);
    e.epoch = 2;
    sender
        .call::<_, Received>("events", &lab.frame(&e))
        .await
        .unwrap();
    assert!(matches!(
        client(1)
            .call::<_, Page>(
                "changes",
                &Pull {
                    room: ROOM.into(),
                    after: 0
                }
            )
            .await,
        Err(Failure::Refused(403))
    ));
    assert!(
        tokio::time::timeout(Duration::from_millis(250), socket.next())
            .await
            .is_err()
    );
    // 重新加入后保留成员变更提示，但不提示缺少原文权限的修订。
    lab.hub
        .change_member(&lab.tokens[0], ROOM, &lab.keys[1].device(), 2, true)
        .unwrap();
    let mut edit = sample(&lab.keys[0].device(), 4);
    edit.kind = Kind::Edit;
    edit.reply_to = Some(e.event_id);
    edit.epoch = 3;
    sender
        .call::<_, Received>("events", &lab.frame(&edit))
        .await
        .unwrap();
    let mut next = sample(&lab.keys[0].device(), 6);
    next.epoch = 3;
    let visible: Received = sender.call("events", &lab.frame(&next)).await.unwrap();
    for expected in [0, visible.position] {
        let frame = tokio::time::timeout(Duration::from_secs(5), socket.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let n: Notice = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        assert_eq!(n.position, expected);
    }
    serve.close().await;
    let closed = tokio::time::timeout(Duration::from_secs(2), socket.next())
        .await
        .unwrap();
    assert!(!matches!(closed,Some(Ok(ref msg)) if msg.is_text()));
}

#[test]
fn revocation_serializes_with_writes_and_never_leaks_a_new_event() {
    for _ in 0..10 {
        let lab = Lab::new();
        let start = std::sync::Barrier::new(2);
        let bob = lab.keys[1].device();
        let removed = &lab.tokens[1];
        let mut e = sample(&bob, 1);
        let frame = Submission {
            envelope: lab.keys[1].seal(&e).unwrap(),
            live: None,
        };
        let committed = std::thread::scope(|scope| {
            let writer = scope.spawn(|| {
                start.wait();
                lab.hub.submit(removed, &frame)
            });
            start.wait();
            lab.hub
                .change_member(&lab.tokens[0], ROOM, &bob, 1, false)
                .unwrap();
            match writer.join().unwrap() {
                Ok(_) => 1,
                Err(Error::Denied) => 0,
                _ => panic!("撤销和写入必须按事务顺序裁决"),
            }
        });
        e = sample(&lab.keys[0].device(), 0);
        e.epoch = 2;
        lab.hub.submit(&lab.tokens[0], &lab.frame(&e)).unwrap();
        assert_eq!(lab.pull(0).unwrap().items.len(), committed + 1);
        assert!(lab.pull(1).is_err());
        assert!(lab.hub.submit(removed, &frame).is_err());
        lab.hub
            .change_member(&lab.tokens[0], ROOM, &bob, 2, true)
            .unwrap();
        assert!(lab.pull(1).unwrap().items.is_empty());
    }
}

#[test]
fn direct_room_has_exactly_two_bound_participants_and_separate_history() {
    let lab = Lab::new();
    let devs = lab.keys.iter().map(Identity::device).collect::<Vec<_>>();
    let owner = &lab.tokens[0];
    let hub = &lab.hub;
    assert!(hub
        .create_room(owner, "dm", "私聊", &devs[1..], true)
        .is_err());
    assert!(hub
        .create_room(owner, "dm", "私聊", &devs[0..1], true)
        .is_err());
    hub.create_room(owner, "dm", "私聊", &devs[1..2], true)
        .unwrap();
    assert!(hub.change_member(owner, "dm", &devs[2], 1, true).is_err());
    let mut e = sample(&devs[0], 0);
    e.room = "dm".into();
    hub.submit(owner, &lab.frame(&e)).unwrap();
    assert!(lab.pull(1).unwrap().items.is_empty());
    let pull = Pull {
        room: "dm".into(),
        after: 0,
    };
    assert_eq!(hub.pull(&lab.tokens[1], &pull).unwrap().items.len(), 1);
    assert!(hub.pull(&lab.tokens[2], &pull).is_err());
    assert!(hub.snapshot(&lab.tokens[2]).unwrap().rooms.is_empty());
    let mut quoted = sample(&devs[0], 2);
    quoted.reply_to = Some(e.event_id);
    assert!(matches!(
        hub.submit(owner, &lab.frame(&quoted)),
        Err(Error::Missing)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn reused_tls_session_waits_for_http_driver_between_back_to_back_requests() {
    let lab = Lab::new();
    let addr: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let cert = Certificate::generate(addr.ip()).unwrap();
    let server = transport::serve(lab.hub.clone(), addr, &cert)
        .await
        .unwrap();
    let client = Client::new(server.addr, &cert.der, lab.tokens[0].clone()).unwrap();
    let frame = lab.frame_at(0);
    for i in 0..512 {
        let result: Received = client.call("events", &frame).await.unwrap();
        assert_eq!(result.position, 1);
        assert_eq!(result.duplicate, i != 0);
    }
    assert_eq!(lab.pull(1).unwrap().items.len(), 1);
    server.close().await;
}

#[test]
fn revisions_follow_the_original_membership_window_even_after_rejoining() {
    let lab = Lab::new();
    let alice = lab.keys[0].device();
    let bob = lab.keys[1].device();
    let new_member = lab.keys[2].device();
    let hub = &lab.hub;
    let t = &lab.tokens;
    let first = hub.submit(&t[0], &lab.frame_at(0)).unwrap();
    hub.change_member(&t[0], ROOM, &new_member, 1, true)
        .unwrap();
    let mut edit = sample(&alice, 2);
    edit.epoch = 2;
    edit.kind = Kind::Edit;
    edit.reply_to = Some(first.event_id.clone());
    let second = hub.submit(&t[0], &lab.frame(&edit)).unwrap();
    assert_eq!(lab.pull(1).unwrap().items.len(), 2);
    assert!(lab.pull(2).unwrap().items.is_empty());
    assert_eq!(hub.snapshot(&t[2]).unwrap().rooms[0].latest, first.position);
    assert_eq!(hub.snapshot(&t[0]).unwrap().rooms[0].receipts[0].total, 1);
    let mut quote = sample(&new_member, 4);
    quote.author = "outsider".into();
    quote.epoch = 2;
    quote.reply_to = Some(edit.event_id);
    let submission = Submission {
        envelope: lab.keys[2].seal(&quote).unwrap(),
        live: None,
    };
    assert!(hub.submit(&t[2], &submission).is_err());

    hub.change_member(&t[0], ROOM, &bob, 2, false).unwrap();
    hub.change_member(&t[0], ROOM, &bob, 3, true).unwrap();
    let mut retract = sample(&alice, 4);
    retract.kind = Kind::Retract;
    retract.epoch = 4;
    retract.reply_to = Some(first.event_id);
    retract.text.clear();
    let hidden = hub.submit(&t[0], &lab.frame(&retract)).unwrap();
    assert_eq!(hub.snapshot(&t[0]).unwrap().rooms[0].receipts[0].total, 0);
    assert_eq!(
        hub.snapshot(&t[1]).unwrap().rooms[0].latest,
        second.position
    );
    let mut fresh = sample(&alice, 6);
    fresh.epoch = 4;
    let visible = hub.submit(&t[0], &lab.frame(&fresh)).unwrap();
    for i in [1, 2] {
        let page = lab.pull(i).unwrap();
        assert!(!page.more);
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].position, visible.position);
        let ack = |position| {
            hub.ack(
                &t[i],
                &Ack {
                    room: ROOM.into(),
                    position,
                    read: true,
                },
            )
        };
        assert!(ack(hidden.position).is_err());
        ack(visible.position).unwrap();
    }
    let snapshot = hub.snapshot(&t[0]).unwrap();
    let receipts = &snapshot.rooms[0].receipts;
    assert_eq!((receipts[0].saved, receipts[0].read), (2, 2));
    assert_eq!(receipts[2].saved, 0);
    assert_eq!(lab.pull(0).unwrap().items.len(), 4);
}
