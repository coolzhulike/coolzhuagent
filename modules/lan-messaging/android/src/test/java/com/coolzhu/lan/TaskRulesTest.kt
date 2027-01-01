package com.coolzhu.lan

import org.junit.Assert.*
import org.junit.Test

class TaskRulesTest {
    private val a=Candidate("a","甲","hostA","lab",1)
    private val b=Candidate("b","乙","hostB","lab",2)
    private val c=Candidate("c","丙","hostC","lab",3)
    private val all=listOf(a,b,c)
    private val item=TaskInput("group",2,"id",a,"核对","一句话",listOf(Helper(b,null),Helper(c,"b")))
    @Test fun changedScopeCanNeverReuseApproval(){
        assertTrue(item.valid(all,"group",2))
        assertFalse(item.valid(all,"new",2))
        assertFalse(item.valid(all,"group",3))
        assertFalse(item.valid(listOf(a,b),"group",2))
        assertFalse(item.valid(listOf(a.copy(generation=2),b,c),"group",2))
        assertFalse(item.valid(listOf(a,b,c.copy(device="other")),"group",2))
    }
    @Test fun taskTreeIsExplicitAndInOneWorkspace(){
        val extra=c.copy(workspace="other")
        val bad=listOf(
            listOf(Helper(a,null)),
            listOf(Helper(b,null),Helper(b,null)),
            listOf(Helper(b,"c"),Helper(c,"b")),
            listOf(Helper(b,null),Helper(extra,"b")),
            listOf(Helper(b,"missing")))
        for(plan in bad)assertFalse(item.copy(helpers=plan).valid(all+extra,"group",2))
        assertTrue(item.copy(helpers=emptyList()).valid(listOf(a),"group",2))
    }
    @Test fun targetAndDeliverableHaveSeparateByteLimits(){
        assertFalse(taskSizeValid(" ","a",false))
        assertFalse(taskSizeValid("问","",true))
        assertFalse(taskSizeValid("问","字".repeat(342),false))
        assertTrue(taskSizeValid("问".repeat(800),"一条",false))
        assertFalse(taskSizeValid("问".repeat(800),"一条",true))
        assertFalse(taskSizeValid("x\u0000y","z",false))
    }
}
