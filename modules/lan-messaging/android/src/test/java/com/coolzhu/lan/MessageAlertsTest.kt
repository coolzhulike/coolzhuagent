package com.coolzhu.lan

import org.junit.Assert.*
import org.junit.Test

class MessageAlertsTest {
    private val first = UnreadRoom("one", 1, false)
    private val quiet = UnreadRoom("muted", 2, true)

    @Test fun noBacklogOrRepeatAndOnlyUnreadOutsideCurrentRoom() {
        val history = AlertHistory()
        fun step(n: Int, current: String = "", enabled: Boolean = true) =
            history.observe(listOf(first.copy(count = n)), current, enabled)
        assertEquals(AlertDecision.KEEP, step(1))
        assertEquals(AlertDecision.POST, step(2))
        assertEquals(AlertDecision.KEEP, step(2))
        assertEquals(AlertDecision.CLEAR, step(3, "one"))
        assertEquals(AlertDecision.KEEP, step(3))
        assertEquals(AlertDecision.CLEAR, step(4, enabled = false))
        assertEquals(AlertDecision.KEEP, step(4))
        assertEquals(AlertDecision.POST, step(5))
        assertEquals(AlertDecision.CLEAR, step(0))
    }

    @Test fun muteClearsNotificationsAndNeverReplaysOnUnmute() {
        val history = AlertHistory()
        assertEquals(1L, unreadBadge(listOf(first, quiet)))
        history.observe(listOf(first, quiet), "", true)
        val muted = quiet.copy(count = 6)
        assertEquals(AlertDecision.CLEAR, history.observe(listOf(muted), "", true))
        assertEquals(AlertDecision.KEEP, history.observe(listOf(muted.copy(muted=false)), "", true))
        assertEquals(AlertDecision.CLEAR, history.observe(emptyList(), "", true))
    }
}
