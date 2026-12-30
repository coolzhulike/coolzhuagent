"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../src/app.js"), "utf8");
function load(context, names) {
  const functions = names.map(name => {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    const end = source.indexOf("\n}", start);
    assert.ok(start >= 0 && end > start, name);
    return source.slice(start, end + 2);
  });
  vm.runInNewContext(functions.join("\n"), context);
  return context;
}
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes,no) => { resolve=yes; reject=no; });
  return { promise, resolve, reject };
};

test("定时任务刷新乱序或切换工程时，旧结果和旧错误均不会替换新列表", async () => {
  const pending = [];
  const results = [];
  let workspace = "project-a";
  const ui = load({
    projectRequestScope: () => workspace, projectRequestScopeCurrent: scope => scope === workspace,
    scheduleRequestId:0, taskScheduleRegistry:{tasks:[]}, taskScheduleGoalRegistry:{goals:[]},
    taskRenderSchedules: data => results.push(data), renderScheduleList: data => results.push(data),
    loadRelayTimeout(){},
    requestJson(url) {
      if (url === "/api/goals") return Promise.resolve({goals:[{id:"g-"+pending.length}]});
      const slot = deferred(); pending.push(slot); return slot.promise;
    },
  },["refreshTaskSchedules"]);
  const old = ui.refreshTaskSchedules();
  const newer = ui.refreshTaskSchedules();
  const fresh = {tasks:[{id:"b"}]};
  pending[1].resolve(fresh); await newer;
  pending[0].reject(new Error("旧请求失败")); await old;
  assert.deepEqual(results,[fresh]);
  assert.equal(ui.taskScheduleGoalRegistry.goals[0].id,"g-2");
  const stale = ui.refreshTaskSchedules();
  workspace = "project-b"; pending[2].resolve({tasks:[{id:"old"}]}); await stale;
  assert.equal(results.length,1);
  const fail = ui.refreshTaskSchedules();
  pending[3].reject(new Error("没有连接")); await fail;
  assert.equal(ui.taskScheduleRegistry.tasks.length,0);
  assert.equal(ui.taskScheduleRegistry.loadError,"没有连接");
});

test("较早的目标清单不会抹掉计划编辑中刚创建的目标", async () => {
  const waiting = deferred();
  const calls = [];
  const created = {id:"new",title:"生成报告",chat_room_id:"room-1"};
  const ui = load({
    projectRequestScope:()=>1, projectRequestScopeCurrent:scope=>scope===1,
    scheduleRequestId:0, taskScheduleGoalRegistry:{goals:[{id:"original"}]},
    taskScheduleRegistry:{}, taskRenderSchedules(){}, loadRelayTimeout(){}, renderTaskScheduleGoalOptions(){},
    requestJson(url,opts) {
      if (url === "/api/task-schedules") return waiting.promise;
      if (!opts) return Promise.resolve({goals:[]});
      calls.push({url,body:JSON.parse(opts.body)}); return Promise.resolve({goal:created});
    },
  },["refreshTaskSchedules","createGoalRecord"]);
  const list = ui.refreshTaskSchedules();
  const goal = await ui.createGoalRecord("生成报告","room-1",1);
  waiting.resolve({tasks:[]}); await list;
  assert.equal(goal,created);
  assert.deepEqual(Array.from(ui.taskScheduleGoalRegistry.goals,g=>g.id),["new","original"]);
  assert.deepEqual(calls,[{url:"/api/goals",body:{title:"生成报告",chat_room_id:"room-1",max_iterations:20,background:true,completion_condition:{type:"UserConfirm"}}}]);
  ui.projectRequestScopeCurrent=()=>false;
  assert.equal(await ui.createGoalRecord("别的工程","room-1",1),null);
  assert.equal(ui.taskScheduleGoalRegistry.goals.length,2);
});

