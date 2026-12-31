// 在隔离页面运行真实发送、刷新和中断函数。只替换网络、DOM 和无关渲染器。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const src = path.join(__dirname, "../src");
const app = fs.readFileSync(path.join(src, "app.js"), "utf8").replaceAll("\r\n", "\n");
const noop = () => {};
const started = 'event: started\ndata: {"turn_id":"T"}\n\n';
const done = 'event: done\ndata: {"status":"completed","tasks":[]}\n\n';
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};

function page() {
  const posts = [], reads = [], messages = [], effects = [];
  const ctx = vm.createContext({
    window: {}, document: { querySelector: selector => selector.includes("message-input") ? { value: "hello" } : null },
    URL, URLSearchParams, location: { origin: "http://local.invalid" }, AbortController,
    TextDecoder, ReadableStream, Response, crypto: webcrypto, console: { warn: noop, error: noop },
    activeWorkspaceId: "ws-1", activeWorkspaceKey: "display-path", projectWorkspaceGeneration: 0, projectWorkspaceScope: "path",
    activeSessionId: "S", activeChatRoomId: "B", activeChatAbortController: null, activeServerTurnId: null,
    chatRoomSwitchSerial: 0, chatRequestSerials: new Map(), chatHistorySync: null,
    actionButtons: new Map(), selectedMessageIds: new Set(), pendingFileAttachments: [],
    activeComposerDraft: {key:"draft", attachments:[]}, composerDraftKey: () => "draft",
    composerNotice:noop, clearComposerNotice:noop, DOMException,
    chatToolWindowId: "", getSelectedAgentIds: () => ["S"], agentTargetSelectionError: () => null,
    triggerComposerSignalWave: noop, setSendButtonRunning: noop, uploadComposerAttachments: async () => [],
    attachmentsFromText: () => [], resetComposerSelection: noop, clearChatStreamingMarkers: () => effects.push("clear"),
    taskGoals: [], renderTaskList: () => effects.push("tasks"),
    taskRenderGoals: noop, syncTaskCardFromGoals: noop, mergedRuntimeTaskItems: () => [],
    syncGoalRefreshPolling: noop, refreshOpenGoalTaskChain: noop,
    renderChatRoster: () => effects.push("roster"), renderHandoffList: noop,
    taskRenderHandoffSummary: noop, chatRoster: {}, chatHandoffs: [], fusionTaskItems: [],
    memoryWindowNormalizeMode: noop, memoryWindowRenderMode: noop, memoryWindowBeads: [],
    memoryWindowSetBeads: () => effects.push("beads"), isGoalPhaseMessage: () => false,
    upsertMessage: message => messages.push(message), addMessage: message => messages.push(message),
    posts, reads, messages, effects,
    respond: () => new Response(started + done),
    fetch: async (url, options) => {
      posts.push({ url, payload: JSON.parse(options.body) });
      return ctx.respond(options.signal);
    },
    read: url => url.startsWith("/api/goals?") ? { goals: ctx.goals || [] } : {},
    requestJson: async (url, init = {}) => {
      if (init.method === "POST") {
        posts.push({ url, payload: JSON.parse(init.body) });
        return { messages: [], tasks: [] };
      }
      reads.push(url);
      return ctx.read(url);
    },
  });
  const delivery = path.join(src, "chat_delivery.js");
  vm.runInContext(fs.readFileSync(delivery, "utf8"), ctx);
  for (const name of [
    "sendMessage", "streamChat", "handleChatStreamEvent", "refreshGoals",
    "assertComposerSubmissionCurrent", "acceptComposerSubmission",
    "refreshActiveBeads", "loadSessionBeads",
    "sendMessageFallback", "shouldRenderCompletedMessage", "refreshChatCollaboration", "refreshFusionTasks", "projectRequestScope",
    "projectRequestScopeCurrent", "setActiveChatRoom", "chatViewScope", "refreshAfterChat", "reportChatDeliveryFailure",
  ]) {
    const match = app.match(new RegExp("^(?:async )?function " + name + "[(]", "m"));
    assert.ok(match, "页面函数缺失 " + name);
    vm.runInContext(app.slice(match.index, app.indexOf("\n}", match.index) + 2), ctx, { filename: name });
  }
  return ctx;
}

