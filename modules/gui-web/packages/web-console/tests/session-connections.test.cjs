// 验证现有模型表单的连接切换、凭据隔离、保存和查询失败行为。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const brandAvatars = require("../src/brand_avatars.js");

class Element {
  constructor(dataset = {}) {
    this.dataset = dataset; this.value = ""; this.checked = false;
    this.hidden = false; this.disabled = false; this.required = false;
    this.events = new Map(); this.children = []; this.label = { hidden: false };
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  set innerHTML(html) {
    this.html = html;
    const values = [...html.matchAll(/<option value="([^"]*)"/g)].map(match => match[1]);
    if (values.length) this.value = values[0];
  }
  get innerHTML() { return this.html; }
  addEventListener(name, listener) { this.events.set(name, listener); }
  removeEventListener(name) { this.events.delete(name); }
  replaceChildren() { this.children = []; this.value = ""; }
  append(node) { this.children.push(node); if (!this.value) this.value = node.value; }
  closest(selector) { return selector === "label" ? this.label : this; }
  contains() { return true; }
  reportValidity() { return true; }
  dispatchEvent() {}
  setAttribute(name, value) { this[name] = value; }
}

function harness(protocol = "openai_chat_completions", sessionOverrides = {}, parameterOverrides = {}) {
  const elements = new Map(), actions = new Map(), calls = [], avatars = [];
  const container = new Element();
  Object.defineProperty(container, "innerHTML", {set(html) {
    for (const match of html.matchAll(/data-ms="([^"]+)"/g)) elements.set(match[1], new Element({ ms: match[1] }));
    for (const match of html.matchAll(/data-ms-action="([^"]+)"/g)) actions.set(match[1], new Element({ msAction: match[1] }));
    for (const match of html.matchAll(/data-ms-avatar="([^"]+)"/g)) avatars.push(new Element({ msAvatar: match[1] }));
    for (const match of html.matchAll(/<select data-ms="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) elements.get(match[1]).innerHTML = match[2];
  }});
  container.querySelector = selector => {
    const key = selector.match(/data-ms="([^"]+)"/);
    const action = selector.match(/data-ms-action="([^"]+)"/);
    return key ? elements.get(key[1]) : action ? actions.get(action[1]) : null;
  };
  container.querySelectorAll = selector => selector === "[data-ms-avatar]" ? avatars : [];
  let snapshot = {
    configuration_revision: 7, backend_kind: protocol === "openai_subscription" ? "openai_subscription" : "llm_http",
    protocol, base_url: protocol === "openai_subscription" ? "" : "https://api.example.com/v1",
    session: {id: "s1",name: "测试会话",model: "saved-model",model_type: "text",provider: protocol === "openai_subscription" ? "openai_subscription" : "custom",reasoning_effort: "auto",...sessionOverrides},
    parameters: {protocol, backend_kind: protocol === "openai_subscription" ? "openai_subscription" : "llm_http",...parameterOverrides},
  };
  let discoveryError = false;
  let vision = { agents:[] };
  let localLookup = async () => ({ services:[{role:"chat", port:9321, running:false}] });
  const fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({url,body});
    if (url === "/api/agents/understanding") return {ok:true,json:async () => vision};
    if (url === "/api/config/vision-agent") return {ok:true,json:async () => ({session:{id:body.agent_id}})};
    if (url === "/api/local-models/status") return {ok:true,json:localLookup};
    if (url === "/api/backends/openai/status") return {ok:true,json:async () => ({logged_in:false})};
    if (url.endsWith("/models") || url.endsWith("/discover")) {
      if (discoveryError) return {ok:false,status:502,json:async () => ({error:"CLI 查询失败"})};
      return {ok:true,json:async () => ({provider_hint:"OpenAI",models:[{id:"discovered-model",name:"账号模型",image_input:null}],complete:true,warnings:["任务执行尚未就绪"]})};
    }
    if (url === "/api/sessions") return {ok:true,json:async () => ({sessions:[snapshot.session],active_session_id:"s1"})};
    if (body) snapshot = {...snapshot, base_url:body.parameters.base_url, protocol:body.parameters.protocol,backend_kind:body.parameters.backend_kind,parameters:body.parameters,session:{...snapshot.session,...body.session}};
    return {ok:true,json:async () => snapshot};
  };
  const window = {location:{href:"http://127.0.0.1:8765/"},CoolzhuBrandAvatars:brandAvatars,confirm:() => true};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../src/model_settings.js"),"utf8"), {
    window,document:{createElement:() => new Element()},fetch,URL,AbortController,setTimeout,clearTimeout,CustomEvent:class {},setWuxiaIconOnly() {},
  });
  const api = window.CoolzhuModelSettings.mount(container);
  return {
    elements,actions,calls,api,avatars,window,
    setVision(data) { vision = data; },
    onLocal(fn) { localLookup = fn; },
    failDiscovery:() => {discoveryError = true;},
    change(key,value) { elements.get(key).value = value; container.events.get("change")({target:elements.get(key)}); },
    click(action) { container.events.get("click")({target:actions.get(action)}); },
    chooseProvider(msProvider) { container.events.get("click")({target:new Element({msProvider})}); },
    chooseAccess(msAccess) { container.events.get("click")({target:new Element({msAccess})}); },
    chooseAvatar(path) { container.events.get("click")({target:avatars.find(node => node.dataset.msAvatar === path)}); },
    save() { return elements.get("form").events.get("submit")({preventDefault() {}}); },
  };
}
const settle = async () => { for (let i=0;i<5;i++) await new Promise(resolve => setImmediate(resolve)); };

