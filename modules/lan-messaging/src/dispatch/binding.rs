use super::*;
use crate::pairing::operator;

pub(crate) fn check_workspace(name: &str) -> Result<()> {
    if !id(name) || name.len() > 48 {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(crate) fn binding(db: &Connection, device: &str, now: i64) -> Result<Option<Host>> {
    Ok(db
        .query_row(
            "SELECT workspace,generation,active,until_ms,tasks,accepts_tasks
      FROM agent_hosts WHERE device=?1",
            [device],
            |r| {
                let active: bool = r.get(2)?;
                let online = active && (now + 1..=now + LEASE_MS).contains(&r.get(3)?);
                let tasks: bool = r.get(4)?;
                Ok(Host {
                    workspace: r.get(0)?,
                    generation: r.get(1)?,
                    active,
                    online,
                    tasks,
                    accepts_tasks: online && tasks && r.get(5)?,
                })
            },
        )
        .optional()?)
}

impl Hub {
    /// 仅本机管理员可停用或恢复同一身份。操作必须声明刚看到的世代。
    pub fn fence(&self, admin: &str, device: &str, expected: i64, active: bool) -> Result<()> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        operator(&tx, admin)?;
        if tx.execute(
            "UPDATE agent_hosts SET active=?3,generation=generation+1,until_ms=0,accepts_tasks=0
            WHERE device=?1 AND generation=?2 AND active<>?3
            AND EXISTS(SELECT 1 FROM devices WHERE device=?1 AND enabled=1)",
            params![device, expected, active],
        )? != 1
        {
            return Err(Error::Stale);
        }
        tx.execute(
            "UPDATE rooms SET epoch=epoch+1 WHERE id IN (SELECT room FROM members WHERE device=?1)",
            [device],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn heartbeat(&self, token: &str, pulse: &Heartbeat) -> Result<Host> {
        let mut conn = self.connection()?;
        let db = conn.transaction()?;
        let who = principal(&db, token)?;
        let now = now_ms();
        let until = if pulse.stop { 0 } else { now + LEASE_MS };
        if pulse.stop || !binding(&db, &who.device, now)?.is_some_and(|b| b.online) {
            db.execute(
                "UPDATE offers SET state='expired' WHERE host=?1 AND state='offered'",
                [&who.device],
            )?;
        }
        if db.execute(
            "UPDATE agent_hosts SET until_ms=?4,accepts_tasks=(tasks AND ?5)
            WHERE device=?1 AND workspace=?2 AND generation=?3 AND active=1 AND (NOT ?5 OR tasks=1)",
            params![
                who.device,
                pulse.workspace,
                pulse.generation,
                until,
                pulse.accept_tasks && !pulse.stop
            ],
        )? != 1
        {
            return Err(Error::Denied);
        }
        let result = binding(&db, &who.device, now)?.ok_or(Error::Denied)?;
        db.commit()?;
        Ok(result)
    }

    pub fn set_policy(&self, token: &str, policy: &Policy) -> Result<()> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        let who = principal(&tx, token)?;
        let grant = membership(&tx, &policy.room, &who.device)?;
        if grant.role != "owner" || (grant.direct && policy.mode == Mode::AskGroup) {
            return Err(Error::Denied);
        }
        if grant.epoch != policy.epoch {
            return Err(Error::Stale);
        }
        let value = serde_json::to_value(policy.mode)?;
        tx.execute("INSERT INTO room_policy VALUES(?1,?2) ON CONFLICT(room) DO UPDATE SET mode=excluded.mode",
            params![policy.room,value.as_str().ok_or(Error::Invalid)?])?;
        tx.execute("UPDATE rooms SET epoch=epoch+1 WHERE id=?1", [&policy.room])?;
        tx.commit()?;
        Ok(())
    }
}
