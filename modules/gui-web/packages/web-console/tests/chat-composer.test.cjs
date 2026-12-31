"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const app = fs.readFileSync(path.join(__dirname, "../src/app.js"), "utf8");
const functions = [
  "composerDraftWorkspaceKey", "composerDraftKey", "saveComposerDraft", "parkComposerDraft",
  "readComposerDraft", "restoreComposerDraft", "persistComposerText", "clearComposerDraft", "resizeComposerInput", "syncComposerRoomControls",
  "rememberAttachmentCount", "releaseAttachments", "renderComposerDelivery", "onComposerAttachmentClick",
  "pollPetDroppedAttachments", "onComposerFilesSelected", "insertDictation", "onComposerKeydown",
  "submitComposer", "sendMessage", "assertComposerSubmissionCurrent", "acceptComposerSubmission",
  "uploadComposerAttachments", "resetComposerSelection", "stopComposerReply", "interruptActiveChatTurn",
  "streamChat", "chatViewScope", "reportChatDeliveryFailure", "refreshAfterChat", "sendMessageFallback", "setSendButtonRunning", "reportConsoleActivity",
  "slashParse", "slashHandleKeydown", "chooseSlashItem", "consumeSlash", "completeSlash",
  "messageSeqEntries", "exactMessageEntry", "reviewChatDeletion", "runSlashDelete", "runSlashClear",
  "toggleChatView", "restoreChatView", "updateChatViewButton", "reviewedRoomDetails", "deleteSelectedChatRoom",
  "openSelectedChatRoom", "selectedChatRoom", "renameSelectedChatRoom", "showActiveChatRoom", "loadChatRooms",
  "resetRoomSearch", "enterChatRoom", "createChatRoom",
].map(sourceFor).join("\n");
function sourceFor(name) {
  const start = app.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  const end = app.indexOf("\n}", start);
  assert.ok(start >= 0 && end > start, name);
  return app.slice(start, end + 2);
}
const commands = app.slice(app.indexOf("const SLASH_COMMANDS ="), app.indexOf("function sessionCandidates("));

function storage() {
  const data = new Map();
  return {data, getItem(key) { return data.get(key); }, setItem(key, value) { data.set(key, value); },
    removeItem(key) { data.delete(key); }};
}

