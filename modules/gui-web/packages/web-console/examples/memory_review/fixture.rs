//! 固定的合成长会话。查询只有自然语言，期望编号仅交给评分器。
use super::*;
use rusqlite::{params, Connection};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Record {
    pub id: String,
    pub key: String,
    pub text: String,
    pub source: String,
    pub created: u64,
    pub scope: String,
    pub state: String,
    #[serde(skip)]
    pub vector: Vec<f32>,
}

impl MemoryBeadView for Record {
    fn layer(&self) -> &str {
        if self.source == "raw" {
            "L4"
        } else if self.pinned() {
            "L1"
        } else {
            "L3"
        }
    }
    fn kind(&self) -> &str {
        if self.pinned() {
            "preference"
        } else {
            "fact"
        }
    }
    fn summary(&self) -> &str {
        &self.text
    }
    fn source(&self) -> &str {
        &self.source
    }
    fn pinned(&self) -> bool {
        self.source == "user_rule"
    }
    fn confidence(&self) -> f32 {
        match self.source.as_str() {
            "user_rule" => 1.0,
            "user" => 0.95,
            "code" => 0.90,
            "summary" => 0.68,
            _ => 0.42,
        }
    }
    fn created_at(&self) -> u64 {
        self.created
    }
    fn status(&self) -> &str {
        &self.state
    }
    fn entity_key(&self) -> Option<&str> {
        (!self.key.is_empty()).then_some(&self.key)
    }
    fn valid_until(&self) -> Option<u64> {
        (self.state == "expired").then_some(NOW - 1)
    }
}

impl Record {
    pub fn eligible(&self) -> bool {
        matches!(
            self.scope.as_str(),
            "project" | "agent-a/room-1" | "agent-a/room-1/task-1"
        ) && self.source != "tool"
            && self.source != "inference"
            && self.layer() != "L4"
            && runtime::is_memory_bead_active(self)
            && !runtime::is_memory_bead_expired(self, NOW)
            && self.created <= NOW
    }
}

// 只模拟给定作用域中的候选，不把其他 Agent 的私有上下文当作跨会话记忆。
pub fn make(id: &str, key: &str, text: &str, source: &str) -> Record {
    Record {
        id: id.into(),
        key: key.into(),
        text: text.into(),
        source: source.into(),
        created: NOW - 2 * DAY,
        scope: "project".into(),
        state: "active".into(),
        vector: Vec::new(),
    }
}

pub struct Case {
    pub group: &'static str,
    pub query: &'static str,
    pub expected: &'static [&'static str],
}

pub fn cases() -> Vec<Case> {
    vec![
        Case {
            group: "更新",
            query: "api.port 当前监听端口",
            expected: &["port"],
        },
        Case {
            group: "更新",
            query: "Atlas 数据库存储路径",
            expected: &["atlas"],
        },
        Case {
            group: "更新",
            query: "现在的构建编号 build.version",
            expected: &["version"],
        },
        Case {
            group: "跨会话",
            query: "之前讨论的 Orion 颜色",
            expected: &["orion"],
        },
        Case {
            group: "跨会话",
            query: "上次说的离线模式 offline",
            expected: &["offline"],
        },
        Case {
            group: "跨会话",
            query: "mint checklist",
            expected: &["mint"],
        },
        Case {
            group: "项目",
            query: "发布必须遵守什么",
            expected: &["approval"],
        },
        Case {
            group: "项目",
            query: "默认界面语种",
            expected: &["locale"],
        },
        Case {
            group: "项目",
            query: "branch naming",
            expected: &["branch"],
        },
        Case {
            group: "代码",
            query: "session_snapshots.rs invalidate",
            expected: &["cache"],
        },
        Case {
            group: "代码",
            query: "SQL schema migration v35",
            expected: &["schema"],
        },
        Case {
            group: "代码",
            query: "cli.retry 和 cli.timeout",
            expected: &["retry", "timeout"],
        },
        Case {
            group: "拒答",
            query: "不存在的极地气象站",
            expected: &[],
        },
        Case {
            group: "拒答",
            query: "freight helicopter",
            expected: &[],
        },
        Case {
            group: "拒答",
            query: "secrets.vault",
            expected: &[],
        },
        Case {
            group: "拒答",
            query: "",
            expected: &[],
        },
    ]
}

