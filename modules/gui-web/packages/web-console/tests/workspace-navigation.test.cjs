"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const panels = read("src/workspace_panels.js");
const app = read("src/app.js");

function node() {
  return {
    children: [], dataset: {}, events: {}, attrs: {}, style: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(key, value) { this.attrs[key] = value; },
    toggleAttribute(key, on) { this.attrs[key] = on; },
    addEventListener(type, callback) { this.events[type] = callback; },
  };
}

function navigation() {
  const scope = {workspace:"demo", room:"room1", session:"one"};
  const opened = [], frames = [];
  const back = node(), close = node(), closeText = node(), host = node(), schedules = node(), input = node();
  close.querySelector = () => closeText;
  host.contains = item => item.attached;
  let active = null, focus = null;
  input.focus = () => { focus = input; };
  const tabs = () => schedules.children[1].children;
  const panes = () => schedules.children.filter(item => item.dataset.taskPane);
  schedules.querySelector = sel => panes().find(pane => sel === `[data-task-pane="${pane.dataset.taskPane}"]`);
  const elements = {
    '[data-action="chat-tool-back"]':back, '[data-action="chat-tool-close"]':close,
    '[data-role="chat-tool-host-content"]':host, '[data-role="schedules-panel"]':schedules,
    '[data-role="message-input"]':input,
  };
  const document = {
    addEventListener() {},
    createElement() {
      const el = node();
      el.focus = () => { focus = el; };
      return el;
    },
    querySelector(sel) { return elements[sel] || schedules.querySelector(sel); },
    querySelectorAll(sel) { return sel === "[data-task-tab]" ? tabs() : panes(); },
  };
  const calls = [];
  const context = {
    window:{}, document, AbortController, DOMException, URLSearchParams,
    requestAnimationFrame:fn => frames.push(fn),
    fetch:async url => {
      calls.push(url);
      return {ok:true,json:async()=>({messages:[{created_at:1,content:"历史任务消息样例"}]})};
    },
  };
  vm.runInNewContext(panels, context);
  const api = context.window.CoolzhuWorkspacePanels;
  const leave = switching => api.beforeClose(active, {switching});
  api.init({
    scope:() => scope, active:() => active, defaultWidth:480,
    label:id => ({schedules:"任务",settings:"设置",project:"工程目录"}[id] || id),
    open(id) {
      if (active && active !== id) leave(true);
      active = id;
      opened.push(id);
      api.panelOpened();
    },
    close() { leave(false); active = null; },
    collapse() {}, refreshSchedules() { calls.push("schedules"); }, refreshGoals() { calls.push("goals"); },
  });
  const nav = schedules.children[1];
  nav.querySelectorAll = tabs;
  return {api, opened, calls, scope, host, back, close, closeText, nav, tabs:tabs(), schedules, panes:panes(), input, focused:() => focus,
    flush() { while (frames.length) frames.shift()(); }};
}

test("工具返回保留后台任务标签、焦点和有效的滚动位置，回到聊天清空路径", () => {
  const h = navigation();
  const {api, tabs} = h;
  api.navigate("schedules");
  assert.deepEqual(h.opened, ["schedules"]);
  h.nav.events.keydown({target:tabs[0], key:"ArrowRight", preventDefault() {}});
  assert.equal(h.focused(), tabs[1]);
  const scroll = {scrollTop:153, scrollLeft:5, attached:true};
  h.host.events.scroll({target:scroll});
  api.navigate("project");
  scroll.scrollTop = scroll.scrollLeft = 0;
  api.navigate("settings");
  assert.equal(h.back.attrs["aria-label"], "返回文件");
  api.back();
  assert.equal(h.back.attrs["aria-label"], "返回任务");
  api.back();
  h.flush();
  assert.equal(h.focused(), tabs[1]);
  assert.equal(tabs[1].attrs["aria-selected"], "true");
  assert.equal(tabs[0].tabIndex, -1);
  assert.equal(scroll.scrollTop, 153);
  assert.equal(scroll.scrollLeft, 5);
  assert.equal(h.back.hidden, true);
  api.navigate("chat");
  assert.equal(h.focused(), h.input);
  api.navigate("settings");
  assert.equal(h.back.hidden, true);
});

