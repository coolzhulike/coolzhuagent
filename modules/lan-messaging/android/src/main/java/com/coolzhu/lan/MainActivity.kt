package com.coolzhu.lan

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    private val model by viewModels<ChatModel>()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        setContent { LanApp(model) }
    }
    override fun onStart() { super.onStart(); model.start() }
    override fun onStop() { model.pause(); super.onStop() }
}

private val darkPalette = darkColorScheme(
    primary = Color(0xffffca49), onPrimary = Color(0xff182435),
    background = Color(0xff081621), surface = Color(0xff102331),
    surfaceVariant = Color(0xff172e40), secondaryContainer = Color(0xff1c4464),
    onSecondaryContainer = Color(0xffe7f5ff)
)
private val lightPalette = lightColorScheme(
    primary = Color(0xff075987), background = Color(0xfff5f8fc),
    surface = Color.White, surfaceVariant = Color(0xffe8eff5),
    secondaryContainer = Color(0xffd7ebfb)
)
internal fun displayStatus(m: ChatModel) = when {
    !m.allowed -> "仅本机"
    !m.ready -> "正在打开"
    m.info == null -> "未配对"
    else -> when(m.overview.txt("status")) {
        "online" -> "已连接"
        "waiting" -> "等待核对"
        "limited" -> "已限流"
        "revoked" -> "已撤销"
        else -> "连接未知"
    }
}
@Composable
internal fun Small(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
}
@Composable
internal fun Line(title: String, note: String, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick=onClick).padding(vertical=10.dp),
        horizontalArrangement=Arrangement.spacedBy(12.dp),verticalAlignment=Alignment.CenterVertically) {
        Surface(Modifier.size(44.dp),shape=RoundedCornerShape(14.dp),color=MaterialTheme.colorScheme.secondaryContainer) {
            Box(contentAlignment=Alignment.Center) { Text(title.take(1),fontWeight=FontWeight.Bold) }
        }
        Column(Modifier.weight(1f)) {
            Text(title, maxLines=2,overflow=TextOverflow.Ellipsis,fontWeight=FontWeight.SemiBold)
            Small(note)
        }
    }
}
@Composable
internal fun Toggle(title: String, value: Boolean, change: (Boolean)->Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min=48.dp), verticalAlignment=Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f))
        Switch(checked=value,onCheckedChange=change,modifier=Modifier.semantics { contentDescription = title })
    }
}
@Composable
private fun Access(m: ChatModel) {
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        m.setAccess(granted)
        if (!granted) m.error="局域网权限被拒绝，可继续查看本机历史。"
    }
    Toggle("允许局域网连接",m.allowed) { on ->
        if (on && m.requiresPermission) request.launch(LAN_PERMISSION) else m.setAccess(on)
    }
}

@Composable
private fun LanApp(m: ChatModel) {
    val paired=m.overview.optBoolean("paired")
    val chat=paired && m.room!=null
    val pages=listOf("消息","任务","联系人","我")
    var creating by remember { mutableStateOf(false) }
    MaterialTheme(colorScheme=if (m.dark) darkPalette else lightPalette) {
        Scaffold(
            modifier=Modifier.imePadding(),
            bottomBar={
                if (paired&&!chat) NavigationBar {
                    pages.forEachIndexed { i,title ->
                        NavigationBarItem(selected=m.tab==i,onClick={m.tab=i;if(i==1)m.sync()},icon={
                            val count=if(i==0)m.unreadCount else 0L
                            BadgedBox(badge={
                                if(count>0)Badge{Text(if(count>99)"99+" else count.toString())}
                            }){
                                Text(listOf("≡","✓","◎","◇")[i],style=MaterialTheme.typography.titleLarge)
                            }
                        }, label={Text(title)})
                    }
                }
            }
        ) { insets ->
            Column(Modifier.padding(insets).fillMaxSize().padding(horizontal=16.dp)){
                if (!chat) Row(Modifier.fillMaxWidth().heightIn(min=60.dp),verticalAlignment=Alignment.CenterVertically) {
                    Text(if(paired)pages[m.tab] else "Coolzhu · 局域网",
                        Modifier.weight(1f),style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.Bold)
                    Small(displayStatus(m))
                    if (paired && !m.dedicated && (m.tab==0||m.tab==2)) TextButton(
                        enabled=m.connected,onClick={creating=true}) { Text("＋ 建群") }
                }
                when {
                    !m.ready -> Text("正在打开本机库")
                    !paired -> PairPage(m)
                    chat -> Conversation(m)
                    m.tab==0 -> Rooms(m)
                    m.tab==1 -> TaskPage(m)
                    m.tab==2 -> Contacts(m)
                    else -> Me(m)
                }
            }
            if (creating && paired) CreateRoom(m){creating=false}
            if(paired)RunDialog(m)
            if (m.error.isNotEmpty()) AlertDialog(onDismissRequest={m.error=""},
                title={Text("操作提示")},text={Text(m.error)},
                confirmButton={TextButton(onClick={m.error=""}){Text("知道了")}})
        }
    }
}

