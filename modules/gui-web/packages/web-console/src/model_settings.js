/* 统一会话参数页：模型目录只提供提示，用户可直接配置新模型。 */
(() => {
  "use strict";
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;
  const triOptions = `${option("", "沿用工程设置")}${option("true", "开启")}${option("false", "关闭")}`;
  const efforts = [["auto", "自动"], ["none", "关闭"], ["minimal", "极简"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "超高"], ["max", "最大"]];
  const avatarChoices = [["", "随模型自动选择"], ...[
    ["deepseek", "DeepSeek 鲸鱼娘"], ["chatgpt", "ChatGPT 白龙娘"], ["qwen", "千问 Qwen 娘"],
    ["claude", "Claude 太阳娘"], ["gemini", "Gemini 星光娘"], ["grok", "Grok 星环娘"],
    ["glm", "GLM 智谱娘"], ["generic", "通用助手"],
  ].map(([name, label]) => [`assets/avatars/brand-v1/${name}.png`, label])];
  async function httpRequest(path, body, method, signal, headers) {
    let response;
    try {
      response = await fetch(path, body === undefined ? { signal, ...(headers ? { headers } : {}) } : {
        method: method || "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal,
      });
    } catch (error) {
      const pathname = new URL(path, window.location.href).pathname;
      throw new Error(error?.name === "AbortError" ? `${pathname} 请求已取消或超时`
        : `${pathname} 未获得 HTTP 响应：${error?.message || "本地服务连接失败"}`);
    }
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(value.error?.message || value.error || value.message || `请求失败 (${response.status})`);
    return value;
  }

  function mount(container, options = {}) {
    if (typeof container === "string") container = document.querySelector(container);
    if (!container) return null;
    container.__modelSettings?.destroy();
    let sessions = [], selectedId = options.sessionId || null, snapshot = null, loadSequence = 0, refreshSequence = 0, editSequence = 0, disposed = false;
    let busy = false, dirty = false, initialDraftApplied = false, provider = "local", access = "local", toastTimer = null;
    let connectorDraft = null;
    let sendingIds = new Set(), avatar = "", effortSaving = false, generationCapabilities = null;
    const providers = [
      ["openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "openai_chat_completions"],
      ["openai", "OpenAI 兼容", "https://api.openai.com/v1", "openai_chat_completions"],
      ["anthropic", "Anthropic", "https://api.anthropic.com/v1", "anthropic_messages"],
      ["opencode", "OpenCode Zen", "https://opencode.ai/zen/v1", "openai_chat_completions"],
      ["huggingface", "Hugging Face", "https://router.huggingface.co/v1", "openai_chat_completions"],
      ["custom", "自定义 API", "", "openai_chat_completions"],
    ];
    let discovery = null, subscriptionCatalog = null, discoverySequence = 0, discoveryController = null, discovering = false;
    let scopePromise = null;
    async function request(path, body, method, signal) {
      if (disposed) throw new Error("配置页已关闭，请重新打开");
      let headers;
      if (options.workspacePath !== undefined) {
        // 只绑定一次；迟到请求不能通过自动刷新标识转而写入新工程。
        scopePromise ||= httpRequest("/api/workspace").then(workspace => {
          if (workspace.workspace !== options.workspacePath || !workspace.workspace_id || !workspace.configuration_scope)
            throw new Error("工程已改变，草稿未提交；请刷新页面后重新打开配置页");
          return { id: workspace.workspace_id, value: workspace.configuration_scope };
        });
        const scope = await scopePromise;
        if (disposed) throw new Error("配置页已关闭，请重新打开");
        if (path === "/api/sessions" || path.startsWith("/api/sessions/")
            || path === "/api/agents/understanding" || path === "/api/config/vision-agent")
          headers = { "X-Coolzhu-Workspace-Id": scope.id, "X-Coolzhu-Configuration-Scope": scope.value };
      }
      return httpRequest(path, body, method, signal, headers);
    }
    const httpProtocols = [["openai_chat_completions", "OpenAI Chat Completions"], ["anthropic_messages", "Anthropic Messages"], ["openai_images_generations", "图像生成"], ["openai_videos", "视频生成"]];
    const protocols = httpProtocols;
    const httpOnly = options.backendFilter === "llm_http";
    container.classList.add("model-settings");
    container.innerHTML = `
      <div class="ms-intro"><h2>模型与会话</h2>
        <div class="ms-heading-actions">
          <button type="button" data-ms-action="new" class="ms-secondary">＋ 新建会话</button>
          <details class="ms-more" data-ms="more"><summary>更多</summary>
            <button type="button" data-ms="delete" data-ms-action="delete" class="ms-danger" title="删除当前选中的会话配置及其历史消息" disabled>删除会话</button>
          </details>
        </div>
      </div>
      <label class="ms-session-picker">编辑会话<select data-ms="session-select" aria-label="选择要编辑配置的会话"></select></label>
      <div class="ms-access-tabs" role="group" aria-label="接入方式">
        <button type="button" data-ms-access="local" ${httpOnly ? "hidden" : ""}>本地模型</button>
        <button type="button" data-ms-access="api">API</button>
        <button type="button" data-ms-access="subscription" ${httpOnly ? "hidden" : ""}>订阅</button>
      </div>
      <div class="ms-access-layout"><nav class="ms-providers" data-ms="api-providers" aria-label="API 提供方" hidden>
        <div>${providers.map(([id,name])=>`<button type="button" data-ms-provider="${id}">${name}</button>`).join("")}</div>
      </nav>
      <form data-ms="form" autocomplete="off">
        <fieldset data-ms="fields">
          <section class="ms-section"><div class="ms-section-title"><span>01</span><h3>连接</h3></div>
            <div class="ms-grid">
              <label>会话名称<input data-ms="name" required maxlength="32" placeholder="例如：日常助手"></label>
              <label>通信协议<select data-ms="protocol">${protocols.map(item => option(...item)).join("")}<option value="openai_subscription" hidden>OpenAI / ChatGPT</option></select></label>
              <div class="ms-wide ms-account-card ms-local" data-ms="local-service" hidden>
                <strong>coolzhu-model</strong>
                <span data-ms="local-state" role="status"></span>
                <button type="button" class="ms-secondary" data-ms-action="use-local" data-ms="use-local">使用本机地址</button>
                <small>在「模型服务」中启动或停止服务。可填写本机其他兼容接口，保存配置不会启动服务。</small>
              </div>
              <div class="ms-wide ms-account-card" data-ms="openai-auth" hidden><strong>OpenAI / ChatGPT</strong><p data-ms="openai-auth-status" role="status">读取中…</p><div class="ms-heading-actions"><button type="button" data-ms-action="openai-status">刷新状态</button><button type="button" data-ms-action="openai-login">登录</button><button type="button" data-ms-action="openai-cancel" hidden>取消登录</button><button type="button" data-ms-action="openai-logout">退出登录</button></div><a data-ms="openai-login-link" target="_blank" rel="noopener noreferrer" hidden>打开授权页</a><details data-ms="openai-auth-error" hidden><summary>错误详情</summary><pre data-ms="openai-auth-error-detail"></pre></details></div>
              <label class="ms-wide">模型 ID<input data-ms="model" required maxlength="1024" spellcheck="false" placeholder="模型 ID"><small>可从目录选择或手填。</small></label>
              <label class="ms-wide">接口地址 · Base URL<input data-ms="base-url" type="url" required spellcheck="false" placeholder="https://api.example.com/v1"></label>
              <div class="ms-wide ms-discovery" data-ms="discovery" aria-label="远程模型发现">
                <div class="ms-discovery-actions"><button type="button" data-ms-action="discover" class="ms-secondary">获取模型</button><label class="ms-checkbox"><input type="checkbox" data-ms="discovery-no-key">此次查询不使用密钥</label></div>
                <p data-ms="discovery-status" class="ms-hint" role="status" aria-live="polite">获取可用模型。</p>
                <div data-ms="discovery-results" class="ms-discovery-results" hidden>
                  <label>筛选模型<input data-ms="discovery-filter" type="search" placeholder="按名称或 ID 筛选"></label>
                  <label>可用模型<select data-ms="discovery-model" aria-label="发现的远程模型"></select></label>
                  <p data-ms="discovery-detail" class="ms-hint"></p>
                  <div class="ms-discovery-actions"><button type="button" data-ms-action="adopt-model" class="ms-secondary">使用此模型</button><button type="button" data-ms-action="adopt-capability" class="ms-secondary">采用图片能力</button></div>
                </div>
              </div>
              <label class="ms-wide">请求路径 · Endpoint <span class="ms-optional">可选</span><input data-ms="endpoint" spellcheck="false" placeholder="留空自动填写"></label>
              <label class="ms-wide">API Key<input data-ms="api-key" type="password" autocomplete="new-password" spellcheck="false" placeholder="本地服务可留空"><small data-ms="key-hint">留空保留已有密钥。</small></label>
              <label>模型用途<select data-ms="model-type"><option value="text">对话 / 代码</option><option value="vision">图像理解</option><option value="multimodal">多模态</option><option value="image">图像生成</option><option value="video">视频</option></select></label>
              <label class="ms-checkbox"><input type="checkbox" data-ms="clear-key">清除该会话保存的密钥</label>
              <label class="ms-wide">图片输入能力<select data-ms="supports-multimodal"><option value="">沿用模型能力</option><option value="true">支持图片直传</option><option value="false">纯文本 · 由视觉 Agent 描述</option></select><small data-ms="multimodal-hint"></small></label>
              <div class="ms-wide ms-vision" data-ms="vision" hidden>
                <label>工程默认视觉会话<select data-ms="vision-agent" disabled></select></label>
                <div class="ms-vision-actions">
                  <button type="button" class="ms-secondary" data-ms-action="vision-refresh">刷新列表</button>
                  <button type="button" data-ms="vision-apply" data-ms-action="vision-apply" disabled>设为默认</button>
                </div>
                <small role="status" data-ms="vision-hint"></small>
              </div>
              <small class="ms-wide" data-ms="projection" hidden></small>
            </div>
          </section>
          <section class="ms-section" data-ms="generation" hidden><div class="ms-section-title"><span>02</span><h3>生成参数</h3></div>
            <p data-ms="generation-note" class="ms-hint"></p><div class="ms-grid">
              <label>数量<input data-ms="gen-n" type="number" min="1" max="10" step="1" placeholder="模型默认"></label>
              <label>尺寸<input data-ms="gen-size" placeholder="例如 1024x1024" list="ms-gen-size"></label>
              <label>宽高比<input data-ms="gen-aspect_ratio" placeholder="模型默认" list="ms-gen-aspect_ratio"></label>
              <label>分辨率<input data-ms="gen-resolution" placeholder="模型默认" list="ms-gen-resolution"></label>
              <label>质量<input data-ms="gen-quality" placeholder="模型默认" list="ms-gen-quality"></label>
              <label>输出格式<input data-ms="gen-output_format" placeholder="PNG / JPEG / WebP" list="ms-gen-output_format"></label>
              <label>种子<input data-ms="gen-seed" type="number" min="0" max="4294967295" step="1" placeholder="随机"></label>
              <label>时长（秒）<input data-ms="gen-duration" type="number" min="1" max="600" step="1" list="ms-gen-duration" placeholder="模型默认"></label>
              <label>生成音频<select data-ms="gen-generate_audio"><option value="">模型默认</option><option value="true">生成</option><option value="false">关闭</option></select></label>
              <label>回调地址<input data-ms="gen-callback_url" type="url" placeholder="可选 HTTPS 地址"></label>
              <label>宽度<input data-ms="gen-width" type="number" min="64" max="8192" step="1" placeholder="模型默认"></label>
              <label>高度<input data-ms="gen-height" type="number" min="64" max="8192" step="1" placeholder="模型默认"></label>
              <label>帧数<input data-ms="gen-num_frames" type="number" min="1" max="14401" step="1" placeholder="模型默认"></label>
              <label>帧率<input data-ms="gen-frame_rate" type="number" min="1" max="120" step="1" placeholder="模型默认"></label>
            </div><div data-ms="generation-choices"></div><p class="ms-hint">参考图使用聊天图片附件。首末帧、局部编辑蒙版暂未开放；不支持的参数会禁用。生成结果保存为本地附件，可预览；视频进后台任务。</p>
          </section>
          <section class="ms-section"><div class="ms-section-title"><span>02</span><h3>上下文与输出</h3></div>
            <div class="ms-grid">
              <label>上下文容量 · tokens<input data-ms="context" type="number" min="1" max="4000000" step="1" placeholder="沿用模型默认值"></label>
              <label>最大输出 · tokens<input data-ms="output" type="number" min="1" max="1000000" step="1" placeholder="沿用模型默认值"></label>
            </div><p class="ms-hint" data-ms="effective-limit">留空使用模型默认值；本地模型也受服务启动容量限制。</p>
          </section>
          <section class="ms-section"><div class="ms-section-title"><span>03</span><h3>思考与采样</h3></div>
            <div class="ms-grid">
              <label>思考参数模式<select data-ms="reasoning-mode"></select></label>
              <label data-ms="effort-label" hidden>思考层级<select data-ms="reasoning-effort">${efforts.map(item => option(...item)).join("")}</select></label>
              <label class="ms-wide" data-ms="budget-label" hidden>思考预算 · tokens<input data-ms="thinking-budget" type="number" min="1024" max="999999" step="1" placeholder="例如 4096"></label>
              <label>温度 · Temperature<input data-ms="temperature" type="number" min="0" max="2" step="0.01" placeholder="模型默认"></label>
              <label>采样范围 · Top P<input data-ms="top-p" type="number" min="0.01" max="1" step="0.01" placeholder="模型默认"></label>
            </div><p class="ms-hint" data-ms="reasoning-hint"></p>
          </section>
          <section class="ms-section" data-ms="tool-settings" hidden><div class="ms-section-title"><span>04</span><h3>工具能力</h3></div>
            <div class="ms-grid">
              <label>模型工具调用<select data-ms="enable-tools">${triOptions}</select></label>
              <label>工具范围<select data-ms="tool-exposure"><option value="">沿用工程设置</option><option value="whitelist">按权限和工具清单</option><option value="all">权限内的注册工具</option><option value="dispatch-only">仅语义调度入口</option></select></label>
              <label class="ms-wide" data-ms="allowlist-label" hidden>自定义工具清单<textarea data-ms="tool-allowlist" rows="3" placeholder="每行一个工具名称"></textarea><small>使用自定义清单时，读取已启用的技能需单列一行 Skill。清空已有清单须单独确认。</small></label>
              <label class="ms-wide" data-ms="restore-tools-label" hidden><span><input type="checkbox" data-ms="restore-tools">恢复默认工具</span><small>已保存的清单为空，当前不会提供清单内的工具。勾选后需在保存时确认。</small></label>
            </div><p class="ms-hint">此处设置模型可请求的工具。聊天室权限和执行审批仍然生效。</p>
          </section>
        </fieldset>
      </form></div>
      <div class="ms-effort-row"><label for="ms-effort-slider">思考程度<small data-ms="effort-hint">随配置保存</small></label><div class="ms-effort-track"><input id="ms-effort-slider" data-ms="effort-slider" type="range" min="0" max="0" value="0" step="1" aria-label="思考程度"><div data-ms="effort-ticks"></div></div><output data-ms="effort-value">自动</output></div>
      <details class="ms-appearance"><summary>会话头像</summary>
      <div class="ms-avatar-row"><img data-ms="avatar-preview" alt="会话头像" width="40" height="40"><span>会话头像</span><select data-ms="avatar" aria-label="选择品牌头像">${avatarChoices.map(item=>option(...item)).join("")}</select><label class="ms-upload">上传图片<input data-ms="avatar-upload" type="file" accept="image/png,image/webp"></label><details class="ms-avatar-library"><summary>从 Q 版头像库选择</summary><div class="ms-avatar-grid">${avatarChoices.slice(1).map(([path,label])=>`<button type="button" data-ms-avatar="${esc(path)}" aria-pressed="false"><img src="${esc(path)}" alt="" width="64" height="64"><span>${esc(label)}</span></button>`).join("")}</div></details></div>
      </details>
      <div class="ms-editor-bar">
        <p class="ms-toast" data-ms="status" role="status" aria-live="polite" hidden></p>
        <div class="ms-editor-actions">
          <span data-ms="dirty" role="status" hidden>● 未保存</span>
          <button type="button" data-ms="undo" data-ms-action="undo" class="ms-secondary" disabled>撤销更改</button>
          <button type="button" data-ms="save" data-ms-action="save" class="ms-primary">保存配置</button>
        </div>
      </div>`;
    const el = key => container.querySelector(`[data-ms="${key}"]`);
    const value = key => el(key).value.trim();
    const set = (key, data) => { el(key).value = data ?? ""; };
    const tri = key => value(key) === "" ? null : value(key) === "true";
    const number = key => value(key) === "" ? null : Number(value(key));
    const status = (message, error = false) => {
      clearTimeout(toastTimer); el("status").textContent = message; el("status").hidden = !message;
      el("status").classList.toggle("ms-error", error); el("status").setAttribute?.("role", error ? "alert" : "status");
      if (message && !error) toastTimer = setTimeout(() => { if (!disposed) el("status").hidden = true; }, 3000);
    };
    const dirtyBadge = () => {
      el("dirty").hidden = !dirty;
      el("undo").disabled = !dirty || busy || effortSaving;
    };
    container.querySelector('[data-ms-action="openai-logout"]').hidden = true;
    const subscriptionConnection = () => provider === "openai_subscription";
    const isLocal = url => {
      try {
        const address = new URL(url);
        return ["http:", "https:"].includes(address.protocol) && !address.username && !address.password
          && /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/i.test(address.hostname);
      } catch { return false; }
    };
    const profileFor = data => {
      const id = data?.session?.provider;
      if (data?.backend_kind === "openai_subscription" || id === "openai_subscription") return "openai_subscription";
      if (!httpOnly && (!data || isLocal(data.base_url || data.session?.base_url))) return "local";
      return providers.some(item => item[0] === id) ? id : "custom";
    };
    let localSequence = 0, localProjection = null;
    let visionSequence = 0, visionLoaded = false, defaultVision = "", applyingVision = false;
    function projectionHint() {
      const hint = el("projection");
      const direct = tri("supports-multimodal") ?? ["vision","multimodal"].includes(value("model-type"));
      const local = provider === "local" && direct && !["image","video","audio"].includes(value("model-type"));
      hint.hidden = !local;
      if (!local) return;
      const prefix = "若模型需要独立的视觉投影文件（mmproj），请核对与 GGUF 的版本匹配。";
      const applies = localProjection && value("base-url").replace(/\/+$/, "") === localProjection.url;
      const state = applies && localProjection.state;
      hint.textContent = prefix + (state === "present" ? "已找到配置的投影文件，重启模型服务后生效。"
        : state === "missing" ? "指定的投影文件不存在，请检查 model.local_chat_mmproj_path。"
        : state === "unconfigured" ? "当前工程未配置 model.local_chat_mmproj_path。" : "");
    }
    async function loadVision() {
      if (applyingVision) return;
      const ticket = ++visionSequence;
      visionLoaded = true;
      const select = el("vision-agent"), hint = el("vision-hint");
      select.disabled = el("vision-apply").disabled = true;
      select.innerHTML = option("", "读取中…");
      hint.textContent = "正在核对可接收图片的会话…";
      try {
        const data = await request("/api/agents/understanding");
        if (disposed || ticket !== visionSequence) return;
        const agents = (data.agents || []).filter(a => a.session_id && a.session_id !== selectedId);
        defaultVision = agents.some(a => a.session_id === data.active_session_id) ? data.active_session_id : "";
        select.innerHTML = option("", agents.length ? "选择图片理解会话" : "暂无可用会话") +
          agents.map(a => option(a.session_id, `${a.display_name || a.session_id} · ${a.model}`)).join("");
        select.value = defaultVision;
        select.disabled = !agents.length;
        hint.textContent = !agents.length ? "请先新建或启用另一条支持图片直传的本地或 API 会话，再刷新列表。"
          : (defaultVision ? "已选中当前默认会话。" : "尚未选择可用的默认会话。") + "图片会发送给所选会话描述。设为默认将立即应用于本工程的纯文本会话。";
      } catch (error) {
        if (disposed || ticket !== visionSequence) return;
        select.innerHTML = option("", "读取失败");
        hint.textContent = `读取失败，请刷新列表。${error.message}`;
      }
    }
    async function applyVision() {
      const id = value("vision-agent"), ticket = visionSequence;
      if (!id || id === selectedId || applyingVision || el("vision-agent").disabled) return;
      applyingVision = true;
      el("vision-agent").disabled = el("vision-apply").disabled = true;
      el("vision-hint").textContent = "正在保存工程默认会话…";
      try {
        const result = await request("/api/config/vision-agent", { agent_id:id });
        if (disposed || ticket !== visionSequence) return;
        if (result.session?.id !== id) throw new Error("未能核对会话，请刷新列表");
        defaultVision = id;
        el("vision-hint").textContent = "已设为工程默认视觉会话。当前表单中的其他修改仍需单独保存。";
        options.onVisionSaved?.();
      } catch (error) {
        if (!disposed && ticket === visionSequence) el("vision-hint").textContent = `设置失败：${error.message}`;
      } finally {
        applyingVision = false;
        if (!disposed && ticket === visionSequence) {
          el("vision-agent").disabled = false;
          el("vision-apply").disabled = defaultVision === id;
        } else if (!disposed && !el("vision").hidden) void loadVision();
      }
    }
    async function readLocalService(prefill = false, replace = false) {
      const ticket = ++localSequence, previous = value("base-url");
      const current = () => !disposed && ticket === localSequence && provider === "local";
      const button = el("use-local");
      button.disabled = true;
      el("local-state").textContent = "正在读取本机地址…";
      try {
        const result = await request("/api/local-models/status");
        if (!current()) return;
        const service = result.services?.find(item => item.role === "chat");
        if (!service?.port || (options.workspacePath && result.workspace && options.workspacePath !== result.workspace)) {
          throw new Error("请重新打开当前工程的模型会话");
        }
        const url = `http://127.0.0.1:${service.port}/v1`;
        localProjection = {url, state:result.mmproj};
        el("local-state").textContent = `${service.running ? "运行中" : service.managed ? "未就绪" : "未启动"} · ${service.port}`;
        // 网络请求迟到时不覆盖已手填的本机地址或其他提供方的草稿。
        if (!busy && value("base-url") === previous && (replace || (prefill && !previous))) {
          set("base-url", url);
          if (replace) { set("endpoint", ""); set("api-key", ""); markDirty(); }
          resetDiscovery();
        }
      } catch (error) {
        if (current()) el("local-state").textContent = "地址读取失败，可重试或手填";
      } finally {
        if (current()) { button.disabled = false; projectionHint(); }
      }
    }
    const syncAccess = () => {
      access = subscriptionConnection() ? "subscription" : provider === "local" ? "local" : "api";
      el("api-providers").hidden = access !== "api";
      el("local-service").hidden = access !== "local";
      el("discovery").hidden = access === "local";
      el("protocol").disabled = subscriptionConnection();
      el("protocol").closest("label").hidden = subscriptionConnection();
      el("supports-multimodal").disabled = subscriptionConnection();
      el("supports-multimodal").closest("label").hidden = subscriptionConnection();
      if (!subscriptionConnection()) clearTimeout(authPoll);
      container.querySelectorAll("[data-ms-access]").forEach(node => { node.classList.toggle("is-active", node.dataset.msAccess === access); node.setAttribute("aria-pressed", String(node.dataset.msAccess === access)); });
      container.querySelectorAll("[data-ms-provider]").forEach(node => node.classList.toggle("is-active", node.dataset.msProvider === provider));
    };
    const syncAvatar = () => {
      // 旧系统头像恢复自动品牌选择；用户上传的头像保持原样。
      if (window.CoolzhuBrandAvatars?.isLegacy(avatar)) avatar = "";
      el("avatar").innerHTML = avatarChoices.map(item=>option(...item)).join("") + (avatar && !avatarChoices.some(([path])=>path===avatar) ? option(avatar, "自定义头像") : "");
      set("avatar", avatar);
      el("avatar-preview").src = window.CoolzhuBrandAvatars?.resolve({avatar,model:value("model"),provider}) || avatar || "assets/avatars/brand-v1/generic.png";
      container.querySelectorAll("[data-ms-avatar]").forEach(node => node.setAttribute("aria-pressed", String(node.dataset.msAvatar === avatar)));
    };
    function syncEffort() {
      el("effort-hint").textContent = selectedId && !dirty ? (effortSaving ? "正在自动保存…" : "修改后自动保存") : "随配置保存";
      dirtyBadge();
      const choices = Array.from(el("reasoning-effort").options || []);
      const slider = el("effort-slider"); slider.max = String(Math.max(0, choices.length - 1));
      slider.value = String(Math.max(0, choices.findIndex(item => item.value === value("reasoning-effort"))));
      const connectionChanged = snapshot && (value("model") !== snapshot.session?.model || value("protocol") !== snapshot.protocol || provider !== profileFor(snapshot));
      slider.disabled = busy || effortSaving || ["image","video"].includes(value("model-type")) || choices.length < 2 || el("reasoning-effort").disabled || !!connectionChanged;
      el("effort-ticks").innerHTML = choices.map(item => `<span>${esc(item.textContent)}</span>`).join("");
      el("effort-value").textContent = choices[Number(slider.value)]?.textContent || "不适用";
      slider.setAttribute?.("aria-valuetext", el("effort-value").textContent);
    }
    async function saveEffort() {
      const choice = el("reasoning-effort").options?.[Number(value("effort-slider"))];
      if (!choice || busy || effortSaving) return;
      const oldEffort = value("reasoning-effort"), oldModel = value("model"), id = selectedId, sequence = loadSequence;
      const patch = {reasoning_effort:choice.value};
      set("reasoning-effort", choice.value); syncEffort();
      if (!id || dirty) { markDirty(); return; }
      // 其它未保存字段不随滑块提交。
      effortSaving = true; syncEffort();
      try {
        const latest = await request(`/api/sessions/${encodeURIComponent(id)}/model-settings`, {session:patch,parameters:snapshot?.parameters || {},expected_revision:snapshot?.configuration_revision}, "PATCH");
        if (disposed || id !== selectedId || sequence !== loadSequence) return;
        snapshot = latest;
        status("思考程度已自动保存，下次请求生效。");
      } catch (error) {
        if (!disposed && id === selectedId && sequence === loadSequence) { set("reasoning-effort",oldEffort); set("model",oldModel); status(`更新失败：${error.message}`,true); }
      } finally { effortSaving=false; if (!disposed) syncEffort(); }
    }
    let authPoll = null;
    async function openaiAuth(action = "status") {
      try {
        const result = await request(`/api/backends/openai/${action}`, action === "status" ? undefined : {}, "POST");
        if (disposed || !subscriptionConnection()) return;
        const account = result.account;
        el("openai-auth-status").textContent = [result.logged_in ? "已登录" : result.active ? "等待授权" : "未登录", account?.email, account?.planType].filter(Boolean).join(" · ");
        el("openai-auth-error").hidden = true;
        container.querySelector('[data-ms-action="openai-login"]').textContent = result.logged_in ? "重新登录" : "登录";
        container.querySelector('[data-ms-action="openai-logout"]').hidden = !result.logged_in;
        let limits = el("openai-auth").querySelector(".ms-account-limits");
        if (result.limits) {
          if (!limits) { limits = document.createElement("details"); limits.className="ms-account-limits"; const title=document.createElement("summary"); title.textContent="账号额度"; limits.append(title,document.createElement("pre")); el("openai-auth").append(limits); }
          limits.querySelector("pre").textContent=JSON.stringify(result.limits,null,2);
        } else limits?.remove();
        const link=el("openai-login-link"); link.hidden=!result.auth_url;
        if (result.auth_url) link.href=result.auth_url;
        container.querySelector('[data-ms-action="openai-cancel"]').hidden=!result.active;
        clearTimeout(authPoll);
        if (result.active) authPoll=setTimeout(()=>void openaiAuth(),2000);
      } catch (error) { if(!disposed) { el("openai-auth-status").textContent="连接失败，请重试"; el("openai-auth-error-detail").textContent=error.message; el("openai-auth-error").hidden=false; } }
    }
    function remoteCandidate() {
      if (provider === "local") return false;
      if (subscriptionConnection()) return true;
      try {
        const url = new URL(value("base-url")), host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        if (!["https:", "http:"].includes(url.protocol)) return false;
        if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "::1" || host === "::" || /^f[cd]|^fe[89ab]/.test(host) && host.includes(":")) return false;
        const parts = host.split(".").map(Number);
        if (parts.length === 4 && parts.every(Number.isInteger)) {
          const [a, b] = parts;
          if (a === 0 || a === 10 || a === 127 || a >= 224 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31 || a === 169 && b === 254 || a === 100 && b >= 64 && b <= 127) return false;
        }
        return host.includes(".") || host.includes(":");
      } catch { return false; }
    }

    function resetDiscovery() {
      discoverySequence++; discoveryController?.abort(); discoveryController = null;
      discovery = null; discovering = false;
      el("discovery-results").hidden = true;
      set("discovery-filter", ""); el("discovery-model").replaceChildren();
      const canDiscover = remoteCandidate();
      container.querySelector('[data-ms-action="discover"]').disabled = !canDiscover;
      el("discovery-status").classList.remove("ms-error");
      el("discovery-status").textContent = canDiscover
        ? (subscriptionConnection() ? "获取账号可用模型。" : "获取接口可用模型。")
        : "本地模型请手填。";
    }

    const selectedCandidate = () => discovery?.models?.find(model => model.id === value("discovery-model"));
    const imageLabel = model => model?.image_input === true ? "支持图片输入" : model?.image_input === false ? "目录声明不支持图片输入" : "图片能力未知";

    function renderCandidateDetail() {
      const model = selectedCandidate();
      const source = model?.capability_source === "official_catalog"
        ? `来源：官方资料（核对于 ${model.capability_checked_at}），查询未实测`
        : "来源：服务端目录，未实测";
      const detail = model ? [imageLabel(model), model.image_input == null ? "需手动确认" : source,
        model.cost_summary || model.cost_tier || "",
        model.tool_calling === true ? "目录声明支持工具调用" : model.tool_calling === false ? "目录声明不支持工具调用" : "",
        model.reasoning_effort ? `思考档位 ${model.reasoning_effort}` : "",
        model.context_window ? `上下文 ${model.context_window.toLocaleString()} tokens` : "",
        model.max_output_tokens ? `输出上限 ${model.max_output_tokens.toLocaleString()} tokens` : ""].filter(Boolean).join(" · ") : "没有匹配的模型，可继续手动填写。";
      el("discovery-detail").textContent = detail;
      if (model?.capability_reference) {
        const reference = document.createElement("a");
        reference.href = model.capability_reference;
        reference.textContent = " · 官方依据";
        reference.target = "_blank"; reference.rel = "noopener noreferrer";
        el("discovery-detail").append(reference);
      }
      container.querySelector('[data-ms-action="adopt-model"]').disabled = !model;
      container.querySelector('[data-ms-action="adopt-capability"]').disabled = !model || model.image_input == null || value("model") !== model.id;
    }

    function renderCandidates() {
      const query = value("discovery-filter").toLowerCase(), previous = value("discovery-model");
      const connector = connectorDraft || options.initialDraft;
      const connectorFilter = connector?.modelIds
        ? model => connector.modelIds.has(model.id) && model.is_free !== false
        : options.modelFilter;
      const filter = value("base-url").replace(/\/$/, "") === connector?.baseUrl && connectorFilter;
      const models = (discovery?.models || []).filter(model => (!filter || filter(model)) && `${model.id} ${model.name}`.toLowerCase().includes(query));
      el("discovery-model").innerHTML = models.map(model => option(model.id, `${model.name === model.id ? model.id : `${model.name} · ${model.id}`} — ${imageLabel(model)}`)).join("");
      if (models.some(model => model.id === previous)) set("discovery-model", previous);
      else if (models.some(model => model.id === value("model"))) set("discovery-model", value("model"));
      renderCandidateDetail();
    }

    async function discoverModels() {
      if (busy || discovering || !remoteCandidate()) return;
      resetDiscovery();
      const sequence = discoverySequence, controller = new AbortController();
      discoveryController = controller; discovering = true;
      container.querySelector('[data-ms-action="discover"]').disabled = true;
      el("discovery-status").textContent = subscriptionConnection() ? "正在读取订阅账号模型…" : "正在查询接口模型…";
      const noKey = el("discovery-no-key").checked;
      const sameService = provider === snapshot?.session?.provider && value("base-url") === snapshot?.base_url;
      const body = { session_id: selectedId, base_url: value("base-url"), endpoint: value("endpoint"), protocol: value("protocol"), use_saved_key: sameService && !noKey && !el("clear-key").checked };
      if (noKey || el("clear-key").checked) body.api_key = "";
      else if (value("api-key")) body.api_key = value("api-key");
      try {
        const result = await request(subscriptionConnection() ? "/api/backends/openai/models" : "/api/models/discover", subscriptionConnection() ? {} : body, "POST", controller.signal);
        if (disposed || sequence !== discoverySequence) return;
        discovery = result;
        if (subscriptionConnection()) { subscriptionCatalog = result.models || []; updateDynamicFields(); syncEffort(); }
        el("discovery-results").hidden = !result.models?.length;
        el("discovery-status").textContent = `${result.provider_hint || "远程服务"} · 已获取 ${result.models?.length || 0} 个模型${result.complete === false ? "（部分目录）" : ""}。 ${(result.warnings || []).join(" ")}`;
        renderCandidates();
      } catch (error) {
        if (disposed || sequence !== discoverySequence || error.name === "AbortError") return;
        el("discovery-status").textContent = `获取失败：${error.message}`;
        el("discovery-status").classList.add("ms-error");
      } finally {
        if (!disposed && sequence === discoverySequence) {
          discovering = false; discoveryController = null;
          container.querySelector('[data-ms-action="discover"]').disabled = !remoteCandidate();
        }
      }
    }

    const generationKeys=["n","size","aspect_ratio","resolution","quality","output_format","seed","duration","generate_audio","callback_url","width","height","num_frames","frame_rate"];
    const generationNumbers=new Set(["n","seed","duration","width","height","num_frames","frame_rate"]);
    function syncGeneration() {
      const kind=value("model-type"), media=!subscriptionConnection() && ["image","video"].includes(kind);
      el("generation").hidden=!media;
      el("tool-settings").hidden = media || subscriptionConnection();
      for (const key of ["context","output","reasoning-mode","temperature","top-p"]) el(key).closest("section").hidden=media;
      if(!media)return;
      const cap=generationCapabilities;
      const matches=cap?.model===value("model") && cap?.model_type===kind && cap?.base_url===value("base-url");
      const fields=matches?cap.fields:{};
      const agnes=value("model").toLowerCase().startsWith("agnes");
      const agnesVideo25=kind==="video" && ["agnes-video-2.5","agnes-video-2.5-flash"].includes(value("model"));
      // 官方 2.5 协议与旧版帧参数不同；远程目录可进一步限制已适配参数。
      const known=agnesVideo25?{duration:{minimum:4,maximum:12},size:{values:value("model").endsWith("-flash")?["720P"]:["720P","1080P","1K","2K"]},aspect_ratio:{values:["16:9","9:16","1:1","4:3","3:4","21:9"]},seed:{minimum:0,maximum:4294967295}}:{};
      const basic=provider==="openrouter"? ["n","callback_url"] : kind==="image"?["n","size","quality","output_format"]:agnesVideo25?[]:agnes?["width","height","num_frames","frame_rate"]:[];
      const allowed=kind==="image"?["n","size","aspect_ratio","resolution","quality","output_format","seed"]:agnesVideo25?Object.keys(known):["duration","size","aspect_ratio","resolution","generate_audio","seed","callback_url","width","height","num_frames","frame_rate"];
      let choices="";
      for(const key of generationKeys) {
        const input=el(`gen-${key}`),rule=fields?.[key] || known[key];
        input.closest("label").hidden=!allowed.includes(key);
        input.disabled=!allowed.includes(key) || !(rule || basic.includes(key));
        input.title=input.disabled?"当前模型目录未声明此参数，暂不可设置":"";
        if(generationNumbers.has(key)) {input.min=String(rule?.minimum ?? (key==="seed"?0:1));input.max=String(rule?.maximum ?? (key==="n"?10:key==="duration"?600:key==="seed"?4294967295:14401));}
        if(rule?.values) choices+=`<datalist id="ms-gen-${key}">${rule.values.map(v=>option(v,String(v))).join("")}</datalist>`;
      }
      el("generation-choices").innerHTML=choices;
      el("generation-note").textContent=matches || agnesVideo25 ? "留空使用模型默认值。" : provider==="openrouter"?"获取模型目录后可设置参数。":"使用基本参数，以接口支持为准。";
    }
    function generationDraft() {
      if(subscriptionConnection() || !["image","video"].includes(value("model-type")))return null;
      const parameters={};
      for(const key of generationKeys) {const input=el(`gen-${key}`);if(input.disabled || !value(`gen-${key}`))continue;
        parameters[key]=generationNumbers.has(key)?Number(input.value):key==="generate_audio"?input.value==="true":input.value.trim();
      }
      const cap=generationCapabilities;
      const capabilities=cap?.model===value("model")&&cap?.model_type===value("model-type")&&cap?.base_url===value("base-url")?cap:null;
      return {parameters,capabilities};
    }

    function updateDynamicFields() {
      const subscription = subscriptionConnection();
      syncAccess(); syncAvatar(); el("openai-auth").hidden = !subscriptionConnection();
      if (subscription) set("protocol", "openai_subscription");
      for (const key of ["base-url", "endpoint", "api-key", "clear-key", "discovery-no-key"]) {
        el(key).disabled = subscription || (key === "clear-key" && !selectedId);
        el(key).closest("label").hidden = subscription;
      }
      el("base-url").required = !subscription;
      syncGeneration();
      for (const key of ["context", "output", "temperature", "top-p", "thinking-budget", "model-type"]) {
        el(key).disabled = subscription;
      }
      if (subscriptionConnection()) {
        const model = subscriptionCatalog?.find(item => item.id === value("model"));
        const selected = value("reasoning-effort");
        const supported = model?.supported_reasoning_efforts || [];
        const savedEffort = snapshot?.session?.model === value("model") ? snapshot.session.reasoning_effort : "auto";
        el("reasoning-mode").innerHTML = option("auto", "账号模型默认");
        el("reasoning-mode").disabled = true;
        el("reasoning-effort").innerHTML = option("auto","自动") + efforts.filter(([id]) => supported.includes(id) || !model && id === savedEffort && id !== "auto").map(item => option(...item)).join("");
        set("reasoning-effort", supported.includes(selected) || !model && selected === savedEffort ? selected : "auto"); el("reasoning-effort").disabled = !supported.length;
        el("budget-label").hidden = true; el("thinking-budget").required = false;
        el("effective-limit").textContent = "容量与额度由 ChatGPT 账号模型决定。";
        el("reasoning-hint").textContent = "档位以账号模型目录为准。";
        syncEffort(); return;
      }
      el("reasoning-mode").disabled = false; el("reasoning-effort").disabled = false;
      const anthropic = value("protocol") === "anthropic_messages";
      // 与适配器的已核验模型清单一致；未知后缀、Omni 和 Anthropic 不套用此映射。
      const qwen38 = !anthropic && ["qwen3.8-flash", "qwen3.8-max", "qwen3.8-max-0902", "qwen3.8-2.4t-a95b", "qwen3.8-27b"].includes(value("model").toLowerCase());
      const current = value("reasoning-mode") || "auto";
      const modes = anthropic
        ? [["auto", "自动识别模型能力"], ["adaptive", "Adaptive 自适应思考"], ["budget", "指定思考预算"]]
        : [["auto", "自动识别模型能力"], ["effort", "Reasoning Effort 层级"], ["thinking", "Thinking 开关"]];
      el("reasoning-mode").innerHTML = modes.map(item => option(...item)).join("");
      set("reasoning-mode", modes.some(item => item[0] === current) ? current : "auto");
      const mode = value("reasoning-mode");
      const effort = value("reasoning-effort");
      const available = mode === "thinking" ? ["auto", "none", "high"]
        : mode === "adaptive" ? ["auto", "none", "low", "medium", "high", "max"]
          : mode === "budget" ? ["none", "high"] : efforts.map(item => item[0]);
      el("reasoning-effort").innerHTML = efforts.filter(item => available.includes(item[0])).map(([id, label]) => option(id, (mode === "thinking" || mode === "budget") && id === "high" ? "开启" : label)).join("");
      set("reasoning-effort", available.includes(effort) ? effort : (mode === "budget" ? "high" : "auto"));
      el("budget-label").hidden = mode !== "budget";
      el("thinking-budget").required = mode === "budget" && value("reasoning-effort") !== "none";
      el("temperature").max = anthropic ? "1" : "2";
      el("allowlist-label").hidden = value("tool-exposure") !== "whitelist"
        && !Array.isArray(snapshot?.parameters?.tool_allowlist) && !value("tool-allowlist");
      const emptyList = snapshot?.parameters?.tool_allowlist?.length === 0 && !value("tool-allowlist");
      el("restore-tools-label").hidden = !emptyList;
      if (!emptyList) el("restore-tools").checked = false;
      el("tool-allowlist").disabled = emptyList && el("restore-tools").checked;
      const hints = {
        auto: "自动使用模型支持的思考方式。",
        effort: "选择模型支持的档位；自动沿用默认值。",
        thinking: "开启或关闭思考；自动沿用默认值。",
        adaptive: "自适应思考；温度与 Top P 请留空。",
        budget: "预算至少 1024，且小于输出上限；采样参数请留空。",
      };
      const qwenHints = {
        auto: "自动沿用模型默认档位。",
        effort: "可用档位：低、中、超高；其它档位取对应值。",
        thinking: "开启使用超高档；自动沿用模型默认值。",
      };
      el("reasoning-hint").textContent = (qwen38 && qwenHints[mode]) || hints[mode];
      const multimodal = tri("supports-multimodal");
      const imageStrategy = snapshot?.image_input_strategy;
      const savedNative = imageStrategy === "native" || (imageStrategy == null && snapshot?.effective_supports_multimodal === true);
      const savedVision = imageStrategy === "vision-description" || (imageStrategy == null && snapshot?.effective_supports_multimodal === false);
      el("multimodal-hint").textContent = multimodal === true
        ? "直接发送图片，需模型支持。"
        : multimodal === false
          ? "先由视觉 Agent 描述图片。"
          : savedNative ? "当前直接发送图片。" : savedVision ? "当前由视觉 Agent 描述图片。" : "自动识别图片能力。";
      const acceptsImages = ["vision","multimodal"].includes(value("model-type"));
      const needsVision = !subscription && !["image","video","audio"].includes(value("model-type"))
        && (multimodal === false || (multimodal === null && !acceptsImages));
      el("vision").hidden = !needsVision;
      if (needsVision && !visionLoaded) void loadVision();
      projectionHint();
      syncEffort();
    }

    // 仅在当前编辑器、当前会话内保留草稿。切换服务商时不复用另一家的凭据。
    const providerDrafts = new Map();
    const lastProvider = new Map();
    function clearProviderDrafts() {
      providerDrafts.clear();
      lastProvider.clear();
      const key = el("api-key");
      if (key) key.value = "";
    }

    function switchProvider(next) {
      if (next === provider || busy || effortSaving || el("fields").disabled) return;
      const keys = ["protocol","model","model-type","base-url","endpoint","api-key","supports-multimodal",
        "reasoning-mode","reasoning-effort","thinking-budget","temperature","top-p","context","output",
        "enable-tools","tool-exposure","tool-allowlist",
        ...generationKeys.map(key => `gen-${key}`)];
      lastProvider.set(access, provider);
      providerDrafts.set(provider, {
        values: Object.fromEntries(keys.map(key => [key, el(key).value])),
        clear: el("clear-key").checked, noKey: el("discovery-no-key").checked,
        restoreTools: el("restore-tools").checked,
        generationCapabilities, subscriptionCatalog,
      });
      localSequence++;
      provider = next;
      const profile = providers.find(item => item[0] === next);
      const draft = providerDrafts.get(next);
      const defaults = {
        protocol: subscriptionConnection() ? "openai_subscription" : profile?.[3] || "openai_chat_completions",
        model: next === "local" ? "coolzhu-model" : "",
        "base-url": profile?.[2] || "", "model-type": "text", "reasoning-mode": "auto", "reasoning-effort": "auto",
        "enable-tools":snapshot?.parameters?.enable_llm_tools ?? "",
        "tool-exposure":snapshot?.parameters?.llm_tool_exposure || "",
        "tool-allowlist":(snapshot?.parameters?.tool_allowlist || []).join("\n"),
      };
      subscriptionCatalog = draft?.subscriptionCatalog ?? null;
      generationCapabilities = draft?.generationCapabilities ?? null;
      el("clear-key").checked = draft?.clear ?? false;
      el("discovery-no-key").checked = draft?.noKey ?? false;
      el("restore-tools").checked = draft?.restoreTools ?? false;
      const values = draft?.values || defaults;
      for (const key of keys) set(key, values[key]);
      // 切换协议后重建可用档位，再还原当前提供方的思考参数。
      updateDynamicFields();
      set("reasoning-mode", values["reasoning-mode"]);
      el("reasoning-effort").innerHTML = efforts.map(item => option(...item)).join("");
      set("reasoning-effort", values["reasoning-effort"]);
      updateDynamicFields();
      if (!subscriptionConnection()) {
        const same = snapshot && profileFor(snapshot) === next;
        el("api-key").placeholder = same ? "留空保留已有密钥" : "填写此提供方的密钥";
        el("key-hint").textContent = same ? `${snapshot.session.api_key_status || "未配置"} · 留空保留` : "切换提供方后需单独填写密钥，本地服务可留空。";
      }
      resetDiscovery();
      markDirty();
      if (subscriptionConnection()) void openaiAuth();
      if (next === "local") void readLocalService(true);
    }

    function fill(data, connector = null) {
      visionSequence++;
      visionLoaded = false;
      localProjection = null;
      clearProviderDrafts();
      el("restore-tools").checked = false;
      connectorDraft = null;
      snapshot = data;
      const s = data?.session || {}, p = data?.parameters || {};
      generationCapabilities=p.generation?.capabilities || null;
      for(const key of generationKeys) set(`gen-${key}`,p.generation?.parameters?.[key] ?? "");
      localSequence++;
      subscriptionCatalog = null;
      provider = profileFor(data); avatar = s.avatar || ""; set("avatar", avatar);
      set("name", s.name); set("model", s.model || (provider === "local" ? "coolzhu-model" : "")); set("model-type", s.model_type || "text");
      set("protocol", data?.protocol || options.defaultProtocol || "openai_chat_completions");
      set("base-url", data?.base_url || s.base_url || ""); set("endpoint", data?.endpoint);
      set("api-key", ""); el("clear-key").checked = false; el("discovery-no-key").checked = false;
      set("supports-multimodal", p.supports_multimodal == null ? "" : String(p.supports_multimodal));
      el("clear-key").disabled = !selectedId;
      el("api-key").placeholder = selectedId ? "留空保留已有密钥" : options.initialDraft ? "填写该平台 API Key / Token" : "本地服务可留空";
      el("key-hint").textContent = selectedId ? `${s.api_key_status || "未配置"} · 留空保留` : "填写该平台的密钥；本地服务可留空。";
      set("context", p.context_window || ""); set("output", p.max_output_tokens || "");
      el("context").placeholder = data?.default_context_window ? `默认 ${data.default_context_window.toLocaleString()}` : "沿用模型默认值";
      el("output").placeholder = data?.default_max_output_tokens ? `默认 ${data.default_max_output_tokens.toLocaleString()}` : "沿用模型默认值";
      el("effective-limit").textContent = data ? `当前：上下文 ${Number(data.effective_context_window).toLocaleString()} · 输出 ${Number(data.effective_max_output_tokens).toLocaleString()} tokens` : "留空使用模型默认值。";
      updateDynamicFields(); set("reasoning-mode", p.reasoning_mode || "auto");
      el("reasoning-effort").innerHTML = efforts.map(item => option(...item)).join("");
      set("reasoning-effort", s.reasoning_effort || "auto");
      set("thinking-budget", p.thinking_budget); set("temperature", p.temperature); set("top-p", p.top_p);
      set("enable-tools", p.enable_llm_tools == null ? "" : String(p.enable_llm_tools));
      set("tool-exposure", p.llm_tool_exposure); set("tool-allowlist", (p.tool_allowlist || []).join("\n"));
      updateDynamicFields(); resetDiscovery(); dirty = false; dirtyBadge(); syncAvatar();
      status("");
      if (subscriptionConnection()) void openaiAuth();
      if (provider === "local" && !connector) void readLocalService(!data);
      options.onSelected?.(selectedId);
    }

    function renderSessionOptions() {
      el("session-select").innerHTML = `${option("", "新会话")}${sessions.map(s => option(s.id, `${s.name} · ${s.model}${sendingIds.has(s.id) ? " · 当前发送对象" : ""}`)).join("")}`;
      set("session-select", selectedId || "");
    }

    async function select(sessionId, draft = options.initialDraft) {
      if (busy || effortSaving) return;
      if (dirty && !window.confirm("当前配置尚未保存，是否放弃更改并切换？")) { set("session-select",selectedId || ""); return; }
      editSequence++;
      clearProviderDrafts();
      el("more").open = false;
      resetDiscovery();
      selectedId = sessionId || null;
      renderSessionOptions();
      options.onSelected?.(selectedId);
      const sequence = ++loadSequence;
      if (!selectedId) {
        fill(null, draft);
        if (draft) {
          initialDraftApplied = true;
          connectorDraft = draft;
          provider = providers.find(item => item[2] === draft.baseUrl)?.[0] || "custom";
          set("name", draft.name); set("protocol", "openai_chat_completions");
          set("base-url", draft.baseUrl); set("model", ""); set("api-key", "");
          el("api-key").placeholder = "填写该平台 API Key / Token";
          updateDynamicFields(); resetDiscovery(); syncAvatar(); markDirty();
          status("新连接草稿尚未保存。请填写该平台凭据并选择模型，原会话和密钥保持独立。");
        }
        el("fields").disabled = false; el("save").disabled = false; el("delete").disabled = true; return true;
      }
      el("fields").disabled = true; el("save").disabled = true; el("delete").disabled = true;
      status("正在读取配置…");
      let loaded = false;
      try {
        const data = await request(`/api/sessions/${encodeURIComponent(selectedId)}/model-settings`);
        if (disposed || sequence !== loadSequence) return;
        if (data.backend_kind === "retired") throw new Error("该会话接入方式已停用，请新建会话。");
        fill(data);
        loaded = true;
      } catch (error) {
        if (sequence === loadSequence && !disposed) status(`读取失败：${error.message}`, true);
      } finally {
        if (sequence === loadSequence && !disposed) { el("fields").disabled = !loaded; el("save").disabled = !loaded; el("delete").disabled = !loaded; }
      }
    }

    async function refresh(sessionId = selectedId) {
      if (disposed || busy || dirty) return;
      const sequence = ++refreshSequence, editAtStart = editSequence;
      try {
        const registry = await request("/api/sessions");
        if (disposed || sequence !== refreshSequence || editAtStart !== editSequence || dirty) return;
        sessions = (registry.sessions || []).filter(session => session.backend_kind !== "retired"
          && (!options.backendFilter || session.backend_kind === options.backendFilter));
        if (options.initialDraft && !initialDraftApplied) {
          await select(null);
        } else await select(sessions.some(s => s.id === sessionId) ? sessionId : sessions.some(s => s.id === registry.active_session_id) ? registry.active_session_id : sessions[0]?.id || null);
      } catch (error) {
        if (!disposed && sequence === refreshSequence && editAtStart === editSequence && !dirty)
          status(`读取会话失败：${error.message}`, true);
      }
    }

    async function save(event) {
      event.preventDefault();
      if (busy || effortSaving || !el("form").reportValidity()) return;
      if (!selectedId && connectorDraft && value("base-url").replace(/\/$/, "") === connectorDraft.baseUrl && !value("api-key")) {
        status("请填写该平台自己的 API Key / Token，再保存新连接。", true); return;
      }
      resetDiscovery();
      const subscription = subscriptionConnection();
      if (provider === "local" && !isLocal(value("base-url"))) {
        status("本地模型请填写本机接口地址。远程地址请在 API 中配置。", true); return;
      }
      if (!httpOnly && access === "api" && isLocal(value("base-url"))) {
        status("本机地址请在「本地模型」中配置。", true); return;
      }
      const session = { name: value("name"), model: value("model"), model_type: subscription ? "text" : value("model-type"), avatar, reasoning_effort: value("reasoning-effort") };
      session.provider = provider === "local" ? "custom" : provider;
      const changedProvider = snapshot?.session && (snapshot.session.provider !== session.provider
        || profileFor(snapshot) !== provider || (snapshot.base_url || "") !== value("base-url"));
      if (subscription) session.api_key_ref = "";
      else if (changedProvider || value("api-key") || el("clear-key").checked) session.api_key_ref = el("clear-key").checked ? "" : value("api-key");
      const parameters = {
        ...(snapshot?.parameters || {}),
        generation:generationDraft(),
        protocol: value("protocol"), base_url: value("base-url"), endpoint: value("endpoint") || "",
        context_window: number("context") || 0, max_output_tokens: number("output") || 0,
        temperature: number("temperature"), top_p: number("top-p"),
        supports_multimodal: tri("supports-multimodal"),
        reasoning_mode: value("reasoning-mode"), thinking_budget: value("reasoning-mode") === "budget" ? number("thinking-budget") : null,
      };
      parameters.backend_kind = subscription ? "openai_subscription" : "llm_http";
      if (!subscription && !["image","video"].includes(session.model_type)) {
        // 与空数组（不允许任何列出的工具）区分，编辑其它字段时不改动原工具策略。
        const original = snapshot?.parameters || {};
        if (tri("enable-tools") !== (original.enable_llm_tools ?? null)) parameters.enable_llm_tools = tri("enable-tools");
        if (value("tool-exposure") !== (original.llm_tool_exposure || "")) parameters.llm_tool_exposure = value("tool-exposure") || null;
        const restoreTools = original.tool_allowlist?.length === 0 && el("restore-tools").checked;
        if (restoreTools || value("tool-allowlist") !== (original.tool_allowlist || []).join("\n").trim()) {
          const names = [...new Set(value("tool-allowlist").split(/\r?\n/).map(name => name.trim()).filter(Boolean))];
          if (!names.length && !window.confirm("移除自定义工具清单后，会话将使用权限范围内的默认工具。确认恢复？")) return;
          parameters.tool_allowlist = names.length ? names : null;
        }
      }
      if (!subscription && ["image","video"].includes(session.model_type)) Object.assign(parameters,{context_window:0,max_output_tokens:0,temperature:null,top_p:null,reasoning_mode:"auto",thinking_budget:null,enable_llm_tools:false,computer_use_enabled:false,llm_tool_exposure:"whitelist",tool_allowlist:[]});
      if (subscription) Object.assign(parameters, {
        supports_multimodal:null, base_url:null, endpoint:null, context_window:0, max_output_tokens:0,
        temperature:null, top_p:null, reasoning_mode:"auto", thinking_budget:null,
        enable_llm_tools:false, computer_use_enabled:false, llm_tool_exposure:"whitelist", tool_allowlist:[],
      });
      if (el("clear-key").checked && !window.confirm("确认清除此会话保存的 API Key？")) return;
      busy = true; el("save").disabled = true; el("delete").disabled = true; el("fields").disabled = true; el("session-select").disabled = true;
      status("正在保存…");
      try {
        const creating=!selectedId;
        const result = await request(creating ? "/api/sessions/model-settings" : `/api/sessions/${encodeURIComponent(selectedId)}/model-settings`, { session:{...session,base_url:parameters.base_url,endpoint:parameters.endpoint}, parameters, expected_revision: snapshot?.configuration_revision });
        if(creating){selectedId=result.session.id;sessions.push(result.session);renderSessionOptions();}
        if (disposed) return;
        fill(result);
        const index = sessions.findIndex(s => s.id === selectedId);
        if (index >= 0) sessions[index] = result.session;
        renderSessionOptions(); status("配置已保存");
        try { await options.onSaved?.(result.session, result); }
        catch (error) { if (!disposed) status(`配置已保存，但界面刷新失败：${error.message}`, true); }
        if (!disposed) container.dispatchEvent(new CustomEvent("model-settings-saved", { bubbles: true, detail: result }));
      } catch (error) { if (!disposed) status(`保存失败：${error.message}`, true); }
      finally {
        busy = false;
        if (!disposed) { el("save").disabled = false; el("delete").disabled = !selectedId; el("fields").disabled = false; el("session-select").disabled = false; syncEffort(); }
      }
    }

    async function removeSession() {
      if (disposed || busy || effortSaving || !selectedId) return;
      el("more").open = false;
      const sessionId = selectedId;
      const target = sessions.find(s => s.id === sessionId);
      const label = target?.display_name || target?.name || sessionId;
      const sendingNote = sendingIds.has(sessionId) ? "\n该会话是当前发送对象，删除后需重新选择发送对象。" : "";
      if (!window.confirm(`确认删除会话「${label}」？\n\n该会话的模型配置、历史消息与记忆会一并删除，且无法恢复。${sendingNote}`)) return;
      busy = true; el("save").disabled = true; el("delete").disabled = true; el("fields").disabled = true; el("session-select").disabled = true;
      status("正在删除…");
      let deleted = false, note = `已删除会话「${label}」`, noteIsError = false;
      try {
        await request(`/api/sessions/${encodeURIComponent(sessionId)}`, {}, "DELETE");
        deleted = true;
        sessions = sessions.filter(s => s.id !== sessionId);
        selectedId = null; dirty = false; dirtyBadge();
        if (disposed) return;
        try { await (options.onDeleted || options.onSaved)?.(null, { deleted: sessionId }); }
        catch (error) { note = `会话已删除，但界面刷新失败：${error.message}`; noteIsError = true; }
        if (!disposed) container.dispatchEvent(new CustomEvent("model-settings-deleted", { bubbles: true, detail: { session_id: sessionId } }));
      } catch (error) { if (!disposed) status(`删除失败：${error.message}`, true); }
      finally {
        busy = false;
        if (!disposed) { el("save").disabled = false; el("delete").disabled = !selectedId; el("fields").disabled = false; el("session-select").disabled = false; }
      }
      // 删除后回落到激活会话；提示放在重新加载之后，避免被“正在读取配置”覆盖。
      if (deleted && !disposed) { await refresh(null); if (!disposed) status(note, noteIsError); }
    }

    const markDirty = () => {
      dirty = true; editSequence++; dirtyBadge(); options.onChanged?.(selectedId);
    };
    // input 即时保护尚未失焦的草稿，避免列表自动刷新覆盖第一次键入。
    const discoveryInputs = new Set(["base-url", "endpoint", "protocol", "api-key", "clear-key", "discovery-no-key"]);
    const onInput = event => {
      const key = event.target.dataset.ms;
      if (key === "vision-agent") return;
      if (key === "base-url") projectionHint();
      if (key === "effort-slider") { const choice=el("reasoning-effort").options?.[Number(value("effort-slider"))]; el("effort-value").textContent=choice?.textContent || "自动"; return; }
      if (key === "discovery-filter") { renderCandidates(); return; }
      if (key === "discovery-model" || key === "discovery-no-key") return;
      if (discoveryInputs.has(key)) resetDiscovery();
      if (key === "model") { renderCandidateDetail(); syncAvatar(); if (subscriptionConnection()) updateDynamicFields(); }
      if (el("form")?.contains(event.target)) markDirty();
    };
    const onChange = event => {
      if (event.target === el("vision-agent")) {
        const id = value("vision-agent");
        el("vision-apply").disabled = !id || id === defaultVision || id === selectedId;
        return;
      }
      if (event.target === el("session-select")) { void select(value("session-select")); return; }
      const key = event.target.dataset.ms;
      if (key === "effort-slider") { void saveEffort(); return; }
      if (key === "avatar") { avatar=value("avatar"); syncAvatar(); markDirty(); return; }
      if (key === "avatar-upload") {
        const file=event.target.files?.[0]; if (!file) return;
        if (!["image/png","image/webp"].includes(file.type) || file.size>2*1024*1024) { status("请选择不超过 2 MB 的 PNG 或 WebP 图片。",true); return; }
        const id=selectedId, sequence=loadSequence;
        const reader=new FileReader(); reader.onload=async()=>{ try { const result=await request("/api/sessions/avatar",{content:reader.result}); if(disposed || id!==selectedId || sequence!==loadSequence)return; avatar=result.avatar; syncAvatar(); markDirty(); } catch(error){status(`上传失败：${error.message}`,true);} }; reader.readAsDataURL(file); return;
      }
      if(key==="model-type" && !subscriptionConnection()) {
        const kind=value("model-type");set("protocol",kind==="image"?"openai_images_generations":kind==="video"?"openai_videos":provider==="anthropic"?"anthropic_messages":"openai_chat_completions");
        set("endpoint","");generationCapabilities=null;for(const name of generationKeys)set(`gen-${name}`,"");resetDiscovery();
      }
      if(key==="protocol" && !subscriptionConnection()) {
        const protocol=value("protocol");if(protocol==="openai_images_generations")set("model-type","image");else if(protocol==="openai_videos")set("model-type","video");else if(["image","video"].includes(value("model-type")))set("model-type","text");
      }
      if (key === "discovery-filter") return;
      if (key === "discovery-model") { renderCandidateDetail(); return; }
      if (discoveryInputs.has(key)) resetDiscovery();
      if (key === "discovery-no-key") return;
      updateDynamicFields(); markDirty();
    };
    const onClick = event => {
      const avatarChoice = event.target.closest("[data-ms-avatar]")?.dataset.msAvatar;
      if (avatarChoice !== undefined) { avatar = avatarChoice; syncAvatar(); markDirty(); return; }
      const action = event.target.closest("[data-ms-action]")?.dataset.msAction;
      if (action === "vision-refresh") { void loadVision(); return; }
      if (action === "vision-apply") { void applyVision(); return; }
      const accessTab=event.target.closest("[data-ms-access]")?.dataset.msAccess;
      const selectedProvider=event.target.closest("[data-ms-provider]")?.dataset.msProvider;
      if (accessTab || selectedProvider) {
        if (accessTab === access) return;
        switchProvider(selectedProvider || lastProvider.get(accessTab) || ({ local:"local", api:"custom", subscription:"openai_subscription" })[accessTab]);
        return;
      }
      if (action === "undo" && dirty && !busy && !effortSaving && !el("fields").disabled) {
        if (!window.confirm("撤销当前会话所有未保存的更改？各提供方的临时草稿也会清除。")) return;
        editSequence++;
        fill(snapshot);
        status("已撤销未保存的更改");
      }
      if (action === "save") void save(event);
      if (action?.startsWith("openai-")) void openaiAuth(action.slice(7));
      if (action === "new") void select(null);
      if (action === "delete") void removeSession();
      if (action === "discover") void discoverModels();
      if (action === "use-local" && provider === "local") void readLocalService(false, true);
      if (action === "adopt-model") {
        const model = selectedCandidate();
        if (model) { set("model", model.id);
          if(!subscriptionConnection() && ["image","video"].includes(value("model-type"))) generationCapabilities={model:model.id,model_type:value("model-type"),base_url:value("base-url"),fields:model.generation_fields || {},fetched_at:Date.now()};
          updateDynamicFields(); renderCandidateDetail(); markDirty(); }
      }
      if (action === "adopt-capability") {
        const model = selectedCandidate();
        if (model?.image_input != null && value("model") === model.id) {
          set("supports-multimodal", String(model.image_input)); updateDynamicFields(); markDirty();
        }
      }
    };
    el("form").addEventListener("submit", save);
    container.addEventListener("input", onInput); container.addEventListener("change", onChange); container.addEventListener("click", onClick);
    const api = {
      refresh, select, setSending(ids) { sendingIds=new Set(ids); renderSessionOptions(); }, canLeave() { return !dirty || window.confirm("配置尚未保存，确认离开？"); }, newSession: draft => select(null, draft), get sessionId() { return selectedId; }, get dirty() { return dirty; },
      destroy() { clearProviderDrafts(); clearTimeout(toastTimer); clearTimeout(authPoll); disposed = true; loadSequence++; refreshSequence++; discoverySequence++; discoveryController?.abort(); container.removeEventListener("input", onInput); container.removeEventListener("change", onChange); container.removeEventListener("click", onClick); el("form")?.removeEventListener("submit", save); },
    };
    container.__modelSettings = api;
    void refresh(selectedId);
    return api;
  }
  window.CoolzhuModelSettings = Object.freeze({ mount });
})();
