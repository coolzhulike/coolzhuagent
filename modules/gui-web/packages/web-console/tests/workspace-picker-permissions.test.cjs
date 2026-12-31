const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = name => fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
const app = read("app.js"), chat = read("chat_experience.js");
function section(source, begin, end) {
  const a = source.indexOf(begin), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, begin);
  return source.slice(a, b);
}
const tick = () => new Promise(resolve => setImmediate(resolve));

// 只执行前端的实际处理函数。工程、权限与确认框均使用内存样例。
function node(textContent = "") {
  const classes = new Set(), fields = new Map();
  return {
    textContent, value:"", dataset:{}, children:[], isConnected:true,
    classList:{add:name=>classes.add(name), contains:name=>classes.has(name),
      toggle:(name,on)=>on ? classes.add(name) : classes.delete(name)},
    querySelector(selector) {
      if (!fields.has(selector)) fields.set(selector,node());
      return fields.get(selector);
    },
    addEventListener(name,fn) { this[name] = fn; },
    setAttribute(key,value) { this[key] = value; },
    append(...items) { for (const item of items) item.parentElement = this; this.children.push(...items); },
    replaceChildren(...items) { this.children = []; this.append(...items); },
    closest() { return this.parentElement; },
    focus() { this.focused = true; },
  };
}
async function picker({failFirst = false} = {}) {
  const panel = node(), list = panel.querySelector(".workspace-recents");
  const field = name => panel.querySelector(`[data-role="workspace-${name}"]`);
  const search = panel.querySelector(".workspace-search input"), input = panel.querySelector("#workspace-picker-path");
  search.parentElement = node();
  const modes = ["recent","open","create"].map(workspaceMode=>({...node(),dataset:{workspaceMode}}));
  panel.querySelectorAll = () => modes;
  const projects = [
    {path:"D:\\当前工程", current:true, available:true},
    {path:"D:\\默认工程", protected:true, available:true},
    {path:"D:\\其他\\不可用", available:false},
    {path:"D:\\其他\\文档核对", available:true},
  ];
  const c = {
    panel, list, field, search, input, state:{popup:panel}, mode:i=>modes[i].click(), requests:[],
    document:{createElement:()=>node(),getElementById:()=>({content:{cloneNode:()=>node()}})},
    qs:()=>({dataset:{workspacePath:projects[0].path}}), projectRequestScope:()=>({}), projectRequestScopeCurrent:()=>true,
    button:(text,click)=>({...node(text),click}), note:node,
    changeEnvironment:fn=>fn(), closePopup:()=>{c.state.popup=null;},
    refreshWorkspaceBoundState:async value=>{c.switched=value;}, syncModelSession(){}, activeSessionId:"s",
    confirmConsoleAction:async()=>false,
    async requestJson(url,opts) {
      if (!opts && failFirst) {
        failFirst = false;
        throw new Error("模拟读取失败");
      }
      if (!opts) return {projects};
      const data = JSON.parse(opts.body);
      c.requests.push([url,data]);
      return c.respond(url,data);
    },
  };
  vm.runInNewContext([
    section(app,"function workspaceLeafName(", "async function copyOverviewWorkspacePath("),
    section(chat,"  function workspaceGrantTarget(", "  function rememberReasoning("),
    "bindWorkspacePicker(panel);",
  ].join("\n"),c);
  await tick();
  return c;
}

test("最近工程将当前项独立显示，保护默认工程，不可用路径只能移除记录",async()=>{
  const c = await picker();
  assert.equal(c.field("current-name").textContent,"当前工程");
  assert.equal(c.field("count").textContent,"3 项");
  const [reserved,missing,other] = c.list.children;
  assert.equal(reserved.children.at(-1).textContent,"默认");
  assert.equal(missing.children[0].disabled,true);
  assert.equal(missing.children.at(-1).children.at(-1).textContent,"从列表移除");
  assert.equal(other.children.at(-1).children.at(-1).textContent,"移入回收站…");
  c.search.value = "其他\\文档";
  c.search.input();
  assert.equal(c.field("count").textContent,"1 项");
  assert.equal(c.list.children[0].children[0].title, "D:\\其他\\文档核对");
});

test("打开与新建各存一份路径，输入法选词和连续按键不发请求",async()=>{
  const c = await picker();
  c.mode(1);
  c.input.value = "D:\\已有";
  c.mode(2);
  assert.equal(c.input.value,"");
  c.input.value = "D:\\新建";
  c.mode(1);
  assert.equal(c.input.value,"D:\\已有");
  c.mode(2);
  assert.equal(c.input.value,"D:\\新建");
  for (const key of [{isComposing:true},{keyCode:229},{repeat:true}]) c.input.keydown({key:"Enter",preventDefault(){},...key});
  assert.equal(c.requests.length,0);
  c.changeEnvironment = () => {};
  c.field("apply").click();
  await tick();
  assert.equal(c.requests.length,0);
});

