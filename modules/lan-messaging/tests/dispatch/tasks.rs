use super::replies::Counter;
use super::*;
use coolzhu_lan::api::Pull;
use std::time::Duration;

impl Lab {
    pub fn grant(&self, who: &Device, i: usize, epoch: i64, allow: bool) {
        self.hub
            .permission(
                &self.owner.token,
                &Permission {
                    room: "group".into(),
                    requester: who.key.device(),
                    agent: self.bots[i].actor.clone(),
                    epoch,
                    allow,
                },
            )
            .unwrap();
    }
    pub fn task_event(&self, seq: i64, epoch: i64) -> Event {
        let mut e = self
            .owner
            .event("group", epoch, seq, Kind::TaskRequest, &[&self.bots[0]]);
        e.delegation = Some(Delegation {
            assistants: vec![],
            root: e.event_id.clone(),
            parent: None,
            task: e.event_id.clone(),
            workspace: "project".into(),
            generation: 1,
            expires_ms: e.created_ms + TASK_MS,
            deliverable: "一段文字".into(),
        });
        e
    }
    pub fn submit_task(&self, seq: i64, epoch: i64) -> Card {
        let event = self.task_event(seq, epoch);
        self.hub
            .task(&self.owner.token, &self.fresh(&event))
            .unwrap()
    }
    pub fn cancel_as(&self, who: &Device, card: &Card) -> Result<Card> {
        self.hub.cancel(
            &who.token,
            &who.key.attest(&Cancel {
                id: card.slot.id.clone(),
                room: card.slot.room.clone(),
                requester: who.key.device(),
                epoch: card.slot.epoch,
                run: card.run.clone(),
            })?,
        )
    }
}

