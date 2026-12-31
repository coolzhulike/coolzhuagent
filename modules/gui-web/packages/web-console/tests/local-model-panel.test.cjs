"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const html = source("index.html");
const app = source("src/app.js");
const panel = app.slice(app.indexOf("function localModelSummary("), app.indexOf("function renderToolsCatalog("));
const flush = () => new Promise(resolve => setImmediate(resolve));
const model = "D:\\模型\\示例 07.gguf";
const status = (mode = "off", file = model) => {
  const chat = mode === "chat" || mode === "mixed";
  const vision = mode === "vision" || mode === "mixed";
  return {
    workspace:"demo", model_path:file, model_path_exists:Boolean(file), active_mode:mode, outcome:"applied",
    concurrent_vision:false, memory:{model:"test-v2",endpoint:"http://localhost:8144",state:"available"},
    services:[
      { name:"coolzhu-model", port:8383, role:"chat", running:chat, managed:chat },
      { name:"UI-DETR", port:7860, role:"uidetr", running:vision, managed:vision },
      { name:"ShowUI", port:8000, role:"showui", running:vision, managed:vision },
    ],
  };
};

function element() {
  const classes = new Set();
  return {
    dataset:{}, listeners:{}, value:"", textContent:"", children:[],
    classList:{
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      contains:name => classes.has(name),
    },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    setAttribute(name, value) { this[name] = value; },
    replaceChildren(...nodes) { this.children = nodes; },
    append(...nodes) { this.children.push(...nodes); },
    focus() { this.focused = true; },
  };
}

function fixture(initial) {
  const host = element(), input = element(), events = element();
  const ui = Object.fromEntries([...html.matchAll(/data-lm="([^"]+)"/g)].map(([, key]) => [key, element()]));
  host.querySelectorAll = () => [];
  host.querySelector = selector => selector === '[data-role="local-model-path"]'
    ? input : ui[selector.match(/data-lm="([^"]+)"/)[1]];
  let scope = { workspace:"demo", generation:1 }, now = 0;
  const requests = [], prompts = [], replies = [initial];
  const context = {
    window:events, document:{ createElement:element }, bindings:new Map(), chatToolWindowId:"local-model",
    projectRequestScope:() => scope, projectRequestScopeCurrent:ticket => ticket === scope,
    Date:{ now:() => now }, delay:async ms => { now += ms; },
    confirmConsoleAction:async (...args) => { prompts.push(args); return false; },
    async requestJson(route, options) {
      requests.push({ route, body:options?.body && JSON.parse(options.body) });
      const result = replies.shift();
      if (result instanceof Error) throw result;
      return result;
    },
  };
  vm.runInNewContext(panel, context);
  const instance = context.createLocalModelsPanel(host);
  return {
    ui, input, context, requests, prompts, replies, refresh:instance.refresh,
    type(text) { input.value = text; input.listeners.input(); },
    async click(name) {
      assert.ok(!ui[name].disabled && !ui[name].hidden, name);
      ui[name].listeners.click();
      await flush();
    },
    switchWorkspace(workspace) {
      scope = { workspace, generation:scope.generation + 1 };
      events.listeners["coolzhu-project-scope-changed"]();
    },
  };
}

test("本地模型只有一个开关，设置和工具指向同一独立面板，打开前不请求服务", () => {
  assert.equal(html.match(/data-lm="toggle"/g).length, 1);
  assert.equal(html.match(/data-window-id="local-model"/g).length, 1);
  assert.match(html, /class="window-tab" data-window-target="local-model"/);
  assert.match(html, /class="panel-switcher settings-switcher"[\s\S]{0,900}?data-window-target="local-model"/);
  assert.match(html, /role="switch"[^>]*aria-label="coolzhu-model 服务开关"/);
  assert.equal(fixture(status()).requests.length, 0);
});

test("选择 GGUF 只预览，保存前不能启动，长目录下可核对文件名", async () => {
  const f = fixture(status("off", ""));
  await f.refresh();
  assert.ok(f.ui.toggle.disabled && f.ui.save.disabled);
  f.type("wrong.bin");
  assert.equal(f.input["aria-invalid"], "true");
  assert.ok(f.ui.save.disabled);
  f.replies.push({ ...status("off", ""), picked_path:model }, status(), status("chat"));
  await f.click("pick");
  assert.equal(f.requests[1].route, "/api/local-models/pick-model-file?preview=true");
  assert.equal(f.input.value, model);
  assert.equal(f.ui["file-name"].textContent, "示例 07.gguf");
  assert.ok(f.ui.toggle.disabled && !f.ui.save.disabled);
  await f.click("save");
  assert.deepEqual(f.requests[2], {route:"/api/local-models/model-path", body:{model_path:model, expected_workspace:"demo"}});
  assert.equal(f.ui.toggle["aria-checked"], "false");
  assert.equal(f.ui.endpoint.textContent, "http://127.0.0.1:8383/v1");
  await f.click("toggle");
  assert.deepEqual(f.requests[3].body, {mode:"chat", expected_workspace:"demo", expected_active_mode:"off", expected_managed:[], expected_concurrent_vision:false, expected_model_path:model});
  assert.equal(f.ui.toggle["aria-checked"], "true");
  assert.equal(f.ui.state.textContent, "运行中");
});

test("取消选择、刷新、保存失败均保留草稿，撤销恢复已保存的路径", async () => {
  const f = fixture(status());
  await f.refresh();
  f.type("/models/draft.GGUF");
  f.replies.push(status(), status(), new Error("文件不存在"));
  await f.click("pick");
  await f.refresh();
  await f.click("save");
  assert.match(f.ui.notice.textContent, /文件不存在/);
  assert.equal(f.input.value, "/models/draft.GGUF");
  assert.ok(f.ui.toggle.disabled);
  await f.click("undo");
  assert.equal(f.input.value, model);
  assert.ok(f.input.focused && !f.ui.toggle.disabled && f.ui.save.disabled);
});

test("停止文本需确认，排空被拒不改变开关、不轮询，单独停止不影响视觉", async () => {
  const f = fixture(status("mixed"));
  await f.refresh();
  assert.equal(f.ui.showui.disabled, false);
  await f.click("toggle");
  assert.equal(f.requests.length, 1);
  assert.deepEqual([...f.prompts[0][2]], ["coolzhu-model"]);
  f.context.confirmConsoleAction = async () => true;
  f.replies.push({ ...status("mixed"), outcome:"shutdown_incomplete", message:"尚有请求" }, status("vision"));
  await f.click("toggle");
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].body.mode, "stop-chat");
  assert.equal(f.ui.toggle["aria-checked"], "true");
  assert.equal(f.ui["report-text"].textContent, "尚有请求");
  assert.ok(f.ui.response.classList.contains("is-error"));
  await f.click("toggle");
  assert.equal(f.ui.toggle["aria-checked"], "false");
  assert.equal(f.ui["showui-label"].textContent, "停止服务");
  assert.equal(f.ui.uidetr["aria-checked"], "true");
});