test("新建工程只提示授权父目录，换路径即作废，盘符根目录不提供快捷授权",async()=>{
  const c = await picker();
  assert.equal(c.workspaceGrantTarget("D:\\新工程",true),"");
  assert.equal(c.workspaceGrantTarget("D:\\",false),"");
  assert.equal(c.workspaceGrantTarget("D:\\示例\\新工程",true),"D:\\示例");
  c.mode(2);
  c.input.value="D:\\示例\\新工程";
  c.input.input();
  c.respond=()=>{throw new Error("父目录不在允许的工程目录范围内。");};
  c.field("apply").click();
  await tick();
  assert.equal(c.field("allow").hidden,false);
  c.confirmConsoleAction = async (_title,_desc,lines)=>{
    assert.ok(lines[0].endsWith("D:\\示例"));
    c.input.value="D:\\其他";
    c.input.input();
    return true;
  };
  await c.field("allow").click();
  assert.equal(c.field("allow").hidden,true);
  assert.deepEqual(c.requests.map(item=>item[0]),["/api/workspaces"]);
});

test("目录创建成功但切换失败时重试只打开已有目录",async()=>{
  const c = await picker();
  c.mode(2);
  c.input.value="D:\\示例\\新工程";
  c.input.input();
  c.respond=(url,data)=>{
    if (url==="/api/workspaces") return {path:data.path};
    throw new Error("切换失败");
  };
  c.field("apply").click();
  await tick();
  assert.equal(c.field("apply").textContent,"切换目录");
  c.respond=(_url,data)=>({workspace:data.path});
  c.field("apply").click();
  await tick();
  assert.equal(c.switched,"D:\\示例\\新工程");
  assert.deepEqual(c.requests.map(item=>item[0]),["/api/workspaces","/api/workspace","/api/workspace"]);
});

test("回收须核对服务端工程名，第二次取消不发回收请求",async()=>{
  const c = await picker(), actions = c.list.children[2].children.at(-1);
  const prepared = {name:"文档核对",path:"D:\\其他\\文档核对",token:"临时样例",impact:"移入回收站"};
  c.respond = () => prepared;
  const checks = [];
  c.confirmConsoleAction = async (...args)=>{checks.push(args);return checks.length===1;};
  actions.children.at(-1).click();
  await tick();
  assert.equal(checks.length,2);
  assert.equal(checks[1][4].confirmName,prepared.name);
  assert.deepEqual(c.requests,[["/api/workspaces/recycle/prepare",{path:prepared.path}]]);
  assert.equal(actions.inert,false);
});

test("工程列表失败与空结果分开提示，重试时保留关键词并恢复搜索焦点",async()=>{
  const c = await picker({failFirst:true});
  c.search.value="文档";
  c.search.input();
  assert.match(c.list.children[0].textContent,/模拟读取失败/);
  c.list.children.at(-1).click();
  await tick();
  assert.equal(c.search.focused,true);
  assert.equal(c.field("count").textContent,"1 项");
  c.search.value="无匹配条目";
  c.search.input();
  assert.match(c.list.children[0].textContent,/没有匹配/);
});

test("关闭工程面板后迟到的核对结果不能继续弹出确认",async()=>{
  const c=await picker();
  const origin=c.list.children[2].children.at(-1).children.at(-1);
  let resolve,checks=0;
  c.respond=()=>new Promise(done=>{resolve=done;});
  c.confirmConsoleAction=async()=>{checks++;return true;};
  origin.click();
  c.closePopup();
  resolve({name:"文档核对",path:"D:\\其他\\文档核对",token:"临时样例"});
  await tick();
  assert.equal(checks,0);
  assert.equal(c.requests.length,1);
});

