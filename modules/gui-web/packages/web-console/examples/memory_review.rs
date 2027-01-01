//! CZ-M02。固定基准使用临时数据库和本地词袋向量。--local-review 只接收合成集的本地向量。
#[path = "memory_review/fixture.rs"]
mod fixture;
#[path = "memory_review/hot.rs"]
mod hot;
#[path = "memory_review/local.rs"]
mod local;
#[path = "../src/memory_selection.rs"]
mod memory_selection;
#[path = "memory_review/retrieval.rs"]
mod retrieval;

use fixture::Record;
use retrieval::Method;
use runtime::MemoryBeadView;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Instant;

const DAY: u64 = 86_400_000;
const NOW: u64 = 20_000 * DAY;
const RUNS: usize = 12;

fn latency(mut samples: Vec<u128>) -> Value {
    samples.sort_unstable();
    let percentile = |p: usize| samples[(samples.len() * p).div_ceil(100) - 1];
    json!({"p50_us":percentile(50),"p95_us":percentile(95)})
}

fn evaluate(
    db: &Connection,
    method: Method,
    repeats: usize,
    cases: &[fixture::Case],
) -> rusqlite::Result<Value> {
    score(method, repeats, cases, || match method {
        Method::None => Ok(vec![]),
        Method::Existing => fixture::read(db, false),
        _ => fixture::read(db, true),
    })
}

fn score(
    method: Method,
    repeats: usize,
    cases: &[fixture::Case],
    load: impl FnMut() -> rusqlite::Result<Vec<Record>>,
) -> rusqlite::Result<Value> {
    score_with_fallback(method, repeats, cases, load, None)
}

fn score_with_fallback(
    method: Method,
    repeats: usize,
    cases: &[fixture::Case],
    mut load: impl FnMut() -> rusqlite::Result<Vec<Record>>,
    fallback: Option<&Connection>,
) -> rusqlite::Result<Value> {
    let mut cold_reads = 0;
    let mut evidence: Vec<Value> = Vec::new();
    let (mut retrieval, mut total) = (Vec::new(), Vec::new());
    let (mut found, mut expected, mut wrong, mut returned, mut empty_correct) = (0, 0, 0, 0, 0);
    let (mut tokens, mut reranked) = (0, 0);
    for run in 0..repeats {
        for (i, case) in cases.iter().enumerate() {
            let start = Instant::now();
            let docs = load()?;
            let begin = Instant::now();
            let first = retrieval::select(&docs, case.query, method);
            // 只根据检索结果决定回源，不读取评分标签。全量重算，不能把不同版本的冷热结果拼接。
            let disk;
            let result = if let Some(db) =
                fallback.filter(|_| first.selection.selected.iter().all(|d| d.pinned()))
            {
                cold_reads += 1;
                disk = fixture::read(db, true)?;
                let mut recovered = retrieval::select(&disk, case.query, method);
                recovered.reranked += first.reranked;
                recovered
            } else {
                first
            };
            retrieval.push(begin.elapsed().as_micros());
            let selection = result.selection;
            let ids = selection
                .selected
                .iter()
                .map(|d| d.id.as_str())
                .collect::<Vec<_>>();
            let rendered = selection
                .selected
                .iter()
                .map(|d| (*d).clone())
                .collect::<Vec<_>>();
            let prompt = runtime::render_prompt_memory_context(&rendered);
            let input = memory_selection::estimate_bead_tokens(&prompt)
                + memory_selection::estimate_bead_tokens(case.query);
            total.push(start.elapsed().as_micros());
            assert!(selection.selected.iter().all(|d| d.eligible()));
            assert!(selection.used_tokens <= retrieval::BUDGET && ids.len() <= retrieval::LIMIT);
            if method != Method::None {
                assert!(ids.contains(&"approval"))
            }
            if run > 0 {
                assert_eq!(evidence[i]["selected"], json!(ids), "重复运行顺序不一致");
                continue;
            }
            let hits = case.expected.iter().filter(|id| ids.contains(id)).count();
            // 宿主固定规则必须保留，只有查询需要该规则时才纳入相关性分母。
            let optional = selection
                .selected
                .iter()
                .filter(|d| !d.pinned() || case.expected.contains(&d.id.as_str()))
                .count();
            found += hits;
            expected += case.expected.len();
            returned += optional;
            wrong += optional - hits;
            empty_correct += usize::from(case.expected.is_empty() && optional == 0);
            tokens += input;
            reranked += result.reranked;
            evidence.push(json!({"group":case.group,"query":case.query,"expected":case.expected,"selected":ids,
                "estimated_input":input,"budget_skipped":selection.budget_skipped_ids,"reranked":result.reranked}));
        }
    }
    Ok(
        json!({"method":method,"cold_reads":cold_reads,"samples":total.len(),"hits":found,"expected":expected,
        "wrong":wrong,"scored_selections":returned,"abstained_correctly":empty_correct,
        "mean_estimated_input":tokens as f64/cases.len() as f64,"reranked":reranked,
        "retrieval":latency(retrieval),"to_prompt":latency(total),"cases":evidence}),
    )
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let capacity =
        |value: Option<std::ffi::OsString>| match value.as_deref().and_then(|s| s.to_str()) {
            Some("128") => Ok(128 * 1024),
            Some("512") => Ok(512 * 1024),
            _ => Err("缓存容量应为 128 或 512 KiB"),
        };
    let cache = match args.next().as_deref().and_then(|s| s.to_str()) {
        Some("--local-review") => {
            return local::serve(
                args.next()
                    .as_deref()
                    .and_then(|s| s.to_str())
                    .ok_or("缺少语料类型")?,
            )
        }
        Some("--cache") => Some(capacity(args.next())?),
        Some("--verify-restart") => {
            let path = args.next().ok_or("缺少回放库")?;
            return hot::verify_reopen(std::path::Path::new(&path), capacity(args.next())?);
        }
        Some(_) => return Err("请使用 --cache 128 或 --cache 512".into()),
        None => None,
    };
    let root = tempfile::tempdir()?;
    let path = root.path().join("memory.sqlite3");
    let mut db = Connection::open(&path)?;
    let setup = fixture::prepare(&mut db)?;
    println!(
        "{}",
        json!({"setup":setup,"embedding":"runtime::hash_embed","dim":retrieval::DIM,
        "max_beads":retrieval::LIMIT,"budget":retrieval::BUDGET,"repeats":RUNS})
    );
    if let Some(bytes) = cache {
        return hot::run(&db, &path, bytes);
    }
    for method in [
        Method::None,
        Method::Existing,
        Method::Vector,
        Method::Small,
        Method::Adaptive,
        Method::Full,
    ] {
        for (name, cases) in [
            ("dev", fixture::cases()),
            ("validation", fixture::validation()),
        ] {
            let mut outcome = evaluate(&db, method, RUNS, &cases)?;
            outcome["split"] = json!(name);
            println!("{}", outcome);
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "memory_review/tests.rs"]
mod tests;
