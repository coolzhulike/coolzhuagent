package com.coolzhu.lan

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

internal fun delivery(room: JSONObject, message: JSONObject): String {
    val position=message.optLong("revision_position", message.getLong("position"))
    val ack=room.rows("receipts").find { it.getLong("position")==position }
    return when(message.txt("state")){
        "pending" -> "仅本机 · 待同步"
        "stale" -> "成员已变化 · 停止发送"
        "denied" -> "对端已拒绝"
        "accepted" -> if (ack==null||ack.optInt("total")==0) "Hub 已接收" else
            "已送达 "+ack.optInt("saved")+"/"+ack.optInt("total")+(if (ack.optInt("read")>0) " · 已读 "+ack.optInt("read") else "")
        else -> "待核对"
    }
}
private fun ChatModel.excerpt(id:String):String {
    val row=messages.find { it.getJSONObject("event").txt("event_id")==id } ?: return "引用消息"
    return if(row.optBoolean("retracted")) "已撤回" else row.getJSONObject("event").txt("text").take(60)
}

@Composable
private fun Message(m: ChatModel, room: JSONObject, msg: JSONObject) {
    val event=msg.getJSONObject("event")
    val mine=event.txt("device")==m.info?.txt("device")
    val author=room.rows("members").firstOrNull{it.txt("device")==event.txt("device")}
    val who=author?.txt("label") ?: event.txt("author")
    val role=if (author?.txt("role")=="agent"||event.txt("kind")=="answer") "AI" else "人"
    val time=DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(event.getLong("created_ms")))
    var confirm by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(vertical=6.dp),horizontalAlignment=if(mine)Alignment.End else Alignment.Start) {
        Column(Modifier.fillMaxWidth(.92f),horizontalAlignment=if(mine)Alignment.End else Alignment.Start) {
            Small(who+" · "+role+" · "+time+if(msg.optBoolean("edited"))" · 已编辑" else "")
            Surface(shape=RoundedCornerShape(14.dp), color=if(mine)MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceVariant) {
                Column(Modifier.padding(horizontal=14.dp,vertical=9.dp)) {
                    if (event.txt("kind")=="notice") Small("群公告")
                    val targets=event.strings("recipients")
                    if(targets.isNotEmpty())Small((if(event.txt("kind")=="ask_summary")"首位汇总 · " else "")+
                        targets.joinToString("、"){"@"+m.display(it)})
                    if (event.txt("reply_to").isNotEmpty()&&!msg.optBoolean("retracted")) {
                        Small("↳ "+m.excerpt(event.txt("reply_to")))
                    }
                    SelectionContainer {
                        Text(if(msg.optBoolean("retracted")) "消息已撤回" else event.txt("text"))
                    }
                }
            }
            if(mine)Small(delivery(room,msg))
            if(!msg.optBoolean("retracted")) ReplyStatus(m,room,event,msg.optLong("position"))
            if(msg.optLong("position")>0&&!msg.optBoolean("retracted")&&!m.dedicated){
                Row {
                    TextButton(onClick={m.quote(event,false)}){ Text("回复") }
                    if(role=="AI"&&!room.optBoolean("direct")&&event.txt("author") in m.eligible(room)){
                        TextButton(onClick={m.changeMode("mention",listOf(event.txt("author")))}){Text("点名")}
                    }
                    if(mine&&event.txt("kind") in listOf("normal","mention","notice","ask_group","ask_summary")){
                        TextButton(onClick={m.quote(event,true)}){ Text("编辑") }
                        TextButton(onClick={confirm=true}){ Text("撤回") }
                    }
                }
            }
        }
    }
    if(confirm)AlertDialog(onDismissRequest={confirm=false}, title={Text("撤回消息")},
        text={Text("会话将隐藏这条消息，已同步的原始记录仍可能存在。")},
        confirmButton={TextButton(onClick={confirm=false;m.retract(event.txt("event_id"))}){Text("确认撤回")}},
        dismissButton={TextButton(onClick={confirm=false}){Text("取消")}})
}

