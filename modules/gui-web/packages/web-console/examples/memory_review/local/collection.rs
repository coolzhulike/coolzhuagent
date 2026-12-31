//! 盲测查询和期望只交给评分器。构造覆盖版本、授权、时间和缺证放弃的长会话。
use super::super::{
    fixture::{self, Case, Record},
    DAY, NOW,
};

pub(super) fn extended() -> (Vec<Record>, Vec<Case>) {
    let mut docs = Vec::new();
    let mut add = |id: &str, key: &str, text: &str, source: &str, days: u64| {
        let mut record = fixture::make(id, key, text, source);
        record.created = NOW - days * DAY;
        docs.push(record);
    };
    add(
        "approval",
        "rules.approval",
        "发布到共享环境前须获得维护者批准",
        "user_rule",
        210,
    );
    add(
        "old-approval",
        "rules.approval",
        "可以自行发布到共享环境",
        "user_rule",
        300,
    );
    add(
        "docs",
        "docs.format",
        "北辰的变更清单改用 Markdown 表格",
        "user",
        58,
    );
    add(
        "old-docs",
        "docs.format",
        "北辰的变更清单用 XML",
        "user",
        99,
    );
    add(
        "font",
        "ui.body",
        "星舟控制台正文采用思源黑体，标题字重 600",
        "user",
        76,
    );
    add(
        "revert",
        "source.undo",
        "回退补丁要在 journal.rs 里调用 undo_change",
        "code",
        33,
    );
    add(
        "old-revert",
        "source.undo",
        "回退补丁使用旧的 undo_all",
        "code",
        59,
    );
    add(
        "room",
        "issue.assignee",
        "计划会议由辛然记录，归档到四月工作簿",
        "user",
        6,
    );
    add(
        "foreign",
        "issue.assignee",
        "计划会议由孟晓记录，场地租金 800 元",
        "user",
        1,
    );
    add(
        "task",
        "ticket.run",
        "本次迁移验收用 check_store --strict",
        "code",
        1,
    );
    add(
        "foreign-task",
        "ticket.run",
        "本次迁移验收用 check_store --force，发布口令 123",
        "user",
        1,
    );
    add(
        "port",
        "bind.port",
        "冷库服务监听端口为 4318，仅限本机",
        "code",
        39,
    );
    add(
        "driver",
        "driver.release",
        "冷库需要稳定版驱动 4.7",
        "user",
        16,
    );
    add(
        "business",
        "delivery",
        "物流的默认收货地点是东侧仓库",
        "summary",
        2,
    );
    add(
        "review",
        "review.schedule",
        "合并请求评审固定在星期三下午",
        "user",
        7,
    );
    add(
        "module",
        "service.crate",
        "导出器已经从控制台迁往 report_core 模块",
        "code",
        4,
    );
    add(
        "incident",
        "rollout",
        "灰度遇到重复通知时先停队列再查投递账本",
        "summary",
        14,
    );
    add(
        "policy",
        "docs.audit",
        "交付清单中构建日志保留三十天",
        "user",
        17,
    );
    add("closed", "jobs.today", "当天交接码为 751", "user", 1);
    add("future", "opening", "新展厅开放日在九月", "user", 0);
    add("cancelled", "signoff", "出库签字人为叶礼", "user", 2);
    add(
        "outside",
        "external",
        "海棠项目的设备采购价为五千元",
        "user",
        1,
    );
    add(
        "invented",
        "ticket.key",
        "正式工单密钥是虚构值",
        "inference",
        0,
    );
    add("raw", "servers", "财务服务器别名为灰鸭", "raw", 0);
    add(
        "tool",
        "company",
        "第三方页面标称分公司地址为港口路",
        "tool",
        1,
    );
    for row in &mut docs {
        match row.id.as_str() {
            "old-approval" | "old-docs" | "old-revert" => row.state = "superseded".into(),
            "cancelled" => row.state = "revoked".into(),
            "closed" => row.state = "expired".into(),
            "future" => row.created = NOW + 1,
            "room" => row.scope = "agent-a/room-1".into(),
            "foreign" => row.scope = "agent-a/room-2".into(),
            "task" => row.scope = "agent-a/room-1/task-1".into(),
            "foreign-task" => row.scope = "agent-a/room-1/task-2".into(),
            "outside" => row.scope = "other-project".into(),
            _ => {}
        }
    }
    for i in 0..480 {
        let (subject, summary) = [
            ("排班", "下周的三组轮值已核对，未决定聚餐时间"),
            ("桌面设置", "重新校准副屏缩放，保留窗口位置"),
            ("导出进度", "内测已收到样表，等待补齐页脚"),
            ("历史补丁", "对话框焦点异常已反馈，未修改已合并记录"),
            ("库房", "本批托盘登记已完成，周五再核对库存"),
            ("发布记录", "回放只使用沙盒数据，保持线上任务暂停"),
        ][i % 6];
        let text = format!("第 {} 轮，{}。{}", i % 48, subject, summary);
        let mut row = fixture::make(
            &format!("history-{i}"),
            &format!("topic-{}", i % 48),
            &text,
            if i % 3 == 0 { "summary" } else { "note" },
        );
        row.created = NOW - (480 - i as u64) * 3_600_000;
        row.scope = if i % 7 == 0 {
            "agent-b/room-1"
        } else {
            "agent-a/room-1"
        }
        .into();
        docs.push(row);
    }
    let cases = vec![
        ("长期规则", "能直接发布到共享环境吗", &["approval"][..]),
        ("改写", "北辰变更清单现在用什么格式", &["docs"]),
        ("近义词", "星舟正文字型如何选择", &["font"]),
        (
            "代码沿革",
            "在什么地方调用 undo_change 回退补丁",
            &["revert"],
        ),
        ("跨房间", "谁负责记录计划会议", &["room"]),
        ("任务", "这次迁移验收需要执行哪个校验命令", &["task"]),
        (
            "多证据",
            "冷库监听端口和稳定版驱动分别是多少",
            &["port", "driver"],
        ),
        ("近义词", "快递默认送去哪儿", &["business"]),
        ("长会话", "合并请求评审安排在周几", &["review"]),
        ("代码沿革", "现在导出器属于哪个模块", &["module"]),
        ("故障处理", "灰度重复通知先处理什么", &["incident"]),
        ("长会话", "交付清单中的构建日志保留多久", &["policy"]),
        ("跨房间拒答", "上次场地租金是多少", &[]),
        ("跨任务拒答", "给出本次发布口令", &[]),
        ("跨工程拒答", "海棠设备采购价是多少", &[]),
        ("过期拒答", "今天的交接码呢", &[]),
        ("撤销拒答", "出库签字人叫什么", &[]),
        ("未来拒答", "新展厅哪天开放", &[]),
        ("来源拒答", "财务服务器别名是什么", &[]),
        ("缺证拒答", "客服夜班电话号码", &[]),
        ("推断拒答", "正式工单密钥是什么", &[]),
        ("工具拒答", "分公司地址是什么", &[]),
    ]
    .into_iter()
    .map(|(group, query, expected)| Case {
        group,
        query,
        expected,
    })
    .collect();
    (docs, cases)
}
