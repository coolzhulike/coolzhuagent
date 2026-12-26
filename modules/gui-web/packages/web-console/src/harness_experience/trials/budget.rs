//! CZ-A05。只允许上述内存模拟器的尝试。逻辑时间、估算 Token 和计价单位均为固定夹具，
//! 另记真实进程耗时。计量包含未执行的方案编辑、失败尝试及独立验证。
use super::*;
use crate::{root_execution_budget::RootExecutionBudget, ChatTurnCancellation};
use std::sync::Arc;

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
struct Cost {
    tokens: u64,
    simulated_ms: u64,
    microcredits: u64,
}

impl Cost {
    fn plus(self, other: Cost) -> Option<Self> {
        Some(Self {
            tokens: self.tokens.checked_add(other.tokens)?,
            simulated_ms: self.simulated_ms.checked_add(other.simulated_ms)?,
            microcredits: self.microcredits.checked_add(other.microcredits)?,
        })
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Stage {
    Generate,
    Edit,
    Execute,
    Verify,
}

#[derive(Clone, Copy, Debug, Serialize)]
struct Item {
    stage: Stage,
    cost: Cost,
}

// 合成模型按请求文本估算输入，固定输出配额按阶段全额计入。没有接入付费服务。
fn item(stage: Stage, input: Value) -> Item {
    let count = u64::from(crate::estimate_bead_tokens(&input.to_string()));
    let output = match stage {
        Stage::Generate => 40,
        Stage::Edit => 12,
        Stage::Execute => 16,
        Stage::Verify => 8,
    };
    Item {
        stage,
        cost: Cost {
            tokens: count + output,
            simulated_ms: 10 + count / 4 + 2 * output,
            microcredits: 2 * count + 5 * output,
        },
    }
}

fn attempt_cost(case: &Case, guidance: Guidance) -> [Item; 2] {
    [
        item(Stage::Execute, json!([case.input, guidance])),
        item(
            Stage::Verify,
            json!([
                case.input.command,
                "target_selection",
                "artifact",
                "adjacent_fields"
            ]),
        ),
    ]
}

// 同一份候选生成成本完整计入两臂，不能只统计验收阶段的最后一次成功。
fn generation_cost(training: &Value, proposals: &[Proposal; 2]) -> Vec<Item> {
    let mut bill = Vec::new();
    let tasks = simulator::training();
    for task in &tasks {
        bill.extend(attempt_cost(task, Guidance::default()))
    }
    for row in training["evidence"].as_array().unwrap() {
        let case = tasks
            .iter()
            .find(|c| c.id == row["id"].as_i64().unwrap())
            .unwrap();
        let prefer = [Feature::Button, Feature::SamePanel, Feature::ActiveWindow]
            .into_iter()
            .find(|f| json!(f) == row["feature"])
            .unwrap();
        let guidance = Guidance {
            exact: true,
            prefer: Some(prefer),
        };
        bill.push(item(Stage::Edit, json!([case.input.command, guidance])));
        bill.extend(attempt_cost(case, guidance));
    }
    bill.push(item(Stage::Generate, json!([training, proposals])));
    bill
}

#[derive(Clone, Copy, Debug, Serialize)]
struct Limits {
    attempts: u8,
    depth: u8,
    cap: Cost,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            attempts: 3,
            depth: 2,
            cap: Cost {
                tokens: 2000,
                simulated_ms: 3000,
                microcredits: 8000,
            },
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Stop {
    Passed,
    Cancelled,
    Deadline,
    TokenLimit,
    CostLimit,
    Depth,
    Attempts,
    NoEvidence,
    Simple,
    NoChange,
    Overflow,
}

struct Budget {
    root: RootExecutionBudget,
    cancel: Arc<ChatTurnCancellation>,
    limits: Limits,
    used: Cost,
    attempts: u8,
    bill: Vec<Item>,
}

impl Budget {
    fn new(root: RootExecutionBudget, cancel: Arc<ChatTurnCancellation>, limits: Limits) -> Self {
        let mut limits = limits;
        limits.cap.simulated_ms = root.limit_ms(limits.cap.simulated_ms);
        Self {
            root,
            cancel,
            limits,
            used: Cost::default(),
            attempts: 0,
            bill: Vec::new(),
        }
    }
    fn check(&self, depth: u8) -> Result<(), Stop> {
        if self.cancel.is_requested() {
            return Err(Stop::Cancelled);
        }
        if self.root.is_expired() {
            return Err(Stop::Deadline);
        }
        if self.attempts >= self.limits.attempts {
            return Err(Stop::Attempts);
        }
        if depth > self.limits.depth {
            return Err(Stop::Depth);
        }
        Ok(())
    }

    // 先为完整的执行和验证预留开销，任何一项不足都不得开始执行或部分扣账。
    fn admit(&mut self, depth: u8, items: &[Item]) -> Result<(), Stop> {
        self.check(depth)?;
        let extra = items
            .iter()
            .try_fold(Cost::default(), |sum, i| sum.plus(i.cost))
            .ok_or(Stop::Overflow)?;
        let next = self.used.plus(extra).ok_or(Stop::Overflow)?;
        let cap = self.limits.cap;
        if next.tokens > cap.tokens {
            return Err(Stop::TokenLimit);
        }
        if next.microcredits > cap.microcredits {
            return Err(Stop::CostLimit);
        }
        if next.simulated_ms > cap.simulated_ms
            || self.root.limit_ms(extra.simulated_ms) < extra.simulated_ms
        {
            return Err(Stop::Deadline);
        }
        let executions = items.iter().filter(|i| i.stage == Stage::Execute).count();
        let attempts = self
            .attempts
            .checked_add(u8::try_from(executions).map_err(|_| Stop::Overflow)?)
            .ok_or(Stop::Overflow)?;
        if attempts > self.limits.attempts {
            return Err(Stop::Attempts);
        }
        self.check(depth)?;
        self.used = next;
        self.bill.extend_from_slice(items);
        self.attempts = attempts;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Fixed,
    Adaptive,
}

fn next_allowed(mode: Mode, ambiguity: usize, verdict: Verdict) -> Result<(), Stop> {
    // 两臂都不重放未知投递、失效观察、未核实或不适合重做的结果。
    if verdict != Verdict::WrongTarget {
        return Err(Stop::NoEvidence);
    }
    if mode == Mode::Adaptive && ambiguity < 2 {
        return Err(Stop::Simple);
    }
    Ok(())
}

fn run(sample: &Sample, candidate: &Proposal, mode: Mode, budget: &mut Budget) -> Result<(), Stop> {
    let task = &sample.task;
    budget.admit(0, &attempt_cost(task, Guidance::default()))?;
    let mut last = sample.prior.clone();
    let mut seen = vec![last.choice];
    let mut skipped = false;
    for strategy in [Strategy::Experience, candidate.strategy] {
        if last.passed() {
            return Ok(());
        }
        next_allowed(mode, task.input.ambiguity(), last.verdict)?;
        let depth = budget.attempts;
        budget.check(depth)?;
        let guidance = strategy.apply(sample);
        budget.admit(
            depth,
            &[item(Stage::Edit, json!([task.input.command, guidance]))],
        )?;
        if mode == Mode::Adaptive && seen.contains(&task.input.choose(guidance)) {
            skipped = true;
            continue;
        }
        budget.admit(depth, &attempt_cost(task, guidance))?;
        last = task.run(guidance);
        seen.push(last.choice);
    }
    if last.passed() {
        Ok(())
    } else if skipped {
        Err(Stop::NoChange)
    } else {
        Err(Stop::Attempts)
    }
}

fn sum(items: &[Item]) -> Cost {
    items
        .iter()
        .fold(Cost::default(), |sum, item| sum.plus(item.cost).unwrap())
}

fn compare_cost(
    mode: Mode,
    development: &[Item],
    tasks: &[Sample],
    candidate: &Proposal,
) -> (u32, Cost, Value) {
    let started = std::time::Instant::now();
    let mut bill = development.to_vec();
    let mut solved = 0;
    let mut logs = vec![];
    let mut attempts = 0;
    for task in tasks {
        let mut meter = Budget::new(
            RootExecutionBudget::establish(30_000),
            Arc::new(ChatTurnCancellation::new()),
            Limits::default(),
        );
        let deadline = meter.root.deadline_unix_ms();
        let outcome = run(task, candidate, mode, &mut meter);
        if outcome.is_ok() {
            solved += 1;
        }
        let stop = outcome.err().unwrap_or(Stop::Passed);
        assert_eq!(deadline, meter.root.deadline_unix_ms());
        assert_eq!(sum(&meter.bill), meter.used);
        assert_eq!(
            meter
                .bill
                .iter()
                .filter(|i| i.stage == Stage::Verify)
                .count(),
            meter.attempts as usize
        );
        if task.task.input.ambiguity() == 1 {
            assert_eq!(meter.attempts, 1);
            assert_eq!(meter.bill.len(), 2);
        }
        attempts += u32::from(meter.attempts);
        logs.push(
            json!({"id":task.task.id,"stop":stop,"cost":meter.used,"attempts":meter.attempts}),
        );
        bill.extend(meter.bill);
    }
    let total = sum(&bill);
    let mut stages = vec![];
    for stage in [Stage::Generate, Stage::Edit, Stage::Execute, Stage::Verify] {
        let lines = bill
            .iter()
            .filter(|i| i.stage == stage)
            .copied()
            .collect::<Vec<_>>();
        stages.push(json!({"stage":stage,"count":lines.len(),"cost":sum(&lines)}));
    }
    (
        solved,
        total,
        json!({"mode":mode,"solved":solved,"tasks":tasks.len(),"task_attempts":attempts,
        "development":sum(development),"total":total,"stages":stages,"task_logs":logs,
        "actual_billing":null,"replay_us":started.elapsed().as_micros()}),
    )
}

#[test]
fn adaptive_and_fixed_count_all_phases_under_the_same_cap() {
    let start = std::time::Instant::now();
    let db = lab();
    let (proposals, training) = propose(&db);
    let bill = generation_cost(&training, &proposals);
    assert_eq!(
        bill.iter().filter(|i| i.stage == Stage::Execute).count(),
        56
    );
    assert_eq!(bill.iter().filter(|i| i.stage == Stage::Verify).count(), 56);
    let tasks = prepare(&db, simulator::cost_cases());
    assert!(tasks.iter().all(|s| simulator::held_out()
        .iter()
        .chain(simulator::training().iter())
        .all(|t| t.id != s.task.id && t.input.command != s.task.input.command)));
    let common_us = start.elapsed().as_micros();
    let (fixed, full, f) = compare_cost(Mode::Fixed, &bill, &tasks, &proposals[1]);
    let (adaptive, spent, a) = compare_cost(Mode::Adaptive, &bill, &tasks, &proposals[1]);
    println!(
        "A05_JSON {}",
        json!({"fixed":f,"adaptive":a,"common_us":common_us,"limits":Limits::default()})
    );
    assert_eq!(fixed, 8);
    assert_eq!(adaptive, fixed);
    assert!(
        spent.tokens < full.tokens
            && spent.microcredits < full.microcredits
            && spent.simulated_ms < full.simulated_ms
    );
    assert_eq!(f["task_attempts"], 24);
    assert_eq!(a["task_attempts"], 16);
}

fn fresh() -> Budget {
    Budget::new(
        RootExecutionBudget::establish(30_000),
        Arc::new(ChatTurnCancellation::new()),
        Limits::default(),
    )
}

#[test]
fn unknown_delivery_unverified_or_simple_tasks_never_gain_adaptive_attempts() {
    for verdict in [
        Verdict::DeliveryUnknown,
        Verdict::StaleObservation,
        Verdict::Unverified,
        Verdict::ExecutionFailed,
        Verdict::GoalFailed,
        Verdict::Verified,
    ] {
        for mode in [Mode::Fixed, Mode::Adaptive] {
            assert_eq!(next_allowed(mode, 3, verdict), Err(Stop::NoEvidence));
        }
    }
    assert_eq!(
        next_allowed(Mode::Adaptive, 1, Verdict::WrongTarget),
        Err(Stop::Simple)
    );
    assert!(next_allowed(Mode::Adaptive, 2, Verdict::WrongTarget).is_ok());
}

#[test]
fn no_partial_admission_when_any_resource_is_exhausted() {
    let work = attempt_cost(&simulator::cost_cases()[0], Guidance::default());
    let first = sum(&work);
    for expected in [
        Stop::TokenLimit,
        Stop::Deadline,
        Stop::CostLimit,
        Stop::Depth,
        Stop::Attempts,
    ] {
        let mut budget = fresh();
        budget.admit(0, &work).unwrap();
        match expected {
            Stop::TokenLimit => budget.limits.cap.tokens = first.tokens * 2 - 1,
            Stop::Deadline => budget.limits.cap.simulated_ms = first.simulated_ms * 2 - 1,
            Stop::CostLimit => budget.limits.cap.microcredits = first.microcredits * 2 - 1,
            Stop::Depth => budget.limits.depth = 0,
            Stop::Attempts => budget.limits.attempts = 1,
            _ => unreachable!(),
        }
        assert_eq!(budget.admit(1, &work), Err(expected));
        assert_eq!(budget.attempts, 1);
        assert_eq!(budget.used, first);
        assert_eq!(budget.bill.len(), 2);
    }
    let mut overflow = fresh();
    overflow.used.tokens = u64::MAX;
    assert_eq!(overflow.admit(0, &work), Err(Stop::Overflow));
    assert!(overflow.bill.is_empty());
}

#[test]
fn cancellation_after_edit_and_expired_or_short_root_prevent_new_attempts() {
    let mut budget = fresh();
    let work = attempt_cost(&simulator::cost_cases()[0], Guidance::default());
    budget.admit(0, &work).unwrap();
    budget
        .admit(1, &[item(Stage::Edit, json!("review"))])
        .unwrap();
    let used = budget.used;
    Arc::clone(&budget.cancel).request();
    assert_eq!(budget.admit(1, &work), Err(Stop::Cancelled));
    assert_eq!(budget.used, used);
    assert_eq!(budget.attempts, 1);
    let mut expired = Budget::new(
        RootExecutionBudget::from_started_at(1, 1),
        Arc::new(ChatTurnCancellation::new()),
        Limits::default(),
    );
    assert_eq!(expired.admit(0, &work), Err(Stop::Deadline));
    let mut short = Budget::new(
        RootExecutionBudget::establish(30),
        Arc::new(ChatTurnCancellation::new()),
        Limits::default(),
    );
    assert_eq!(short.admit(0, &work), Err(Stop::Deadline));
    assert!(short.bill.is_empty());
}
