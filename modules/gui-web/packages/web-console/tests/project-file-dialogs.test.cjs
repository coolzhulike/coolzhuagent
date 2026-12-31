"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const app = read("src/app.js").replaceAll("\r\n", "\n");
const html = read("index.html");

function load(ui, ...names) {
  for (const name of names) {
    const start = app.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    const end = app.indexOf("\n}\n", start);
    assert.ok(start >= 0 && end > start, name);
    vm.runInNewContext(app.slice(start, end + 2), ui);
  }
}

function file(p, dirty = false) {
  return {
    id:p, kind:"view", path:p, right:"", workspaceScope:"demo", dirty, title:p.split("/").pop(),
    payload:{content:dirty ? "草稿" : "原文", savedContent:"原文", editable:true, revision:"v1", meta:p + " · 6 B"},
  };
}

function project(tabs = []) {
  const calls = [], renders = [], trees = [];
  const ui = {
    calls, renders, trees, projectWorkspaceScope:"demo", projectWorkspaceGeneration:1,
    projectTreeRoot:{relative_path:""}, expandedProjectPaths:new Set(),
    ideState:{tabs, activeTabId:tabs[0]?.id || null}, ideDiffLeft:"", ideDiffRight:"",
    selectedProjectPath:tabs[0]?.path || "", selectedProjectKind:"file",
    projectFileSaveSerial:0, projectFileOpenSerial:0, projectLineWindowSerial:0, projectDiffRequestSerial:0,
    actionButtons:new Map(), setBusy(){}, updateIdeSaveButton(){}, renderIdeTabbar(){}, syncProjectTreeSelection(){},
    persistIdeTabsForScope(){}, persistIdeTabs(){}, syncIdeDiffPathsUI(){}, updateLspPreviewForFile(){},
    loadProjectTree:p => trees.push(p), renderIdeTabContent:tab => renders.push(tab.path),
    syntaxLangForPath:p => p.split(".").pop(), ideSetOperationStatus:message => { ui.status = message; },
    activateIdeTab:id => { ui.ideState.activeTabId = id; },
    reviewProjectFile:async options => { ui.review = options; return null; },
    requestJson:async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({url, method:init.method, ...body});
      return {path:ui.serverPath || body.path, revision:"v2"};
    },
  };
  load(ui, "projectRequestScope", "projectRequestScopeCurrent", "projectParentPath", "activeIdeViewTab",
    "ideBaseName", "ideTabTitleOf", "ideTabKey", "findIdeTabByKind", "projectEntryNameError",
    "projectPathIncludes", "selectedProjectTarget", "currentProjectParentPath", "createProjectEntry",
    "renameSelectedProjectEntry", "deleteSelectedProjectEntry", "saveActiveIdeFile", "closeIdeTab");
  return ui;
}

test("名称校验允许中文、空格和点文件，拦截路径、保留设备名和无效末尾", () => {
  const {projectEntryNameError:check} = project();
  for (const name of ["会议 09.md", ".env", "conifer", "COM10.txt", "a.b.c"]) assert.equal(check(name), "");
  for (const name of ["", " ", ".", "..", "...", "../x", "a\\x", "c:x", "a?b", "有空格 ", "x.",
    "CON", "nul.log", "AuX.txt", "COM9.bat", "lpt1", "a\0b"]) assert.ok(check(name), name);
});

test("双击进入子目录后新建留在当前层级，选中文件后新建使用同级目录", async () => {
  const ui = project();
  ui.projectTreeRoot.relative_path = "src";
  ui.selectedProjectKind = "dir";
  ui.serverPath = "src/组件";
  ui.reviewProjectFile = options => options.submit({name:"组件"});
  await ui.createProjectEntry("dir");
  assert.deepEqual(ui.calls, [{url:"/api/project/entry", method:"POST", expected_workspace:"demo",
    parent_path:"src", name:"组件", kind:"dir"}]);
  assert.deepEqual(ui.trees, ["src"]);
  assert.equal(ui.currentProjectParentPath(), "src/组件");
  ui.selectedProjectKind = "file";
  ui.selectedProjectPath = "src/组件/index.js";
  assert.equal(ui.currentProjectParentPath(), "src/组件");
});

