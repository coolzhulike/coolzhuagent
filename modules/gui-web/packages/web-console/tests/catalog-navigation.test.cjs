const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

function load(names, scope={}, file="app.js") {
  const js = fs.readFileSync(path.join(__dirname,"../src",file),"utf8");
  const functions = names.map(name=>{
    const pattern = new RegExp("^([ ]*)(?:async )?function "+name+"\\(", "m");
    const start = pattern.exec(js);
    assert.ok(start,name);
    const end = js.indexOf("\n"+start[1]+"}",start.index);
    return js.slice(start.index,end+2+start[1].length);
  });
  vm.runInNewContext(functions.join("\n"),scope);
  return scope;
}

test("固定工具忽略损坏记录和无效标识，允许全部取消固定", () => {
  const {restoreDockPins} = load(["restoreDockPins"],{},"workspace_panels.js");
  const available = new Set(["usage","clawbot","skills","plugin-market"]);
  const restore = raw => Array.from(restoreDockPins(raw,available));
  assert.deepEqual(restore(null),["usage","clawbot"]);
  assert.deepEqual(restore("[bad"),["usage","clawbot"]);
  assert.deepEqual(restore('["skills","settings","skills",null,"plugin-market"]'),["skills","plugin-market"]);
  assert.deepEqual(restore("[]"),[]);
});

test("分栏为聊天和输入操作留宽，拉宽恢复原上限，浮层不被分栏约束", () => {
  const layout = {panel:{clientWidth:960},rightSeparator:{
    dataset:{widthLimit:"760"},getAttribute:key=>key==="aria-valuemin"?"240":"504",
  }};
  let compact = false;
  const {visibleChatLayoutBounds,normalizeChatLayoutWidth} = load([
    "chatLayoutWidthBounds","visibleChatLayoutBounds","normalizeChatLayoutWidth",
  ], {chatLayoutIsCompact:()=>compact,CHAT_LAYOUT_DEFAULT_WIDTHS:{right:480}});
  const max = () => visibleChatLayoutBounds("right",layout).max;
  assert.equal(max(),504);
  assert.equal(normalizeChatLayoutWidth("right",760,layout),760);
  layout.panel.clientWidth = 1330;
  assert.equal(max(),760);
  layout.panel.clientWidth = 620;
  assert.equal(max(),240);
  compact = true;
  assert.equal(max(),760);
});

test("适用会话默认跟随单人发送对象，手动选择独立保留，切换工程或房间后重新核对", () => {
  const agents = [{id:"a"},{id:"b"},{id:"team",fusion:true},{id:"disabled",disabled:true}];
  const ui = load(["catalogSession"],{
    activeSessionId:"a",activeChatRoomId:"r1",chatMemberEntries:()=>agents,chatMemberName:m=>m.id,
    canSendToAgent:m=>!m.disabled, getSelectedAgentIds:()=>["b"],
    Option:function(label,value){ this.textContent=label; this.value=value; },
  });
  const select = {
    dataset:{},replaceChildren(...items){ this.options=items; },
    get selectedOptions(){ return this.options.filter(item=>item.value===this.value); },
  };
  const scope = {generation:1,workspace:"p"};
  const refresh = () => ui.catalogSession(select,scope);
  assert.equal(refresh(),"b");
  assert.deepEqual(select.options.map(item=>item.value),["","a","b"]);
  select.value = "a"; select.dataset.explicit = "true";
  assert.equal(refresh(),"a");
  assert.deepEqual(ui.getSelectedAgentIds(),["b"]);
  assert.equal(select.title,"a");
  ui.activeChatRoomId = "r2";
  assert.equal(refresh(),"b");
  select.value = "a"; select.dataset.explicit = "true";
  agents[0].disabled = true;
  assert.equal(refresh(),"");
  scope.generation++;
  assert.equal(refresh(),"b");
});

test("安装、启用和可调用分别核验，权限不足、连接器和未知状态不误报可用", () => {
  const {catalogEntries,catalogMatches,catalogEntryState} = load(["catalogEntries","catalogMatches","catalogEntryState"]);
  const shared = {installed:true,enabled:true,loaded_in_chat:true};
  const catalog = {
    plugins:[{...shared,id:"denied",name:"跳转"},{...shared,id:"ready",name:"检查",source:"本地 Docs"},
      {...shared,id:"off",name:"安装停用",enabled:false}],
    candidates:[{name:"检查",id:"other"},{name:"候选",id:"new"}],
  };
  const access = {plugins:{ready:2},restricted:["denied"]};
  const entries = catalogEntries(catalog,"plugin-market",access);
  assert.deepEqual(Array.from(entries,e=>e.item.id),["ready","denied","off","new"]);
  assert.match(entries[1].reason,/权限不足/);
  assert.equal(catalogMatches(entries[0],"ready"," DOCS "),true);
  assert.equal(catalogMatches(entries[1],"ready",""),false);
  assert.equal(catalogMatches(entries[2],"blocked",""),true);
  assert.equal(catalogMatches(entries[3],"installed",""),false);
  assert.equal(catalogEntryState(catalog.plugins[1],"plugin-market",null).ready,false);
  assert.equal(catalogEntryState({id:"opencode-zen@native",...shared},"plugin-market",access).connector,true);
  assert.equal(catalogEntryState({selected:true},"skills",{skill:true}).ready,true);
  assert.equal(catalogEntryState({selected:false},"skills",{skill:true}).ready,false);
  assert.match(catalogEntryState({selected:true},"skills",{skill:false}).reason,/工具设置/);
  assert.equal(catalogEntryState({selected:true},"skills",{skill:true,reason:"未授权"}).ready,false);
});

