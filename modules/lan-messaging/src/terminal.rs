//! 受控本机客户端。网络超时不占用副本锁，历史和草稿仍可访问。
mod sync;
mod tasks;
use crate::{
    api::*,
    pairing::{Endpoint, Invitation},
    protocol::*,
    transport::{Client, Failure},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{Arc, Mutex},
};
pub use tasks::TaskDraft;

/// 调用方只能把序列化后的此类型交给平台密钥库，不能交给界面。
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub endpoint: Endpoint,
    key: String,
    token: String,
}
impl Profile {
    #[cfg(windows)]
    pub(crate) fn token(&self) -> &str {
        &self.token
    }
    pub fn generate(endpoint: Endpoint) -> Result<Self> {
        Ok(Self {
            endpoint,
            key: B64.encode(Identity::generate()?),
            token: nonce()?,
        })
    }
    pub fn identity(&self) -> Result<Identity> {
        Identity::open(&B64.decode(&self.key).map_err(|_| Error::Identity)?)
    }
    pub fn device(&self) -> Result<String> {
        Ok(self.identity()?.device())
    }
    pub fn initialize(&self, hub: &crate::hub::Hub, label: &str) -> Result<()> {
        let key = self.identity()?;
        hub.enroll_local(
            &key,
            &format!("u_{}", &key.device()[..24]),
            label,
            &self.token,
        )
    }
    pub fn client(&self) -> anyhow::Result<Client> {
        anyhow::ensure!(id(&self.token) && self.token.len() == 43, "设备身份无效");
        Client::new(
            self.endpoint.addr,
            &self.endpoint.der()?,
            self.token.clone(),
        )
    }
    pub async fn request(&self, code: &Invitation, label: &str) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.endpoint.addr == code.target.addr && self.endpoint.cert == code.target.cert,
            "邀请目标不符"
        );
        let claim = code.claim(&self.identity()?, &self.token, label)?;
        Ok(self.client()?.call::<_, ()>("pair", &claim).await?)
    }
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    pub kind: Kind,
    pub text: String,
    #[serde(default)]
    pub recipients: Vec<String>,
    pub reply_to: Option<String>,
}

fn mode(kind: Kind) -> Result<String> {
    if !kind.mutable_message() && !matches!(kind, Kind::Edit | Kind::Retract) {
        return Err(Error::Denied);
    }
    serde_json::to_value(kind)?
        .as_str()
        .map(str::to_owned)
        .ok_or(Error::Invalid)
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Sync {},
    Task {
        data: TaskDraft,
    },
    Cancel {
        room: String,
        id: String,
        run: Option<String>,
    },
    Permission {
        data: crate::dispatch::Permission,
    },
    Status {
        data: crate::dispatch::StatusQuery,
    },
    Activity {},
    DismissTaskHint {
        room: String,
        event_id: String,
    },
    LookupTask {
        room: String,
        event_id: String,
    },
    Overview {},
    History {
        room: String,
        #[serde(default)]
        before: i64,
        #[serde(default)]
        query: String,
    },
    Draft {
        room: String,
        kind: Kind,
    },
    TargetDraft {
        room: String,
        original: Draft,
        kind: Kind,
    },
    SaveDraft {
        room: String,
        draft: Draft,
    },
    Preferences {
        room: String,
        value: Preferences,
    },
    Read {
        room: String,
        position: i64,
    },
    Send {
        room: String,
        epoch: i64,
        event_id: String,
        draft: Draft,
    },
    Instant {
        room: String,
        epoch: i64,
        event_id: String,
        draft: Draft,
    },
    Policy {
        data: crate::dispatch::Policy,
    },
    Create {
        data: NewRoom,
    },
    Member {
        data: Change,
    },
    Leave {
        data: Leave,
    },
}

#[derive(Serialize, Deserialize)]
struct Cache {
    state: Snapshot,
    contacts: Vec<Contact>,
}

struct Local {
    view: Replica,
    cache: Option<Cache>,
    status: &'static str,
    retry_at: i64,
}
impl Local {
    fn unauthorized(&mut self) -> Result<()> {
        if self.cache.take().is_some() || self.status == "revoked" {
            self.status = "revoked";
            self.view.remember(Some("revoked"))?;
        } else {
            self.status = "waiting";
        }
        Ok(())
    }

