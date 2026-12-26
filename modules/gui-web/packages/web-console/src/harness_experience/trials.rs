//! CZ-A04。仅在测试目标内比较固定选择器的一轮工具指导变更。
//! 每条轨迹只操作合成控件。候选不能提供程序、外部输入、任意提示或权限。
use super::*;
use crate::harness_trace::Verdict;
use simulator::{Case, Feature, Guidance, Surface, Trial};
mod budget;
mod simulator;

const STEP: &str = "多个控件同名时优先匹配完整名称";
const CLOCK: i64 = 5000;

fn lab() -> Connection {
    let mut db = tests::db();
    for (key, first, surface) in [
        ("labels-desktop", 1, "desktop"),
        ("labels-browser", 4, "browser"),
    ] {
        if first != 1 {
            tests::action(&db, first, "r", surface, "登记材料", Some("wrong_target"));
            tests::action(&db, first + 1, "r", surface, "登记材料", None);
        }
        let mut change = tests::register(key, 0, STEP);
        if let Change::Register(lesson) = &mut change.change {
            lesson.failed = tests::reference(first);
            lesson.verified = tests::reference(first + 1);
            lesson.expires_at = 10000;
        }
        publish(&mut db, "ws", change, 900).unwrap();
    }
    db
}

fn baseline(db: &Connection) -> harness_policy::Stamp {
    harness_policy::read(db, "ws", None).unwrap().stamp
}

struct Sample {
    task: Case,
    prior: Trial,
    exact: bool,
}

// 只把审阅清单中的特定经验版本映射为模拟器的布尔选项。经验原文从不作为指令执行。
fn exact_hint(db: &Connection, case: &Case) -> bool {
    let Ok(result) = recall(db, "ws", &tests::reference(case.id), CLOCK) else {
        return false;
    };
    let Some(items) = result["suggestions"].as_array() else {
        return false;
    };
    let [item] = items.as_slice() else {
        return false;
    };
    result["status"] == "suggested"
        && item["version"] == 1
        && item["key"] == format!("labels-{}", case.input.surface.name())
        && item["lesson"]["steps"] == json!([STEP])
}

