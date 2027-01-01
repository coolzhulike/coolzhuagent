package com.coolzhu.lan

import org.junit.Assert.*
import org.junit.Test

class PolicyTest {
    @Test fun prefetchedOrCoveredRowsAreNotRead(){
        assertFalse(readRowVisible(100,60,0,100))
        assertFalse(readRowVisible(-60,60,0,100))
        assertFalse(readRowVisible(80,80,0,100))
        assertFalse(readRowVisible(0,0,0,100))
        assertTrue(readRowVisible(-80,200,0,100))
        assertTrue(readRowVisible(40,10,0,100))
    }
    @Test fun targetsAreTypedAndLimited(){
        assertTrue(maySend("normal","@A 看看",emptyList(),""))
        assertFalse(maySend("normal","@A 看看",listOf("a"),""))
        assertFalse(maySend("mention","问问",emptyList(),""))
        assertTrue(maySend("mention","问问",listOf("a"),""))
        assertFalse(maySend("task_request","任务",emptyList(),""))
        assertFalse(maySend("ask_group","问题",listOf("a","a"),""))
        assertFalse(maySend("ask_group","问题",listOf("a","b","c","d"),""))
        assertTrue(maySend("ask_group","问题",listOf("a","b","c"),""))
    }
    @Test fun rejectOversizeBlankAndUnboundEdits(){
        assertFalse(maySend("normal"," ",emptyList(),""))
        assertFalse(maySend("normal","竹".repeat(11000),emptyList(),""))
        assertFalse(maySend("edit","修改",emptyList(),""))
        assertTrue(maySend("edit","修改",emptyList(),"original"))
        assertFalse(maySend("task_result","冒充宿主",emptyList(),"original"))
    }
    @Test fun permissionDependsOnDeviceAndTarget(){
        assertFalse(needsPermission(31,36))
        assertFalse(needsPermission(36,37))
        assertFalse(needsPermission(37,36))
        assertTrue(needsPermission(37,37))
        assertTrue(needsPermission(38,37))
    }
}
