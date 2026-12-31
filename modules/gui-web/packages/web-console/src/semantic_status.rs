//! 只记录真实记忆请求的结果。查看设置不会发送文本、试探服务或触发计费。
use super::*;
use std::collections::HashMap;

#[derive(Hash, PartialEq, Eq)]
pub(super) struct Target {
    workspace: PathBuf,
    endpoint: String,
    model: String,
}

#[derive(Clone, Copy)]
struct Observation {
    succeeded: bool,
    at_ms: u64,
}

fn results() -> &'static Mutex<HashMap<Target, Observation>> {
    static RESULTS: OnceLock<Mutex<HashMap<Target, Observation>>> = OnceLock::new();
    RESULTS.get_or_init(Default::default)
}

impl Target {
    pub(super) fn new(endpoint: &str, model: &str) -> Self {
        Self {
            workspace: active_workspace_path(),
            endpoint: endpoint.trim_end_matches('/').into(),
            model: model.into(),
        }
    }

    fn last(&self) -> Option<Observation> {
        results().lock().ok()?.get(self).copied()
    }

    pub(super) fn cooling_down(&self) -> bool {
        self.last().is_some_and(|obs| {
            !obs.succeeded && unix_timestamp_millis().saturating_sub(obs.at_ms) < EMBED_BREAKER_MS
        })
    }

    pub(super) fn record(self, succeeded: bool) {
        if let Ok(mut history) = results().lock() {
            // 限制切换工程和自定义地址带来的常驻记录数。
            if history.len() >= 64 && !history.contains_key(&self) {
                if let Some(oldest) = history.values().map(|obs| obs.at_ms).min() {
                    history.retain(|_, obs| obs.at_ms > oldest);
                }
            }
            history.insert(
                self,
                Observation {
                    succeeded,
                    at_ms: unix_timestamp_millis(),
                },
            );
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct Status {
    state: &'static str,
    model: String,
    endpoint: String,
    last_request_ms: Option<u64>,
    fallback: String,
}

fn describe(enabled: bool, target: Target) -> Status {
    let result = enabled.then(|| target.last()).flatten();
    let state = match (enabled, result) {
        (false, _) => "disabled",
        (true, None) => "unverified",
        (true, Some(obs)) if obs.succeeded => "available",
        _ => "degraded",
    };
    // 路径、账号、查询参数都可能含凭据。界面只显示协议、主机和有效端口。
    let endpoint = reqwest::Url::parse(&target.endpoint)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_else(|| "地址格式无效".into());
    Status {
        state,
        model: target.model,
        endpoint,
        last_request_ms: result.map(|obs| obs.at_ms),
        fallback: format!("hash:{}", runtime::DEFAULT_EMBED_DIM),
    }
}

pub(super) fn status() -> Status {
    let (base, _, model) = semantic_embedder_config();
    describe(semantic_memory_enabled(), Target::new(&base, &model))
}

pub(super) fn valid_batch(vectors: &[Vec<f32>], count: usize) -> bool {
    let Some(first) = vectors.first() else {
        return false;
    };
    !first.is_empty()
        && vectors.len() == count
        && vectors
            .iter()
            .all(|v| v.len() == first.len() && v.iter().all(|n| n.is_finite()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn results_and_backoff_do_not_cross_targets_or_disclose_credentials() {
        let key = |workspace: &str, model: &str| Target {
            workspace: PathBuf::from(workspace),
            model: model.into(),
            endpoint: "http://demo:hidden@localhost:9173/private?key=hidden".into(),
        };
        let current = || key("semantic-test-a", "first");
        assert_eq!(describe(true, current()).state, "unverified");
        current().record(false);
        assert!(current().cooling_down());
        assert_eq!(describe(true, current()).state, "degraded");
        assert_eq!(
            describe(true, key("semantic-test-b", "first")).state,
            "unverified"
        );
        assert!(!key("semantic-test-a", "second").cooling_down());
        current().record(true);
        assert!(!current().cooling_down());
        let value = describe(true, current());
        assert_eq!(value.state, "available");
        assert_eq!(value.endpoint, "http://localhost:9173");
        assert!(!serde_json::to_string(&value).unwrap().contains("hidden"));
        assert_eq!(describe(false, current()).state, "disabled");
    }

    #[test]
    fn reject_missing_or_incompatible_vectors() {
        assert!(!valid_batch(&[vec![]], 1));
        assert!(!valid_batch(&[vec![1.], vec![1., 2.]], 2));
        assert!(!valid_batch(&[vec![1.]], 2));
        assert!(valid_batch(&[vec![1.], vec![2.]], 2));
    }
}
