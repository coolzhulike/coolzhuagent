const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../src/app.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const actions = [
  "renderTaskScheduleRoomOptions", "scheduleTimingLabel", "schedulePermissionLabel",
  "scheduleFilters", "scheduleView", "scheduleRouteLabel", "updateDueButton", "taskScheduleRunDue", "taskScheduleCreate", "showScheduleFeedback",
  "validateClawbotBinding", "parseClawbotCommandText", "previewClawbotCommand", "runClawbotPrivateCommand",
].map(name => {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  const end = source.indexOf("\n}", start);
  assert.ok(start >= 0 && end > start, name);
  return source.slice(start, end + 2);
}).join("\n");

function fixture(overrides = {}) {
  const calls = [], reviews = [], feedback = [];
  const button = {dataset:{}, textContent:"执行", getAttribute(key){return this[key];}, setAttribute(key,value){this[key]=value;}};
  const ui = {
    button, calls, reviews, feedback,
    scheduleRequestId:0, scheduleField:()=>({ value:"" }),
    actionButtons: new Map([["task-schedule-run-due",button]]),
    setBusy(node,busy) {node.setAttribute("aria-busy", String(busy));},
    showPanelFeedback(...args) {feedback.push(args);},
    setClawbotOutput(...args) {feedback.push(args);},
    async confirmConsoleAction(...args) { reviews.push(args); return ui.accept; },
    async requestJson(url,options) {
      calls.push({url, body: options?.body && JSON.parse(options.body)});
      return options?.method === "POST" ? {ran:[]} : ui.latest;
    },
    ...overrides,
  };
  vm.runInNewContext(actions, ui);
  return ui;
}

test("新计划不默认勾选额外权限，预览能区分执行周期和历史授权", () => {
  for (const permission of ["full","files"]) {
    const input = html.match(new RegExp(`<input [^>]*data-role="task-schedule-permission-${permission}"[^>]*>`));
    assert.ok(input);
    assert.doesNotMatch(input[0], /\bchecked\b/);
  }
  const ui = fixture();
  assert.equal(ui.schedulePermissionLabel({}),"无额外授权");
  assert.equal(ui.schedulePermissionLabel({permissions:["full-access","external-files"]}),"完全访问、外部文件");
  assert.equal(ui.scheduleTimingLabel({schedule_kind:"weekly",weekdays:[1,3],wall_hour:9,wall_minute:5}),"每周一、三 09:05");
  assert.match(ui.scheduleTimingLabel({schedule_kind:"interval",interval_ms:180000}),/立即.*3 分钟/);
});

test("新计划跟随聊天室，手动指定后保留选择，已删除的房间不能自动改投", () => {
  const select = {
    dataset:{}, options:[], replaceChildren(){this.options=[];}, append(option){this.options.push(option);},
    get value(){return this.selected;},
    set value(value){this.selected=this.options.some(o=>o.value===value)?value:"";},
  };
  const ui = fixture({
    activeChatRoomId:"a",chatRoomRegistry:{rooms:[{id:"a"},{id:"b"}]},
    document:{querySelector:()=>select,createElement:()=>({})},updateScheduleSummary(){},
  });
  ui.renderTaskScheduleRoomOptions();
  assert.equal(select.value,"a");
  ui.activeChatRoomId = "b";
  ui.renderTaskScheduleRoomOptions();
  assert.equal(select.value,"b");
  select.dataset.manual="true";
  select.value="a";
  ui.renderTaskScheduleRoomOptions();
  assert.equal(select.value,"a");
  ui.chatRoomRegistry.rooms=[{id:"b"}];
  ui.renderTaskScheduleRoomOptions();
  assert.equal(select.value,"");
});

function scheduleFeedbackFixture(payload = {}) {
  const fields = {}, feedback = [], note = {id:"schedule-feedback",hidden:true};
  const field = name => fields[name] ||= {
    attrs:{},value:"",getAttribute(key){return this.attrs[key];},
    setAttribute(key,value){this.attrs[key]=value;},removeAttribute(key){delete this.attrs[key];},
    after(node){node.after=name;},prepend(node){node.home=name;},
    focus(){note.focused=name;},scrollIntoView(){note.scrolled=name;},
    querySelector(){return field("first-day");},
  };
  return fixture({
    note, feedback, scheduleField:field, taskSchedulePayloadFromForm:()=>payload,
    document:{
      getElementById:id=>id===note.id?note:null,
      querySelector:selector=>selector===".task-schedule-footer-row"?field("footer")
        :Object.values(fields).find(control=>control.attrs["aria-describedby"]?.includes(note.id)),
    },
    showPanelFeedback(...args){note.hidden=!args[1];feedback.push(args);},
  });
}