test("对话框打开后切换工程、改变选中项、改变草稿时不提交过期操作", async () => {
  for (const [open, change] of [
    [ui => ui.createProjectEntry("file"), ui => ui.projectWorkspaceGeneration++],
    [ui => ui.renameSelectedProjectEntry(), ui => { ui.selectedProjectPath = "别的文件"; }],
    [ui => ui.deleteSelectedProjectEntry(), ui => { ui.ideState.tabs[0].payload.content += "新输入"; }],
    [ui => ui.deleteSelectedProjectEntry(), ui => { ui.ideState.tabs[0].saving = true; }],
  ]) {
    const ui = project([file("稿件.md", true)]);
    await open(ui);
    change(ui);
    assert.throws(() => ui.review.submit({name:"新稿件.md"}), /变化|正在保存/);
    assert.equal(ui.calls.length, 0);
  }
});

test("取消改名不发保存请求，确认改名只改路径，保留原文、草稿和版本", async () => {
  const draft = file("src/a.txt", true);
  const ui = project([draft]);
  await ui.renameSelectedProjectEntry();
  assert.match(ui.review.hint, /保留未保存/);
  assert.deepEqual(ui.calls, []);
  ui.serverPath = "src/b.md";
  ui.reviewProjectFile = options => options.submit({name:"b.md"});
  await ui.renameSelectedProjectEntry();
  assert.deepEqual(ui.calls, [{url:"/api/project/entry", method:"PATCH", expected_workspace:"demo",
    path:"src/a.txt", new_name:"b.md", revision:"v1"}]);
  assert.equal(draft.dirty, true);
  assert.equal(draft.payload.content, "草稿");
  assert.equal(draft.payload.savedContent, "原文");
  assert.equal(draft.payload.meta, "src/b.md · 6 B");
  assert.equal(draft.payload.lang, "md");
  assert.deepEqual(ui.renders, ["src/b.md"]);
  await ui.saveActiveIdeFile();
  assert.equal(ui.calls[1].path, "src/b.md");
  assert.equal(ui.calls[1].content, "草稿");
  assert.equal(draft.dirty, false);
});

test("目录改名同步展开状态、编辑器和对比右侧，近似前缀与其他工程不变", async () => {
  const draft = file("src/data/file.js", true);
  const diff = {...file("ref.js"), kind:"diff", right:draft.path, payload:{rows:[],meta:"对比：ref.js ↔ src/data/file.js · 内容一致"}};
  const other = {...file("src/file.js"), workspaceScope:"other"};
  const ui = project([draft, diff, file("src2/abc.txt"), other]);
  ui.selectedProjectPath = ui.projectTreeRoot.relative_path = "src";
  ui.selectedProjectKind = "dir";
  ui.expandedProjectPaths = new Set(["src", "src/data", "src2"]);
  ui.ideDiffRight = draft.path;
  ui.serverPath = "源码";
  ui.reviewProjectFile = options => options.submit({name:"源码"});
  await ui.renameSelectedProjectEntry();
  assert.deepEqual(ui.trees, ["源码"]);
  assert.deepEqual(ui.renders, ["源码/data/file.js"]);
  assert.equal(diff.right, ui.ideDiffRight);
  assert.equal(diff.payload.meta, "对比：ref.js ↔ 源码/data/file.js · 内容一致");
  assert.deepEqual(ui.expandedProjectPaths, new Set(["源码", "源码/data", "src2"]));
  assert.deepEqual(ui.ideState.tabs.map(x => x.path), ["源码/data/file.js", "ref.js", "src2/abc.txt", "src/file.js"]);
});

test("删除范围包括对比右侧和草稿，保留无关的当前标签和同名前缀目录", async () => {
  const keep = file("src2/file.md"), draft = file("src/file.md", true);
  const diff = {...file("ref.md"),kind:"diff",right:draft.path};
  const ui = project([file("first"), keep, draft, diff]);
  ui.ideState.activeTabId = keep.id;
  ui.selectedProjectPath = "src";
  ui.selectedProjectKind = "dir";
  await ui.deleteSelectedProjectEntry();
  assert.deepEqual(ui.review.affected, [draft, diff]);
  assert.deepEqual(ui.calls, []);
  ui.reviewProjectFile = options => options.submit({});
  await ui.deleteSelectedProjectEntry();
  assert.deepEqual(ui.calls, [{url:"/api/project/entry",method:"DELETE",expected_workspace:"demo",path:"src",
    revision:null, recursive:true,confirm:true}]);
  assert.deepEqual(ui.ideState.tabs.map(x => x.path), ["first", keep.path]);
  assert.equal(ui.ideState.activeTabId, keep.id);
});