test("插件连接跳到独立新会话，拒绝放弃草稿时不改名、不带走密钥也不自动提交", async t => {
  const h = harness("openai_chat_completions");
  t.after(() => h.api.destroy());
  await settle();
  const field = id => h.elements.get(id).value;
  const draft = {name:"OpenCode Zen",baseUrl:"https://opencode.ai/zen/v1"};
  h.change("model","还没写完");
  h.change("api-key","draft-only");
  const prior = h.calls.length;
  h.window.confirm = () => false;
  await h.api.newSession(draft);
  assert.equal(h.api.sessionId,"s1");
  assert.equal(field("model"),"还没写完");
  assert.equal(field("api-key"),"draft-only");
  h.window.confirm = () => true;
  assert.equal(await h.api.newSession(draft),true);
  assert.equal(h.api.sessionId,null);
  assert.equal(h.api.dirty,true);
  assert.equal(field("name"),draft.name);
  assert.equal(field("base-url"),draft.baseUrl);
  assert.equal(field("api-key"),"");
  assert.equal(field("model"),"");
  await h.save();
  assert.deepEqual(h.calls.slice(prior), [{url:"/api/agents/understanding",body:undefined}]);
  assert.match(h.elements.get("status").textContent,/请填写/);
});

test("纯文本可就地选择默认视觉会话，排除自身，保留其他参数草稿", async t => {
  const h = harness();
  t.after(() => h.api.destroy());
  await settle();
  const field = name => h.elements.get(name);
  h.change("supports-multimodal","false");
  assert.match(field("vision-hint").textContent,/新建或启用/);
  h.change("model","未保存的名称");
  h.setVision({agents:[
    {session_id:"s1",display_name:"自己",model:"original"},
    {session_id:"s2",display_name:"图片会话",model:"demo"},
  ]});
  h.click("vision-refresh");
  await settle();
  assert.doesNotMatch(field("vision-agent").innerHTML,/自己/);
  assert.match(field("vision-agent").innerHTML,/图片会话/);
  h.change("vision-agent","s2");
  h.click("vision-apply");
  await settle();
  assert.deepEqual(h.calls.filter(c=>c.body),[{url:"/api/config/vision-agent",body:{agent_id:"s2"}}]);
  assert.equal(field("model").value,"未保存的名称");
  assert.equal(h.api.dirty,true);
  assert.equal(field("vision-apply").disabled,true);
  h.change("supports-multimodal","true");
  assert.equal(field("vision").hidden,true);
});

test("本地图片直传提示投影文件，切到纯文本收起提示", async t => {
  const h = harness();
  t.after(()=>h.api.destroy());
  await settle();
  h.onLocal(async()=>({services:[{role:"chat",port:9321}],mmproj:"missing"}));
  h.chooseAccess("local");
  await settle();
  h.change("supports-multimodal","true");
  const hint = h.elements.get("projection");
  assert.equal(hint.hidden,false);
  assert.match(hint.textContent,/mmproj/);
  assert.match(hint.textContent,/不存在/);
  h.change("supports-multimodal","false");
  assert.equal(hint.hidden,true);
});

