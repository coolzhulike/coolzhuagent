-- 只允许在管理端首次核对专用设备时创建。世代推进不重置消息去重记录。
CREATE TABLE IF NOT EXISTS agent_hosts(
    device TEXT PRIMARY KEY REFERENCES devices(device),
    workspace TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1, tasks INTEGER NOT NULL DEFAULT 0,
    until_ms INTEGER NOT NULL DEFAULT 0, accepts_tasks INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS room_policy(
    room TEXT PRIMARY KEY REFERENCES rooms(id),
    mode TEXT NOT NULL CHECK(mode IN ('mentions','paused','ask_group'))
);
CREATE TABLE IF NOT EXISTS intents(
    ticket TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES devices(device),
    body_hash TEXT NOT NULL, expires_ms INTEGER NOT NULL,
    UNIQUE(device,body_hash)
);
CREATE INDEX IF NOT EXISTS intent_age ON intents(expires_ms);
CREATE TABLE IF NOT EXISTS decisions(
    position INTEGER PRIMARY KEY REFERENCES events(position), reason TEXT NOT NULL, targets TEXT NOT NULL
);

-- 仅为接纳邀请。执行权必须另由目标 Host 在本地事务中领取。
CREATE TABLE IF NOT EXISTS offers(
    id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id), message TEXT NOT NULL,
    sender TEXT NOT NULL REFERENCES devices(device),
    target TEXT NOT NULL, host TEXT NOT NULL REFERENCES agent_hosts(device),
    role TEXT NOT NULL CHECK(role IN ('reply','summary','task')),
    task TEXT, workspace TEXT NOT NULL, generation INTEGER NOT NULL, epoch INTEGER NOT NULL,
    created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'offered',
    UNIQUE(room,message,target,role), UNIQUE(room,target,task)
);
CREATE INDEX IF NOT EXISTS host_queue ON offers(host,state,expires_ms);
CREATE INDEX IF NOT EXISTS mine ON offers(sender,created_ms);
CREATE INDEX IF NOT EXISTS room_offers ON offers(room,message);

CREATE TABLE IF NOT EXISTS reports(
    id TEXT PRIMARY KEY REFERENCES offers(id), host TEXT NOT NULL,
    run TEXT NOT NULL, turn TEXT NOT NULL, seq INTEGER NOT NULL, recorded_ms INTEGER NOT NULL,
    record TEXT NOT NULL, proof TEXT NOT NULL, UNIQUE(host,run), UNIQUE(host,turn)
);
CREATE TABLE IF NOT EXISTS cancellations(
    id TEXT PRIMARY KEY REFERENCES offers(id), requested_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS offer_view ON offers(room,sender,created_ms);