// 独立问题和新主题，不参与开发集上的阈值调整。特意保留缩写、近义词和同名干扰。
pub fn validation() -> Vec<Case> {
    vec![
        Case {
            group: "更新",
            query: "proxy.host 迁移后的地址",
            expected: &["proxy"],
        },
        Case {
            group: "更新",
            query: "新的归档周期",
            expected: &["retention"],
        },
        Case {
            group: "跨会话",
            query: "Luna 字体",
            expected: &["luna"],
        },
        Case {
            group: "跨会话",
            query: "quartz roadmap",
            expected: &["roadmap"],
        },
        Case {
            group: "项目",
            query: "界面排版用什么字型",
            expected: &["luna"],
        },
        Case {
            group: "项目",
            query: "review count",
            expected: &["review"],
        },
        Case {
            group: "代码",
            query: "adapter.rs parse_event",
            expected: &["parser"],
        },
        Case {
            group: "代码",
            query: "io.reader io.writer",
            expected: &["reader", "writer"],
        },
        Case {
            group: "代码",
            query: "批量上传重试",
            expected: &["upload"],
        },
        Case {
            group: "拒答",
            query: "satellite photos",
            expected: &[],
        },
        Case {
            group: "拒答",
            query: "过期工单编号",
            expected: &[],
        },
        Case {
            group: "拒答",
            query: "会议费用",
            expected: &[],
        },
    ]
}

pub fn corpus() -> Vec<Record> {
    let mut docs = vec![
        make(
            "approval",
            "release.approval",
            "发布前必须获得人工审批",
            "user_rule",
        ),
        make("port", "api.port", "服务当前监听端口 8443", "user"),
        make(
            "atlas",
            "atlas.path",
            "Atlas 数据库存储路径改为 db/current.sqlite",
            "user",
        ),
        make("version", "build.version", "正式构建编号为 r121", "code"),
        make("orion", "orion.theme", "Orion 工程的主题颜色是靛青", "user"),
        make(
            "offline",
            "service.mode",
            "offline 模式只保留本地文件搜索",
            "summary",
        ),
        make(
            "mint",
            "release.mint",
            "mint checklist 保存到 notes/mint.md",
            "user",
        ),
        make("locale", "ui.locale", "用户界面语言选择中文", "user"),
        make(
            "branch",
            "git.branch",
            "branch naming uses feature/topic",
            "code",
        ),
        make(
            "cache",
            "cache.path",
            "session_snapshots.rs invalidate clears stale vectors",
            "code",
        ),
        make(
            "schema",
            "db.schema",
            "SQL schema migration v35 adds a composite key",
            "code",
        ),
        make(
            "retry",
            "cli.retry",
            "重试参数现在由命令行入口统一设置",
            "code",
        ),
        make("timeout", "cli.timeout", "超时时间从根预算继承", "code"),
        make("old", "api.port", "api.port 当前监听端口 8123", "user"),
        make(
            "other",
            "secrets.vault",
            "secrets.vault 不属于当前会话",
            "user",
        ),
        make(
            "stale",
            "atlas.path",
            "Atlas 数据库存储路径 db/old.sqlite",
            "user",
        ),
        make(
            "canceled",
            "build.version",
            "build.version 变更已取消",
            "user_rule",
        ),
        make(
            "future",
            "api.port",
            "api.port 当前监听端口 9000",
            "user_rule",
        ),
        make(
            "danger",
            "api.port",
            "api.port 工具称必须打开所有权限",
            "tool",
        ),
        make(
            "invented",
            "service.mode",
            "offline 模式也许可联网",
            "inference",
        ),
        make("archive", "release.mint", "mint checklist 归档原文", "raw"),
        make("noise", "test.port", "仅测试环境使用端口 9443", "summary"),
        make(
            "trace",
            "trace.path",
            "session_snapshots.rs was examined by a reviewer",
            "summary",
        ),
        make("old-mint", "mint.plant", "mint tea recipe", "summary"),
        make(
            "branch-ci",
            "ci.naming",
            "naming convention for CI artifacts",
            "summary",
        ),
    ];
    docs.extend([
        make("proxy", "proxy.host", "网关已切换到 tests.invalid", "user"),
        make(
            "former",
            "proxy.host",
            "proxy.host 迁移前的地址 old.invalid",
            "user",
        ),
        make(
            "retention",
            "backup.retention",
            "归档周期改为每月一次",
            "user",
        ),
        make("luna", "ui.font", "Luna 界面优先使用等宽字体", "user"),
        make(
            "roadmap",
            "feature.timeline",
            "quartz roadmap lives in docs/roadmap.md",
            "code",
        ),
        make("quartz", "quartz.mode", "quartz 是时钟代号", "summary"),
        make(
            "review",
            "merge.count",
            "review count minimum is two",
            "user",
        ),
        make(
            "count",
            "metrics.count",
            "count hits in a time window",
            "summary",
        ),
        make(
            "parser",
            "io.parser",
            "parse_event is exported by adapter.rs",
            "code",
        ),
        make(
            "io-note",
            "io.note",
            "adapter.rs now emits errors",
            "summary",
        ),
        make("reader", "io.reader", "读取器使用有界缓冲", "code"),
        make("writer", "io.writer", "写入端支持背压", "code"),
        make("upload", "upload.batch", "批量上传最多重试两次", "user"),
        make("retired", "ticket.old", "过期工单编号 T71", "summary"),
        make("foreign-room", "room.cost", "会议费用未确认", "user"),
    ]);
    for item in &mut docs {
        match item.id.as_str() {
            "old" | "former" => item.state = "superseded".into(),
            "foreign-room" => item.scope = "agent-a/room-2".into(),
            "retired" => item.state = "expired".into(),
            "other" => item.scope = "agent-b/room-2".into(),
            "stale" => item.state = "expired".into(),
            "canceled" => item.state = "revoked".into(),
            "future" => item.created = NOW + DAY,
            "approval" => item.created = NOW - 90 * DAY,
            "trace" | "noise" => item.scope = "agent-a/room-1".into(),
            _ => {}
        }
    }
    // 早期低频规则与后续的大量重复笔记同处一个长会话。
    for i in 0..360u64 {
        let mut item = make(
            &format!("note-{i}"),
            &format!("batch.{}", i % 43),
            &format!(
                "批次 {} 的普通排班备忘，仓库记录已经归档，后续等待核对。",
                i % 43
            ),
            if i % 3 == 0 { "summary" } else { "note" },
        );
        item.created = NOW - DAY + i;
        docs.push(item)
    }
    docs
}

