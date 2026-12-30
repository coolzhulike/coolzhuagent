const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
const app = read("app.js");
function section(begin, end) {
  const start = app.indexOf(begin), stop = app.indexOf(end, start);
  assert.ok(start >= 0 && stop > start, begin);
  return app.slice(start, stop);
}

// 运行正式脚本。网络、终端进程和计时器均由测试替身接收。
function tools() {
  const fields = {}, actionButtons = new Map(), requests = [];
  for (const role of ["browser-window-frame", "browser-window-input", "browser-window-status",
    "terminal-window-output", "terminal-command", "terminal-window-status"]) {
    fields[role] = {value:"", textContent:"", dataset:{}, addEventListener(type,fn) { this[type] = fn; }};
  }
  for (const [prefix, keys] of [["browser", ["back","forward","reload","stop","go"]], ["terminal",["clear","close","run","interrupt"]]]) {
    for (const key of keys) actionButtons.set(`${prefix}-window-${key}`, {
      setAttribute(k,v) { this[k] = v; }, getAttribute(k) { return this[k]; }, addEventListener() {},
    });
  }
  const scope = {
    activeSessionId:"s1", activeChatRoomId:"r1", activeWorkspaceKey:"w1",
    chatRoomRegistry:{rooms:[{id:"r1",name:"讨论"}]}, sessionRegistry:{sessions:[{id:"s1",name:"助手"}]},
    document:{querySelector:selector=>fields[selector.match(/data-role="?([\w-]+)/)?.[1]]},
    URL, URLSearchParams, AbortController, actionButtons, fields, requests,
    window:{location:{href:"http://localhost:8000/"}, clearTimeout(){}, setTimeout(){return 1;}},
    activeBrowserHostName:"iframePreview", WORKBENCH_MOTION_STATES:{}, pulseWorkbenchMotionState(){},
    requestJson(url, options) {
      return new Promise((resolve,reject)=>requests.push({url,options,resolve,reject}));
    },
  };
  vm.runInNewContext([
    section("const terminalWindowState =", "let activeChatRoomDiagnostics"),
    section("function browserWindowNormalizeTarget(", "async function browserWindowOpenExternal("),
    section("function terminalWindowScope(", "function activateChatHistorySync("),
    section('actionButtons.get("browser-window-go")?.addEventListener', 'const terminalOutput = document.querySelector'),
  ].join("\n"), scope);
  scope.terminalWindowReset(scope.terminalWindowScopeKey(scope.terminalWindowScope()));
  scope.browserWindowUpdateNavigationControls();
  return scope;
}

test("两档顶栏用等宽边列把品牌保留在工程与聊天室正中间", () => {
  const css = read("scroll_theme.css").replace(/\s+/g," ");
  assert.match(css,/grid-template-areas:\s*"identity brand context"/);
  const columns = [...css.matchAll(/\.layout-top-region\s*\{[^}]*grid-template-columns:\s*minmax\(0,1fr\) ([^;]+?) minmax\(0,1fr\)/g)];
  assert.ok(columns.length >= 2);
  assert.match(css,/\.layout-top-region > \.brand-banner\s*\{\s*grid-area:brand/);
});

test("地址栏和终端输入法选词不提交，长按回车不重复运行，Shift+Enter 换行", () => {
  const t = tools();
  for (const key of ["terminal-command","browser-window-input"]) {
    const field = t.fields[key];
    field.value = key === "terminal-command" ? "模拟" : "http://localhost:8001/";
    for (const option of [{isComposing:true},{keyCode:229},{repeat:true}]) {
      field.keydown({key:"Enter", preventDefault(){}, ...option});
    }
  }
  t.fields["terminal-command"].keydown({key:"Enter",shiftKey:true});
  assert.equal(t.requests.length,0);
});

test("空终端可启动，连接后空命令禁用，清屏不提交命令也不结束进程", async () => {
  const t = tools(), run = t.actionButtons.get("terminal-window-run");
  assert.equal(run.textContent, "启动");
  assert.ok(t.actionButtons.get("terminal-window-close").disabled);
  const open = t.terminalWindowRunPowerShell();
  assert.equal(t.requests[0].url, "/api/terminal/start");
  assert.equal(run.disabled,true);
  t.requests[0].resolve({handle:"one",text:"输出"});
  await open;
  assert.equal(run.textContent,"运行");
  assert.equal(run.disabled,true);
  const command = t.fields["terminal-command"];
  command.value = "未执行的草稿";
  command.input();
  assert.equal(run.disabled,false);
  t.terminalWindowClear();
  assert.equal(t.fields["terminal-window-output"].textContent,"");
  assert.equal(command.value,"未执行的草稿");
  assert.equal(t.actionButtons.get("terminal-window-close").disabled,false);
  assert.equal(t.actionButtons.get("terminal-window-clear").disabled,true);
  assert.equal(t.requests.length,1);
});

test("取消、确认时已切换房间均不结束进程，另一间不会带入原命令", async () => {
  const t = tools();
  t.terminalWindowApply({handle:"one",text:"保留"});
  t.fields["terminal-command"].value = "旧草稿";
  t.confirmConsoleAction = (title,description,lines) => {
    assert.deepEqual([...lines],["聊天室　讨论","会话　助手"]);
    return false;
  };
  await t.terminalWindowClose();
  assert.equal(t.requests.length,0);
  assert.equal(t.fields["terminal-window-output"].textContent,"保留");
  t.confirmConsoleAction = () => { t.activeChatRoomId = "r2"; return true; };
  await t.terminalWindowClose();
  assert.equal(t.requests.length,0);
  const restore = t.terminalWindowRestore();
  assert.equal(t.fields["terminal-command"].value,"");
  assert.match(t.requests[0].url,/room_id=r2/);
  t.requests[0].resolve({active:false});
  await restore;
});

test("终端启动回执晚于房间切换，不能将旧命令发给新终端", async () => {
  const t = tools();
  t.fields["terminal-command"].value = "旧命令";
  const start = t.terminalWindowRunPowerShell();
  t.activeChatRoomId = "r2";
  const restore = t.terminalWindowRestore();
  t.requests[1].resolve({active:true, handle:"other", text:"新房间"});
  await restore;
  t.fields["terminal-command"].value = "新草稿";
  t.requests[0].resolve({handle:"old",text:"旧房间"});
  await start;
  assert.equal(t.requests.length,2);
  assert.equal(t.fields["terminal-window-output"].textContent,"新房间");
  assert.equal(t.fields["terminal-command"].value,"新草稿");
});

test("停止嵌入检查后，即使返回可嵌入也不再载入已取消的页面", async () => {
  const t = tools(), stop = t.actionButtons.get("browser-window-stop");
  assert.equal(stop.disabled,true);
  t.fields["browser-window-input"].value = "http://127.0.0.1:8001/";
  const navigate = t.browserWindowNavigate();
  assert.equal(stop.disabled,false);
  assert.equal(t.requests[0].url,"/api/browser/embeddable");
  t.browserWindowStop();
  assert.equal(t.requests[0].options.signal.aborted,true);
  t.requests[0].resolve({embeddable:true});
  await navigate;
  assert.equal(t.fields["browser-window-frame"].src,undefined);
  assert.equal(stop.disabled,true);
  assert.equal(t.fields["browser-window-status"].textContent,"已停止加载。");
});

test("快速更换网址后保留新页，关闭上下文作废在途回执并禁用导航", async () => {
  const t = tools(), address = t.fields["browser-window-input"];
  const open = port => { address.value = `http://localhost:${port}/`; return t.browserWindowNavigate(); };
  const old = open(8001), latest = open(8002);
  t.requests[1].resolve({embeddable:true});
  await latest;
  t.requests[0].resolve({embeddable:false});
  await old;
  assert.equal(t.fields["browser-window-frame"].src,"http://localhost:8002/");
  assert.equal(t.actionButtons.get("browser-window-reload").disabled,false);
  const pending = open(8003);
  t.browserWindowResetContext();
  t.requests[2].resolve({embeddable:true});
  await pending;
  assert.equal(address.value,"");
  assert.equal(t.fields["browser-window-frame"].src,"about:blank");
  assert.equal(t.actionButtons.get("browser-window-reload").disabled,true);
});
