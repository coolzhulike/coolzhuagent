use coolzhu_lan::{
    hub::Hub,
    pairing::Endpoint,
    protocol::{nonce, Identity},
    terminal::{Command, Profile, Terminal},
    transport::{serve, Certificate, Listener},
};
use serde_json::{json, Value};

struct Lab {
    _dir: tempfile::TempDir,
    hub: Hub,
    admin: String,
    cert: Certificate,
    listener: Option<Listener>,
    profiles: [Profile; 2],
    nodes: [Terminal; 2],
}
async fn call(node: &Terminal, command: Value) -> Value {
    node.invoke(serde_json::from_value(command).unwrap())
        .await
        .unwrap()
}
async fn state(node: &Terminal) -> Value {
    call(node, json!({"op":"sync"})).await
}
async fn history(node: &Terminal, q: &str) -> Value {
    call(node, json!({"op":"history","room":"group","query":q})).await
}
fn send(id: &str, text: &str) -> Value {
    json!({"op":"send","room":"group","epoch":1,"event_id":id,"draft":{"kind":"normal","text":text}})
}
impl Lab {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let hub = Hub::open(&dir.path().join("hub.sqlite")).unwrap();
        let admin = nonce().unwrap();
        let owner = Identity::open(&Identity::generate().unwrap()).unwrap();
        hub.enroll_local(&owner, "operator", "本机管理员", &admin)
            .unwrap();
        let cert = Certificate::generate("127.0.0.1".parse().unwrap()).unwrap();
        let listener = serve(hub.clone(), "127.0.0.1:0".parse().unwrap(), &cert)
            .await
            .unwrap();
        let target = Endpoint::new(listener.addr, &cert.der).unwrap();
        let profiles: [Profile; 2] =
            std::array::from_fn(|_| Profile::generate(target.clone()).unwrap());
        for (p, label) in profiles.iter().zip(["桌面", "手机"]) {
            let code = hub.invite(&admin, &target).unwrap();
            p.request(&code, label).await.unwrap();
            hub.decide(&admin, &code.ticket(), Some(&p.device().unwrap()))
                .unwrap();
        }
        let nodes = std::array::from_fn(|i| {
            Terminal::open(&dir.path().join(format!("v{i}.db")), &profiles[i]).unwrap()
        });
        call(&nodes[0],json!({"op":"create","data":{"room":"group","title":"协作","direct":false,"others":[profiles[1].device().unwrap()]}})).await;
        state(&nodes[1]).await;
        Self {
            _dir: dir,
            hub,
            admin,
            cert,
            listener: Some(listener),
            profiles,
            nodes,
        }
    }
    fn reopen(&mut self) {
        for i in 0..2 {
            let p: Profile =
                serde_json::from_slice(&serde_json::to_vec(&self.profiles[i]).unwrap()).unwrap();
            self.nodes[i] = Terminal::open(&self._dir.path().join(format!("v{i}.db")), &p).unwrap();
        }
    }
    async fn offline(&mut self) {
        self.listener.take().unwrap().close().await;
        self.reopen();
        for n in &self.nodes {
            assert_eq!(state(n).await["status"], "offline");
        }
    }
    async fn restart(&mut self) {
        self.listener = Some(
            serve(self.hub.clone(), self.profiles[0].endpoint.addr, &self.cert)
                .await
                .unwrap(),
        );
        self.reopen();
    }
}

