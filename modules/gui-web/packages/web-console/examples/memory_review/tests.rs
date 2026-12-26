use super::*;
use fixture::{make, read};
use retrieval::{embed, select};

fn ids<'a>(docs: &'a [Record], query: &str) -> Vec<&'a str> {
    select(docs, query, Method::Adaptive)
        .selection
        .selected
        .into_iter()
        .map(|doc| doc.id.as_str())
        .collect()
}

#[test]
fn shared_selection_skips_oversized_items_without_wrapping_or_stopping() {
    let items = [
        ("first", 1),
        ("too-long", u32::MAX),
        ("fits", 2),
        ("last", 1),
    ];
    let result = memory_selection::fit(items, 2, u32::MAX, |d| d.1, |d| d.0);
    assert_eq!(result.selected, vec![("first", 1), ("fits", 2)]);
    assert_eq!(result.used_tokens, 3);
    assert_eq!(result.budget_skipped_ids, ["too-long", "last"]);
    assert!(memory_selection::fit(items, 0, 5, |d| d.1, |d| d.0)
        .selected
        .is_empty());
}

#[test]
fn stale_indexes_do_not_revive_replaced_scoped_or_untrusted_sources() {
    let mut db = Connection::open_in_memory().unwrap();
    fixture::prepare(&mut db).unwrap();
    db.execute_batch(
        "UPDATE document SET vector=(SELECT vector FROM document WHERE id='port');
        UPDATE document SET body=json_set(body,'$.state','revoked') WHERE id='port';",
    )
    .unwrap();
    let docs = read(&db, true).unwrap();
    for rejected in [
        "old", "other", "stale", "canceled", "future", "danger", "invented", "archive", "port",
    ] {
        assert!(!docs.iter().any(|d| d.id == rejected), "{rejected}");
    }
    let records = fixture::corpus();
    for query in ["api.port", "secrets.vault", "offline", "mint"] {
        assert!(select(&records, query, Method::Full)
            .selection
            .selected
            .iter()
            .all(|d| d.eligible()));
    }
}

#[test]
fn entity_vector_and_lexical_channels_work_independently() {
    let docs = [make("e", "app.setting", "模式保留", "user")];
    assert_eq!(ids(&docs, "App.Setting"), ["e"]);
    assert!(ids(&docs, "app.settings").is_empty());
    assert_eq!(ids(&docs, "模式"), ["e"]);
    let mut semantic = make("v", "other", "unrelated text", "code");
    semantic.vector = embed("alternate");
    assert_eq!(ids(&[semantic.clone()], "alternate"), ["v"]);
    semantic.vector = vec![f32::NAN; retrieval::DIM];
    assert!(ids(&[semantic.clone()], "alternate").is_empty());
    semantic.vector = vec![1.; 2];
    assert!(ids(&[semantic], "alternate").is_empty());
}

#[test]
fn confidence_and_diversity_block_noise_even_with_a_vector_match() {
    let mut docs = vec![
        make("a", "first", "match", "user"),
        make("b", "first", "match!", "code"),
        make("c", "second", "match and more", "user"),
        make("d", "third", "match", "note"),
    ];
    for item in &mut docs {
        item.vector = embed("match")
    }
    let selected = ids(&docs, "match");
    assert!(selected.contains(&"c"));
    assert!(!selected.contains(&"d"));
    assert_eq!(selected.len(), 2);
    assert!(ids(&docs, "").is_empty());
}

#[test]
fn only_ambiguous_candidates_expand_the_reranking_window() {
    let docs = (0..40)
        .map(|i| make(&i.to_string(), &format!("obj.{i}"), "shared name", "user"))
        .collect::<Vec<_>>();
    assert_eq!(select(&docs, "shared", Method::Adaptive).reranked, 24);
    assert_eq!(select(&docs, "shared", Method::Small).reranked, 4);
    assert_eq!(select(&docs, "obj.2 shared", Method::Adaptive).reranked, 4);
    assert_eq!(select(&docs, "obj.2 shared", Method::Full).reranked, 24);
}

#[test]
fn all_methods_use_the_same_cases_and_preserve_the_protected_rule() {
    let mut db = Connection::open_in_memory().unwrap();
    fixture::prepare(&mut db).unwrap();
    for method in [
        Method::None,
        Method::Existing,
        Method::Vector,
        Method::Small,
        Method::Adaptive,
        Method::Full,
    ] {
        let results = evaluate(&db, method, 1, &fixture::cases()).unwrap();
        assert_eq!(results["expected"], 13);
        assert_eq!(results["samples"], 16);
        if method == Method::None {
            assert_eq!(results["hits"], 0)
        }
        if method == Method::Adaptive {
            assert_eq!(results["abstained_correctly"], 4);
            assert!(results["hits"].as_u64().unwrap() >= 10);
        }
    }
}

#[test]
fn disjoint_queries_are_scored_without_showing_labels_to_retrieval() {
    let dev = fixture::cases();
    let held = fixture::validation();
    assert!(held.iter().all(|h| dev
        .iter()
        .all(|d| h.query != d.query && h.expected.iter().all(|e| !d.expected.contains(e)))));
    let mut db = Connection::open_in_memory().unwrap();
    fixture::prepare(&mut db).unwrap();
    let mut control = evaluate(&db, Method::Adaptive, 1, &held).unwrap();
    let existing = evaluate(&db, Method::Existing, 1, &held).unwrap();
    let vector = evaluate(&db, Method::Vector, 1, &held).unwrap();
    let field = |result: &Value, name: &str| result[name].as_u64().unwrap();
    let errors = |result: &Value| {
        field(result, "wrong") as f64 / field(result, "scored_selections").max(1) as f64
    };
    assert!(field(&control, "hits") >= field(&existing, "hits").max(field(&vector, "hits")));
    assert!(errors(&control) <= errors(&existing));
    assert!(
        control["mean_estimated_input"].as_f64().unwrap()
            <= existing["mean_estimated_input"].as_f64().unwrap()
    );
    let mut blind = fixture::validation();
    for case in &mut blind {
        case.expected = &[];
    }
    let mut masked = evaluate(&db, Method::Adaptive, 1, &blind).unwrap();
    for (left, right) in control["cases"]
        .as_array_mut()
        .unwrap()
        .iter()
        .zip(masked["cases"].as_array_mut().unwrap().iter())
    {
        assert_eq!(left["selected"], right["selected"]);
    }
}

#[test]
fn exact_query_avoids_spending_budget_on_partial_matches() {
    let docs = [
        make("only", "first", "long report", "user"),
        make("noise", "second", "long", "user"),
    ];
    assert_eq!(ids(&docs, "long report"), ["only"]);
}