test("模型会话只保存明示的工具改动，清空工具清单可取消，其他能力保持原值", async t => {
  const h = harness("openai_chat_completions",{},{
    enable_llm_tools:false,llm_tool_exposure:"whitelist",tool_allowlist:["read_file"],
    computer_use_enabled:false, turn_timeout_secs:127,
  });
  t.after(() => h.api.destroy());
  await settle();
  const writes = () => h.calls.filter(call => call.body?.parameters);
  assert.equal(h.elements.get("tool-allowlist").value,"read_file");
  h.change("tool-allowlist"," ");
  h.window.confirm = () => false;
  await h.save();
  assert.equal(writes().length,0);
  assert.equal(h.api.dirty,true);
  h.change("enable-tools","true");
  h.change("tool-allowlist","read_file \nsearch\nsearch\n");
  h.chooseProvider("anthropic");
  h.chooseProvider("custom");
  await h.save();
  assert.equal(writes().length,1);
  const p = writes()[0].body.parameters;
  assert.equal(p.enable_llm_tools,true);
  assert.equal(p.llm_tool_exposure,"whitelist");
  assert.deepEqual(p.tool_allowlist,["read_file","search"]);
  assert.equal(p.computer_use_enabled,false);
  assert.equal(p.turn_timeout_secs,127);
});

test("仅改模型时不把未指定和显式空工具清单相互转换", async t => {
  for (const value of [null,[]]) {
    const h = harness("openai_chat_completions",{},{tool_allowlist:value});
    t.after(() => h.api.destroy());
    await settle();
    h.change("model","another");
    await h.save();
    const p = h.calls.find(call => call.body?.parameters).body.parameters;
    assert.deepEqual(p.tool_allowlist,value);
    assert.equal(p.enable_llm_tools,undefined);
  }
});

test("显式空清单可主动恢复默认工具，必须在保存时确认，取消保留草稿", async t => {
  const h = harness("openai_chat_completions",{},{tool_allowlist:[]});
  t.after(() => h.api.destroy());
  await settle();
  const field = key => h.elements.get(key);
  assert.equal(field("restore-tools-label").hidden,false);
  h.change("tool-allowlist","Skill");
  assert.equal(field("restore-tools-label").hidden,true);
  h.change("tool-allowlist","");
  field("restore-tools").checked = true;
  h.change("restore-tools","on");
  assert.equal(field("tool-allowlist").disabled,true);
  h.chooseProvider("anthropic");
  assert.equal(field("restore-tools").checked,false);
  h.chooseProvider("custom");
  assert.equal(field("restore-tools").checked,true);
  h.window.confirm = () => false;
  await h.save();
  assert.equal(h.calls.filter(call => call.body?.parameters).length,0);
  assert.equal(h.api.dirty,true);
  h.window.confirm = () => true;
  await h.save();
  assert.equal(h.calls.find(call => call.body?.parameters).body.parameters.tool_allowlist,null);
  assert.equal(field("restore-tools-label").hidden,true);
  assert.equal(field("tool-allowlist").disabled,false);
});

test("重复点接入页签不重置表单，切换提供方与订阅后各自恢复模型、地址和临时密钥", async (t) => {
  const h = harness("openai_chat_completions",{provider:"openrouter"});
  t.after(() => h.api.destroy());
  await settle();
  const field = key => h.elements.get(key).value;
  h.change("model","router-draft");
  h.change("api-key","router-example");
  h.chooseAccess("api");
  h.chooseProvider("openrouter");
  assert.equal(field("model"),"router-draft");
  assert.equal(field("base-url"),"https://api.example.com/v1");
  h.chooseProvider("anthropic");
  assert.equal(field("model"),"");
  assert.equal(field("api-key"),"");
  h.change("model","other-draft");
  h.change("api-key","other-example");
  h.change("base-url","https://other.example.com");
  h.chooseAccess("subscription");
  assert.equal(field("api-key"),"");
  h.chooseAccess("api");
  assert.equal(field("model"),"other-draft");
  assert.equal(field("base-url"),"https://other.example.com");
  assert.equal(field("api-key"),"other-example");
  h.chooseProvider("openrouter");
  assert.equal(field("model"),"router-draft");
  assert.equal(field("api-key"),"router-example");
  h.click("undo");
  assert.equal(field("model"),"saved-model");
  assert.equal(field("api-key"),"");
  assert.equal(h.elements.get("dirty").hidden,true);
  h.chooseProvider("anthropic");
  assert.equal(field("model"),"");
  assert.equal(field("api-key"),"");
  assert.ok(!h.calls.some(call => call.body));
});

test("换地址或提供方查询模型目录时不沿用已保存的密钥", async (t) => {
  const h = harness("openai_chat_completions",{provider:"openrouter"});
  t.after(() => h.api.destroy());
  await settle();
  async function discover() {
    h.click("discover");
    await settle();
    return h.calls.filter(call => call.url.endsWith("/discover")).at(-1).body;
  }
  assert.equal((await discover()).use_saved_key,true);
  h.change("base-url","https://other.example.com");
  assert.equal((await discover()).use_saved_key,false);
  h.change("api-key","router-example");
  h.chooseProvider("anthropic");
  const body = await discover();
  assert.equal(body.use_saved_key,false);
  assert.ok(!body.api_key);
});

