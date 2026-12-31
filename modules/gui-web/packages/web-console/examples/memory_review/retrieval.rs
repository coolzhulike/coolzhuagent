//! 各方案共享可见范围、预算和语料。仅离线试验，未挂到聊天热路径。
use super::*;
use std::collections::BTreeSet;
pub const DIM: usize = 128;
pub const LIMIT: usize = 4;
pub const BUDGET: u32 = 56;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Method {
    None,
    Existing,
    Vector,
    Small,
    Adaptive,
    Full,
}

pub fn embed(text: &str) -> Vec<f32> {
    runtime::hash_embed(text, DIM)
}

pub struct ResultSet<'a> {
    pub selection: memory_selection::Selection<&'a Record>,
    pub reranked: usize,
}

fn words(query: &str) -> BTreeSet<String> {
    let mut terms = BTreeSet::new();
    for piece in query.split(|ch: char| !(ch.is_alphanumeric() || matches!(ch, '_' | '.' | '-'))) {
        let text = piece.trim_matches('.');
        if text.is_empty() {
            continue;
        }
        if text.is_ascii() {
            terms.insert(text.to_ascii_lowercase());
        } else {
            let chars: Vec<_> = text.chars().collect();
            terms.extend(chars.windows(2).map(|pair| pair.iter().collect::<String>()));
        }
    }
    terms
}

struct Candidate<'a> {
    doc: &'a Record,
    lexical: f32,
    similarity: f32,
    named: bool,
    score: f32,
}

fn similarity(left: &[f32], right: &[f32]) -> f32 {
    let value = runtime::cosine_similarity(left, right);
    if value.is_finite() {
        value.clamp(0., 1.)
    } else {
        0.
    }
}

pub(super) fn hybrid<'a>(
    docs: &[&'a Record],
    query: &str,
    vector: &[f32],
    method: Method,
) -> (Vec<&'a Record>, usize) {
    let terms = words(query);
    if terms.is_empty() {
        return (vec![], 0);
    }
    let mut pool = Vec::new();
    for &doc in docs {
        let text = doc.text.to_ascii_lowercase();
        let named = doc
            .entity_key()
            .is_some_and(|k| terms.contains(&k.to_ascii_lowercase()));
        let coverage =
            terms.iter().filter(|t| text.contains(t.as_str())).count() as f32 / terms.len() as f32;
        let sim = similarity(&doc.vector, vector);
        let score = if named { 1.0 } else { 0.0 } + 0.55 * coverage + 0.45 * sim;
        if score > 0.0 {
            pool.push(Candidate {
                doc,
                lexical: coverage,
                similarity: sim,
                named,
                score,
            });
        }
    }
    pool.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.doc.id.cmp(&b.doc.id)));
    // 有明确实体或明显领先时仅精排少量候选。分差很小才扩大搜索。
    let ambiguous = pool.len() > 4 && !pool[0].named && pool[0].score - pool[1].score < 0.12;
    let width = match method {
        Method::Full => 24,
        Method::Adaptive if ambiguous => 24,
        _ => 4,
    };
    pool.truncate(width);
    let evaluated = pool.len();
    // 已有可信的完整词组时，不让只撞到一个常见词的条目占用剩余预算。
    // 明确点名的其他实体仍可入选，不能因此截断比较类问题。
    let exact = terms.len() > 1
        && pool
            .iter()
            .any(|c| c.doc.confidence() >= 0.5 && c.lexical == 1.0);
    pool.retain(|c| {
        c.doc.confidence() >= 0.5
            && (!exact || c.named || c.lexical == 1.0)
            && (c.named
                || c.lexical >= 0.5
                || (c.lexical >= 0.25 && c.similarity >= 0.25)
                || c.similarity >= 0.70)
    });
    for candidate in &mut pool {
        candidate.score += 0.15 * runtime::effective_recall_score(candidate.doc, NOW, 7 * DAY);
    }
    let mut result: Vec<&Record> = Vec::new();
    // 惩罚与已选项重复的向量，按实体去重。保留多个独立对象回答比较类问题。
    while !pool.is_empty() {
        let mut best = None;
        let mut max_score = 0.0;
        for (i, candidate) in pool.iter().enumerate() {
            let overlap = result
                .iter()
                .map(|doc| similarity(&doc.vector, &candidate.doc.vector))
                .fold(0.0, f32::max);
            let score = candidate.score - 0.42 * overlap;
            if score > max_score {
                best = Some(i);
                max_score = score;
            }
        }
        let Some(i) = best else { break };
        let chosen = pool.remove(i).doc;
        result.push(chosen);
        pool.retain(|c| {
            (chosen.key.is_empty() || c.doc.key != chosen.key) && c.doc.text != chosen.text
        });
    }
    (result, evaluated)
}

pub fn select<'a>(docs: &'a [Record], query: &str, method: Method) -> ResultSet<'a> {
    let (mandatory, others): (Vec<_>, Vec<_>) = docs
        .iter()
        .filter(|d| method != Method::None && d.eligible())
        .partition(|d| d.pinned());
    let (ranked, reranked) = match method {
        Method::None => (Vec::new(), 0),
        Method::Existing => {
            let options = runtime::MemoryBeadQueryOptions {
                q: Some(query.into()),
                limit: LIMIT,
                prompt_only: true,
                ..Default::default()
            };
            let visible = others.iter().map(|d| (*d).clone()).collect::<Vec<_>>();
            let (mut ranked, _) = memory_selection::query_or_fallback(&visible, &options);
            let score = |x: &Record| runtime::effective_recall_score(x, NOW, 7 * DAY);
            ranked.sort_by(|a, b| score(b).total_cmp(&score(a)));
            (
                ranked
                    .iter()
                    .filter_map(|d| others.iter().copied().find(|o| o.id == d.id))
                    .collect(),
                0,
            )
        }
        Method::Vector => {
            let vector = embed(query);
            let mut pool = others
                .iter()
                .map(|d| (*d, similarity(&vector, &d.vector)))
                .collect::<Vec<_>>();
            pool.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.id.cmp(&b.0.id)));
            (
                pool.into_iter()
                    .take(LIMIT)
                    .filter(|(_, score)| *score > 0.)
                    .map(|(d, _)| d)
                    .collect(),
                0,
            )
        }
        _ => hybrid(&others, query, &embed(query), method),
    };
    let selection = memory_selection::fit(
        mandatory.into_iter().chain(ranked),
        LIMIT,
        BUDGET,
        |d| memory_selection::estimate_bead_tokens(&d.text),
        |d| &d.id,
    );
    ResultSet {
        selection,
        reranked,
    }
}
