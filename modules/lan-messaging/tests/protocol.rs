use lan_protocol::{fixture::*, *};
fn key() -> Identity {
    Identity::open(&Identity::generate().unwrap()).unwrap()
}
#[test]
fn verify_before_display_and_reject_untyped_recipients() {
    let a = key();
    let b = key();
    let mut e = sample(&a.device(), 0);
    let mut signed = a.seal(&e).unwrap();
    assert_eq!(signed.open(&a.public()).unwrap(), e);
    assert!(signed.open(&b.public()).is_err());
    signed.body.push(' ');
    assert!(signed.open(&a.public()).is_err());
    assert!(b.seal(&e).is_err());
    e.kind = Kind::Mention;
    assert!(a.seal(&e).is_err());
    e.recipients = vec!["agent_a".into()];
    assert!(a.seal(&e).is_ok());
    e.kind = Kind::Notice;
    assert!(a.seal(&e).is_err());
    e.kind = Kind::AskGroup;
    e.recipients.push("agent_a".into());
    assert!(a.seal(&e).is_err());
    e.recipients.clear();
    e.kind = Kind::Normal;
    e.text = "a".repeat(BODY_MAX + 1);
    assert!(a.seal(&e).is_err());
    let proof = a.prove_pairing("invitation", "hash", "设备").unwrap();
    assert_eq!(
        verify_pairing(&a.public(), "invitation", "hash", "设备", &proof).unwrap(),
        a.device()
    );
    assert!(verify_pairing(&a.public(), "other", "hash", "设备", &proof).is_err());
    assert!(verify_pairing(&a.public(), "invitation", "hash", "不同设备", &proof).is_err());
}
#[test]
fn same_identity_same_bytes_only_and_inbox_isolation() {
    let a = key();
    let b = key();
    let mut r = Replica::open(":memory:".as_ref(), &b.device()).unwrap();
    let mut e = sample(&a.device(), 0);
    let f = a.seal(&e).unwrap();
    assert!(r.persist(&a.device(), 1, &f, &a.public()).is_err());
    assert!(r.persist(&b.device(), 1, &f, &a.public()).unwrap());
    assert!(!r.persist(&b.device(), 1, &f, &a.public()).unwrap());
    e.text = "内容不同".into();
    assert!(matches!(
        r.persist(&b.device(), 1, &a.seal(&e).unwrap(), &a.public()),
        Err(Error::Conflict)
    ));
    e.event_id = nonce().unwrap();
    assert!(matches!(
        r.persist(&b.device(), 2, &a.seal(&e).unwrap(), &a.public()),
        Err(Error::Conflict)
    ));
    assert_eq!(r.history(ROOM, 100).unwrap().len(), 1);
    assert_eq!(r.cursor(ROOM).unwrap(), 0);
}
#[test]
fn failed_page_never_advances_cursor_or_acks() {
    let a = key();
    let b = key();
    let mut r = Replica::open(":memory:".as_ref(), &b.device()).unwrap();
    let batch = (0..2)
        .map(|i| Delivery {
            position: i + 1,
            public: a.public(),
            envelope: a.seal(&sample(&a.device(), i as usize * 2)).unwrap(),
        })
        .collect::<Vec<_>>();
    let mut damaged = batch.clone();
    damaged[1].envelope.signature.clear();
    assert!(r.apply_page(ROOM, 0, &damaged).is_err());
    assert!(r.apply_page("wrong_room", 0, &batch).is_err());
    assert!(r.history(ROOM, 100).unwrap().is_empty());
    assert_eq!(r.cursor(ROOM).unwrap(), 0);
    assert_eq!(r.apply_page(ROOM, 0, &batch).unwrap(), 2);
    assert!(r.apply_page(ROOM, 0, &batch).is_err());
    assert_eq!(r.history(ROOM, 100).unwrap().len(), 2);
}
#[test]
fn outbox_survives_restart_under_its_original_id() {
    let a = key();
    let b = key();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("local.sqlite");
    let signed = {
        let mut r = Replica::open(&path, &a.device()).unwrap();
        r.queue(&a, sample(&a.device(), 0)).unwrap()
    };
    assert!(Replica::open(&path, &b.device()).is_err());
    let mut r = Replica::open(&path, &a.device()).unwrap();
    let pending = r.pending(ROOM).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].signature, signed.signature);
    assert!(r.settle(ROOM, "m-0000", "different", "accepted").is_err());
    assert_eq!(r.pending(ROOM).unwrap().len(), 1);
    r.apply_page(
        ROOM,
        0,
        &[Delivery {
            position: 1,
            public: a.public(),
            envelope: signed,
        }],
    )
    .unwrap();
    assert!(r.pending(ROOM).unwrap().is_empty());
    assert_eq!(
        r.queue(&a, sample(&a.device(), 2))
            .unwrap()
            .open(&a.public())
            .unwrap()
            .author_seq,
        2
    );
}
#[test]
fn three_seeds_converge_after_reordering_loss_and_restarts() {
    let a = key();
    let b = key();
    let ids = [a.device(), b.device()];
    let keys = [a, b];
    let frames: Vec<_> = (0..COUNT)
        .map(|i| keys[i % 2].seal(&sample(&ids[i % 2], i)).unwrap())
        .collect();
    let mut digests = std::collections::BTreeSet::new();
    for seed in [13, 37, 71] {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("review.db");
        let mut attempts = 0;
        for phase in 0..3 {
            let mut view = Replica::open(&db, &ids[0]).unwrap();
            for i in schedule(phase, seed) {
                attempts += 1;
                view.persist(&ids[0], 0, &frames[i], &keys[i % 2].public())
                    .unwrap();
            }
        }
        assert_eq!(attempts, 1200);
        let view = Replica::open(&db, &ids[0]).unwrap();
        digests.insert(verify_history(&view, [&ids[0], &ids[1]]).unwrap());
    }
    assert_eq!(digests.len(), 1);
}

