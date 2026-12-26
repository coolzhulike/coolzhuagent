//! 正式上下文与离线评测共用同一检索回退、预算选择和 Token 估算。
use runtime::{MemoryBeadQueryOptions, MemoryBeadView};

pub(crate) fn query_or_fallback<T: MemoryBeadView + Clone>(
    beads: &[T],
    query: &MemoryBeadQueryOptions,
) -> (Vec<T>, &'static str) {
    let hits = runtime::query_memory_beads(beads, query);
    if hits.is_empty() {
        (
            runtime::select_prompt_memory_beads(beads, query.limit),
            "prompt_fallback",
        )
    } else {
        (hits, "keyword")
    }
}

pub(crate) struct Selection<T> {
    pub selected: Vec<T>,
    pub used_tokens: u32,
    pub budget_skipped_ids: Vec<String>,
}

pub(crate) fn fit<T>(
    candidates: impl IntoIterator<Item = T>,
    limit: usize,
    budget: u32,
    cost: impl Fn(&T) -> u32,
    id: impl Fn(&T) -> &str,
) -> Selection<T> {
    let mut selected = Vec::new();
    let mut used_tokens = 0_u32;
    let mut budget_skipped_ids = Vec::new();
    for bead in candidates {
        let tokens = cost(&bead);
        if selected.len() >= limit || tokens > budget - used_tokens {
            budget_skipped_ids.push(id(&bead).to_owned());
            continue;
        }
        used_tokens += tokens;
        selected.push(bead);
    }
    Selection {
        selected,
        used_tokens,
        budget_skipped_ids,
    }
}

/// REQ-WEB-CTX-001 按中日韩字符和其他字符的不同权重估计长度。
pub(crate) fn estimate_bead_tokens(text: &str) -> u32 {
    if text.is_empty() {
        return 0;
    }
    let mut cjk = 0usize;
    let mut ascii = 0usize;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii += 1;
        } else if ('\u{4E00}'..='\u{9FFF}').contains(&ch)
            || ('\u{3040}'..='\u{30FF}').contains(&ch)
            || ('\u{AC00}'..='\u{D7A3}').contains(&ch)
        {
            cjk += 1;
        } else {
            ascii += 1;
        }
    }
    let estimate = ((cjk as f32) * 0.55 + (ascii as f32) * 0.25).ceil() as u32;
    estimate.max(1)
}
