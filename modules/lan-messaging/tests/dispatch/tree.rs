use super::replies::Counter;
use super::*;
use coolzhu_lan::host::Worker;
use std::{sync::Arc, time::Duration};

impl Lab {
    fn plan(&self, nested: bool) -> Event {
        for i in 0..3 {
            self.grant(&self.owner, i, 1 + i as i64, true);
        }
        let mut e = self.task_event(1, 4);
        let d = e.delegation.as_mut().unwrap();
        d.assistants = (1..3)
            .map(|i| Assistant {
                agent: self.bots[i].actor.clone(),
                generation: 1,
                via: (nested && i == 2).then(|| self.bots[1].actor.clone()),
            })
            .collect();
        e
    }
    async fn offered(&self, i: usize) {
        tokio::time::timeout(Duration::from_secs(7), async {
            loop {
                if !self
                    .hub
                    .work(&self.bots[i].token, &Self::beat())
                    .unwrap()
                    .is_empty()
                {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
        })
        .await
        .expect("协作者未收到目标任务")
    }
}

async fn accept(worker: &Worker, expected: usize) {
    assert!(worker.cycle().await.unwrap());
    let review = worker.reviews().await.unwrap().remove(0);
    assert_eq!(review.assistants.len(), expected);
    worker
        .decide(&Approval {
            challenge: review.challenge,
            allow: true,
        })
        .await
        .unwrap();
}

fn start(worker: &Arc<Worker>) -> tokio::task::JoinHandle<()> {
    let worker = worker.clone();
    tokio::spawn(async move {
        assert!(
            tokio::time::timeout(Duration::from_secs(15), worker.cycle())
                .await
                .unwrap()
                .unwrap()
        )
    })
}

#[test]
fn tree_requires_exact_acyclic_scoped_plan_and_an_approved_parent() {
    let lab = Lab::new();
    let bots = &lab.bots;
    let e = lab.plan(true);
    for index in 0..4 {
        let mut invalid = e.clone();
        let plan = &mut invalid.delegation.as_mut().unwrap().assistants;
        match index {
            0 => plan[0].agent = bots[0].actor.clone(),
            1 => plan[1].agent = bots[1].actor.clone(),
            2 => plan[0].via = Some(bots[2].actor.clone()),
            _ => plan[1].via = Some("missing".into()),
        }
        assert!(lab.owner.key.seal(&invalid).is_err());
    }
    let mut stale = e.clone();
    stale.delegation.as_mut().unwrap().assistants[0].generation = 2;
    assert!(lab
        .hub
        .intent(&lab.owner.token, &lab.owner.sign(&stale).envelope)
        .is_err());
    let a = &bots[0];
    assert!(child(&e, &a.actor, &a.key.device(), &bots[2].actor).is_err());
    let mut sub = child(&e, &a.actor, &a.key.device(), &bots[1].actor).unwrap();
    let request = a.key.seal(&sub).unwrap();
    assert!(lab.hub.child(&a.token, &request).is_err());
    lab.hub.task(&lab.owner.token, &lab.fresh(&e)).unwrap();
    assert!(lab.hub.child(&a.token, &request).is_err());
    assert!(lab.hub.child(&bots[1].token, &request).is_err());
    sub.text = "改成其他目标".into();
    assert!(lab.hub.child(&a.token, &a.key.seal(&sub).unwrap()).is_err());
    sub.room = "direct".into();
    assert!(lab.hub.child(&a.token, &a.key.seal(&sub).unwrap()).is_err());
    assert_eq!(count(&lab), 1);
}

async fn complete_tree(nested: bool) {
    let lab = Lab::new();
    let provider = Counter::start(0).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let a = Arc::new(lab.worker(&server, provider.port, 0).await);
    let b = Arc::new(lab.worker(&server, provider.port, 1).await);
    let c = lab.worker(&server, provider.port, 2).await;
    let e = lab.plan(nested);
    lab.hub.task(&lab.owner.token, &lab.fresh(&e)).unwrap();
    accept(&a, 2).await;
    let parent = start(&a);
    lab.offered(1).await;
    let bot = &lab.bots[0];
    let sub = child(&e, &bot.actor, &bot.key.device(), &lab.bots[1].actor).unwrap();
    let signed = bot.key.seal(&sub).unwrap();
    let duplicate = lab.hub.child(&bot.token, &signed).unwrap();
    assert_eq!(duplicate.slot.id, task_key("group", &sub.event_id));
    assert_eq!(count(&lab), 2);
    assert_eq!(provider.calls(), 0);
    accept(&b, nested as usize).await;
    let second = start(&b);
    lab.offered(2).await;
    assert_eq!(provider.calls(), (!nested) as usize);
    accept(&c, 0).await;
    assert!(c.cycle().await.unwrap());
    second.await.unwrap();
    parent.await.unwrap();
    let cards = lab.cards("group");
    assert_eq!(cards.len(), 3);
    for card in cards {
        assert_eq!(card.state, State::Succeeded);
        let d = card.detail.unwrap();
        assert_eq!(d.root, e.event_id);
        assert_eq!(d.owner, lab.owner.key.device());
        assert_eq!((d.calls, d.charged), (3, 63));
    }
    assert_eq!(
        lab.hub.child(&bot.token, &signed).unwrap().state,
        State::Succeeded
    );
    for worker in [&*a, &*b, &c] {
        assert!(!worker.cycle().await.unwrap());
    }
    assert_eq!(provider.calls(), 3);
    let q = StatusQuery {
        room: "group".into(),
        id: None,
    };
    assert!(lab.hub.status(&lab.reader.token, &q).unwrap().is_empty());
    assert_eq!(lab.hub.status(&lab.bots[2].token, &q).unwrap().len(), 1);
    assert_eq!(
        lab.hub.status(&lab.bots[0].token, &q).unwrap().len(),
        if nested { 2 } else { 3 }
    );
    assert_eq!(lab.hub.activity(&lab.owner.token).unwrap().len(), 3);
    lab.grant(&lab.owner, 1, 4, false);
    lab.grant(&lab.owner, 1, 5, true);
    for who in [&lab.owner, &lab.bots[0], &lab.bots[1], &lab.bots[2]] {
        assert!(lab.hub.activity(&who.token).unwrap().is_empty());
        assert!(lab.hub.status(&who.token, &q).unwrap().is_empty());
    }
    server.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_siblings_keep_the_original_scope_and_share_one_budget() {
    complete_tree(false).await
}
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn depth_two_waits_for_each_separate_local_approval() {
    complete_tree(true).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cancellation_reaches_all_descendants_and_waits_for_last_host() {
    let lab = Lab::new();
    let model = Counter::start(0).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let a = Arc::new(lab.worker(&server, model.port, 0).await);
    let b = Arc::new(lab.worker(&server, model.port, 1).await);
    let c = lab.worker(&server, model.port, 2).await;
    let e = lab.plan(true);
    let root = lab.hub.task(&lab.owner.token, &lab.fresh(&e)).unwrap();
    accept(&a, 2).await;
    let first = start(&a);
    lab.offered(1).await;
    accept(&b, 1).await;
    let second = start(&b);
    lab.offered(2).await;
    assert!(c.cycle().await.unwrap());
    let pending = c.reviews().await.unwrap().remove(0);
    assert_eq!(
        lab.cancel_as(&lab.owner, &root).unwrap().state,
        State::CancelRequested
    );
    assert!(c
        .decide(&Approval {
            challenge: pending.challenge,
            allow: true
        })
        .await
        .is_err());
    tokio::time::sleep(Duration::from_millis(450)).await;
    assert!(lab
        .cards("group")
        .iter()
        .all(|r| r.state == State::CancelRequested));
    assert!(c.cycle().await.unwrap());
    second.await.unwrap();
    first.await.unwrap();
    assert!(lab
        .cards("group")
        .iter()
        .all(|r| r.state == State::Cancelled));
    assert_eq!(model.calls(), 0);
    server.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn exhausted_root_budget_rejects_before_child_model_or_parent_synthesis() {
    let lab = Lab::new();
    let model = Counter::start(0).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let a = Arc::new(lab.worker(&server, model.port, 0).await);
    let b = lab.worker(&server, model.port, 1).await;
    let e = lab.plan(true);
    let root = lab.hub.task(&lab.owner.token, &lab.fresh(&e)).unwrap();
    accept(&a, 2).await;
    let first = start(&a);
    lab.offered(1).await;
    accept(&b, 1).await;
    assert_eq!(
        lab.db()
            .execute(
                "UPDATE reservations SET reserved=32768 WHERE id=?1",
                [&root.slot.id]
            )
            .unwrap(),
        1
    );
    assert!(b.cycle().await.unwrap());
    first.await.unwrap();
    assert_eq!(count(&lab), 2);
    for card in lab.cards("group") {
        assert_eq!(
            card.state,
            if card.slot == root.slot {
                State::Failed
            } else {
                State::Rejected
            }
        );
        let d = card.detail.unwrap();
        assert_eq!((d.calls, d.charged), (1, 32768));
    }
    assert_eq!(model.calls(), 0);
    server.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "显式指定本机隔离文本模型的端口"]
async fn real_model_via_pinned_hub_and_three_separate_approvals() {
    let port = std::env::var("LAN_TEST_MODEL_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let lab = Lab::new();
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let a = lab.worker(&server, port, 0).await;
    let b = lab.worker(&server, port, 1).await;
    let c = lab.worker(&server, port, 2).await;
    let mut event = lab.plan(true);
    event.text = "计算 3 加 5，只需要结果。".into();
    event.delegation.as_mut().unwrap().deliverable = "一个阿拉伯数字".into();
    let request = lab.fresh(&event);
    let first = lab.hub.task(&lab.owner.token, &request).unwrap();
    let now = std::time::Instant::now();
    async fn run(lab: &Lab, i: usize, worker: &Worker, expected: usize) {
        lab.offered(i).await;
        accept(worker, expected).await;
        assert!(worker.cycle().await.unwrap());
    }
    tokio::join!(
        run(&lab, 0, &a, 2),
        run(&lab, 1, &b, 1),
        run(&lab, 2, &c, 0)
    );
    let cards = lab.hub.activity(&lab.owner.token).unwrap();
    assert_eq!(cards.len(), 3);
    let charged: i64 = cards
        .iter()
        .map(|card| {
            card.usage
                .map_or(8192, |u| i64::from(u.input) + i64::from(u.output))
        })
        .sum();
    for card in cards {
        assert_eq!(card.state, State::Succeeded);
        assert!(!card.text.trim().is_empty());
        let d = card.detail.unwrap();
        assert_eq!(d.root, event.event_id);
        assert_eq!((d.calls, d.charged, d.approved), (3, charged, Some(true)));
    }
    println!(
        "三宿主两层委派合计 3 次，根账本计入 {charged} Token，耗时 {}ms",
        now.elapsed().as_millis()
    );
    let duplicate = lab.hub.task(&lab.owner.token, &request).unwrap();
    assert_eq!(duplicate.slot, first.slot);
    assert_eq!(duplicate.state, State::Succeeded);
    for worker in [&a, &b, &c] {
        assert!(!worker.cycle().await.unwrap());
    }
    assert!(lab.hub.activity(&lab.reader.token).unwrap().is_empty());
    server.close().await;
}
