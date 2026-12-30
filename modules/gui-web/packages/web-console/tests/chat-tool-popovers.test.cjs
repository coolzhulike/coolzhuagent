const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
const chat = read("chat_experience.js"), app = read("app.js");
function section(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}

// 用可控的异步响应运行控制台实际的渲染、筛选和请求逻辑。
function fixture() {
  const fields = new Map(), requests = [], opened = [];
  const element = (textContent = "") => ({
    textContent, dataset:{}, children:[], value:"",
    setAttribute(key,value) { this[key] = value; },
    removeAttribute(key) { delete this[key]; },
    addEventListener(event,fn) { this[event] = fn; },
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
    focus() { document.activeElement = this; },
  });
  const qs = role => {
    if (!fields.has(role)) fields.set(role, element());
    return fields.get(role);
  };
  const filters = ["all","open","completed"].map(key => ({...element(), dataset:{todoFilter:key}}));
  const document = {
    body:element(), createElement:() => element(), addEventListener() {},
    querySelectorAll:selector => selector === "[data-todo-filter]" ? filters : [],
    querySelector(selector) {
      const key = selector.match(/data-role="([^"]+)"/)?.[1];
      if (key) return qs(key);
      if (selector.includes("code-graph-rebuild")) return qs("rebuild");
      return null;
    },
  };
  const ctx = {
    state:{}, fields, filters, requests, qs, document, opened, URL, AbortController, clearTimeout,
    window:{addEventListener(){}, setTimeout(){}, clearTimeout(){},
      CoolzhuWorkspacePanels:{navigate(target) { opened.push(target); }}},
    agentRegistry:{agents:[{id:"a", display_name:"会话甲"}]}, note:element,
    button:(label,click) => ({...element(label), click}),
    openViewTab(path, opts) { opened.push([path,opts.line]); },
    room:"r1", workspace:"w1",
    scopeSnapshot:() => ({room:ctx.room}), scopeMatches:s => s.room === ctx.room,
    projectRequestScope:() => ({id:ctx.workspace}), projectRequestScopeCurrent:s => s.id === ctx.workspace,
    requestJson(url,options) { return new Promise((resolve,reject) => requests.push({url,options,resolve,reject})); },
    actionButtons:new Map([["app-update-check",qs("check")]]),
    setBusy(button,busy) { button.disabled = busy; },
  };
  vm.runInNewContext([
    section(chat,"  let chatPopover = null;", "  function init()"),
    section(app,"let projectIndexJob = null;", "async function buildProjectSymbolIndex"),
    "let appUpdateRequestSerial = 0, appUpdateCheckInFlight = false, lastAppUpdateStatus = null;",
    section(app,"const APP_UPDATE_STATUS_LABELS =", "function moduleSelfcheckRowIcon"),
    "bindChatPopovers();",
  ].join("\n"), ctx);
  return ctx;
}
const todos = {sessions:[
  {session_id:"a", todos:[{content:"完成",status:"completed"},{content:"校验",status:"in_progress",priority:"high"}]},
  {session_id:"b", todos:[{content:"对照",status:"pending"}]},
]};

test("本聊待办按状态和会话筛选，进度徽标始终统计全房间", async () => {
  const c = fixture(), load = c.todosRefresh();
  c.requests[0].resolve(todos);
  await load;
  const list = c.qs("chat-todos-list");
  assert.deepEqual(c.filters.map(b=>b.textContent), ["全部 3","未完成 2","已完成 1"]);
  c.filters[1].click();
  assert.equal(list.children.length, 2);
  const items = list.children[0].children[1].children;
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].children.map(node=>node.textContent), ["进行中","校验","高优先级"]);
  c.filters[2].click();
  assert.equal(c.filters[2]["aria-pressed"], "true");
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].children[0].children[0].textContent, "会话甲");
  assert.equal(c.qs("chat-todos-badge").textContent.trim(), "1/3");
});

test("读取失败保留上次待办，切换聊天室后旧响应不可恢复旧列表", async () => {
  const c = fixture(), list = c.qs("chat-todos-list");
  let load = c.todosRefresh();
  c.requests[0].resolve(todos);
  await load;
  load = c.todosRefresh();
  c.requests[1].reject(new Error("离线"));
  await load;
  assert.equal(list.children.length, 2);
  assert.match(c.qs("chat-todos-status").textContent, /上次/);
  assert.equal(c.qs("chat-todos-retry").hidden, false);
  const slow = c.todosRefresh();
  c.room = "r2";
  c.resetRoomTodos();
  load = c.todosRefresh();
  c.requests[3].resolve({sessions:[]});
  await load;
  c.requests[2].resolve(todos);
  await slow;
  assert.equal(c.qs("chat-todos-badge").hidden, true);
  assert.match(list.children[0].textContent, /暂无待办/);
  assert.equal(c.qs("chat-todos-feedback").hidden, true);
});