    fn room(&self, room: &str) -> Result<(&Cache, &Room, &Member)> {
        let cache = self.cache.as_ref().ok_or(Error::Denied)?;
        let group = cache
            .state
            .rooms
            .iter()
            .find(|r| r.id == room)
            .ok_or(Error::Denied)?;
        let me = group
            .members
            .iter()
            .find(|m| m.device == cache.state.device)
            .ok_or(Error::Denied)?;
        Ok((cache, group, me))
    }
    fn overview(&self) -> Result<Value> {
        let mut rooms = Vec::new();
        let mut data = json!({"device":self.view.owner(),"actor":null,"status":self.status,"contacts":[],"rooms":[],"paired":false});
        if let Some(cache) = &self.cache {
            data["actor"] = json!(cache.state.actor);
            data["paired"] = json!(true);
            data["contacts"] = json!(cache.contacts);
            if !matches!(self.status, "online" | "limited") {
                for contact in data["contacts"].as_array_mut().into_iter().flatten() {
                    if let Some(host) = contact.get_mut("host") {
                        host["online"] = json!(false);
                        host["accepts_tasks"] = json!(false);
                    }
                }
            }
            for r in &cache.state.rooms {
                let (_, _, me) = self.room(&r.id)?;
                let stats = self.view.stats(&r.id, me.floor)?;
                let mut item = serde_json::to_value(r)?;
                if !matches!(self.status, "online" | "limited") {
                    if let Some(members) = item["members"].as_array_mut() {
                        for member in members {
                            member["online"] = json!(false);
                        }
                    }
                }
                item["unconfirmed_tasks"] = json!(self.view.pending_tasks(&r.id, me.floor)?);
                item["stats"] = json!(stats);
                rooms.push(item);
            }
        }
        rooms.sort_by_key(|room| {
            std::cmp::Reverse((
                room["stats"]["preferences"]["pinned"]
                    .as_bool()
                    .unwrap_or(false),
                room["latest"].as_i64().unwrap_or_default(),
            ))
        });
        data["rooms"] = Value::Array(rooms);
        Ok(data)
    }

    fn queue(
        &mut self,
        key: &Identity,
        room: String,
        epoch: i64,
        event_id: String,
        draft: Draft,
    ) -> Result<(Envelope, bool)> {
        let (cache, group, me) = self.room(&room)?;
        if group.epoch != epoch {
            return Err(Error::Stale);
        }
        if me.role == "agent"
            || (draft.kind == Kind::Notice && me.role != "owner")
            || (matches!(draft.kind, Kind::AskGroup | Kind::AskSummary) && group.direct)
            || draft.recipients.iter().any(|a| {
                !group
                    .members
                    .iter()
                    .any(|m| m.actor == *a && m.role == "agent")
            })
        {
            return Err(Error::Denied);
        }
        if matches!(draft.kind, Kind::Edit | Kind::Retract)
            && !self.view.submitted(&room, &event_id)?
        {
            self.view.check_edit(
                &room,
                me.floor,
                draft.reply_to.as_deref().ok_or(Error::Invalid)?,
            )?;
        }
        let mode = mode(draft.kind)?;
        let content = serde_json::to_string(&draft)?;
        let event = Event {
            version: 1,
            event_id: event_id.clone(),
            room,
            device: key.device(),
            author: cache.state.actor.clone(),
            author_seq: 1,
            epoch,
            kind: draft.kind,
            recipients: draft.recipients,
            reply_to: draft.reply_to,
            text: draft.text,
            created_ms: now_ms(),
            delegation: None,
        };
        self.view.enqueue(key, event, Some((&mode, &content)))
    }
    fn execute(&mut self, key: &Identity, command: Command) -> Result<Value> {
        match command {
            Command::Overview {} => return self.overview(),
            Command::History {
                room,
                before,
                query,
            } => {
                let (_, _, me) = self.room(&room)?;
                return Ok(serde_json::to_value(self.view.timeline(
                    &room,
                    me.floor,
                    before,
                    query.trim(),
                    50,
                )?)?);
            }
            Command::DismissTaskHint { room, event_id } => {
                self.room(&room)?;
                self.view.clear_task_hint(&room, &event_id)?;
                return self.overview();
            }
            Command::Read { room, position } => {
                let (_, _, me) = self.room(&room)?;
                if position <= me.floor {
                    return Err(Error::Invalid);
                }
                self.view.mark_read(&room, position)?;
            }
            Command::Draft { room, kind } => {
                self.room(&room)?;
                if let Some(s) = self.view.draft(&room, &mode(kind)?)? {
                    return Ok(serde_json::from_str(&s)?);
                }
            }
            Command::TargetDraft {
                room,
                original,
                kind,
            } => {
                self.room(&room)?;
                if original.kind != Kind::Normal
                    || !original.recipients.is_empty()
                    || (original.text.is_empty() && original.reply_to.is_none())
                    || !matches!(kind, Kind::Mention | Kind::AskGroup | Kind::AskSummary)
                {
                    return Err(Error::Invalid);
                }
                let before = serde_json::to_string(&original)?;
                let after = serde_json::to_string(&Draft { kind, ..original })?;
                let moved = self
                    .view
                    .target_draft(&room, &before, &mode(kind)?, &after)?;
                return Ok(json!({"moved":moved}));
            }
            Command::SaveDraft { room, draft } => {
                self.room(&room)?;
                if draft.text.len() > BODY_MAX
                    || draft.recipients.len() > 8
                    || draft.recipients.iter().any(|x| !id(x))
                    || draft.reply_to.as_ref().is_some_and(|id_| !id(id_))
                {
                    return Err(Error::Invalid);
                }
                let content = if draft.text.is_empty()
                    && draft.recipients.is_empty()
                    && draft.reply_to.is_none()
                {
                    String::new()
                } else {
                    serde_json::to_string(&draft)?
                };
                self.view.save_draft(&room, &mode(draft.kind)?, &content)?;
            }
            Command::Preferences { room, value } => {
                self.room(&room)?;
                self.view.preferences(&room, &value)?;
            }
            Command::Send {
                room,
                epoch,
                event_id,
                draft,
            } => {
                let (_, new) = self.queue(key, room, epoch, event_id.clone(), draft)?;
                return Ok(json!({"event_id":event_id,"new":new}));
            }
            _ => return Err(Error::Invalid),
        }
        Ok(Value::Null)
    }
}