test("定时任务错误只提示当前缺项并聚焦对应字段，不提交无效计划", async () => {
  const payload = {task_kind:"poll",schedule_kind:"once",content:""};
  const ui = scheduleFeedbackFixture(payload);
  let previous;
  for (const [field,patch] of [
    ["session",{}],["room",{target_session_id:"agent"}],["time",{chat_room_id:"r1",run_at_ms:1}],
    ["content",{run_at_ms:Date.now()+60000}],["goal",{task_kind:"goal"}],
    ["weekdays",{goal_id:"g",schedule_kind:"weekly",weekdays:[]}],["wall-time",{weekdays:[1]}],
    ["interval-min",{schedule_kind:"interval"}],
  ]) {
    Object.assign(payload,patch);
    await ui.taskScheduleCreate({currentTarget:ui.button});
    const focus = field === "weekdays" ? "first-day" : field;
    assert.equal(ui.note.focused,focus);assert.equal(ui.note.scrolled,focus);
    assert.equal(ui.note.after,field);
    if (previous) assert.deepEqual(previous.attrs,{});
    previous=ui.scheduleField(focus);
    assert.equal(previous.attrs["aria-invalid"],"true");
    assert.equal(previous.attrs["aria-describedby"],ui.note.id);
    assert.equal(ui.feedback.at(-1)[2],true);
  }
  assert.equal(ui.calls.length,0);
});

test("纠正字段、绑定目标及请求失败只显示一条提示，保留原有无障碍说明", () => {
  const ui = scheduleFeedbackFixture();
  const attrs = ui.scheduleField("goal").attrs;
  attrs["aria-describedby"]="hint";
  ui.showScheduleFeedback("请选择目标",true,"goal");
  ui.showScheduleFeedback("已绑定",false,"goal");
  assert.deepEqual(attrs,{"aria-describedby":"hint schedule-feedback"});
  assert.equal(ui.note.after,"goal");
  ui.showScheduleFeedback();
  assert.deepEqual(attrs,{"aria-describedby":"hint"});
  assert.equal(ui.note.hidden,true);assert.equal(ui.note.home,"footer");
  ui.showScheduleFeedback("创建失败",true);
  assert.equal(ui.note.hidden,false);assert.equal(ui.feedback.at(-1)[1],"创建失败");
});

function scheduleFixture() {
  const task = {id:"a",run_at_ms:1,status:"scheduled",content:"核对版本",permissions:["external-files"]};
  const ui = fixture({
    taskScheduleRegistry:{tasks:[task],generated_at:5},
    latest:{workspace_id:"test",generated_at:10,occurrences:[{id:"b",scheduled_for_ms:2}],
      tasks:[task,{...task,id:"b",run_at_ms:2},{...task,id:"c",run_at_ms:11},{...task,id:"d",status:"paused"}]},
    projectRequestScope:()=>"test", projectRequestScopeCurrent:()=>true,
    taskRenderSchedules(registry = ui.taskScheduleRegistry) {
      const filters = ui.scheduleFilters();
      ui.displayedScheduleView = {registry, filters, view:ui.scheduleView(registry,filters)};
    },
    refreshTaskSchedules(){},
    scheduleTargetName:()=>"审查",scheduleDestination:()=>"产品讨论",
  });
  ui.taskRenderSchedules();
  return ui;
}

test("到期清单剔除已领取、暂停和未来的任务，取消不执行，确认仅提交当时核对的计划", async () => {
  const ui = scheduleFixture();
  await ui.taskScheduleRunDue();
  assert.equal(ui.calls.length,1);
  assert.equal(ui.calls[0].url,"/api/task-schedules");
  assert.deepEqual([...ui.reviews[0][2]],["审查 → 产品讨论\n外部文件 · 核对版本"]);
  assert.equal(ui.button.textContent,"运行全部到期任务（1）");
  ui.accept=true;
  await ui.taskScheduleRunDue();
  assert.deepEqual(ui.calls.at(-1),{url:"/api/task-schedules/run-due/reviewed",body:{workspace_id:"test",tasks:[ui.latest.tasks[0]]}});
});

