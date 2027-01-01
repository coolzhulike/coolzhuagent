use crate::protocol::{Delivery, Envelope};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pull {
    pub room: String,
    pub after: i64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Page {
    pub items: Vec<Delivery>,
    pub more: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Received {
    pub position: i64,
    pub event_id: String,
    pub duplicate: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ack {
    pub room: String,
    pub position: i64,
    pub read: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Member {
    pub actor: String,
    pub device: String,
    pub label: String,
    pub role: String,
    pub online: bool,
    pub floor: i64,
    pub durable: i64,
    pub read: i64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Room {
    pub id: String,
    pub title: String,
    pub direct: bool,
    pub epoch: i64,
    pub latest: i64,
    pub members: Vec<Member>,
    pub receipts: Vec<Receipt>,
    #[serde(default)]
    pub policy: crate::dispatch::Mode,
    #[serde(default)]
    pub decisions: Vec<crate::dispatch::Decision>,
    #[serde(default)]
    pub permissions: Vec<crate::dispatch::Scope>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Receipt {
    pub position: i64,
    pub total: i64,
    pub saved: i64,
    pub read: i64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub device: String,
    pub actor: String,
    pub rooms: Vec<Room>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Submission {
    pub envelope: Envelope,
    /// 缺省为历史投递，只有显式实时提交有资格请求派发。
    #[serde(default)]
    pub live: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Notice {
    pub room: String,
    pub position: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Claim {
    pub invite: String,
    pub public: String,
    pub proof: String,
    pub label: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Candidate {
    pub ticket: String,
    pub expires_ms: i64,
    pub device: Option<String>,
    pub label: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Contact {
    #[serde(default)]
    pub is_agent: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<crate::dispatch::Host>,
    pub actor: String,
    pub device: String,
    pub label: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewRoom {
    pub room: String,
    pub title: String,
    pub others: Vec<String>,
    pub direct: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    pub room: String,
    pub device: String,
    pub epoch: i64,
    pub add: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Leave {
    pub room: String,
    pub epoch: i64,
}