@Composable
private fun PairPage(m: ChatModel) {
    var code by remember { mutableStateOf("") }
    var label by remember { mutableStateOf("我的手机") }
    var confirmed by remember { mutableStateOf(false) }
    val scanner=rememberLauncherForActivityResult(ScanContract()) { answer ->
        answer.contents?.let {
            if(it.length<=2048) { code=it; confirmed=false; m.discard(); if(m.info==null)m.preview(it) }
            else m.error="配对码过长"
        }
    }
    val launchScan = {
        scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setBeepEnabled(false).setPrompt("扫描可信 Hub 的配对二维码").setOrientationLocked(false))
    }
    val permission=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        if(it) launchScan() else m.error="未获相机权限，仍可手工粘贴配对码。"
    }
    val details=m.info ?: m.proof
    val revoked = m.overview.txt("status") == "revoked"
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom=28.dp),verticalArrangement=Arrangement.spacedBy(12.dp)) {
        val (heading, guidance) = when {
            revoked -> "本机授权已撤销" to "此设备已停止收发消息。如需恢复访问，请联系管理员。"
            m.info == null -> "连接局域网设备" to "在桌面端打开「设备」，创建有效期五分钟的邀请。"
            else -> "等待管理端确认" to "请在管理端核对下方本机指纹。过期后可用同一 Hub 的新配对码重新申请。"
        }
        Text(heading, style=MaterialTheme.typography.headlineSmall)
        Small(guidance)
        Access(m)
        if (!revoked) {
            OutlinedTextField(label={Text("设备名称")},value=label,onValueChange={label=it.take(30)},
                modifier=Modifier.fillMaxWidth(),singleLine=true)
            OutlinedTextField(label={Text("一次性配对码")},value=code,
                onValueChange={code=it.take(2048);m.discard();confirmed=false},
                minLines=2,maxLines=3,modifier=Modifier.fillMaxWidth())
            Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick={permission.launch(android.Manifest.permission.CAMERA)}){Text("扫码")}
                if (m.info==null) Button(enabled=code.isNotBlank(),onClick={m.preview(code)}){Text("检查指纹")}
                else TextButton(onClick={m.sync()}){ Text("检查配对状态") }
            }
            if(details!=null) {
                Surface(shape=RoundedCornerShape(16.dp),color=MaterialTheme.colorScheme.surfaceVariant) {
                    Column(Modifier.fillMaxWidth().padding(14.dp),verticalArrangement=Arrangement.spacedBy(7.dp)){
                        Text(details.txt("address"),fontWeight=FontWeight.Medium)
                        Small("Hub 证书指纹")
                        Text(details.txt("fingerprint").fingerprint(),style=MaterialTheme.typography.bodySmall)
                        Small("本机设备指纹")
                        Text(details.txt("device").fingerprint(),style=MaterialTheme.typography.bodySmall)
                    }
                }
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Checkbox(checked=confirmed,onCheckedChange={confirmed=it},
                        modifier=Modifier.semantics { contentDescription = "核对并信任此 Hub" })
                    Small("已核对指纹并信任此 Hub。主机能读取消息，聊天历史保存在本机私有目录。")
                }
                Button(onClick={m.pair(label,code,confirmed)},
                    enabled=confirmed&&m.allowed&&label.isNotBlank()&&code.isNotBlank(),modifier=Modifier.fillMaxWidth()) {
                    Text(if(m.info==null)"发送配对申请" else "重新申请")
                }
            }
        }
        TextButton(onClick=m::theme){Text(if(m.dark)"切换浅色" else "切换深色")}
    }
}