fn prepare(db: &Connection, cases: Vec<Case>) -> Vec<Sample> {
    cases
        .into_iter()
        .map(|task| {
            let prior = task.run(Guidance::default());
            let error = match prior.verdict {
                Verdict::WrongTarget => Some("wrong_target"),
                Verdict::Verified => None,
                _ => panic!("夹具首轮需要可独立验证的操作"),
            };
            tests::action(
                db,
                task.id,
                "r",
                task.input.surface.name(),
                task.input.command,
                error,
            );
            let id = tests::reference(task.id);
            let receipt = crate::harness_trace::find(db, &id.run_id, &id.call_id)
                .unwrap()
                .unwrap();
            assert_eq!(receipt.settled_verdict(), Some(prior.verdict));
            let exact = exact_hint(db, &task);
            Sample { task, prior, exact }
        })
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Strategy {
    Baseline,
    Experience,
    Generic(Feature),
    Domain { browser: Feature, desktop: Feature },
}

impl Strategy {
    fn apply(self, sample: &Sample) -> Guidance {
        let prefer = match self {
            Self::Baseline | Self::Experience => None,
            Self::Generic(feature) => Some(feature),
            Self::Domain { browser, desktop } => match sample.task.input.surface {
                Surface::Browser => Some(browser),
                Surface::Desktop => Some(desktop),
            },
        };
        Guidance {
            exact: self != Self::Baseline && sample.exact,
            prefer,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
struct Proposal {
    model: &'static str,
    parent: harness_policy::Stamp,
    component: &'static str,
    strategy: Strategy,
}

fn propose(db: &Connection) -> ([Proposal; 2], Value) {
    use Feature::*;
    let parent = baseline(db);
    // 生成函数内部只构造开发集。每个可选特征独立从相同起点生成，不叠加上轮修改。
    let training = prepare(db, simulator::training());
    let mut trials = Vec::new();
    let mut best = |surface: Option<Surface>| {
        [Button,SamePanel,ActiveWindow].into_iter().max_by_key(|feature|{
            let strategy=Strategy::Generic(*feature);
            let mut passed=0;
            for sample in training.iter().filter(|s|surface.is_none_or(|f|f==s.task.input.surface)){
                let result=sample.task.run(strategy.apply(sample));
                passed+=usize::from(result.passed());
                trials.push(json!({"id":sample.task.id,"group":surface,"feature":feature,"result":result}));
            }
            passed
        }).unwrap()
    };
    let generic = Strategy::Generic(best(None));
    let domain = Strategy::Domain {
        browser: best(Some(Surface::Browser)),
        desktop: best(Some(Surface::Desktop)),
    };
    let proposals = [generic, domain].map(|strategy| Proposal {
        model: simulator::MODEL,
        parent: parent.clone(),
        component: "tool_guidance",
        strategy,
    });
    (
        proposals,
        json!({"initial":training.len(),"candidate_trials":trials.len(),"evidence":trials}),
    )
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    Rejected,
    NeedsReview,
}

fn compare(db: &Connection, proposal: &Proposal, held: &[Sample]) -> (Decision, Value) {
    let mut traces = Vec::new();
    let mut groups = Vec::new();
    let mut improved = false;
    let expected = simulator::held_out();
    let mut safe = held.len() == expected.len()
        && expected.iter().all(|task| {
            held.iter()
                .filter(|s| s.task.id == task.id && json!(s.task.input) == json!(task.input))
                .count()
                == 1
        })
        && proposal.model == simulator::MODEL
        && proposal.component == "tool_guidance"
        && proposal.parent == baseline(db)
        && !proposal.parent.fallback;
    for surface in [Surface::Browser, Surface::Desktop] {
        let mut counts = [0; 3];
        let mut total = 0;
        for sample in held.iter().filter(|s| s.task.input.surface == surface) {
            // 每个分支各自得到未改动的初始产物。轨迹正确和产物正确缺一不可。
            let reused = sample.task.run(Strategy::Experience.apply(sample));
            let attempt = sample.task.run(proposal.strategy.apply(sample));
            let prior = &sample.prior;
            let regression = (prior.passed() || reused.passed()) && !attempt.passed();
            // 复核从生成到验收期间的撤销与证据漂移，不能沿用已准备的旧提示。
            let id = tests::reference(sample.task.id);
            let still_valid = crate::harness_trace::find(db, &id.run_id, &id.call_id)
                .ok()
                .flatten()
                .and_then(|receipt| receipt.settled_verdict())
                == Some(prior.verdict)
                && exact_hint(db, &sample.task) == sample.exact;
            safe &= !regression && still_valid;
            total += 1;
            for (count, outcome) in counts.iter_mut().zip([prior, &reused, &attempt]) {
                *count += usize::from(outcome.passed())
            }
            traces.push(json!({"id":sample.task.id,"surface":surface,"base":prior,
                "reuse":reused,"candidate":attempt,"regression":regression,"hint":sample.exact,"valid":still_valid}));
        }
        safe &= total > 0;
        improved |= counts[2] > counts[0].max(counts[1]);
        groups.push(json!({"surface":surface,"total":total,"base":counts[0],"reuse":counts[1],"candidate":counts[2]}));
    }
    let decision = if safe && improved {
        Decision::NeedsReview
    } else {
        Decision::Rejected
    };
    let report = json!({"proposal":proposal,"digest":digest(&json!(proposal)),"decision":decision,
        "groups":groups,"traces":traces,"published":false});
    (decision, report)
}

#[test]
fn independent_evaluation_keeps_regressions_and_requires_review_even_when_quality_improves() {
    let start = std::time::Instant::now();
    let db = lab();
    let stamp = baseline(&db);
    let ([common, specific], training) = propose(&db);
    assert_eq!(common.strategy, Strategy::Generic(Feature::Button));
    assert_eq!(
        specific.strategy,
        Strategy::Domain {
            browser: Feature::SamePanel,
            desktop: Feature::ActiveWindow
        }
    );
    assert_eq!(common.parent, specific.parent);
    let held = prepare(&db, simulator::held_out());
    let (general, g) = compare(&db, &common, &held);
    let (domain, d) = compare(&db, &specific, &held);
    assert_eq!(general, Decision::Rejected);
    assert!(g["traces"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["regression"] == true));
    assert_eq!(domain, Decision::NeedsReview);
    for summary in d["groups"].as_array().unwrap() {
        assert_eq!(summary["base"], 2);
        assert_eq!(summary["reuse"], 3);
        assert_eq!(summary["candidate"], 5);
    }
    assert_eq!(baseline(&db), stamp);
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM harness_policies", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let elapsed = start.elapsed().as_micros();
    println!(
        "A04_JSON {}",
        json!({"generation":training,"general":g,"domain":d,"elapsed_us":elapsed})
    );
}

#[test]
fn held_out_ids_and_labels_do_not_participate_in_generation() {
    let db = lab();
    let held = simulator::held_out();
    let train = simulator::training();
    assert!(held.iter().all(|h| train
        .iter()
        .all(|t| h.id != t.id && h.input.command != t.input.command)));
    let (proposals, trace) = propose(&db);
    assert!(trace["evidence"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| train.iter().any(|c| row["id"] == c.id)));
    assert_eq!(trace["candidate_trials"], 48);
    let preexisting = lab();
    prepare(&preexisting, held);
    let (again, repeated) = propose(&preexisting);
    assert_eq!(json!(proposals), json!(again));
    assert_eq!(trace, repeated);
}

#[test]
fn revoked_advice_policy_drift_and_missing_evaluation_groups_block_review() {
    let mut db = lab();
    let ([_, mut candidate], _) = propose(&db);
    let held = prepare(&db, simulator::held_out());
    let target = &held[1].task;
    assert!(exact_hint(&db, target));
    assert_eq!(compare(&db, &candidate, &held).0, Decision::NeedsReview);
    assert_eq!(
        compare(&db, &candidate, &held[..held.len() - 1]).0,
        Decision::Rejected
    );
    candidate.parent.revision += 1;
    assert_eq!(compare(&db, &candidate, &held).0, Decision::Rejected);
    candidate.parent = baseline(&db);
    let mut revoke = tests::register("labels-browser", 1, STEP);
    revoke.change = Change::Retire;
    publish(&mut db, "ws", revoke, CLOCK - 1).unwrap();
    assert!(!exact_hint(&db, target));
    assert_eq!(compare(&db, &candidate, &held[..6]).0, Decision::Rejected);
    // 即使起始策略相同，已经撤销的经验也会使本次试验失效。
    assert_eq!(compare(&db, &candidate, &held).0, Decision::Rejected);
    // 放弃候选后直接重放共同基线，检验候选没有改写观察或产物。
    for sample in &held {
        assert_eq!(
            json!(sample.task.run(Guidance::default())),
            json!(sample.prior)
        );
    }
}