test("原有 HTTP 模型发现仍走原目录接口和一次性密钥", async () => {
  const h = harness("openai_chat_completions"); await settle();
  h.elements.get("api-key").value = "http-key";
  h.click("discover"); await settle();
  const query = h.calls.find(call => call.url === "/api/models/discover");
  assert.equal(query.body.api_key,"http-key");
  assert.equal(query.body.protocol,"openai_chat_completions");
  assert.equal(query.body.base_url,"https://api.example.com/v1");
  h.api.destroy();
});

test("生成设置使用独立协议并清除对话采样参数", async () => {
  const h=harness("openai_chat_completions");await settle();
  h.elements.get("temperature").value="0.4";h.elements.get("context").value="8192";
  h.change("model-type","image");
  assert.equal(h.elements.get("protocol").value,"openai_images_generations");
  h.elements.get("gen-n").value="2";await h.save();
  const saved=h.calls.findLast(call=>call.body?.parameters)?.body.parameters;
  assert.equal(saved.protocol,"openai_images_generations");assert.equal(saved.generation.parameters.n,2);
  assert.equal(saved.temperature,null);assert.equal(saved.context_window,0);
  h.api.destroy();
});

test("旧武侠头像在设置页恢复自动 Q 版品牌头像，图库选择可保存", async () => {
  const h = harness("openai_chat_completions", {model:"deepseek-chat",avatar:"assets/avatars/wuxia-v3/bamboo-swordsman.png"});
  await settle();
  assert.equal(h.api.dirty,false);
  assert.equal(h.elements.get("avatar").value,"");
  assert.equal(h.elements.get("avatar-preview").src,"assets/avatars/brand-v1/deepseek.png");
  assert.match(h.elements.get("avatar").innerHTML,/DeepSeek 鲸鱼娘/);
  assert.doesNotMatch(h.elements.get("avatar").innerHTML,/wuxia|自定义头像/);
  h.change("model","claude-sonnet-4");
  assert.equal(h.elements.get("avatar-preview").src,"assets/avatars/brand-v1/claude.png");
  await h.save();
  assert.equal(h.calls.findLast(call => call.body?.session)?.body.session.avatar,"");
  const choice = "assets/avatars/brand-v1/deepseek.png";
  assert.equal(h.avatars.length,8);
  h.chooseAvatar(choice);
  assert.equal(h.elements.get("avatar-preview").src,choice);
  assert.equal(h.avatars.find(node => node.dataset.msAvatar === choice)["aria-pressed"],"true");
  await h.save();
  assert.equal(h.calls.findLast(call => call.body?.session)?.body.session.avatar,choice);
  h.api.destroy();
});

test("用户上传的自定义头像在更换模型及保存后保持原样", async () => {
  const custom = "/api/sessions/avatars/uploaded-whale.png";
  const h = harness("openai_chat_completions", {model:"deepseek-chat",avatar:custom});
  await settle();
  h.change("model","glm-4.6");
  assert.equal(h.elements.get("avatar-preview").src,custom);
  assert.equal(h.elements.get("avatar").value,custom);
  await h.save();
  assert.equal(h.calls.findLast(call => call.body?.session)?.body.session.avatar,custom);
  h.api.destroy();
});

test("新版 Agnes 视频表单提供时长与分辨率并禁用旧帧参数", async () => {
  const h = harness("openai_videos", {model:"agnes-video-2.5-flash",model_type:"video"});
  await settle();
  assert.equal(h.elements.get("gen-width").disabled,true);
  assert.equal(h.elements.get("gen-num_frames").label.hidden,true);
  assert.equal(h.elements.get("gen-duration").disabled,false);
  assert.equal(h.elements.get("gen-duration").min,"4");
  assert.equal(h.elements.get("gen-duration").max,"12");
  h.elements.get("gen-duration").value="5";
  h.elements.get("gen-size").value="720P";
  await h.save();
  assert.deepEqual(h.calls.findLast(call => call.body?.parameters)?.body.parameters.generation.parameters,{duration:5,size:"720P"});
  h.api.destroy();
});

