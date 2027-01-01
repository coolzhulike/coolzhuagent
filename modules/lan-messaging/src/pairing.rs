//! 一次性邀请和双端核对。能接收申请不等于允许设备读取联系人或房间。
use crate::{
    api::*,
    hub::{membership, principal, Hub},
    protocol::*,
    transport::{private, Client},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;

const WINDOW: i64 = 300_000;
const CODE: &str = "czlan1";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Endpoint {
    pub addr: SocketAddr,
    pub cert: String,
}
impl Endpoint {
    pub fn new(addr: SocketAddr, der: &[u8]) -> Result<Self> {
        if addr.port() == 0 || !private(addr.ip()) || der.len() > 1024 {
            return Err(Error::Invalid);
        }
        // 先校验本地证书格式。只有边界层确认用户已核对后才发起网络连接。
        Client::new(addr, der, String::new()).map_err(|_| Error::Invalid)?;
        Ok(Self {
            addr,
            cert: B64.encode(der),
        })
    }
    pub fn der(&self) -> Result<Vec<u8>> {
        B64.decode(&self.cert).map_err(|_| Error::Invalid)
    }
    pub fn fingerprint(&self) -> Result<String> {
        Ok(digest(self.der()?))
    }
}

pub struct Invitation {
    pub target: Endpoint,
    pub invite: String,
    pub expires_ms: i64,
}
impl Invitation {
    pub fn ticket(&self) -> String {
        digest(&self.invite)
    }
    pub fn code(&self) -> String {
        format!(
            "{CODE}.{}.{}.{}.{}",
            B64.encode(self.target.addr.to_string()),
            self.target.cert,
            self.invite,
            self.expires_ms
        )
    }
    pub fn parse(code: &str) -> Result<Self> {
        if code.len() > 2048 {
            return Err(Error::Invalid);
        }
        let parts: Vec<_> = code.trim().split('.').collect();
        let [CODE, server, cert, invite, expires] = parts.as_slice() else {
            return Err(Error::Invalid);
        };
        let addr = String::from_utf8(B64.decode(server).map_err(|_| Error::Invalid)?)
            .map_err(|_| Error::Invalid)?
            .parse()
            .map_err(|_| Error::Invalid)?;
        let target = Endpoint::new(addr, &B64.decode(cert).map_err(|_| Error::Invalid)?)?;
        let expires_ms: i64 = expires.parse().map_err(|_| Error::Invalid)?;
        if invite.len() != 43 || !id(invite) || !valid_window(expires_ms) {
            return Err(Error::Invalid);
        }
        Ok(Self {
            target,
            invite: (*invite).to_owned(),
            expires_ms,
        })
    }
    pub fn claim(&self, key: &Identity, token: &str, label: &str) -> Result<Claim> {
        if !valid_window(self.expires_ms) || !name(label, 96) || !id(token) || token.len() != 43 {
            return Err(Error::Invalid);
        }
        Ok(Claim {
            invite: self.invite.clone(),
            public: key.public(),
            label: label.into(),
            proof: key.prove_pairing(&self.invite, &digest(token), label)?,
        })
    }
}

fn valid_window(expires: i64) -> bool {
    let now = now_ms();
    expires > now && expires <= now + WINDOW
}
pub(crate) fn name(label: &str, limit: usize) -> bool {
    !label.trim().is_empty() && label.trim()==label && label.len()<=limit &&
    !label.chars().any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200b}'..='\u{200f}'|'\u{feff}'))
}

pub(crate) fn operator(db: &Connection, token: &str) -> Result<String> {
    let owner = principal(db, token)?.device;
    let allowed = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM local_operator WHERE device=?1)",
        [&owner],
        |r| r.get::<_, bool>(0),
    )?;
    if !allowed {
        return Err(Error::Denied);
    }
    Ok(owner)
}