test("四个任务页签用方向键、首尾键切换，换页回到顶部并保持完整读屏名称", () => {
  const h=navigation();
  h.api.navigate("schedules");
  assert.deepEqual(h.tabs.map(tab=>tab.dataset.taskTab),["scheduled","background","goals","history"]);
  assert.equal(h.tabs[0].attrs["aria-label"],"定时任务");
  assert.equal(h.tabs[1].attrs["aria-label"],"后台任务");
  for(const [i,tab] of h.tabs.entries()) {
    assert.equal(tab.attrs["aria-controls"],h.panes[i].id);
    assert.equal(h.panes[i].attrs["aria-labelledby"],tab.id);
  }
  const move=(index,key)=>h.nav.events.keydown({target:h.tabs[index],key,preventDefault(){}});
  h.schedules.scrollTop=540;
  move(0,"End"); assert.equal(h.focused(),h.tabs[3]);assert.equal(h.schedules.scrollTop,0);
  move(3,"ArrowLeft");assert.equal(h.focused(),h.tabs[2]);
  assert.deepEqual(h.panes.map(pane=>pane.hidden),[true,true,false,true]);
  assert.deepEqual(h.calls,["schedules","goals"]);
  move(2,"Home");assert.equal(h.focused(),h.tabs[0]);
  move(0,"ArrowLeft");assert.equal(h.focused(),h.tabs[3]);
  assert.equal(h.tabs.filter(tab=>tab.tabIndex===0).length,1);
});

test("历史任务消息按需读取，工具返回保留类型，消息轨迹链接强制回到运行轨迹",async()=>{
  const h=navigation();
  h.api.navigate("schedules");
  assert.deepEqual(h.calls,["schedules"]);
  h.tabs[3].events.click();
  const [picker,trace,computer,messages]=h.panes[3].children;
  const select=picker.children[0];
  assert.equal(select.value,"trace");
  select.focus();select.value="messages";select.events.change();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.focused(),select);
  assert.deepEqual([trace.hidden,computer.hidden,messages.hidden],[true,true,false]);
  assert.equal(h.calls[1],"/api/chat/rooms/room-scheduled-tasks/messages?limit=100");
  assert.match(messages.children[0].children[0].textContent,/历史任务消息样例/);
  h.api.navigate("project");h.api.back();h.flush();
  assert.equal(select.value,"messages");
  assert.equal(h.calls.filter(url=>url.includes("room-scheduled-tasks")).length,2);
  await h.api.openTraceArchive("message-01");
  assert.equal(select.value,"trace");
  assert.equal(h.tabs[3].attrs["aria-selected"],"true");
  assert.deepEqual([trace.hidden,computer.hidden,messages.hidden],[false,true,true]);
});

test("切换聊天室丢弃旧的返回记录和延迟滚动，后台刷新不抢输入焦点", () => {
  const h = navigation();
  h.api.navigate("schedules");
  const saved = {scrollTop:150, scrollLeft:0, attached:true};
  h.host.events.scroll({target:saved});
  h.api.navigate("project");
  saved.scrollTop = 0;
  h.api.back();
  h.input.focus();
  h.scope.room = "room2";
  h.api.scopeChanged();
  h.flush();
  assert.equal(saved.scrollTop, 0);
  assert.equal(h.focused(), h.input);
  h.api.navigate("settings");
  assert.equal(h.back.hidden, false);
  h.scope.workspace = "other";
  h.api.scopeChanged();
  assert.equal(h.back.hidden, true);
});