test("刷新后无到期任务则禁用，确认途中切换工作区不会提交", async () => {
  const ui = scheduleFixture();
  ui.latest.tasks.shift();
  await ui.taskScheduleRunDue();
  assert.equal(ui.reviews.length,0);
  assert.equal(ui.button.disabled,true);
  assert.equal(ui.calls.length,1);
  const second = scheduleFixture();
  second.confirmConsoleAction = async () => { second.projectRequestScopeCurrent=()=>false; return true; };
  await second.taskScheduleRunDue();
  assert.equal(second.calls.length,1);
});

test("权限筛选按计划去重，双授权可分别查到，未知标记不会混入无授权", () => {
  const ui = scheduleFixture();
  const tasks = [[], ["full-access"], ["external-files"], ["full-access","external-files"], ["legacy-tool"]]
    .map((permissions,i)=>({ ...ui.latest.tasks[0], id:String(i), permissions }));
  const select = grant => ui.scheduleView({tasks,generated_at:10},{grant});
  assert.deepEqual({...select("").counts},{"":5, extra:4, none:1, "full-access":2, "external-files":2});
  assert.equal(select("extra").runnable.length,4);
  assert.deepEqual(Array.from(select("none").rows,row=>row.task.id),["0"]);
  assert.deepEqual(Array.from(select("full-access").rows,row=>row.task.id),["1","3"]);
  assert.deepEqual(Array.from(select("external-files").rows,row=>row.task.id),["2","3"]);
  assert.equal(select("extra").extraCount,4);
});

test("组合筛选支持全文、会话和投递对象，异常、待核对和未到期分别计数", () => {
  const ui = scheduleFixture();
  const registry = ui.latest;
  registry.tasks[0].content="前".repeat(350)+"Release Note";
  registry.tasks[2].last_error="上次运行失败";
  registry.tasks[3].status="executed";
  registry.occurrences.push({id:"a", scheduled_for_ms:0});
  const view = (state,search="") => ui.scheduleView(registry,{state,search,grant:"external-files"});
  assert.deepEqual(Array.from(view("due","release note").runnable,t=>t.id),["a"]);
  assert.equal(view("review","审查").reviewCount,1);
  assert.equal(view("review").runnable.length,0);
  assert.equal(view("upcoming","产品讨论").rows[0].task.id,"c");
  assert.equal(view("error").rows[0].task.id,"c");
  assert.equal(view("executed").rows[0].task.id,"d");
  assert.equal(view("due","未命中").rows.length,0);
});

test("手动运行限于点击时可见的计划，刷新中新到期、改期、刚匹配和未匹配的都不提交", async () => {
  const ui = scheduleFixture();
  const task=ui.latest.tasks[0];
  const hidden={...task,id:"e",permissions:["full-access"]};
  const delayed={...task,id:"f",run_at_ms:8};
  const shifted={...task,id:"g"};
  const renamed={...task,id:"h",content:"不在范围内"};
  const changed={...task,id:"i"};
  ui.taskScheduleRegistry.tasks.push(hidden,delayed,shifted,renamed,changed);
  ui.latest.tasks.push(hidden,delayed,{...shifted,run_at_ms:4},{...renamed,content:task.content},{...changed,permissions:[]});
  const values={search:"版本",grant:"external-files",state:"due"};
  ui.scheduleField=key=>({value:values[key]});
  ui.taskRenderSchedules();
  ui.accept=true;
  await ui.taskScheduleRunDue();
  assert.equal(ui.reviews.length,1);
  assert.match(ui.reviews[0][1],/筛选/);
  assert.equal(ui.reviews[0][2].length,1);
  assert.deepEqual(ui.calls.at(-1).body.tasks,[task]);
  assert.match(ui.button.textContent,/筛选内/);
});