test("已完成后记忆刷新失败，不重发，并且继续刷新协作信息", async () => {
  const p = page();
  p.read = url => {
    if (url.endsWith("/beads")) throw Error("刷新失败");
    return {};
  };
  await p.sendMessage();
  assert.deepEqual(p.posts.map(x => x.url), ["/api/chat/send/stream"]);
  assert.ok(p.reads.some(url => url.includes("/roster")));
  assert.ok(p.reads.some(url => url.startsWith("/api/goals?")));
  assert.ok(p.messages.some(item => item.text.includes("刷新")));
  assert.equal(p.activeChatAbortController, null);
});

test("同样内容主动发送两次，提交 ID 各不相同，使用服务端工程标识", async () => {
  const p = page();
  await p.sendMessage();
  await p.sendMessage();
  assert.equal(p.posts.length, 2);
  const [a, b] = p.posts.map(entry => entry.payload);
  assert.ok(a.client_message_id && b.client_message_id);
  assert.notEqual(a.client_message_id, b.client_message_id);
  assert.equal(a.expected_workspace_id, "ws-1");
  assert.equal(a.chat_room_id, "B");
});

test("附件上传期间切换工程，即使又回到原工程也不提交", async () => {
  const p = page();
  p.uploadComposerAttachments = async () => { p.projectWorkspaceGeneration += 2; return []; };
  await p.sendMessage();
  assert.equal(p.posts.length, 0);
  assert.equal(p.activeChatAbortController, null);
});

for (const [name, respond] of [
  ["响应头到达前连接丢失", () => { throw Error("offline"); }],
  ["收到 started 后提前断流", () => new Response(started)],
]) {
  test(name + "只查原提交收据，绝不二次写入", async () => {
    const p = page();
    p.respond = respond;
    p.read = () => ({ run_id: "R", turn_id: "T" });
    await p.sendMessage();
    assert.equal(p.posts.length, 1);
    const lookup = new URL(p.reads[0], p.location.origin);
    assert.equal(lookup.pathname, "/api/chat/submissions/" + p.posts[0].payload.client_message_id);
    assert.equal(lookup.searchParams.get("expected_workspace_id"), "ws-1");
    assert.equal(lookup.searchParams.get("chat_room_id"), "B");
    assert.equal(lookup.searchParams.get("session_id"), "S");
    assert.deepEqual(JSON.parse(lookup.searchParams.get("target_agent_ids")), ["S"]);
    assert.ok(p.messages.some(item => item.text.includes("R")));
  });
}

test("服务拒绝和主动中止均不降级重发", async () => {
  for (const respond of [
    () => new Response('{"error":"请求冲突"}', { status: 409 }),
    () => { throw new DOMException("aborted", "AbortError"); },
  ]) {
    const p = page();
    p.respond = respond;
    await p.sendMessage();
    assert.equal(p.posts.length, 1);
    assert.equal(p.reads.length, 0);
    assert.deepEqual(p.effects, ["clear"]);
    assert.equal(p.activeChatAbortController, null);
  }
});

test("B 房间完成普通聊天及刷新不会启动 A 房间的就绪目标", async () => {
  const p = page();
  p.goals = [{ id: "goal-a", chat_room_id: "A", status: "pending", phases: [{ status: "pending" }],
    recent_events: [{ event_type: "goal-role-consultation", payload: { roles_ready: true } }] }];
  await p.sendMessage();
  await p.refreshGoals();
  assert.deepEqual(p.posts.map(entry => entry.url), ["/api/chat/send/stream"]);
  assert.equal(p.taskGoals[0].id, "goal-a");
});

for (const change of ["切房", "切房后返回", "重开同一工程", "同房间后发刷新"]) {
  for (const failed of [false, true]) {
    test(change + "后拒收旧的协作和任务" + (failed ? "错误" : "结果"), async () => {
      const p = page(), gate = deferred();
      p.read = () => gate.promise;
      const read = () => Promise.all([p.refreshChatCollaboration(), p.refreshFusionTasks()]);
      const late = read();
      if (change === "切房" || change === "切房后返回") p.setActiveChatRoom("A");
      if (change === "切房后返回") p.setActiveChatRoom("B");
      if (change === "重开同一工程") p.projectWorkspaceGeneration += 2;
      const data = id => ({ members: [id], handoffs: [id], tasks: [id] });
      p.read = () => data("current");
      if (change === "同房间后发刷新") await read();
      else {
        p.chatRoster = data("current");
        p.chatHandoffs = p.fusionTaskItems = ["current"];
      }
      const renders = p.effects.length;
      if (failed) gate.reject(Error("迟到失败"));
      else gate.resolve(data("old"));
      await late;
      assert.equal(p.chatRoster.members[0], "current");
      assert.equal(p.chatHandoffs[0], "current");
      assert.equal(p.fusionTaskItems[0], "current");
      assert.equal(p.effects.length, renders);
    });
  }
}