test("收起浏览器和关闭页面语义分开，返回不会重新打开网页、预览或终端", () => {
  const h = navigation();
  h.api.navigate("browser");
  assert.equal(h.back.attrs["aria-label"], "收起浏览器");
  assert.equal(h.close.attrs["aria-label"], "关闭页面");
  assert.equal(h.closeText.hidden, false);
  h.api.navigate("preview");
  h.api.navigate("terminal");
  assert.equal(h.close.attrs["aria-label"], "收起终端面板");
  assert.equal(h.closeText.textContent, "收起");
  assert.equal(h.closeText.hidden, false);
  assert.match(h.close.title, /保留运行中的命令/);
  h.api.navigate("settings");
  assert.equal(h.back.hidden, true);
  assert.equal(h.closeText.hidden, true);
  h.api.back();
  assert.deepEqual(h.opened, ["browser", "preview", "terminal", "settings"]);
  assert.equal(h.focused(), h.input);
});

function files() {
  const calls = [], status = [], rendered = [];
  const menu = node(), target = node(), rename = node(), remove = node();
  const entries = [rename, remove];
  menu.querySelector = () => target;
  menu.querySelectorAll = () => entries;
  menu.hidePopover = () => { menu.hidden = true; };
  const document = {
    getElementById:() => menu,
    querySelectorAll:() => [{getAttribute:() => "project-entry-menu"}],
  };
  for (const button of entries) button.focus = () => { document.activeElement = button; };
  const ui = {
    window:node(), document, actionButtons:new Map(), projectWorkspaceGeneration:1, projectWorkspaceScope:"my-project",
    projectTreeRequestSerial:0, projectDiffRequestSerial:0, projectTreeRoot:null, selectedProjectPath:"", selectedProjectKind:"dir",
    ideWorkspaceStates:new Map(), ideState:{}, ideViewDiffMode:"view", ideDiffLeft:"", ideDiffRight:"",
    WORKBENCH_MOTION_STATES:{project:"project"}, setWorkbenchMotionState(){}, setBusy(){}, setText(){}, setChatWorkspacePath(){},
    renderIdeTabbar(){}, updateIdeSaveButton(){}, updateIdeModeToggleButton(){}, syncIdeDiffPathsUI(){}, syncProjectTreeSelection(){},
    ideSetOperationStatus:(...args) => status.push(args), updateProjectPreview:() => rendered.push("placeholder"),
    renderProjectApiTree(){}, renderIdeTabContent:tab => rendered.push(tab.kind),
    async requestJson(url) {
      calls.push(url);
      if (url.startsWith("/api/project/tree")) return {workspace:ui.projectWorkspaceScope, root:{name:"demo"}};
      if (url.startsWith("/api/project/diff-files")) return {diff:""};
      return {content:"同一文件\n第二行\n"};
    },
    renderProjectDiffView:(rows, meta) => rendered.push({rows, meta}), openIdeDiffTab(){},
  };
  for (const name of ["projectRequestScope","projectRequestScopeCurrent","initProjectActionMenus","loadProjectTree",
    "restoreIdeTabsOnInit","loadIdeDiffFiles","parseUnifiedDiffRows","diffAlignLines"]) {
    const start = app.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    const end = app.indexOf("\n}", start);
    assert.ok(start >= 0 && end > start, name);
    vm.runInNewContext(app.slice(start, end + 2), ui);
  }
  ui.initProjectActionMenus();
  return {ui, calls, status, rendered, menu, target, rename, remove};
}

