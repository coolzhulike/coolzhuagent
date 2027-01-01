package com.coolzhu.lan

import org.json.JSONObject

internal val groupModes = setOf("ask_group", "ask_summary")
internal val targeted = groupModes + "mention"
internal data class SendSnapshot(
    val room: String, val epoch: Long, val mode: String, val text: String, val recipients: List<String>, val replyTo: String
)

internal fun maySend(mode: String, body: String, targets: List<String>, parent: String): Boolean {
    val size = body.toByteArray().size
    if (body.isBlank() || size > 32768 || '\u0000' in body || targets.distinct().size != targets.size ||
        targets.any { it.isBlank() }) return false
    return when(mode) {
        "normal", "notice" -> targets.isEmpty()
        "edit" -> parent.isNotEmpty() && targets.isEmpty()
        "mention" -> targets.size == 1 && size <= 4096
        "ask_group" -> targets.size in 1..3 && size <= 4096
        "ask_summary" -> targets.size in 2..3 && size <= 1536
        else -> false
    }
}

// 只允许即时确认。离线私聊可作为历史消息排队，恢复后不自动请求模型。
internal fun dispatchOp(input: SendSnapshot, directAgent: Boolean, online: Boolean, policy: String,
    eligible: Set<String>, confirmation: SendSnapshot?): String? {
    if (!maySend(input.mode, input.text, input.recipients, input.replyTo)) return null
    if (input.mode in targeted) {
        if (!online || policy=="paused" || directAgent || !eligible.containsAll(input.recipients)) return null
        if (input.mode in groupModes && (policy!="ask_group" || confirmation!=input)) return null
        return "instant"
    }
    return if (input.mode=="normal" && directAgent && online) "instant" else "send"
}

internal fun JSONObject.strings(key: String): List<String> {
    val a=optJSONArray(key) ?: return emptyList()
    return List(a.length()) { a.getString(it) }
}
internal fun JSONObject.agents()=rows("members").filter { it.txt("role")=="agent" }
internal fun JSONObject.agentChat()=optBoolean("direct") && agents().isNotEmpty()
internal fun ChatModel.contact(actor:String)=overview.rows("contacts").find { it.txt("actor")==actor }
internal fun ChatModel.display(actor:String)=contact(actor)?.txt("label") ?: actor
internal fun ChatModel.host(actor:String)=contact(actor)?.optJSONObject("host")
internal fun ChatModel.eligible(r:JSONObject): Set<String> {
    if(!live || r.txt("policy")=="paused") return emptySet()
    return r.agents().map { it.txt("actor") }.filter { host(it)?.optBoolean("online")==true }.toSet()
}
internal fun ChatModel.agentStatus(c: JSONObject): String {
    if(!c.optBoolean("is_agent")) return "人"
    val h=c.optJSONObject("host") ?: return "AI · 已登记"
    return "AI · "+when {
        !h.optBoolean("active") -> "已停用"
        !live || !h.optBoolean("online") -> "未接单"
        h.optBoolean("accepts_tasks") -> "可申请任务"
        else -> "仅对话"
    }
}
internal val policyNames=mapOf("paused" to "AI 已暂停","mentions" to "仅点名","ask_group" to "允许群询问")
internal val stateNames=mapOf("offered" to "等待接单","accepted" to "已接纳","waiting_approval" to "等待审批",
    "running" to "运行中","cancel_requested" to "请求取消中","succeeded" to "已完成","failed" to "失败",
    "rejected" to "已拒绝","expired" to "已过期","cancelled" to "已取消","unknown" to "结果未知")
internal val reasonNames=mapOf("quote_unavailable" to "引用已变更或不可用 · 未请求回答",
    "question_too_long" to "提问过长 · 未请求回答","offered" to "已请求回答","not_mentioned" to "未点名 · 静默","notice" to "公告 · 静默",
    "history" to "补传 · 不执行","unavailable" to "目标未在线","target_missing" to "目标不存在",
    "busy" to "目标队列已满","paused" to "已暂停","not_enabled" to "未开启群询问")
