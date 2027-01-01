package com.coolzhu.lan

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONObject

internal data class UnreadRoom(val id: String, val count: Int, val muted: Boolean)
internal fun unreadRooms(rooms: List<JSONObject>) = rooms.map { room ->
    val stats = room.getJSONObject("stats")
    UnreadRoom(room.txt("id"), stats.optInt("unread"),
        stats.getJSONObject("preferences").optBoolean("muted"))
}
internal fun unreadBadge(rooms: List<UnreadRoom>) =
    rooms.filterNot { it.muted }.sumOf { it.count.toLong() }

internal enum class AlertDecision { KEEP, POST, CLEAR }

// 只用计数决定是否提醒。没有正文、审批卡、身份信息或可执行链接。
internal class AlertHistory {
    private var previous: Map<String, Int>? = null

    fun observe(rooms: List<UnreadRoom>, selected: String, enabled: Boolean): AlertDecision {
        val old = previous
        previous = rooms.associate { it.id to it.count }
        val unread = rooms.filter { !it.muted && it.id != selected && it.count > 0 }
        if (!enabled || unread.isEmpty()) return AlertDecision.CLEAR
        if (old != null && unread.any { it.count > (old[it.id] ?: 0) }) return AlertDecision.POST
        return AlertDecision.KEEP
    }
}

internal class MessageAlerts(private val app: Application) {
    private val history = AlertHistory()
    private val manager = app.getSystemService(NotificationManager::class.java)
    private val channel = "lan_unread"
    private val notification = 17
    private var cleared = false

    fun allowed(): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        return manager?.areNotificationsEnabled() == true &&
            manager.getNotificationChannel(channel)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun clear() {
        if (!cleared) {
            manager?.cancel(notification)
            cleared = true
        }
    }

    fun update(rooms: List<UnreadRoom>, selected: String, enabled: Boolean) {
        when (history.observe(rooms, selected, enabled)) {
            AlertDecision.KEEP -> return
            AlertDecision.CLEAR -> clear()
            AlertDecision.POST -> post()
        }
    }

    private fun post() {
        val service = manager ?: return
        if (Build.VERSION.SDK_INT >= 33 &&
            app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return clear()
        try {
            service.createNotificationChannel(NotificationChannel(
                channel, "局域网新消息", NotificationManager.IMPORTANCE_DEFAULT
            ).apply { lockscreenVisibility = Notification.VISIBILITY_SECRET })
            val intent = Intent(app, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val open = PendingIntent.getActivity(app, 0, intent, PendingIntent.FLAG_IMMUTABLE)
            val item = Notification.Builder(app, channel)
                .setSmallIcon(R.drawable.ic_unread)
                .setContentTitle("有新的局域网消息")
                .setContentText("打开应用查看")
                .setContentIntent(open)
                .setVisibility(Notification.VISIBILITY_SECRET)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .build()
            service.notify(notification, item)
            cleared = false
        } catch (_: SecurityException) {
            // 检查和投递之间系统仍可能收回权限。通知失败不影响消息入库。
            clear()
        }
    }
}
