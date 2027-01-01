package com.coolzhu.lan

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable
internal fun AIChoice(label:String, checked:Boolean, enabled:Boolean=true, action:(Boolean)->Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min=48.dp).toggleable(checked,enabled,Role.Checkbox,action),
        verticalAlignment=Alignment.CenterVertically) {
        Checkbox(checked=checked,enabled=enabled,onCheckedChange=null,modifier=Modifier.padding(end=12.dp))
        Text(label, color=if(enabled) LocalContentColor.current else MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun SelectAgents(m:ChatModel, room:JSONObject, close:()->Unit) {
    val policy=room.txt("policy")
    val choices=if(policy=="ask_group") listOf("mention","ask_group","ask_summary") else listOf("mention")
    var kind by remember(room.txt("id"),policy){mutableStateOf(m.mode.takeIf{it in choices}?:"mention")}
    val available=m.eligible(room)
    var ids by remember(kind){mutableStateOf(if(kind==m.mode)m.recipients.filter{it in available}else emptyList())}
    val maximum=if(kind=="mention")1 else 3
    val valid=ids.all { it in available } && ids.size in (if(kind=="ask_summary") 2 else 1)..maximum
    AlertDialog(onDismissRequest=close,title={Text("选择回答者")},text={
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(8.dp)){
            choices.forEachIndexed { index, value ->
                FilterChip(selected=kind==value,onClick={kind=value},label={
                    Text(listOf("点名一位","群询问","群询问并汇总")[index])
                })
            }
            Small(if(kind=="ask_summary")"按选择顺序，首位另做一次汇总。限 2 至 3 位。" else
                if(maximum==1)"仅点名的 AI 回答，全群可见。" else "独立回答，最多三位。全群可见。")
            room.agents().forEach { member ->
                val actor=member.txt("actor")
                val selected=actor in ids
                val device=m.contact(actor)
                val label=member.txt("label")+" · "+(device?.let{m.agentStatus(it)}?:"AI")+" · "+member.txt("device").take(6)
                AIChoice(label,selected,actor in available && (maximum==1||selected||ids.size<maximum)){ on->
                    ids=when{ !on->ids-actor; maximum==1->listOf(actor); else->ids+actor }
                }
            }
            if(ids.isNotEmpty()) Small("已选 "+ids.joinToString("、"){m.display(it)})
        }
    },confirmButton={ Button(enabled=valid,onClick={m.changeMode(kind,ids);close()}) { Text("确定回答者") } },
        dismissButton={ TextButton(onClick=close){Text("返回")} })
}

@Composable
internal fun ConfirmGroup(m:ChatModel, input:SendSnapshot,close:()->Unit){
    val summary=input.mode=="ask_summary"
    val current=m.room
    val valid=input==m.snapshot() && current!=null && dispatchOp(input,current.agentChat(),m.live,
        current.txt("policy"),m.eligible(current),input)=="instant"
    AlertDialog(onDismissRequest=close,title={Text("确认群询问")},text={
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
            Text(input.text)
            input.recipients.forEachIndexed { i,id->
                Text("${i+1} · "+m.display(id)+(if(i==0&&summary)" · 唯一汇总者" else ""))
            }
            Small("全群可见 · 最多 ${input.recipients.size+if(summary)1 else 0} 次调用"+
                if(summary)" · 等待独立答复至多 60 秒" else "")
            if(!valid) Small("内容、成员或目标已变化，请重新核对。")
        }
    },confirmButton={Button(enabled=valid,onClick={close();m.send(input)}){Text("确认询问")}},
        dismissButton={TextButton(onClick=close){Text("返回")}})
}

@Composable
internal fun ReplySettings(m: ChatModel,r:JSONObject) {
    var decide by remember { mutableStateOf<String?>(null) }
    val direct=r.optBoolean("direct")
    val owner=m.me?.txt("role")=="owner"
    val label:(String)->String={if(direct&&it=="mentions")"私聊可回答" else policyNames[it]?:"未知"}
    Text("回复策略 · "+label(r.txt("policy")),fontWeight=FontWeight.Bold)
    if(owner){
        policyNames.keys.filter{it!=r.txt("policy")&&(!direct||it!="ask_group")}.forEach { kind->
            TextButton(enabled=m.live,onClick={decide=kind}) {Text("切换为"+label(kind))}
        }
    }
    decide?.let{ mode->
        AlertDialog(onDismissRequest={decide=null},title={Text(label(mode))},text={Text("修改后房间版本会更新，先前的待执行授权失效。")},
            confirmButton={Button(onClick={decide=null;m.policy(r,mode)}){Text("确认修改")}},
            dismissButton={TextButton(onClick={decide=null}){Text("返回")}})
    }
}

@Composable
internal fun ReplyStatus(m:ChatModel,room:JSONObject,event:JSONObject,position:Long) {
    if(event.txt("device")==m.info?.txt("device")&&room.agents().isNotEmpty()) {
        val decision=room.rows("decisions").firstOrNull { it.optLong("position")==position }
        reasonNames[decision?.txt("reason")]?.let { Small(it) }
    }
    for(run in m.runs){
        val slot=run.getJSONObject("slot")
        if(slot.txt("role")=="task" || slot.txt("message")!=event.txt("event_id") || slot.txt("room")!=room.txt("id"))continue
        val stage=run.txt("state")
        Small((if(slot.txt("role")=="summary")"汇总" else "回答")+" · "+m.display(slot.txt("target"))+" · "+(stateNames[stage]?:"未知"))
        TextButton(onClick={m.selectedRun=slot.txt("id")}){Text("查看运行")}
        if(stage=="running"&&run.txt("text").isNotBlank())Text(run.txt("text"),maxLines=4)
    }
}