test("新计划只预填聊天室已确认的单个普通会话，不把多选、团队或过期名单改投活动会话", () => {
  let ids=["b"],warning="";
  const ui=load({
    activeChatRoomId:"room",activeSessionId:"a",sessionRegistry:{sessions:[{id:"a"},{id:"b"}]},
    window:{CoolzhuChatExperience:{}}, getSelectedAgentIds:()=>ids, agentTargetSelectionError:()=>warning,
  },["sessionById","scheduleInitialSessionId"]);
  assert.equal(ui.scheduleInitialSessionId(),"b");
  for (ids of [[],["a","b"],["team:x"],["removed"]]) assert.equal(ui.scheduleInitialSessionId(),"");
  ids=["b"];warning="名单已变化";assert.equal(ui.scheduleInitialSessionId(),"");
  warning="";ui.window.CoolzhuChatExperience.changingEnvironment=true;assert.equal(ui.scheduleInitialSessionId(),"");
  ui.window.CoolzhuChatExperience.changingEnvironment=false;ui.activeChatRoomId="";
  assert.equal(ui.scheduleInitialSessionId(),"");
});

test("定时计划刷新保留草稿执行人，会话失效后多次刷新也不会默认选择其他人", () => {
  const select={value:"b",replaceChildren(){this.options=[];this.value="";},append(option){this.options.push(option);}};
  const ui=load({
    activeSessionId:"a",sessionRegistry:{sessions:[{id:"a"},{id:"b"}]},
    document:{querySelector:()=>select,createElement:()=>({})},
  },["sessionById","renderTaskScheduleSessionOptions"]);
  ui.renderTaskScheduleSessionOptions();assert.equal(select.value,"b");
  assert.equal(select.options[0].value,"");
  ui.sessionRegistry.sessions.pop();
  ui.renderTaskScheduleSessionOptions();ui.renderTaskScheduleSessionOptions();
  assert.equal(select.value,"");
});

