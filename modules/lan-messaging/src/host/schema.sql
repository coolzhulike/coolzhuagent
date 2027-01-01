PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS identity(owner TEXT PRIMARY KEY);
-- 同一事务写入接纳键、原始邀请、run、turn 与签名收据。每次仅持有最新待送达状态。
CREATE TABLE IF NOT EXISTS lan_dispatch(
    serial INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, scope TEXT NOT NULL,
    room TEXT NOT NULL, message TEXT NOT NULL, target TEXT NOT NULL, role TEXT NOT NULL, task TEXT,
    digest TEXT NOT NULL, work TEXT NOT NULL, run TEXT NOT NULL UNIQUE, turn TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL,
    pending INTEGER NOT NULL DEFAULT 1, created_ms INTEGER NOT NULL,
    UNIQUE(message,scope), UNIQUE(room,message,target,role), UNIQUE(room,target,task)
);
CREATE INDEX IF NOT EXISTS unsent ON lan_dispatch(pending,serial);

CREATE TABLE IF NOT EXISTS choices(
    id TEXT PRIMARY KEY REFERENCES lan_dispatch(id), nonce TEXT UNIQUE NOT NULL,
    body TEXT NOT NULL, signature TEXT NOT NULL
);