internal fun readRowVisible(offset:Int,size:Int,top:Int,bottom:Int):Boolean {
    // 仅限实际出现在视口内的消息，不能仅凭列表包含该 key 或预取完成判定。
    return size>0 && minOf(offset+size,bottom)-maxOf(offset,top)>=minOf(size,48)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun Conversation(m: ChatModel) {
    val room=m.room ?: return
    var details by remember { mutableStateOf(false) }
    var search by remember { mutableStateOf(false) }
    val list=rememberLazyListState()
    val scope=rememberCoroutineScope()
    var follow by remember(m.selected){mutableStateOf(true)}
    val latest=m.messages.lastOrNull()?.optJSONObject("event")?.txt("event_id")
    // 稳定 key 会保留原锚点。只在用户实际滚动时改变跟随偏好，不能把新消息撑开的位移误认成上翻。
    LaunchedEffect(list,m.selected) {
        var scrolling=false
        snapshotFlow { Triple(list.isScrollInProgress,list.firstVisibleItemIndex,list.firstVisibleItemScrollOffset) }
            .collect { (active,index,offset)->
                if(active||scrolling)follow=index==0&&offset<16
                scrolling=active
            }
    }
    LaunchedEffect(latest,search,m.selected){
        if(follow && !search && !list.isScrollInProgress && latest!=null)list.scrollToItem(0)
    }
    BackHandler {
        if(search){search=false;m.search("")}else m.chat("")
    }
    Row(verticalAlignment=Alignment.CenterVertically) {
        TextButton(onClick={m.chat("")}){Text("返回")}
        Column(Modifier.weight(1f)){
            Text(title(m,room),maxLines=1,overflow=TextOverflow.Ellipsis,fontWeight=FontWeight.Bold)
            Small(displayStatus(m)+" · "+room.rows("members").size+" 位成员")
        }
        TextButton(onClick={search=!search;if(!search)m.search("")}){Text(if(search)"完成" else "搜索")}
        TextButton(onClick={details=true}){Text("成员")}
    }
    if(search)OutlinedTextField(m.query,{m.search(it.take(64))},label={Text("搜索本机历史")},singleLine=true,modifier=Modifier.fillMaxWidth())
    Box(Modifier.fillMaxSize()){
        Column(Modifier.fillMaxSize()){
            LazyColumn(Modifier.weight(1f).fillMaxWidth(),state=list,reverseLayout=true) {
                if(m.messages.isEmpty())item { Small(if(search)"本机没有匹配消息" else "还没有消息",Modifier.padding(16.dp)) }
                items(m.messages.asReversed(),key={it.getJSONObject("event").txt("event_id")}){Message(m,room,it)}
                if(m.cursor!=null&&m.messages.size<450)item{TextButton(onClick={m.more()}){Text("加载更早的消息")}}
            }
            if(!search && !follow && list.canScrollBackward){
                TextButton(onClick={scope.launch{list.scrollToItem(0);follow=true}},modifier=Modifier.align(Alignment.End)){
                    Text("回到最新消息")
                }
            }
            if (!search && !m.dedicated) Composer(m)
        }
    }
    val latestSaved=m.messages.lastOrNull{it.optLong("position")>0L}
    val key=latestSaved?.getJSONObject("event")?.txt("event_id")
    val focus=LocalWindowInfo.current.isWindowFocused
    val blocked=search||details||m.selectedRun!=null||m.error.isNotEmpty()||!focus
    val seen by remember(key,blocked,list){
        derivedStateOf {
            val layout=list.layoutInfo
            val row=layout.visibleItemsInfo.firstOrNull{it.key==key}
            !blocked && !list.isScrollInProgress && list.firstVisibleItemIndex==0 &&
                list.firstVisibleItemScrollOffset<16 && row!=null &&
                readRowVisible(row.offset,row.size,layout.viewportStartOffset,layout.viewportEndOffset)
        }
    }
    val position=latestSaved?.optLong("position")?:0L
    LaunchedEffect(seen,position,m.selected){
        if(seen&&position>0L){
            val id=m.selected
            kotlinx.coroutines.delay(250)
            m.markRead(id,position)
        }
    }
    if(details)ModalBottomSheet(onDismissRequest={details=false}){Members(m,room){details=false}}
}

@Composable
private fun Composer(m: ChatModel){
    val r=m.room ?: return
    val ai=r.agents()
    val direct=r.optBoolean("direct")
    var task by remember(m.selected){mutableStateOf(false)}
    if(task)TaskForm(m,r){task=false}
    var pick by remember(m.selected) { mutableStateOf(false) }
    var confirmation by remember(m.selected) { mutableStateOf<SendSnapshot?>(null) }
    if(pick) SelectAgents(m,r){pick=false}
    confirmation?.let{ input-> ConfirmGroup(m,input){confirmation=null} }
    if(m.parent.isNotEmpty() && m.mode!="edit") {
        Text("↳ "+m.excerpt(m.parent),maxLines=2,overflow=TextOverflow.Ellipsis,style=MaterialTheme.typography.bodySmall)
    }
    if(m.mode in targeted) {
        val labels=m.recipients.joinToString("、"){"@"+m.display(it)}
        Small((if(m.mode=="ask_summary")"首位汇总 · " else "")+labels+
            if(!m.eligible(r).containsAll(m.recipients))" · 目标不可用" else " · 全群可见")
    }else if(ai.isNotEmpty() && m.mode=="normal"){
        Small(when{
            !direct->"普通讨论 · AI 静默"
            m.eligible(r).isNotEmpty()->"私聊 · AI 可回答"
            else->"仅发送，不会补执行"
        })
    }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),verticalAlignment=Alignment.CenterVertically){
        if(ai.isNotEmpty()&&m.mode!="edit") {
            if(!direct && m.mode!="notice") TextButton(onClick={pick=true},enabled=m.eligible(r).isNotEmpty()){
                Text(if(r.txt("policy")=="ask_group")"点名或询问" else "点名 AI")
            }
            if(m.mode=="normal")TextButton(onClick={task=true},enabled=!m.taskBusy){Text("委派任务")}
            if(m.mode in targeted)TextButton(onClick={m.changeMode("normal")}){Text("普通讨论")}
        }
        if(m.me?.txt("role")=="owner" && m.room?.optBoolean("direct")==false && m.mode!="edit"){
            TextButton(onClick={m.changeMode(if(m.mode=="notice")"normal" else "notice")}){Text(if(m.mode=="notice") "改发普通消息" else "发公告")}
        }
        if(m.parent.isNotEmpty()){
            Small(if(m.mode=="edit")"编辑消息" else "回复消息")
            TextButton(onClick={m.unquote()}){Text("取消")}
        }else if(m.mode=="notice")Small("群公告")
    }
    Row(Modifier.fillMaxWidth().padding(bottom=8.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)){
        OutlinedTextField(m.body,{m.edit(it)},modifier=Modifier.weight(1f),
            placeholder={Text("输入消息")},maxLines=4,enabled=!m.sending)
        val input=m.snapshot()
        Button(onClick={if(m.mode in groupModes)confirmation=input else m.send()},
            enabled=!m.sending && dispatchOp(input,r.agentChat(),m.live,r.txt("policy"),m.eligible(r),input)!=null) {
            Text(if(m.mode=="edit")"保存" else if(!m.connected)"排队" else "发送")
        }
    }
}
@Composable
private fun Members(m: ChatModel,r: JSONObject,close: ()->Unit){
    val people=r.rows("members")
    var permission by remember(m.selected){mutableStateOf<String?>(null)}
    val manager=m.me?.txt("role")=="owner"
    val requested=r.agents().find { it.txt("actor")==permission }
    if(requested!=null&&manager)PermissionSheet(m,r,requested){permission=null}
    val owner=m.me?.txt("role")=="owner"&&!r.getBoolean("direct")
    var confirm by remember { mutableStateOf<Pair<String,Boolean>?>(null) }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal=20.dp,vertical=10.dp),verticalArrangement=Arrangement.spacedBy(8.dp)){
        Text(title(m,r),style=MaterialTheme.typography.titleLarge)
        if(r.agents().isNotEmpty())ReplySettings(m,r)
        people.forEach { person->
            val label=(if(person.txt("role")=="agent")"AI" else "人")+" · "+person.txt("label")
            Row(verticalAlignment=Alignment.CenterVertically){
                Column(Modifier.weight(1f)){
                    Text(label)
                    val status=if(person.txt("role")=="agent")m.contact(person.txt("actor"))?.let{m.agentStatus(it)}?:"AI"
                        else if(person.optBoolean("online")&&m.connected)"在线" else "连接未知"
                    Small(status+" · "+person.txt("device").take(10))
                }
                if(manager && person.txt("role")=="agent"&&m.host(person.txt("actor"))?.optBoolean("tasks")==true){
                    TextButton(enabled=m.live,onClick={permission=person.txt("actor")}){Text("授权")}
                }
                if(owner&&person.txt("device")!=m.info?.txt("device")){
                    TextButton(enabled=m.connected,onClick={confirm=person.txt("device") to false}){Text("移除")}
                }
            }
        }
        if(owner) {
            m.overview.rows("contacts").filter{p->people.none{it.txt("device")==p.txt("device")}}.forEach { c->
                TextButton(enabled=m.connected,onClick={confirm=c.txt("device") to true}){Text("添加 "+c.txt("label"))}
            }
        }
        val settings=r.getJSONObject("stats").getJSONObject("preferences")
        listOf("pinned" to "置顶会话","muted" to "静音","share_read" to "分享已读进度").forEach { (key,text)->
            Toggle(text,settings.getBoolean(key)){m.preference(key,it)}
        }
        if(!owner&&!m.dedicated)TextButton(enabled=m.connected,onClick={confirm="" to false}){Text("退出会话")}
        Button(onClick=close,modifier=Modifier.fillMaxWidth()){Text("完成")}
    }
    confirm?.let{ (device,add)->
        AlertDialog(onDismissRequest={confirm=null},
            title={Text(if(device.isEmpty())"确认退出会话" else if(add)"确认添加成员" else "确认移除成员")},
            text={Text(if(device.isEmpty())"退出后将停止收发本会话消息。" else device.fingerprint())},
            confirmButton={TextButton(onClick={confirm=null;if(device.isEmpty()){m.leave();close()}else m.change(device,add)}){Text("确认")}},
            dismissButton={TextButton(onClick={confirm=null}){Text("取消")}})
    }
}