#[test]
fn tasks_use_dedicated_access_checks_and_are_not_room_history() {
    let lab = Lab::new();
    let owner = &lab.owner;
    let invalid = |e: &Event| {
        lab.hub
            .intent(&owner.token, &owner.sign(e).envelope)
            .is_err()
    };
    assert!(invalid(&lab.task_event(1, 1)));
    lab.grant(owner, 0, 1, true);
    let mut malformed = lab.task_event(1, 2);
    malformed.delegation.as_mut().unwrap().generation = 2;
    assert!(invalid(&malformed));
    malformed.delegation.as_mut().unwrap().generation = 1;
    malformed.delegation.as_mut().unwrap().workspace = "elsewhere".into();
    assert!(invalid(&malformed));
    malformed.delegation.as_mut().unwrap().workspace = "../secret".into();
    assert!(owner.key.seal(&malformed).is_err());
    let e = lab.task_event(1, 2);
    let request = lab.fresh(&e);
    assert!(lab.hub.submit(&owner.token, &request).is_err());
    assert!(lab.hub.task(&owner.token, &owner.sign(&e)).is_err());
    let first = lab.hub.task(&owner.token, &request).unwrap();
    let next = lab.hub.task(&owner.token, &request).unwrap();
    assert_eq!(first.slot, next.slot);
    assert_eq!(first.state, State::Offered);
    assert!(lab.hub.intent(&owner.token, &request.envelope).is_err());
    let mut other = e.clone();
    other.text.push('!');
    assert!(lab.hub.task(&owner.token, &owner.sign(&other)).is_err());
    assert!(lab
        .hub
        .submit(
            &owner.token,
            &owner.sign(&owner.event("group", 2, 1, Kind::Normal, &[]))
        )
        .is_err());
    assert!(lab
        .hub
        .pull(
            &lab.reader.token,
            &Pull {
                room: "group".into(),
                after: 0
            }
        )
        .unwrap()
        .items
        .is_empty());
    let q = StatusQuery {
        room: "group".into(),
        id: None,
    };
    for who in [&lab.reader, &lab.bots[1]] {
        assert!(lab.hub.status(&who.token, &q).unwrap().is_empty());
        assert!(lab.cancel_as(who, &first).is_err());
    }
    for seq in 2..=6 {
        lab.submit_task(seq, 2);
    }
    assert!(invalid(&lab.task_event(7, 2)));
    assert_eq!(count(&lab), 6);
    lab.grant(owner, 0, 2, false);
    assert!(lab.cards("group").is_empty());
    assert!(lab
        .hub
        .work(&lab.bots[0].token, &Lab::beat())
        .unwrap()
        .is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn approval_is_bound_to_host_digest_run_and_scope_and_consumed_once() {
    let lab = Lab::new();
    let provider = Counter::start(0).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let worker = lab.worker(&server, provider.port, 0).await;
    lab.grant(&lab.owner, 0, 1, true);
    lab.submit_task(1, 2);
    assert!(worker.cycle().await.unwrap());
    assert_eq!(lab.cards("group")[0].state, State::WaitingApproval);
    assert_eq!(provider.calls(), 0);
    let review = worker.reviews().await.unwrap().remove(0);
    assert_eq!(review.goal, "测试问题 1");
    let decision = Approval {
        challenge: review.challenge,
        allow: true,
    };
    for field in [
        "generation",
        "fingerprint",
        "workspace",
        "target",
        "run",
        "requester",
        "action",
        "nonce",
        "task",
        "epoch",
    ] {
        let mut object = serde_json::to_value(&decision).unwrap();
        object["challenge"][field] = if field == "epoch" || field == "generation" {
            9.into()
        } else {
            "bad".into()
        };
        let tamper = serde_json::from_value(object).unwrap();
        assert!(worker.decide(&tamper).await.is_err());
    }
    assert!(lab
        .hub
        .approve(
            &lab.reader.token,
            &lab.reader.key.attest(&decision).unwrap()
        )
        .is_err());
    let (x, y) = tokio::join!(worker.decide(&decision), worker.decide(&decision));
    assert_ne!(x.is_ok(), y.is_ok());
    assert!(worker.cycle().await.unwrap());
    assert!(!worker.cycle().await.unwrap());
    assert_eq!(provider.calls(), 1);
    let result = lab.cards("group").remove(0);
    assert_eq!(result.state, State::Succeeded);
    let d = result.detail.unwrap();
    assert_eq!((d.calls, d.charged, d.approved), (1, 21, Some(true)));
    assert!(lab
        .hub
        .pull(
            &lab.reader.token,
            &Pull {
                room: "group".into(),
                after: 0
            }
        )
        .unwrap()
        .items
        .is_empty());
    assert!(worker.decide(&decision).await.is_err());
    server.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn cancellation_requires_host_cleanup_and_does_not_publish_a_late_answer() {
    let lab = Lab::new();
    let model = Counter::start(1600).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let worker = lab.worker(&server, model.port, 0).await;
    lab.grant(&lab.owner, 0, 1, true);
    let new_task = lab.submit_task(1, 2);
    assert_eq!(
        lab.cancel_as(&lab.owner, &new_task).unwrap().state,
        State::CancelRequested
    );
    worker.cycle().await.unwrap();
    assert_eq!(lab.cards("group")[0].state, State::Cancelled);
    assert_eq!(model.calls(), 0);
    lab.submit_task(2, 2);
    worker.cycle().await.unwrap();
    let challenge = worker.reviews().await.unwrap().remove(0).challenge;
    worker
        .decide(&Approval {
            challenge,
            allow: true,
        })
        .await
        .unwrap();
    let run = tokio::spawn(async move { worker.cycle().await });
    tokio::time::timeout(Duration::from_secs(5), async {
        while model.calls() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await
        }
    })
    .await
    .unwrap();
    let current = lab
        .cards("group")
        .into_iter()
        .find(|x| x.slot.message == "msg-2")
        .unwrap();
    assert_eq!(current.state, State::Running);
    assert_eq!(current.detail.as_ref().unwrap().charged, 8192);
    let cancelling = lab.cancel_as(&lab.owner, &current).unwrap();
    assert_eq!(cancelling.state, State::CancelRequested);
    assert_eq!(
        lab.cancel_as(&lab.owner, &current).unwrap().state,
        State::CancelRequested
    );
    run.await.unwrap().unwrap();
    let final_card = lab
        .cards("group")
        .into_iter()
        .find(|x| x.slot.message == "msg-2")
        .unwrap();
    assert_eq!(final_card.state, State::Cancelled);
    assert_eq!(final_card.text, "");
    assert_eq!(model.calls(), 1);
    assert_eq!(final_card.detail.as_ref().unwrap().charged, 21);
    server.close().await;
}

#[tokio::test]
async fn denied_revoked_late_and_restarted_approvals_make_no_request() {
    let lab = Lab::new();
    let provider = Counter::start(0).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let worker = lab.worker(&server, provider.port, 0).await;
    lab.grant(&lab.owner, 0, 1, true);
    let first = lab.submit_task(1, 2);
    worker.cycle().await.unwrap();
    let challenge = worker.reviews().await.unwrap().remove(0).challenge;
    worker
        .decide(&Approval {
            challenge,
            allow: false,
        })
        .await
        .unwrap();
    worker.cycle().await.unwrap();
    assert_eq!(
        lab.cards("group")
            .into_iter()
            .find(|c| c.slot.id == first.slot.id)
            .unwrap()
            .state,
        State::Rejected
    );
    let mut short = lab.task_event(2, 2);
    short.delegation.as_mut().unwrap().expires_ms = now_ms() - 1;
    assert!(lab
        .hub
        .intent(&lab.owner.token, &lab.owner.sign(&short).envelope)
        .is_err());

    lab.submit_task(3, 2);
    worker.cycle().await.unwrap();
    let pending = worker.reviews().await.unwrap().remove(0).challenge;
    let approval = Approval {
        challenge: pending,
        allow: true,
    };
    worker.decide(&approval).await.unwrap();
    drop(worker);
    let again = lab.worker(&server, provider.port, 0).await;
    again.cycle().await.unwrap();
    assert!(again.decide(&approval).await.is_err());
    assert!(lab
        .cards("group")
        .iter()
        .all(|c| c.state == State::Rejected));
    lab.submit_task(4, 2);
    again.cycle().await.unwrap();
    let approve = again.reviews().await.unwrap().remove(0).challenge;
    again
        .decide(&Approval {
            challenge: approve,
            allow: true,
        })
        .await
        .unwrap();
    lab.grant(&lab.owner, 0, 2, false);
    again.cycle().await.unwrap();
    assert!(again.reviews().await.unwrap().is_empty());
    assert_eq!(provider.calls(), 0);
    server.close().await;
}

async fn paired_request(
    lab: &Lab,
    server: &coolzhu_lan::transport::Listener,
) -> (
    coolzhu_lan::terminal::Profile,
    coolzhu_lan::terminal::TaskDraft,
) {
    use coolzhu_lan::{
        pairing::Endpoint,
        terminal::{Profile, TaskDraft},
    };
    let ep = Endpoint::new(server.addr, &lab.cert.der).unwrap();
    let code = lab.hub.invite(&lab.owner.token, &ep).unwrap();
    let user = Profile::generate(ep).unwrap();
    let id = user.device().unwrap();
    user.request(&code, "移动用户").await.unwrap();
    lab.hub
        .decide(&lab.owner.token, &code.ticket(), Some(&id))
        .unwrap();
    lab.hub
        .change_member(&lab.owner.token, "group", &id, 1, true)
        .unwrap();
    let target = lab.bots[0].actor.clone();
    lab.hub
        .permission(
            &lab.owner.token,
            &Permission {
                room: "group".into(),
                epoch: 2,
                requester: id.clone(),
                agent: target.clone(),
                allow: true,
            },
        )
        .unwrap();
    let data = TaskDraft {
        assistants: vec![],
        room: "group".into(),
        epoch: 3,
        event_id: nonce().unwrap(),
        target,
        workspace: "project".into(),
        generation: 1,
        goal: "核对一句话".into(),
        deliverable: "文字说明".into(),
        confirmed: false,
    };
    (user, data)
}

#[tokio::test]
async fn invalid_delegation_does_not_consume_the_request_number_or_create_a_recovery_hint() {
    use coolzhu_lan::terminal::{Command, Terminal};
    let lab = Lab::new();
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let (user, mut data) = paired_request(&lab, &server).await;
    let path = lab.dir.path().join("preflight.db");
    let client = Terminal::open(&path, &user).unwrap();
    client.sync().await.unwrap();
    data.confirmed = true;
    data.assistants = vec![Assistant {
        agent: lab.bots[1].actor.clone(),
        generation: 1,
        via: None,
    }];
    let empty = || {
        let db = rusqlite::Connection::open(&path).unwrap();
        let counts: (i64,i64) = db.query_row(
            "SELECT (SELECT count(*) FROM task_submissions), (SELECT count(*) FROM task_pending)",
            [], |r| Ok((r.get(0)?, r.get(1)?))
        ).unwrap();
        assert_eq!(counts, (0, 0));
        assert_eq!(count(&lab), 0);
    };
    // 协作者尚未获准。没有实际提交，就不能留下一条待查提示。
    assert!(client
        .invoke(Command::Task { data: data.clone() })
        .await
        .is_err());
    empty();
    lab.hub
        .permission(
            &lab.owner.token,
            &Permission {
                room: data.room.clone(),
                epoch: data.epoch,
                requester: user.device().unwrap(),
                agent: data.assistants[0].agent.clone(),
                allow: true,
            },
        )
        .unwrap();
    data.epoch += 1;
    client.sync().await.unwrap();
    let mut changed = data.clone();
    changed.assistants[0].generation += 1;
    assert!(client
        .invoke(Command::Task { data: changed })
        .await
        .is_err());
    empty();
    // 使用 UTF-8 字节边界，加入协作者的任务需要给后续回答留出汇总空间。
    let mut long = data.clone();
    long.goal = "审".repeat(700);
    assert!(client.invoke(Command::Task { data: long }).await.is_err());
    empty();
    let mut invalid = data.clone();
    invalid.deliverable = "说明\0文字".into();
    assert!(client
        .invoke(Command::Task { data: invalid })
        .await
        .is_err());
    empty();
    let receipt = client.invoke(Command::Task { data }).await.unwrap();
    assert_eq!(receipt["state"], "offered");
    assert_eq!(count(&lab), 1);
    server.close().await;
}

#[tokio::test]
async fn human_client_can_only_issue_fresh_confirmed_in_scope_tasks_and_check_original() {
    use coolzhu_lan::{
        dispatch::StatusQuery,
        terminal::{Command, Terminal},
    };
    let lab = Lab::new();
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let (user, mut data) = paired_request(&lab, &server).await;
    let path = lab.dir.path().join("tasks.db");
    let client = Terminal::open(&path, &user).unwrap();
    client.sync().await.unwrap();
    assert!(client
        .invoke(Command::Task { data: data.clone() })
        .await
        .is_err());
    data.confirmed = true;
    let first = client
        .invoke(Command::Task { data: data.clone() })
        .await
        .unwrap();
    assert_eq!(first["state"], "offered");
    assert_eq!(first["detail"]["goal"], data.goal);
    let visible = client.invoke(Command::Activity {}).await.unwrap();
    assert_eq!(visible[0]["slot"], first["slot"]);
    for known in [true, false] {
        let id = if known {
            data.event_id.clone()
        } else {
            nonce().unwrap()
        };
        let rows = client
            .invoke(Command::LookupTask {
                room: data.room.clone(),
                event_id: id,
            })
            .await
            .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), usize::from(known));
        if known {
            assert_eq!(rows[0]["slot"], first["slot"])
        }
    }
    assert_eq!(count(&lab), 1);
    for who in [&lab.owner, &lab.reader, &lab.bots[1]] {
        assert!(lab.hub.activity(&who.token).unwrap().is_empty());
    }
    assert_eq!(lab.hub.activity(&lab.bots[0].token).unwrap().len(), 1);
    let task_id = first["slot"]["id"].as_str().unwrap().to_string();
    assert!(lab.cards("group").is_empty());
    drop(client);
    let restarted = Terminal::open(&path, &user).unwrap();
    assert!(restarted
        .invoke(Command::Task { data: data.clone() })
        .await
        .is_err());
    restarted.sync().await.unwrap();
    let view = restarted
        .invoke(Command::Task { data: data.clone() })
        .await
        .unwrap();
    assert_eq!(view["slot"], first["slot"]);
    data.goal.push('!');
    assert!(restarted.invoke(Command::Task { data }).await.is_err());
    let result = restarted
        .invoke(Command::Cancel {
            room: "group".into(),
            id: task_id.clone(),
            run: None,
        })
        .await
        .unwrap();
    assert_eq!(result["state"], "cancel_requested");
    let one = restarted
        .invoke(Command::Status {
            data: StatusQuery {
                room: "group".into(),
                id: Some(task_id),
            },
        })
        .await
        .unwrap();
    assert_eq!(one.as_array().unwrap().len(), 1);
    assert_eq!(count(&lab), 1);
    server.close().await;
}

