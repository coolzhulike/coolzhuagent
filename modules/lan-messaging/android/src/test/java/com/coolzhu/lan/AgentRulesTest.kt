package com.coolzhu.lan

import org.junit.Assert.*
import org.junit.Test

class AgentRulesTest {
    private val request=SendSnapshot("group",4,"ask_summary","请汇总",listOf("a","b"),"")
    private fun live(input:SendSnapshot,confirmed:SendSnapshot?)=dispatchOp(input,false,true,"ask_group",setOf("a","b","c"),confirmed)
    @Test fun groupIntentIsBoundToTheExactOrderedSnapshot(){
        assertEquals("instant",live(request,request))
        assertNull(live(request,null))
        for(change in listOf(request.copy(epoch=5),request.copy(room="other"),request.copy(text="修改后"),
            request.copy(recipients=listOf("b","a")),request.copy(recipients=listOf("a","c")),
            request.copy(mode="ask_group"),request.copy(replyTo="other"))){
            assertNull(live(change,request))
        }
        assertNull(dispatchOp(request,false,true,"ask_group",setOf("b"),request))
        assertNull(dispatchOp(request,false,true,"paused",setOf("a","b"),request))
        assertNull(dispatchOp(request,false,true,"mentions",setOf("a","b"),request))
        assertNull(dispatchOp(request,true,true,"ask_group",setOf("a","b"),request))
    }

    @Test fun bodyTextNeverImplicitlySelectsAnAgent(){
        val normal=request.copy(mode="normal",recipients=emptyList(),text="@A 请执行")
        assertEquals("send",live(normal,null))
        assertEquals("instant",dispatchOp(normal,true,true,"mentions",setOf("a"),null))
        assertEquals("send",dispatchOp(normal,true,false,"mentions",emptySet(),null))
        assertNull(dispatchOp(request,false,false,"ask_group",setOf("a","b"),request))
        assertNull(live(normal.copy(mode="task_request",recipients=listOf("a")),null))
        assertEquals("send",live(normal.copy(mode="notice"),null))
        assertEquals("instant",live(normal.copy(mode="mention",recipients=listOf("a")),null))
    }

    @Test fun summaryAndPromptLimitsAreUtf8ByteLimits(){
        assertTrue(maySend("ask_summary","问".repeat(512),listOf("a","b"),""))
        assertFalse(maySend("ask_summary","问".repeat(513),listOf("a","b"),""))
        assertFalse(maySend("ask_summary","问题",listOf("a"),""))
        assertFalse(maySend("ask_summary","问题",listOf("b","b"),""))
        assertFalse(maySend("ask_group","问题",listOf(""),""))
        assertFalse(maySend("mention","问".repeat(1366),listOf("a"),""))
        assertFalse(maySend("normal","a\u0000b",emptyList(),""))
    }
}
