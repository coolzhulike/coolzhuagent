const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const srcDir = path.join(__dirname, "..", "src");
const brandSrc = fs.readFileSync(path.join(srcDir, "brand_avatars.js"), "utf8");
const panelSrc = fs.readFileSync(path.join(srcDir, "execution_panel.js"), "utf8");

// 最小 DOM 桩：仅存 children/dataset/attributes，不做渲染。
class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this._text = "";
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent || "").join(""); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  focus() { this.focused = true; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
}
const walk = (el, fn) => { for (const child of el.children) { fn(child); walk(child, fn); } };
const findAll = (el, pred) => { const out = []; walk(el, (n) => { if (pred(n)) out.push(n); }); return out; };

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };

// executions：数组 → 每次 /api/executions 都返回该列表；{queue:[...]} → 每次消费一项，{defer:true} 保持挂起由测试手动 resolve。
function buildPanel({ executions }) {
  const listeners = {};
  const fetches = [];
  const queue = executions && executions.queue;
  const context = {
    console, AbortController, DOMException, queueMicrotask, encodeURIComponent, JSON, Date, Math,
    setInterval: () => 1, clearInterval: () => {},
    MutationObserver: class { observe() {} disconnect() {} },
    document: { hidden: false, createElement: (tag) => new El(tag) },
  };
  context.window = context;
  context.window.addEventListener = (type, cb) => { listeners[type] = cb; };
  context.window.removeEventListener = (type) => { delete listeners[type]; };
  let scope = { workspace: "w1", generation: 0 };
  context.fetch = (url, init = {}) => {
    const call = { url, init, ...deferred() };
    fetches.push(call);
    if (url === "/api/workspace") {
      const ws = scope.workspace;
      call.resolve({ ok: true, json: async () => ({ workspace: ws, workspace_id: `id-${ws}`, configuration_scope: "cfg" }) });
    } else if (url === "/api/executions") {
      const body = queue ? queue.shift() : { executions };
      if (!body.defer) call.resolve({ ok: true, json: async () => body });
    }
    return call.promise;
  };
  vm.runInNewContext(brandSrc, context, { filename: "brand_avatars.js" });
  vm.runInNewContext(panelSrc, context, { filename: "execution_panel.js" });
  const BA = context.CoolzhuBrandAvatars;
  const sessions = new Map();
  const sessionById = (id) => sessions.get(id) || null;
  const getAvatarCalls = [];
  const root = new El("div");
  const api = context.CoolzhuExecutionPanel.mount(root, {
    getScope: () => scope,
    // 与 app.js initializeChatRightRailTabs 相同的真实接线：按每张卡的 spec + 其所属会话的头像解析。
    getAvatar: (spec) => {
      getAvatarCalls.push(spec);
      return BA.url(BA.resolve({
        id: spec.session_id, avatar: sessionById(spec.session_id)?.avatar,
        provider: spec.provider, model: spec.model,
      }));
    },
  });
  return { api, root, fetches, sessions, getAvatarCalls, listeners,
    setScope: (workspace) => { scope = { workspace, generation: 0 }; },
    emitWorkspaceChanged: () => listeners["coolzhu-workspace-changed"](),
    list: () => root.children[3] };
}

const item = (id, spec, extra = {}) => ({
  status: "completed", elapsed_ms: 1500, input_tokens: 10, output_tokens: 20,
  spec: { id, source: "session_tool", deadline_ms: 0, room_id: "r1", source_id: "src", ...spec },
  ...extra,
});
const cardAvatars = (list) => findAll(list, (n) => n.tagName === "ARTICLE").map((card) => {
  const img = findAll(card, (n) => n.tagName === "IMG")[0];
  return img ? img.src : null;
});