function fixture() {
  const calls = [], notices = [], revoked = [], reviews = [], events = [], reports = [];
  const input = {
    value: "", style: {}, selectionEnd: 0, scrollHeight: 42,
    focus() {}, setSelectionRange(_, end) { this.selectionEnd = end; },
    setRangeText(text, start, end) {
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
      this.selectionEnd = start + text.length;
    },
  };
  const names = { textContent: "甲" }, delivery = {};
  const button = () => ({
    setAttribute(key, value) { this[key] = value; }, getAttribute(key) { return this[key]; },
    querySelector() { return this; },
  });
  const send = button(), stop = button(), view = button();
  const nodes = [10, 11].map(n => {
    const classes = new Set(["message"]);
    return {dataset: {messageId:"m" + n}, classList: {
      add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c)},
      querySelector: key => ({textContent: key === "strong" ? "甲" : key === ".message-run-meta" ? "#" + n : "记录" + n})};
  });
  const ui = {
    input, names, delivery, send, stop, view, nodes, calls, reviews, events, notices, revoked, reports, chatRoomSearchQuery:"",
    actionButtons:new Map([["send-message",send],["stop-reply",stop],["chat-view-toggle",view]]),
    document: {
      querySelector: key => key.includes("message-input") ? input : key.includes("chat-recipient-names") ? names
        : key.includes("composer-delivery") ? delivery : null,
      querySelectorAll: () => [],
    },
    window: {CoolzhuChatExperience:{todosRefresh() { events.push("todos"); }, streamEvent() {},
      closePopup(){}, report:text=>events.push(text)}},
    performance, chatRoomActivationQueue:Promise.resolve(), chatRoomSwitchSerial:0,
    agentRegistry:{active_agent_ids:["a"]}, sendableTargets:()=>[], restoreAgentTargets:(_,__,id)=>events.push("selected:"+id),
    chatRoster:{}, chatHandoffs:[], terminalWindowRestore(){}, renderChatMessageEmptyState(){},
    setBusy(){}, closeTopChatPermissions(){}, clearChatMessagesUi:()=>events.push("clear"),
    renderTaskScheduleRoomOptions(){}, taskRenderFullAccessStatus(){}, clearStaleApprovalForActiveScope(){},
    renderChatRoomList(){}, updateChatRoomTrigger(){}, refreshFullAccessStatus(){}, refreshPendingApprovals(){},
    refreshChatRoomDiagnosticsPreferences(){}, refreshFusionTasks(){},
    chatMessageList: () => ({querySelectorAll: key => key.includes("is-screen-hidden")
      ? nodes.filter(n => n.classList.contains("is-screen-hidden")) : nodes}),
    localStorage: storage(), sessionStorage: storage(), URL:{revokeObjectURL:url=>revoked.push(url)},
    AbortController, DOMException, FormData, TextDecoder, ReadableStream, URLSearchParams,
    activeWorkspaceId:"ws-1",chatRequestSerials:new Map(),crypto:{randomUUID:()=>"request-1"},
    composerDrafts: new Map(), composerDraftPrefix:"draft.", activeWorkspaceKey:"工程一",
    activeChatRoomId:"r1", activeSessionId:"s1", activeComposerDraft:null, pendingComposerSubmission:null,
    pendingFileAttachments:[], filePickerDraft:null, selectedMessageIds:new Set(), composerComposing:false,
    activeChatAbortController:null, activeServerTurnId:null, activeChatStreamPromise:null, chatHistorySync:null,
    activeChatInterruptPromise:null, activeChatInterruptPending:false, chatToolWindowId:null,
    chatRoomRegistry:{rooms:[{id:"r1",name:"讨论"},{id:"r2",name:"验收"}]},
    messagePaging: {roomId:"r1"}, slashState:{open:false, items:[],active:0}, slashReviewPending:false,
    desktopTasksRunning:false, reportedConsoleBusy:null, tauriInvoke:()=>async (command, state)=>reports.push([command,state.busy]),
    targetIds:["a"], getSelectedAgentIds:()=>ui.targetIds, agentTargetSelectionError:()=>"",
    projectRequestScope:()=>ui.activeWorkspaceKey, projectRequestScopeCurrent:key=>key===ui.activeWorkspaceKey,
    updateReferenceSelection() {}, renderSlashPopover() {}, closeSlashPopover(){ui.slashState.open=false;},
    composerNotice(text){if (text) notices.push(text);}, clearComposerNotice() {},
    renderComposerAttachments() {
      if (ui.activeComposerDraft) ui.rememberAttachmentCount(ui.activeComposerDraft);
      ui.renderComposerDelivery();
    },
    attachmentFromFile:file=>file, attachmentsFromText:()=>[], updateAgentTriggerText:()=>ui.renderComposerDelivery(),
    WORKBENCH_MOTION_STATES:{}, setWorkbenchMotionState(){},
    clearChatStreamingMarkers(){}, triggerComposerSignalWave(){}, addMessage:item=>events.push(item.text),
    async refreshActiveBeads(){}, async refreshChatCollaboration(){}, async loadChatRoomMessages(id){events.push(id);},
    handleChatStreamEvent:frame=>frame.data,
    async fetch(url, options) {
      calls.push([url,JSON.parse(options.body)]);
      return new Response('event: done\ndata: {"status":"completed"}\n\n');
    },
    async requestJson(url,options) {
      calls.push([url,options?.method]);
      if (url.endsWith("/impact")) return {room_id:"r1",room_name:"讨论",affected_todos:2,affected_messages:2,
        affected_beads:1,affected_attachments:3,clear_revision:"ver+1"};
      return {report:{deleted_messages:2}};
    },
    async confirmConsoleAction(...args){reviews.push(args);return !!ui.accept;},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../src/chat_delivery.js"),"utf8") + commands + functions,ui);
  ui.switchRoom = (room, workspace = ui.activeWorkspaceKey) => {
    ui.activeWorkspaceKey = workspace;
    ui.activeChatRoomId = room;
    ui.restoreComposerDraft(room);
  };
  ui.write = text => {input.value=text; input.selectionEnd=text.length;ui.saveComposerDraft();};
  ui.attach = id => {
    const file = {id, name:id + ".txt", kind:"file", file:new Blob(["demo"]), url:"blob:"+id, local_object_url:true};
    ui.onComposerFilesSelected({target:{files:[file]}});
    return file;
  };
  ui.switchRoom("r1");
  return ui;
}

test("工程、房间分别保存草稿、光标与待发文件，移除房间才释放其预览", () => {
  const u = fixture();
  u.write("甲乙丙"); u.input.selectionEnd = 1;
  const first = u.attach("a");
  u.selectedMessageIds.add("m10");
  u.switchRoom("r2");
  assert.equal(u.input.value, "");
  assert.equal(u.pendingFileAttachments.length, 0);
  assert.equal(u.selectedMessageIds.size, 0);
  u.write("第二间"); u.attach("b");
  u.switchRoom("r1","工程二");
  assert.equal(u.input.value, "");
  u.write("另一工程");
  u.switchRoom("r1","工程一");
  assert.equal(u.input.value,"甲乙丙");
  assert.equal(u.input.selectionEnd,1);
  assert.equal(u.pendingFileAttachments[0],first);
  assert.deepEqual(u.revoked,[]);
  u.clearComposerDraft("r2");
  assert.deepEqual(u.revoked,["blob:b"]);
  assert.equal(u.pendingFileAttachments[0], first);
  const prefix = "中文工程".repeat(64);
  assert.notEqual(u.composerDraftWorkspaceKey(prefix+"甲"),u.composerDraftWorkspaceKey(prefix+"乙"));
});