#[tokio::test]
async fn bidirectional_offline_recovery_and_frozen_receipts() {
    let mut lab = Lab::new().await;
    lab.offline().await;
    for (i, n) in lab.nodes.iter().enumerate() {
        let send = send(&format!("m{i}"), &format!("恢复 {i}"));
        assert_eq!(call(n, send.clone()).await["new"], true);
        assert_eq!(call(n, send).await["new"], false);
        assert_eq!(history(n, "恢复").await["items"][0]["state"], "pending");
    }
    lab.restart().await;
    let [a, b] = &lab.nodes;
    for n in [a, b, a, b] {
        assert_eq!(state(n).await["status"], "online");
    }
    let messages = history(a, "恢复").await;
    assert_eq!(messages, history(b, "恢复").await);
    assert_eq!(messages["items"].as_array().unwrap().len(), 2);
    let screen = state(a).await;
    let room = &screen["rooms"][0];
    assert_eq!(room["stats"]["unread"], 1);
    assert_eq!(room["stats"]["pending"], 0);
    assert_eq!(
        room["receipts"][0],
        json!({"position":1,"total":1,"saved":1,"read":0})
    );
    call(b, json!({"op":"read","room":"group","position":2})).await;
    assert_eq!(state(b).await["rooms"][0]["stats"]["unread"], 0);
    assert_eq!(state(a).await["rooms"][0]["receipts"][0]["read"], 0);
    call(b,json!({"op":"preferences","room":"group","value":{"pinned":true,"muted":true,"share_read":true}})).await;
    state(b).await;
    assert_eq!(state(a).await["rooms"][0]["receipts"][0]["read"], 1);
    call(b, json!({"op":"leave","data":{"room":"group","epoch":1}})).await;
    let post = state(a).await;
    let room = &post["rooms"][0];
    assert_eq!(room["members"].as_array().unwrap().len(), 1);
    assert_eq!(
        room["receipts"][0],
        json!({"position":1,"total":1,"saved":1,"read":1})
    );
    assert!(b
        .invoke(Command::History {
            room: "group".into(),
            before: 0,
            query: String::new()
        })
        .await
        .is_err());
}