test("图谱只使用最新搜索结果，点击符号传递行号，已切换工程时旧按钮无效", async () => {
  const c = fixture(), input = c.qs("code-graph-query"), list = c.qs("code-graph-results");
  input.value = "旧查询";
  const slow = c.graphQuery();
  input.value = "probe";
  const latest = c.graphQuery();
  assert.match(c.requests[1].url, /query\?q=probe&limit=12/);
  c.requests[1].resolve({hits:[{name:"probe",kind:"fn",path:"src/example.rs",line:3}],files:["probe.rs"]});
  await latest;
  c.requests[0].reject(new Error("旧请求失败"));
  await slow;
  assert.equal(list.children.length, 2);
  list.children[0].children[0].click();
  list.children[1].children[0].click();
  c.workspace = "w2";
  list.children[0].children[0].click();
  assert.deepEqual(c.opened, ["project",["src/example.rs",3],"project",["probe.rs",undefined]]);
});

test("工程文件及图谱共用进行中的索引请求，跨工程不复用", async () => {
  const c = fixture(), old = c.requestProjectSymbolIndex();
  assert.equal(c.requestProjectSymbolIndex(), old);
  c.workspace = "w2";
  const current = c.requestProjectSymbolIndex();
  assert.equal(c.requests.length, 2);
  assert.equal(JSON.parse(c.requests[1].options.body).full, false);
  c.requests[0].resolve({});
  await old;
  assert.equal(c.requestProjectSymbolIndex(), current);
  c.requests[1].resolve({});
  await current;
});

test("发送选项保存失败回滚并允许重试，异步完成不抢走搜索框焦点", async () => {
  const c = fixture(), inject = c.qs("code-graph-inject"), query = c.qs("code-graph-query");
  inject.focus();
  inject.checked = true;
  const save = c.graphUpdate("inject",true);
  assert.equal(inject.disabled, true);
  assert.equal(c.qs("rebuild").disabled, true);
  query.focus();
  c.requests[0].reject(new Error("写入失败"));
  await save;
  assert.equal(inject.checked, false);
  assert.equal(inject.disabled, false);
  assert.equal(c.document.activeElement, query);
  assert.match(c.qs("code-graph-status").textContent, /未保存/);
});

test("跳行以可编辑草稿为准，保留空行和中文，支持指定列及行号越界", () => {
  const editor = {value:"测试\n\nfunction probe() {}\n尾行",clientHeight:40,scrollLeft:30,
    focus(){},setSelectionRange(start,end) { this.range=[start,end]; }};
  const ctx = {document:{querySelector:()=>({querySelector:()=>editor})},
    getComputedStyle:()=>({paddingTop:"8px",lineHeight:"20px"}),captureLspPreviewPosition(){}};
  vm.runInNewContext(section(app,"function jumpToIdeLine(", "function flashIdeLine("),ctx);
  assert.equal(ctx.jumpToIdeLine(3),true);
  assert.deepEqual(editor.range,[4,4]);
  assert.equal(editor.scrollTop,38);
  assert.equal(editor.scrollLeft,0);
  ctx.jumpToIdeLine(3,{character:10});
  assert.deepEqual(editor.range,[13,13]);
  ctx.jumpToIdeLine(999,{character:99});
  assert.deepEqual(editor.range,[editor.value.length,editor.value.length]);
  assert.equal(ctx.jumpToIdeLine(0),false);
});

test("手动检查优先于旧状态，禁止重复提交，失败后隐藏过期发布链接", async () => {
  const c = fixture(), link = c.qs("app-update-release");
  const previous = c.refreshAppUpdateStatus(), check = c.refreshAppUpdateStatus({check:true});
  await c.refreshAppUpdateStatus({check:true});
  assert.equal(c.requests.length, 2);
  assert.equal(c.requests[1].options.method,"POST");
  assert.equal(c.qs("check").disabled,true);
  const result = {status:"update_available",latest_version:"2.0.0",release_url:"https://github.com/coolzhulike/coolzhuagent/releases/latest"};
  c.requests[1].resolve(result);
  await check;
  c.requests[0].resolve({status:"not_checked"});
  await previous;
  assert.equal(link.hidden,false);
  assert.equal(link.href,result.release_url);
  const retry = c.refreshAppUpdateStatus({check:true});
  assert.equal(link.hidden,true);
  c.requests[2].reject(new Error("请求超时"));
  await retry;
  assert.equal(c.qs("check").disabled,false);
  assert.equal(c.qs("app-update-state").dataset.updateStatus,"check_failed");
  assert.equal(link.href,undefined);
  c.renderAppUpdateStatus({...result,release_url:"https://example.org/releases"});
  assert.equal(link.hidden,true);
});