pub(crate) fn room_capacity(db: &Connection, device: &str) -> Result<()> {
    let n: i64 = db.query_row(
        "SELECT count(*) FROM members WHERE device=?1",
        [device],
        |r| r.get(0),
    )?;
    if n >= 32 {
        return Err(Error::Rate);
    }
    Ok(())
}

impl Hub {
    /// 仅由本机管理设备操作，邀请中不含长期授权凭据。
    pub fn invite(&self, admin: &str, target: &Endpoint) -> Result<Invitation> {
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        operator(&tx, admin)?;
        let now = now_ms();
        tx.execute(
            "DELETE FROM invitations WHERE expires_ms<=?1 OR expires_ms>?2",
            params![now, now + WINDOW],
        )?;
        let size: i64 = tx.query_row("SELECT count(*) FROM invitations", [], |r| r.get(0))?;
        if size >= 8 {
            return Err(Error::Rate);
        }
        let code = Invitation {
            target: target.clone(),
            invite: nonce()?,
            expires_ms: now + WINDOW,
        };
        tx.execute(
            "INSERT INTO invitations(ticket,expires_ms) VALUES(?1,?2)",
            params![code.ticket(), code.expires_ms],
        )?;
        tx.commit()?;
        Ok(code)
    }

    pub fn request_pairing(&self, token: &str, claim: &Claim) -> Result<()> {
        if token.len() != 43
            || !id(token)
            || !name(&claim.label, 96)
            || claim.invite.len() != 43
            || !id(&claim.invite)
        {
            return Err(Error::Invalid);
        }
        let ticket = digest(&claim.invite);
        let secret = digest(token);
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let until = tx
            .query_row(
                "SELECT expires_ms FROM invitations WHERE ticket=?1 AND device IS NULL",
                [&ticket],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::Denied)?;
        if !valid_window(until) {
            return Err(Error::Denied);
        }
        let device = verify_pairing(
            &claim.public,
            &claim.invite,
            &secret,
            &claim.label,
            &claim.proof,
        )?;
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM devices WHERE device=?1 OR token_hash=?2)",
            params![device, secret],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::Denied);
        }
        let rows = tx.execute(
            "UPDATE OR IGNORE invitations SET device=?2,public=?3,label=?4,token_hash=?5
            WHERE ticket=?1 AND device IS NULL AND expires_ms>?6",
            params![ticket, device, claim.public, claim.label, secret, now_ms()],
        )?;
        if rows != 1 {
            return Err(Error::Denied);
        }
        tx.commit()?;
        Ok(())
    }

    pub fn candidates(&self, admin: &str) -> Result<Vec<Candidate>> {
        let db = self.connection()?;
        operator(&db, admin)?;
        let now = now_ms();
        let mut query = db.prepare(
            "SELECT ticket,expires_ms,device,label FROM invitations
            WHERE expires_ms>?1 AND expires_ms<=?2 ORDER BY expires_ms",
        )?;
        let list = query
            .query_map(params![now, now + WINDOW], |r| {
                Ok(Candidate {
                    ticket: r.get(0)?,
                    expires_ms: r.get(1)?,
                    device: r.get(2)?,
                    label: r.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(list)
    }

    pub fn decide(&self, admin: &str, ticket: &str, approve_device: Option<&str>) -> Result<()> {
        self.approve_device(admin, ticket, approve_device, None)
    }

    pub fn pair_agent(
        &self,
        admin: &str,
        ticket: &str,
        device: &str,
        config: &crate::dispatch::HostConfig,
    ) -> Result<()> {
        crate::dispatch::check_workspace(&config.workspace)?;
        self.approve_device(admin, ticket, Some(device), Some(config))
    }

    fn approve_device(
        &self,
        admin: &str,
        ticket: &str,
        approve_device: Option<&str>,
        host: Option<&crate::dispatch::HostConfig>,
    ) -> Result<()> {
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        operator(&tx, admin)?;
        if let Some(device) = approve_device {
            if device.len() != 64 || !id(device) {
                return Err(Error::Invalid);
            }
            let actor = format!(
                "{}_{}",
                if host.is_some() { "ai" } else { "u" },
                &device[..24]
            );
            let now = now_ms();
            let rows = tx.execute(
                "INSERT OR IGNORE INTO devices(device,actor,label,public,token_hash)
              SELECT device,?3,label,public,token_hash FROM invitations
              WHERE ticket=?1 AND device=?2 AND expires_ms>?4 AND expires_ms<=?5
                AND (SELECT count(*) FROM devices WHERE enabled=1)<64",
                params![ticket, device, actor, now, now + WINDOW],
            )?;
            if rows != 1 {
                return Err(Error::Denied);
            }
            if let Some(config) = host {
                tx.execute(
                    "INSERT INTO agent_hosts(device,workspace,tasks) VALUES(?1,?2,?3)",
                    params![device, config.workspace, config.tasks],
                )?;
            }
        }
        if tx.execute("DELETE FROM invitations WHERE ticket=?1", [ticket])? != 1 {
            return Err(Error::Denied);
        }
        tx.commit()?;
        Ok(())
    }

    pub fn contacts(&self, token: &str) -> Result<Vec<Contact>> {
        let db = self.connection()?;
        let viewer = principal(&db, token)?;
        let mut q = db.prepare(
            "SELECT actor,device,label FROM devices WHERE enabled=1 ORDER BY label,device LIMIT 64",
        )?;
        let mut rows = q
            .query_map([], |r| {
                Ok(Contact {
                    host: None,
                    is_agent: false,
                    actor: r.get(0)?,
                    device: r.get(1)?,
                    label: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let now = now_ms();
        let admin = operator(&db, token).is_ok();
        let mut shares = db.prepare(
            "SELECT EXISTS(SELECT 1 FROM members a JOIN members b USING(room)
            WHERE a.device=?1 AND b.device=?2)",
        )?;
        for contact in &mut rows {
            if let Some(host) = crate::dispatch::binding(&db, &contact.device, now)? {
                contact.is_agent = true;
                if admin
                    || contact.device == viewer.device
                    || shares.query_row(params![viewer.device, contact.device], |r| {
                        r.get::<_, bool>(0)
                    })?
                {
                    contact.host = Some(host);
                }
            }
        }
        Ok(rows)
    }

    pub fn leave(&self, token: &str, input: &Leave) -> Result<()> {
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let who = principal(&tx, token)?;
        let grant = membership(&tx, &input.room, &who.device)?;
        if input.epoch != grant.epoch {
            return Err(Error::Stale);
        }
        if !grant.direct && grant.role != "member" {
            return Err(Error::Denied);
        }
        remove(&tx, &input.room, &who.device, grant.direct)?;
        tx.commit()?;
        let _ = self.changes.send(Notice {
            room: input.room.clone(),
            position: 0,
        });
        Ok(())
    }

    pub fn revoke(&self, admin: &str, device: &str) -> Result<()> {
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if operator(&tx, admin)? == device {
            return Err(Error::Denied);
        }
        let mut query = tx.prepare(
            "SELECT room,(direct=1 OR role='owner') FROM members
            JOIN rooms ON id=room WHERE device=?1",
        )?;
        let rooms = query
            .query_map([device], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(query);
        if tx.execute(
            "UPDATE devices SET enabled=0 WHERE device=?1 AND enabled=1",
            [device],
        )? != 1
        {
            return Err(Error::Denied);
        }
        for (room, freeze) in &rooms {
            remove(&tx, room, device, *freeze)?;
        }
        tx.commit()?;
        for (room, _) in rooms {
            let _ = self.changes.send(Notice { room, position: 0 });
        }
        Ok(())
    }
}
fn remove(tx: &Connection, room: &str, device: &str, freeze: bool) -> Result<()> {
    tx.execute(
        "DELETE FROM members WHERE room=?1 AND (device=?2 OR ?3)",
        params![room, device, freeze],
    )?;
    tx.execute("UPDATE rooms SET epoch=epoch+1 WHERE id=?1", [room])?;
    Ok(())
}
