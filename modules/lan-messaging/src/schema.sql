PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
CREATE TABLE IF NOT EXISTS devices(
    device TEXT PRIMARY KEY, actor TEXT NOT NULL UNIQUE, label TEXT NOT NULL, public TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1, seen INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rooms(
    id TEXT PRIMARY KEY, title TEXT NOT NULL, direct INTEGER NOT NULL, epoch INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members(
    room TEXT NOT NULL REFERENCES rooms(id), device TEXT NOT NULL REFERENCES devices(device),
    role TEXT NOT NULL CHECK(role IN ('owner','member','agent')), floor INTEGER NOT NULL,
    delivered INTEGER NOT NULL DEFAULT 0, durable INTEGER NOT NULL DEFAULT 0, read_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(room,device)
);
CREATE TABLE IF NOT EXISTS events(
    position INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES rooms(id),
    event_id TEXT NOT NULL, device TEXT NOT NULL REFERENCES devices(device),
    author_seq INTEGER NOT NULL, kind TEXT NOT NULL, original TEXT, body TEXT NOT NULL,
    signature TEXT NOT NULL, at_ms INTEGER NOT NULL,
    UNIQUE(room,event_id), UNIQUE(room,device,author_seq)
);
CREATE INDEX IF NOT EXISTS events_page ON events(room,position);
CREATE INDEX IF NOT EXISTS events_author ON events(device,at_ms);
CREATE INDEX IF NOT EXISTS events_parent ON events(room,original,kind);

CREATE TABLE IF NOT EXISTS local_operator(
    id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL UNIQUE REFERENCES devices(device)
);
CREATE TABLE IF NOT EXISTS invitations(
    ticket TEXT PRIMARY KEY, expires_ms INTEGER NOT NULL,
    device TEXT UNIQUE, public TEXT, label TEXT, token_hash TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS contact_memberships ON members(device,room);

-- 分母取提交事务可见的收件设备。后续移除不抹掉已经落库的回执。
CREATE TABLE IF NOT EXISTS audience(
    position INTEGER NOT NULL REFERENCES events(position), device TEXT NOT NULL REFERENCES devices(device),
    saved INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(position,device)
);
CREATE INDEX IF NOT EXISTS acknowledgements ON audience(device,position) WHERE opened=0;
-- 完整修订包含正文。接收端既要有权看见修订，也要有权看见它的原消息。
-- 当前入群区间对分页、最新位置、通知、引用和确认使用同一个判定。
CREATE VIEW IF NOT EXISTS visible_events AS
SELECT e.*,m.device AS viewer
FROM events e JOIN members m ON m.room=e.room AND e.position>m.floor
WHERE e.kind NOT IN ('edit','retract') OR EXISTS(
    SELECT 1 FROM events parent
    WHERE parent.room=e.room AND parent.event_id=e.original AND parent.position>m.floor
);

BEGIN IMMEDIATE;
DROP TRIGGER IF EXISTS freeze_audience;
CREATE TRIGGER IF NOT EXISTS freeze_visible_audience AFTER INSERT ON events
BEGIN
    INSERT INTO audience(position,device)
      SELECT NEW.position,viewer FROM visible_events
      WHERE position=NEW.position AND viewer<>NEW.device;
END;
COMMIT;
CREATE INDEX IF NOT EXISTS sent_by_device ON events(room,device,position);
