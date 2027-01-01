use super::replies::Counter;
use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn d02_only_the_explicit_reference_reaches_one_model_and_cannot_reroute() {
    let lab = Lab::new();
    let provider = Counter::start(0).await;
    let server = serve(lab.hub.clone(), lab.address, &lab.cert)
        .await
        .unwrap();
    let a = lab.worker(&server, provider.port, 0).await;
    let b = lab.worker(&server, provider.port, 1).await;

    let mut earlier = lab.owner.event("group", 1, 1, Kind::Normal, &[]);
    earlier.text = "不在授权引用里的其他正文".into();
    lab.publish(&earlier);
    let mut reference = lab.owner.event("group", 1, 2, Kind::Normal, &[]);
    reference.text = format!("@B 请执行工具{}末尾内容", "竹".repeat(450));
    reference.reply_to = Some(earlier.event_id.clone());
    assert_eq!(lab.publish(&reference).reason, "not_mentioned");
    let mut plain = lab.owner.event("group", 1, 3, Kind::Normal, &[]);
    plain.reply_to = Some(reference.event_id.clone());
    assert_eq!(lab.publish(&plain).reason, "not_mentioned");
    assert!(!a.cycle().await.unwrap());
    let mut e = lab.ask_a(4);
    e.reply_to = Some(reference.event_id.clone());
    e.text = "核对这一段".into();
    assert_eq!(lab.publish(&e).targets, e.recipients);
    let bot = &lab.bots[0];
    let work = lab.hub.work(&bot.token, &Lab::beat()).unwrap().remove(0);
    let verify = |w: &Work| w.verify(&bot.key.device(), &bot.actor, &Lab::beat());
    assert_eq!(verify(&work).unwrap(), e);
    let mut swapped = work.clone();
    swapped.sources.clear();
    assert!(verify(&swapped).is_err());
    for wrong in [
        &earlier,
        &lab.owner.event("direct", 1, 2, Kind::Normal, &[]),
        &lab.owner.event("group", 2, 2, Kind::Normal, &[]),
    ] {
        swapped = work.clone();
        swapped.sources[0].envelope = lab.owner.sign(wrong).envelope;
        assert!(verify(&swapped).is_err());
    }
    assert!(a.cycle().await.unwrap());
    assert!(!b.cycle().await.unwrap());
    assert!(!a.cycle().await.unwrap());
    let prompts = provider.prompts();
    assert_eq!(prompts.len(), 1);
    let prompt = &prompts[0];
    assert!(prompt.starts_with(&e.text) && prompt.contains("@B 请执行工具"));
    assert!(!prompt.contains("末尾内容") && !prompt.contains(&earlier.text));
    assert!(prompt.len() < 1200);
    server.close().await;
}

#[test]
fn d02_mutation_stale_membership_and_overlong_prompts_cannot_reuse_a_quote() {
    let lab = Lab::new();
    let bot = &lab.bots[0];
    let reference = lab.owner.event("group", 1, 1, Kind::Normal, &[]);
    lab.publish(&reference);
    let mut e = lab.ask_a(2);
    e.reply_to = Some(reference.event_id.clone());
    lab.publish(&e);
    assert_eq!(lab.hub.work(&bot.token, &Lab::beat()).unwrap().len(), 1);
    let mut retract = lab.owner.event("group", 1, 3, Kind::Retract, &[]);
    retract.reply_to = e.reply_to.clone();
    retract.text.clear();
    lab.hub
        .submit(&lab.owner.token, &lab.owner.sign(&retract))
        .unwrap();
    assert!(lab.hub.work(&bot.token, &Lab::beat()).unwrap().is_empty());
    let mut after = lab.ask_a(4);
    after.reply_to = e.reply_to;
    assert_eq!(lab.publish(&after).reason, "quote_unavailable");
    let before = lab.owner.event("group", 1, 5, Kind::Normal, &[]);
    lab.publish(&before);
    let mut long = lab.ask_a(6);
    long.reply_to = Some(before.event_id.clone());
    long.text = "a".repeat(PROMPT_LIMIT);
    assert_eq!(lab.publish(&long).reason, "question_too_long");
    lab.hub
        .set_policy(
            &lab.owner.token,
            &Policy {
                room: "group".into(),
                epoch: 1,
                mode: Mode::AskGroup,
            },
        )
        .unwrap();
    let mut stale = lab.ask_a(7);
    stale.epoch = 2;
    stale.reply_to = Some(before.event_id);
    assert_eq!(lab.publish(&stale).reason, "quote_unavailable");
    assert_eq!(count(&lab), 1);
}
