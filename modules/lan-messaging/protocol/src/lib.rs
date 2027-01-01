//! LAN 传输共用的签名信封、本地持久化和隔离验证负载。
mod identity;
mod replica;
mod timeline;
pub use identity::*;
pub use replica::*;
pub use timeline::*;
pub mod fixture;

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const BODY_MAX: usize = 32 * 1024;
pub const FRAME_MAX: usize = 80 * 1024;
pub const PAGE_MAX: usize = 256 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("无效的事件或超出上限")]
    Invalid,
    #[error("签名或身份无效")]
    Identity,
    #[error("无权访问该房间或操作")]
    Denied,
    #[error("成员版本已变化")]
    Stale,
    #[error("同一编号或序号的内容不一致")]
    Conflict,
    #[error("须先同步依赖")]
    Missing,
    #[error("发送过于频繁")]
    Rate,
    #[error("设备存储不可用")]
    Store(#[from] rusqlite::Error),
    #[error("无法解析协议数据")]
    Format(#[from] serde_json::Error),
}
pub type Result<T> = std::result::Result<T, Error>;

pub fn id(value: &str) -> bool {
    (1..=96).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Normal,
    Mention,
    Notice,
    AskGroup,
    AskSummary,
    Edit,
    Retract,
    TaskRequest,
    TaskAck,
    TaskProgress,
    TaskResult,
    TaskReject,
    TaskCancel,
    Audit,
    Answer,
}

impl Kind {
    pub fn mutable_message(self) -> bool {
        matches!(
            self,
            Self::Normal | Self::Mention | Self::Notice | Self::AskGroup | Self::AskSummary
        )
    }
    pub fn task(self) -> bool {
        matches!(
            self,
            Self::TaskRequest
                | Self::TaskAck
                | Self::TaskProgress
                | Self::TaskResult
                | Self::TaskReject
                | Self::TaskCancel
                | Self::Audit
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Assistant {
    pub agent: String,
    pub generation: i64,
    /// 空值表示由当前目标直接指派，非空只能引用同份名单上的直接协作者。
    #[serde(default)]
    pub via: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Delegation {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assistants: Vec<Assistant>,
    pub root: String,
    pub parent: Option<String>,
    pub task: String,
    pub workspace: String,
    pub generation: i64,
    pub expires_ms: i64,
    pub deliverable: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub version: u8,
    pub event_id: String,
    pub room: String,
    pub device: String,
    pub author: String,
    pub author_seq: i64,
    pub epoch: i64,
    pub kind: Kind,
    pub recipients: Vec<String>,
    pub reply_to: Option<String>,
    pub text: String,
    pub created_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delegation: Option<Delegation>,
}

impl Event {
    /// 首发 event_id 即 message_id，后续变更通过 reply_to 指向原始消息。
    pub fn validate(&self) -> Result<()> {
        if self.version != 1
            || !id(&self.event_id)
            || !id(&self.room)
            || !id(&self.author)
            || self.device.len() != 64
            || !self.device.bytes().all(|b| b.is_ascii_hexdigit())
            || self.author_seq <= 0
            || self.author_seq == i64::MAX
            || self.epoch <= 0
            || self.created_ms <= 0
            || self.text.len() > BODY_MAX
            || self.text.contains('\0')
            || (self.kind != Kind::Retract && self.text.trim().is_empty())
            || self.recipients.len() > 8
            || self.recipients.iter().any(|x| !id(x))
            || self.recipients.iter().collect::<HashSet<_>>().len() != self.recipients.len()
            || self
                .reply_to
                .as_ref()
                .is_some_and(|r| !id(r) || *r == self.event_id)
        {
            return Err(Error::Invalid);
        }
        use Kind::*;
        let n = self.recipients.len();
        let valid = match self.kind {
            Normal | Notice => n == 0,
            Mention => n == 1,
            AskGroup => (1..=3).contains(&n),
            AskSummary => (2..=3).contains(&n) && self.text.len() <= 1536,
            Edit | Retract => {
                self.reply_to.is_some() && n == 0 && (self.kind != Retract || self.text.is_empty())
            }
            TaskRequest => n == 1,
            TaskAck | TaskProgress | TaskResult | TaskReject | TaskCancel | Audit | Answer => {
                self.reply_to.is_some() && n == 0
            }
        };
        if !valid || self.kind.task() != self.delegation.is_some() {
            return Err(Error::Invalid);
        }
        if let Some(d) = &self.delegation {
            let targets = &d.assistants;
            if targets.len() > 4
                || targets
                    .iter()
                    .map(|t| &t.agent)
                    .collect::<HashSet<_>>()
                    .len()
                    != targets.len()
                || targets.iter().any(|t| {
                    !id(&t.agent)
                        || t.generation < 1
                        || self.recipients.contains(&t.agent)
                        || t.via.as_ref().is_some_and(|via| {
                            via == &t.agent
                                || !targets
                                    .iter()
                                    .any(|root| root.via.is_none() && root.agent == *via)
                        })
                })
                || !id(&d.root)
                || !id(&d.task)
                || !id(&d.workspace)
                || d.generation <= 0
                || d.parent.as_ref().is_some_and(|x| !id(x) || x == &d.task)
                || (d.root == d.task) != d.parent.is_none()
                || d.deliverable.trim().is_empty()
                || d.deliverable.len() > 1024
                || d.expires_ms <= 0
            {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }
}

pub trait RoomPolicy {
    fn authorize(&self, event: &Event) -> Result<()>;
}

/// 传输层只能投递原始信封。只有目标设备的持久化层能产生本机提交号。
pub trait EventStore {
    fn persist(
        &mut self,
        local: &str,
        position: i64,
        signed: &Envelope,
        public: &str,
    ) -> Result<bool>;
    fn cursor(&self, room: &str) -> Result<i64>;
}

pub trait ChatTransport {
    fn send(
        &self,
        data: Envelope,
    ) -> impl std::future::Future<Output = std::result::Result<(), String>> + Send;
}
