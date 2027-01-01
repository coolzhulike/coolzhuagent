
CREATE TABLE IF NOT EXISTS sync_cache (
    id INTEGER PRIMARY KEY CHECK(id=1),
    snapshot TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS preferences (
    room TEXT PRIMARY KEY,
    seen INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    muted INTEGER NOT NULL DEFAULT 0,
    share_read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS replies ON inbox(room,json_extract(body,'$.reply_to'),device,seq);
CREATE INDEX IF NOT EXISTS pending ON outbox(room,state);

-- 编辑和撤回只有在 Hub 接纳或本机排队时改变当前显示。撤回优先且不可恢复。
CREATE VIEW IF NOT EXISTS timeline AS
SELECT i.room,i.eid,i.device,i.position,i.seq,i.body,i.signature,i.public,
       e.body AS change_body,e.signature AS change_signature,e.public AS change_public,
       CASE WHEN e.eid IS NULL THEN coalesce(o.state,'accepted') ELSE coalesce(u.state,'accepted') END AS state,
       CASE WHEN json_extract(e.body,'$.kind')='retract' THEN ''
            ELSE coalesce(json_extract(e.body,'$.text'),json_extract(i.body,'$.text')) END AS shown
FROM inbox i
LEFT JOIN outbox o ON o.room=i.room AND o.eid=i.eid
LEFT JOIN inbox e ON e.rowid=(
    SELECT m.rowid FROM inbox m LEFT JOIN outbox p ON p.room=m.room AND p.eid=m.eid
    WHERE m.room=i.room AND json_extract(m.body,'$.reply_to')=i.eid AND m.device=i.device AND m.seq>i.seq
        AND json_extract(m.body,'$.kind') IN ('edit','retract')
        AND (m.position>0 OR p.state IN ('pending','accepted'))
    ORDER BY json_extract(m.body,'$.kind')='retract' DESC,m.seq DESC LIMIT 1)
LEFT JOIN outbox u ON u.room=e.room AND u.eid=e.eid
WHERE json_extract(i.body,'$.kind') NOT IN ('edit','retract');

-- 任务不进入普通发件箱。断连后只允许凭原 ID 查询，不能自动补交。
CREATE TABLE IF NOT EXISTS task_submissions(
    seq INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, eid TEXT NOT NULL, digest TEXT NOT NULL,
    UNIQUE(room,eid)
);

-- 仅用于恢复本机查证入口。与 task_submissions 一起提交，隐藏时不移除防重记录。
CREATE TABLE IF NOT EXISTS task_pending(
    seq INTEGER PRIMARY KEY REFERENCES task_submissions(seq), floor INTEGER NOT NULL
);
