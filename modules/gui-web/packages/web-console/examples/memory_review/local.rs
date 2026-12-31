//! 只接收固定合成语料的本机向量与分词计数。没有生产库路径、模型下载或网络配置。
use super::{
    fixture, memory_selection,
    retrieval::{self, Method},
    Record, DAY, NOW,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use runtime::{MemoryBeadView, SemanticIndex};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, BufRead, Read, Write},
    time::Instant,
};

#[path = "local/collection.rs"]
mod collection;
#[path = "local/pressure.rs"]
mod pressure;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const DIM: usize = 512;
const MAX_INPUT: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Embedding {
    id: String,
    vector: String,
    tokens: u32,
}

fn decode(encoded: &str) -> Result<Vec<f32>> {
    let bytes = STANDARD.decode(encoded)?;
    if bytes.len() != DIM * 4 {
        return Err("向量维度不符".into());
    }
    let v = runtime::decode_vector(&bytes);
    let norm: f32 = v.iter().map(|n| n * n).sum();
    if !(0.999..=1.001).contains(&norm) {
        return Err("向量须有限且归一化".into());
    }
    Ok(v)
}

#[derive(Clone, Debug)]
struct Item {
    row: Record,
    tokens: u32,
}

fn visible(row: &Record) -> bool {
    matches!(
        row.source.as_str(),
        "user_rule" | "user" | "code" | "summary" | "note"
    ) && row.eligible()
}

struct Archive {
    db: Connection,
}

impl Archive {
    fn create(path: &std::path::Path, docs: &[Record]) -> Result<Self> {
        let mut db = Connection::open(path)?;
        db.execute_batch("CREATE TABLE facts(
          id TEXT PRIMARY KEY, body TEXT NOT NULL, visible INTEGER NOT NULL, vec BLOB, tokens INTEGER);")?;
        db.execute_batch("CREATE TABLE generation(origin BLOB NOT NULL,epoch INTEGER NOT NULL);
            INSERT INTO generation VALUES(randomblob(16),0);
            CREATE TRIGGER add_fact AFTER INSERT ON facts BEGIN UPDATE generation SET epoch=epoch+1; END;
            CREATE TRIGGER change_fact AFTER UPDATE ON facts BEGIN UPDATE generation SET epoch=epoch+1; END;
            CREATE TRIGGER remove_fact AFTER DELETE ON facts BEGIN UPDATE generation SET epoch=epoch+1; END;")?;
        let tx = db.transaction()?;
        for row in docs {
            tx.execute(
                "INSERT INTO facts(id,body,visible) VALUES(?1,?2,?3)",
                params![row.id, serde_json::to_string(row)?, visible(row)],
            )?;
        }
        tx.commit()?;
        Ok(Self { db })
    }

    fn index(&mut self, embeddings: Vec<Embedding>) -> Result<()> {
        let tx = self.db.transaction()?;
        for item in embeddings {
            let vector = runtime::encode_vector(&decode(&item.vector)?);
            if item.tokens == 0
                || item.tokens > 8192
                || tx.execute(
                    "UPDATE facts SET vec=?1,tokens=?2
                WHERE id=?3 AND visible=1 AND vec IS NULL",
                    params![vector, item.tokens, item.id],
                )? != 1
            {
                return Err("索引重复、越权或分词无效".into());
            }
        }
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM facts WHERE visible=1 AND vec IS NULL)",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            return Err("可见行缺向量".into());
        }
        tx.commit()?;
        Ok(())
    }

    fn read(&self, vectors: bool) -> Result<Vec<Item>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT id,body,tokens,CASE WHEN ?1 THEN vec END FROM facts
            WHERE visible=1 ORDER BY rowid",
        )?;
        let mut rows = stmt.query([vectors])?;
        let mut result = Vec::new();
        while let Some(r) = rows.next()? {
            let mut row: Record = serde_json::from_str(&r.get::<_, String>(1)?)?;
            if !visible(&row) || row.id != r.get::<_, String>(0)? {
                return Err("事实来源失效".into());
            }
            if vectors {
                let bytes = r.get::<_, Vec<u8>>(3)?;
                if bytes.len() != DIM * 4 {
                    return Err("向量行被截断".into());
                }
                row.vector = runtime::decode_vector(&bytes);
            }
            result.push(Item {
                row,
                tokens: r.get(2)?,
            });
        }
        Ok(result)
    }
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Keyword,
    Semantic,
    Small,
    Adaptive,
    Full,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    mode: Mode,
    query: String,
    vector: Option<String>,
    cache: Option<pressure::Spec>,
}

#[derive(Serialize, Debug)]
struct Selection {
    ids: Vec<String>,
    prompt: String,
    body_tokens: u32,
    reranked: usize,
    read_rows: usize,
    fallback: bool,
}

