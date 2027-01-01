package com.coolzhu.lan

import android.app.Application
import android.content.pm.PackageManager
import android.os.Build
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal const val LAN_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"
internal fun needsPermission(api: Int, target: Int) = api >= 37 && target >= 37
internal fun json(vararg pairs: Pair<String, Any?>) =
    JSONObject().apply { pairs.forEach { put(it.first, it.second ?: JSONObject.NULL) } }
internal fun JSONObject.rows(key: String): List<JSONObject> {
    val all = optJSONArray(key) ?: return emptyList()
    return List(all.length()) { all.getJSONObject(it) }
}
internal fun JSONObject.txt(key: String): String = if (isNull(key)) "" else optString(key)
internal fun String.fingerprint() = chunked(8).joinToString(" ")
internal val empty = JSONObject()

internal class ChatModel(private val app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("lan", 0)
    private val identity = LocalIdentity(app)
    private val alerts = MessageAlerts(app)
    var reminders by mutableStateOf(prefs.getBoolean("reminders", false))
        private set
    val unreadCount get() = unreadBadge(unreadRooms(rooms))
    fun configureReminders(on: Boolean) {
        reminders = on && alerts.allowed()
        prefs.edit().putBoolean("reminders", reminders).apply()
        alerts.update(unreadRooms(rooms), selected, false)
        if (on && !reminders) error="系统通知未获允许。可在系统设置中开启，不影响消息和未读数。"
    }
    private fun refreshAlerts(remote: Boolean) {
        if (reminders && !alerts.allowed()) configureReminders(false)
        alerts.update(unreadRooms(rooms), selected,
            foreground && remote && connected && permitted() && reminders)
    }
    private val lock = Mutex()
    private var foreground = false
    private var generation = 0
    private var loop: Job? = null
    private var offered: ByteArray? = null
    private var offerCode = ""
    private var saving: Job? = null
    private var sendId: String? = null

    var ready by mutableStateOf(false)
    var info by mutableStateOf<JSONObject?>(null)
    var proof by mutableStateOf<JSONObject?>(null)
    var allowed by mutableStateOf(false)
    var enabled by mutableStateOf(prefs.getBoolean("online", true))
    var overview by mutableStateOf(empty)
    var error by mutableStateOf("")
    var loading by mutableStateOf(false)
    var selected by mutableStateOf("")
    var query by mutableStateOf("")
    var messages by mutableStateOf<List<JSONObject>>(emptyList())
    var cursor by mutableStateOf<Long?>(null)
    var body by mutableStateOf("")
    var mode by mutableStateOf("normal")
    var parent by mutableStateOf("")
    var sending by mutableStateOf(false)
    var recipients by mutableStateOf(emptyList<String>())
    var runs by mutableStateOf<List<JSONObject>>(emptyList())
    var tab by mutableIntStateOf(0)
    var dark by mutableStateOf(prefs.getBoolean("dark", true))
    val rooms get() = overview.rows("rooms")
    val room get() = rooms.firstOrNull { it.txt("id") == selected }
    val me get() = room?.rows("members")?.firstOrNull { it.txt("device") == info?.txt("device") }
    val connected get() = allowed && overview.txt("status") in listOf("online", "limited")
    val live get() = allowed && overview.txt("status")=="online"
    val dedicated get() = overview.rows("contacts").any { it.txt("device")==info?.txt("device") && it.optBoolean("is_agent") }
    val requiresPermission get() = needsPermission(Build.VERSION.SDK_INT, app.applicationInfo.targetSdkVersion)
    private fun permitted() = enabled && (!requiresPermission || app.checkSelfPermission(LAN_PERMISSION) == PackageManager.PERMISSION_GRANTED)
    private fun execute(work: suspend () -> Unit) = viewModelScope.launch {
        val stamp = generation
        try { lock.withLock { if (stamp == generation && foreground) work() } }
        catch (e: CancellationException) { throw e }
        catch (e: LanException) { error = e.message ?: "请求失败" }
        catch (_: Exception) { error = "设备库或网络操作未完成，请检查可用空间、身份及连接。" }
    }
    private suspend fun request(value: JSONObject) = withContext(Dispatchers.IO) {
        result(Native.request(value.toString()))
    }
    private suspend fun call(op: String, vararg data: Pair<String, Any?>) =
        request(json("type" to "call", "command" to json("op" to op, *data)))

    fun theme() {
        dark = !dark
        prefs.edit().putBoolean("dark", dark).apply()
    }
    fun setAccess(on: Boolean) {
        enabled = on
        if(!on)alerts.clear()
        prefs.edit().putBoolean("online", on).apply()
        start()
    }
    fun start() {
        loop?.cancel()
        foreground = true
        generation++
        allowed = permitted()
        execute {
            info = withContext(Dispatchers.IO) { identity.open(allowed) }
            ready = true
            if (info != null) {
                load(false)
                if (selected.isNotEmpty() && !dirty) restore()
            }
        }
        loop = viewModelScope.launch {
            while (isActive) {
                if (permitted() != allowed) { start(); break }
                if (info != null && allowed && !loading && !lock.isLocked) sync()
                delay(2600)
            }
        }
    }
    fun pause() {
        foreground = false
        activity=emptyList()
        runs=emptyList()
        tasksKnown=false
        generation++
        loop?.cancel()
        saving?.cancel()
        viewModelScope.launch {
            lock.withLock {
                try { pending()?.let { writeDraft(it) } }
                catch (_: Exception) { error = "草稿未保存" }
                finally { withContext(Dispatchers.IO) { Native.release() } }
            }
        }
    }
    fun preview(code: String) = execute {
        discard()
        offerCode = code.trim()
        val data = withContext(Dispatchers.IO) { Native.prepare(code.trim()) } ?: throw LanException("配对码无效或已过期")
        if (offerCode != code.trim()) { data.fill(0); return@execute }
        offered = data
        proof = result(Native.describe(data))
    }
    fun discard() {
        offered?.fill(0); offered = null; offerCode = ""; proof = null
    }

    fun pair(label: String, code: String, confirmed: Boolean) = execute {
        if (!confirmed || !allowed || !permitted() || label.isBlank()) throw LanException("请核对指纹并允许局域网连接")
        if (info == null) {
            val keys = offered ?: throw LanException("请先检查配对码")
            if (code.trim() != offerCode) throw LanException("配对码已改变，请重新核对")
            // 编辑框可能在写盘途中被清空，持久化只使用本次已确认的快照。
            val snapshot = keys.copyOf()
            try { withContext(Dispatchers.IO) { identity.save(snapshot) } }
            finally { snapshot.fill(0) }
            info = withContext(Dispatchers.IO) { identity.open(allowed) }
        }
        discard()
        request(json("type" to "pair", "trust" to true, "device" to info?.txt("device"), "code" to code.trim(), "label" to label.trim()))
        load(true)
    }
    fun sync() = execute {
        loading = true
        try { if (info != null) load(true) } finally { loading = false }
    }
    private suspend fun load(remote: Boolean) {
        overview = call(if (remote && allowed && permitted()) "sync" else "overview")
        if (selected.isNotEmpty() && room == null) {
            clearChat()
            selected = ""
        }
        refreshAlerts(remote)
        if (room != null) history(false)
        if (remote) refreshRuns() else if(!live) runs=emptyList()
        if(!live || (remote && (tab==1 || selectedRun!=null)))refreshTasks()
        else if(tab!=1 && selectedRun==null) {
            activity=emptyList()
            tasksKnown=false
        }
    }
    private suspend fun refreshRuns() {
        val r=room
        runs=if (live && permitted() && r!=null && r.agents().isNotEmpty()) {
            try { call("status","data" to json("room" to selected)).rows("items") }
            catch (_:LanException) { emptyList() }
        } else emptyList()
    }
    private suspend fun history(older: Boolean) {
        val old = if (older) cursor ?: return else 0L
        val current = selected
        val needle = query
        val data = call("history", "room" to current, "before" to old, "query" to needle)
        if (selected != current || needle != query) return
        val rows = data.rows("items")
        if (older) {
            messages = (rows + messages).distinctBy { it.getJSONObject("event").txt("event_id") }
        } else {
            // 刷新已加载的旧页，不能保留已经撤回的正文。
            var page = data
            var combined = rows
            while (combined.size < messages.size.coerceAtMost(450) && !page.isNull("before")) {
                page = call("history", "room" to current, "before" to page.getLong("before"), "query" to needle)
                combined = page.rows("items") + combined
            }
            if (selected != current || needle != query) return
            if (messages.toString() != combined.toString()) messages = combined
            cursor = if (page.isNull("before")) null else page.getLong("before")
            return
        }
        cursor = if (data.isNull("before")) null else data.getLong("before")
    }
    fun search(value: String) {
        query = value
        execute { history(false) }
    }
    fun more() = execute { history(true) }
    fun markRead(roomId:String,position: Long) = execute {
        if(roomId!=selected || selectedRun!=null || error.isNotEmpty())return@execute
        val r = room ?: return@execute
        val stats = r.getJSONObject("stats")
        if (query.isEmpty() && position > stats.getLong("seen") && position <= stats.getLong("cursor"))
            call("read","room" to selected, "position" to position)
    }
    fun create(title: String, direct: Boolean, peers: List<String>) = execute {
        if (!allowed || !permitted()) throw LanException("本机局域网连接已关闭")
        if (direct) {
            val old = rooms.find { it.getBoolean("direct") && it.rows("members").any { m -> m.txt("device") in peers } }
            if (old != null) { switch(old.txt("id")); return@execute }
        }
        val id = UUID.randomUUID().toString()
        val payload = json("room" to id,"title" to title.trim(),"direct" to direct,"others" to JSONArray(peers))
        overview = call("create","data" to payload)
        switch(id)
    }
    fun change(member: String, add: Boolean) = execute {
        val r = room ?: return@execute
        val payload = json("room" to selected,"epoch" to r.getLong("epoch"),"device" to member,"add" to add)
        overview = call("member","data" to payload)
    }
    fun leave() = execute {
        val r = room ?: return@execute
        overview = call("leave","data" to json("room" to selected,"epoch" to r.getLong("epoch")))
        clearChat()
        selected = ""
    }
    fun preference(key: String, value: Boolean) = execute {
        val p = room?.getJSONObject("stats")?.getJSONObject("preferences") ?: return@execute
        call("preferences","room" to selected,"value" to JSONObject(p.toString()).put(key,value))
        load(false)
    }

    var activity by mutableStateOf<List<JSONObject>>(emptyList())
    var tasksKnown by mutableStateOf(false)
    var selectedRun by mutableStateOf<String?>(null)
    val unconfirmed get()=rooms.flatMap { r ->
        r.strings("unconfirmed_tasks").map { id -> Unconfirmed(id, r.txt("id")) }
    }
    var taskBusy by mutableStateOf(false)
    val draftTasks = mutableMapOf<String,Pair<String,String>>()

    private suspend fun refreshTasks() {
        val visible=rooms.map { it.txt("id") }.toSet()
        if(live) {
            draftTasks.keys.retainAll(visible)
        }
        if(!live || !permitted()){
            activity=emptyList()
            tasksKnown=false
            return
        }
        try {
            val data=call("activity").rows("items").filter { it.slot().txt("room") in visible }
            val previous=activity.firstOrNull{it.slot().txt("id")==selectedRun}
            val roomId=previous?.slot()?.txt("room")
            val extra=if(roomId!=null && roomId in visible && data.none{it.slot().txt("id")==selectedRun}){
                call("status","data" to json("room" to roomId,"id" to selectedRun)).rows("items")
            }else emptyList()
            activity=extra+data
            tasksKnown=true
        }catch (_:LanException){
            activity=emptyList()
            tasksKnown=false
        }
    }
    fun submitTask(input:TaskInput) = execute {
        val r = room ?: return@execute
        if(taskBusy || !permitted() || !input.valid(candidates(r),selected,r.getLong("epoch")))
            throw LanException("成员、权限或目标已变化，请重新核对")
        taskBusy=true
        try{
            pending()?.let { writeDraft(it) }
            val receipt=try { call("task","data" to input.payload()) }
            catch (_:LanException) {
                error="任务接纳未确认，请到任务页查证原号，不会自动重发。"
                null
            }
            if(receipt!=null) {
                draftTasks.remove(input.room)
                selectedRun=receipt.slot().txt("id")
            }
            clearChat()
            selected=""
            tab=1
            overview=call("overview")
            refreshTasks()
        } finally {taskBusy=false}
    }
    fun lookup(item:Unconfirmed) = execute {
        if(!live || !permitted() || item !in unconfirmed) return@execute
        val card=call("lookup_task","room" to item.room,"event_id" to item.id).rows("items").firstOrNull()
            ?: throw LanException("暂未查到原记录，请稍后核对。")
        selectedRun=card.slot().txt("id")
        overview=call("overview")
        activity=listOf(card)+activity.filterNot{it.slot().txt("id")==selectedRun}
        refreshTasks()
    }
    fun dismissHint(item:Unconfirmed)=execute {
        if(item in unconfirmed) {
            overview=call("dismiss_task_hint","room" to item.room,"event_id" to item.id)
        }
    }
    fun cancel(card:JSONObject) = execute {
        if(!live || !permitted() || !card.canCancel(info?.txt("device").orEmpty()))return@execute
        call("cancel","room" to card.slot().txt("room"),"id" to card.slot().txt("id"),
            "run" to card.txt("run").takeIf{it.isNotEmpty()})
        refreshRuns()
        refreshTasks()
    }
    fun grant(r:JSONObject, device:String, actor:String, allow:Boolean)=execute {
        if(!live || !permitted() || selected!=r.txt("id"))throw LanException("需要重新连接房间")
        overview=call("permission","data" to json("room" to selected,"epoch" to r.getLong("epoch"),
            "requester" to device,"agent" to actor,"allow" to allow))
        refreshRuns()
        refreshTasks()
    }

    private var dirty = false
    private data class Pending(val room: String, val content: JSONObject)
    private fun content() = json("kind" to mode, "text" to body, "recipients" to JSONArray(recipients),
        "reply_to" to parent.takeIf { it.isNotBlank() })
    private fun pending() = if (dirty && selected.isNotEmpty()) Pending(selected, content()) else null
    private suspend fun writeDraft(draft: Pending) {
        call("save_draft","room" to draft.room,"draft" to draft.content)
        if (selected == draft.room && draft.content.toString() == content().toString()) dirty = false
    }
    private fun clearChat() {
        runs = emptyList()
        messages = emptyList()
        cursor = null
        query = ""
        body = ""
        parent = ""
        recipients = emptyList()
        sendId = null
        dirty = false
        mode = "normal"
    }
    private suspend fun restore() {
        val data = call("draft","room" to selected,"kind" to mode)
        body = data.txt("text")
        parent = data.txt("reply_to")
        val targets = data.optJSONArray("recipients") ?: JSONArray()
        recipients = List(targets.length()) { targets.getString(it) }
        dirty = false
        sendId = null
    }
    private suspend fun switch(id: String) {
        pending()?.let { writeDraft(it) }
        clearChat()
        selected = id
        if (id.isNotEmpty()) {
            alerts.clear()
            history(false)
            restore()
            tab = 0
            refreshRuns()
        }
    }
    fun chat(id: String) = execute { switch(id) }
    fun changeMode(kind: String, targets: List<String>?=null) = execute {
        val r = room ?: return@execute
        if (kind in targeted && (r.optBoolean("direct") || targets?.any { it !in eligible(r) }==true))
            throw LanException("目标已变，请重新选择")
        pending()?.let { writeDraft(it) }
        if(mode=="normal" && kind in targeted && (body.isNotEmpty() || parent.isNotEmpty())){
            val transferred=call("target_draft","room" to selected,"original" to content(),"kind" to kind)
            if(!transferred.optBoolean("moved")) error="已保留各模式原有草稿。"
        }
        mode = kind
        restore()
        if(targets!=null){
            recipients=targets.toList()
            edit(body)
        }
    }
    fun policy(r:JSONObject, mode:String)=execute {
        if(!live || !permitted() || selected!=r.txt("id")) throw LanException("需要重新连接房间")
        overview=call("policy","data" to json("room" to selected,"epoch" to r.getLong("epoch"),"mode" to mode))
        refreshRuns()
    }
    fun edit(value: String) {
        body = value
        dirty = true
        sendId = null
        saving?.cancel()
        saving = viewModelScope.launch {
            delay(250)
            execute { pending()?.let { writeDraft(it) } }
        }
    }
    fun quote(event: JSONObject, editing: Boolean) = execute {
        pending()?.let { writeDraft(it) }
        if (editing || mode=="edit") {
            mode = if (editing) "edit" else "normal"
            restore()
        }
        parent = event.txt("event_id")
        edit(if (editing) event.txt("text") else body)
    }
    fun unquote() = execute {
        parent = ""
        if (mode == "edit") { mode = "normal"; restore() } else edit(body)
    }
    fun retract(id: String) = execute {
        val r = room ?: return@execute
        call("send","room" to selected,"epoch" to r.getLong("epoch"),
            "event_id" to UUID.randomUUID().toString(),
            "draft" to json("kind" to "retract","text" to "","reply_to" to id))
        load(true)
    }
    fun snapshot()=SendSnapshot(selected, room?.optLong("epoch")?:0, mode, body, recipients.toList(), parent)
    fun send(confirmed: SendSnapshot?=null) {
        if (sending || dedicated) return
        val r = room ?: return
        val intent = snapshot()
        val payload = content()
        val eventId = sendId ?: UUID.randomUUID().toString().also { sendId = it }
        val dest = selected
        execute {
            sending = true
            try {
                if (snapshot()!=intent) throw LanException("内容或成员已变化，请重新核对")
                val group=room ?: return@execute
                val op=dispatchOp(intent,group.agentChat(),live && permitted(),group.txt("policy"),eligible(group),confirmed)
                    ?: throw LanException("请重新核对回答者、权限和消息长度")
                pending()?.let { writeDraft(it) }
                val receipt=call(op,"room" to dest,"epoch" to r.getLong("epoch"),"event_id" to eventId,"draft" to payload)
                if(op=="instant"&&!receipt.optBoolean("hub_received"))error="即时接纳未确认，仅补传原消息。请查原记录。"
                if (selected == dest && content().toString() == payload.toString()) {
                    edit("")
                    dirty = false
                    parent = ""
                    recipients = emptyList()
                    if (mode == "edit" || mode in targeted) { mode = "normal"; restore() }
                }
                load(false)
                load(true)
            } finally { sending = false }
        }
    }
    override fun onCleared() {
        discard()
        super.onCleared()
    }
}