internal fun title(m: ChatModel, room: JSONObject): String {
    if(!room.getBoolean("direct"))return room.txt("title")
    return room.rows("members").find { it.txt("device")!=m.info?.txt("device") }?.txt("label") ?: "私聊"
}
@Composable
private fun Rooms(m: ChatModel) {
    if(m.rooms.isEmpty()) Text("还没有会话，选择联系人发起私聊，或新建群聊。")
    LazyColumn {
        items(m.rooms,key={it.txt("id")}){ r->
            val stats=r.getJSONObject("stats")
            val prefs=stats.getJSONObject("preferences")
            val labels=buildList {
                if(prefs.optBoolean("pinned")) add("置顶")
                add(if(r.agentChat())"AI 私聊" else if(r.getBoolean("direct"))"真人私聊" else "群聊 · "+r.rows("members").size+" 位成员")
                if(prefs.optBoolean("muted"))add("静音")
                if(stats.optInt("unread")>0)add("未读 "+stats.getInt("unread"))
                if(stats.optInt("pending")>0)add("待发 "+stats.getInt("pending"))
                if(stats.optInt("failed")>0)add("发送异常")
            }
            Line(title(m,r),labels.joinToString(" · ")) { m.chat(r.txt("id")) }
            HorizontalDivider()
        }
    }
}
@Composable
private fun Contacts(m: ChatModel) {
    val options=m.overview.rows("contacts").filter { it.txt("device")!=m.info?.txt("device") }
    var choice by remember { mutableStateOf<JSONObject?>(null) }
    if (options.isEmpty()) Text("暂时没有其他已配对设备。")
    LazyColumn {
        items(options) { p ->
            Line(p.txt("label"),m.agentStatus(p)+" · "+p.txt("device").take(12)){ choice=p }
        }
    }
    choice?.let { user ->
        AlertDialog(onDismissRequest={choice=null}, title={Text(user.txt("label"))},text={Text(user.txt("device").fingerprint())},
            confirmButton={TextButton(enabled=m.connected&&!m.dedicated,onClick={choice=null;m.create("私聊",true,listOf(user.txt("device")))}){Text("发起私聊")}},
            dismissButton={TextButton(onClick={choice=null}){Text("返回")}})
    }
}
@Composable
private fun CreateRoom(m: ChatModel, close: ()->Unit) {
    var name by remember { mutableStateOf("") }
    var picked by remember { mutableStateOf(setOf<String>()) }
    AlertDialog(onDismissRequest=close,title={Text("新建群聊")},text={
        Column(Modifier.verticalScroll(rememberScrollState())) {
            OutlinedTextField(name,{name=it.take(30)},singleLine=true,label={Text("群名称")})
            m.overview.rows("contacts").filter { it.txt("device")!=m.info?.txt("device") }.forEach { c->
                val id=c.txt("device")
                Toggle(c.txt("label")+" · "+m.agentStatus(c)+" · "+id.take(8),id in picked){ picked=if(it) picked+id else picked-id }
            }
        }
    },confirmButton={Button(enabled=name.isNotBlank()&&m.connected,onClick={m.create(name,false,picked.toList());close()}){Text("创建")}},
        dismissButton={TextButton(onClick=close){Text("取消")}})
}
@Composable
private fun Me(m: ChatModel) {
    Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)) {
        Text("我的设备",style=MaterialTheme.typography.titleMedium)
        Text(m.info?.txt("device")?.fingerprint().orEmpty())
        Text("可信 Hub · "+m.info?.txt("address"))
        Small(m.info?.txt("fingerprint")?.fingerprint().orEmpty())
        Toggle("深色外观",m.dark){m.theme()}
        val permission=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()){granted->
            m.configureReminders(granted)
            if(!granted)m.error="未允许通知。仍可查看消息和未读数。"
        }
        Toggle("新消息通知",m.reminders){on->
            if(on && Build.VERSION.SDK_INT>=33)permission.launch(Manifest.permission.POST_NOTIFICATIONS)
            else m.configureReminders(on)
        }
        Small("仅在前台同步后提醒其他未静音会话，不显示消息内容。休眠时不会持续接收。")
        Access(m)
        Button(onClick={m.sync()},enabled=m.allowed&&!m.loading){Text("立即同步")}
        Small("消息和草稿保存在本机私有目录。仅前台自动同步，不使用云推送。关闭局域网访问后保留本机历史与发件箱。")
    }
}