test("外部服务只读，混合管理时只确认受托管的视觉实例", async () => {
  const state = status("mixed");
  state.services[0].managed = state.services[2].managed = false;
  const f = fixture(state);
  await f.refresh();
  assert.ok(f.ui.toggle.disabled && f.ui.showui.disabled);
  assert.equal(f.ui.state.textContent, "外部运行");
  await f.click("uidetr");
  assert.deepEqual([...f.prompts[0][2]], ["UI-DETR"]);
  f.context.confirmConsoleAction = async () => true;
  const next = status("vision");
  next.services[2].managed = false;
  next.services[1].managed = next.services[1].running = false;
  f.replies.push(next);
  await f.click("uidetr");
  assert.equal(f.requests[1].body.mode, "stop-uidetr");
  assert.ok(f.ui.toggle.disabled && f.ui.showui.disabled && f.ui.uidetr.disabled);
  assert.equal(f.requests.length, 2);
});

test("切换期间锁住重复提交，等待所选视觉服务通过模型验证", async () => {
  const f = fixture(status("chat"));
  await f.refresh();
  const partial = status("vision");
  partial.services[2].running = false;
  let proceed;
  f.context.confirmConsoleAction = async (...args) => { f.prompts.push(args); return true; };
  f.context.delay = () => new Promise(resolve => { proceed = resolve; });
  f.replies.push(partial, status("vision"));
  await f.click("showui");
  assert.deepEqual([...f.prompts[0][2]], ["coolzhu-model"]);
  assert.deepEqual(f.requests[1].body.expected_managed, ["coolzhu-model"]);
  assert.equal(f.requests[1].body.mode, "showui");
  assert.equal(f.requests[1].body.expected_concurrent_vision, false);
  assert.ok(f.ui.toggle.disabled && f.ui.showui.disabled && f.ui.uidetr.disabled && f.ui.refresh.disabled);
  assert.match(f.ui.notice.textContent, /等待/);
  await f.refresh();
  assert.equal(f.requests.length, 2);
  proceed();
  await flush();
  assert.match(f.ui.notice.textContent, /已完成/);
  assert.equal(f.ui.showui.disabled, false);
});