test("关闭后台草稿支持取消、明确放弃、保存并关闭，始终保留前台文件", async () => {
  for (const action of ["取消", "放弃", "保存"]) {
    const front = file("front", true), back = file("back", true);
    const ui = project([front, back]);
    ui.reviewProjectFile = options => action === "取消" ? null : options.submit({discard:action === "放弃"});
    await ui.closeIdeTab(back.id);
    assert.equal(ui.ideState.activeTabId, front.id);
    assert.equal(front.dirty, true);
    assert.equal(ui.ideState.tabs.includes(back), action === "取消");
    assert.deepEqual(ui.calls.map(call => call.path), action === "保存" ? ["back"] : []);
  }
});

test("保存失败或提交期间出现新输入时不关闭文件", async () => {
  for (const conflict of [true, false]) {
    const tab = file("a", true);
    const ui = project([tab]);
    ui.reviewProjectFile = options => options.submit({});
    ui.requestJson = async () => {
      if (conflict) throw Object.assign(new Error("保存冲突"), {status:409});
      tab.payload.content += "继续输入";
      return {revision:"v2"};
    };
    await assert.rejects(ui.closeIdeTab(tab.id), /保存冲突|仍有未保存/);
    assert.equal(tab.dirty, true);
    assert.equal(tab.saving, false);
    assert.ok(ui.ideState.tabs.includes(tab));
  }
});

test("放弃并关闭当前草稿后状态栏切到相邻文件，关闭最后一个标签清空预览状态", async () => {
  const ui = project([file("first.md", true), file("next.md")]);
  Object.assign(ui, {
    window:{dispatchEvent(){}}, CustomEvent:class {}, updateIdeModeToggleButton(){}, updateProjectPreview(){},
    setIdeActiveTab:id => { ui.ideState.activeTabId = id; },
    reviewProjectFile:options => options.submit({discard:true}),
  });
  load(ui, "activateIdeTab");
  await ui.closeIdeTab("first.md");
  assert.equal(ui.status, "可编辑：next.md");
  assert.deepEqual(ui.renders, ["next.md"]);
  await ui.closeIdeTab("next.md");
  assert.equal(ui.ideState.activeTabId, null);
  assert.equal(ui.status, "已关闭：next.md");
});

test("冲突后重新加载出错，或加载中又编辑，不覆盖原草稿", async () => {
  for (const failure of ["断线", "二进制", "继续输入"]) {
    const tab = file("a", true);
    const ui = project([tab]);
    load(ui, "openProjectFile");
    ui.formatFileSize = () => "6 B";
    ui.requestJson = async route => {
      if (failure === "断线") throw new Error("断线");
      if (route.includes("/meta?")) return {previewable:failure !== "二进制",editable:true,file_size:6};
      tab.payload.content += "继续输入";
      return {content:"磁盘原文"};
    };
    assert.equal(await ui.openProjectFile("a", {forceReload:true}), null);
    assert.equal(tab.dirty, true);
    assert.equal(tab.payload.content, failure === "继续输入" ? "草稿继续输入" : "草稿");
  }
});

test("标签超限只回收无更改的后台文件，不丢失任何草稿或刚打开的标签", () => {
  const ui = project([file("a",true), file("b",true), file("c"), file("new")]);
  load(ui, "evictOldestInactiveIdeTab");
  ui.IDE_TAB_MAX = 3;
  assert.ok(ui.evictOldestInactiveIdeTab());
  assert.deepEqual(ui.ideState.tabs.map(tab => tab.id), ["a","b","new"]);
  ui.ideState.tabs.splice(2,0,file("d",true));
  assert.equal(ui.evictOldestInactiveIdeTab(), false);
  assert.deepEqual(ui.ideState.tabs.map(tab => tab.id), ["a","b","d","new"]);
});

test("窄栏收缩时显示活动标签的关闭键，向左滚动时避让目录键", () => {
  const ui = project();
  load(ui,"revealIdeTab");
  const bar = {clientWidth:204,scrollLeft:0,querySelector:() => ({offsetWidth:44}),getBoundingClientRect:() => ({left:200})};
  const tab = {offsetWidth:140,getBoundingClientRect:() => ({left:550 - bar.scrollLeft})};
  ui.revealIdeTab(bar, tab);
  assert.equal(tab.getBoundingClientRect().left + tab.offsetWidth, 400);
  const first = {offsetWidth:90,getBoundingClientRect:() => ({left:248 - bar.scrollLeft})};
  ui.revealIdeTab(bar, first);
  assert.equal(bar.scrollLeft, 0);
});

