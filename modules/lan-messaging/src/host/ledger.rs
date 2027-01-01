use super::*;
use crate::submission_dedup::{MessageSubmissionKey, SubmissionDecision, SubmissionRecord};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::fs::File;

pub(super) struct Ledger {
    db: Connection,
    _lock: File,
}
pub(super) struct Entry {
    pub serial: i64,
    pub work: Work,
    pub report: Report,
}

impl Ledger {
    pub fn open(path: &Path, key: &Identity) -> anyhow::Result<Self> {
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path.with_extension("host-lock"))?;
        lock.try_lock().map_err(|_| Error::Conflict)?;
        let db = Connection::open(path)?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute(
            "INSERT INTO identity SELECT ?1 WHERE NOT EXISTS(SELECT 1 FROM identity)",
            [key.device()],
        )?;
        let owner: String = db.query_row("SELECT owner FROM identity", [], |r| r.get(0))?;
        if owner != key.device() {
            return Err(Error::Identity.into());
        }
        let mut store = Self { db, _lock: lock };
        store.recover(key)?;
        Ok(store)
    }

    fn recover(&mut self, key: &Identity) -> Result<()> {
        let ids=self.db.prepare("SELECT id FROM lan_dispatch WHERE state IN ('accepted','running','waiting_approval','cancel_requested')")?
            .query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        for id in ids {
            let mut item = self.read(&id, key)?;
            item.report.state = if item.report.started {
                State::Unknown
            } else {
                State::Rejected
            };
            item.report.text.clear();
            item.report.answer = None;
            self.save(&mut item, key)?;
        }
        Ok(())
    }

    pub fn admit(&mut self, work: Work, key: &Identity) -> Result<Option<Entry>> {
        let s = &work.slot;
        let scope = serde_json::to_string(&(&s.workspace, &s.room, &s.target, s.role))?;
        let submission = MessageSubmissionKey::new(&s.message, scope, work.fingerprint()?);
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing = tx
            .query_row(
                "SELECT digest,run FROM lan_dispatch WHERE message=?1 AND scope=?2",
                params![s.message, submission.scope],
                |r| {
                    Ok(SubmissionRecord {
                        content_digest: r.get(0)?,
                        receipt_id: r.get(1)?,
                    })
                },
            )
            .optional()?;
        match submission.decide(existing.as_ref()) {
            SubmissionDecision::ReturnExistingReceipt { .. } => return Ok(None),
            SubmissionDecision::RejectConflict { .. } => return Err(Error::Conflict),
            SubmissionDecision::New => {}
        }
        let report = Report {
            id: s.id.clone(),
            fingerprint: submission.content_digest.clone(),
            turn: nonce()?,
            run: nonce()?,
            seq: 1,
            state: State::Accepted,
            text: String::new(),
            usage: None,
            answer: None,
            started: false,
            stopped: false,
        };
        let receipt = key.attest(&report)?;
        let role = serde_json::to_value(s.role)?;
        let n=tx.execute("INSERT OR IGNORE INTO lan_dispatch(id,scope,room,message,target,role,task,digest,work,run,turn,state,seq,body,signature,created_ms)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'accepted',1,?12,?13,?14)",
            params![s.id,submission.scope,s.room,s.message,s.target,role.as_str(),s.task,submission.content_digest,
                serde_json::to_string(&work)?,report.run,report.turn,receipt.body,receipt.signature,now_ms()])?;
        if n != 1 {
            return Err(Error::Conflict);
        }
        let serial = tx.last_insert_rowid();
        tx.commit()?;
        Ok(Some(Entry {
            serial,
            work,
            report,
        }))
    }

    pub fn read(&self, id: &str, key: &Identity) -> Result<Entry> {
        let (serial, raw, proof): (i64, String, Attestation) = self.db.query_row(
            "SELECT serial,work,body,signature FROM lan_dispatch WHERE id=?1",
            [id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    Attestation {
                        body: r.get(2)?,
                        signature: r.get(3)?,
                    },
                ))
            },
        )?;
        let report: Report = proof.read(&key.device(), &key.public())?;
        let work: Work = serde_json::from_str(&raw)?;
        if id != work.slot.id || id != report.id || report.fingerprint != work.fingerprint()? {
            return Err(Error::Conflict);
        }
        Ok(Entry {
            serial,
            work,
            report,
        })
    }

    pub fn save(&mut self, entry: &mut Entry, key: &Identity) -> Result<()> {
        let report = &mut entry.report;
        let last = report.seq;
        report.seq += 1;
        let proof = key.attest(report)?;
        if self.db.execute("UPDATE lan_dispatch SET body=?2,signature=?3,seq=?4,state=?5,pending=1 WHERE id=?1 AND seq=?6
            AND run=?7 AND turn=?8 AND digest=?9",
            params![report.id,proof.body,proof.signature,report.seq,report.state.as_str(),last,report.run,report.turn,report.fingerprint])?!=1{
            return Err(Error::Conflict)
        }
        Ok(())
    }
    pub fn proof(&self, id: &str) -> Result<Attestation> {
        Ok(self.db.query_row(
            "SELECT body,signature FROM lan_dispatch WHERE id=?1",
            [id],
            |r| {
                Ok(Attestation {
                    body: r.get(0)?,
                    signature: r.get(1)?,
                })
            },
        )?)
    }
    pub fn pending(&self) -> Result<Vec<String>> {
        let mut q = self
            .db
            .prepare("SELECT id FROM lan_dispatch WHERE pending=1 ORDER BY serial LIMIT 32")?;
        let ids = q
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(ids)
    }
    pub fn sent(&self, id: &str, seq: i64) -> Result<()> {
        self.db.execute(
            "UPDATE lan_dispatch SET pending=0 WHERE id=?1 AND seq=?2",
            params![id, seq],
        )?;
        Ok(())
    }
}

impl Ledger {
    pub fn waiting(&self, key: &Identity) -> Result<Vec<Entry>> {
        let ids=self.db.prepare("SELECT id FROM lan_dispatch WHERE state='waiting_approval' ORDER BY serial LIMIT 16")?
            .query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        ids.iter().map(|id| self.read(id, key)).collect()
    }
    pub fn choose(&mut self, choice: &Approval, key: &Identity) -> Result<()> {
        let c = &choice.challenge;
        let entry = self.read(&c.id, key)?;
        if entry.report.state != State::WaitingApproval
            || now_ms() >= c.expires_ms
            || entry.work.challenge(&entry.report)? != *c
        {
            return Err(Error::Denied);
        }
        let proof = key.attest(choice)?;
        if self.db.execute(
            "INSERT OR IGNORE INTO choices VALUES(?1,?2,?3,?4)",
            params![c.id, c.nonce, proof.body, proof.signature],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        Ok(())
    }
    pub fn choice(&self, id: &str) -> Result<Option<Attestation>> {
        Ok(self
            .db
            .query_row(
                "SELECT body,signature FROM choices WHERE id=?1",
                [id],
                |r| {
                    Ok(Attestation {
                        body: r.get(0)?,
                        signature: r.get(1)?,
                    })
                },
            )
            .optional()?)
    }
}