test("服务登记但未就绪时超时可停止，外部切换、不明结果和读取失败均不误报成功", async () => {
  const f = fixture(status());
  await f.refresh();
  const pending = status();
  pending.services[0].managed = true;
  f.replies.push(...Array(24).fill(pending));
  await f.click("toggle");
  assert.equal(f.ui.state.textContent, "未就绪");
  assert.match(f.ui.notice.textContent, /尚未确认/);
  assert.equal(f.ui["toggle-label"].textContent, "停止服务");
  assert.equal(f.replies.length, 0);
  f.context.confirmConsoleAction = async () => true;
  f.replies.push({ ...status(), outcome:"mode_changed", message:"请重新核对" }, new Error("离线"), status());
  await f.click("toggle");
  assert.equal(f.ui.notice.textContent, "请重新核对");
  assert.ok(f.ui.response.classList.contains("is-error"));
  await f.refresh();
  assert.equal(f.ui.state.textContent, "状态未知");
  assert.ok(f.ui.toggle.disabled && !f.ui.refresh.disabled);
  assert.equal(f.ui["memory-state"].textContent, "状态未知");
  await f.refresh();
  assert.equal(f.ui.toggle.disabled, false);
});

test("切换工程时丢弃旧草稿和迟到响应，未完成的确认不能操作新工程", async () => {
  const f = fixture(status("chat"));
  await f.refresh();
  let confirm, finish;
  f.context.confirmConsoleAction = () => new Promise(resolve => { confirm = resolve; });
  await f.click("toggle");
  f.type("draft.gguf");
  f.replies.push(new Promise(resolve => { finish = resolve; }), { ...status("off", ""), workspace:"other" });
  const old = f.refresh();
  f.switchWorkspace("other");
  await flush();
  confirm(true);
  finish(status("chat"));
  await old;
  await flush();
  assert.equal(f.requests.length, 3);
  assert.equal(f.input.value, "");
  assert.equal(f.ui.toggle["aria-checked"], "false");
  assert.ok(f.ui.toggle.disabled);
});

test("缺少定位文件时不停止聊天，记忆页显示实际地址和降级状态", async () => {
  const initial = status("chat");
  initial.services[2].issue = "缺少权重";
  const f = fixture(initial);
  await f.refresh();
  assert.equal(f.ui.showui.disabled, true);
  assert.equal(f.ui.uidetr.disabled, false);
  assert.equal(f.ui["showui-hint"].textContent,"缺少权重");
  assert.equal(f.ui["memory-endpoint"].textContent,"http://localhost:8144");
  assert.equal(f.ui["memory-model"].textContent,"test-v2");
  assert.equal(f.ui["memory-state"].textContent,"可用");
  assert.equal(f.requests.length, 1);
  f.replies.push({...initial, memory:{...initial.memory, state:"degraded",fallback:"hash:256"}});
  await f.refresh();
  assert.match(f.ui["memory-hint"].textContent,/hash:256/);
  assert.equal(f.ui.toggle["aria-checked"],"true");
});

test("互斥只确认受影响的实例，允许视觉并发时保留另一工具", async () => {
  const initial = status("vision");
  initial.services[1].running = initial.services[1].managed = false;
  const f = fixture(initial);
  await f.refresh();
  await f.click("uidetr");
  assert.deepEqual([...f.prompts[0][2]],["ShowUI"]);
  f.replies.push({...initial,concurrent_vision:true}, {...status("vision"),concurrent_vision:true});
  await f.refresh();
  await f.click("uidetr");
  assert.equal(f.prompts.length,1);
  assert.equal(f.requests.at(-1).body.mode,"uidetr");
  assert.equal(f.ui["showui-label"].textContent,"停止服务");
});
