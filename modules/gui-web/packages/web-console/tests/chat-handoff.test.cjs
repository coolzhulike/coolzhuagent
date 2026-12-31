// 只加载正式页面的消息操作，拦截请求，核对转交与普通回复各自的状态。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname,"../src/app.js"),"utf8");

function load(name) {
  const start = source.search(new RegExp("^(?:async )?function " + name + "\\(", "m"));
  assert.notEqual(start,-1,name);
  return source.slice(start,source.indexOf("\n}",start)+2);
}

function harness() {
  const messages = [], sent = [], notice = [];
  const control = (name,value) => ({value, focus() { ui.focus = name; }});
  const target = control("target","b"), intent = control("intent","  请跟进检查  ");
  const status = control("status"), input = control("input","保留未发送的内容");
  const controls = [target,intent,{},{}];
  const fields = {
    '[data-role="handoff-target"]':target, '[data-role="handoff-intent"]':intent,
    '[data-role="handoff-form-status"]':status, '[data-handoff-confirm]':{},
  };
  const modal = {isConnected:true,querySelector:key=>fields[key],querySelectorAll:()=>controls};
  const members = ["a","b","c","d"].map(session_id=>({session_id,available:session_id!=="d"}));
  const ui = {
    focus:null, selectedMessageIds:new Set(["m2","m5"]), activeChatRoomId:"r 1", activeSessionId:"a",
    projectWorkspaceScope:"p1",projectWorkspaceGeneration:4,chatRoomSwitchSerial:1,
    chatRoster:{room_id:"r 1",members}, handoffDrawerOpen:false, actionButtons:new Map(),
    getSelectedAgentIds:()=>["c"],document:{querySelector:()=>input}, refreshChatCollaboration:async()=>{},
    requestJson(url,options) {
      return new Promise((resolve,reject) => sent.push({url,method:options.method,body:JSON.parse(options.body),resolve,reject}));
    },
    setBusy(button,busy) { if (button) button.disabled = busy; },
    closeTaskChainModal() { modal.isConnected = false; },
    composerNotice:text=>notice.push(text), upsertMessage:item=>messages.push(item),
    setChatRightRailTab:tab=>{ui.tab=tab;}, updateReferenceSelection() {},
  };
  const names = ["projectRequestScope","projectRequestScopeCurrent","handoffContext","availableHandoffTargets",
    "preferredHandoffTarget","submitManualHandoffFromModal","onComposerReferenceClick"];
  vm.runInNewContext(names.map(load).join("\n"),ui);
  modal.handoffContext = ui.handoffContext();
  const submit = () => ui.submitManualHandoffFromModal(modal,members);
  const click = action => ui.onComposerReferenceClick({target:{closest:()=>({hasAttribute:id=>id==="data-reference-"+action})}});
  return {ui,modal,controls,messages,sent,submit,notice,target,intent,status,input,click};
}

const delivered = {handoff:{status:"delivered"},inbound_message:{id:"inbound",room_id:"r 1"}};

test("引用回复仅回到输入框，取消选择不动草稿及收件人", () => {
  const h = harness();
  h.click("reply");
  assert.equal(h.ui.focus,"input");
  assert.deepEqual([...h.ui.selectedMessageIds],["m2","m5"]);
  h.click("clear");
  assert.equal(h.ui.selectedMessageIds.size,0);
  assert.equal(h.input.value,"保留未发送的内容");
  assert.deepEqual(h.ui.getSelectedAgentIds(),["c"]);
  assert.equal(h.sent.length,0);
});

test("只能转交到其他可用会话，提交中禁止重复，回执到达才取消原选择", async () => {
  const h = harness();
  assert.deepEqual(Array.from(h.ui.availableHandoffTargets(),m=>m.session_id),["b","c"]);
  assert.equal(h.ui.preferredHandoffTarget().session_id,"c");
  const pending = h.submit();
  await h.submit();
  assert.ok(h.controls.every(field=>field.disabled));
  assert.equal(h.sent.length,1);
  const request = h.sent[0];
  assert.equal(request.url,"/api/chat/rooms/r%201/handoffs/manual");
  assert.equal(request.method,"POST");
  assert.deepEqual(request.body,{from_agent_id:"a",to:"b",intent:"请跟进检查",attach:"message_ids",attach_message_ids:["m2","m5"]});
  assert.equal(h.ui.selectedMessageIds.size,2);
  request.resolve(delivered);
  await pending;
  assert.equal(h.modal.isConnected,false);
  assert.equal(h.ui.tab,"tasks");
  assert.deepEqual(h.messages,[delivered.inbound_message]);
  assert.equal(h.ui.focus,"input");
  assert.equal(h.ui.selectedMessageIds.size,0);
  assert.equal(h.input.value,"保留未发送的内容");
  assert.deepEqual(h.ui.getSelectedAgentIds(),["c"]);
});

test("目标失效、空意图、同数量换消息、工程或聊天室往返都中止转交", async () => {
  for (const invalidate of [
    h=>{h.target.value="a";},h=>{h.target.value="d";},h=>{h.intent.value="  ";},
    h=>{h.ui.selectedMessageIds.delete("m5"); h.ui.selectedMessageIds.add("m6");},
    h=>h.ui.projectWorkspaceGeneration++,h=>h.ui.chatRoomSwitchSerial++,
    h=>{h.ui.chatRoster.room_id="r2";},h=>{h.ui.activeSessionId="c";},
  ]) {
    const h = harness();
    invalidate(h);
    await h.submit();
    assert.equal(h.sent.length,0);
    assert.ok(h.status.textContent);
  }
});

test("拒绝、网络失败、只有一半回执时保留选择和说明，允许修改后重试", async () => {
  const h = harness();
  for (const [response,pattern] of [
    [{handoff:{rejected_reason:"对方不可用"}},/对方不可用/],
    [new Error("连接中断"),/连接中断/],
    [{handoff:{status:"delivered"}},/回执/],
    [{inbound_message:delivered.inbound_message},/回执/],
  ]) {
    const pending = h.submit();
    const req = h.sent.at(-1);
    if (response instanceof Error) req.reject(response);
    else req.resolve(response);
    await pending;
    assert.match(h.status.textContent,pattern);
    assert.equal(h.ui.focus,"target");
    assert.equal(h.modal.isConnected,true);
    assert.ok(h.controls.every(field=>!field.disabled));
    assert.equal(h.ui.selectedMessageIds.size,2);
    assert.equal(h.messages.length,0);
    assert.equal(h.intent.value.trim(),"请跟进检查");
  }
});

test("送达回执迟到时不污染新房间，也不清空后续新选的消息", async () => {
  for (const changeRoom of [true,false]) {
    const h = harness();
    const pending = h.submit();
    if (changeRoom) h.ui.chatRoomSwitchSerial++;
    h.ui.selectedMessageIds = new Set(["m7"]);
    h.sent[0].resolve(delivered);
    await pending;
    assert.deepEqual([...h.ui.selectedMessageIds],["m7"]);
    assert.equal(h.messages.length,changeRoom ? 0 : 1);
    assert.equal(h.ui.handoffDrawerOpen,!changeRoom);
  }
});