fn select(items: &[Item], query: &str, mode: Mode, vector: &[f32]) -> Result<Selection> {
    let mut tokens = BTreeMap::new();
    let (mut rules, others): (Vec<_>, Vec<_>) = items
        .iter()
        .filter(|item| visible(&item.row))
        .map(|item| {
            tokens.insert(item.row.id.as_str(), item.tokens);
            &item.row
        })
        .partition(|row| row.pinned());
    rules.sort_by_key(|d| (std::cmp::Reverse(d.created), &d.id));
    let mut fallback = false;
    let (ranked, reranked) = match mode {
        Mode::Keyword | Mode::Semantic => {
            // 与宿主相同的精确余弦索引、8 条阈值、现有 keyword/提示回退与时间衰减。
            let mut ranked = Vec::new();
            if mode == Mode::Semantic {
                let mut index = runtime::BruteForceCosineIndex::new();
                for doc in &others {
                    index.add(doc.id.clone(), doc.vector.clone());
                }
                ranked = index
                    .search(vector, 8)
                    .into_iter()
                    .filter(|(_, s)| *s > 0.25)
                    .filter_map(|(id, _)| others.iter().copied().find(|row| row.id == id))
                    .collect();
            }
            if ranked.is_empty() {
                fallback = mode == Mode::Semantic;
                let options = runtime::MemoryBeadQueryOptions {
                    q: Some(query.into()),
                    limit: retrieval::LIMIT,
                    prompt_only: true,
                    ..Default::default()
                };
                let visible: Vec<_> = others.iter().map(|row| (*row).clone()).collect();
                let (hits, _) = memory_selection::query_or_fallback(&visible, &options);
                ranked = hits
                    .iter()
                    .filter_map(|d| others.iter().copied().find(|row| row.id == d.id))
                    .collect();
            }
            let score = |row: &Record| runtime::effective_recall_score(row, NOW, 7 * DAY);
            ranked.sort_by(|a, b| score(b).total_cmp(&score(a)));
            (ranked, 0)
        }
        method => retrieval::hybrid(
            &others,
            query,
            vector,
            match method {
                Mode::Small => Method::Small,
                Mode::Adaptive => Method::Adaptive,
                Mode::Full => Method::Full,
                _ => unreachable!(),
            },
        ),
    };
    let selection = memory_selection::fit(
        rules.into_iter().chain(ranked),
        retrieval::LIMIT,
        retrieval::BUDGET,
        |doc| tokens[doc.id.as_str()],
        |doc| &doc.id,
    );
    let selected: Vec<_> = selection.selected.into_iter().cloned().collect();
    let ids = selected
        .iter()
        .map(|doc| doc.id.clone())
        .collect::<Vec<_>>();
    if items
        .iter()
        .any(|item| visible(&item.row) && item.row.pinned() && !ids.contains(&item.row.id))
    {
        return Err("关键规则超出上限，停止构造上下文".into());
    }
    Ok(Selection {
        ids,
        prompt: runtime::render_prompt_memory_context(&selected),
        body_tokens: selection.used_tokens,
        reranked,
        read_rows: items.len(),
        fallback,
    })
}

fn read_line<T: serde::de::DeserializeOwned>(reader: &mut impl BufRead) -> Result<Option<T>> {
    let mut line = String::new();
    let n = reader.take(MAX_INPUT as u64 + 1).read_line(&mut line)?;
    if n == 0 {
        return Ok(None);
    }
    if n > MAX_INPUT || !line.ends_with('\n') {
        return Err("离线输入过长或被截断".into());
    }
    Ok(Some(serde_json::from_str(&line)?))
}

fn send(value: Value) -> Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &value)?;
    writeln!(out)?;
    out.flush()?;
    Ok(())
}

pub(super) fn serve(dataset: &str) -> Result<()> {
    let mut lines = io::stdin().lock();
    let root = tempfile::tempdir()?;
    let (docs, cases) = match dataset {
        "fixed" => (fixture::corpus(), fixture::validation()),
        "extended" => collection::extended(),
        "pressure" => pressure::corpus(false),
        "shifted" => pressure::corpus(true),
        _ => return Err("未知合成集".into()),
    };
    let mut archive = Archive::create(&root.path().join("review.sqlite"), &docs)?;
    let filtered: Vec<_> = docs.iter().filter(|d| visible(d)).collect();
    let keys: BTreeSet<_> = filtered.iter().map(|d| d.id.as_str()).collect();
    if keys.len() != filtered.len()
        || cases
            .iter()
            .any(|c| c.expected.iter().any(|id| !keys.contains(id)))
    {
        return Err("合成集有重复条目或期望项不在当前可见范围".into());
    }
    let cases = cases
        .into_iter()
        .map(|c| json!({"group":c.group,"query":c.query,"expected":c.expected}))
        .collect::<Vec<_>>();
    send(
        json!({"rows":docs.len(),"eligible":filtered.iter().map(|r|json!({"id":r.id,"text":r.text,"rule":r.pinned()})).collect::<Vec<_>>(),
        "cases":cases,"dimension":DIM,"budget":retrieval::BUDGET,"limit":retrieval::LIMIT}),
    )?;
    drop(docs);
    archive.index(read_line(&mut lines)?.ok_or("缺少索引")?)?;
    send(json!({"indexed":true}))?;
    let mut cache = pressure::Cache::default();
    while let Some(input) = read_line::<Request>(&mut lines)? {
        let start = Instant::now();
        if input.query.len() > 4096 || input.query.trim().is_empty() {
            return Err("无效查询".into());
        }
        let vector = match (input.mode, input.vector) {
            (Mode::Keyword, None) => Vec::new(),
            (Mode::Keyword, Some(_)) | (_, None) => return Err("查询向量与方案不匹配".into()),
            (_, Some(encoded)) => decode(&encoded)?,
        };
        let (answer, stats) = if let Some(spec) = input.cache {
            if input.mode != Mode::Adaptive {
                return Err("压力对照固定使用按需重排".into());
            }
            let (answer, stats) = cache.query(&archive, spec, &input.query, &vector)?;
            (answer, Some(stats))
        } else {
            cache = pressure::Cache::default();
            let docs = archive.read(input.mode != Mode::Keyword)?;
            (select(&docs, &input.query, input.mode, &vector)?, None)
        };
        let took = start.elapsed().as_micros();
        send(json!({"result":answer,"retrieve_us":took,"cache":stats}))?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "local/tests.rs"]
mod tests;