test("新建默认读取本地服务实际端口，不启动服务，回读仍在本地模型", async t => {
  const h = harness();
  t.after(() => h.api.destroy());
  await settle();
  await h.api.select(null);
  await settle();
  const field = key => h.elements.get(key);
  assert.equal(field("model").value, "coolzhu-model");
  assert.equal(field("base-url").value, "http://127.0.0.1:9321/v1");
  assert.equal(field("local-service").hidden, false);
  assert.equal(field("api-providers").hidden, true);
  assert.equal(field("discovery").hidden, true);
  h.change("name", "本机");
  await h.save();
  const {body} = h.calls.find(call => call.url === "/api/sessions/model-settings");
  assert.equal(body.session.provider, "custom");
  assert.equal(body.parameters.backend_kind, "llm_http");
  assert.equal(body.parameters.base_url, "http://127.0.0.1:9321/v1");
  assert.equal(field("local-service").hidden, false);
  assert.ok(!h.calls.some(call => call.url.endsWith("/switch")));
});

test("本地服务地址迟到时不覆盖 API 草稿，保存本地会话不夹带 API 密钥", async t => {
  const h = harness();
  t.after(() => h.api.destroy());
  await settle();
  let release;
  h.onLocal(() => new Promise(resolve => { release=resolve; }));
  h.change("api-key", "draft-key");
  h.chooseAccess("local");
  await settle();
  assert.equal(h.elements.get("api-key").value,"");
  h.change("base-url","http://localhost:7700/v1");
  h.chooseAccess("api");
  release({services:[{role:"chat",port:7788}]});
  await settle();
  assert.equal(h.elements.get("base-url").value,"https://api.example.com/v1");
  assert.equal(h.elements.get("api-key").value,"draft-key");
  h.chooseAccess("local");
  assert.equal(h.elements.get("base-url").value,"http://localhost:7700/v1");
  await h.save();
  const saved = h.calls.find(call => call.url.endsWith("model-settings") && call.body);
  assert.equal(saved.body.session.api_key_ref,"");
  assert.ok(!JSON.stringify(saved).includes("draft-key"));
});

test("本地地址不能写为远程服务，草稿留在表单中", async t => {
  const h = harness();
  t.after(() => h.api.destroy());
  await settle();
  h.chooseAccess("local");
  h.change("base-url","https://example.org/v1");
  await settle();
  await h.save();
  assert.equal(h.elements.get("base-url").value,"https://example.org/v1");
  assert.match(h.elements.get("status").textContent,/远程地址/);
  assert.ok(!h.calls.some(call => call.body));
});

test("订阅只走 OpenAI 账号目录，切换时清除 HTTP 覆盖和工具，不传密钥", async t => {
  const h = harness();
  t.after(() => h.api.destroy());
  await settle();
  h.change("api-key","do-not-send");
  h.change("temperature","0.4");
  h.chooseAccess("subscription");
  h.click("discover");
  await settle();
  assert.equal(h.elements.get("openai-auth").hidden,false);
  assert.equal(h.elements.get("api-providers").hidden,true);
  assert.equal(h.elements.get("api-key").disabled,true);
  assert.equal(h.elements.get("base-url").required,false);
  assert.ok(h.calls.some(call => call.url === "/api/backends/openai/models"));
  h.change("model","discovered-model");
  await h.save();
  const saved = h.calls.find(call => call.url.endsWith("model-settings") && call.body);
  assert.equal(saved.body.expected_revision,7);
  assert.equal(saved.body.session.provider,"openai_subscription");
  assert.equal(saved.body.session.api_key_ref,"");
  assert.equal(saved.body.parameters.backend_kind,"openai_subscription");
  assert.equal(saved.body.parameters.protocol,"openai_subscription");
  assert.equal(saved.body.parameters.temperature,null);
  assert.equal(saved.body.parameters.base_url,null);
  assert.equal(saved.body.parameters.supports_multimodal,null);
  assert.deepEqual(saved.body.parameters.tool_allowlist,[]);
  assert.ok(!JSON.stringify(h.calls).includes("do-not-send"));
  h.chooseAccess("api");
  assert.equal(h.elements.get("base-url").required,true);
  assert.equal(h.elements.get("temperature").disabled,false);
});

test("安装包界面只提供三种接入方式，已停用旧插件、登录和工具桥", () => {
  const src = name => fs.readFileSync(path.join(__dirname,"../src",name),"utf8");
  const editor = src("model_settings.js");
  assert.deepEqual([...editor.matchAll(/data-ms-access="([^"]+)"/g)].map(m => m[1]),["local","api","subscription"]);
  for (const file of ["../index.html","app.js","chat_experience.js","static_resource_contract.rs","model_settings.js","model_settings.css","jade_controls.css","styles.css"]) {
    assert.doesNotMatch(src(file), /devin/i, file);
  }
  assert.doesNotMatch(src("main.rs"), /mod devin_|devin_plugin::|devin_acp::/);
  assert.doesNotMatch(src("extension_market.rs"), /devin/i);
});