#[tokio::test]
async fn pause_keeps_status_and_current_cancellation_but_not_approval_or_reissued_access() {
    let lab = Lab::new();
    let provider = Counter::start(0).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let a = lab.worker(&server, provider.port, 0).await;
    lab.grant(&lab.owner, 0, 1, true);
    lab.submit_task(1, 2);
    a.cycle().await.unwrap();
    let review = a.reviews().await.unwrap().remove(0);
    let card = lab.cards("group").remove(0);
    assert_eq!(card.state, State::WaitingApproval);
    let change = |mode, epoch| {
        lab.hub
            .set_policy(
                &lab.owner.token,
                &Policy {
                    room: "group".into(),
                    mode,
                    epoch,
                },
            )
            .unwrap()
    };
    change(Mode::Paused, 2);
    assert_eq!(lab.cards("group")[0].state, State::Unknown);
    assert!(a
        .decide(&Approval {
            challenge: review.challenge,
            allow: true
        })
        .await
        .is_err());
    assert!(lab.cancel_as(&lab.owner, &card).is_err());
    let request = lab
        .owner
        .key
        .attest(&Cancel {
            id: card.slot.id.clone(),
            room: "group".into(),
            requester: lab.owner.key.device(),
            epoch: 3,
            run: card.run.clone(),
        })
        .unwrap();
    assert_eq!(
        lab.hub.cancel(&lab.owner.token, &request).unwrap().state,
        State::CancelRequested
    );
    assert!(a.cycle().await.unwrap());
    assert_eq!(lab.cards("group")[0].state, State::Cancelled);
    change(Mode::Mentions, 3);
    lab.hub
        .change_member(
            &lab.owner.token,
            "group",
            &lab.reader.key.device(),
            4,
            false,
        )
        .unwrap();
    assert_eq!(lab.cards("group")[0].state, State::Cancelled);
    lab.grant(&lab.owner, 0, 5, false);
    lab.grant(&lab.owner, 0, 6, true);
    assert!(lab.cards("group").is_empty());
    let reopened = Hub::open(&lab.dir.path().join("lab.db")).unwrap();
    let query = StatusQuery {
        room: "group".into(),
        id: Some(card.slot.id),
    };
    for who in [&lab.owner, &lab.bots[0]] {
        assert!(reopened.status(&who.token, &query).unwrap().is_empty());
        assert!(reopened.activity(&who.token).unwrap().is_empty());
    }
    assert_eq!(provider.calls(), 0);
    server.close().await;
}