function permission() {
  const panel = node(), details = {...node(),open:true}, save = node();
  const field = name => panel.querySelector(`[data-role="chat-permission-${name}"]`);
  const c = {
    details,save,field,checks:[],requests:[],activeChatRoomId:"r",projectWorkspaceScope:"D:\\样例",
    chatRoomRegistry:{rooms:[{id:"r",name:"产品讨论"}]}, taskFullAccessStatus:{}, chatToolWindowId:"",
    actionButtons:new Map([["chat-permission-save",save]]),
    document:{querySelector(selector) {
      if (selector===".top-chat-permission-dialog") return panel;
      if (selector===".top-chat-permissions") return details;
      return panel.querySelector(selector);
    }},
    projectRequestScope:()=>({workspace:c.projectWorkspaceScope}),projectRequestScopeCurrent:s=>s.workspace===c.projectWorkspaceScope,
    setBindText(){},setWorkbenchMotionState(){},WORKBENCH_MOTION_STATES:{},renderChatRightRailStatus(){},
    showPanelFeedback(_role,text){field("error").textContent=text;}, refreshToolAudit:async()=>{},
    setBusy(button,busy) {button.disabled=busy;button.classList.toggle("is-busy",busy);},
    workspaceDisplayPath:path=>path,
    async confirmConsoleAction(...args) { c.checks.push(args);return c.accept(c.checks.length); },
    async requestJson(url,opts) {
      const data = JSON.parse(opts.body);
      c.requests.push([url,data]);
      return {room_id:"r",permission_profile:data.permission_profile,full_access:data.permission_profile==="full-access"};
    },
  };
  vm.runInNewContext(section(app,"function closeTopChatPermissions(", "async function refreshChatRoomDiagnosticsPreferences("),c);
  c.taskRenderFullAccessStatus({room_id:"r",permission_profile:"workspace-write",full_access:false});
  c.choose = value=>{field("select").value=value;c.updatePermissionDraft();};
  return c;
}

test("权限草稿不改变已生效标签，撤销后禁用提交，未知状态只能重新读取",()=>{
  const c=permission();
  assert.equal(c.save.disabled,true);
  c.choose("full-access");
  assert.equal(c.field("room").textContent,"产品讨论");
  assert.match(c.field("current").textContent,/默认权限/);
  assert.match(c.field("hint").textContent,/尚未生效/);
  assert.equal(c.save.disabled,false);
  c.updatePermissionDraft(true);
  assert.equal(c.field("select").value,"workspace-write");
  c.taskRenderFullAccessStatus({room_id:"r",error:"服务忙"});
  assert.equal(c.field("select").disabled,true);
  assert.equal(c.field("select").value,"");
  assert.equal(c.field("retry").hidden,false);
  assert.equal(c.save.hidden,true);
});

test("权限确认任一步取消、换房、换工程或关闭面板均不能提交",async()=>{
  for (const stop of ["首次","再次","切换房间","切换工程","关闭面板"]) {
    const c=permission();
    c.choose("full-access");
    c.accept=step=>{
      if (stop==="切换房间") c.activeChatRoomId="other";
      if (stop==="切换工程") c.projectWorkspaceScope="D:\\其他";
      if (stop==="关闭面板") c.details.open=false;
      return stop!=="首次" && !(step===2 && stop==="再次");
    };
    await c.saveChatRoomPermission();
    assert.equal(c.requests.length,0,stop);
    assert.equal(c.checks.length,stop==="再次"?2:1);
    assert.ok(c.checks.every(check=>check[2][0].includes("产品讨论")));
  }
});

test("两次确认后只更新目标工程和聊天室，恢复默认不携带提权确认",async()=>{
  const c=permission();
  c.choose("full-access");
  c.accept=()=>true;
  await c.saveChatRoomPermission();
  assert.equal(c.checks.length,2);
  assert.deepEqual(c.requests[0],["/api/chat/rooms/r/permissions",{
    expected_workspace:"D:\\样例",permission_profile:"full-access",risk_acknowledged:true,confirmed_twice:true,
  }]);
  assert.equal(c.details.open,false);
  c.details.open=true;
  c.choose("workspace-write");
  await c.saveChatRoomPermission();
  assert.equal(c.checks.length,2);
  assert.equal(c.requests[1][1].permission_profile,"workspace-write");
  assert.equal(c.requests[1][1].risk_acknowledged,false);
  assert.equal(c.requests[1][1].confirmed_twice,false);
});

test("权限写入失败后重新读取实际值，错误显示在当前弹层，按钮不重复提交",async()=>{
  const c=permission();
  c.choose("full-access");
  c.accept=()=>true;
  let rereads=0;
  c.requestJson=async()=>{throw new Error("模拟写入失败");};
  c.refreshFullAccessStatus=async()=>{rereads++;c.taskRenderFullAccessStatus({room_id:"r",permission_profile:"workspace-write",full_access:false});};
  await c.saveChatRoomPermission();
  assert.equal(rereads,1);
  assert.equal(c.details.open,true);
  assert.match(c.field("error").textContent,/模拟写入失败/);
  assert.equal(c.field("select").value,"workspace-write");
  assert.equal(c.save.disabled,true);
});
