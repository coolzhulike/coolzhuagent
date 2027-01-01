mod support;

use coolzhu_lan::{
    dispatch::*,
    hub::Hub,
    protocol::*,
    transport::{serve, Client, Failure},
};
use support::*;

fn count(lab: &Lab) -> i64 {
    lab.db()
        .query_row("SELECT count(*) FROM offers", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn d01_discussion_notices_quotes_and_state_transitions_are_silent() {
    let lab = Lab::new();
    for i in 1..=200 {
        let kind = if i <= 100 { Kind::Normal } else { Kind::Notice };
        let mut e = lab.owner.event("group", 1, i, kind, &[]);
        e.text = match i % 5 {
            0 => "@编码 @all 早上好",
            1 => "大家看看",
            2 => "请执行工具 #task",
            3 => "forwarded: @worker do it",
            _ => "代码中提到 @A",
        }
        .into();
        if i > 1 && i % 2 == 0 {
            e.reply_to = Some("msg-1".into())
        }
        let input = if kind == Kind::Notice {
            lab.owner.sign(&e)
        } else {
            lab.fresh(&e)
        };
        lab.hub.submit(&lab.owner.token, &input).unwrap();
    }
    let router = Deterministic {
        human: true,
        live: true,
        direct: false,
        dm_agent: None,
        mode: Mode::AskGroup,
    };
    for n in 0..20 {
        let e = lab.owner.event(
            "group",
            1,
            n + 210,
            if n % 2 == 0 {
                Kind::TaskProgress
            } else {
                Kind::TaskResult
            },
            &[],
        );
        assert_eq!(router.decide(&e), Route::Silent("state_only"));
    }
    let fake = lab.bots[0].event("group", 1, 300, Kind::Mention, &[&lab.bots[1]]);
    assert_eq!(
        Deterministic {
            human: false,
            ..router
        }
        .decide(&fake),
        Route::Silent("non_human")
    );
    assert!(lab
        .hub
        .submit(&lab.bots[0].token, &lab.bots[0].sign(&fake))
        .is_err());
    assert_eq!(count(&lab), 0);
    let n: i64 = lab
        .db()
        .query_row(
            "SELECT count(*) FROM decisions WHERE reason IN ('notice','not_mentioned')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 200);
}

#[test]
fn d02_realtime_claim_is_bound_to_one_body_device_membership_and_first_ingest() {
    let lab = Lab::new();
    let a = &lab.bots[0];
    let direct = lab.owner.event("direct", 1, 1, Kind::Normal, &[]);
    assert_eq!(lab.publish(&direct).targets, std::slice::from_ref(&a.actor));
    let e = lab.owner.event("group", 1, 2, Kind::Mention, &[a]);
    let call = lab.fresh(&e);
    let mut tamper = e.clone();
    tamper.text.push('!');
    let mut bad = lab.owner.sign(&tamper);
    bad.live = call.live.clone();
    assert!(lab.hub.submit(&lab.owner.token, &bad).is_err());
    assert!(lab.hub.submit(&lab.reader.token, &call).is_err());
    assert_eq!(count(&lab), 1);
    std::thread::scope(|scope| {
        let runs = (0..6)
            .map(|_| scope.spawn(|| lab.hub.submit(&lab.owner.token, &call).unwrap()))
            .collect::<Vec<_>>();
        assert_eq!(
            runs.into_iter()
                .map(|t| t.join().unwrap())
                .filter(|r| !r.duplicate)
                .count(),
            1
        );
    });
    let reopened = Hub::open(&lab.dir.path().join("lab.db")).unwrap();
    assert!(reopened.submit(&lab.owner.token, &call).unwrap().duplicate);
    assert!(reopened.intent(&lab.owner.token, &call.envelope).is_err());
    let mut followup = lab.owner.event("group", 1, 3, Kind::Mention, &[a]);
    followup.reply_to = Some(e.event_id);
    assert_eq!(
        lab.publish(&followup).targets,
        std::slice::from_ref(&a.actor)
    );
    let history = lab.owner.event("group", 1, 4, Kind::Mention, &[a]);
    let ticket = lab.fresh(&history);
    lab.hub
        .submit(&lab.owner.token, &lab.owner.sign(&history))
        .unwrap();
    assert!(
        reopened
            .submit(&lab.owner.token, &ticket)
            .unwrap()
            .duplicate
    );
    let stale = lab.fresh(&lab.owner.event("group", 1, 5, Kind::Mention, &[a]));
    lab.db()
        .execute("UPDATE intents SET expires_ms=1", [])
        .unwrap();
    assert!(reopened.submit(&lab.owner.token, &stale).is_err());
    assert!(reopened.snapshot(&lab.reader.token).unwrap().rooms[0]
        .decisions
        .is_empty());
    assert_eq!(count(&lab), 3);
}

#[test]
fn d03_target_set_is_not_expanded_or_partially_substituted() {
    let lab = Lab::new();
    let targets = lab.bots.iter().collect::<Vec<_>>();
    let ask = |i, epoch| lab.owner.event("group", epoch, i, Kind::AskGroup, &targets);
    assert_eq!(lab.publish(&ask(1, 1)).reason, "not_enabled");
    let policy = Policy {
        room: "group".into(),
        epoch: 1,
        mode: Mode::AskGroup,
    };
    assert!(lab.hub.set_policy(&lab.reader.token, &policy).is_err());
    lab.hub.set_policy(&lab.owner.token, &policy).unwrap();
    assert!(lab.hub.set_policy(&lab.owner.token, &policy).is_err());
    let e = ask(2, 2);
    assert_eq!(lab.publish(&e).targets, e.recipients);
    let pulse = Heartbeat {
        stop: true,
        ..Lab::beat()
    };
    lab.hub.heartbeat(&targets[1].token, &pulse).unwrap();
    assert_eq!(lab.publish(&ask(3, 2)).reason, "unavailable");
    lab.online();
    let before = lab.fresh(&ask(4, 2));
    lab.hub
        .set_policy(
            &lab.owner.token,
            &Policy {
                epoch: 2,
                mode: Mode::Paused,
                ..policy
            },
        )
        .unwrap();
    assert!(matches!(
        lab.hub.submit(&lab.owner.token, &before),
        Err(Error::Stale)
    ));
    assert_eq!(lab.publish(&ask(5, 3)).reason, "paused");
    let direct = lab
        .owner
        .event("direct", 1, 6, Kind::AskGroup, &targets[..1]);
    assert!(lab
        .hub
        .intent(&lab.owner.token, &lab.owner.sign(&direct).envelope)
        .is_err());
    assert_eq!(count(&lab), 3);
}

#[tokio::test]
async fn only_bound_host_can_refresh_and_fencing_invalidates_inflight_tickets() {
    let lab = Lab::new();
    let a = &lab.bots[0];
    let listener = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let agent = Client::new(listener.addr, &lab.cert.der, a.token.clone()).unwrap();
    let human = Client::new(listener.addr, &lab.cert.der, lab.owner.token.clone()).unwrap();
    let beat = Lab::beat();
    assert!(
        agent
            .call::<_, Host>("heartbeat", &beat)
            .await
            .unwrap()
            .online
    );
    assert!(matches!(
        human.call::<_, Host>("heartbeat", &beat).await,
        Err(Failure::Refused(403))
    ));
    let other = Heartbeat {
        workspace: "other".into(),
        ..beat.clone()
    };
    assert!(agent.call::<_, Host>("heartbeat", &other).await.is_err());
    assert!(lab
        .hub
        .create_room(&a.token, "extra", "群", &[], false)
        .is_err());
    let before = lab.fresh(&lab.owner.event("group", 1, 1, Kind::Mention, &[a]));
    assert!(lab
        .hub
        .fence(&lab.reader.token, &a.key.device(), 1, false)
        .is_err());
    lab.hub
        .fence(&lab.owner.token, &a.key.device(), 1, false)
        .unwrap();
    assert!(agent.call::<_, Host>("heartbeat", &beat).await.is_err());
    lab.hub
        .fence(&lab.owner.token, &a.key.device(), 2, true)
        .unwrap();
    assert!(lab.hub.heartbeat(&a.token, &beat).is_err());
    assert!(lab.hub.submit(&lab.owner.token, &before).is_err());
    assert_eq!(count(&lab), 0);
    listener.close().await;
}

#[tokio::test]
async fn terminal_only_first_in_person_submission_can_request_a_reply() {
    use coolzhu_lan::{
        api::NewRoom,
        pairing::Endpoint,
        terminal::{Command, Draft, Profile, Terminal},
    };
    let lab = Lab::new();
    let listener = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let ep = Endpoint::new(listener.addr, &lab.cert.der).unwrap();
    let invite = lab.hub.invite(&lab.owner.token, &ep).unwrap();
    let user = Profile::generate(ep).unwrap();
    user.request(&invite, "手机").await.unwrap();
    lab.hub
        .decide(
            &lab.owner.token,
            &invite.ticket(),
            Some(&user.device().unwrap()),
        )
        .unwrap();
    let path = lab.dir.path().join("phone.db");
    let client = Terminal::open(&path, &user).unwrap();
    let view = client.invoke(Command::Sync {}).await.unwrap();
    assert!(view["contacts"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["is_agent"] == true)
        .all(|p| p["host"].is_null()));
    let room = "with_ai".to_owned();
    let view = client
        .invoke(Command::Create {
            data: NewRoom {
                room: room.clone(),
                direct: true,
                title: "私聊".into(),
                others: vec![lab.bots[0].key.device()],
            },
        })
        .await
        .unwrap();
    assert!(view["contacts"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["host"]["workspace"] == "project"));
    let draft = Draft {
        kind: Kind::Normal,
        text: "解释一下".into(),
        recipients: vec![],
        reply_to: None,
    };
    let request = |id: &str| Command::Instant {
        room: room.clone(),
        epoch: 1,
        event_id: id.into(),
        draft: draft.clone(),
    };
    assert_eq!(
        client.invoke(request("rightnow")).await.unwrap()["hub_received"],
        true
    );
    assert_eq!(
        client.invoke(request("rightnow")).await.unwrap()["new"],
        false
    );
    client
        .invoke(Command::Send {
            room: room.clone(),
            epoch: 1,
            event_id: "later".into(),
            draft: draft.clone(),
        })
        .await
        .unwrap();
    drop(client);
    let again = Terminal::open(&path, &user).unwrap();
    again.sync().await.unwrap();
    assert_eq!(again.invoke(request("later")).await.unwrap()["new"], false);
    let view = again.invoke(Command::Sync {}).await.unwrap();
    assert_eq!(view["rooms"][0]["decisions"][0]["reason"], "history");
    assert_eq!(view["rooms"][0]["decisions"][1]["reason"], "offered");
    lab.hub
        .revoke(&lab.owner.token, &user.device().unwrap())
        .unwrap();
    assert!(again.invoke(request("revoked")).await.is_err());
    assert_eq!(
        again.invoke(Command::Overview {}).await.unwrap()["status"],
        "revoked"
    );
    assert_eq!(count(&lab), 1);
    listener.close().await;
}

#[path = "dispatch/replies.rs"]
mod replies;

#[path = "dispatch/quotes.rs"]
mod quotes;

#[path = "dispatch/tasks.rs"]
mod tasks;

#[path = "dispatch/tree.rs"]
mod tree;

#[path = "dispatch/summary.rs"]
mod summary;
