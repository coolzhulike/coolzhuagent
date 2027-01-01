package com.coolzhu.lan

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

private fun stamp(ms:Long)=DateFormat.getDateTimeInstance(DateFormat.SHORT,DateFormat.SHORT).format(Date(ms))
private fun ChatModel.describe(card:JSONObject):String {
    val kind=when(card.slot().txt("role")){
        "summary"->"汇总"
        "reply"->"回答"
        else->if(card.optJSONObject("detail")?.txt("parent").isNullOrEmpty())"任务" else "子任务"
    }
    return display(card.assignedTo())+" · "+kind+" · "+(stateNames[card.txt("state")]?:"未知")
}

@Composable
internal fun TaskPage(m: ChatModel){
    val pending=m.unconfirmed
    var hiding by remember{mutableStateOf<Unconfirmed?>(null)}
    hiding?.let { entry ->
        AlertDialog(onDismissRequest={hiding=null},title={Text("隐藏本机提示")},
            text={Text("仅移除本机查证入口，任务可能仍会执行。隐藏不会取消任务。")},
            dismissButton={TextButton(onClick={hiding=null}){Text("返回")}},
            confirmButton={Button(onClick={m.dismissHint(entry);hiding=null}){Text("确认隐藏")}})
    }
    Column(Modifier.fillMaxSize(),verticalArrangement=Arrangement.spacedBy(8.dp)){
        if(!m.live || !m.tasksKnown)Small("连接未知，请恢复后查询原记录。不会自动重新发起。")
        if(m.live&&m.tasksKnown&&pending.isEmpty()&&m.activity.isEmpty())Text("暂无可见的任务。在有 AI 的会话中选择「委派任务」。")
        TextButton(onClick={m.sync()},enabled=m.live&&!m.loading){ Text("刷新任务") }
        LazyColumn(Modifier.fillMaxSize()){
            items(pending,key={"hint-"+it.room+":"+it.id}){ item->
                val room=m.rooms.firstOrNull{it.txt("id")==item.room}
                Text((room?.let{title(m,it)}?:"")+" · 提交待查")
                Small("原号 "+item.id)
                Row {
                    OutlinedButton(onClick={m.lookup(item)},enabled=m.live){Text("查证原号")}
                    TextButton(onClick={hiding=item}){Text("隐藏提示")}
                }
                HorizontalDivider()
            }
            items(m.activity,key={it.slot().txt("id")}){card->
                val r=m.rooms.find{it.txt("id")==card.slot().txt("room")}
                if(r!=null) {
                    Line(card.getJSONObject("detail").txt("goal"),
                        title(m,r)+" · "+m.describe(card)){m.selectedRun=card.slot().txt("id")}
                    HorizontalDivider()
                }
            }
        }
    }
}

@Composable
internal fun RunDialog(m: ChatModel){
    val id=m.selectedRun ?: return
    val c=(m.activity+m.runs).find{it.slot().txt("id")==id}
    val close={m.selectedRun=null}
    if(c==null || !m.live){
        AlertDialog(onDismissRequest=close,title={Text("当前无法查证")},
            text={Text("请检查网络、任务范围与成员权限。没有完成证据时状态仍未知。")},
            confirmButton={TextButton(onClick=close){Text("返回")}})
        return
    }
    val s=c.slot()
    val d=c.optJSONObject("detail")
    val use=c.optJSONObject("usage")
    var expand by remember(id){mutableStateOf(false)}
    var stopping by remember(id){mutableStateOf(false)}
    val canCancel=c.canCancel(m.info?.txt("device").orEmpty())
    if(stopping&&canCancel){
        AlertDialog(onDismissRequest={stopping=false},title={Text("请求取消")},
            text={Text("向原宿主和下级请求停止，仍需等待实际终止证据。")},
            confirmButton={Button(onClick={stopping=false;m.cancel(c)}){Text("确认取消")}},
            dismissButton={TextButton(onClick={stopping=false}){Text("返回")}})
        return
    }
    AlertDialog(onDismissRequest=close,title={Text("运行详情")},text={
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(10.dp)){
            Text(m.describe(c),fontWeight=FontWeight.Bold)
            Small("工作区 "+s.txt("workspace")+" · 世代 "+s.optLong("generation"))
            if(d!=null){
                Text(d.txt("goal"))
                Text("交付物 · "+d.txt("deliverable"))
                val decision=if(d.isNull("approved"))"暂无决定" else if(d.optBoolean("approved"))"已批准" else "已拒绝"
                Small("执行端审批 · "+decision)
                Small("根已预留 "+d.optInt("calls")+"/8 次 · 计入 "+d.optLong("charged")+"/32768 Token")
                d.rows("assistants").forEach { a->
                    Small(m.display(a.txt("via").ifBlank{c.assignedTo()})+" → "+m.display(a.txt("agent")))
                }
            }
            if(c.txt("text").isNotEmpty()) SelectionContainer{Text(c.txt("text"))}
            if(c.txt("state")=="unknown")Small("未确认终态，查询不会重新执行。")
            if(c.txt("state")=="cancel_requested")Small("等待宿主和下级确认停止。")
            TextButton(onClick={expand=!expand}){Text(if(expand)"收起依据" else "查看依据")}
            if(expand){
                Small("原消息 "+s.txt("message")+" · 接纳截止 "+stamp(s.optLong("expires_ms")))
                Small("执行设备 "+s.txt("host").fingerprint())
                Small("记录 "+id+" · 运行 "+c.txt("run").ifBlank{"未接纳"})
                Small("轮次 "+c.txt("turn")+" · 序号 "+c.optLong("seq")+" · "+stamp(c.optLong("updated_ms")))
                Small((if(use==null)"用量未知" else "输入 "+use.optInt("input")+" · 输出 "+use.optInt("output")+" Token")+" · 费用未知")
            }
        }
    },confirmButton={Button(onClick=close){Text("完成")}},
        dismissButton={if(canCancel)TextButton(onClick={stopping=true}){Text("请求取消")}})
}