test("刷新仅记附件数量，阻止漏发，明确放弃后可继续", async () => {
  const u = fixture();
  u.write("看附件"); u.attach("private");
  const key = u.composerDraftKey();
  assert.deepEqual([...u.sessionStorage.data],[[key+".attachment-count","1"]]);
  assert.deepEqual([...u.localStorage.data],[[key,"看附件"]]);
  u.parkComposerDraft(); u.composerDrafts.clear(); u.switchRoom("r1");
  assert.equal(u.activeComposerDraft.missing,1);
  await u.sendMessage();
  assert.equal(u.calls.length,0);
  assert.match(u.notices.at(-1),/重新选择/);
  u.onComposerAttachmentClick({target:{closest:key=>key.includes("dismiss")}});
  assert.equal(u.sessionStorage.data.size,0);
  await u.sendMessage();
  assert.equal(u.calls.length,1);
  assert.equal(u.input.value,"");
});

test("存储受限时使用页面内草稿，延迟返回的桌宠文件和听写归入原房间",async()=>{
  const u = fixture();
  u.localStorage = u.sessionStorage = {getItem(){throw Error();},removeItem(){throw Error();},setItem(){throw Error();}};
  const draft = u.activeComposerDraft;
  u.write("头尾");
  const target = {draft, position:1, version:draft.version};
  u.requestJson = async()=>({attachments:[{name:"录音",url:"/audio"}]});
  const pending = u.pollPetDroppedAttachments();
  u.switchRoom("r2"); u.write("不变");
  u.insertDictation(target,"中");
  await pending;
  assert.equal(u.input.value,"不变");
  assert.equal(u.pendingFileAttachments.length,0);
  u.switchRoom("r1");
  assert.equal(u.input.value,"头中尾");
  assert.equal(u.pendingFileAttachments[0].url,"/audio");
  u.insertDictation({draft,position:0,version:draft.version},"前");
  assert.equal(u.input.value,"前头中尾");
  assert.equal(u.calls.length,0);
});

test("选文件对话框迟到不会把文件带到当前房间，也不会复活已删除的草稿", () => {
  const u=fixture();
  u.filePickerDraft=u.activeComposerDraft;
  u.switchRoom("r2"); u.attach("a");
  assert.equal(u.pendingFileAttachments.length,0);
  u.switchRoom("r1"); assert.equal(u.pendingFileAttachments[0].id,"a");
  u.filePickerDraft=u.activeComposerDraft;u.switchRoom("r2");u.clearComposerDraft("r1");u.attach("b");
  assert.equal(u.pendingFileAttachments.length,0);
  assert.deepEqual(u.revoked,["blob:a"]);
});

test("上传中改选成员并编辑下一条，当前请求、附件提示、引用与实际接收人一致", async()=>{
  const u=fixture();
  u.write("本次提交"); u.attach("a");u.selectedMessageIds.add("m10");
  const upload=Promise.withResolvers();
  u.requestJson=async(url,{body})=>{
    assert.equal(url, "/api/attachments/upload");
    assert.equal(body.get("room_id"),"r1");
    return upload.promise;
  };
  const running=u.sendMessage();
  assert.equal(u.send.disabled,true);
  assert.equal(u.stop.hidden,false);
  u.targetIds.splice(0,1,"b");u.activeSessionId="s2";u.names.textContent="乙";
  u.write("下一条");u.attach("b");u.selectedMessageIds.add("m11");
  assert.match(u.delivery.textContent,/正在发给 甲 · 1 个附件.*下一条发给 乙 · 1 个附件/);
  upload.resolve({attachment:{url:"/a.txt"}});
  await running;
  assert.deepEqual(u.calls,[["/api/chat/send/stream",{
    client_message_id:"request-1",expected_workspace_id:"ws-1",
    session_id:"s1",chat_room_id:"r1",target_agent_ids:["a"],native_browser_panel:false,
    text:"本次提交",selected_message_ids:["m10"],attachments:[{url:"/a.txt"}],
  }]]);
  assert.equal(u.input.value,"下一条");
  assert.deepEqual([...u.selectedMessageIds],["m11"]);
  assert.deepEqual(u.revoked,["blob:a"]);
  assert.deepEqual(Array.from(u.pendingFileAttachments,f=>f.id),["b"]);
  assert.equal(u.delivery.textContent,"讨论 · 乙 · 1 个附件");
  assert.equal(u.stop.hidden,true);
  assert.equal(u.send.disabled,false);
  assert.deepEqual(u.reports,[["report_console_activity",true],["report_console_activity",false]]);
});

test("回车不打断上传，独立停止动作直接取消，文字和附件保留",async()=>{
  const u=fixture();
  u.write("上传中");u.attach("a");
  u.requestJson=(_url,{signal})=>new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error("中断"))));
  const pending=u.sendMessage();
  u.onComposerKeydown({key:"Enter",preventDefault(){}});
  assert.match(u.notices.at(-1),/保留/);
  assert.equal(u.activeChatAbortController.signal.aborted,false);
  await u.stopComposerReply();await pending;
  assert.match(u.notices.at(-1),/已停止发送/);
  assert.equal(u.input.value,"上传中");assert.equal(u.pendingFileAttachments.length,1);
  assert.equal(u.calls.length,0);assert.equal(u.stop.hidden,true);
});