#[derive(Clone)]
pub struct Terminal {
    local: Arc<Mutex<Local>>,
    network: Arc<tokio::sync::Mutex<()>>,
    key: Arc<Identity>,
    client: Client,
}
impl Terminal {
    pub fn open(path: &Path, profile: &Profile) -> anyhow::Result<Self> {
        let key = profile.identity()?;
        let view = Replica::open(path, &key.device())?;
        let (cache, status) = match view.cached()?.as_deref() {
            Some("revoked") => (None, "revoked"),
            Some(value) => {
                let cached: Cache = serde_json::from_str(value)?;
                anyhow::ensure!(cached.state.device == key.device(), "缓存不属于当前设备");
                (Some(cached), "offline")
            }
            None => (None, "waiting"),
        };
        let local = Local {
            view,
            cache,
            status,
            retry_at: 0,
        };
        Ok(Self {
            local: Arc::new(Mutex::new(local)),
            key: Arc::new(key),
            network: Default::default(),
            client: profile.client()?,
        })
    }
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Local>> {
        self.local.lock().map_err(|_| Error::Missing)
    }
    pub async fn invoke(&self, command: Command) -> anyhow::Result<Value> {
        let result = self.dispatch(command).await;
        if matches!(
            result
                .as_ref()
                .err()
                .and_then(|e| e.downcast_ref::<Failure>()),
            Some(Failure::Refused(401))
        ) {
            self.lock()?.unauthorized()?;
        }
        result
    }

    async fn dispatch(&self, command: Command) -> anyhow::Result<Value> {
        match command {
            Command::Sync {} => {}
            Command::Task { data } => return self.task(data).await,
            Command::Cancel { room, id, run } => return self.cancel(room, id, run).await,
            Command::Permission { data } => self.client.call::<_, ()>("permission", &data).await?,
            Command::Activity {} => {
                let mut results: Vec<crate::dispatch::Card> =
                    self.client.call("activity", &()).await?;
                let local = self.lock()?;
                results.retain(|c| local.room(&c.slot.room).is_ok());
                return Ok(serde_json::to_value(results)?);
            }
            Command::Status { data } => return self.status(data).await,
            Command::LookupTask { room, event_id } => {
                if !id(&event_id) {
                    return Err(Error::Invalid.into());
                }
                return Ok(serde_json::to_value(
                    self.lookup_task(room, event_id).await?,
                )?);
            }
            Command::Instant {
                room,
                epoch,
                event_id,
                draft,
            } => return self.instant(room, epoch, event_id, draft).await,
            Command::Policy { data } => self.client.call::<_, ()>("policy", &data).await?,
            Command::Create { data } => self.client.call::<_, ()>("rooms", &data).await?,
            Command::Member { data } => self.client.call::<_, ()>("membership", &data).await?,
            Command::Leave { data } => self.client.call::<_, ()>("leave", &data).await?,
            local => {
                let endpoint = self.clone();
                return Ok(tokio::task::spawn_blocking(move || {
                    endpoint.lock()?.execute(&endpoint.key, local)
                })
                .await??);
            }
        }
        self.sync().await?;
        Ok(self.lock()?.overview()?)
    }
}