test("旧房间流仍可识别终帧，不能在新页面写消息或触发刷新", async () => {
  const p = page();
  p.respond = () => {
    p.chatRoomSwitchSerial += 2;
    return new Response(started + 'event: message\ndata: {"id":"old"}\n\n' + done);
  };
  await p.sendMessage();
  assert.deepEqual(p.messages, []);
  assert.deepEqual(p.effects, []);
  assert.deepEqual(p.reads, []);
  assert.equal(p.activeChatAbortController, null);
});

test("终帧跨网络分片且连接未关时立即完成，释放读取器", { timeout: 2000 }, async () => {
  const p = page();
  let cancelled = false;
  p.respond = () => new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode((started + 'event: message\ndata: {"id":"中文"}\n\n' + done).replaceAll("\n", "\r\n"));
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    },
    cancel() { cancelled = true; },
  }));
  await p.sendMessage();
  assert.equal(p.posts.length, 1);
  assert.equal(p.messages[0].id, "中文");
  assert.equal(p.activeChatAbortController, null);
  assert.equal(cancelled, true);
});

test("仅在发送前选择非流式通道，后续刷新失败不产生额外写入", async () => {
  const p = page();
  p.ReadableStream = undefined;
  p.read = url => {
    if (url.endsWith("/beads")) throw Error("刷新失败");
    return {};
  };
  await p.sendMessage();
  assert.deepEqual(p.posts.map(item => item.url), ["/api/chat/send"]);
  assert.ok(p.posts[0].payload.client_message_id);
  assert.ok(p.reads.some(url => url.startsWith("/api/goals?")));
  assert.ok(p.messages.some(item => item.text.includes("刷新")));
});

test("断流查询也失败时明确提示未知，不向新房间补投", async () => {
  const p = page();
  p.respond = () => new Response(started);
  p.read = () => { throw Error("尚无收据"); };
  await p.sendMessage();
  assert.equal(p.posts.length, 1);
  assert.equal(p.reads.length, 1);
  assert.ok(p.messages.some(item => item.text.includes("无法确认") && item.text.includes("未自动重发")));
});

test("延迟回来的收据和面板数据只属于原工程", async () => {
  const p = page();
  p.respond = () => new Response(started);
  p.read = () => { p.projectWorkspaceGeneration++; return { run_id: "old" }; };
  await p.sendMessage();
  assert.deepEqual(p.messages, []);
  const gate = deferred();
  p.read = () => gate.promise;
  const oldView = Promise.all([p.refreshGoals(), p.refreshActiveBeads()]);
  p.projectWorkspaceGeneration++;
  gate.resolve({ goals: [{ id: "old" }], beads: [{ id: "old" }] });
  await oldView;
  assert.deepEqual(p.taskGoals, []);
  assert.deepEqual(p.effects, []);
});

test("非流式完成时按原会话展示正文，工具和推理交给状态栏，过期结果不清理新房间", async () => {
  for (const stale of [false, true]) {
    const p = page();
    p.ReadableStream = undefined;
    const visible = [], status = [];
    p.upsertMessage = (message, options) => visible.push([message.id, options.sessionId]);
    p.window.CoolzhuChatExperience = { intercept: message => status.push(message.kind), streamEvent: noop };
    const original = p.requestJson;
    p.requestJson = async (url, init) => {
      if (init?.method !== "POST") return original(url, init);
      if (stale) p.activeSessionId = "next";
      return { messages: [
        { id: "1", kind: "reasoning" }, { id: "2", kind: "tool-result" }, { id: "3", kind: "assistant-reply" },
      ] };
    };
    await p.sendMessage();
    assert.deepEqual(visible, stale ? [] : [["3", "S"]]);
    assert.deepEqual(status, stale ? [] : ["reasoning", "tool-result"]);
    assert.equal(p.effects.includes("clear"), !stale);
  }
});