#[tokio::test]
async fn editing_retraction_search_and_draft_boundaries() {
    let mut lab = Lab::new().await;
    let draft =
        json!({"op":"save_draft","room":"group","draft":{"kind":"normal","text":"内部草稿"}});
    call(&lab.nodes[0], draft).await;
    lab.reopen();
    let [a, b] = &lab.nodes;
    let get = json!({"op":"draft","room":"group","kind":"normal"});
    assert_eq!(call(a, get.clone()).await["text"], "内部草稿");
    assert!(
        call(a, json!({"op":"draft","room":"group","kind":"notice"}))
            .await
            .is_null()
    );
    assert!(call(b, get.clone()).await.is_null());
    call(a, send("first", "内部草稿")).await;
    assert!(call(a, get).await.is_null());
    state(a).await;
    state(b).await;
    let edit = json!({"op":"send","room":"group","epoch":1,"event_id":"edit","draft":{"kind":"edit","text":"新版本","reply_to":"first"}});
    assert!(b
        .invoke(serde_json::from_value(edit.clone()).unwrap())
        .await
        .is_err());
    call(a, edit).await;
    state(a).await;
    assert_eq!(state(b).await["rooms"][0]["stats"]["unread"], 1);
    assert_eq!(history(b, "新版本").await["items"][0]["edited"], true);
    assert!(history(b, "草稿").await["items"]
        .as_array()
        .unwrap()
        .is_empty());
    call(a,json!({"op":"send","room":"group","epoch":1,"event_id":"retract","draft":{"kind":"retract","text":"","reply_to":"first"}})).await;
    state(a).await;
    assert_eq!(state(b).await["rooms"][0]["stats"]["unread"], 0);
    let visible = history(b, "").await;
    assert_eq!(visible["items"].as_array().unwrap().len(), 1);
    assert_eq!(visible["items"][0]["retracted"], true);
    assert!(!visible.to_string().contains("新版本"));
    assert!(history(b, "新版本").await["items"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn stale_outbox_never_retargets_and_revocation_survives_restart() {
    let mut lab = Lab::new().await;
    lab.offline().await;
    call(&lab.nodes[1], send("queued", "仅供原成员")).await;
    lab.restart().await;
    let [a, b] = &lab.nodes;
    let who = lab.profiles[1].device().unwrap();
    for (epoch, add) in [(1, false), (2, true)] {
        call(
            a,
            json!({"op":"member","data":{"room":"group","device":who,"epoch":epoch,"add":add}}),
        )
        .await;
    }
    let refreshed = state(b).await;
    assert_eq!(refreshed["rooms"][0]["stats"]["failed"], 1);
    assert_eq!(history(b, "").await["items"][0]["state"], "stale");
    state(a).await;
    assert!(history(a, "").await["items"].as_array().unwrap().is_empty());
    lab.hub.revoke(&lab.admin, &who).unwrap();
    assert_eq!(state(b).await["status"], "revoked");
    lab.reopen();
    let local = call(&lab.nodes[1], json!({"op":"overview"})).await;
    assert_eq!(local["status"], "revoked");
    assert_eq!(local["paired"], false);
    assert!(lab.nodes[1]
        .invoke(serde_json::from_value(send("after", "已禁用")).unwrap())
        .await
        .is_err());
}

#[tokio::test]
async fn cursor_crosses_pending_and_delivered_without_marking_search_as_read() {
    let lab = Lab::new().await;
    let [a, b] = &lab.nodes;
    call(b, send("remotefirst", "确认于前")).await;
    state(b).await;
    state(a).await;
    for i in 0..61 {
        let input = send(&format!("pending{i}"), &format!("旧草稿 {i}"));
        call(a, input).await;
    }
    let newer = history(a, "").await;
    assert_eq!(newer["items"].as_array().unwrap().len(), 50);
    let old = call(
        a,
        json!({"op":"history","room":"group","before":newer["before"]}),
    )
    .await;
    assert_eq!(old["items"].as_array().unwrap().len(), 12);
    assert_eq!(old["items"][0]["event"]["event_id"], "remotefirst");
    assert!(old["before"].is_null());
    assert_eq!(
        history(a, "确认").await["items"].as_array().unwrap().len(),
        1
    );
    assert!(a
        .invoke(Command::Read {
            room: "group".into(),
            position: 999
        })
        .await
        .is_err());
    let limited = state(a).await;
    assert_eq!(limited["status"], "limited");
    assert_eq!(limited["rooms"][0]["stats"]["pending"], 1);
    assert_eq!(limited["rooms"][0]["stats"]["unread"], 1);
}

#[tokio::test]
async fn stale_draft_clear_cannot_clobber_later_text_or_change_delivery_snapshot() {
    let lab = Lab::new().await;
    let a = &lab.nodes[0];
    call(
        a,
        json!({"op":"save_draft","room":"group","draft":{"kind":"normal","text":"更新版本"}}),
    )
    .await;
    call(a, send("first", "提交前版本")).await;
    assert_eq!(
        call(a, json!({"op":"draft","room":"group","kind":"normal"})).await["text"],
        "更新版本"
    );
    assert!(a
        .invoke(serde_json::from_value(send("first", "修改过的版本")).unwrap())
        .await
        .is_err());
    assert!(serde_json::from_value::<Command>(json!({"op":"sync","admin":true})).is_err());
    let count = history(a, "").await["items"].as_array().unwrap().len();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn committed_page_retries_only_missing_ack_after_connection_failure() {
    let mut lab = Lab::new().await;
    let db = rusqlite::Connection::open(lab._dir.path().join("hub.sqlite")).unwrap();
    call(&lab.nodes[0], send("one", "持久确认单独提交")).await;
    state(&lab.nodes[0]).await;
    db.execute_batch("CREATE TRIGGER interrupt_receipt BEFORE UPDATE ON audience BEGIN SELECT RAISE(ABORT,'中断持久化回执'); END;").unwrap();
    assert_eq!(state(&lab.nodes[1]).await["status"], "offline");
    assert_eq!(
        state(&lab.nodes[0]).await["rooms"][0]["receipts"][0]["saved"],
        0
    );
    db.execute_batch("DROP TRIGGER interrupt_receipt;").unwrap();
    lab.reopen();
    assert_eq!(
        history(&lab.nodes[1], "").await["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let before = call(&lab.nodes[1], json!({"op":"overview"})).await;
    assert_eq!(before["rooms"][0]["stats"]["cursor"], 1);
    state(&lab.nodes[1]).await;
    assert_eq!(
        state(&lab.nodes[0]).await["rooms"][0]["receipts"][0]["saved"],
        1
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM events", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[tokio::test]
async fn selecting_an_agent_moves_only_a_matching_draft_without_touching_the_outbox() {
    let lab = Lab::new().await;
    let user = &lab.nodes[0];
    let content = |text: &str| json!({"kind":"normal","text":text,"reply_to":"old"});
    let save = |text: &str| json!({"op":"save_draft","room":"group","draft":content(text)});
    let target = |text: &str| json!({"op":"target_draft","room":"group","original":content(text),"kind":"mention"});
    let get = |kind: &str| json!({"op":"draft","room":"group","kind":kind});
    call(user, save("")).await;
    let mut only = target("");
    only["kind"] = json!("ask_group");
    assert_eq!(call(user, only).await["moved"], true);
    assert_eq!(call(user, get("ask_group")).await["reply_to"], "old");
    call(user, save("新问题")).await;
    assert_eq!(call(user, target("旧版本")).await["moved"], false);
    assert_eq!(call(user, target("新问题")).await["moved"], true);
    assert!(call(user, get("normal")).await.is_null());
    let moved = call(user, get("mention")).await;
    assert_eq!(moved["reply_to"], "old");
    assert_eq!(moved["recipients"], json!([]));
    call(user, save("另一份普通草稿")).await;
    assert_eq!(call(user, target("另一份普通草稿")).await["moved"], false);
    assert_eq!(call(user, get("mention")).await["text"], "新问题");
    assert_eq!(call(user, get("normal")).await["text"], "另一份普通草稿");
    assert!(history(user, "").await["items"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn revoked_during_activity_clears_the_offline_view_without_another_sync() {
    let mut lab = Lab::new().await;
    let b = &lab.nodes[1];
    let owner = lab.profiles[0].device().unwrap();
    let forbidden =
        json!({"op":"member","data":{"room":"group","device":owner,"epoch":1,"add":false}});
    assert!(b
        .invoke(serde_json::from_value(forbidden).unwrap())
        .await
        .is_err());
    assert_eq!(call(b, json!({"op":"overview"})).await["paired"], true);

    lab.hub
        .revoke(&lab.admin, &lab.profiles[1].device().unwrap())
        .unwrap();
    assert!(b.invoke(Command::Activity {}).await.is_err());
    assert_eq!(call(b, json!({"op":"overview"})).await["status"], "revoked");
    lab.reopen();
    let offline = call(&lab.nodes[1], json!({"op":"overview"})).await;
    assert_eq!(offline["status"], "revoked");
    assert_eq!(offline["rooms"], json!([]));
    assert_eq!(offline["contacts"], json!([]));
    lab.listener.take().unwrap().close().await;
    assert_eq!(state(&lab.nodes[1]).await["status"], "revoked");
}

#[tokio::test]
async fn contacts_failure_after_removal_cannot_restore_the_previous_room() {
    let mut lab = Lab::new().await;
    let who = lab.profiles[1].device().unwrap();
    call(
        &lab.nodes[0],
        json!({"op":"member","data":{"room":"group","device":who,"epoch":1,"add":false}}),
    )
    .await;
    // 此设备已没有房间。让独立的通讯录查询失败，模拟快照与联系人之间的故障。
    let db = rusqlite::Connection::open(lab._dir.path().join("hub.sqlite")).unwrap();
    db.execute_batch("ALTER TABLE agent_hosts RENAME TO unavailable_hosts")
        .unwrap();
    let fresh = state(&lab.nodes[1]).await;
    assert_eq!(fresh["status"], "offline");
    assert_eq!(fresh["rooms"], json!([]));
    assert_eq!(fresh["contacts"], json!([]));
    lab.reopen();
    let offline = call(&lab.nodes[1], json!({"op":"overview"})).await;
    assert_eq!(offline["rooms"], json!([]));
    assert!(lab.nodes[1]
        .invoke(serde_json::from_value(send("old", "已离开")).unwrap())
        .await
        .is_err());
}

#[tokio::test]
async fn a_refused_old_outbox_item_does_not_block_later_messages() {
    use coolzhu_lan::protocol::{now_ms, Event, Kind, Replica};
    let lab = Lab::new().await;
    let b = &lab.nodes[1];
    let actor = call(b, json!({"op":"overview"})).await["actor"]
        .as_str()
        .unwrap()
        .to_owned();
    let key = lab.profiles[1].identity().unwrap();
    // 模拟旧版客户端排入了现在只允许群主发送的公告。
    let mut replica = Replica::open(&lab._dir.path().join("v1.db"), &key.device()).unwrap();
    replica
        .enqueue(
            &key,
            Event {
                version: 1,
                event_id: "obsolete".into(),
                room: "group".into(),
                device: key.device(),
                author: actor,
                author_seq: 1,
                epoch: 1,
                kind: Kind::Notice,
                recipients: vec![],
                reply_to: None,
                text: "旧公告".into(),
                created_ms: now_ms(),
                delegation: None,
            },
            None,
        )
        .unwrap();
    drop(replica);
    call(b, send("next", "正常消息")).await;
    state(b).await;
    let fresh = state(b).await;
    assert_eq!(fresh["status"], "online");
    assert_eq!(fresh["rooms"][0]["stats"]["failed"], 1);
    assert_eq!(fresh["rooms"][0]["stats"]["pending"], 0);
    state(&lab.nodes[0]).await;
    let page = history(&lab.nodes[0], "").await;
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["items"][0]["event"]["text"], "正常消息");
}

#[tokio::test]
async fn a_revision_never_inherits_the_original_delivery_receipt() {
    let lab = Lab::new().await;
    let [a, b] = &lab.nodes;
    call(a, send("first", "原文")).await;
    state(a).await;
    state(b).await;
    let original = state(a).await["rooms"][0]["receipts"][0].clone();
    assert_eq!(original["saved"], 1);

    for (kind, text) in [("edit", "修订"), ("retract", "")] {
        call(
            a,
            json!({"op":"send","room":"group","epoch":1,"event_id":kind,
            "draft":{"kind":kind,"text":text,"reply_to":"first"}}),
        )
        .await;
        let pending = history(a, "").await;
        assert_eq!(pending["items"][0]["revision_position"], 0);
        state(a).await;
        let page = history(a, "").await;
        let message = &page["items"][0];
        let receipt = state(a).await["rooms"][0]["receipts"][0].clone();
        assert_eq!(message["position"], original["position"]);
        assert_eq!(message["revision_position"], receipt["position"]);
        assert_ne!(receipt["position"], original["position"]);
        assert_eq!(receipt["saved"], 0);

        state(b).await;
        let delivered = state(a).await;
        let latest = &delivered["rooms"][0]["receipts"][0];
        assert_eq!(latest["position"], receipt["position"]);
        assert_eq!(latest["saved"], 1);
    }
}

#[tokio::test]
async fn reading_a_revision_position_cannot_advance_the_chat_watermark() {
    let lab = Lab::new().await;
    let [a, b] = &lab.nodes;
    call(a, send("first", "原文")).await;
    state(a).await;
    call(
        a,
        json!({"op":"send","room":"group","epoch":1,"event_id":"changed",
        "draft":{"kind":"edit","text":"修订","reply_to":"first"}}),
    )
    .await;
    state(a).await;
    let cursor = state(b).await["rooms"][0]["stats"]["cursor"]
        .as_i64()
        .unwrap();
    assert!(b
        .invoke(Command::Read {
            room: "group".into(),
            position: cursor
        })
        .await
        .is_err());
    assert_eq!(state(b).await["rooms"][0]["stats"]["seen"], 0);
}