test("上传报错或附件被移除时不发送空附件消息",async()=>{
  for(const removed of [false,true]){
    const u=fixture();
    u.write("文件");u.attach("a");
    u.requestJson=async(url)=>{
      assert.equal(url,"/api/attachments/upload");
      if (!removed) throw Error("无法读取");
      u.onComposerAttachmentClick({target:{closest:key=>key.includes("remove")?{dataset:{removeAttachment:"a"}}:null}});
      return {attachment:{url:"/a.txt"}};
    };
    await u.sendMessage();
    assert.match(u.notices.at(-1),removed?/列表已更改/:/上传失败/);
    assert.equal(u.input.value,"文件");assert.equal(u.pendingFileAttachments.length,removed?0:1);
    assert.equal(u.calls.length,0);
  }
});

test("单次选择非流式通道，被拒时保留原内容，已接受才重置输入",async()=>{
  for(const success of [false,true]){
    const u=fixture();
    u.write("重试前的内容");u.selectedMessageIds.add("m10");u.attach("a");
    u.ReadableStream=undefined;
    u.requestJson=async url=>{
      if (url.endsWith("upload"))return {attachment:{url:"/a.txt"}};
      assert.equal(url,"/api/chat/send");
      assert.equal(u.input.value,"重试前的内容");
      if (!success) throw Object.assign(Error("发送未接受"),{rejected:true});
      return {messages:[]};
    };
    u.renderTaskList=u.refreshGoals=u.autoStartReadyGoalLoops=u.persistMemoryBeadFromMessage=()=>{};
    await u.sendMessage();
    assert.equal(u.input.value,success?"":"重试前的内容");
    assert.equal(u.selectedMessageIds.size,success?0:1);
    assert.equal(u.pendingFileAttachments.length,success?0:1);
    assert.equal(u.pendingComposerSubmission,null);
    if(!success) assert.match(u.events.at(-1),/发送未接受/);
  }
});

test("接纳后断流不重复发送，独立实时语音不消费手写草稿、引用和文件",async()=>{
  const u=fixture();
  u.write("先不要发");u.attach("a");u.selectedMessageIds.add("m10");
  await u.sendMessage({replaceActive:true,transcript:"这是语音"});
  assert.equal(u.calls[0][1].text,"这是语音");
  assert.deepEqual(u.calls[0][1].attachments,[]);
  assert.deepEqual(u.calls[0][1].selected_message_ids,[]);
  assert.equal(u.input.value,"先不要发");
  assert.equal(u.pendingFileAttachments.length,1);assert.equal(u.selectedMessageIds.size,1);
  u.fetch=async()=>new Response('event: started\ndata: {}\n\n');
  u.requestJson=async url=>{u.calls.push([url]);return {attachment:{url:"/a.txt"}};};
  await u.sendMessage();
  assert.equal(u.input.value,"");
  assert.equal(u.calls.some(([url])=>url==="/api/chat/send"),false);
  assert.match(u.events.at(-1),/未自动重发/);
});

test("输入法确认、Shift+Enter、长按回车都不会触发额外提交",()=>{
  const u=fixture();
  let count=0,prevented=0;
  u.submitComposer=()=>count++;
  const press=props=>u.onComposerKeydown({key:"Enter",preventDefault(){prevented++;},...props});
  press({isComposing:true});press({keyCode:229});press({defaultPrevented:true});
  u.composerComposing=true;press({});u.composerComposing=false;press({shiftKey:true});
  assert.equal(prevented,0);assert.equal(count,0);
  press({repeat:true});press({});
  assert.equal(prevented,2);assert.equal(count,1);
});

test("清屏和恢复纯属本地显示，清掉旧引用，后来到达的消息不被隐藏",()=>{
  const u=fixture();
  u.write("保留");u.selectedMessageIds.add("m10");
  u.toggleChatView();
  assert.equal(u.view.textContent,"恢复 2 条");
  assert.equal(u.messageSeqEntries().length,0);assert.equal(u.selectedMessageIds.size,0);
  u.nodes.pop();u.updateChatViewButton();
  assert.equal(u.view.textContent,"恢复 1 条");
  u.toggleChatView();
  assert.equal(u.messageSeqEntries().length,1);assert.equal(u.view.textContent,"清屏");
  assert.equal(u.input.value,"保留");assert.deepEqual(u.calls,[]);
});