test("历史执行卡片按各自spec模型与会话头像解析，活动会话切换不改旧卡", async () => {
  const { api, sessions, getAvatarCalls, fetches, list } = buildPanel({ executions: [
    item("exec-opus", { provider: "anthropic", model: "claude-opus-5-5-high", session_id: "s-opus", summary: "Claude旧执行" }),
    item("exec-swe", { provider: "devin", model: "swe-2-max", session_id: "s-devin", summary: "SWE旧执行" }),
    item("exec-unknown", { provider: "mystery", model: "alien-9-ultra", session_id: "s-gone", summary: "未知模型" }),
    item("exec-custom", { provider: "mystery", model: "custom-model", session_id: "s-custom", summary: "自定义头像" }),
  ] });
  sessions.set("s-opus", { id: "s-opus", avatar: "assets/avatars/wuxia-v3/feather-guard.png" });
  sessions.set("s-devin", { id: "s-devin", avatar: "assets/avatars/wuxia-v3/jade-strategist.png" });
  sessions.set("s-custom", { id: "s-custom", avatar: "custom-avatars/hero.png" });
  sessions.set("s-active", { id: "s-active", avatar: "assets/avatars/wuxia-v3/gold-commander.png", model: "glm-4.6" });
  await flush();
  const expected = [
    "./assets/avatars/brand-v1/claude.png",
    "./assets/avatars/brand-v1/generic.png",
    "./assets/avatars/brand-v1/generic.png",
    "./custom-avatars/hero.png",
  ];
  assert.deepEqual(cardAvatars(list()), expected);
  assert.deepEqual(getAvatarCalls.map((s) => s.session_id), ["s-opus", "s-devin", "s-gone", "s-custom"]);
  assert.deepEqual(getAvatarCalls.map((s) => s.model),
    ["claude-opus-5-5-high", "swe-2-max", "alien-9-ultra", "custom-model"]);
  // 活动会话切换为另一模型后强制刷新，旧卡仍按各自spec解析。
  sessions.set("s-active", { id: "s-active", avatar: null, model: "gpt-5" });
  await api.refresh();
  assert.deepEqual(cardAvatars(list()), expected);
  assert.deepEqual(fetches.map((c) => c.url), ["/api/workspace", "/api/executions", "/api/executions"]);
  api.dispose();
});

test("跨workspace迟到的旧响应不重绘当前卡片列表", async () => {
  const panel = buildPanel({ executions: { queue: [
    { defer: true },
    { executions: [item("exec-w2", { provider: "devin", model: "swe-2-max", session_id: "s-w2", summary: "w2执行" })] },
  ] } });
  await flush();
  const w1ExecutionsCall = panel.fetches.find((c) => c.url === "/api/executions");
  assert.equal(w1ExecutionsCall.init.headers["X-Coolzhu-Workspace-Id"], "id-w1");
  // 在途时切到w2：作废w1响应并重新拉取。
  panel.setScope("w2");
  panel.emitWorkspaceChanged();
  await flush();
  const w2ExecutionsCall = panel.fetches.filter((c) => c.url === "/api/executions")[1];
  assert.equal(w2ExecutionsCall.init.headers["X-Coolzhu-Workspace-Id"], "id-w2");
  // w1迟到响应不得污染：最终列表只有w2的一张卡。
  w1ExecutionsCall.resolve({ ok: true, json: async () => ({ executions: [
    item("exec-w1-a", { provider: "anthropic", model: "claude-opus-5-5-high", session_id: "s-w1" }),
    item("exec-w1-b", { provider: "devin", model: "swe-2-max", session_id: "s-w1" }),
  ] }) });
  await flush();
  const cards = findAll(panel.list(), (n) => n.tagName === "ARTICLE");
  assert.equal(cards.length, 1);
  assert.match(cards[0].textContent, /swe-2-max \/ s-w2/);
  assert.equal(cardAvatars(panel.list())[0], "./assets/avatars/brand-v1/generic.png");
  panel.api.dispose();
});

const action = (root, text) => findAll(root, el => el.tagName === "BUTTON" && el.textContent === text)[0];
const respond = (call, data) => call.resolve({ok:true,json:async()=>data});
test("执行列表无变化时保留卡片和按钮，状态变化才更新，无结果可一键清除筛选", async () => {
  const task=item("old",{source:"goal_phase",summary:"核对需求"},{status:"completed"});
  const panel=buildPanel({executions:[task,item("new",{source:"scheduled"})]});
  await flush();
  const initial=action(panel.list(),"详情与轨迹");
  await panel.api.refresh();
  assert.equal(action(panel.list(),"详情与轨迹"),initial);
  task.status="failed";task.error="样例错误";
  await panel.api.refresh();
  assert.match(panel.list().textContent,/样例错误/);
  const [source,state]=findAll(panel.root,el=>el.tagName==="SELECT");
  const clear=action(panel.root,"清除筛选");
  assert.equal(clear.hidden,true);
  source.value="goal_phase";state.value="completed";state.onchange();
  assert.match(panel.list().textContent,/没有符合筛选条件/);assert.equal(clear.hidden,false);
  clear.onclick();
  assert.equal(clear.hidden,true);assert.equal(source.value,"");assert.equal(state.value,"");
  assert.equal(source.focused,true);assert.equal(panel.list().children.length,2);
  state.value="failed";state.onchange();assert.equal(panel.list().children.length,1);
  panel.setScope("w2");panel.emitWorkspaceChanged();await flush();
  assert.equal(state.value,"");assert.equal(clear.hidden,true);assert.equal(panel.list().children.length,2);
  panel.api.dispose();
});