test("目标没有默认首项，切换到目标推进时不会夹带轮询房间和权限", () => {
  const fields = {};
  const field = name => fields[name] ||= {value:"", setAttribute(key,value){this[key]=value;}};
  const ui = load({
    document: {querySelector:sel=>field(sel.match(/task-schedule-([^"]+)/)[1]),createElement:()=>({})},
    scheduleField:field, goalStatusDisplay:status=>status, goalRolesReady:()=>true,
    taskScheduleGoalRegistry:{goals:[{id:"g1",title:"目标一"},{id:"g2",title:"目标二"}]},
  },["taskSchedulePayloadFromForm","renderTaskScheduleGoalOptions","taskScheduleSyncTaskKindVisibility","scheduleGoalNotice"]);
  const goal=field("goal");
  goal.replaceChildren=function(){this.options=[];this.value="";};
  goal.append=function(option){this.options.push(option); if(this.options.length===1)this.value=option.value;};
  ui.renderTaskScheduleGoalOptions();
  assert.equal(goal.value,"");
  goal.value="g2"; ui.renderTaskScheduleGoalOptions();
  assert.equal(goal.value,"g2");
  field("permission-full").checked=field("permission-files").checked=true;
  field("room").value="poll-room"; field("task-kind").value="goal";
  ui.taskScheduleSyncTaskKindVisibility();
  const payload=ui.taskSchedulePayloadFromForm();
  assert.equal(payload.goal_id,"g2"); assert.equal(payload.chat_room_id,null);
  assert.equal(payload.permissions.length,0); assert.equal(field("permissions").hidden,true);
  assert.equal(field("goal-tools").hidden,false);
  assert.equal(field("session-label").textContent,"关联会话");
  assert.match(ui.scheduleGoalNotice({phases:[]}),/生成计划并分配角色/);
  assert.match(ui.scheduleGoalNotice({status:"paused"}),/暂停/);
  ui.taskScheduleGoalRegistry.goals.pop(); ui.renderTaskScheduleGoalOptions();
  assert.equal(goal.value,"");
  field("task-kind").value="poll"; ui.taskScheduleSyncTaskKindVisibility();
  assert.equal(field("session-label").textContent,"执行会话");
  const poll=ui.taskSchedulePayloadFromForm();
  assert.equal(poll.chat_room_id,"poll-room"); assert.equal(poll.goal_id,null);
  assert.deepEqual([...poll.permissions],["full-access","external-files"]);
});

test("目标页取完整可绑定范围，工程切换后迟到的目标不会影响新卡片或事件订阅", async () => {
  const responses=[], applied=[], urls=[];
  let generation=1;
  const ui=load({
    activeChatRoomId:"r",activeWorkspaceKey:"ws",activeWorkspaceId:"a",activeSessionId:"s",chatRoomSwitchSerial:0,
    chatRequestSerials:new Map(),taskGoals:[],document:{querySelector:()=>({hidden:false})},
    projectRequestScope:()=>generation,projectRequestScopeCurrent:g=>generation===g,
    taskRenderGoals:goals=>applied.push(goals),syncTaskCardFromGoals(){},mergedRuntimeTaskItems(){},
    syncGoalRefreshPolling(){},refreshOpenGoalTaskChain(){},
    requestJson(url){urls.push(url);const slot=deferred();responses.push(slot);return slot.promise;},
  },["chatViewScope","refreshGoals"]);
  const older=ui.refreshGoals(), latest=ui.refreshGoals();
  responses[1].resolve({goals:[{id:"current"}]});await latest;
  responses[0].resolve({goals:[{id:"stale"}]});await older;
  const switched=ui.refreshGoals();generation++;responses[2].reject(new Error("过期"));await switched;
  assert.deepEqual(applied,[[{id:"current"}]]);
  assert.equal(urls[0],"/api/goals?limit=50");
});

function dialogFixture() {
  let focus;
  const fields={},calls=[],feedback=[];
  const field=name=>fields[name] ||= {
    value:"",events:{},addEventListener(event,fn){this.events[event]=fn;},
    focus(){focus=name;},
  };
  const dialog=field("dialog");
  dialog.querySelector=field;
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  field("task-kind").value="goal";field("content").value="保留内容";
  field("session").value="s2";field("wall-time").value="18:45";
  const result=deferred();
  const ui=load({
    activeChatRoomId:"room",scheduleDraftEdited:false,
    chatRoomRegistry:{rooms:[{id:"room",name:"产品讨论"}]},scheduleField:field,
    document:{querySelector:()=>dialog}, projectRequestScope:()=>1,projectRequestScopeCurrent:()=>true,
    showPanelFeedback:(...args)=>feedback.push(args),setBusy:(node,busy)=>{node.disabled=busy;},
    showScheduleFeedback(message,error,name){feedback.push(["schedule-feedback",message,error]);if(name)field(name).focus();},
    createGoalRecord(...args){calls.push(args);return result.promise;},
    refreshGoals(){},updateScheduleSummary(){},
  },["initScheduleGoalDialog"]);
  ui.initScheduleGoalDialog();
  return {ui,field,dialog,calls,feedback,result,focus:()=>focus,
    open:()=>field("new-goal").events.click(),submit:()=>field("form").events.submit({preventDefault(){}})};
}

test("新建绑定的取消和空标题不创建目标，重复提交只创建一次，成功后焦点回到目标",async()=>{
  const d=dialogFixture();
  d.open();
  assert.equal(d.focus(),"input");
  assert.match(d.field("#schedule-goal-room").textContent,/产品讨论/);
  d.field('button[type="button"]').events.click();assert.equal(d.dialog.open,false);
  d.open();d.field("input").value="  ";await d.submit();
  assert.match(d.feedback.at(-1)[1],/标题/);assert.equal(d.calls.length,0);
  d.field("input").value="  验收  ";
  const pending=d.submit();await d.submit();
  let blocked=false;
  d.dialog.events.cancel({preventDefault(){blocked=true;}});
  assert.equal(blocked,true);assert.deepEqual(d.calls,[["验收","room",1]]);
  d.result.resolve({id:"g",title:"验收"});await pending;
  assert.equal(d.dialog.open,false);assert.equal(d.focus(),"goal");
  assert.equal(d.field("goal").value,"g");assert.equal(d.ui.scheduleDraftEdited,true);
  assert.equal(d.field("session").value,"s2");assert.equal(d.field("wall-time").value,"18:45");
  assert.equal(d.field("content").value,"保留内容");
  assert.match(d.feedback.at(-1)[1],/计划尚未创建/);
});

test("创建绑定期间换房不自动改投，失败可重试，标题和计划原稿保留",async()=>{
  const d=dialogFixture();
  d.open(); d.field("input").value="新目标"; d.ui.activeChatRoomId="other";
  await d.submit();assert.equal(d.calls.length,0);assert.equal(d.dialog.open,false);
  d.ui.activeChatRoomId="room";d.open();d.field("input").value="新目标";
  const pending=d.submit();d.ui.activeChatRoomId="other";d.result.resolve({id:"g"});await pending;
  assert.equal(d.field("goal").value,"");assert.match(d.feedback.at(-1)[1],/手动选择/);
  const fail=dialogFixture();
  fail.open();fail.field("input").value="标题原稿";
  const failed=fail.submit();fail.result.reject(new Error("保存失败"));await failed;
  assert.equal(fail.dialog.open,true);assert.equal(fail.field("input").value,"标题原稿");
  assert.equal(fail.field("input").readOnly,false);
  assert.equal(fail.field('button[type="submit"]').disabled,false);
  assert.equal(fail.field("content").value,"保留内容");
  assert.match(fail.feedback.at(-1)[1],/保存失败/);
});

test("定时草稿和列表互切时回到页首，后台重置不抢焦点",()=>{
  let focused;
  const nodes={};
  const field=name=>nodes[name] ||= {focus(){focused=name;}};
  field("schedule-editor").closest=()=>field("schedule-tab");
  const ui=load({
    document:{querySelector:sel=>field(sel.match(/data-role="([^"]+)"/)[1])},
    scheduleField:field,scheduleDraftEdited:false,updateScheduleSummary(){},resetTaskScheduleForm(){field("session").value="current";},
  },["showScheduleEditor"]);
  field("schedules-panel").scrollTop=510;
  ui.showScheduleEditor(true);
  assert.equal(field("session").value,"current");
  assert.equal(field("schedules-panel").scrollTop,0);assert.equal(focused,"session");
  assert.equal(field("schedule-editor").hidden,false);assert.equal(field("schedule-list-view").hidden,true);
  ui.scheduleDraftEdited=true;ui.showScheduleEditor(false);
  assert.equal(field("new").textContent,"继续编辑");assert.equal(focused,"new");
  assert.equal(field("schedule-editor").hidden,true);assert.equal(field("schedule-list-view").hidden,false);
  field("session").value="draft";ui.showScheduleEditor(true);
  assert.equal(field("session").value,"draft");
  focused="chat";ui.scheduleDraftEdited=false;ui.showScheduleEditor(false,false);
  assert.equal(field("new").textContent,"新建计划");assert.equal(focused,"chat");
  field("schedule-tab").hidden=true;field("schedules-panel").scrollTop=290;
  ui.showScheduleEditor(false);
  assert.equal(field("schedules-panel").scrollTop,290);assert.equal(focused,"chat");
});

test("创建失败保持草稿可编辑，仅在同工程成功后清空表单与筛选", async()=>{
  for(const outcome of ["error","workspace","success"]) {
    const slot=deferred(),events=[],form={},back={},feedback=[];
    const ui=load({
      scheduleRequestId:1,taskScheduleRegistry:{tasks:[]},
      document:{querySelector:()=>form},projectRequestScope:()=>1,projectRequestScopeCurrent:()=>outcome!=="workspace",
      taskSchedulePayloadFromForm:()=>({task_kind:"goal",goal_id:"g",target_session_id:"a",content:"计划原稿",schedule_kind:"daily"}),
      scheduleField:key=>key==="back"?back:{value:"18:30"},setBusy(){},
      requestJson(url,options){events.push([url,JSON.parse(options.body).content]);return slot.promise;},
      showPanelFeedback:(...args)=>feedback.push(args),resetTaskScheduleForm:()=>events.push("reset"),
      showScheduleFeedback:(...args)=>feedback.push(["schedule-feedback",...args]),
      clearScheduleFilters:()=>events.push("clear"),taskRenderSchedules:()=>events.push("list"),
      showScheduleEditor:open=>events.push(open),scheduleRouteLabel:()=>"目标",
    },["taskScheduleCreate"]);
    const currentTarget={};
    const pending=ui.taskScheduleCreate({currentTarget});await ui.taskScheduleCreate({currentTarget});
    assert.equal(form.inert,true);assert.equal(back.disabled,true);
    if(outcome==="error")slot.reject(new Error("不能保存"));else slot.resolve({tasks:[{id:"new"}]});
    await pending;assert.equal(form.inert,false);assert.equal(back.disabled,false);
    assert.deepEqual(events,[["/api/task-schedules","计划原稿"],...outcome==="success"?["reset","clear","list",false]:[]]);
    if(outcome==="error")assert.match(feedback.at(-1)[1],/不能保存/);
    if(outcome==="workspace")assert.equal(feedback.length,0);
  }
});

function goalFixture(action) {
  const calls=[],feedback=[],reviews=[];
  const phase={id:"p/1",title:"校对",status:"running",assigned_session_id:"s1"};
  if (["phase-approve","phase-reject"].includes(action)) phase.human_ack="awaiting";
  const goal={id:"g/1",title:"生成报告",status:"running",phases:[phase]};
  const item={dataset:{goalId:goal.id},getAttribute(){},setAttribute(){},removeAttribute(){}};
  const button={textContent:"操作",dataset:{goalAction:action,phaseId:action.startsWith("phase-")?phase.id:undefined}};
  const event={target:{closest:sel=>sel==="[data-goal-action]"?button:item}};
  const ui=load({
    taskGoals:[goal],goal,phase,event,calls,feedback,reviews,document:{body:{}},pendingPhaseAcks:new Set(),
    projectRequestScope:()=>1,projectRequestScopeCurrent:()=>true,goalPhaseRoleTargetText:()=>"实施者 → s1",
    confirmConsoleAction:async (...args)=>{reviews.push(args);return ui.accept;},
    goalActionFeedback:(...args)=>feedback.push(args),goalPhaseNote:async()=>ui.note,
    refreshGoals(){},refreshHandoffs(){},loadGoalRoles(){},setBusy(){},
    requestJson:async (url,opts)=>{calls.push({url,method:opts.method,body:opts.body&&JSON.parse(opts.body)});return ui.result||{};},
  },["goalReviewKey","taskHandleGoalListClick","goalActionResult"]);
  ui.invoke=()=>ui.taskHandleGoalListClick(event);
  return ui;
}

test("取消输入完成证据或拒绝理由不会修改阶段，确认后才提交给原阶段",async()=>{
  for(const action of ["phase-complete","phase-reject"]) {
    const ui=goalFixture(action);
    ui.note=null;await ui.invoke();
    assert.equal(ui.calls.length,0);
    ui.note="已核对全部文件";await ui.invoke();
    assert.deepEqual(ui.calls,[action==="phase-complete"
      ? {url:"/api/goals/g%2F1/phases/p%2F1/complete",method:"POST",body:{evidence:ui.note}}
      : {url:"/api/goals/g%2F1/phases/p%2F1/ack",method:"POST",body:{approved:false,reason:ui.note}}]);
  }
});

test("取消目标、执行全部、启动循环和人工批准都要复核，确认期间换角色就阻止提交",async()=>{
  for(const action of ["cancel","run-all","loop-start","phase-approve"]) {
    const ui=goalFixture(action);
    ui.accept=false;await ui.invoke();
    assert.equal(ui.calls.length,0);assert.equal(ui.reviews[0][2][0],"生成报告");
    if(action==="cancel")assert.equal(ui.reviews[0][4].cancelLabel,"保留目标");
    ui.confirmConsoleAction=async()=>{ui.phase.assigned_session_id="s2";return true;};
    await ui.invoke();
    assert.equal(ui.calls.length,0);
    assert.match(ui.feedback.at(-1)[1],/重新核对/);
    ui.confirmConsoleAction=async()=>{ui.projectRequestScopeCurrent=()=>false;return true;};
    await ui.invoke();assert.equal(ui.calls.length,0);
  }
});

test("目标列表和任务链共用审批保护，等待回执时不会重复提交或反向拒绝",async()=>{
  const ui = goalFixture("phase-approve"), slot = deferred();
  ui.accept = true;
  const request = ui.requestJson;
  ui.requestJson = async (...args)=>{await request(...args);return slot.promise;};
  const pending=ui.invoke();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.pendingPhaseAcks.size,1);
  await ui.invoke();
  ui.event.target.closest("[data-goal-action]").dataset.goalAction="phase-reject";
  ui.note="不能同时拒绝";
  await ui.invoke();
  assert.deepEqual(ui.calls,[{url:"/api/goals/g%2F1/phases/p%2F1/ack",method:"POST",body:{approved:true,reason:null}}]);
  slot.resolve({});await pending;
  assert.equal(ui.pendingPhaseAcks.size,0);
  ui.phase.human_ack="approved";await ui.invoke();
  assert.equal(ui.calls.length,1);assert.match(ui.feedback.at(-1)[1],/不需要审批/);
  ui.phase.human_ack="awaiting";ui.goal.status="completed";await ui.invoke();
  assert.equal(ui.calls.length,1);
});

test("任务链刷新只替换变化的列表，保留滚动和焦点，不刷新其他目标的弹窗",()=>{
  let writes=0,focused;
  const phaseButton={dataset:{phaseId:"p",goalAction:"phase-reject"},focus(){focused="reject";}};
  const list={
    scrollTop:420,contains:node=>node===phaseButton,
    set innerHTML(value){writes++;this.scrollTop=0;},
    querySelectorAll:()=>[phaseButton],focus(){focused="list";},
  };
  const jump={}, title={};
  const chain={dataset:{goalId:"g"},querySelector:s=>s===".task-chain-list"?list:s==="[data-chain-title]"?title:jump};
  const ui=load({
    goalChainTemplates:new WeakMap(),taskGoals:[{id:"g",title:"核对目标"}],
    document:{activeElement:phaseButton,querySelector:()=>chain},
    taskChainSummaryHeadHtml:()=>"",goalTaskChainRows:goal=>[goal.title],
  },["refreshOpenGoalTaskChain"]);
  ui.refreshOpenGoalTaskChain("other");assert.equal(writes,0);
  ui.refreshOpenGoalTaskChain("g");assert.equal(writes,1);
  assert.equal(title.textContent,"核对目标");assert.equal(list.scrollTop,420);assert.equal(focused,"reject");
  assert.equal(jump.hidden,false);assert.match(jump.textContent,/1/);
  ui.refreshOpenGoalTaskChain();assert.equal(writes,1);
  ui.taskGoals[0].title="目标更新";list.querySelectorAll=()=>[];
  ui.refreshOpenGoalTaskChain();assert.equal(writes,2);
  assert.equal(jump.hidden,true);assert.equal(list.scrollTop,420);assert.equal(focused,"list");
});

test("批量运行和循环各使用一次确认的步数，状态查询只读并显示进度",async()=>{
  for(const [action,path,steps] of [["run-all","run-all",8],["loop-start","loop/start",20]]) {
    const ui=goalFixture(action);ui.accept=true;await ui.invoke();
    assert.match(ui.reviews[0][1],new RegExp(steps+" 步"));
    assert.deepEqual(ui.calls,[{url:"/api/goals/g%2F1/"+path,method:"POST",body:{max_steps:steps}}]);
  }
  const ui=goalFixture("loop-status");ui.result={running:true,completed_steps:6,max_steps:20};
  await ui.invoke();
  assert.equal(ui.calls[0].method,"GET");assert.match(ui.feedback[0][1],/循环运行中 · 6 \/ 20 步/);
  ui.requestJson=async()=>{throw new Error("服务不可用");};
  await ui.invoke();
  assert.match(ui.feedback.at(-1)[1],/服务不可用/);
  assert.equal(ui.feedback.at(-1)[2],true);
});

test("任务链摘要使用中文和本目标的统计，待审批优先，成功率只计算已结束阶段",()=>{
  const ui=load({
    taskScheduleRegistry:{due_count:41},goalUpdatedAt:()=>0,taskTodoTimeText:()=>"--:--",
    escapeHtml:s=>String(s),taskChainPhaseStatusMeta:()=>({label:"执行中"}),
    taskTodoStatusMeta:status=>({label:status==="awaiting"?"待审批":"运行中"}),
    mergedRuntimeTaskItems(){throw new Error("不能混入其他后台任务");},
    taskCardVisibleGoals(){throw new Error("不能混入其他目标");},
  },["goalRoleDisplay","goalStatusDisplay","compactGoalText","taskCardActivePhase","taskCardSummaryText",
    "collectTaskTodoItems","taskStatusSnapshot","taskChainSummaryHeadHtml"]);
  const goal={title:"当前目标",status:"running",phases:[
    {title:"前置分析",status:"completed"},
    {title:"整理文件",assigned_role:"implementer",status:"running"},
    {title:"结果复核",status:"pending",human_ack:"awaiting"},
  ]};
  const markup=ui.taskChainSummaryHeadHtml({goal});
  assert.match(markup,/实施者 · 整理文件 · 执行中/);
  assert.match(markup,/100%（1\/1）/);assert.match(markup,/待审批/);
  assert.doesNotMatch(markup,/41 项|前置分析|implementer/);
  const items=ui.collectTaskTodoItems([goal],[]);
  assert.equal(items[0].name,"结果复核");
  goal.status="paused";
  assert.equal(ui.taskStatusSnapshot([goal],[]).completed,1);
  assert.match(ui.taskCardSummaryText({activeGoal:goal}),/已暂停/);
  goal.phases.shift();
  assert.match(ui.taskChainSummaryHeadHtml({goal}),/暂无结果/);
});

test("第七阶段的审批直接可见，标题、事件和阶段文字不注入 HTML",()=>{
  const ui=load({
    chatRoomRegistry:{rooms:[]},taskChainPhaseStatusMeta:status=>({label:status}),
    goalPhaseRoleTargetText:()=>"<执行者>",escapeHtml:s=>String(s).replaceAll("<","&lt;").replaceAll(">","&gt;"),
    taskChainReadableDetailText:value=>value,goalRoleDisplay:value=>value,
  },["goalPhaseVerdictBadge","goalPhaseAckControls","goalCardMarkup","goalTaskChainProgress","goalTaskChainRows"]);
  const goal={title:"<img>",status:"running",recent_events:[{message:"<script>"}],
    phases:Array.from({length:7},(_,i)=>({id:String(i+1),title:"<阶段>",status:"pending",human_ack:i===6?"awaiting":null}))};
  const html=ui.goalCardMarkup(goal);
  assert.match(html,/class="goal-phases" open/);
  assert.match(html,/1 项待审批/);
  assert.match(html,/data-goal-action="phase-approve" data-phase-id="7"/);
  assert.match(html,/data-goal-action="phase-reject" data-phase-id="7"/);
  assert.doesNotMatch(html,/<script>|<阶段>|<执行者>|<img>/);
  const chain=ui.goalTaskChainRows({...goal,recent_events:[]}).join("");
  assert.match(chain,/data-goal-action="phase-approve" data-phase-id="7"/);
  assert.match(chain,/data-goal-action="phase-reject" data-phase-id="7"/);
  assert.doesNotMatch(chain,/data-goal-ack|<阶段>|<执行者>|<img>/);
  goal.status="cancelled";
  assert.doesNotMatch(ui.goalTaskChainRows({...goal,recent_events:[]}).join(""),/data-goal-action/);
  assert.doesNotMatch(ui.goalCardMarkup(goal),/data-goal-action="(goal-pause|cancel|phase-approve|run-all)"/);
});