test("技能目录的工具设置直达对应开关，切换会话被取消时不聚焦其他会话", async () => {
  const focused = [];
  const editor = {sessionId:"a", async select(id) { if (id === "b") this.sessionId = id; }};
  const container = {querySelector(selector) {
    if (!selector.includes("enable-tools")) return null;
    return {closest:()=>null,matches:()=>false,scrollIntoView(){},focus:()=>focused.push(selector)};
  }};
  const {focusSessionTools} = load(["focusSessionTools"],{
    state:{modelSettings:editor},qs:()=>container,chatToolWindowId:"settings",
  },"chat_experience.js");
  await focusSessionTools("b","skills");
  assert.deepEqual(focused,['[data-ms="enable-tools"]']);
  await focusSessionTools("a","skills");
  assert.equal(focused.length,1);
});

test("目录变更锁定重复操作，携带预期工程，旧回执不刷新新的目录", async () => {
  for (const stale of [true,false]) {
    const requests = [], refreshes = [];
    const {quickCatalogMutation} = load(["quickCatalogMutation"],{
      requestJson:(path,opts)=>new Promise(resolve=>requests.push({path,opts,resolve})),
      refreshQuickCatalogWindow:(kind,options)=>refreshes.push({kind,options}),
      setBusy:(button,busy)=>{ button.disabled=busy; },
    });
    const controls = [{},{}];
    let current = true;
    const context = {current:()=>current,kind:"skills",status:{},workspaceId:"w",
      panel:{dataset:{},querySelectorAll:()=>controls}};
    const update = () => quickCatalogMutation(context,"skills/select",{session_id:"a",selected_id:"k",enabled:true},{});
    const pending = update();
    await update();
    assert.equal(requests.length,1);
    assert.ok(controls.every(item=>item.inert));
    assert.equal(requests[0].opts.method,"POST");
    assert.equal(requests[0].path,"/api/extension-market/skills/select");
    assert.deepEqual(JSON.parse(requests[0].opts.body),{session_id:"a",selected_id:"k",enabled:true,expected_workspace:"w"});
    current = !stale;
    requests[0].resolve({});
    await pending;
    assert.ok(controls.every(item=>!item.inert));
    assert.equal(refreshes.length,stale?0:1);
    if (!stale) assert.equal(refreshes[0].options.focusId,"k");
  }
});

test("社区目录按需读取，重复点击合并，离开面板或切工程后丢弃迟到的响应", async () => {
  const calls = [], listeners = new Map(), nodes = new Map();
  const node = key => {
    if (!nodes.has(key)) nodes.set(key,{
      hidden:false,value:"",children:[],addEventListener(){},
      replaceChildren(...children){ this.children=children; },append(item){ this.children.push(item); },
    });
    return nodes.get(key);
  };
  const host = {
    hidden:true,querySelector:node,closest:()=>({classList:{contains:()=>true}}),
  };
  const scope = {
    window:{addEventListener:(key,handler)=>listeners.set(key,handler)},
    document:{querySelector:q=>q.includes("dsh-market-root")?host:null,createElement:()=>({})},
    activeWorkspaceKey:"p1",Option:class {},AbortController,URLSearchParams,setTimeout,clearTimeout,
    requestJson:(url,{signal})=>new Promise(resolve=>calls.push({url,signal,resolve})),
  };
  const js = fs.readFileSync(path.join(__dirname,"../src/dsh_market.js"),"utf8");
  vm.runInNewContext(js,scope);
  const open = () => listeners.get("dsh-market-refresh")();
  const settle = () => new Promise(resolve=>setImmediate(resolve));
  const status = node('[data-role="dsh-market-status"]');
  const search = node('[data-role="dsh-market-search"]');
  open();
  assert.equal(calls.length,0);
  host.hidden = false;
  open(); open();
  assert.equal(calls.length,1);
  host.hidden = true;
  listeners.get("dsh-market-close-panel")();
  assert.equal(calls[0].signal.aborted,true);
  calls[0].resolve({total:42,items:[]});
  await settle();
  assert.doesNotMatch(status.textContent,/42 项/);
  host.hidden = false;
  search.value = "原工程筛选";
  open();
  assert.equal(calls.length,2);
  scope.activeWorkspaceKey = "p2";
  listeners.get("coolzhu-workspace-changed")();
  assert.equal(calls[1].signal.aborted,true);
  assert.equal(calls.length,3);
  assert.equal(search.value,"");
  calls[2].resolve({total:3,items:[]});
  calls[1].resolve({total:17,items:[]});
  await settle();
  assert.match(status.textContent,/找到 3 项/);
  open();
  assert.equal(calls.length,3);
});
