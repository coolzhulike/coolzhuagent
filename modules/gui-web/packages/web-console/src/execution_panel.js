/* 右栏执行页。只消费共享执行事实，不切换聊天室、不修改定时配置。 */
(() => {
  const labels = { running: "执行中", cancel_requested: "正在请求停止", completed: "已完成", failed: "失败", interrupted: "已停止等待", outcome_unknown: "结果待核查" };
  const node = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = String(text);
    if (cls) el.className = cls;
    return el;
  };
  function mount(root, options = {}) {
    if (!root) return null;
    root.__executionPanel?.dispose();
    let timer, busy = false, generation = 0, selected = null, disposed = false, scopePromise = null, detailGeneration = 0;
    const controllers = new Set();
    const snapshot = () => ({ generation, project: options.getScope?.() });
    const current = captured => !disposed && captured.generation === generation
      && captured.project?.workspace === options.getScope?.()?.workspace
      && captured.project?.generation === options.getScope?.()?.generation;
    const obsolete = () => new DOMException("执行页工程或请求已改变", "AbortError");
    async function transport(url, captured, init = {}) {
      if (!current(captured)) throw obsolete();
      const controller = new AbortController(); controllers.add(controller);
      try {
        const response = await fetch(url, { ...init, signal: controller.signal });
        const data = await response.json();
        if (!current(captured)) throw obsolete();
        if (!response.ok) throw new Error(data.error?.message || data.error || data.message || `请求失败 (${response.status})`);
        return data;
      } finally { controllers.delete(controller); }
    }
    async function request(url, captured, init = {}) {
      if (!captured.project?.workspace) throw new Error("执行页尚未绑定工程，请等待工程加载");
      if (!scopePromise) {
        const pendingScope = transport("/api/workspace", captured).then(value => {
          if (value.workspace !== captured.project.workspace || !value.workspace_id || !value.configuration_scope)
            throw new Error("执行页工程已改变，请刷新后重新打开");
          return { workspace: value.workspace_id, configuration: value.configuration_scope };
        });
        scopePromise = pendingScope;
        // 只释放本次失败查询；旧工程迟到失败不能清掉新工程缓存。不会重放任何POST。
        void pendingScope.catch(() => { if (scopePromise === pendingScope) scopePromise = null; });
      }
      const scope = await scopePromise;
      if (!current(captured)) throw obsolete();
      return transport(url, captured, { ...init, headers: { "Content-Type": "application/json",
        "X-Coolzhu-Workspace-Id": scope.workspace, "X-Coolzhu-Configuration-Scope": scope.configuration } });
    }
    const sourceNames = { session_tool: "会话工具", scheduled: "定时任务", goal_phase: "目标阶段" };
    const header = node("header", null, "execution-heading");
    const count = node("small");
    const refresh = node("button", "刷新"); refresh.type = "button";
    header.append(node("strong", "执行记录"), count, refresh);
    const filters = node("div", null, "execution-filters");
    function addFilter(label, all, values) {
      const select = node("select");
      select.setAttribute("aria-label", label);
      for (const [value, name] of [["", all], ...Object.entries(values)]) {
        const option = node("option", name);
        option.value = value;
        select.append(option);
      }
      filters.append(select);
      select.onchange = () => { detailGeneration++; loadingDetail = false; renderList(); };
      return select;
    }
    const source = addFilter("执行来源", "全部来源", sourceNames);
    const state = addFilter("执行状态", "全部状态", labels);
    const clear = node("button", "清除筛选", "execution-clear");
    clear.type = "button";
    clear.hidden = true;
    clear.onclick = () => {
      source.value = state.value = "";
      detailGeneration++;
      loadingDetail = false;
      renderList();
      source.focus({preventScroll:true});
    };
    filters.append(clear);
    const status = node("p", "", "execution-notice"); status.setAttribute("role", "status");
    const list = node("div", null, "execution-list");
    const details = node("section", null, "execution-details"); details.hidden = true;
    root.replaceChildren(header, filters, status, list, details);
    const field = (name, value) => { const p = node("p"); p.append(node("b", `${name}：`), node("span", value ?? "未提供")); return p; };
    const scroller = root.closest?.('[data-role="schedules-panel"]') || root;
    const stopping = new Set();
    let records = [], listScroll = 0, returnButton = null, loadingDetail = false, listKey = null;
    const phaseLabel = item => labels[item.status] || item.status;
    function closeDetail() {
      detailGeneration++;
      loadingDetail = false;
      selected = null;
      details.hidden = true;
      details.replaceChildren();
      header.hidden = filters.hidden = list.hidden = false;
      status.textContent = "";
      scroller.scrollTop = listScroll;
      returnButton?.focus({preventScroll:true});
      returnButton = null;
      void refreshList();
    }
    function detail(item) {
      const captured = snapshot();
      const detailCurrent = () => current(captured) && selected === item.spec.id && details.contains(trace);
      selected = item.spec.id;
      header.hidden = filters.hidden = list.hidden = true;
      details.hidden = false;
      const controls = node("footer");
      const close = node("button", "返回执行列表"); close.type = "button"; close.onclick = closeDetail;
      const update = node("button", "刷新详情"); update.type = "button";
      update.onclick = () => loadDetail(item.spec.id, update);
      controls.append(close, update);
      const meta = node("details");
      meta.append(node("summary", "执行信息与模型用量"), field("执行 ID", item.spec.id),
        field("父执行", item.spec.parent_execution_id || item.spec.parent_run_id || "根执行"),
        field("房间", item.spec.room_id), field("来源", item.spec.source_id),
        field("截止", new Date(item.spec.deadline_ms).toLocaleString()),
        node("pre", JSON.stringify(item.usage_attempts || [], null, 2)));
      if (item.subtree) {
        meta.append(node("h4", "本执行及后代汇总"),
          field("后代执行数", item.subtree.descendant_count), field("去重请求数", item.subtree.usage_attempt_count),
          field("输入 token", item.subtree.input_tokens ?? "用量未知"), field("输出 token", item.subtree.output_tokens ?? "用量未知"),
          node("pre", JSON.stringify(item.subtree.execution_ids, null, 2)));
      }
      const trace = node("button", "查看运行轨迹"); trace.type = "button";
      const run = item.run_id || item.spec.parent_run_id;
      trace.disabled = !run;
      const output = node("pre"); output.hidden = true; output.setAttribute("aria-label", "真实运行轨迹");
      trace.onclick = async () => {
        trace.disabled = true;
        try {
          const data = await request(`/api/executions/${encodeURIComponent(item.spec.id)}/trace`, captured);
          if (!detailCurrent()) return;
          const found = data.runs?.find(row => row.run_id === run);
          if (!found) throw new Error("本执行的运行轨迹尚不可用");
          output.textContent = JSON.stringify(found, null, 2);
          output.hidden = false;
          status.textContent = "";
          trace.textContent = "刷新运行轨迹";
          output.scrollIntoView?.({block:"nearest"});
        } catch (error) { if (detailCurrent() && error.name !== "AbortError") status.textContent = error.message; }
        finally { if (detailCurrent()) trace.disabled = false; }
      };
      details.replaceChildren(controls, node("h4", item.spec.summary || "执行详情"),
        field("状态", phaseLabel(item)), field("模型 / 会话", `${item.spec.provider} · ${item.spec.model} / ${item.spec.session_id}`),
        node("pre", item.result || item.error || "尚无终态结果"), meta, trace, output);
      scroller.scrollTop = 0;
      close.focus?.({preventScroll:true});
    }
    async function loadDetail(id, button) {
      const captured = snapshot(), version = ++detailGeneration;
      loadingDetail = true;
      button.disabled = true;
      try {
        const value = await request(`/api/executions/${encodeURIComponent(id)}`, captured);
        if (!current(captured) || version !== detailGeneration) return;
        if (value.spec?.id !== id) throw new Error("执行信息已变化，请重新选择。");
        if (!selected) {
          listScroll = scroller.scrollTop;
          returnButton = button;
        }
        status.textContent = "";
        detail(value);
      } catch (error) {
        if (current(captured) && version === detailGeneration && error.name !== "AbortError") status.textContent = error.message;
      } finally {
        if (version === detailGeneration) loadingDetail = false;
        button.disabled = false;
      }
    }
    function renderList() {
      const captured = snapshot();
      const items = records.filter(item => (!source.value || item.spec.source === source.value)
        && (!state.value || item.status === state.value));
      clear.hidden = !source.value && !state.value;
      count.textContent = source.value || state.value ? `显示 ${items.length} / ${records.length} 项` : `共 ${records.length} 项`;
      // 轮询无变化时保留原卡片，避免正在选择的文字或按下的按钮被替换。
      const rows = items.map(item => {
        const spec = item.spec;
        const preview = item.result || item.error || "";
        return {
          id: spec.id, source: spec.source, summary: spec.summary, status: item.status,
          avatarUrl: options.getAvatar?.(spec) || window.CoolzhuBrandAvatars?.url(window.CoolzhuBrandAvatars.resolve(spec)),
          model: `${spec.provider} · ${spec.model} / ${spec.session_id}`,
          elapsed: item.elapsed_ms == null ? "尚未统计" : `${Math.floor(item.elapsed_ms / 1000)} 秒`,
          usage: `输入 ${item.input_tokens ?? "未知"} · 输出 ${item.output_tokens ?? "未知"} token`,
          attempts: item.usage_attempt_count, last: item.usage_attempts?.at(-1)?.status,
          preview: preview.length > 180 ? `${preview.slice(0, 180)}…` : preview,
          canCancel: item.can_cancel, pending: stopping.has(spec.id) || item.status === "cancel_requested",
        };
      });
      const key = JSON.stringify([records.length > 0, rows]);
      if (listKey === key) return;
      const focused = list.contains?.(document.activeElement) ? document.activeElement : null;
      const focusId = focused?.closest("article")?.dataset.executionId;
      list.replaceChildren();
      if (!items.length) list.append(node("p", records.length ? "没有符合筛选条件的执行记录。" : "当前工程暂无执行记录。", "execution-empty"));
      for (const item of rows) {
        const { id, avatarUrl, pending } = item;
        const card = node("article", null, "execution-card");
        card.dataset.state = item.status;
        card.dataset.executionId = id;
        const head = node("header");
        if (avatarUrl) {
          const avatar = node("img", null, "execution-avatar brand-avatar");
          avatar.src = avatarUrl; avatar.alt = ""; avatar.setAttribute("aria-hidden", "true");
          head.append(avatar);
        }
        head.append(node("span", sourceNames[item.source] || item.source, "execution-source"), node("b", phaseLabel(item)));
        card.append(head, node("h4", item.summary || "执行任务"));
        if (item.status === "running") {
          card.append(field("进展", item.attempts
            ? `已记录 ${item.attempts} 次请求${item.last ? " · " + (labels[item.last] || item.last) : ""}` : "等待模型请求回执"));
        }
        card.append(field("模型 / 会话", item.model), field("耗时", item.elapsed), field("用量", item.usage));
        if (item.preview) card.append(node("p", item.preview, "execution-result"));
        const actions = node("footer");
        const show = node("button", "详情与轨迹"); show.type = "button";
        show.onclick = () => { if (current(captured)) void loadDetail(id, show); };
        actions.append(show);
        let cancel;
        if (item.canCancel) {
          cancel = node("button", pending ? "正在停止" : "停止执行", "execution-stop");
          cancel.type = "button";
          cancel.disabled = pending;
          cancel.onclick = async () => {
            if (!current(captured) || stopping.has(id) || cancel.disabled) return;
            stopping.add(id);
            listKey = null;
            cancel.disabled = true;
            cancel.textContent = "正在停止";
            try {
              await request(`/api/executions/${encodeURIComponent(id)}/cancel`, captured, { method: "POST", body: "{}" });
              if (current(captured)) status.textContent = "已请求停止，正在等待执行结果。";
            } catch (error) {
              if (current(captured) && error.name !== "AbortError") {
                status.textContent = error.message;
                stopping.delete(id);
                renderList();
              }
            }
          };
          actions.append(cancel);
        }
        card.append(actions);
        list.append(card);
        if (focusId === id) (cancel && !cancel.disabled && focused.className === "execution-stop" ? cancel : show).focus({preventScroll:true});
      }
      listKey = key;
    }
    async function refreshList() {
      if (busy || disposed || root.hidden || document.hidden || selected || loadingDetail) return;
      busy = true;
      const captured = snapshot();
      try {
        const data = await request("/api/executions", captured);
        if (!current(captured) || selected || loadingDetail) return;
        records = data.executions;
        for (const id of stopping) {
          if (!records.some(item => item.spec.id === id && item.can_cancel)) stopping.delete(id);
        }
        if (!stopping.size) status.textContent = "";
        renderList();
      } catch (error) { if (current(captured) && error.name !== "AbortError") status.textContent = error.message; }
      finally { if (current(captured)) busy = false; }
    }
    function invalidate() {
      generation++; detailGeneration++; controllers.forEach(controller => controller.abort()); controllers.clear();
      scopePromise = null; busy = false; selected = null; details.hidden = true;
      records = []; returnButton = null; loadingDetail = false; stopping.clear(); count.textContent = "";
      source.value = state.value = ""; clear.hidden = true; listKey = null;
      header.hidden = filters.hidden = list.hidden = false;
      details.replaceChildren(); list.replaceChildren(); status.textContent = "";
    }
    const workspaceChanged = () => { invalidate(); queueMicrotask(refreshList); };
    window.addEventListener("coolzhu-workspace-changed", workspaceChanged);
    window.addEventListener("coolzhu-project-scope-changed", workspaceChanged);
    refresh.onclick = refreshList;
    const observer = new MutationObserver(() => { if (!root.hidden) refreshList(); });
    observer.observe(root, { attributes: true, attributeFilter: ["hidden"] });
    timer = setInterval(refreshList, 3000); refreshList();
    const api = { refresh: refreshList, dispose() { invalidate(); disposed = true; clearInterval(timer); observer.disconnect(); window.removeEventListener("coolzhu-workspace-changed", workspaceChanged); window.removeEventListener("coolzhu-project-scope-changed", workspaceChanged); root.replaceChildren(); } };
    root.__executionPanel = api;
    return api;
  }
  window.CoolzhuExecutionPanel = { mount };
})();
