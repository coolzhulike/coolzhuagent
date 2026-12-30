/* 聊天工作台交互：环境下拉、临时思考、工具状态、记录索引与用量。 */
window.CoolzhuChatExperience = (() => {
  const state = { popup: null, trigger: null, moved: [], reasoning: new Map(), tools: new Map(), pendingMessages: new Map(),
    turnStarted: 0, streamScope: null, timer: null, searchVersion: 0, searchOffset: 0, searchQuery: "", searchPending: false,
    timings: {}, indices: {}, initialized: false,
    room: null, workspace: null, scopeVersion: 0, locateVersion: 0, switching: false, modelWorkspace: null, modelActiveId: null };
  const qs = (role) => document.querySelector(`[data-role="${role}"]`);
  const transientKinds = new Set(["reasoning", "tool-call", "tool-summary", "tool-result", "computer-use", "vision-computer-use"]);
  const duration = (ms) => ms < 60000 ? `${(ms / 1000).toFixed(1)} 秒` : `${Math.floor(ms / 60000)} 分 ${Math.floor(ms / 1000) % 60} 秒`;
  const button = (label, action) => {
    const node = document.createElement("button"); node.type = "button"; node.textContent = label;
    if (label === "关闭") {
      node.className = "environment-close";
      node.textContent = "×";
      node.setAttribute("aria-label", label);
      node.title = label;
    } else if (label === "保存当前 Agent 头像") setWuxiaIconOnly(node, "save", label);
    node.addEventListener("click", action); return node;
  };
  const note = (text) => { const node = document.createElement("p"); node.textContent = text; return node; };
  function clearReport() { qs("chat-feedback")?.remove(); }
  function report(error) {
    // 运行过程收起后，环境切换/定位失败仍须可见，不能写到隐藏的过程标签。
    clearReport();
    const target = document.createElement("div"); target.className = "chat-feedback";
    target.dataset.role = "chat-feedback"; target.setAttribute("role", "alert");
    target.append(note(error?.message || String(error)), button("关闭", clearReport));
    if (state.popup) state.popup.append(target);
    else document.querySelector(".chat-main-column .composer")?.before(target);
  }
  const workspaceKey = () => activeWorkspaceKey || "default";
  const scopeSnapshot = () => ({ room: activeChatRoomId, workspace: workspaceKey(), version: state.scopeVersion });
  const scopeMatches = scope => scope.room === activeChatRoomId && scope.workspace === workspaceKey() && scope.version === state.scopeVersion;
  async function changeEnvironment(action) {
    if (state.switching) return;
    if (state.modelSettings?.canLeave && !state.modelSettings.canLeave()) return;
    saveComposerDraft();
    if (state.avatarSaving) { report("正在保存头像，请稍后切换环境。"); return; }
    if (activeChatAbortController) { report("本轮正在运行，请等待结束或中止后再切换环境。"); return; }
    state.switching = true;
    syncComposerRoomControls();
    // 整体锁住选择器和输入，避免两个 activate 或 workspace 请求交错。
    const controls = [...document.querySelectorAll('.environment-popover button, .environment-popover input, .environment-popover select, [data-action="overview-agent-settings"], [data-action="top-chat-room"], [data-role="overview-workspace-name"], [data-action="send-message"], [data-role="message-input"], [data-role="unified-model-settings"] input, [data-role="unified-model-settings"] textarea, [data-role="unified-model-settings"] button, [data-role="unified-model-settings"] select, [data-role="session-extra-controls"] button, [data-role="session-extra-controls"] select')];
    const focusBefore = document.activeElement;
    const previous = controls.map(node => [node, node.disabled]);
    const containers = [qs("unified-model-settings"), qs("session-extra-controls")].filter(Boolean);
    const previousInert = containers.map(node => [node, node.inert]);
    containers.forEach(node => { node.inert = true; });
    controls.forEach(node => { node.disabled = true; });
    try { return await action(); }
    finally {
      previous.forEach(([node, disabled]) => { node.disabled = disabled; });
      previousInert.forEach(([node, inert]) => { node.inert = inert; });
      state.switching = false;
      syncComposerRoomControls();
      if (state.popup?.querySelector('[data-action="chat-room-new"]')) updateRoomCreateButton();
      if (document.activeElement === document.body && state.popup?.contains(focusBefore)) {
        focusBefore.focus({preventScroll:true});
      }
    }
  }
  function closePopup(focus = false) {
    for (const [node, marker] of state.moved) marker.replaceWith(node);
    state.moved = [];
    state.popup?.remove(); state.popup = null;
    state.trigger?.setAttribute("aria-expanded", "false");
    if (focus) state.trigger?.focus();
    state.trigger = null;
  }
  function moveInto(selector, container) {
    const node = document.querySelector(selector); if (!node) return;
    const marker = document.createComment("环境选择控件原位"); node.before(marker);
    state.moved.push([node, marker]); container.append(node);
  }
  function popup(kind) {
    if (state.switching) return;
    closeChatPopover();
    const selectors = { room: '[data-action="top-chat-room"]', agent: '[data-action="overview-agent-settings"]', workspace: '[data-role="overview-workspace-name"]' };
    const trigger = document.querySelector(selectors[kind]);
    if (state.trigger === trigger) { closePopup(true); return; }
    closePopup(); state.trigger = trigger;
    const panel = document.createElement("section"); panel.className = "environment-popover";
    panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", {room:"切换聊天室",agent:"选择发送对象",workspace:"切换工程目录"}[kind]);
    const head = document.createElement("header"); head.append(note(panel.getAttribute("aria-label")), button("关闭", () => closePopup(true)));
    panel.append(head); document.body.append(panel); state.popup = panel;
    trigger?.setAttribute("aria-expanded", "true"); trigger?.setAttribute("aria-haspopup", "dialog");
    if (activeChatAbortController) {
      panel.append(note("本轮正在运行，请等待结束或中止后再切换环境。"));
    } else if (kind === "room") {
      const close = head.lastElementChild;
      moveInto('[data-sidebar-group="chat-actions"]', head);
      head.append(close);
      moveInto('[data-sidebar-group="conversation-list"]', panel);
      resetRoomSearch();
      renderChatRoomList(chatRoomRegistry.rooms, activeChatRoomId);
    } else if (kind === "agent") {
      moveInto('[data-sidebar-group="recipient-targets"]', panel);
      const wrap = panel.querySelector(".agent-dropdown-wrap"); wrap?.classList.add("open");
      panel.querySelector('[data-role="agent-trigger"]')?.setAttribute("aria-expanded", "true");
    } else {
      bindWorkspacePicker(panel);
    }
    positionEnvironmentPopup();
    (panel.querySelector('[data-role="chat-room-search"], .workspace-search input') || panel.querySelector('input, button'))?.focus();
  }

  function positionEnvironmentPopup() {
    const panel = state.popup;
    if (!panel) return;
    const rect = state.trigger?.getBoundingClientRect();
    const top = Math.max(8, Math.min((rect?.bottom || 60) + 8, innerHeight - 240));
    panel.style.left = `${Math.max(8, Math.min(rect?.left || 8, innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.top = `${top}px`;
    panel.style.maxHeight = `${Math.min(620, innerHeight - top - 10)}px`;
  }

  // 工程列表的显示路径可读，所有管理请求仍保留服务端返回的原始路径。
  function workspaceGrantTarget(path, creating) {
    const value = workspaceDisplayPath(path).replace(/[\\/]+$/, "");
    const cut = Math.max(value.lastIndexOf("\\"), value.lastIndexOf("/"));
    const target = creating ? value.slice(0, Math.max(0, cut)) : value;
    return !target || /^[a-z]:$/i.test(target) || /^(?:\\\\|\/\/)/.test(target) ? "" : target;
  }

  function bindWorkspacePicker(panel) {
    panel.classList.add("workspace-picker");
    panel.append(document.getElementById("workspace-picker").content.cloneNode(true));
    const find = selector => panel.querySelector(selector);
    const selected = qs("overview-workspace-name")?.dataset.workspacePath || "";
    const scope = projectRequestScope();
    const current = () => state.popup === panel && projectRequestScopeCurrent(scope);
    const panes = [...panel.querySelectorAll("[data-workspace-mode]")];
    const files = find('[data-role="workspace-files"]');
    const search = find(".workspace-search input"), count = find('[data-role="workspace-count"]');
    const list = find(".workspace-recents"), form = find(".workspace-path-form");
    const path = find("#workspace-picker-path"), submit = find('[data-role="workspace-apply"]');
    const message = find(".workspace-message"), allow = find('[data-role="workspace-allow"]');
    const drafts = {open:"",create:""};
    let mode = "recent", projects = [], notice = "", loadError = "", loading = false;
    let grant = null, managing = false;
    const post = (url, body) => requestJson(url, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const caption = find('[data-role="workspace-current-name"]');
    caption.textContent = workspaceLeafName(workspaceDisplayPath(selected)) || "尚未读取工程目录";
    caption.title = workspaceDisplayPath(selected);
    files.disabled = !selected;
    files.addEventListener("click", () => {
      if (!current() || managing) return;
      closePopup();
      openChatToolWindow("project");
    });

    function feedback(text = "", error = false) {
      grant = null;
      allow.hidden = true;
      message.hidden = !text;
      message.classList.toggle("is-error", error);
      message.querySelector("p").textContent = text;
    }
    function choose(next, focus = true) {
      if (managing || state.switching) return;
      if (mode !== "recent") drafts[mode] = path.value;
      feedback();
      mode = next;
      const recent = mode === "recent", creating = mode === "create";
      for (const tab of panes) tab.setAttribute("aria-pressed", String(tab.dataset.workspaceMode === mode));
      search.parentElement.hidden = list.hidden = !recent;
      form.hidden = recent;
      if (!recent) {
        form.querySelector("label").textContent = creating ? "新工程的完整路径" : "已有工程的完整路径";
        path.placeholder = creating ? "例如 D:\\Projects\\新工程" : "粘贴已有目录的完整路径";
        path.value = drafts[mode];
        form.querySelector("p").textContent = creating ? "将在已有的父目录下创建新文件夹，成功后切换到新工程。" : "只打开已有目录，不会创建新文件夹。";
        submit.textContent = creating ? "创建并切换" : "切换目录";
        submit.disabled = !path.value.trim();
      }
      if (focus) (recent ? search : path).focus({preventScroll:true});
    }
    function showWorkspaceError(error, value, creating) {
      const text = error?.message || String(error);
      const target = /不在允许/.test(text) && workspaceGrantTarget(value, creating);
      feedback(text, true);
      if (!target) return;
      grant = {target, value, creating};
      allow.textContent = creating ? "授权父目录…" : "授权此目录…";
      allow.hidden = false;
    }

    // 新建、授权和切换共用环境切换锁。不能离开当前会话时也不提前创建目录。
    async function openWorkspace(value, creating = false, authorization = null) {
      if (!current() || managing || state.switching || !value) return;
      if (!creating && selected && workspaceDisplayPath(value) === workspaceDisplayPath(selected)) {
        closePopup(true);
        return;
      }
      let failure = null;
      await changeEnvironment(async () => {
        if (!current()) return;
        let target = value, created = false;
        try {
          if (authorization) {
            feedback("正在保存目录授权…");
            await post("/api/tools/allowed-roots", {path:authorization.target});
            if (!current()) return;
          }
          if (creating) {
            feedback("正在新建工程…");
            const result = await post("/api/workspaces", {path:value});
            target = result.path;
            created = true;
            if (!current()) return;
          }
          feedback("正在切换工程…");
          const response = await post("/api/workspace", {path:target});
          if (!projectRequestScopeCurrent(scope)) return;
          if (state.popup === panel) closePopup();
          await refreshWorkspaceBoundState(response.workspace);
          syncModelSession(activeSessionId, {force:true});
        } catch (error) {
          failure = {error, target, created};
        }
      });
      if (!failure) return;
      if (!current()) { report(failure.error); return; }
      const retryCreate = creating && !failure.created;
      choose(retryCreate ? "create" : "open", false);
      path.value = workspaceDisplayPath(failure.target);
      submit.disabled = false;
      showWorkspaceError(failure.created ? new Error(`工程已创建，切换失败。${failure.error.message}`) : failure.error, path.value, retryCreate);
      path.focus();
    }

    allow.addEventListener("click", async () => {
      const request = grant;
      if (!current() || !request || request.value !== path.value.trim()) return;
      const accepted = await confirmConsoleAction(request.creating ? "授权父目录并新建工程？" : "授权目录并切换工程？",
        "授权会持久保存，工具可访问该目录及全部子目录。", [`授权范围　${request.target}`, `目标工程　${request.value}`],
        request.creating ? "授权并新建" : "授权并切换");
      if (accepted && grant === request && request.value === path.value.trim()) {
        await openWorkspace(request.value, request.creating, request);
      }
    });
    for (const tab of panes) tab.addEventListener("click", () => choose(tab.dataset.workspaceMode));
    path.addEventListener("input", () => { feedback(); submit.disabled = !path.value.trim(); });
    submit.addEventListener("click", () => void openWorkspace(path.value.trim(), mode === "create"));
    path.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!event.repeat && !submit.disabled) submit.click();
    });

    async function manage(project, recycle, origin) {
      if (!current() || managing || state.switching || project.current || project.protected || (recycle && !project.available)) return;
      managing = true;
      const label = workspaceDisplayPath(project.path);
      const section = origin.closest(".workspace-actions");
      section.inert = true;
      try {
        let result;
        if (recycle) {
          feedback("正在核对工程范围…");
          const prepared = await post("/api/workspaces/recycle/prepare", {path:project.path});
          if (!current()) return;
          if (!prepared.name || !prepared.path || !prepared.token) throw new Error("工程信息不完整，请重新核对。");
          feedback();
          const details = [workspaceDisplayPath(prepared.path)];
          if (!await confirmConsoleAction(`移入回收站「${prepared.name}」？`, prepared.impact, details, "继续核对", {destructive:true}) || !current()) return;
          if (!await confirmConsoleAction("再次确认移入回收站", "请输入完整工程名以确认操作。", details, "移入回收站",
            {destructive:true, confirmName:prepared.name}) || !current()) return;
          feedback("正在移入回收站…");
          result = await post("/api/workspaces/recycle/confirm", {token:prepared.token,name:prepared.name,confirmed_twice:true});
        } else {
          if (!await confirmConsoleAction("从最近工程移除？", "只移除列表中的记录，保留磁盘文件和聊天历史。", [label], "从列表移除") || !current()) return;
          feedback("正在移除记录…");
          result = await post("/api/workspaces/remove", {path:project.path});
        }
        if (!current()) return;
        if (result.recent_removed === false) project.available = false;
        else projects = projects.filter(item => item !== project);
        renderList();
        feedback(result.warning || (recycle ? "工程已移入系统回收站。" : "已从最近工程移除，文件和聊天历史已保留。"), Boolean(result.warning));
        search.focus({preventScroll:true});
      } catch (error) {
        if (current()) feedback(error.message, true);
      } finally {
        managing = false;
        section.inert = false;
        if (current() && origin.isConnected && document.activeElement === document.body) origin.focus({preventScroll:true});
      }
    }

    function recentRow(project) {
      const row = document.createElement("div");
      row.className = "workspace-recent-row";
      const fullPath = workspaceDisplayPath(project.path), name = workspaceLeafName(fullPath);
      const open = button("", () => void openWorkspace(project.path));
      open.className = "workspace-open";
      open.disabled = !project.available;
      const heading = document.createElement("strong");
      heading.textContent = name;
      const location = document.createElement("small");
      location.textContent = fullPath;
      open.title = fullPath;
      open.append(heading, location);
      row.append(open);
      if (!project.available || project.protected) {
        const tag = document.createElement("span");
        tag.textContent = !project.available ? "不可用" : "默认";
        row.append(tag);
      }
      if (!project.protected) {
        const actions = document.createElement("div");
        actions.className = "workspace-actions";
        actions.hidden = true;
        const more = button("管理", () => {
          if (managing) return;
          const expand = actions.hidden;
          for (const node of list.querySelectorAll(".workspace-actions")) {
            node.hidden = true;
            node.previousElementSibling.setAttribute("aria-expanded","false");
          }
          actions.hidden = !expand;
          more.setAttribute("aria-expanded",String(expand));
          if (expand) actions.scrollIntoView({block:"nearest"});
        });
        more.setAttribute("aria-label", `管理工程「${name}」`);
        more.setAttribute("aria-expanded","false");
        const remove = button("从列表移除", () => void manage(project, false, remove));
        actions.append(note(fullPath),remove);
        if (project.available) {
          const recycle = button("移入回收站…", () => void manage(project, true, recycle));
          recycle.className = "workspace-recycle";
          actions.append(recycle);
        }
        row.append(more, actions);
      }
      return row;
    }
    function renderList() {
      const query = search.value.trim().toLowerCase();
      const items = projects.filter(project => !project.current && workspaceDisplayPath(project.path).toLowerCase().includes(query));
      count.textContent = loading || loadError ? "" : `${items.length} 项`;
      if (loading) { list.replaceChildren(note("正在读取最近工程…")); return; }
      if (loadError) {
        list.replaceChildren(note(loadError), button("重新读取", () => {
          search.focus({preventScroll:true});
          void loadList();
        }));
        return;
      }
      list.replaceChildren(...items.map(recentRow));
      if (!items.length) list.append(note(query ? "没有匹配的工程。" : "暂无其他最近工程。可以打开已有目录或新建工程。"));
      if (notice) list.prepend(note(notice));
    }
    async function loadList() {
      if (loading) return;
      loading = true;
      renderList();
      try {
        const data = await requestJson("/api/workspaces");
        projects = data.projects || [];
        notice = data.notice;
        loadError = "";
      } catch (error) {
        loadError = `读取最近工程失败。${error.message}`;
      } finally {
        loading = false;
        if (current()) renderList();
      }
    }
    search.addEventListener("input", () => { renderList(); list.scrollTop = 0; });
    panel.addEventListener("keydown", event => {
      if (mode !== "recent" || event.isComposing || event.keyCode === 229 || !["ArrowDown","ArrowUp"].includes(event.key)) return;
      const targets = [search, ...list.querySelectorAll(".workspace-open:enabled")];
      const index = targets.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      targets[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    });
    void loadList();
  }
  function rememberReasoning(id, value) {
    state.reasoning.set(id, String(value || "").slice(-6000));
    while (state.reasoning.size > 8) state.reasoning.delete(state.reasoning.keys().next().value);
  }
  function activeThinking() {
    window.CoolzhuRunActivity?.thinking([...state.reasoning.values()].filter(Boolean).join("\n"));
  }
  const toolStatusLabels = { requested: "等待执行", running: "执行中", completed: "已完成", failed: "失败", interrupted: "已中止", "not-executed": "未执行", unknown: "状态未确认" };
  const toolTerminalStates = new Set(["completed", "failed", "interrupted", "not-executed", "unknown"]);
  function toolDisplaySummary(value) {
    const text = String(value || "");
    // 兼容旧服务/旧审计：结构化结果或源码只能留在审计，状态栏仅保留文件引用。
    if (!/"[^"\n]+"\s*:|<\/?[a-zA-Z][^>]*>/.test(text)) return text.slice(0, 280);
    const paths = [];
    for (const match of text.matchAll(/"(?:filePath|file_path|path|artifact_path)"\s*:\s*("(?:\\.|[^"\\])*")/g)) {
      try { const path = JSON.parse(match[1]); if (path.length <= 1024 && !/[\x00-\x1f]/.test(path) && !paths.includes(path)) paths.push(path); } catch { /* 结果截断时不猜路径 */ }
      if (paths.length >= 3) break;
    }
    return paths.length ? `相关文件：${paths.join("；")}` : "";
  }
  function renderToolStates() {
    const rows = [...state.tools.values()].filter(value => !toolTerminalStates.has(value.status))
      .map(value => `${value.name} · ${toolStatusLabels[value.status] || value.status}${value.summary ? `：${value.summary}` : ""}`);
    window.CoolzhuRunActivity?.tools(rows);
  }
  function toolStatus(message) {
    const text = String(message.content || message.text || "");
    const structured = !!message.call_id;
    const id = String(message.call_id || text.match(/^tool_call_id:\s*(\S+)/m)?.[1] || message.id || `legacy-${state.tools.size}`).replace(/^tool-result-/, "tool-call-");
    const previous = state.tools.get(id);
    // 新协议已给出可靠状态，旧摘要/结果只是同一调用的审计副本，不能再增加一条或覆盖终态。
    if (!structured && previous?.structured) return;
    const name = String(message.tool_name || text.match(/^tool_name:\s*(\S+)/m)?.[1] || text.match(/^工具 `([^`]+)`/)?.[1] || text.match(/^模型请求工具：([^\s{]+)/)?.[1] || previous?.name || "工具");
    const rawStatus = message.status || text.match(/^status:\s*(\S+)/m)?.[1] || (text.includes(" 失败：") ? "failed" : text.includes(" 未执行：") || text.includes("（预览，未执行真实操作）") ? "not-executed" : text.includes(" 已完成：") ? "completed" : "requested");
    const status = ({ok:"completed", "dry-run-only":"not-executed", rejected:"failed", timeout:"failed", timed_out:"failed", blocked:"failed", cancelled:"interrupted"})[rawStatus] || rawStatus;
    if (previous?.structured && (toolTerminalStates.has(previous.status) || (previous.status === "running" && status === "requested"))) return;
    state.tools.set(id, { name, status, structured, summary: toolDisplaySummary(message.summary || (structured ? "" : text)) });
    renderToolStates();
  }
  function finishTools(status) {
    for (const value of state.tools.values()) {
      if (!["requested", "running"].includes(value.status)) continue;
      value.status = status === "interrupted" ? "interrupted" : status === "failed" ? "failed" : value.status === "requested" ? "not-executed" : "unknown";
      value.summary = value.status === "unknown" ? "未收到工具终态，不能确认执行结果" : "本轮已结束";
    }
    renderToolStates();
  }
  function intercept(message, streaming = false) {
    const kind = String(message?.kind || "").trim().toLowerCase().replaceAll("_", "-");
    if (kind === "reasoning") {
      if (streaming) rememberReasoning(message.id, message.content);
      else state.reasoning.delete(message.id);
      activeThinking(); return true;
    }
    if (transientKinds.has(kind) || String(message?.role || "").trim().toLowerCase() === "tool") { toolStatus(message); return true; }
    if (message?.role === "assistant" || kind === "assistant-reply" || kind === "assistant-fallback") {
      if (streaming && !String(message.content || "").trim()) { state.pendingMessages.set(message.id, message); return true; }
      state.pendingMessages.delete(message.id);
      if (String(message.content || "").trim()) { state.reasoning.clear(); activeThinking(); }
    }
    return false;
  }
  function streamEvent(event, data) {
    if (event === "tool_status") {
      const scope = state.streamScope;
      if (scope?.turn && scopeMatches(scope) && data?.turn_id === scope.turn && data?.chat_room_id === scope.room) toolStatus(data);
      return true;
    }
    if (event === "started") {
      if (data?.chat_room_id && data.chat_room_id !== activeChatRoomId) return true;
      state.streamScope = {...scopeSnapshot(), turn: String(data?.turn_id || "")};
      clearReport(); state.turnStarted = Date.now(); state.reasoning.clear(); state.tools.clear(); activeThinking();
      window.CoolzhuRunActivity?.start(); qs("chat-activity-label").textContent = "正在思考…";
      clearInterval(state.timer);
      state.timer = setInterval(() => { qs("chat-turn-time").textContent = `本轮 ${duration(Date.now() - state.turnStarted)}`; }, 200);
    } else if (event === "message_delta" && data?.kind === "reasoning") {
      if (String(data.delta || "").startsWith("模型请求工具：")) { toolStatus({id:data.id,content:data.delta}); return true; }
      rememberReasoning(data.id, (state.reasoning.get(data.id) || "") + (data.delta || "")); activeThinking(); return true;
    } else if (event === "message_delta") {
      state.reasoning.clear(); activeThinking(); qs("chat-activity-label").textContent = "正在回复…";
    } else if (event === "done" || event === "error") {
      if (data?.turn_id && (!state.streamScope || data.turn_id !== state.streamScope.turn || !scopeMatches(state.streamScope))) return true;
      finishTools(event === "error" ? "failed" : data?.status);
      finish(); qs("chat-activity-label").textContent = event === "error" || data?.status === "failed" ? "本轮未完成" : data?.status === "interrupted" ? "已中止" : "本轮完成";
      void refreshInsights();
      if (chatToolWindowId === "history") void search();
    }
    return false;
  }
  function finish() { window.CoolzhuRunActivity?.finish(); clearInterval(state.timer); state.timer = null; state.streamScope = null; state.reasoning.clear(); state.pendingMessages.clear(); activeThinking(); }
  function roomChanged(roomId) {
    const workspace = workspaceKey();
    if (state.room === roomId && state.workspace === workspace) return;
    state.room = roomId; state.workspace = workspace; state.scopeVersion++; state.locateVersion++;
    closeChatPopover();
    resetRoomTodos();
    clearReport();
    window.CoolzhuWorkspacePanels?.scopeChanged();
    resetHistorySearch();
    finish(); state.tools.clear(); state.turnStarted = 0; state.timings = {}; state.indices = {};
    const hide = role => { const node = qs(role); if (node) node.hidden = true; };
    hide("chat-return-latest");
    resetUsageReport();
    usageVersion++;
    meterVersion++;
    meterReport = null;
    const meter=qs("chat-usage-meter");
    if(meter) {
      meter.disabled=!roomId;
      meter.textContent=roomId?"用量加载中":"暂无用量";
      meter.title=roomId?"当前聊天室用量明细":"请先新建或选择聊天室";
      meter.setAttribute("aria-label", meter.title);
    }
    for (const role of ["chat-turn-time", "chat-history-count", "chat-usage-note"]) { const node = qs(role); if (node) node.textContent = ""; }
    const label = qs("chat-activity-label"); if (label) label.textContent = "就绪";
    // 即使历史面板已打开，也不能保留上一房间的点击目标。
    if (chatToolWindowId === "history") void search();
    if (!roomId && chatToolWindowId === "usage") void refreshUsage();
    syncModelSession(activeSessionId);
  }
  function prepareDelta(id, delta) {
    const pending = state.pendingMessages.get(id);
    if (!pending) return false;
    state.pendingMessages.delete(id);
    upsertMessage({...pending, content: delta}, {streaming: true});
    return true;
  }
  function annotate() {
    chatMessageList()?.querySelectorAll(".message").forEach(article => {
      let meta = article.querySelector(".message-run-meta");
      if (!meta) { meta = document.createElement("small"); meta.className = "message-run-meta"; article.querySelector("time")?.append(meta); }
      const id = article.dataset.messageId;
      const parts = [];
      if (state.indices[id]) parts.push(`#${state.indices[id]}`);
      if (state.timings[id] != null) parts.push(`本轮 ${duration(state.timings[id])}`);
      meta.textContent = parts.join(" · ");
    });
  }

  let usageVersion = 0, meterVersion = 0;
  let usageReport = null, meterReport = null;
  const countText = value => value == null ? "未知" : Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 });
  const usageText = (tag, value, className = "") => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value;
    return node;
  };

  function renderUsageMeter(data) {
    const meter = qs("chat-usage-meter");
    if (!meter) return;
    const mode = qs("usage-meter-mode")?.value || "both";
    meter.hidden = mode === "hidden";
    if (!data || !activeChatRoomId) return;
    const total = data.summary;
    const partial = total?.unknown_requests > 0;
    const token = !total ? "暂无用量" : partial && total.known_total_tokens == null ? "用量未知"
      : `${partial ? "已知 " : ""}${countText(total.total_tokens ?? total.known_total_tokens)} token`;
    const rate = total?.tokens_per_second == null ? "速率未知" : `平均 ${countText(total.tokens_per_second)} tok/s`;
    meter.textContent = total && mode === "rate" ? rate : token;
    if (total && mode === "both") meter.append(usageText("span", ` · ${rate}`, "usage-meter-rate"));
    meter.title = `${meter.textContent}，查看当前聊天室全部时间的统计` + (partial ? `，${total.unknown_requests} 次请求未完整上报` : "");
    meter.setAttribute("aria-label", `当前聊天室用量明细，${meter.textContent}`);
  }

  function renderUsageDetails(data) {
    const host = qs("usage-rows");
    if (!host) return;
    const hourly = qs("usage-group")?.value === "time";
    const rows = (hourly ? data.series : data.sessions) || [];
    const labels = [hourly ? "时段（UTC）" : "会话", "请求", "输入", "输出", "缓存读", "缓存写", "平均 tok/s"];
    host.replaceChildren();
    if (!rows.length) {
      host.append(note("此分组暂无记录。"));
      return;
    }
    const table = document.createElement("table");
    table.className = "usage-table";
    table.setAttribute("aria-label", hourly ? "按小时统计（UTC）" : "按会话统计");
    const header = table.createTHead().insertRow();
    for (const label of labels) {
      const th = usageText("th", label);
      th.scope = "col";
      header.append(th);
    }
    const body = table.createTBody();
    const sessions = new Map((sessionRegistry.sessions || []).map(item => [item.id, item.display_name || item.name]));
    for (const row of rows) {
      const tr = body.insertRow();
      const name = hourly ? row.key : sessions.get(row.key) || row.key;
      const title = usageText("th", name);
      title.scope = "row";
      title.title = row.key;
      tr.append(title);
      const values = [row.requests, row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_write_tokens, row.tokens_per_second];
      values.forEach((value, i) => {
        const td = usageText("td", countText(value));
        td.dataset.label = labels[i + 1];
        tr.append(td);
      });
    }
    host.append(table);
  }

  function renderUsageReport(data, workspace) {
    const list = qs("chat-usage-list");
    list.replaceChildren();
    const summary = data.summary;
    if (summary) {
      const metrics = document.createElement("div");
      metrics.className = "usage-metrics";
      const metric = (name, value, detail) => {
        const item = document.createElement("div");
        item.append(usageText("span", name), usageText("strong", countText(value)), usageText("small", detail));
        metrics.append(item);
      };
      const partial = summary.unknown_requests > 0;
      metric(partial ? "已知 token" : "总 token", partial ? summary.known_total_tokens : summary.total_tokens,
        partial ? `${countText(summary.unknown_requests)} 次未完整上报` : "按协议去重");
      metric("请求次数", summary.requests, `失败 ${countText(summary.failed)} 次`);
      metric("平均解码速度", summary.tokens_per_second, "token / 秒");
      metric("首个 token", summary.ttft_ms, `平均毫秒 · ${countText(summary.timed_requests)} 次计时`);
      list.append(metrics);
      const models = [...(data.models || [])].sort((a, b) => (b.known_total_tokens ?? -1) - (a.known_total_tokens ?? -1));
      if (models.length) {
        const chart = document.createElement("div");
        chart.className = "usage-bars";
        chart.append(usageText("h3", "按模型统计 · 已知 token"));
        const max = Math.max(1, models[0].known_total_tokens || 0);
        for (const row of models) {
          const item = document.createElement("div");
          const value = usageText("span", `${countText(row.known_total_tokens)} token · ${countText(row.requests)} 次`);
          item.append(usageText("strong", row.key), value);
          if (row.known_total_tokens != null) {
            const bar = document.createElement("span");
            bar.className = "usage-bar";
            bar.style.width = `${100 * row.known_total_tokens / max}%`;
            item.append(bar);
          }
          chart.append(item);
        }
        list.append(chart);
      }
      renderUsageDetails(data);
    } else {
      list.append(usageText("p", "所选范围暂无对话用量记录。", "usage-empty"));
    }
    qs("usage-details").hidden = !summary;
    // 媒体回执仅按工程聚合，不能算进某个聊天室。
    if (workspace && data.media?.length) {
      const media = document.createElement("section");
      media.className = "usage-media";
      media.append(usageText("h3", "工程媒体生成 · 单独计量"));
      for (const row of data.media) {
        const kind = row.kind === "image" ? "图像" : row.kind === "video" ? "视频" : row.kind;
        const duration = row.duration_seconds == null ? "" : ` · ${row.duration_seconds} 秒`;
        media.append(note(`${kind}　${row.jobs} 次 · ${row.units} 个产物${duration}`),
          usageText("small", `厂商报告费用 ${row.reported_cost ?? "未知"}（${row.known_cost_jobs} 次有回执）`));
      }
      list.append(media);
    }
    qs("chat-usage-note").textContent = data.note || "";
  }

  function resetUsageReport() {
    usageReport = null;
    qs("chat-usage-list")?.replaceChildren();
    qs("usage-rows")?.replaceChildren();
    const details = qs("usage-details");
    if (details) details.hidden = true;
    for (const role of ["usage-context", "usage-status", "chat-usage-note"]) {
      const node = qs(role);
      if (node) node.textContent = "";
    }
  }

  async function refreshUsage({ panel = chatToolWindowId === "usage", meter = true } = {}) {
    const scope = scopeSnapshot();
    const room = scope.room;
    const selector = qs("usage-scope");
    const period = qs("usage-period");
    if (panel && selector) {
      selector.querySelector('[value="room"]').disabled = !room;
      if (!room) selector.value = "workspace";
    }
    const workspace = selector?.value === "workspace";
    const hours = period?.value || "0";
    const tasks = [];
    // 面板筛选和聊天栏累计值独立更新。两个视图范围一致时只查一次。
    let totalRequest;
    const roomTotal = () => totalRequest ??= requestJson(`/api/usage?room_id=${encodeURIComponent(room)}`);
    if (meter && room && qs("chat-usage-meter") && qs("usage-meter-mode")?.value !== "hidden") {
      const version = ++meterVersion;
      tasks.push(roomTotal().then(data => {
        if (scopeMatches(scope) && version === meterVersion) {
          meterReport = data;
          renderUsageMeter(data);
        }
      }).catch(() => {
        if (!scopeMatches(scope) || version !== meterVersion) return;
        meterReport = null;
        const node = qs("chat-usage-meter");
        node.textContent = "用量读取失败 · 点击重试";
        node.title = "重新加载当前聊天室用量";
        node.setAttribute("aria-label", node.title);
      }));
    }
    if (panel && selector && qs("chat-usage-list")) {
      const version = ++usageVersion;
      resetUsageReport();
      const context = qs("usage-context");
      const name = workspace ? qs("overview-workspace-label")?.textContent : qs("chat-room-title")?.textContent;
      context.textContent = `${workspace ? "工程" : "聊天室"} · ${name || (workspace ? scope.workspace : room)}`;
      context.title = context.textContent;
      const status = qs("usage-status");
      status.hidden = false;
      status.textContent = "正在读取用量…";
      const query = new URLSearchParams({ hours });
      if (!workspace) query.set("room_id", room);
      const current = () => scopeMatches(scope) && version === usageVersion;
      const request = !workspace && hours === "0" ? roomTotal() : requestJson(`/api/usage?${query}`);
      tasks.push(request.then(data => {
        if (!current()) return;
        renderUsageReport(data, workspace);
        usageReport = data;
        status.textContent = "";
        status.hidden = true;
      }).catch(error => {
        if (!current()) return;
        status.textContent = `用量读取失败，点击刷新重试。${error.message}`;
      }));
    }
    await Promise.all(tasks);
  }

  async function refreshInsights() {
    const room = activeChatRoomId; if (!room) return;
    const scope = scopeSnapshot();
    try {
      const ids = [...(chatMessageList()?.querySelectorAll(".message[data-message-id]") || [])].slice(-500).map(node => node.dataset.messageId);
      const response = await requestJson(`/api/chat/rooms/${encodeURIComponent(room)}/insights?message_ids=${encodeURIComponent(ids.join(","))}`);
      if (!scopeMatches(scope)) return;
      state.timings = response.timings || {}; state.indices = response.indices || {}; annotate();
    } catch (error) {
      if (scopeMatches(scope)) console.warn("消息序号与耗时读取失败", error);
    }
    if (scopeMatches(scope)) void refreshUsage();
  }
  function resetHistorySearch() {
    clearTimeout(state.searchTimer);
    state.searchVersion++;
    state.searchOffset = 0;
    state.searchPending = false;
    const more = qs("chat-history-more");
    if (more) more.hidden = true;
    qs("chat-history-results")?.replaceChildren();
  }
  function historyResult(item, scope) {
    const entry = button("", () => {
      if (scopeMatches(scope)) void locate(item.id, entry);
    });
    entry.className = "chat-history-result";
    entry.dataset.locateMessage = item.id;
    const author = document.createElement("strong");
    author.textContent = String(item.author || "").trim() || "你";
    const time = document.createElement("small");
    time.textContent = `#${item.index} · ${new Date(item.created_at).toLocaleString("zh-CN", {hour12:false})}`;
    const snippet = document.createElement("span");
    snippet.textContent = item.snippet || "查看原消息";
    entry.append(author, time, snippet);
    entry.title = "在聊天中定位这条消息";
    return entry;
  }
  async function search(append = false) {
    const room = activeChatRoomId;
    const field = qs("chat-history-query"), clear = qs("chat-history-clear");
    const more = qs("chat-history-more"), count = qs("chat-history-count");
    const list = qs("chat-history-results");
    if (!list || !field || !more || !count) return;
    const query = field.value || "";
    if (clear) clear.hidden = !query;
    if (!room) {
      resetHistorySearch();
      count.textContent = "请先选择聊天室";
      return;
    }
    if (append && (state.searchPending || more.hidden || query !== state.searchQuery)) return;
    clearTimeout(state.searchTimer);
    const scope = scopeSnapshot();
    const version = ++state.searchVersion;
    const current = () => version === state.searchVersion && scopeMatches(scope);
    state.searchPending = true;
    state.searchQuery = query;
    if (!append) {
      state.searchOffset = 0;
      list.textContent = "正在检索完整历史…";
      list.scrollTop = 0;
      more.hidden = true;
    }
    more.disabled = true;
    more.textContent = "正在加载…";
    try {
      const response = await requestJson(`/api/chat/rooms/${encodeURIComponent(room)}/search?q=${encodeURIComponent(query)}&offset=${state.searchOffset}&limit=50`);
      if (!current()) return;
      if (!append) list.replaceChildren();
      count.textContent = `${response.total} 条${query ? "匹配记录" : "消息"}`;
      const entries = response.items.map(item => historyResult(item, scope));
      list.append(...entries);
      if (!entries.length && !append) list.append(note(query ? "没有匹配记录。试试其他关键词或清除搜索。" : "当前聊天室还没有消息。"));
      state.searchOffset += entries.length;
      more.hidden = !response.has_more;
      more.textContent = `加载更多记录（已显示 ${state.searchOffset} 条）`;
      if (append && entries.length && chatToolWindowId === "history"
          && (document.activeElement === more || document.activeElement === document.body)) {
        entries[0].scrollIntoView({block:"nearest"});
        entries[0].focus({preventScroll:true});
      }
    } catch (error) {
      if (!current()) return;
      if (!append) list.replaceChildren();
      count.textContent = `${append ? "加载更多" : "搜索"}失败，${error.message || "请重试"}`;
      more.hidden = false;
      more.textContent = append ? "重试加载更多" : "重新搜索";
    } finally {
      if (current()) {
        state.searchPending = false;
        more.disabled = false;
      }
    }
  }
  async function locate(id, entry) {
    const room = activeChatRoomId;
    const scope = scopeSnapshot(); const version = ++state.locateVersion;
    chatHistorySync?.stop();
    let article = chatMessageList()?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
    try {
      if (!article) {
        const response = await requestJson(`/api/chat/rooms/${encodeURIComponent(room)}/search?around=${encodeURIComponent(id)}`);
        if (!scopeMatches(scope) || version !== state.locateVersion) return;
        const list = chatMessageList(); list.replaceChildren();
        for (const [offset, message] of response.messages.entries()) {
          state.indices[message.id] = (response.start_index || Math.max(1, response.position - 20)) + offset;
          upsertMessage(message);
        }
        messagePaging = {roomId:room, hasMore:response.has_older, nextBefore:response.messages[0]?.id};
        updateLoadOlderButton();
        article = list.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
      }
      if (article) {
        qs("chat-return-latest").hidden = false;
        if (entry?.isConnected && chatToolWindowId === "history") {
          qs("chat-history-results")?.querySelector("[aria-current]")?.removeAttribute("aria-current");
          entry.setAttribute("aria-current", "true");
          if (chatLayoutIsNarrow()) window.CoolzhuWorkspacePanels?.home({preserveScroll:false});
        }
      }
      annotate(); article?.scrollIntoView({block:"center",behavior:"smooth"}); article?.classList.add("is-located-message");
      setTimeout(() => article?.classList.remove("is-located-message"), 2200);
    } catch (error) { if (scopeMatches(scope) && version === state.locateVersion) report(error); }
    finally {
      if (scopeMatches(scope) && version === state.locateVersion) activateChatHistorySync();
    }
  }
  function openHistory() { openChatToolWindow("history"); }
  function bindHistorySearch() {
    const field = qs("chat-history-query"), clear = qs("chat-history-clear"), list = qs("chat-history-results");
    if (!field || !clear || !list) return;
    function schedule(event) {
      // 立即作废旧搜索与分页，中文选词完成后再发请求。
      resetHistorySearch();
      clear.hidden = !field.value;
      qs("chat-history-count").textContent = "";
      if (!event.isComposing) state.searchTimer = setTimeout(() => void search(), 180);
    }
    field.addEventListener("input", schedule);
    field.addEventListener("compositionend", schedule);
    field.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat && (!state.searchPending || state.searchQuery !== field.value)) void search();
      } else if (event.key === "ArrowDown" && list.querySelector("button")) {
        event.preventDefault();
        list.querySelector("button").focus();
      }
    });
    list.addEventListener("keydown", event => {
      if (!["ArrowUp", "ArrowDown"].includes(event.key) || !event.target.matches(".chat-history-result")) return;
      event.preventDefault();
      const target = event.key === "ArrowUp" ? event.target.previousElementSibling || field : event.target.nextElementSibling;
      target?.focus();
    });
    clear.addEventListener("click", () => {
      field.value = "";
      field.focus();
      void search();
    });
    qs("chat-history-more")?.addEventListener("click", () => void search(state.searchOffset > 0));
  }
  function describeRecipientEditor(targetIds = getSelectedAgentIds()) {
    state.modelSettings?.setSending?.(targetIds);
  }
  function recipientTargetsChanged(targetIds = getSelectedAgentIds()) {
    if (["skills", "plugin-market"].includes(chatToolWindowId)) {
      const panel = document.querySelector(`.catalog-workbench-window[data-window-id="${chatToolWindowId}"]`);
      const select = panel?.querySelector("[data-catalog-session]");
      const preferred = targetIds.length === 1 ? targetIds[0] : activeSessionId;
      // 用户手动指定的适用会话独立于聊天对象。仅同步仍在跟随聊天的目录。
      if (select && !select.dataset.explicit && select.value !== preferred && !panel.dataset.updating
          && !panel.querySelector('[data-role="plugin-market-local"]')?.hidden) {
        void refreshQuickCatalogWindow(chatToolWindowId);
      }
    }
    if (!state.initialized || !state.modelSettings) return;
    const editor = state.modelSettings;
    const validTargets = targetIds.filter(id => sessionRegistry.sessions?.some(session => session.id === id));
    const preferred = validTargets.length === 1 ? validTargets[0]
      : validTargets.includes(editor.sessionId) ? editor.sessionId : validTargets[0];
    if (preferred && editor.sessionId !== preferred && !editor.dirty) {
      void editor.select(preferred).catch(error => report(error));
    }
    describeRecipientEditor(targetIds);
  }
  function mountModelSettings(id) {
    const workspacePath = qs("overview-workspace-name")?.dataset.workspacePath || "";
    if (!workspacePath) { state.modelSettings?.destroy(); state.modelSettings = null; return; }
    const selectedTargets = getSelectedAgentIds();
    const preferred = selectedTargets.length === 1 ? selectedTargets[0] : selectedTargets.includes(id) ? id : selectedTargets[0] || id;
    state.modelWorkspace = workspaceKey(); state.modelWorkspacePath = workspacePath; state.modelActiveId = id;
    state.modelSettings = window.CoolzhuModelSettings?.mount(qs("unified-model-settings"), {
      workspacePath,
      sessionId: preferred,
      onSelected: () => describeRecipientEditor(),
      onChanged: () => describeRecipientEditor(),
      onVisionSaved: () => { void refreshState(); },
      onSaved: async () => {
        try { await loadSessions(); await loadAgents(); await loadGoalRoles(); }
        catch (error) { report(`参数已保存，但界面刷新失败：${error.message}`); }
      },
      onDeleted: async (_, { deleted } = {}) => {
        if (deleted) document.querySelectorAll(`.message[data-session-id="${CSS.escape(deleted)}"]`).forEach(node => node.remove());
        try { await loadSessions(); await loadAgents(); await loadGoalRoles(); }
        catch (error) { report(`会话已删除，但界面刷新失败：${error.message}`); }
        describeRecipientEditor();
      },
    });
    describeRecipientEditor();
  }
  function syncModelSession(id, { force = false } = {}) {
    const scopeLabel = qs("session-extra-scope");
    const selected = sessionRegistry.sessions?.find(session => session.id === id);
    if (scopeLabel) scopeLabel.textContent = `当前管理的会话为 ${selected?.display_name || selected?.name || id || "未选择"}。发送对象以输入框上方的名单为准。`;
    const saveAvatar = qs("session-avatar-save"); if (saveAvatar && !state.avatarSaving) saveAvatar.disabled = !id;
    if (!state.initialized) return;
    // 工程隔离优先：销毁旧作用域表单，避免同名会话 ID 或旧草稿跨工程保存。
    if (state.modelWorkspace !== workspaceKey() || state.modelWorkspacePath !== qs("overview-workspace-name")?.dataset.workspacePath || !state.modelSettings) { mountModelSettings(id); return; }
    state.modelActiveId = id;
    const editor = state.modelSettings;
    const container = qs("unified-model-settings");
    if (!force && (editor.dirty || container?.contains(document.activeElement))) { describeRecipientEditor(); return; }
    const selectedTargets = getSelectedAgentIds();
    const preferred = selectedTargets.length === 1 ? selectedTargets[0]
      : selectedTargets.includes(editor.sessionId) ? editor.sessionId : selectedTargets[0] || id;
    void editor.refresh(preferred).then(() => describeRecipientEditor()).catch(error => report(error));
  }
  async function focusSessionTools(sessionId, kind) {
    const editor = state.modelSettings;
    const container = qs("unified-model-settings");
    if (!editor || !container) return;
    if (sessionId && editor.sessionId !== sessionId) await editor.select(sessionId);
    if (editor !== state.modelSettings || chatToolWindowId !== "settings" || container.hidden
      || (sessionId && editor.sessionId !== sessionId)) return;
    const target = ['[data-ms="enable-tools"]', '[data-ms="session-select"]']
      .map(selector => container.querySelector(selector))
      .find(node => node && !node.closest("[hidden]") && !node.matches(":disabled"));
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
  }
  function mountExtraControls() {
    const container = qs("session-extra-controls"); if (!container) return;
    container.classList.add("session-extra-controls");
    const heading = document.createElement("h2"); heading.textContent = "Agent 外观与视觉路由";
    const scope = note(""); scope.dataset.role = "session-extra-scope";
    container.append(heading, scope);
    const avatar = document.querySelector(".session-agent-grid .avatar-config-field");
    const vision = qs("settings-vision-agent")?.closest("label");
    if (avatar) container.append(avatar);
    const feedback = note(""); feedback.setAttribute("role", "status");
    const save = button("保存当前 Agent 头像", async () => {
      if (state.avatarSaving || state.switching || !activeSessionId) return;
      const sessionId = activeSessionId; const workspace = workspaceKey();
      const avatarPath = currentAvatarPathFromForm();
      state.avatarSaving = true; save.disabled = true; feedback.textContent = "正在保存头像…";
      try {
        await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`, {
          method: "PATCH", headers: {"Content-Type":"application/json"}, body: JSON.stringify({avatar: avatarPath}),
        });
        if (workspace !== workspaceKey()) return;
        await loadSessions(); await loadAgents(); feedback.textContent = "头像已保存。";
      } catch (error) { if (workspace === workspaceKey()) feedback.textContent = `头像保存失败：${error.message}`; }
      finally { state.avatarSaving = false; save.disabled = !activeSessionId; }
    });
    save.dataset.role = "session-avatar-save"; container.append(save, feedback);
    if (vision) container.append(vision, note("视觉 Agent 的选择即时保存，用于图像理解与视觉任务。"));
  }
  // 弹层挂在页面根部，避免聊天区滚动容器裁掉操作按钮。
  let chatPopover = null;
  function positionChatPopover() {
    if (!chatPopover) return;
    const {panel, trigger} = chatPopover;
    const bar = trigger.closest(".chat-history-toolbar").getBoundingClientRect();
    if (!bar.width) { closeChatPopover(); return; }
    const width = Math.min(500, innerWidth - 24, Math.max(304, bar.width - 16));
    const top = Math.max(8, Math.min(bar.bottom + 6, innerHeight - 280));
    panel.style.width = `${width}px`;
    panel.style.left = `${Math.max(12, Math.min(bar.right - width - 8, innerWidth - width - 12))}px`;
    panel.style.top = `${top}px`;
    panel.style.maxHeight = `${innerHeight - top - 12}px`;
  }
  function closeChatPopover(refocus = false) {
    if (!chatPopover) return;
    const {panel, trigger} = chatPopover;
    chatPopover = null;
    panel.hidden = true;
    trigger.setAttribute("aria-expanded","false");
    if (panel === qs("code-graph-popover")) cancelGraphQuery();
    if (refocus) trigger.focus({preventScroll:true});
  }
  function showChatPopover(name, focus) {
    const panel = qs(name + "-popover");
    const trigger = document.querySelector(`[data-action="${name}-open"]`);
    if (!panel || !trigger) return;
    closePopup();
    closeChatPopover();
    chatPopover = {panel, trigger};
    panel.hidden = false;
    trigger.setAttribute("aria-expanded","true");
    positionChatPopover();
    panel.querySelector(focus)?.focus({preventScroll:true});
  }

  // 代码图谱的索引和发送选项属于当前工程，查询只认最后一次输入。
  let graphRequest = null, graphQueryVersion = 0;
  const rebuildButton = () => document.querySelector('[data-action="code-graph-rebuild"]');
  function graphStatus(text, retry = false) {
    qs("code-graph-status").textContent = text;
    qs("code-graph-status").title = "";
    qs("code-graph-retry").hidden = !retry;
  }
  function graphSetOpen(open) {
    if (!open) { closeChatPopover(true); return; }
    showChatPopover("code-graph", '[data-role="code-graph-query"]');
    if (!graphRequest) void graphUpdate("read");
    void graphQuery();
  }
  async function graphUpdate(action, enabled) {
    if (graphRequest) return;
    const scope = projectRequestScope();
    graphRequest = scope;
    const inject = qs("code-graph-inject"), rebuild = rebuildButton();
    const saving = action === "inject", scanning = action === "rebuild";
    const previouslyEnabled = saving ? !enabled : inject.checked;
    const known = !inject.disabled;
    const focused = document.activeElement;
    inject.disabled = rebuild.disabled = true;
    rebuild.textContent = scanning ? "更新中…" : "更新索引";
    graphStatus(scanning ? "正在扫描当前工程…" : saving ? "正在保存发送选项…" : "正在读取索引…");
    const current = () => graphRequest === scope && projectRequestScopeCurrent(scope);
    try {
      if (scanning) {
        await requestProjectSymbolIndex();
        if (!current()) return;
      }
      const data = saving
        ? await requestJson("/api/code-graph/inject", { method:"POST", body:JSON.stringify({enabled}) })
        : await requestJson("/api/code-graph/status");
      if (!current()) return;
      inject.checked = Boolean(data.inject_enabled);
      inject.disabled = false;
      const summary = data.indexed
        ? `${data.file_count} 个文件 · ${data.symbol_count} 个符号 · ${data.edge_count ?? 0} 条引用`
        : "还没有索引，点击「更新索引」扫描当前工程。";
      graphStatus((saving ? "发送选项已保存。 " : scanning ? "索引已更新。 " : "") + summary);
      qs("code-graph-status").title = data.built_at ? `更新于 ${new Date(data.built_at).toLocaleString("zh-CN")}` : "";
      if (scanning && !qs("code-graph-popover").hidden) void graphQuery();
    } catch (error) {
      if (!current()) return;
      inject.checked = previouslyEnabled;
      inject.disabled = !known;
      const label = saving ? "发送选项未保存" : scanning ? "索引更新失败" : "读取索引失败";
      graphStatus(`${label}，${error.message}`, !known || action === "read");
    } finally {
      if (graphRequest === scope) {
        graphRequest = null;
        rebuild.disabled = false;
        rebuild.textContent = "更新索引";
        if ((focused === inject || focused === rebuild) && document.activeElement === document.body
          && !qs("code-graph-popover").hidden) focused.focus({preventScroll:true});
      }
    }
  }
  function cancelGraphQuery() {
    clearTimeout(state.graphTimer);
    graphQueryVersion++;
  }
  function graphNotice(text, retry = false) {
    const row = document.createElement("li");
    row.className = "code-graph-empty";
    row.textContent = text;
    if (retry) row.append(button("重试搜索", () => void graphQuery()));
    qs("code-graph-results").replaceChildren(row);
  }
  function graphRenderResults(data, scope, version) {
    const rows = [];
    function add(path, hit) {
      if (!path) return;
      const line = hit?.line;
      const row = document.createElement("li");
      const result = button("", () => {
        if (version !== graphQueryVersion || !projectRequestScopeCurrent(scope)) return;
        closeChatPopover();
        window.CoolzhuWorkspacePanels.navigate("project");
        void openViewTab(path, {line});
      });
      result.className = "code-graph-hit";
      result.title = line ? `打开 ${path} 第 ${line} 行` : `打开 ${path}`;
      const name = document.createElement("strong");
      name.textContent = hit ? hit.name : path.split(/[\\/]/).pop();
      const location = document.createElement("span");
      location.textContent = hit ? `${hit.kind} · ${path}:${line}` : `文件 · ${path}`;
      result.append(name, location);
      const edges = [];
      if (hit?.imports?.length) edges.push(`引用 ${hit.imports.join("、")}`);
      if (hit?.imported_by?.length) edges.push(`被 ${hit.imported_by.join("、")} 引用`);
      if (edges.length) {
        const details = document.createElement("small");
        details.textContent = edges.join("  ·  ");
        result.append(details);
      }
      row.append(result);
      rows.push(row);
    }
    for (const hit of data.hits || []) add(hit.path, hit);
    for (const path of data.files || []) add(path);
    if (!rows.length) {
      graphNotice(data.indexed === false ? "先更新索引，再查找符号或文件。" : "未找到匹配的符号或文件。");
      return;
    }
    qs("code-graph-results").replaceChildren(...rows);
  }
  async function graphQuery() {
    cancelGraphQuery();
    const version = graphQueryVersion, scope = projectRequestScope();
    const query = qs("code-graph-query").value.trim();
    const list = qs("code-graph-results");
    if (!query || qs("code-graph-popover").hidden) { list.replaceChildren(); return; }
    const current = () => version === graphQueryVersion && projectRequestScopeCurrent(scope);
    graphNotice("正在查找…");
    list.scrollTop = 0;
    try {
      const data = await requestJson(`/api/code-graph/query?q=${encodeURIComponent(query)}&limit=12`);
      if (current()) graphRenderResults(data, scope, version);
    } catch (error) {
      if (current()) graphNotice(`搜索失败，${error.message}`, true);
    }
  }
  function bindGraphSearch() {
    const input = qs("code-graph-query"), list = qs("code-graph-results");
    if (!input || !list) return;
    function schedule(event) {
      cancelGraphQuery();
      list.replaceChildren();
      if (!event.isComposing && input.value.trim()) state.graphTimer = setTimeout(() => void graphQuery(), 220);
    }
    input.addEventListener("input", schedule);
    input.addEventListener("compositionend", schedule);
    input.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat) void graphQuery();
      } else if (event.key === "ArrowDown" && list.querySelector("button")) {
        event.preventDefault();
        list.querySelector("button").focus();
      }
    });
    list.addEventListener("keydown", event => {
      if (!["ArrowDown","ArrowUp"].includes(event.key)) return;
      const buttons = [...list.querySelectorAll("button")];
      const index = buttons.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      const next = index + (event.key === "ArrowDown" ? 1 : -1);
      (next < 0 ? input : buttons[next])?.focus();
    });
    rebuildButton().addEventListener("click", () => void graphUpdate("rebuild"));
    qs("code-graph-inject").addEventListener("change", event => void graphUpdate("inject",event.target.checked));
    qs("code-graph-retry").addEventListener("click", () => { input.focus(); void graphUpdate("read"); });
    window.addEventListener("coolzhu-workspace-changed", () => {
      closeChatPopover();
      cancelGraphQuery();
      graphRequest = null;
      input.value = "";
      list.replaceChildren();
      const inject = qs("code-graph-inject");
      inject.checked = false;
      inject.disabled = true;
      qs("code-graph-status").title = "";
    });
  }

  // 房间任务清单按会话分组，工具栏的进度不受筛选影响。
  let todosVersion = 0, todosFilter = "all", todosSnapshot = null;
  function todosAgentName(sessionId) {
    const agents = Array.isArray(agentRegistry?.agents) ? agentRegistry.agents : [];
    const found = agents.find(agent => agent?.id === sessionId);
    return found?.display_name || found?.name || sessionId || "未知会话";
  }
  function todosTotals(sessions) {
    let done = 0, total = 0;
    for (const session of Array.isArray(sessions) ? sessions : []) {
      const todos = Array.isArray(session?.todos) ? session.todos : [];
      total += todos.length;
      done += todos.filter(todo => todo?.status === "completed").length;
    }
    return { done, total };
  }
  function todosFeedback(message, retry = false) {
    const feedback = qs("chat-todos-feedback");
    if (!feedback) return;
    feedback.hidden = !message;
    qs("chat-todos-status").textContent = message;
    qs("chat-todos-retry").hidden = !retry;
  }
  function resetRoomTodos() {
    todosVersion++;
    todosSnapshot = null;
    todosFilter = "all";
    const badge = qs("chat-todos-badge");
    if (badge) { badge.hidden = true; badge.textContent = ""; }
    const summary = qs("chat-todos-summary");
    if (summary) summary.textContent = "";
    qs("chat-todos-list")?.replaceChildren();
    todosFeedback("");
  }
  function todosRender(data) {
    const badge = qs("chat-todos-badge"), summary = qs("chat-todos-summary"), list = qs("chat-todos-list");
    const sessions = (Array.isArray(data?.sessions) ? data.sessions : [])
      .filter(session => Array.isArray(session?.todos) && session.todos.length);
    const {done, total} = todosTotals(sessions);
    if (badge) { badge.hidden = !total; badge.textContent = total ? ` ${done}/${total}` : ""; }
    if (summary) summary.textContent = total ? `已完成 ${done}/${total}` : "";
    if (!list) return;
    const labels = {all:`全部 ${total}`, open:`未完成 ${total-done}`, completed:`已完成 ${done}`};
    for (const filter of document.querySelectorAll("[data-todo-filter]")) {
      const key = filter.dataset.todoFilter;
      filter.textContent = labels[key];
      filter.setAttribute("aria-pressed", String(todosFilter === key));
    }
    const groups = [];
    for (const session of sessions) {
      const todos = session.todos.filter(todo => todosFilter === "all"
        || (todo?.status === "completed") === (todosFilter === "completed"));
      if (!todos.length) continue;
      const group = document.createElement("section");
      group.className = "chat-todos-group";
      const head = document.createElement("header");
      const name = document.createElement("b");
      name.textContent = todosAgentName(session.session_id);
      const meta = document.createElement("span");
      meta.className = "chat-todos-meta";
      const time = session.updated_at ? new Date(Number(session.updated_at)).toLocaleString("zh-CN", {hour12:false}) : "";
      meta.textContent = [session.source === "acp-plan" && "历史计划", session.revision != null && `第 ${session.revision} 版`, time].filter(Boolean).join(" · ");
      head.append(name, meta);
      const items = document.createElement("ul");
      items.className = "chat-todos-items";
      for (const todo of todos) {
        const status = ["completed","in_progress"].includes(todo?.status) ? todo.status : "pending";
        const li = document.createElement("li");
        li.className = `chat-todos-item is-${status}`;
        const label = document.createElement("span");
        label.className = "chat-todos-state";
        label.textContent = status === "completed" ? "已完成" : status === "in_progress" ? "进行中" : "待开始";
        const text = document.createElement("span");
        text.className = "chat-todos-text";
        text.textContent = String(todo?.content ?? "");
        li.append(label, text);
        if (todo?.priority) {
          const priority = document.createElement("small");
          priority.className = "chat-todos-priority";
          const names = {high:"高", medium:"中", low:"低"};
          priority.textContent = `${Object.hasOwn(names,todo.priority) ? names[todo.priority] : todo.priority}优先级`;
          li.append(priority);
        }
        if (status === "in_progress" && todo.activeForm && todo.activeForm !== todo.content) {
          const active = document.createElement("small");
          active.className = "chat-todos-active";
          active.textContent = String(todo.activeForm);
          li.append(active);
        }
        items.append(li);
      }
      group.append(head, items);
      groups.push(group);
    }
    if (!groups.length && data) {
      const empty = note(!total ? "本聊暂无待办。会话处理多步任务时会在这里列出进度。"
        : todosFilter === "open" ? "本聊待办已全部完成。" : "暂无已完成的待办。");
      empty.className = "chat-todos-empty";
      groups.push(empty);
    }
    list.replaceChildren(...groups);
  }
  async function todosRefresh() {
    const scope = scopeSnapshot(), version = ++todosVersion;
    if (!scope.room) {
      todosSnapshot = null;
      todosRender(null);
      todosFeedback("请先选择聊天室。");
      return;
    }
    const current = () => scopeMatches(scope) && version === todosVersion;
    if (!todosSnapshot) todosFeedback("正在读取待办…");
    try {
      const data = await requestJson(`/api/chat/rooms/${encodeURIComponent(scope.room)}/todos`);
      if (!current()) return;
      todosSnapshot = data;
      todosFeedback("");
      todosRender(data);
    } catch (error) {
      if (!current()) return;
      if (error.status === 404) { todosSnapshot = null; todosRender(null); }
      todosFeedback(todosSnapshot ? "更新失败，当前显示上次读取的待办。" : "未能读取当前聊天室的待办。", true);
    }
  }
  function todosSetOpen(open) {
    if (!open) { closeChatPopover(true); return; }
    todosRender(todosSnapshot);
    showChatPopover("chat-todos", '[data-todo-filter][aria-pressed="true"]');
    void todosRefresh();
  }
  function bindChatPopovers() {
    for (const [name, toggle] of [["code-graph", graphSetOpen], ["chat-todos", todosSetOpen]]) {
      const trigger = document.querySelector(`[data-action="${name}-open"]`);
      const panel = qs(name + "-popover");
      if (!panel || !trigger) continue;
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.addEventListener("click", () => toggle(panel.hidden));
      panel.querySelector(`[data-action="${name}-close"]`).addEventListener("click", () => toggle(false));
    }
    for (const filter of document.querySelectorAll("[data-todo-filter]")) {
      filter.addEventListener("click", () => {
        if (filter.dataset.todoFilter === todosFilter) return;
        todosFilter = filter.dataset.todoFilter;
        todosRender(todosSnapshot);
        qs("chat-todos-list").scrollTop = 0;
      });
    }
    qs("chat-todos-retry")?.addEventListener("click", () => {
      qs("chat-todos-popover").querySelector('[aria-pressed="true"]')?.focus();
      todosFeedback("正在重新读取…");
      void todosRefresh();
    });
    const outside = event => {
      if (chatPopover && !chatPopover.panel.contains(event.target) && !chatPopover.trigger.contains(event.target)) closeChatPopover();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", positionChatPopover);
    const toolbar = document.querySelector(".chat-history-toolbar");
    if (toolbar && typeof ResizeObserver === "function") new ResizeObserver(positionChatPopover).observe(toolbar);
    bindGraphSearch();
  }

  function init() {
    if (state.initialized) return; state.initialized = true;
    mountExtraControls(); mountModelSettings(activeSessionId); syncModelSession(activeSessionId);
    document.querySelectorAll('[data-action="chat-history-open"]').forEach(node => node.addEventListener("click", openHistory));
    bindChatPopovers();
    void todosRefresh();
    bindHistorySearch();
    qs("chat-return-latest")?.addEventListener("click", async () => {
      const scope = scopeSnapshot(); state.locateVersion++;
      try { await loadChatRoomMessages(scope.room); if (scopeMatches(scope)) qs("chat-return-latest").hidden = true; }
      catch (error) { if (scopeMatches(scope)) report(error); }
    });
    qs("chat-usage-refresh")?.addEventListener("click", () => void refreshUsage());
    qs("chat-usage-meter")?.addEventListener("click", () => {
      if (!activeChatRoomId) return;
      qs("usage-scope").value = "room";
      qs("usage-period").value = "0";
      openChatToolWindow("usage");
      const panel = qs("chat-usage-list")?.closest(".usage-panel");
      if (panel) panel.scrollTop = 0;
    });
    for (const role of ["usage-scope", "usage-period"]) {
      qs(role)?.addEventListener("change", () => void refreshUsage({ meter: false }));
    }
    qs("usage-group")?.addEventListener("change", () => {
      if (usageReport) renderUsageDetails(usageReport);
    });
    const meterMode = qs("usage-meter-mode");
    if (meterMode) {
      try { meterMode.value = localStorage.getItem("coolzhu.usage-meter") || "both"; } catch {}
      if (!meterMode.value) meterMode.value = "both";
      renderUsageMeter(null);
      meterMode.addEventListener("change", () => {
        try { localStorage.setItem("coolzhu.usage-meter", meterMode.value); } catch {}
        renderUsageMeter(meterReport);
        if (meterMode.value !== "hidden") void refreshUsage({ panel: false });
      });
    }
    document.addEventListener("pointerdown", event => {
      if (state.popup && !event.target.closest("dialog[open]") && !state.popup.contains(event.target) && !state.trigger?.contains(event.target)) closePopup();
    });
    document.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || event.target.closest?.("dialog[open]")) return;
      if (event.key === "Escape" && chatPopover) { event.preventDefault(); closeChatPopover(true); return; }
      if (event.key === "Escape" && state.popup) { event.preventDefault(); closePopup(true); }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") { event.preventDefault(); openHistory(); qs("chat-history-query")?.focus(); }
      if (state.popup && !state.popup.classList.contains("workspace-picker") && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        const list = state.popup.querySelector('[data-role="chat-room-list"]');
        if (list && (list.contains(event.target) || event.target === qs("chat-room-search"))) {
          const selector = event.target.matches("[data-manage-room]") ? "[data-manage-room]" : "[data-room-id]";
          const rooms = [...list.querySelectorAll(selector)].filter(item => !item.disabled);
          if (!rooms.length) return;
          const i = rooms.indexOf(event.target), down = event.key === "ArrowDown";
          const next = i < 0 ? (down ? 0 : rooms.length - 1) : (i + (down ? 1 : -1) + rooms.length) % rooms.length;
          event.preventDefault();
          rooms[next]?.focus();
          return;
        }
        const options = [...state.popup.querySelectorAll("button:not([disabled]),input,select")];
        const index = options.indexOf(document.activeElement);
        if (options.length) { event.preventDefault(); options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length].focus(); }
      }
    });
    window.addEventListener("resize", positionEnvironmentPopup);
  }
  return {init,popup,closePopup,changeEnvironment,report,intercept,streamEvent,finish,prepareDelta,refreshInsights,refreshUsage,annotate,openHistory,search,locate,duration,syncModelSession,focusSessionTools,recipientTargetsChanged,roomChanged,todosRefresh,
    get changingEnvironment() { return state.switching; }};
})();
