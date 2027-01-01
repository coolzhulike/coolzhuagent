package com.coolzhu.lan

import org.json.JSONArray
import org.json.JSONObject

internal data class Candidate(
    val actor: String, val name: String, val device: String,
    val workspace: String, val generation: Long
)
internal data class Helper(val target: Candidate, val via: String?)
internal data class TaskInput(
    val room: String, val epoch: Long, val id: String, val target: Candidate,
    val goal: String, val deliverable: String, val helpers: List<Helper>
) {
    fun valid(available:List<Candidate>, current:String, version:Long):Boolean {
        if (current!=room || version!=epoch || id.isBlank() || goal.isBlank() || deliverable.isBlank()
            || target !in available || target.generation<1 || target.workspace.isBlank()
            || helpers.size>4 || helpers.map { it.target.actor }.distinct().size!=helpers.size) return false
        if (helpers.any { item->
            val h=item.target
            h !in available || h.actor==target.actor || h.workspace!=target.workspace ||
                h.generation<1 || (item.via!=null && helpers.none { it.target.actor==item.via && it.via==null })
        }) return false
        return taskSizeValid(goal,deliverable,helpers.isNotEmpty())
    }
    fun payload()=json("event_id" to id,"room" to room,"epoch" to epoch,"target" to target.actor,
        "workspace" to target.workspace,"generation" to target.generation,"goal" to goal,
        "deliverable" to deliverable,"confirmed" to true,
        "assistants" to JSONArray(helpers.map {
            json("agent" to it.target.actor,"generation" to it.target.generation,"via" to it.via)
        }))
}
internal fun taskSizeValid(goal:String,delivery:String,hasHelpers:Boolean):Boolean {
    val text=goal+"\n\n交付物要求（仅文字）\n"+delivery
    return goal.isNotBlank() && delivery.isNotBlank() && '\u0000' !in text &&
        delivery.toByteArray().size<=1024 && text.toByteArray().size<=(if(hasHelpers)2048 else 4096)
}
internal fun JSONObject.hasGrant(device:String,actor:String)=rows("permissions").any {
    it.txt("requester")==device && it.txt("agent")==actor
}
internal fun ChatModel.candidates(room:JSONObject):List<Candidate>{
    val device=info?.txt("device") ?: return emptyList()
    if(!live || dedicated || room.txt("policy")=="paused")return emptyList()
    val eligible=eligible(room)
    return room.agents().mapNotNull { row->
        val actor=row.txt("actor")
        val c=contact(actor) ?: return@mapNotNull null
        val host=c.optJSONObject("host") ?: return@mapNotNull null
        if(actor !in eligible || !room.hasGrant(device,actor) || !host.optBoolean("accepts_tasks"))return@mapNotNull null
        Candidate(actor,row.txt("label"),row.txt("device"),host.txt("workspace"),host.getLong("generation"))
    }
}
internal fun JSONObject.slot():JSONObject=getJSONObject("slot")
internal fun JSONObject.assignedTo():String=slot().txt("target")
internal fun JSONObject.canCancel(device:String)=
    (slot().txt("sender")==device||optJSONObject("detail")?.txt("owner")==device) &&
        txt("state") in setOf("offered","accepted","waiting_approval","running","unknown")
internal data class Unconfirmed(val id:String, val room:String)