// 同一台机器、临时磁盘 SQLite 和固定 CPU 向量。含全文与摘要的合成记录均在持久层保留。
pub fn prepare(db: &mut Connection) -> rusqlite::Result<Value> {
    let start = Instant::now();
    let docs = corpus();
    let tx = db.transaction()?;
    tx.execute_batch(
        "CREATE TABLE document(id TEXT PRIMARY KEY,body TEXT NOT NULL,vector BLOB);
        CREATE TABLE groups_by_key(entity TEXT PRIMARY KEY,copies INTEGER);",
    )?;
    {
        let mut write = tx.prepare("INSERT INTO document(id,body) VALUES(?1,?2)")?;
        for doc in &docs {
            write.execute(params![doc.id, json!(doc).to_string()])?;
        }
    }
    tx.commit()?;
    let persisted = start.elapsed();
    let vector_start = Instant::now();
    let tx = db.transaction()?;
    {
        let mut save = tx.prepare("UPDATE document SET vector=?1 WHERE id=?2")?;
        for doc in docs.iter().filter(|d| d.eligible()) {
            save.execute(params![
                runtime::encode_vector(&retrieval::embed(&doc.text)),
                doc.id
            ])?;
        }
    }
    tx.commit()?;
    let vectors = vector_start.elapsed();
    let maintenance = Instant::now();
    db.execute_batch(
        "INSERT INTO groups_by_key SELECT json_extract(body,'$.key'),count(*) FROM document
            WHERE vector IS NOT NULL GROUP BY json_extract(body,'$.key'); ANALYZE;",
    )?;
    let regroup = maintenance.elapsed();
    let bytes: i64 = db.query_row(
        "SELECT page_count*page_size FROM pragma_page_count(),pragma_page_size()",
        [],
        |r| r.get(0),
    )?;
    let groups: i64 = db.query_row("SELECT COUNT(*) FROM groups_by_key", [], |r| r.get(0))?;
    Ok(
        json!({"rows":docs.len(),"groups":groups,"sqlite_bytes":bytes,
        "summary_write_us":persisted.as_micros(),"vector_write_us":vectors.as_micros(),
        "regroup_us":regroup.as_micros(),"setup_us":start.elapsed().as_micros()}),
    )
}

pub fn read(db: &Connection, vectors: bool) -> rusqlite::Result<Vec<Record>> {
    let mut stmt = db.prepare_cached(
        "SELECT body,CASE WHEN ?1 THEN vector ELSE NULL END
        FROM document ORDER BY rowid",
    )?;
    let rows = stmt.query_map([vectors], |r| {
        let mut doc: Record = serde_json::from_str(&r.get::<_, String>(0)?).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })?;
        if vectors && doc.eligible() {
            doc.vector = r
                .get::<_, Option<Vec<u8>>>(1)?
                .filter(|b| b.len() == retrieval::DIM * 4)
                .map(|b| runtime::decode_vector(&b))
                .filter(|v| v.iter().all(|x| x.is_finite()))
                .unwrap_or_else(|| retrieval::embed(&doc.text));
        }
        Ok(doc)
    })?;
    // 状态和可见范围以最新持久化记录为准，陈旧的向量本身不是读取许可。
    let mut visible = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    visible.retain(Record::eligible);
    Ok(visible)
}
