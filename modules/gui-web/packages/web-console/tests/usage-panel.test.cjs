// 使用实际的统计模块，手动控制返回顺序，确保切换筛选或聊天室后不会显示旧数据。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname,"../src/chat_experience.js"),"utf8");

class Element {
  constructor() {
    this.nodes = []; this.dataset = {}; this.style = {}; this.hidden = false;
  }
  set textContent(value) { this.nodes = [String(value)]; }
  get textContent() { return this.nodes.map(node => node.textContent ?? node).join(""); }
  append(...nodes) { this.nodes.push(...nodes); }
  replaceChildren(...nodes) { this.nodes = nodes; }
  setAttribute(name,value) { this[name] = value; }
  querySelector() { return this.roomOption; }
}

function harness(room = "r/1") {
  const requests = [];
  const fields = Object.fromEntries(["usage-scope","usage-period","usage-meter-mode","chat-usage-meter","chat-usage-list",
    "usage-details","usage-status","usage-context","chat-usage-note","chat-room-title","overview-workspace-label"].map(id=>[id,new Element()]));
  fields["usage-scope"].value = "room";
  fields["usage-scope"].roomOption = {};
  fields["usage-period"].value = "0";
  fields["chat-room-title"].textContent = "讨论区";
  fields["overview-workspace-label"].textContent = "工程甲";
  fields["usage-meter-mode"].value = "both";
  const scope = {
    window:{}, document:{querySelector:q=>fields[q.match(/data-role="([^"]+)"/)?.[1]],createElement:()=>new Element()},
    activeChatRoomId:room, activeWorkspaceKey:"project-1", chatToolWindowId:"usage", URLSearchParams,
    requestJson:url=>new Promise((resolve,reject)=>requests.push({url,resolve,reject})),
  };
  vm.runInNewContext(source,scope);
  return {scope,requests,fields,meter:fields["chat-usage-meter"],list:fields["chat-usage-list"],refresh:scope.window.CoolzhuChatExperience.refreshUsage};
}

const report = {
  summary:{known_total_tokens:1900,unknown_requests:3,requests:11,failed:1,tokens_per_second:22.6,ttft_ms:123,timed_requests:7},
  models:[{key:"小用量",known_total_tokens:100,requests:3},{key:"主要模型",known_total_tokens:1800,requests:8}],
  media:[{kind:"image",jobs:1,units:2,known_cost_jobs:0}],note:"示例回执",
};

test("同一房间全部时间只读一次，显示已知用量与未上报数，按用量排序且不混入媒体", async () => {
  const h = harness();
  const pending = h.refresh();
  assert.equal(h.requests.length,1);
  assert.equal(h.requests[0].url,"/api/usage?room_id=r%2F1");
  h.requests[0].resolve(report);
  await pending;
  assert.match(h.meter.textContent,/已知 1,900 token · 平均 22.6 tok\/s/);
  assert.match(h.meter.title,/3 次请求未完整/);
  assert.match(h.list.textContent,/3 次未完整上报.+主要模型.+小用量/);
  assert.doesNotMatch(h.list.textContent,/工程媒体/);
  assert.equal(h.fields["usage-context"].textContent,"聊天室 · 讨论区");
  assert.equal(h.fields["usage-details"].hidden,false);
});

test("时间筛选的较慢响应不覆盖新结果和聊天栏累计值，工程无对话记录仍显示媒体回执", async () => {
  const h = harness();
  h.fields["usage-period"].value = "24";
  const old = h.refresh();
  assert.equal(h.requests[1].url,"/api/usage?hours=24&room_id=r%2F1");
  h.fields["usage-period"].value = "168";
  h.fields["usage-scope"].value = "workspace";
  const current = h.refresh({meter:false});
  assert.equal(h.requests.length,3);
  assert.equal(h.requests[2].url,"/api/usage?hours=168");
  h.requests[2].resolve({...report,summary:null});
  await current;
  h.requests[0].resolve(report);
  h.requests[1].resolve(report);
  await old;
  assert.match(h.meter.textContent,/1,900/);
  assert.match(h.list.textContent,/暂无对话用量记录.+工程媒体生成.+图像.+2 个产物/);
  assert.doesNotMatch(h.list.textContent,/主要模型/);
  assert.equal(h.fields["usage-context"].textContent,"工程 · 工程甲");
  assert.equal(h.fields["usage-details"].hidden,true);
});

test("无房间时只读取工程，隐藏用量时关闭面板不会另发请求", async () => {
  const h = harness(null);
  const pending = h.refresh();
  assert.equal(h.fields["usage-scope"].roomOption.disabled,true);
  assert.equal(h.fields["usage-scope"].value,"workspace");
  assert.equal(h.requests[0].url,"/api/usage?hours=0");
  h.requests[0].resolve({});
  await pending;
  h.scope.activeChatRoomId = "r2";
  h.fields["usage-meter-mode"].value = "hidden";
  await h.refresh({panel:false});
  assert.equal(h.requests.length,1);
});

test("跨工程迟到的结果无法覆盖新统计，异常重试清理旧图表和旧提示", async () => {
  const h = harness();
  const pending = h.refresh();
  h.scope.activeWorkspaceKey = "project-2";
  const current = h.refresh();
  h.requests[1].reject(new Error("请求失败"));
  await current;
  h.requests[0].resolve(report);
  await pending;
  assert.match(h.meter.textContent,/重试/);
  assert.match(h.fields["usage-status"].textContent,/请求失败/);
  assert.equal(h.list.textContent,"");
  const retry = h.refresh();
  h.requests[2].resolve({summary:null});
  await retry;
  assert.equal(h.meter.textContent,"暂无用量");
  assert.equal(h.fields["usage-status"].hidden,true);
  assert.equal(h.fields["chat-usage-note"].textContent,"");
});