test("工程对话框使用独立的取消、放弃和提交键，标签切换与关闭均可键盘操作", () => {
  const template = html.split('<template id="project-file-review">')[1].split("</template>")[0];
  assert.match(template, /aria-labelledby="project-file-title"/);
  assert.match(template, /type="button" value="cancel" autofocus/);
  assert.match(template, /type="button" value="discard" hidden/);
  assert.match(template, /type="submit" value="accept"/);
  assert.match(template, /role="alert"/);
  const tabs = app.slice(app.indexOf("function renderIdeTabbar()"), app.indexOf("function setIdeActiveTab("));
  for (const part of ["label", "close"]) assert.ok(tabs.includes(`const ${part} = document.createElement("button")`));
  assert.ok(tabs.includes('close.setAttribute("aria-label", close.title)'));
  assert.ok(tabs.includes('close.append(wuxiaIconElement("stop", "wuxia-icon-only"))'));
  assert.ok(tabs.includes('close.addEventListener("click", () => void closeIdeTab(tab.id))'));
});

// 只替身化对话框所需的 DOM。事件监听、提交锁、键盘处理和结果均运行正式代码。
function reviewWindow() {
  const ui = project();
  const elements = new Map();
  const element = () => ({
    classList:{toggle(){}}, events:{}, isConnected:false,
    addEventListener(type, handler) { this.events[type] = handler; },
    querySelector, querySelectorAll:() => [source, target], append(){}, scrollIntoView(){},
    setAttribute(key, value) { this[key] = value; },
    focus() { ui.focus = this; },
    setSelectionRange(a, b) { this.selection = [a,b]; },
    showModal() { this.isConnected = true; },
    close() {}, remove() { this.isConnected = false; },
  });
  function querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, element());
    return elements.get(selector);
  }
  const dialog = element(), source = element(), target = element();
  const preview = element(), checkbox = element();
  target.querySelector = () => preview;
  querySelector(".project-file-discard").querySelector = sel => sel === "input" ? checkbox : querySelector(sel);
  ui.document = {body:element(), querySelector:() => null, createElement:element,
    getElementById:() => ({content:{firstElementChild:{cloneNode:() => dialog}}})};
  load(ui, "reviewProjectFile");
  const input = querySelector("input"), accept = querySelector('[value="accept"]');
  const submit = () => querySelector("form").events.submit({preventDefault(){}});
  return {ui, dialog, preview, input, checkbox, accept, submit, error:querySelector('[role="alert"]')};
}

test("改名选中主文件名，冲突保留输入并允许重试，提交期间阻止连按和 Esc", async () => {
  const {ui, dialog, input, preview, accept, submit, error} = reviewWindow();
  let sent = 0, done;
  const result = ui.reviewProjectFile({name:"中文.test.md", parent:"src", renaming:true, accept:"重命名",
    submit:async ({name}) => {
      if (++sent === 1) throw new Error("同名文件或目录已存在");
      return new Promise(resolve => { done = () => resolve(name); });
    }});
  assert.deepEqual(input.selection, [0,7]);
  assert.equal(accept.disabled, true);
  const edit = name => { input.value = name; input.events.input(); };
  edit("../x");
  submit();
  assert.equal(sent, 0);
  edit("已有.md");
  submit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(error.textContent, "同名文件或目录已存在");
  assert.equal(input.value, "已有.md");
  assert.equal(ui.focus, input);
  edit("新名字.md");
  assert.equal(preview.textContent, "src/新名字.md");
  assert.equal(error.textContent, "");
  submit();
  submit();
  dialog.events.cancel({preventDefault(){}});
  assert.equal(dialog.isConnected, true);
  assert.equal(accept.disabled, true);
  assert.equal(sent, 2);
  done();
  assert.equal(await result, "新名字.md");
  assert.equal(dialog.isConnected, false);
});

test("删除有草稿的文件时需明确勾选，取消勾选后无法提交，Esc 无写入", async () => {
  const {ui,dialog,checkbox,accept,submit} = reviewWindow();
  let sent = 0;
  const result = ui.reviewProjectFile({destructive:true, affected:[file("a",true)], submit:() => ++sent});
  assert.equal(accept.disabled, true);
  submit();
  for (const checked of [true,false]) {
    checkbox.checked = checked;
    checkbox.events.change();
    assert.equal(accept.disabled, !checked);
  }
  submit();
  dialog.events.cancel({preventDefault(){}});
  assert.equal(await result, null);
  assert.equal(sent, 0);
});