test("后台执行来源与状态可叠加，查看详情后返回原卡片且筛选不丢", async () => {
  const report = item("report/1", {source:"goal_phase",summary:"验收报告"}, {run_id:"run-1", result:"已整理"});
  const panel = buildPanel({executions:[
    report, item("other",{source:"scheduled"}), item("failed",{source:"goal_phase"},{status:"failed"}),
  ]});
  await flush();
  const [source,state] = findAll(panel.root,el=>el.tagName==="SELECT");
  source.value="goal_phase"; source.onchange();
  state.value="completed"; state.onchange();
  assert.equal(panel.list().children.length,1);
  assert.match(panel.list().textContent,/验收报告/);
  const show = action(panel.list(),"详情与轨迹");
  panel.root.scrollTop=160;
  show.onclick(); await flush();
  assert.equal(panel.fetches.at(-1).url,"/api/executions/report%2F1");
  respond(panel.fetches.at(-1),report); await flush();
  assert.equal(panel.list().hidden,true);
  assert.equal(panel.root.scrollTop,0);
  const detail=panel.root.children[4];
  assert.equal(action(detail,"返回执行列表").focused,true);
  assert.match(detail.textContent,/已整理/);
  const before=panel.fetches.length;
  await panel.api.refresh();
  assert.equal(panel.fetches.length,before);
  const trace=action(detail,"查看运行轨迹");
  const pending=trace.onclick();await flush();
  respond(panel.fetches.at(-1),{runs:[{run_id:"other",summary:"其他记录"},{run_id:"run-1",summary:"命中原执行"}]});
  await pending;
  assert.match(detail.textContent,/命中原执行/);assert.doesNotMatch(detail.textContent,/其他记录/);
  action(detail,"返回执行列表").onclick();
  assert.equal(panel.root.scrollTop,160);assert.equal(show.focused,true);
  await flush();
  assert.equal(source.value,"goal_phase");assert.equal(state.value,"completed");
  assert.equal(panel.list().children.length,1);
  assert.equal(detail.hidden,true);
  panel.api.dispose();
});

test("不同执行详情的响应倒序返回时只打开最后一项，切换工程立即收起详情", async () => {
  const first=item("one",{summary:"先打开"}), second=item("two",{summary:"后打开"});
  const panel=buildPanel({executions:[first,second]});await flush();
  const buttons = findAll(panel.list(),el=>el.textContent==="详情与轨迹"&&el.tagName==="BUTTON");
  buttons[0].onclick();buttons[1].onclick();await flush();
  respond(panel.fetches.find(c=>c.url==="/api/executions/two"),second);await flush();
  respond(panel.fetches.find(c=>c.url==="/api/executions/one"),first);await flush();
  const detail=panel.root.children[4];
  assert.match(detail.textContent,/后打开/);assert.doesNotMatch(detail.textContent,/先打开/);
  panel.setScope("w2");panel.emitWorkspaceChanged();await flush();
  assert.equal(detail.hidden,true);assert.equal(detail.children.length,0);
  assert.equal(panel.list().hidden,false);
  panel.api.dispose();
});

test("停止请求未回执时刷新仍禁止重复停止，失败后允许重试", async () => {
  const task=item("demo",{source:"scheduled"},{status:"running",can_cancel:true});
  const panel=buildPanel({executions:[task]});await flush();
  const stop=action(panel.list(),"停止执行");
  const pending=stop.onclick(); await flush();
  const request=panel.fetches.find(c=>c.url.endsWith("/cancel"));
  assert.equal(request.init.method,"POST");
  assert.equal(request.init.headers["X-Coolzhu-Workspace-Id"],"id-w1");
  await panel.api.refresh();
  const busy=action(panel.list(),"正在停止");
  assert.equal(busy.disabled,true);
  await busy.onclick(); await stop.onclick();await flush();
  assert.equal(panel.fetches.filter(c=>c.url.endsWith("/cancel")).length,1);
  request.reject(new Error("演示失败"));await pending;
  assert.match(panel.root.textContent,/演示失败/);
  const retry=action(panel.list(),"停止执行"); assert.equal(retry.disabled,false);
  const second=retry.onclick();await flush();respond(panel.fetches.at(-1),{});await second;
  task.status="cancel_requested";await panel.api.refresh();
  assert.equal(action(panel.list(),"正在停止").disabled,true);
  task.status="interrupted";task.can_cancel=false;await panel.api.refresh();
  assert.equal(action(panel.list(),"停止执行"),undefined);
  assert.match(panel.list().textContent,/已停止等待/);
  panel.api.dispose();
});