#[test]
fn aborted_outbox_and_page_leave_no_partial_view_or_cursor() {
    let a = key();
    let b = key();
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("local.sqlite");
    let mut view = Replica::open(&path, &a.device()).unwrap();
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER full_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'模拟存储写入失败'); END;
    CREATE TRIGGER full_bookmark BEFORE INSERT ON bookmarks BEGIN SELECT RAISE(ABORT,'模拟游标提交失败'); END;").unwrap();
    assert!(view.queue(&a, sample(&a.device(), 0)).is_err());
    assert!(view.pending(ROOM).unwrap().is_empty());
    let page = [Delivery {
        position: 1,
        public: b.public(),
        envelope: b.seal(&sample(&b.device(), 1)).unwrap(),
    }];
    assert!(view.apply_page(ROOM, 0, &page).is_err());
    drop(view);
    db.execute_batch("DROP TRIGGER full_outbox; DROP TRIGGER full_bookmark;")
        .unwrap();
    let mut view = Replica::open(&path, &a.device()).unwrap();
    assert!(view.history(ROOM, 10).unwrap().is_empty());
    assert_eq!(view.cursor(ROOM).unwrap(), 0);
    view.apply_page(ROOM, 0, &page).unwrap();
    assert_eq!(
        view.queue(&a, sample(&a.device(), 0))
            .unwrap()
            .open(&a.public())
            .unwrap()
            .author_seq,
        1
    );
}

#[test]
fn group_summary_questions_follow_the_same_edit_rules_as_other_user_messages() {
    let a = key();
    let mut replica = Replica::open(":memory:".as_ref(), &a.device()).unwrap();
    let mut question = sample(&a.device(), 0);
    question.kind = Kind::AskSummary;
    question.recipients = vec!["agent_a".into(), "agent_b".into()];
    let original = &question.event_id;
    let insert = |r: &mut Replica, pos, e| {
        let signature = a.seal(e).unwrap();
        r.persist(&a.device(), pos, &signature, &a.public())
            .unwrap();
    };
    insert(&mut replica, 1, &question);
    replica.check_edit(ROOM, 0, original).unwrap();
    assert!(replica.check_edit(ROOM, 1, original).is_err());
    let mut answer = sample(&a.device(), 2);
    answer.kind = Kind::Answer;
    answer.reply_to = Some(original.clone());
    insert(&mut replica, 2, &answer);
    assert!(replica.check_edit(ROOM, 0, &answer.event_id).is_err());
    let mut retract = sample(&a.device(), 4);
    retract.kind = Kind::Retract;
    retract.reply_to = Some(original.clone());
    retract.text.clear();
    insert(&mut replica, 3, &retract);
    assert!(replica.check_edit(ROOM, 0, original).is_err());
}
