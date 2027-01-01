use super::*;
use axum::{body::Body, http::HeaderMap, routing::post, Json, Router};
use coolzhu_lan::{
    api::Pull,
    host::{Config, Worker},
    transport::Listener,
};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

pub(super) struct Counter {
    pub port: u16,
    calls: Arc<AtomicUsize>,
    prompts: Arc<std::sync::Mutex<Vec<String>>>,
    server: tokio::task::JoinHandle<()>,
}
impl Drop for Counter {
    fn drop(&mut self) {
        self.server.abort()
    }
}
impl Counter {
    pub async fn start(delay_ms: u64) -> Self {
        Self::with_finish(delay_ms, "stop", true).await
    }
    async fn with_finish(delay_ms: u64, reason: &'static str, done: bool) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let prompts = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = prompts.clone();
        let routes=Router::new().route("/v1/chat/completions",post(move |headers:HeaderMap,Json(body):Json<Value>|{
            let captured=captured.clone();
            let counter=counter.clone();
            async move{
                assert!(!headers.contains_key("authorization"));
                assert!(body["tools"].is_null());
                assert_eq!(body["messages"].as_array().unwrap().len(),1);
                assert_eq!(body["messages"][0]["role"],"user");
                assert_eq!(body["max_tokens"],512);
                captured.lock().unwrap().push(body["messages"][0]["content"].as_str().unwrap().to_string());
                counter.fetch_add(1,Ordering::SeqCst);
                let chunk=|v|format!("data: {v}\r\n\r\n");
                let one=chunk(json!({"choices":[{"delta":{"content":"第一段","reasoning_content":"私密调试内容"}}]}));
                let mut two=chunk(json!({"choices":[{"delta":{"content":"已完成"},"finish_reason":reason}]}))+
                    &chunk(json!({"choices":[],"usage":{"prompt_tokens":14,"completion_tokens":7}}));
                if done {two.push_str("data: [DONE]\n\n");}
                Body::from_stream(futures_util::stream::unfold((0,one,two),move |(i,one,two)|async move{
                    if i>1{return None}
                    if i==1 {tokio::time::sleep(Duration::from_millis(delay_ms)).await}
                    let data=if i==0{one.clone()}else{two.clone()};
                    Some((Ok::<_,std::convert::Infallible>(data),(i+1,one,two)))
                }))
            }
        }));
        let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
        Self {
            port,
            calls,
            prompts,
            server,
        }
    }
    pub(super) fn prompts(&self) -> Vec<String> {
        self.prompts.lock().unwrap().clone()
    }
    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

#[tokio::test]
async fn output_limit_preserves_usage_without_signing_a_partial_answer_or_retrying() {
    for (done, expected) in [(false, State::Unknown), (true, State::Failed)] {
        let lab = Lab::new();
        let provider = Counter::with_finish(0, "length", done).await;
        let server = serve(lab.hub.clone(), lab.address, &lab.cert)
            .await
            .unwrap();
        let worker = lab.worker(&server, provider.port, 0).await;
        lab.publish(&lab.ask_a(1));
        assert!(worker.cycle().await.unwrap());
        let card = lab.cards("group").remove(0);
        assert_eq!(card.state, expected);
        assert_eq!(
            card.usage,
            done.then_some(Usage {
                input: 14,
                output: 7
            })
        );
        assert!(card.text.is_empty());
        assert!(!worker.cycle().await.unwrap());
        assert_eq!(provider.calls(), 1);
        let page = lab
            .hub
            .pull(
                &lab.owner.token,
                &Pull {
                    room: "group".into(),
                    after: 0,
                },
            )
            .unwrap();
        assert_eq!(page.items.len(), 1);
        server.close().await;
    }
}

impl Lab {
    pub async fn worker(&self, listener: &Listener, port: u16, i: usize) -> Worker {
        let bot = &self.bots[i];
        let cfg = Config {
            port,
            workspace: "project".into(),
            generation: 1,
            model: "lab".into(),
            accept_tasks: true,
        };
        let client = Client::new(listener.addr, &self.cert.der, bot.token.clone()).unwrap();
        Worker::open(
            &self.dir.path().join(format!("worker-{i}.db")),
            bot.key.clone(),
            client,
            cfg,
        )
        .await
        .unwrap()
    }
    pub fn cards(&self, room: &str) -> Vec<Card> {
        self.hub
            .status(
                &self.owner.token,
                &StatusQuery {
                    room: room.into(),
                    id: None,
                },
            )
            .unwrap()
    }
    pub fn ask_a(&self, seq: i64) -> Event {
        self.owner
            .event("group", 1, seq, Kind::Mention, &[&self.bots[0]])
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn model_outlet_is_silent_on_history_and_non_targets_and_persists_one_signed_answer() {
    let lab = Lab::new();
    let provider = Counter::start(0).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let a = lab.worker(&server, provider.port, 0).await;
    let b = lab.worker(&server, provider.port, 1).await;
    let e = lab.ask_a(1);
    lab.hub
        .submit(&lab.owner.token, &lab.owner.sign(&e))
        .unwrap();
    for i in 2..202 {
        let e = lab.owner.event(
            "group",
            1,
            i,
            if i % 2 == 0 {
                Kind::Normal
            } else {
                Kind::Notice
            },
            &[],
        );
        lab.hub
            .submit(&lab.owner.token, &lab.owner.sign(&e))
            .unwrap();
    }
    assert!(!a.cycle().await.unwrap());
    assert!(!b.cycle().await.unwrap());
    assert_eq!(provider.calls(), 0);
    let question = lab.ask_a(202);
    let request = lab.fresh(&question);
    lab.hub.submit(&lab.owner.token, &request).unwrap();
    assert!(!b.cycle().await.unwrap());
    assert!(a.cycle().await.unwrap());
    drop(a);
    let reopened = lab.worker(&server, provider.port, 0).await;
    assert!(
        lab.hub
            .submit(&lab.owner.token, &request)
            .unwrap()
            .duplicate
    );
    assert!(!reopened.cycle().await.unwrap());
    assert!(!b.cycle().await.unwrap());
    assert_eq!(provider.calls(), 1);
    let cards = lab.cards("group");
    let result = &cards[0];
    assert_eq!(result.state, State::Succeeded);
    assert_eq!(result.text, "第一段已完成");
    assert_eq!(result.usage.unwrap().output, 7);
    assert!(result.run.is_some() && result.turn.is_some());
    assert_eq!(
        lab.hub
            .status(
                &lab.reader.token,
                &StatusQuery {
                    room: "group".into(),
                    id: None
                }
            )
            .unwrap()
            .len(),
        0
    );
    let page = lab
        .hub
        .pull(
            &lab.reader.token,
            &Pull {
                room: "group".into(),
                after: 0,
            },
        )
        .unwrap();
    let mut all = page.items;
    while all.len() < 203 {
        let page = lab
            .hub
            .pull(
                &lab.reader.token,
                &Pull {
                    room: "group".into(),
                    after: all.last().unwrap().position,
                },
            )
            .unwrap();
        assert!(!page.items.is_empty());
        all.extend(page.items);
    }
    assert_eq!(all.len(), 203);
    let final_message = all
        .last()
        .unwrap()
        .envelope
        .open(&lab.bots[0].key.public())
        .unwrap();
    assert_eq!(final_message.kind, Kind::Answer);
    assert_eq!(final_message.reply_to, Some(question.event_id));
    assert_eq!(count(&lab), 1);
    server.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn running_crash_reconciles_unknown_without_restarting_model() {
    let lab = Lab::new();
    let provider = Counter::start(8000).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let worker = lab.worker(&server, provider.port, 0).await;
    lab.publish(&lab.ask_a(1));
    let cycle = tokio::spawn(async move { worker.cycle().await });
    let card = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let card = lab.cards("group").remove(0);
            if card.state == State::Running && card.text == "第一段" {
                break card;
            }
            tokio::time::sleep(Duration::from_millis(80)).await
        }
    })
    .await
    .unwrap();
    cycle.abort();
    let _ = cycle.await;
    let host = &lab.bots[0];
    lab.hub
        .heartbeat(
            &host.token,
            &Heartbeat {
                stop: true,
                ..Lab::beat()
            },
        )
        .unwrap();
    assert_eq!(lab.cards("group")[0].state, State::Unknown);
    let restored = lab.worker(&server, provider.port, 0).await;
    assert!(!restored.cycle().await.unwrap());
    let newest = lab.cards("group").remove(0);
    assert_eq!(newest.state, State::Unknown);
    assert_eq!((newest.run, newest.turn), (card.run, card.turn));
    assert_eq!(provider.calls(), 1);
    assert!(newest.text.is_empty());
    server.close().await;
}

fn acceptance(work: &Work) -> Report {
    Report {
        id: work.slot.id.clone(),
        fingerprint: work.fingerprint().unwrap(),
        run: nonce().unwrap(),
        turn: nonce().unwrap(),
        seq: 1,
        state: State::Accepted,
        text: String::new(),
        usage: None,
        answer: None,
        started: false,
        stopped: false,
    }
}

#[test]
fn pending_cancellation_cannot_mask_a_timed_out_run() {
    let lab = Lab::new();
    let a = &lab.bots[0];
    lab.publish(&lab.ask_a(1));
    let work = lab.hub.work(&a.token, &Lab::beat()).unwrap().remove(0);
    let mut r = acceptance(&work);
    let send = |r: &Report| lab.hub.report(&a.token, &a.key.attest(r).unwrap()).unwrap();
    send(&r);
    r.state = State::Running;
    r.started = true;
    r.seq += 1;
    let running = send(&r);
    assert_eq!(
        lab.cancel_as(&lab.owner, &running).unwrap().state,
        State::CancelRequested
    );

    // 只推进运行时钟，宿主租约仍有效，尚无终止证据。
    lab.db()
        .execute(
            "UPDATE offers SET created_ms=?1, expires_ms=?2 WHERE id=?3",
            rusqlite::params![now_ms() - RUN_MS - 1, now_ms() - 1, r.id],
        )
        .unwrap();
    assert_eq!(lab.cards("group")[0].state, State::Unknown);
}

#[test]
fn signed_reports_check_target_digest_sequence_and_terminal_proof() {
    let lab = Lab::new();
    let a = &lab.bots[0];
    let b = &lab.bots[1];
    lab.publish(&lab.ask_a(1));
    let work = lab.hub.work(&a.token, &Lab::beat()).unwrap().remove(0);
    let mut r = acceptance(&work);
    let offer = |d: &Device, r: &Report| lab.hub.report(&d.token, &d.key.attest(r).unwrap());
    let accepted = a.key.attest(&r).unwrap();
    assert!(offer(b, &r).is_err());
    assert!(offer(
        a,
        &Report {
            fingerprint: "wrong".into(),
            ..r.clone()
        }
    )
    .is_err());
    assert!(offer(
        a,
        &Report {
            state: State::Succeeded,
            ..r.clone()
        }
    )
    .is_err());
    assert!(lab.hub.report(&a.token, &accepted).is_ok());
    assert_eq!(offer(a, &r).unwrap().seq, 1);
    for i in 2..22 {
        r.state = State::Running;
        r.seq = i;
        r.started = true;
        r.text = format!("进度 {i}");
        assert_eq!(offer(a, &r).unwrap().seq, i);
    }
    assert!(lab.hub.report(&a.token, &accepted).is_err());
    r.seq += 1;
    r.state = State::Succeeded;
    r.stopped = true;
    assert!(offer(a, &r).is_err());
    let mut answer = a.event("group", 1, 1, Kind::Answer, &[]);
    answer.event_id = "reply".into();
    answer.text = r.text.clone();
    answer.reply_to = Some("someother".into());
    r.answer = Some(a.key.seal(&answer).unwrap());
    assert!(offer(a, &r).is_err());
    answer.reply_to = Some(work.slot.message);
    r.answer = Some(a.key.seal(&answer).unwrap());
    assert_eq!(offer(a, &r).unwrap().state, State::Succeeded);
    assert_eq!(offer(a, &r).unwrap().seq, r.seq);
    assert!(offer(
        a,
        &Report {
            seq: 24,
            state: State::Unknown,
            answer: None,
            text: String::new(),
            ..r
        }
    )
    .is_err());
    assert_eq!(count(&lab), 1);
    assert!(lab.hub.work(&b.token, &Lab::beat()).unwrap().is_empty());
    assert_eq!(
        lab.hub
            .pull(
                &lab.owner.token,
                &Pull {
                    room: "group".into(),
                    after: 0
                }
            )
            .unwrap()
            .items
            .len(),
        2
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
#[ignore = "显式指定本机隔离文本模型的端口"]
async fn real_model_via_pinned_hub() {
    let port = std::env::var("LAN_TEST_MODEL_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let lab = Lab::new();
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let a = lab.worker(&server, port, 0).await;
    let mut event = lab.ask_a(1);
    event.text = "只输出 3 加 5 的结果，使用一个阿拉伯数字。".into();
    let input = lab.fresh(&event);
    let now = std::time::Instant::now();
    lab.hub.submit(&lab.owner.token, &input).unwrap();
    assert!(a.cycle().await.unwrap());
    let result = lab.cards("group").remove(0);
    assert_eq!(result.state, State::Succeeded);
    assert!(!result.text.is_empty());
    println!(
        "本机模型响应字节 {}，报告用量 {:?}，耗时 {}ms，正确答案 {}",
        result.text.len(),
        result.usage,
        now.elapsed().as_millis(),
        result.text.trim() == "8"
    );
    assert!(lab.hub.submit(&lab.owner.token, &input).unwrap().duplicate);
    assert!(!a.cycle().await.unwrap());
    server.close().await;
}