test("序号必须唯一且完整，Tab 只补全，不对第 10、11 条执行前缀删除",async()=>{
  const u=fixture();
  u.write("/delete 1");
  u.slashState={open:true,active:0,items:[{dataset:{completion:"/delete 10"},click(){throw Error("不应调用候选");}}]};
  u.chooseSlashItem(u.input,u.slashParse(u.input.value));
  assert.match(u.notices.at(-1),/完整/);assert.equal(u.reviews.length,0);
  u.slashHandleKeydown(u.input,{key:"Tab",preventDefault(){}});
  assert.equal(u.input.value,"/delete 10");assert.equal(u.reviews.length,0);
  const entry=u.exactMessageEntry("#10");
  assert.equal(entry.id,"m10");
  u.nodes.push(u.nodes[0]);assert.equal(u.exactMessageEntry("10"),null);u.nodes.pop();
  await u.runSlashDelete(entry,u.input);
  assert.match(u.reviews[0][0],/讨论.*#10/);assert.match(u.reviews[0][2][0],/甲.*#10\n记录10/);
  assert.equal(u.input.value,"/delete 10");assert.equal(u.calls.length,0);
  u.accept=true;
  await u.runSlashDelete(entry,u.input);
  assert.deepEqual(u.calls,[["/api/chat/rooms/r1/messages/m10","DELETE"]]);
  assert.equal(u.input.value,"");
});

test("确认时序号映射或房间改变，旧确认不能删除新内容",async()=>{
  const u=fixture();u.write("/delete 10");
  u.confirmConsoleAction=async()=>{u.nodes[0].dataset.messageId="new";return true;};
  await u.runSlashDelete(u.exactMessageEntry("10"),u.input);
  assert.equal(u.calls.length,0);
  u.write("/clear");u.confirmConsoleAction=async()=>{u.switchRoom("r2");return true;};
  await u.runSlashClear(u.input);
  assert.equal(u.calls.some(([,method])=>method==="DELETE"),false);
  assert.equal(u.slashReviewPending,false);
});

test("清空需要带版本的完整预览、明确确认且不能重复提交，完成后刷新本聊待办",async()=>{
  const u=fixture();
  u.write("/clear");
  const get=u.requestJson;
  u.requestJson=async()=>({room_id:"r1",affected_messages:1});
  await u.runSlashClear(u.input);
  assert.match(u.notices.at(-1),/无法核对/);
  assert.equal(u.reviews.length,0);
  u.requestJson=get;
  await u.runSlashClear(u.input);
  assert.equal(u.calls.length,1);assert.equal(u.input.value,"/clear");
  assert.match(u.reviews[0][2].join(" "),/2 条消息 · 2 项本聊待办.*1 条衍生记忆.*3 个/);
  u.accept=true;
  await Promise.all([u.runSlashClear(u.input),u.runSlashClear(u.input)]);
  assert.deepEqual(u.calls.filter(([,method])=>method==="DELETE"),[["/api/chat/rooms/r1/messages?revision=ver%2B1","DELETE"]]);
  assert.deepEqual(u.events,["r1","todos"]);
});

test("未选房间时输入框只读，切换请求延迟、被拒绝或返回错误房间都保留原草稿与收件人", async () => {
  const u=fixture();
  u.switchRoom(null);
  assert.equal(u.input.readOnly,true);
  u.switchRoom("r1");
  assert.equal(u.input.readOnly,false);
  u.write("讨论稿"); u.attach("a");
  const activation=Promise.withResolvers();
  u.requestJson=async()=>activation.promise;
  const switching=u.openSelectedChatRoom("r2");
  assert.equal(u.activeChatRoomId,"r1");
  assert.equal(u.input.value,"讨论稿");
  await Promise.resolve();
  activation.reject(Error("未接纳"));
  assert.equal(await switching,false);
  u.requestJson=async()=>({room:{id:"r1",name:"讨论"}});
  assert.equal(await u.openSelectedChatRoom("r2"),false);
  assert.equal(u.events.some(e=>e==="clear" || e.startsWith("selected:")),false);
  assert.equal(u.pendingFileAttachments[0].id,"a");
  assert.equal(u.input.value,"讨论稿");
  u.requestJson=async()=>({room:{id:"r2",name:"验收"}});
  assert.equal(await u.openSelectedChatRoom("r2"),true);
  assert.equal(u.activeChatRoomId,"r2");
  assert.equal(u.input.value,"");
  assert.equal(u.pendingFileAttachments.length,0);
  assert.deepEqual(u.events.slice(-3),["clear","selected:r2","r2"]);
});

test("删除整个房间会提醒未发送内容，取消和版本冲突都不移除草稿",async()=>{
  const u=fixture();
  u.write("待发草稿");u.attach("d");
  const original=u.requestJson;
  u.requestJson=async(url,options)=>{
    if(options?.method!=="DELETE")return original(url,options);
    assert.equal(url,"/api/chat/rooms/r1?revision=ver%2B1");
    throw Error("记录已有变化");
  };
  await u.deleteSelectedChatRoom();
  assert.equal(u.reviews.length,1);
  assert.match(u.reviews[0][2].at(-1),/有文字草稿 · 1 个待发附件/);
  assert.equal(u.reviews[0][4].destructive,true);
  assert.deepEqual(u.events,[]);
  u.accept=true;
  await u.deleteSelectedChatRoom();
  assert.match(u.events.at(-1),/记录已有变化/);
  assert.equal(u.input.value,"待发草稿");assert.equal(u.revoked.length,0);
  u.requestJson=async(url,options)=>options?.method==="DELETE"
    ? {rooms:{rooms:[{id:"r2",name:"验收"}],active_room_id:"r2"}}
    : original(url,options);
  await u.deleteSelectedChatRoom();
  assert.deepEqual(u.revoked,["blob:d"]);assert.equal(u.activeChatRoomId,"r2");
  assert.equal(u.composerDrafts.has(u.composerDraftKey("r1")),false);
});

test("管理另一房间只改对应名称，不切换发件目标，不把搜索结果留在旧名字", async () => {
  const u = fixture();
  u.write("原聊天");
  u.attach("keep");
  const draft = u.activeComposerDraft;
  u.chatRoomSearchQuery = "验收";
  u.requestJson = async (url, options) => {
    assert.equal(url, "/api/chat/rooms/r2");
    assert.equal(options.method, "PATCH");
    assert.equal(JSON.parse(options.body).name, "复盘");
    return {room:{id:"r2",name:"复盘",active:false}};
  };
  assert.equal(await u.renameSelectedChatRoom("r2","新".repeat(33)), false);
  assert.equal(await u.renameSelectedChatRoom("r2","复盘"), true);
  assert.equal(u.chatRoomSearchQuery, "");
  assert.equal(u.activeChatRoomId, "r1");
  assert.equal(u.chatRoomRegistry.rooms[1].name, "复盘");
  assert.equal(u.activeComposerDraft, draft);
  assert.equal(u.input.value, "原聊天");
  assert.deepEqual(u.events, []);
  assert.deepEqual(u.revoked, []);
});

test("删除非当前房间只列出该房间草稿，成功后保持当前文字、附件、收件人及历史", async () => {
  const u = fixture();
  u.switchRoom("r2");
  u.write("将移除");
  u.attach("old");
  u.switchRoom("r1");
  u.write("保留");
  u.attach("keep-a");
  u.attach("keep-b");
  const before = u.activeComposerDraft;
  const calls = [];
  u.requestJson = async (url, options) => {
    calls.push([url,options?.method]);
    if (!options) return {room_name:"验收",room_id:"r2",clear_revision:"r2+rev",affected_messages:2,
      affected_beads:0,affected_todos:0,affected_attachments:1};
    return {rooms:{active_room_id:"r1",rooms:[{id:"r1",name:"讨论"}]}};
  };
  await u.deleteSelectedChatRoom("r2");
  assert.equal(calls.length, 1);
  assert.match(u.reviews[0][0], /验收/);
  assert.match(u.reviews[0][2].at(-1), /1 个待发附件/);
  assert.deepEqual(u.revoked, []);
  u.accept = true;
  assert.equal(await u.deleteSelectedChatRoom("r2"), true);
  assert.deepEqual(calls.at(-1), ["/api/chat/rooms/r2?revision=r2%2Brev","DELETE"]);
  assert.equal(u.activeChatRoomId,"r1");
  assert.equal(u.input.value,"保留");
  assert.equal(u.activeComposerDraft,before);
  assert.equal(u.pendingFileAttachments.length,2);
  assert.deepEqual(u.revoked,["blob:old"]);
  assert.deepEqual(u.events,[]);
});

test("删除未打开的聊天室前核对上次保存的草稿，确认期间若变更则保留", async () => {
  const u = fixture();
  const key = u.composerDraftKey("r2");
  u.localStorage.setItem(key,"原内容");
  u.sessionStorage.setItem(key+".attachment-count","2");
  u.requestJson = async (url,options) => {
    u.calls.push([url,options?.method]);
    return {room_id:"r2",room_name:"验收",affected_messages:0,affected_todos:0,
      affected_beads:0,affected_attachments:0,clear_revision:"r2-rev"};
  };
  u.confirmConsoleAction = async (...args) => {
    u.reviews.push(args);
    u.localStorage.setItem(key,"新内容");
    return true;
  };
  await u.deleteSelectedChatRoom("r2");
  assert.match(u.reviews[0][2].at(-1), /有文字草稿 · 2 个待发附件/);
  assert.equal(u.calls.length,1);
  assert.match(u.events[0], /已变化/);
  assert.equal(u.localStorage.getItem(key),"新内容");
});

test("新建成功清除搜索、关闭选择器并聚焦新房间，取消则维持原状态", async () => {
  const u = fixture();
  u.write("房间一");
  u.chatRoomSearchQuery = "验收";
  u.window.CoolzhuChatExperience.changeEnvironment = async fn => fn();
  u.window.CoolzhuChatExperience.closePopup = () => u.events.push("close");
  u.input.focus = () => u.events.push("focus");
  u.requestJson = async (url,options) => {
    assert.equal(url,"/api/chat/rooms");
    assert.equal(options.method,"POST");
    return {room:{id:"r3", name:"聊天 03"}};
  };
  await u.enterChatRoom(async () => false);
  assert.equal(u.chatRoomSearchQuery,"验收");
  assert.deepEqual(u.events,[]);
  await u.enterChatRoom(u.createChatRoom);
  assert.deepEqual(u.events,["clear","selected:r3","r3","close","focus"]);
  assert.equal(u.chatRoomRegistry.rooms.at(-1).id,"r3");
  assert.equal(u.activeChatRoomId,"r3");
  assert.equal(u.chatRoomSearchQuery,"");
  assert.equal(u.input.value,"");
  u.switchRoom("r1");
  assert.equal(u.input.value,"房间一");
});

test("删除成功后，下一间加载失败也先重置记录、收件人和权限，并明确告知哪一步失败", async () => {
  const u = fixture(), steps = [];
  u.accept = true;
  u.switchRoom("r2"); u.write("验收稿");
  u.switchRoom("r1"); u.write("讨论稿");
  u.chatHandoffs = [{id:"old"}];
  const get = u.requestJson;
  u.requestJson = async (url, options) => options?.method === "DELETE"
    ? {rooms:{rooms:[{id:"r2", name:"验收"}], active_room_id:"r2"}}
    : get(url,options);
  u.taskRenderFullAccessStatus = status => steps.push([status.room_id, status.loading]);
  u.refreshFullAccessStatus = () => steps.push(["权限", u.activeChatRoomId]);
  u.refreshChatRoomDiagnosticsPreferences = () => steps.push(["诊断", u.activeChatRoomId]);
  u.loadChatRoomMessages = async id => { steps.push(["读取",id]); throw Error("暂时离线"); };
  u.renderChatMessageEmptyState = (_,title) => steps.push(["状态",title]);
  assert.equal(await u.deleteSelectedChatRoom(), true);
  assert.deepEqual(u.events, ["clear","selected:r2"]);
  assert.deepEqual(steps, [["r2",true],["读取","r2"],["权限","r2"],["诊断","r2"],["状态","记录加载失败"]]);
  assert.equal(u.chatHandoffs.length,0);
  assert.equal(u.input.value,"验收稿");
  assert.match(u.notices.at(-1),/已删除「讨论」.*「验收」的记录加载失败.*暂时离线/);
});

test("删除最后一个房间后清空权限和任务，较早的房间列表不能把已删除的房间带回来", async () => {
  const u = fixture(), late = Promise.withResolvers(), get = u.requestJson;
  u.accept = true;
  u.write("最后一份草稿");
  u.requestJson = async (url,options) => {
    if (url === "/api/chat/rooms") return late.promise;
    if (options?.method === "DELETE") return {rooms:{rooms:[],active_room_id:null}};
    return get(url,options);
  };
  u.window.CoolzhuChatExperience.roomChanged = id => u.events.push("scope:"+id);
  u.taskRenderFullAccessStatus = status => u.events.push(status.room_id ? "有权限" : "未选择");
  u.refreshFusionTasks = id => u.events.push("tasks:"+id);
  const previous = u.loadChatRooms();
  assert.equal(await u.deleteSelectedChatRoom(),true);
  late.resolve({rooms:[{id:"r1", name:"讨论"}],active_room_id:"r1"});
  await previous;
  assert.equal(u.activeChatRoomId,null);
  assert.equal(u.chatRoomRegistry.rooms.length,0);
  assert.equal(u.input.readOnly,true);
  assert.equal(u.input.value,"");
  assert.deepEqual(u.events,["未选择","clear","selected:null","scope:null","todos","tasks:null"]);
});

test("删除确认期间切换工程，即使房间编号相同也不提交删除、不改新工程的草稿", async () => {
  for (const wholeRoom of [true,false]) {
    const u = fixture();
    u.write(wholeRoom ? "草稿" : "/clear"); u.attach("old");
    u.confirmConsoleAction = async () => {
      u.switchRoom("r1","工程二");
      u.write("新工程"); u.attach("new");
      return true;
    };
    if (wholeRoom) await u.deleteSelectedChatRoom();
    else await u.runSlashClear(u.input);
    assert.equal(u.calls.length,1);
    assert.equal(u.calls[0][0],"/api/chat/rooms/r1/impact");
    assert.equal(u.input.value,"新工程");
    assert.equal(u.pendingFileAttachments[0].id,"new");
    assert.equal(u.revoked.length,0);
    u.switchRoom("r1","工程一");
    assert.equal(u.pendingFileAttachments[0].id,"old");
  }
});

test("清空预览后收到新消息，冲突不能吞掉输入框和待发文件，重试重新读取影响范围", async () => {
  const u = fixture(), get = u.requestJson;
  u.write("/clear");u.attach("draft");u.accept = true;
  let revised = false;
  u.requestJson = async (url,options) => {
    const response = await get(url,options);
    if (url.endsWith("/impact") && revised) return {...response,affected_messages:3, clear_revision:"new"};
    if (options?.method === "DELETE" && !revised) {
      revised = true;
      throw Error("聊天室内容已有变化，请重新核对后再删除");
    }
    return response;
  };
  await u.runSlashClear(u.input);
  assert.match(u.notices.at(-1),/重新核对/);
  assert.equal(u.input.value,"/clear");
  assert.equal(u.pendingFileAttachments.length,1);
  assert.deepEqual(u.events,[]);
  await u.runSlashClear(u.input);
  assert.match(u.reviews.at(-1)[2][0],/3 条消息/);
  assert.equal(u.calls.at(-1)[0],"/api/chat/rooms/r1/messages?revision=new");
  assert.equal(u.input.value,"");
  assert.equal(u.pendingFileAttachments[0].id,"draft");
});

test("无聊天室时禁用附件、发送和听写，回到房间后仍尊重语音可用性和正在回复状态", () => {
  const u = fixture();
  const voice = {dataset:{unavailable:"听写服务不可用"}}, attach = {};
  u.actionButtons.set("composer-attach",attach);
  u.actionButtons.set("stt-dictate",voice);
  Object.assign(u,{isDictating:false,dictationTarget:null,sttSessionId:null});
  u.switchRoom(null);
  assert.deepEqual([u.send.disabled,attach.disabled,voice.disabled],[true,true,true]);
  assert.match(attach.title,/选择聊天室/);
  u.switchRoom("r2");
  assert.deepEqual([u.send.disabled,attach.disabled,voice.disabled],[false,false,true]);
  assert.equal(voice.title,"听写服务不可用");
  voice.dataset.unavailable = "";
  u.window.CoolzhuChatExperience.changingEnvironment = true;
  u.syncComposerRoomControls();
  assert.deepEqual([u.send.disabled,attach.disabled,voice.disabled],[true,true,true]);
  u.window.CoolzhuChatExperience.changingEnvironment = false;
  u.send.setAttribute("aria-busy","true");
  u.syncComposerRoomControls();
  assert.deepEqual([u.send.disabled,attach.disabled,voice.disabled],[true,false,false]);
  u.isDictating = true;
  u.switchRoom(null);
  assert.equal(voice.disabled,false,"正在听写时必须仍可停止");
});

test("新建按钮按服务端的房间上限同步，空出名额后可以再次新建", () => {
  const u = fixture(), add = { setAttribute(key, value){ this[key]=value; } };
  u.actionButtons.set("chat-room-new",add);
  vm.runInNewContext(sourceFor("updateRoomCreateButton"),u);
  u.chatRoomRegistry.max_rooms = 2;
  assert.equal(u.updateRoomCreateButton(),true);
  assert.equal(add.disabled,true);
  assert.match(add["aria-label"],/2 个聊天室的上限/);
  u.chatRoomRegistry.rooms.pop();
  assert.equal(u.updateRoomCreateButton(),false);
  assert.equal(add.disabled,false);
  assert.equal(add.title,"新建聊天室");
});

test("空白页按是否有房间和可用会话给出下一步，后台轮询不会替换已有按钮", async () => {
  const u = fixture();
  const element = () => ({
    children:[],dataset:{},setAttribute(){},addEventListener(name,handler){this[name]=handler;},
    append(...items){this.children.push(...items);},get childElementCount(){return this.children.length;},
  });
  let current;
  const list={querySelector:key=>key===".message"?null:current,append(node){current=node;node.remove=()=>{current=null;};}};
  const actions = () => current.children[1].children[2].children;
  u.document.createElement = element;
  u.wuxiaIconElement = element;
  u.enterChatRoom = action => u.events.push(action === u.createChatRoom ? "create" : "retry");
  u.openChatMemberPicker = () => u.events.push("pick");
  u.openModelSettings = () => { u.events.push("settings"); };
  u.window.CoolzhuWorkspacePanels = {navigate:what=>u.events.push(what)};
  vm.runInNewContext(sourceFor("renderChatMessageEmptyState"),u);
  u.switchRoom(null);
  u.renderChatMessageEmptyState(list);
  assert.equal(actions()[0].textContent,"新建聊天室");
  await actions()[0].click();
  u.switchRoom("r1");
  u.renderChatMessageEmptyState(list);
  assert.equal(actions()[0].textContent,"连接模型");
  await actions()[0].click();
  u.sendableTargets=()=>[{id:"a"}];
  u.renderChatMessageEmptyState(list);
  const member=actions()[0];
  u.renderChatMessageEmptyState(list);
  assert.equal(actions()[0],member);
  await member.click();
  await actions()[1].click();
  u.renderChatMessageEmptyState(list,"记录加载失败");
  await actions()[0].click();
  assert.deepEqual(u.events,["create","settings","pick","project","retry"]);
  assert.equal(u.calls.length,0);
});

test("切换房间或工程后，旧协作记录和任务请求的成功及失败都不覆盖当前列表", async () => {
  for (const sameRoom of [true,false]) for (const failed of [true,false]) {
    const u = fixture(), pending = Promise.withResolvers();
    Object.assign(u,{ URL, location:{origin:"http://localhost"}, fusionTaskItems:[], requestJson:()=>pending.promise,
      renderHandoffList(){u.events.push("旧数据");},taskRenderHandoffSummary(){} });
    vm.runInNewContext(["refreshChatCollaboration","refreshFusionTasks"].map(sourceFor).join("\n"),u);
    const loading = Promise.all([u.refreshChatCollaboration(),u.refreshFusionTasks()]);
    u.switchRoom(sameRoom?"r1":"r2",sameRoom?"工程二":"工程一");
    u.chatHandoffs=["新交接"]; u.fusionTaskItems=["新任务"];
    if (failed) pending.reject(Error("旧请求出错"));
    else pending.resolve({handoffs:["旧交接"],tasks:["旧任务"]});
    await loading;
    assert.deepEqual(u.events,[]);
    assert.deepEqual(u.chatHandoffs,["新交接"]);
    assert.deepEqual(u.fusionTaskItems,["新任务"]);
  }
});
