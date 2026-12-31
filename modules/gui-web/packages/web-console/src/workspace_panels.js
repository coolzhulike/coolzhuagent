/* 快捷轨与内容工作区：只管理页面生命周期，业务仍由现有服务负责。 */
window.CoolzhuWorkspacePanels = (() => {
  let api;
  let scopeId = "";
  let traceController = null;
  let traceBefore = null;
  let archiveBefore = null;
  let traceMessageId = null;
  let tabs = [];
  let selectedTab = "";
  let scopedWidth = null;
  let activationVersion = 0;
  let panelTrail = [];
  let returning = false;
  const scrolledNodes = new Set();
  const storageKey = "coolzhu.preview-tabs.v1";
  const qs = role => document.querySelector(`[data-role="${role}"]`);
  const traceKinds = new Set(["reasoning", "tool-call", "tool-result", "tool-summary", "computer-use", "vision-computer-use"]);
  const element = (tag, text) => { const node = document.createElement(tag); if (text != null) node.textContent = text; return node; };
  const scopeKey = () => { const scope = api.scope(); return `${scope.workspace}\u0000${scope.room}\u0000${scope.session || ""}`; };
  const tabKey = ref => (ref.file ? "file:" + ref.locator.replaceAll("\\", "/").toLowerCase() : ref.locator);
  function saveTabs() {
    if (!scopeId) return;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
      const entries = Object.entries(saved).filter(([key,value]) => key !== scopeId && value && typeof value === "object").sort((a,b) => (b[1].updated || 0) - (a[1].updated || 0)).slice(0,19);
      const valid = tabs.filter(tab => !tab.ref.locator.startsWith("blob:") && (!tab.ref.file || tab.authorized));
      entries.push([scopeId, {updated:Date.now(),selected:selectedTab,width:scopedWidth,tabs:valid.map(tab => ({locator:tab.ref.locator,label:tab.ref.label,line:tab.ref.line,sourceMessageId:tab.ref.sourceMessageId,revision:tab.ref.revision}))}]);
      localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(entries)));
    } catch (_) { /* 浏览器存储不可用时继续提供本次预览。 */ }
  }
  function restoreTabs() {
    tabs = []; selectedTab = ""; scopedWidth = api.defaultWidth;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}")[scopeId];
      if (Number.isFinite(saved?.width)) scopedWidth = saved.width;
      for (const entry of (Array.isArray(saved?.tabs) ? saved.tabs : []).slice(0,12)) {
        if (typeof entry.locator !== "string" || entry.locator.length > 4096 || entry.locator.startsWith("blob:")) continue;
        const ref = window.CoolzhuContentPreview?.reference(entry.locator, String(entry.label || "").slice(0,120));
        if (!ref) continue;
        if (Number.isSafeInteger(entry.line) && entry.line > 0) ref.line = entry.line;
        if (typeof entry.sourceMessageId === "string" && entry.sourceMessageId.length <= 256) ref.sourceMessageId = entry.sourceMessageId;
        if (typeof entry.revision === "string" && entry.revision.length <= 256) ref.revision = entry.revision;
        const id = tabKey(ref); if (!tabs.some(tab => tab.id === id)) tabs.push({id,ref,authorized:true,restored:true});
      }
      selectedTab = tabs.some(tab => tab.id === saved?.selected) ? saved.selected : tabs[0]?.id || "";
    } catch (_) { /* 损坏的本地状态不阻止打开聊天。 */ }
    api.setWidth?.(scopedWidth); renderTabs();
  }
  function widthChanged(width) { if (Number.isFinite(width)) { scopedWidth = width; saveTabs(); } }
  function currentWidth() { return scopeId === scopeKey() && Number.isFinite(scopedWidth) ? scopedWidth : null; }
  function renderTabs() {
    const bar = qs("preview-tabs"); if (!bar) return;
    bar.replaceChildren();
    bar.hidden = !tabs.length || !["preview", "browser"].includes(api.active());
    const reopen = qs("preview-tabs-reopen"); if (reopen) { reopen.hidden = !tabs.length; setWuxiaIconOnly(reopen, "file", `打开已保留的预览标签 (${tabs.length})`); }
    const selected = tabs.find(tab => tab.id === selectedTab);
    if (selected?.ref.sourceMessageId) {
      const source = element("button", "来源"); source.type = "button"; source.className = "workspace-preview-source";
      setWuxiaIconOnly(source, "chat", "回到引用此内容的聊天消息");
      source.addEventListener("click", () => locateAfterHome(selected.ref.sourceMessageId)); bar.append(source);
    }
    for (const tab of tabs) {
      const item = element("div"); item.className = "workspace-preview-tab";
      const select = element("button", tab.ref.label || tab.ref.locator); select.type = "button"; select.className = "workspace-preview-tab-select";
      select.title = tab.ref.locator; select.setAttribute("role", "tab"); select.setAttribute("aria-selected", String(tab.id === selectedTab));
      select.addEventListener("click", () => void activateTab(tab.id));
      const close = element("button"); close.type = "button"; close.className = "workspace-preview-tab-close";
      setWuxiaIconOnly(close, "stop", `关闭 ${tab.ref.label}`);
      close.addEventListener("click", () => closeTab(tab.id)); item.append(select, close); bar.append(item);
    }
  }
  async function activateTab(id) {
    const tab = tabs.find(item => item.id === id); if (!tab) return;
    selectedTab = id; tab.restored = false; saveTabs();
    const version = ++activationVersion; const key = scopeKey();
    const current = () => key === scopeKey() && version === activationVersion && selectedTab === id;
    if (tab.ref.kind === "web" && !tab.ref.file) {
      window.CoolzhuContentPreview?.dispose();
      await api.openBrowser(tab.ref.locator); renderTabs(); return;
    }
    api.open("preview"); renderTabs();
    await window.CoolzhuContentPreview.open(qs("content-preview"), tab.ref, {
      isCurrent: () => current() && api.active() === "preview",
      onResolved: metadata => { if (current()) { tab.authorized = true; if (metadata?.revision) tab.ref.revision = metadata.revision; saveTabs(); } },
      onLocation: line => { if (current()) { tab.ref.line = line; saveTabs(); } },
      openBrowser: url => api.openBrowser(url),
    });
  }
  function closeTab(id) {
    const index = tabs.findIndex(tab => tab.id === id); if (index < 0) return;
    const wasSelected = selectedTab === id; tabs.splice(index,1);
    if (wasSelected) { activationVersion++; window.CoolzhuContentPreview?.dispose(); void window.CoolzhuNativeBrowserPanel?.close().catch(() => {}); selectedTab = tabs[Math.min(index,tabs.length-1)]?.id || ""; }
    saveTabs(); renderTabs();
    // 关闭标签不代表授权加载相邻网页；保留标签待用户点击。
    if (wasSelected) showRestoredTabs();
  }
  function showRestoredTabs() {
    if (!tabs.length) { home(); return; }
    api.open("preview"); renderTabs();
    const host = qs("content-preview"); if (!host) return;
    host.replaceChildren(element("p", "已保留当前会话的预览标签。点击上方标签重新打开内容；网页和媒体不会自动载入或播放。"));
  }
  // 只记录本地面板。返回时不能自动加载旧网页、媒体或启动终端。
  const returnable = new Set(["schedules","project","settings","clawbot","usage","history","memory","skills","plugin-market","app-update","local-model"]);
  function rememberPanel(id) {
    if (returning || !returnable.has(id)) return;
    const host = qs("chat-tool-host-content");
    const scroll = [];
    for (const node of scrolledNodes) {
      if (host?.contains(node) && (node.scrollTop || node.scrollLeft)) {
        scroll.push({node, top:node.scrollTop, left:node.scrollLeft});
      }
    }
    panelTrail = panelTrail.filter(item => item.id !== id);
    panelTrail.push({id, scroll, scope:scopeKey(), task:id === "schedules" ? taskTab : null});
  }
  function renderPanelActions() {
    const id = api.active();
    const previous = panelTrail.at(-1);
    const button = document.querySelector('[data-action="chat-tool-back"]');
    const close = document.querySelector('[data-action="chat-tool-close"]');
    if (!button || !close) return;
    const browser = id === "browser";
    button.hidden = !previous && !browser;
    const name = previous && (previous.id === "project" ? "文件" : api.label(previous.id));
    if (previous) button.replaceChildren("← 返回", element("span", name));
    else button.textContent = "收起";
    button.title = previous ? `返回${name}` : "收起浏览器，回到聊天";
    button.setAttribute("aria-label", previous ? `返回${name}` : "收起浏览器");
    const terminal = id === "terminal";
    const localModel = id === "local-model";
    close.title = browser ? "关闭浏览器页面并回到聊天"
      : localModel ? "收起服务设置，保留服务运行状态"
      : terminal ? "收起终端面板，保留运行中的命令" : `关闭${api.label(id) || "当前工具"}并回到聊天`;
    close.setAttribute("aria-label", browser ? "关闭页面" : terminal ? "收起终端面板" : localModel ? "收起服务设置" : close.title);
    const text = close.querySelector("span");
    text.textContent = terminal || localModel ? "收起" : "关闭页面";
    text.hidden = !browser && !terminal && !localModel;
  }
  function back() {
    const previous = panelTrail.pop();
    if (!previous || previous.scope !== scopeKey()) { home(); return; }
    returning = true;
    try {
      if (previous.task) openTaskTab(previous.task);
      else navigate(previous.id);
    } finally { returning = false; }
    requestAnimationFrame(() => {
      if (api.active() !== previous.id || scopeKey() !== previous.scope) return;
      const host = qs("chat-tool-host-content");
      for (const {node, top, left} of previous.scroll) {
        if (!host?.contains(node)) continue;
        node.scrollTop = top;
        node.scrollLeft = left;
        scrolledNodes.add(node);
      }
    });
  }
  function panelOpened() {
    panelTrail = panelTrail.filter(item => item.id !== api.active() && item.scope === scopeKey());
    renderPanelActions();
    renderTabs();
    if (api.active() === "browser") window.CoolzhuNativeBrowserPanel?.resume();
  }
  function browserLocation(url) {
    if (api.active() !== "browser" || !/^https?:/i.test(url)) return;
    const ref = window.CoolzhuContentPreview?.reference(url, url); if (!ref || ref.file) return;
    let tab = tabs.find(item => item.id === selectedTab);
    // 地址栏导航也要拥有网页标签；保留先前文件标签及其消息来源。
    if (!tab || tab.ref.kind !== "web") {
      const id = tabKey(ref);
      tab = tabs.find(item => item.id === id);
      if (!tab) { tab = {id,ref,authorized:true}; tabs.push(tab); }
    }
    // 网页标签跟随已接纳的实际地址；最初引用的聊天消息仍由来源索引保留。
    tab.ref = {...tab.ref,locator:ref.locator,label:ref.locator,kind:"web"};
    const next = tabKey(tab.ref); tabs = tabs.filter(item => item === tab || item.id !== next); tab.id = next; selectedTab = next;
    saveTabs(); renderTabs();
  }
  function home(options = {}) {
    activationVersion++; api.close({disposeBrowser:options.disposeBrowser === true}); api.collapse(options.preserveScroll !== false); renderTabs();
    qs("message-input")?.focus({preventScroll:true});
  }
  function locateAfterHome(id) {
    const scope = scopeKey();
    home({preserveScroll:false});
    const panel = document.querySelector(".chat-workbench-window .chat-window-panel, .chat-window-panel");
    let finished = false;
    let fallback;
    const settle = () => {
      if (finished) return;
      finished = true;
      panel?.removeEventListener("transitionend", onTransitionEnd);
      clearTimeout(fallback);
      if (scopeKey() === scope) void window.CoolzhuChatExperience?.locate(id);
    };
    const onTransitionEnd = event => {
      if (event.target === panel && event.propertyName === "grid-template-columns") settle();
    };
    panel?.addEventListener("transitionend", onTransitionEnd);
    fallback = setTimeout(settle, 250);
  }
  function restoreDockPins(raw, available) {
    let ids;
    try { ids = JSON.parse(raw); } catch {}
    if (!Array.isArray(ids)) ids = ["usage", "clawbot"];
    return [...new Set(ids.filter(id => available.has(id)))];
  }

  function initDockPins(panel, trigger, placePanel) {
    const host = qs("dock-pins");
    if (!host) return;
    const storageKey = "coolzhu.dock.pinned";
    const tools = new Map(Array.from(panel.querySelectorAll("[data-window-target]"), button => [button.dataset.windowTarget, button]));
    let raw;
    try { raw = localStorage.getItem(storageKey); } catch {}
    let pins = restoreDockPins(raw, tools);
    const render = () => {
      host.hidden = !pins.length;
      host.replaceChildren(...pins.map(id => {
        const copy = tools.get(id).cloneNode(true);
        delete copy.dataset.windowTarget;
        copy.dataset.pinnedTarget = id;
        if (id === "plugin-market") copy.querySelector("span").textContent = "插件";
        if (id === "local-model") copy.querySelector("span").textContent = "模型";
        copy.addEventListener("click", () => navigate(id));
        return copy;
      }));
      panel.querySelectorAll("[data-pin-tool]").forEach(pin => {
        const id = pin.dataset.pinTool;
        const pinned = pins.includes(id);
        pin.textContent = pinned ? "已固定" : "固定";
        pin.setAttribute("aria-pressed", String(pinned));
        pin.title = `${pinned ? "取消固定" : "固定到左栏"} · ${tools.get(id).title}`;
        pin.setAttribute("aria-label", pin.title);
      });
      const active = panel.querySelector('.window-tab[aria-pressed="true"]')?.dataset.windowTarget;
      trigger.classList.toggle("is-active", Boolean(active && !pins.includes(active)));
    };
    for (const [id, tool] of tools) {
      const row = document.createElement("div");
      row.className = "dock-tool-row";
      const pin = document.createElement("button");
      pin.type = "button";
      pin.dataset.pinTool = id;
      pin.addEventListener("click", () => {
        pins = pins.includes(id) ? pins.filter(item => item !== id) : [...pins, id];
        try { localStorage.setItem(storageKey, JSON.stringify(pins)); } catch {}
        render();
        if (pins.includes(id)) host.lastElementChild?.scrollIntoView({block:"nearest"});
        placePanel();
      });
      tool.replaceWith(row);
      row.append(tool, pin);
    }
    render();
  }

  function initMoreDock() {
    const more = qs("window-dock-more");
    const trigger = more?.querySelector("summary");
    const panel = more?.querySelector(".window-dock-secondary");
    const items = Array.from(panel?.querySelectorAll("button") || []);
    if (!more || !trigger || !panel || !items.length) return;
    const labels = qs("dock-label-toggle");
    const rail = qs("workbench-quick-rail");
    const setLabels = visible => {
      rail?.classList.toggle("icons-only", !visible);
      labels?.setAttribute("aria-pressed", String(visible));
    };
    try { setLabels(localStorage.getItem("coolzhu.dock.labels") !== "off"); } catch { setLabels(true); }
    labels?.addEventListener("click", () => {
      const visible = labels.getAttribute("aria-pressed") !== "true";
      setLabels(visible);
      try { localStorage.setItem("coolzhu.dock.labels", visible ? "on" : "off"); } catch {}
      placePanel();
    });
    // 弹出层脱离窄导航的滚动容器，保持在窗口内，旧版内核仍可用内联列表。
    const placePanel = () => {
      if (!more.open || !panel.showPopover) return;
      if (!panel.matches(":popover-open")) panel.showPopover();
      const rect = trigger.getBoundingClientRect();
      panel.style.top = `${Math.max(6, Math.min(rect.top, innerHeight - panel.offsetHeight - 8))}px`;
      panel.style.left = `${Math.max(6, Math.min(rect.right + 10, innerWidth - panel.offsetWidth - 8))}px`;
    };
    if (!panel.showPopover) panel.removeAttribute("popover");
    initDockPins(panel, trigger, placePanel);
    window.addEventListener("resize", placePanel);
    more.closest("nav")?.addEventListener("scroll", placePanel, {passive:true});
    const close = (restoreFocus = false) => {
      if (!more.open) return;
      more.open = false;
      trigger.setAttribute("aria-expanded", "false");
      if (restoreFocus) trigger.focus({preventScroll:true});
    };
    more.addEventListener("toggle", () => {
      trigger.setAttribute("aria-expanded", String(more.open));
      if (more.open) placePanel();
      else panel.hidePopover?.();
    });
    more.addEventListener("keydown", event => {
      if (event.key === "Escape" && more.open) {
        event.preventDefault(); event.stopPropagation(); close(true); return;
      }
      if (event.target === trigger && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        more.open = true;
        placePanel();
        (event.key === "ArrowDown" ? items[0] : items[items.length - 1]).focus({preventScroll:true});
        return;
      }
      const row = event.target.closest(".dock-tool-row");
      const pin = event.target.closest("[data-pin-tool]");
      if (row && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
        event.preventDefault();
        row.querySelector(event.key === "ArrowRight" ? "[data-pin-tool]" : ".window-tab")?.focus();
        return;
      }
      const index = items.indexOf(pin ? row.querySelector(".window-tab") : event.target);
      if (index < 0) return;
      let next = index;
      if (event.key === "ArrowDown") next = (index + 1) % items.length;
      else if (event.key === "ArrowUp") next = (index + items.length - 1) % items.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = items.length - 1;
      else return;
      event.preventDefault();
      const nextPin = pin && items[next].closest(".dock-tool-row")?.querySelector("[data-pin-tool]");
      (nextPin || items[next]).focus();
    });
    document.addEventListener("pointerdown", event => {
      if (more.open && !more.contains(event.target)) close();
    }, true);
    document.addEventListener("focusin", event => {
      if (more.open && !more.contains(event.target)) close();
    });
  }
  function navigate(id) {
    const more = qs("window-dock-more");
    if (more) more.open = false;
    if (id === "chat") { home(); return; }
    if (id === "trace") { openTaskTab("trace"); return; }
    if (id === "schedules") { openTaskTab(taskTab); return; }
    api.open(id);
    if (id === "clawbot") void api.refreshWechat();
  }
  async function openTraceArchive(messageId = null) {
    if (!api) return;
    traceMessageId = typeof messageId === "string" && messageId.trim() ? messageId : null;
    openTaskTab("trace", false);
    await loadTrace();
    if (traceMessageId) return;
    const archive = qs("chat-trace-items")?.querySelector(".chat-trace-archive");
    if (archive) {
      archive.open = true;
      archive.scrollIntoView({block:"start"});
    }
  }
  function beforeClose(id, options = {}) {
    if (options.switching) rememberPanel(id);
    else panelTrail = [];
    scrolledNodes.clear();
    if (id === "browser") {
      const native = window.CoolzhuNativeBrowserPanel;
      void (options.disposeBrowser ? native?.close() : native?.suspend())?.catch(() => {});
      const frame = document.querySelector('[data-role="browser-window-frame"]');
      if (frame) { frame.src = "about:blank"; delete frame.dataset.currentUrl; }
    }
    if (id === "preview") window.CoolzhuContentPreview?.dispose();
    if (id === "trace" || id === "schedules") { traceController?.abort(); traceController = null; taskGeneration++; taskExecution?.dispose(); taskExecution=null; }
  }
  function scopeChanged() {
    if (!api) return;
    const next = scopeKey();
    if (scopeId === next) return;
    // 切换发送模型仍属于同一聊天室；只在工程或聊天室改变时清理浏览器地址。
    const browserContextChanged = scopeId.split("\u0000").slice(0, 2).join("\u0000") !== next.split("\u0000").slice(0, 2).join("\u0000");
    saveTabs(); scopeId = next; activationVersion++;
    panelTrail = [];
    scrolledNodes.clear();
    renderPanelActions();
    window.CoolzhuVideoWait?.scopeChanged();
    void window.CoolzhuNativeBrowserPanel?.close({forgetTarget:browserContextChanged}).catch(() => {});
    if (browserContextChanged) api.resetBrowser?.();
    const browserFrame = document.querySelector('[data-role="browser-window-frame"]');
    if (browserFrame) { browserFrame.src = "about:blank"; delete browserFrame.dataset.currentUrl; }
    window.CoolzhuContentPreview?.dispose(); traceController?.abort(); traceBefore = null; traceMessageId = null;
    qs("chat-trace-items")?.replaceChildren();
    taskHistory?.reset();
    if (["preview", "trace", "browser"].includes(api.active())) home();
    restoreTabs();
    taskGeneration++;
    if (api.active() === "schedules") {
      openTaskTab(taskTab, taskTab !== "trace", false);
      if (taskTab === "trace" && qs("chat-trace-status")) qs("chat-trace-status").textContent="聊天室已切换，请重新选择轨迹标签读取。";
    }
  }
  async function showReference(ref) {
    if (!ref) return;
    scopeChanged();
    const id = tabKey(ref); let tab = tabs.find(item => item.id === id);
    if (!tab) { if (tabs.length >= 12) tabs.shift(); tab = {id,ref,authorized:!ref.file,restored:false}; tabs.push(tab); }
    else tab.ref = {...tab.ref,...ref};
    await activateTab(id);
  }

  function contentClick(event) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.target.closest("[data-content-ref]") || event.target.closest("a,img.attachment-preview,img.rich-media-control,video.attachment-preview,video.rich-media-control");
    if (!target || !target.closest('[data-role="chat-message-list"]')) return;
    let locator = target.dataset.contentRef || target.getAttribute("href") || target.getAttribute("src");
    const mediaMime = target.tagName === "IMG" ? "image/*" : target.tagName === "VIDEO" ? "video/*" : "";
    const ref = window.CoolzhuContentPreview.reference(locator, target.dataset.contentLabel || target.getAttribute("alt") || target.textContent, target.dataset.contentMime || mediaMime);
    if (!ref) return;
    ref.sourceMessageId = target.closest(".message[data-message-id]")?.dataset.messageId;
    if (target.tagName === "VIDEO") target.pause();
    event.preventDefault(); event.stopPropagation(); void showReference(ref);
  }
  const traceStatus = value => ({completed:"已完成",succeeded:"已完成",running:"运行中",accepted:"已接纳",failed:"失败",interrupted:"已中止",cancelled:"已取消",requested:"待执行",prepared:"待派发",dispatched:"已派发",not_sent:"未发送",refusal:"模型拒绝",max_tokens:"达到输出上限",max_turn_requests:"达到请求上限","not-executed":"未执行",unknown:"状态未知",remote_unknown:"远端状态未知",http_error:"请求失败"})[value] || value || "未知";
  const verificationLabels = new Map([
    ["verified", "目标已验证"], ["wrong_target", "操作对象错误"], ["stale_observation", "观察已过期"],
    ["goal_failed", "目标未达成"], ["execution_failed", "执行失败"], ["delivery_unknown", "投递结果未知"],
  ]);
  function policyLabel(stamp) {
    if (!Number.isSafeInteger(stamp?.revision) || stamp.revision < 0) return "";
    const source = stamp.fallback ? " · 已回退到内建基线" : stamp.revision === 0 ? " · 内建基线" : "";
    return `策略 v${stamp.revision}${source}`;
  }
  const hostChecks = new Map([
    ["file_content", "文件内容"], ["artifact_version", "编辑产物"],
    ["process_exit", "进程退出码"], ["test_exit", "测试命令退出码"],
  ]);
  function verdictLabel(call) {
    const check = call.verification?.host;
    const label = hostChecks.get(check?.check);
    if (label && check.check === call.verification.expected && call.status === "completed" && !check.interrupted) {
      if (check.passed === true && call.verification.verdict === "verified") return label + "已核对";
      if (check.passed === false && call.verification.verdict === "goal_failed") return label + "不符";
    }
    if (call.verification?.verdict === "verified" && call.verification.expected !== "computer_use_goal") return "目标未验证";
    return verificationLabels.get(call.verification?.verdict) || "目标未验证";
  }
  function appendComponents(row, manifest) {
    if (manifest?.version !== 1 || !manifest.targets || !/^[0-9a-f]{64}$/.test(manifest.digest)) return;
    const names = new Map([["system_prompt","系统提示"],["rules","规则"],["memory_policy","记忆策略"],
      ["tool_guidance","工具指导"],["skills","技能目录"],["subagent","子任务配置"],["scripts","工具钩子"],["plugins","插件接口"]]);
    const boundaries = new Map([["bounded_policy","限额可调"],["read_only","只读"],["review_required","需审核"]]);
    for (const [agent, entries] of Object.entries(manifest.targets)) {
      if (!Array.isArray(entries) || entries.length !== 8 ||
          entries.some((item, i) => item?.component !== Array.from(names.keys())[i])) continue;
      const details = element("details");
      details.append(element("summary", "组件来源 · " + agent));
      for (const item of entries) {
        const id = item.state === "active" && /^[0-9a-f]{64}$/.test(item.digest) ? item.digest.slice(0, 12) :
          item.state === "inactive" ? "未启用" : "来源不可核对";
        details.append(element("small", [names.get(item.component), id, boundaries.get(item.boundary) || "只读"].join(" · ")));
      }
      row.append(details);
    }
  }
  function showExperienceReview(host, data, run, scope) {
    host.replaceChildren();
    if (data.status !== "suggested") {
      const states = new Map([
        ["conflict", "建议存在冲突，请核对经验版本。"], ["damaged", "经验校验未通过。"],
        ["too_many", "匹配结果过多，请按经验标识核对。"], ["policy_changed", "本轮策略已失效。"],
      ]);
      host.textContent = states.get(data.status) || "暂无匹配的有效经验。";
      return;
    }
    const matched = data.scope;
    if (matched?.room_id !== scope.room || matched?.session_id !== run.session_id ||
        matched?.policy?.revision !== run.harness_policy.revision ||
        matched?.policy?.digest !== run.harness_policy.digest || !Array.isArray(data.suggestions)) {
      host.textContent = "建议与本轮记录不匹配。";
      return;
    }
    for (const {key, version, lesson} of data.suggestions) {
      const {cause, steps, failed, verified} = lesson;
      const detail = element("details");
      detail.append(element("summary", `${key} v${version} · ${cause}`));
      const list = element("ol");
      for (const step of steps) list.append(element("li", step));
      detail.append(list, element("small", `失败 ${failed.run_id} / ${failed.call_id} · 通过 ${verified.run_id} / ${verified.call_id}`));
      host.append(detail);
    }
  }
  function appendVerification(row, run, call, scope, key) {
    const result = call.verification;
    const steps = Array.isArray(result?.steps) ? result.steps : [];
    const last = steps.at(-1);
    const fields = [];
    const host = result?.host;
    if (host) {
      if (Number.isInteger(host.exit_code)) fields.push("退出码 " + host.exit_code);
      if (host.interrupted === true) fields.push("进程中断");
      if (typeof host.saved_artifact === "boolean") fields.push(host.saved_artifact ? "结果原文已核对" : "结果原文不符");
      if (host.approval_id === call.call_id) fields.push("审批关联 " + call.call_id);
      if (host.child_id === "child-execution:" + call.call_id) {
        const state = new Map([["completed","已完成"],["failed","失败"],["running","运行中"]]).get(host.child_state) || "结果未知";
        fields.push("子任务" + state + " " + host.child_id);
      }
    }
    if (Number.isInteger(result?.criteria_count)) fields.push(`成功条件 ${result.criteria_count} 项`);
    if (last) fields.push(`末步证据 ${Number(!!last.before_evidence) + Number(!!last.after_evidence)}/2`);
    if (Number.isInteger(result?.input_fields)) fields.push(`输入 ${result.input_fields} 个字段`);
    if (Number.isInteger(result?.output_bytes)) fields.push(`输出 ${result.output_bytes} 字节`);
    if (fields.length) row.append(element("small", fields.join(" · ")));

    // 只读查询由人发起。使用服务端工程 ID，不能用页面布局缓存的工作区路径代替。
    if (!scope.workspaceId || !run.session_id || !run.harness_policy || run.harness_policy.fallback ||
        !["failed", "completed"].includes(run.status) || !["failed", "completed"].includes(call.status) ||
        result?.expected !== "computer_use_goal" || !(result.criteria_count > 0) ||
        !last || !steps.every(step => step.delivery_settled === true) ||
        !["wrong_target", "stale_observation", "goal_failed", "execution_failed"].includes(result.verdict)) return;
    const button = element("button", "查阅经验");
    button.type = "button";
    button.dataset.role = "trace-experiences";
    const review = element("div");
    row.append(button, review);
    button.addEventListener("click", async () => {
      const signal = traceController?.signal;
      const current = () => signal && !signal.aborted && key === scopeKey() && api.scope().workspaceId === scope.workspaceId;
      if (button.disabled || !current()) return;
      const query = new URLSearchParams({workspace_id:scope.workspaceId,run_id:run.run_id,call_id:call.call_id});
      button.disabled = true;
      review.replaceChildren();
      try {
        const response = await fetch(`/api/harness/experiences?${query}`, {signal});
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (current()) showExperienceReview(review, data, run, scope);
      } catch {
        if (current()) review.textContent = "无法核实经验，请刷新轨迹后重试。";
      } finally {
        button.disabled = false;
      }
    });
  }
  async function loadArchive(append, signal, key) {
    const host = qs("chat-trace-archive"); if (!host) return;
    const scope = api.scope(); const query = new URLSearchParams({limit:"100"}); if (append && archiveBefore) query.set("before",archiveBefore);
    const response = await fetch(`/api/chat/rooms/${encodeURIComponent(scope.room)}/messages?${query}`, {signal});
    const data = await response.json(); if (!response.ok) throw new Error(data.error || "原始记录读取失败");
    if (scopeKey() !== key || signal.aborted) return;
    const messages = (data.messages || []).filter(message => traceKinds.has(String(message.kind || "").replaceAll("_","-")) || message.role === "tool");
    for (const message of messages.reverse()) {
      const row = element("details"); row.className = "chat-trace-entry";
      const kind = String(message.kind || "").replaceAll("_","-");
      const phase = kind === "reasoning" ? "思考过程" : kind === "tool-call" ? "工具请求" : kind === "tool-result" ? "工具结果" : "工具过程";
      row.append(element("summary",`${message.tool_name || message.author || "Agent"} · ${phase} · ${new Date(message.created_at).toLocaleString("zh-CN")}`),element("pre",message.content || "无内容")); host.append(row);
    }
    archiveBefore = data.next_before;
    const more = qs("chat-trace-archive-more"); if (more) more.hidden = !data.has_more;
  }
  async function loadTrace(append = false) {
    traceController?.abort(); traceController = new AbortController();
    const signal = traceController.signal; const scope = api.scope(); const key = scopeKey();
    const requestedMessage = traceMessageId;
    const items = qs("chat-trace-items"), status = qs("chat-trace-status"); if (!items || !scope.room) return;
    if (!append) {
      traceBefore = null; archiveBefore = null; items.replaceChildren();
      const runs = element("div"); runs.dataset.role = "chat-trace-runs";
      const archive = element("details"); archive.className = "chat-trace-archive";
      archive.append(element("summary","历史思考与原始过程记录（独立存档）"));
      const archiveItems = element("div"); archiveItems.dataset.role = "chat-trace-archive";
      const more = element("button","查看更早原始记录"); more.type = "button"; more.dataset.role = "chat-trace-archive-more"; more.hidden = true;
      setWuxiaIconOnly(more, "chevron", "查看更早原始记录");
      more.addEventListener("click", () => void loadArchive(true,traceController.signal,key).catch(error => { if (error.name !== "AbortError" && scopeKey() === key) status.textContent = error.message; }));
      archive.append(archiveItems,more); items.append(runs,archive);
      if (requestedMessage) archive.hidden = true;
      else void loadArchive(false,signal,key).catch(error => { if (error.name !== "AbortError" && scopeKey() === key) archiveItems.textContent = error.message; });
    }
    status.textContent = "正在读取真实运行轨迹…";
    const query = new URLSearchParams({limit:"30"}); if (traceBefore) query.set("before",traceBefore);
    if (requestedMessage) { query.delete("before"); query.set("message_id",requestedMessage); }
    try {
      const response = await fetch(`/api/chat/rooms/${encodeURIComponent(scope.room)}/trace?${query}`, {signal});
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "运行轨迹读取失败");
      if (scopeKey() !== key || signal.aborted || requestedMessage !== traceMessageId) return;
      if (requestedMessage && (data.requested_message_id !== requestedMessage || data.runs?.length !== 1)) {
        throw new Error("未收到这条回复的唯一运行记录，请刷新后重试");
      }
      const runHost = qs("chat-trace-runs"); if (!runHost) return;
      for (const run of data.runs || []) {
        const row = element("details"); row.className = "chat-trace-entry"; row.dataset.runId = run.run_id;
        const calls = run.calls || []; const names = [...new Set(calls.map(call => call.tool_name))].join("、");
        const elapsed = run.finished_at != null && run.started_at != null ? ` · ${((run.finished_at-run.started_at)/1000).toFixed(1)} 秒` : "";
        const verdicts = [...new Set(calls.map(verdictLabel))].join("、");
        row.append(element("summary", [traceStatus(run.status) + elapsed, names || "模型会话",
          verdicts, new Date(run.created_at).toLocaleString("zh-CN")].filter(Boolean).join(" · ")));
        const stamp = policyLabel(run.harness_policy);
        if (stamp) row.append(element("small", stamp));
        appendComponents(row, run.harness_components);
        row.append(element("small",`轮次 ${run.turn_id || "未记录"} · ${run.run_id}`));
        if (run.source_message_id) {
          const locate=element("button","定位本轮提问"); locate.type="button";
          setWuxiaIconOnly(locate, "crosshair", "定位本轮提问");
          locate.addEventListener("click",()=>locateAfterHome(run.source_message_id)); row.append(locate);
        }
        if (run.stop_reason) row.append(element("p",run.stop_reason));
        for (const call of calls) {
          const ms = call.verification ? call.verification.elapsed_ms : call.updated_at - call.started_at;
          const duration = Number.isFinite(ms) && ms >= 0 ? ` · ${(ms / 1000).toFixed(1)} 秒` : "";
          const fact = element("p", `${call.tool_name} · ${traceStatus(call.status)}${duration} · ${verdictLabel(call)}`);
          fact.title = call.call_id;
          row.append(fact, element("small", `调用 ${call.call_id}`));
          appendVerification(row, run, call, scope, key);
        }
        const tokens = value => value == null ? "未知" : Number(value).toLocaleString();
        for (const request of run.requests || []) row.append(element("p",`模型请求 · ${traceStatus(request.status)} · 输入 ${tokens(request.input_tokens)} / 输出 ${tokens(request.output_tokens)} token`));
        if (requestedMessage) row.open = true;
        runHost.append(row);
        if (requestedMessage) row.scrollIntoView({block:"start"});
      }
      traceBefore = data.next_before; qs("chat-trace-more").hidden = !data.has_more;
      setWuxiaIconOnly(qs("chat-trace-more"), "chevron", "查看更早轮次");
      status.textContent = requestedMessage ? "已定位这条回复的运行记录" : runHost.childElementCount ? `已显示 ${runHost.childElementCount} 个运行轮次 · 工具调用按真实调用 ID 去重` : "暂无结构化运行轮次；历史思考与原始记录仍可在下方查看。";
    } catch (error) { if (error.name !== "AbortError" && scopeKey() === key) status.textContent = `运行轨迹加载失败：${error.message}`; }
  }


  let taskTab = "scheduled", taskGeneration = 0, taskExecution = null;
  let taskHistory = null;
  async function taskRead(url) {
    const version = taskGeneration, key = scopeKey();
    const response = await fetch(url); const data = await response.json();
    if (version !== taskGeneration || key !== scopeKey()) throw new DOMException("任务页作用域已变更", "AbortError");
    if (!response.ok) throw new Error(data.error?.message || data.error || `读取失败 (${response.status})`);
    return data;
  }
  function initTaskHub(schedules) {
    const host = qs("schedules-panel"); if (!host) return;
    const title=element("h2","任务"); const nav=element("nav"); nav.className="task-hub-tabs"; nav.setAttribute("role","tablist");
    nav.setAttribute("aria-label", "任务分类");
    host.append(title,nav);
    nav.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const items = [...nav.querySelectorAll("[data-task-tab]")];
      const i = items.indexOf(event.target);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (i + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
      openTaskTab(items[next].dataset.taskTab);
    });
    for (const [id,label] of [["scheduled","定时任务"],["background","后台任务"],["goals","目标"],["history","历史"]]) {
      const button=element("button",label); button.type="button"; button.dataset.taskTab=id; button.setAttribute("role","tab"); button.setAttribute("aria-controls",`task-pane-${id}`);
      if (label.endsWith("任务")) {
        button.setAttribute("aria-label", label);
        button.textContent = label.slice(0, -2);
        button.append(element("span", "任务"));
      }
      button.id = `task-tab-${id}`;
      button.tabIndex = id === taskTab ? 0 : -1;
      button.setAttribute("aria-selected", String(id === taskTab));
      button.addEventListener("click",()=>openTaskTab(id)); nav.append(button);
      const pane=element("section"); pane.dataset.taskPane=id; pane.id=`task-pane-${id}`; pane.setAttribute("role","tabpanel"); pane.hidden=id!==taskTab; host.append(pane);
      pane.setAttribute("aria-labelledby", button.id);
    }
    const pane=id=>host.querySelector(`[data-task-pane="${id}"]`);
    pane("background").className = "execution-panel";
    if (schedules) pane("scheduled").append(schedules);
    const goals = qs("goal-management");
    if (goals) {
      const link = element("button", "管理目标与角色");
      link.type = "button";
      link.addEventListener("click", () => openTaskTab("goals"));
      goals.before(link);
      const resume = element("button", "返回计划草稿");
      resume.type = "button";
      resume.dataset.role = "schedule-resume";
      resume.hidden = true;
      resume.addEventListener("click", () => openTaskTab("scheduled"));
      pane("goals").append(resume, goals);
      qs("task-schedule-open-goal")?.addEventListener("click", async () => {
        const id = qs("task-schedule-goal")?.value;
        if (!id) return;
        const request = openTaskTab("goals");
        const generation = taskGeneration;
        await request;
        if (generation !== taskGeneration || taskTab !== "goals" || api.active() !== "schedules") return;
        const item = Array.from(qs("goal-consult-list").children).find(node => node.dataset.goalId === id);
        if (!item) return;
        const phases = item.querySelector(".goal-phases");
        if (phases) phases.open = true;
        item.tabIndex = -1;
        item.focus({preventScroll:true});
        item.scrollIntoView({block:"nearest", inline:"nearest"});
      });
      const roles = qs("goal-role-consult");
      if (roles) {
        const settings = element("details");
        settings.className = "goal-role-settings";
        settings.append(element("summary", "角色分配"), roles);
        qs("goal-consult-list").before(settings);
      }
    }
    const historyPane = pane("history");
    const picker = element("label", "记录类型");
    picker.className = "task-history-picker";
    const select = element("select");
    const panels = new Map();
    picker.append(select);
    historyPane.append(picker);
    for (const [id, label] of [["trace","运行轨迹"],["cu","电脑操作（CU）"],["messages","历史任务消息"]]) {
      const option = element("option", label);
      option.value = id;
      select.append(option);
      const panel = element("div");
      panel.dataset.historyPane = id;
      panel.hidden = id !== "trace";
      historyPane.append(panel);
      panels.set(id, panel);
    }
    select.value = "trace";
    select.addEventListener("change", () => openTaskTab(select.value, true, false));
    const history = panels.get("messages");
    const messages = element("div");
    history.append(messages);
    let historyBefore=null;
    const moreHistory=element("button","更早的任务消息");moreHistory.type="button";moreHistory.hidden=true;history.append(moreHistory);
    const readHistory=async(append=false)=>{try {
      moreHistory.disabled=true;
      if(!append)moreHistory.hidden=true;
      const query=new URLSearchParams({limit:"100"});if(append&&historyBefore)query.set("before",historyBefore);
      if(!append)messages.textContent="正在读取…";
      const data=await taskRead(`/api/chat/rooms/room-scheduled-tasks/messages?${query}`);
      if(!append)messages.replaceChildren();
      for(const message of (data.messages||[]).slice().reverse()) messages.append(element("p",`${new Date(message.created_at).toLocaleString()} · ${message.content}`));
      historyBefore=data.next_before;moreHistory.hidden=!data.has_more;
      if(!messages.childElementCount)messages.textContent="没有历史任务消息。";
    }catch(error){if(error.name!=="AbortError")messages.textContent=error.message;}
    finally { moreHistory.disabled=false; }};
    moreHistory.addEventListener("click",()=>void readHistory(true));
    const trace=document.querySelector('[data-window-id="trace"] .workspace-content-panel'); if(trace) panels.get("trace").append(trace);
    const storage=element("details"); storage.append(element("summary","运行数据与十二小时保留策略")); const info=element("div"); storage.append(info); historyPane.append(storage);
    storage.addEventListener("toggle",async()=> {if(!storage.open)return; info.textContent="正在估算…";try {
      const data=await taskRead("/api/tasks/storage"); info.replaceChildren(element("p",data.note));
      info.append(element("p",`运行表 ${(data.runtime_bytes/1048576).toFixed(1)} MB · 按当前增长估算十二小时 ${(data.estimated_12h_bytes/1048576).toFixed(1)} MB`));
      info.append(element("p",`最早运行记录：${data.earliest_record_at?new Date(data.earliest_record_at).toLocaleString():"暂无"} · 最近清理：${data.last_cleanup?new Date(data.last_cleanup.at).toLocaleString()+"，删除 "+data.last_cleanup.deleted_rows+" 条":"尚未执行"}`));
      if(data.growth_warning){const warning=element("p",data.growth_warning);warning.setAttribute("role","alert");info.append(warning);}
      for(const row of data.tables||[])info.append(element("p",`${row.table}：${row.rows} 条 · ${row.bytes==null?"大小未知":(row.bytes/1048576).toFixed(2)+" MB"}`));
    } catch(error){if(error.name!=="AbortError")info.textContent=error.message;}});
    taskHistory = {
      select, panels, readHistory, storage,
      reset() {
        historyBefore = null;
        messages.replaceChildren();
        moreHistory.hidden = true;
        panels.get("cu").replaceChildren();
        storage.open = false;
        info.replaceChildren();
      },
    };
  }
  function openTaskTab(id, refresh=true, focus=true) {
    // 聊天消息的轨迹链接也能在仅挂载轨迹面板的页面中使用。
    if (id === "history") id = taskHistory?.select.value || "trace";
    const changed = id !== taskTab;
    if (!changed && id === "background" && focus && taskExecution && api.active() === "schedules") {
      return taskExecution.refresh();
    }
    const selected = taskHistory?.panels.has(id) ? "history" : id;
    if (taskHistory) {
      if (selected === "history") taskHistory.select.value = id;
      taskHistory.panels.forEach((panel, key) => { panel.hidden = key !== id; });
      taskHistory.storage.open = false;
    }
    traceController?.abort();
    taskExecution?.dispose();
    taskExecution = null;
    taskTab=id; taskGeneration++;
    if (api.active() !== "schedules" || focus) api.open("schedules");
    document.querySelectorAll("[data-task-tab]").forEach(button => {
      const active = button.dataset.taskTab === selected;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      if (active && focus) button.focus({preventScroll:true});
    });
    document.querySelectorAll("[data-task-pane]").forEach(pane=>{pane.hidden=pane.dataset.taskPane!==selected;});
    const host = qs("schedules-panel");
    if (host && changed) host.scrollTop = 0;
    const resume = qs("schedule-resume");
    if (resume) resume.hidden = id !== "goals" || qs("schedule-editor")?.hidden !== false;
    if (!refresh)return;
    if(id==="scheduled")return api.refreshSchedules();
    if(id==="goals")return api.refreshGoals();
    if(id==="messages")void taskHistory.readHistory();
    if(id==="trace"){traceMessageId=null;void loadTrace();}
    if(id==="background") {
      const root=document.querySelector('[data-task-pane="background"]');
      taskExecution=window.CoolzhuExecutionPanel?.mount(root,{getScope:api.executionScope,getAvatar:api.executionAvatar});
    }
    if(id==="cu")void loadCuTasks();
  }
  async function loadCuTasks() {
    const host=taskHistory.panels.get("cu"); if(!host)return;host.replaceChildren();
    const toolbar=element("div");toolbar.className="task-hub-filters";
    const select=(label,options)=>{const box=element("label",label+" ");const control=element("select");for(const [value,text] of options){const option=element("option",text);option.value=value;control.append(option);}box.append(control);toolbar.append(box);return control;};
    const room=select("范围",[["all","当前工程"],["room","当前聊天室"]]);
    const period=select("时间",[["12","最近十二小时"],["24","最近一天"],["all","全部保留记录"]]);
    const state=select("状态",[["","全部"],["running","运行中"],["succeeded","已完成"],["failed","失败"],["blocked","被阻止"],["cancelled","已取消"],["timed_out","超时"]]);
    const refresh=element("button","刷新");refresh.type="button";toolbar.append(refresh);
    const list=element("div"),status=element("p"),more=element("button","更早的 CU 记录");more.type="button";more.hidden=true;
    host.append(toolbar,status,list,more);let before=null,serial=0;
    const read=async(append=false)=>{const request=++serial;status.textContent="正在读取 CU 运行…";more.disabled=true;
      try {
        const query=new URLSearchParams({limit:"50"});if(room.value==="room")query.set("room_id",api.scope().room);
        if(period.value!=="all")query.set("since",String(Date.now()-Number(period.value)*3600000));if(state.value)query.set("state",state.value);
        if(append&&before)query.set("before",before);
        const data=await taskRead(`/api/computer-use/runs?${query}`);if(request!==serial)return;if(data.unavailable)throw new Error(data.unavailable);
        if(!append)list.replaceChildren();
        for(const run of data.runs||[]) {
          const row=element("details");row.append(element("summary",`${traceStatus(run.state)} · ${run.session_id} · ${new Date(run.created_at_ms).toLocaleString()}`));
          row.append(element("p",`尝试 ${run.attempts} · 已发送输入 ${run.input_sent} · 验证步骤 ${run.verified_steps} · 清理事故 ${run.cleanup_incidents}`));
          const report=element("div");row.append(report);let loaded=false;
          row.addEventListener("toggle",async()=>{if(!row.open||loaded)return;report.textContent="读取详情…";try {
            const data=await taskRead(`/api/computer-use/run-report?call_id=${encodeURIComponent(run.call_id)}`);if(data.unavailable)throw new Error(data.unavailable);report.replaceChildren();loaded=true;
            for(const step of data.steps||[]) {
              const block=element("section");block.className="task-cu-step";
              const input=({none:"未发送",partial:"部分发送",complete:"完整发送",unknown:"未知"})[step.input_status]||step.input_status;
              block.append(element("p",`步骤 ${step.step_index} · ${traceStatus(step.status)} · 输入${input}${step.error_code?" · "+step.error_code:""}`));
              if(step.forbids_automatic_replay)block.append(element("p","输入可能已生效，此步骤禁止自动重放。"));
              for(const [phase,label] of [["before","查看操作前截图"],["after","查看操作后截图"]]) {
                const button=element("button",label);button.type="button";block.append(button);
                button.addEventListener("click",()=>{button.disabled=true;const image=element("img");image.alt=label;image.className="task-cu-evidence";image.loading="lazy";
                  image.src=`/api/computer-use/evidence?${new URLSearchParams({call_id:run.call_id,step:String(step.step_index),phase})}`;
                  image.addEventListener("error",()=>{image.remove();block.append(element("p","该步骤没有截图或证据已过期。"));});block.append(image);});
              }
              report.append(block);
            }
            if(!data.steps?.length)report.append(element("p","没有已记录的操作步骤。"));
            for(const incident of data.cleanup_incidents||[])report.append(element("p",`清理事故 ${incident.incident_id} · ${incident.recovery_eligible?"可进入输入释放恢复":"需要检查释放状态"}`));
            const raw=element("details");raw.append(element("summary","原始诊断详情"),element("pre",JSON.stringify(data,null,2)));report.append(raw);
          }catch(error){if(error.name!=="AbortError")report.textContent=error.message;}});list.append(row);
        }
        before=data.runs?.at(-1)?.call_id;more.hidden=(data.runs?.length||0)<50;status.textContent=list.childElementCount?`已显示 ${list.childElementCount} 次运行` :"没有符合筛选条件的 CU 记录。";
      }catch(error){if(error.name!=="AbortError"&&request===serial)status.textContent=`CU 记录读取失败：${error.message}`;}finally{if(request===serial)more.disabled=false;}
    };
    refresh.addEventListener("click",()=>void read());more.addEventListener("click",()=>void read(true));
    for(const control of [room,period,state])control.addEventListener("change",()=>void read());
    await read();
  }

  function init(adapter) {
    if (api) return; api = adapter; scopeId = scopeKey();
    restoreTabs();
    initMoreDock();
    // 只记录用户滚动过的区域，切换面板时不遍历整棵文件树或每一行代码。
    qs("chat-tool-host-content")?.addEventListener("scroll", ({target}) => {
      if (target.scrollTop || target.scrollLeft) scrolledNodes.add(target);
      else scrolledNodes.delete(target);
    }, true);
    qs("preview-tabs-reopen")?.addEventListener("click", showRestoredTabs);
    const schedules = document.querySelector('[data-role="task-schedule-section"]');
    initTaskHub(schedules);
    document.addEventListener("click", contentClick, true);
    document.querySelector('[data-action="chat-trace-open"]')?.addEventListener("click", () => navigate("trace"));
    qs("chat-trace-refresh")?.addEventListener("click", () => void loadTrace());
    qs("chat-trace-more")?.addEventListener("click", () => void loadTrace(true));
  }
  return {init,navigate,home,back,beforeClose,scopeChanged,showReference,policyLabel,loadTrace,openTraceArchive,panelOpened,widthChanged,currentWidth,browserLocation};
})();