#[test]
fn leaving_then_rejoining_never_recovers_old_private_tasks() {
    let lab = Lab::new();
    lab.grant(&lab.owner, 0, 1, true);
    let card = lab.submit_task(1, 2);
    let bot = &lab.bots[0];
    for (epoch, add) in [(2, false), (3, true)] {
        lab.hub
            .change_member(&lab.owner.token, "group", &bot.key.device(), epoch, add)
            .unwrap();
    }
    lab.grant(&lab.owner, 0, 4, true);
    let query = StatusQuery {
        room: "group".into(),
        id: Some(card.slot.id),
    };
    assert!(lab.hub.status(&bot.token, &query).unwrap().is_empty());
    assert!(lab.cards("group").is_empty());
    lab.submit_task(2, 5);
    assert_eq!(lab.cards("group").len(), 1);
}

#[test]
fn disabled_host_can_lose_but_never_gain_scope() {
    let lab = Lab::new();
    let a = &lab.bots[0];
    lab.grant(&lab.owner, 0, 1, true);
    lab.submit_task(1, 2);
    lab.hub
        .fence(&lab.owner.token, &a.key.device(), 1, false)
        .unwrap();
    assert_eq!(lab.hub.activity(&lab.owner.token).unwrap().len(), 1);
    lab.grant(&lab.owner, 0, 3, false);
    assert!(lab.hub.activity(&lab.owner.token).unwrap().is_empty());
    let invalid = Permission {
        room: "group".into(),
        epoch: 4,
        requester: lab.owner.key.device(),
        agent: a.actor.clone(),
        allow: true,
    };
    assert!(lab.hub.permission(&lab.owner.token, &invalid).is_err());
}