test("文件菜单仅对当前选择生效，支持方向键并拦截打开后切换工程或选中项", () => {
  const {ui, menu, target, rename, remove, status} = files();
  const open = () => menu.events.beforetoggle({newState:"open"});
  const select = () => {
    let stopped = false;
    menu.events.click({target:{closest:() => remove}, stopPropagation() { stopped = true; }});
    return stopped;
  };
  open();
  assert.equal(rename.disabled, true);
  assert.equal(remove.disabled, true);
  assert.match(target.textContent, /请先/);
  ui.selectedProjectPath = "稿件/第一稿.txt";
  ui.selectedProjectKind = "file";
  open();
  assert.equal(target.textContent, ui.selectedProjectPath);
  assert.equal(rename.disabled, false);
  assert.equal(remove.disabled, false);
  rename.focus();
  menu.events.keydown({key:"ArrowDown", preventDefault(){}, stopPropagation(){}});
  assert.equal(ui.document.activeElement, remove);
  assert.equal(select(), false);
  open();
  ui.selectedProjectPath = "稿件/第二稿.txt";
  assert.equal(select(), true);
  open();
  ui.projectWorkspaceGeneration++;
  assert.equal(select(), true);
  assert.equal(status.length, 2);
});

test("恢复对比标签时选中正确路径，目录刷新、切换目录或加载失败都不覆盖当前内容", async () => {
  const {ui, rendered, status} = files();
  const tab = {id:"one", kind:"diff", path:"左边.txt", right:"右边.txt"};
  ui.ideWorkspaceStates.set(ui.projectWorkspaceScope, {activeTabId:tab.id, tabs:[tab]});
  ui.restoreIdeTabsOnInit();
  assert.equal(ui.selectedProjectPath, tab.path);
  assert.equal(ui.selectedProjectKind, "file");
  assert.equal(ui.ideDiffRight, tab.right);
  await ui.loadProjectTree();
  ui.selectedProjectPath = "";
  await ui.loadProjectTree();
  ui.requestJson = async () => { throw new Error("目录不可读"); };
  await ui.loadProjectTree();
  assert.deepEqual(rendered, ["diff"]);
  assert.equal(status.at(-1)[1], "error");
  ui.ideState.activeTabId = null;
  await ui.loadProjectTree();
  assert.deepEqual(rendered, ["diff","placeholder"]);
});

test("同文件对比只读一次，空差异显示两列正文并保留真实空行", async () => {
  const {ui, rendered, calls} = files();
  assert.equal(ui.parseUnifiedDiffRows("--- A\n+++ B\n").length, 0);
  assert.equal(ui.parseUnifiedDiffRows("@@ -1 +1 @@\n \n-old\n+new\n").length, 4);
  await ui.loadIdeDiffFiles("a.txt","a.txt");
  assert.equal(calls.length, 2);
  assert.match(rendered[0].meta, /内容一致/);
  assert.equal(rendered[0].rows.length, 3);
  assert.equal(rendered[0].rows[1].left, "第二行");
  assert.equal(rendered[0].rows[1].right, "第二行");
});

test("对比只拿到部分文件不能报全文一致，晚到的结果不能切回旧标签", async () => {
  const {ui, rendered} = files();
  ui.requestJson = async url => url.includes("diff-files") ? {diff:""} : {content:"前缀", next_offset:65536};
  await ui.loadIdeDiffFiles("前.txt","后.txt");
  assert.match(rendered[0].meta, /预览部分一致，内容已截断/);
  const late = ui.loadIdeDiffFiles("过期.txt","过期.txt");
  ui.projectDiffRequestSerial++;
  await late;
  assert.equal(rendered.length, 1);
});

test("文件工具栏把新建与选中项操作分组，保留保存、对比、搜索和索引", () => {
  const index = read("index.html");
  const toolbar = index.slice(index.indexOf('<div class="ide-toolbar">'), index.indexOf('<p class="ide-index-status"'));
  for (const [menu, actions] of [["create",["new-file","new-dir"]],["entry",["rename","delete"]]]) {
    assert.ok(toolbar.includes(`popovertarget="project-${menu}-menu"`));
    const content = toolbar.split(`id="project-${menu}-menu"`)[1].split("</div>")[0];
    for (const id of actions) assert.ok(content.includes(`data-action="project-${id}"`));
  }
  assert.match(toolbar, /project-save[\s\S]*project-mode-toggle/);
  assert.match(toolbar, /ide-search-row[\s\S]*ide-omni-search[\s\S]*project-symbol-index/);
});