test("筛选变更、工程不匹配、旧弹窗和重复点击均不能扩大运行范围", async () => {
  for (const change of ["filter","registry","workspace","before","busy"]) {
    const ui=scheduleFixture();
    const values={search:"",grant:"",state:""};
    ui.scheduleField=key=>({value:values[key]});
    ui.taskScheduleRegistry.workspace_id="test";
    if (change==="workspace") ui.latest.workspace_id="other";
    if (change==="before") values.state="review";
    if (change==="busy") ui.button.setAttribute("aria-busy","true");
    ui.confirmConsoleAction=async () => {
      if(change==="filter") values.search="别的会话";
      if(change==="registry") ui.scheduleRequestId++;
      return true;
    };
    await ui.taskScheduleRunDue();
    assert.equal(ui.calls.length,["before","busy"].includes(change)?0:1,change);
    assert.ok(ui.calls.every(call=>!call.body),change);
  }
});

test("列表只有待核对项目时，筛选内运行按钮禁用且不会请求执行", async () => {
  const ui=scheduleFixture();
  ui.taskScheduleRegistry=ui.latest;
  ui.scheduleField=key=>({value:key==="state"?"review":""});
  ui.taskRenderSchedules();
  ui.updateDueButton(ui.displayedScheduleView.view);
  assert.equal(ui.button.disabled,true);
  assert.equal(ui.button.textContent,"运行筛选内到期任务（0）");
  await ui.taskScheduleRunDue();
  assert.equal(ui.calls.length,0);
});

test("微信绑定先聚焦第一个空字段，重新载入有效绑定后清掉两处错误", () => {
  let focused;
  const fields = {}, hints = {};
  for (const key of ["clawbot-account-id","clawbot-peer-id"]) {
    fields[key] = {
      value:" ", "aria-describedby":key+"-error",
      setAttribute(name,value){this[name]=value;},getAttribute(name){return this[name];},
      focus(){focused=key;},
    };
    hints[key+"-error"] = {hidden:true};
  }
  const ui = fixture({clawbotRole:key=>fields[key],document:{getElementById:id=>hints[id]}});
  assert.equal(ui.validateClawbotBinding(true),false);
  assert.equal(focused,"clawbot-account-id");
  assert.ok(Object.values(hints).every(hint=>!hint.hidden));
  fields["clawbot-account-id"].value = "account";
  assert.equal(ui.validateClawbotBinding(true),false);
  assert.equal(focused,"clawbot-peer-id");
  fields["clawbot-peer-id"].value = "peer";
  assert.equal(ui.validateClawbotBinding(false),true);
  assert.ok(Object.values(hints).every(hint=>hint.hidden));
  assert.deepEqual(ui.feedback.at(-1),["clawbot-binding-feedback","",false]);
});

test("微信勾选回传时仅预览也不执行，取消真实操作不会提交", async () => {
  const values = {"clawbot-command-account":"test","clawbot-command-peer":"peer","clawbot-command-text":"/room b"};
  const ui = fixture({clawbotInputValue:key=>values[key],clawbotRole:()=>({checked:true})});
  ui.previewClawbotCommand();
  assert.match(ui.feedback.at(-1)[1],/未执行，未回传\n切换联系人绑定的聊天室\n\/room b/);
  values["clawbot-command-text"]="/unknown";
  ui.previewClawbotCommand();
  assert.match(ui.feedback.at(-1)[1],/暂不支持/);
  assert.equal(ui.reviews.length,0);
  await ui.runClawbotPrivateCommand("/room b","clawbot-command-result",ui.button);
  assert.deepEqual([...ui.reviews[0][2]],["微信账号 · test","私聊联系人 · peer","/room b"]);
  assert.match(ui.reviews[0][3],/发送给 peer/);
  assert.equal(ui.calls.length,0);
});

test("微信诊断与私聊操作各自使用所在表单的联系人和回传选项", async () => {
  const values = {"clawbot-command-account":"test","clawbot-command-peer":"peer","clawbot-account-id":"other","clawbot-peer-id":"user"};
  const ui = fixture({accept:true,clawbotInputValue:key=>values[key],clawbotRole:key=>({checked:key==="clawbot-command-deliver"})});
  await ui.runClawbotPrivateCommand("/status","clawbot-command-result",ui.button);
  await ui.runClawbotPrivateCommand("/tasks","clawbot-private-output",ui.button);
  assert.deepEqual(ui.calls.map(c=>c.body),[
    {account_id:"test",peer_id:"peer",command_text:"/status",deliver_to_wechat:false},
    {account_id:"other",peer_id:"user",command_text:"/tasks",deliver_to_wechat:true},
  ]);
});
