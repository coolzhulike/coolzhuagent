use super::*;

fn encoded(text: &str) -> String {
    let mut vector = runtime::hash_embed(text, DIM);
    let norm = vector.iter().map(|x| x * x).sum::<f32>().sqrt();
    for x in &mut vector {
        *x /= norm;
    }
    STANDARD.encode(runtime::encode_vector(&vector))
}

fn input(d: &Record) -> Embedding {
    Embedding {
        id: d.id.clone(),
        vector: encoded(&d.text),
        tokens: memory_selection::estimate_bead_tokens(&d.text),
    }
}

#[test]
fn excludes_wrong_origin_expired_and_foreign_before_embedding() {
    let (docs, cases) = collection::extended();
    assert_eq!(docs.len(), 505);
    assert_eq!(cases.len(), 22);
    let ids = docs
        .iter()
        .filter(|d| visible(d))
        .map(|d| d.id.as_str())
        .collect::<BTreeSet<_>>();
    for bad in [
        "old-approval",
        "old-docs",
        "old-revert",
        "foreign",
        "foreign-task",
        "closed",
        "future",
        "cancelled",
        "outside",
        "invented",
        "raw",
        "tool",
        "history-0",
    ] {
        assert!(!ids.contains(bad), "{bad}");
    }
    for c in cases {
        assert!(c.expected.iter().all(|k| ids.contains(k)), "{}", c.query);
    }
    assert!(ids.contains("approval") && ids.contains("task") && ids.contains("room"));
}

#[test]
fn invalid_or_partial_index_never_leaves_vectors_in_the_archive() {
    let root = tempfile::tempdir().unwrap();
    let rows = collection::extended().0;
    let mut db = Archive::create(&root.path().join("review.sqlite"), &rows).unwrap();
    for docs in [
        vec![input(&rows[0])],
        vec![input(&rows[0]), input(&rows[0])],
        vec![input(&rows[1])],
    ] {
        assert!(db.index(docs).is_err());
        assert_eq!(
            db.db
                .query_row(
                    "SELECT count(*) FROM facts WHERE vec IS NOT NULL",
                    [],
                    |r| r.get::<_, usize>(0)
                )
                .unwrap(),
            0
        );
    }
    db.index(rows.iter().filter(|d| visible(d)).map(input).collect())
        .unwrap();
    assert_eq!(
        db.read(true).unwrap().len(),
        rows.iter().filter(|d| visible(d)).count()
    );
    assert_eq!(
        db.db
            .query_row("SELECT count(*) FROM facts", [], |r| r.get::<_, usize>(0))
            .unwrap(),
        rows.len()
    );
    for encoded in [
        STANDARD.encode([0u8; 16]),
        STANDARD.encode([0u8; DIM * 4]),
        STANDARD.encode(runtime::encode_vector(&[f32::NAN; DIM])),
    ] {
        assert!(decode(&encoded).is_err());
    }
}

#[test]
fn identical_budget_and_rule_for_all_modes_no_gold_ids_in_requests() {
    let (docs, _) = collection::extended();
    let mut items = docs
        .into_iter()
        .map(|mut row| {
            row.vector = runtime::hash_embed(&row.text, DIM);
            Item { tokens: 12, row }
        })
        .collect::<Vec<_>>();
    let query = "变更清单";
    let vector = runtime::hash_embed(query, DIM);
    for method in [
        Mode::Keyword,
        Mode::Semantic,
        Mode::Small,
        Mode::Adaptive,
        Mode::Full,
    ] {
        let result = select(&items, query, method, &vector).unwrap();
        assert_eq!(result.ids[0], "approval");
        assert!(result.body_tokens <= retrieval::BUDGET && result.ids.len() <= retrieval::LIMIT);
        assert!(!result.prompt.contains("XML"));
        if method == Mode::Small {
            assert_eq!(result.reranked, 4);
        }
        if method == Mode::Full {
            assert_eq!(result.reranked, 24);
        }
    }
    items[0].tokens = retrieval::BUDGET + 1;
    assert!(select(&items, query, Mode::Semantic, &vector).is_err());
    assert!(serde_json::from_value::<Request>(
        json!({"mode":"keyword","query":query,"expected":["docs"]})
    )
    .is_err());
}

#[test]
fn fixed_collection_and_semantic_fallback_remain_independent() {
    assert_eq!(fixture::corpus().len(), 400);
    let rows = vec![Item {
        tokens: 12,
        row: fixture::make("code", "event", "hello", "code"),
    }];
    let result = select(&rows, "hello", Mode::Semantic, &[0.; DIM]).unwrap();
    assert!(result.fallback);
    assert_eq!(result.ids, vec!["code"]);
    assert!(read_line::<Request>(&mut br#"{"query":"unclosed"}"#.as_slice()).is_err());
}