#[tokio::test]
async fn lost_submission_before_network_and_after_receipt_survives_cold_start_without_resend() {
    use coolzhu_lan::terminal::{Command, Terminal};
    use serde_json::json;

    let lab = Lab::new();
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let addr = server.addr;
    let (user, mut data) = paired_request(&lab, &server).await;
    data.confirmed = true;
    let path = lab.dir.path().join("interrupted.db");
    let open = || Terminal::open(&path, &user).unwrap();
    let client = open();
    client.sync().await.unwrap();

    // 本机登记和待查提示必须同成同败。模拟本机写入提示失败。
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TRIGGER fail_hint BEFORE INSERT ON task_pending
        BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    let submit = || Command::Task { data: data.clone() };
    assert!(client.invoke(submit()).await.is_err());
    db.execute_batch("DROP TRIGGER fail_hint").unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM task_submissions", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(count(&lab), 0);
    // 取得在线快照后断开，第一次提交的原号持久保留。
    server.close().await;
    assert!(client.invoke(submit()).await.is_err());
    drop(client);
    let first = data.event_id.clone();
    let client = open();
    let offline = client.invoke(Command::Overview {}).await.unwrap();
    assert_eq!(offline["rooms"][0]["unconfirmed_tasks"], json!([first]));
    assert!(!offline.to_string().contains(&data.goal));
    let server = serve(lab.hub.clone(), addr, &lab.cert).await.unwrap();
    client.sync().await.unwrap();
    let lookup = |id: &str| Command::LookupTask {
        room: "group".into(),
        event_id: id.into(),
    };
    assert_eq!(client.invoke(lookup(&first)).await.unwrap(), json!([]));
    assert!(client.invoke(submit()).await.is_err());
    assert_eq!(count(&lab), 0);

    // Hub 已接纳，模拟在本地记录结果时失败。不能丢编号，也不能再请求接纳。
    let mut second = data.clone();
    second.event_id = nonce().unwrap();
    db.execute_batch(
        "CREATE TRIGGER lose_receipt BEFORE DELETE ON task_pending
        BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    assert!(client
        .invoke(Command::Task {
            data: second.clone()
        })
        .await
        .is_err());
    assert_eq!(count(&lab), 1);
    drop(client);
    db.execute_batch("DROP TRIGGER lose_receipt").unwrap();
    let client = open();
    client.sync().await.unwrap();
    let pending = client.invoke(Command::Overview {}).await.unwrap();
    assert_eq!(
        pending["rooms"][0]["unconfirmed_tasks"],
        json!([second.event_id, first])
    );
    assert!(pending["rooms"][0]["stats"]
        .get("unconfirmed_tasks")
        .is_none());
    let known = client.invoke(lookup(&second.event_id)).await.unwrap();
    assert_eq!(known[0]["slot"]["message"], second.event_id);
    let left = client.invoke(Command::Overview {}).await.unwrap();
    assert_eq!(left["rooms"][0]["unconfirmed_tasks"], json!([first]));
    let cleared = client
        .invoke(Command::DismissTaskHint {
            room: "group".into(),
            event_id: first.clone(),
        })
        .await
        .unwrap();
    assert_eq!(cleared["rooms"][0]["unconfirmed_tasks"], json!([]));
    assert!(client.invoke(submit()).await.is_err());
    let same = client.invoke(Command::Task { data: second }).await.unwrap();
    assert_eq!(same, known[0]);
    assert_eq!(count(&lab), 1);
    assert_eq!(
        db.query_row("SELECT count(*) FROM task_submissions", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    server.close().await;
}
