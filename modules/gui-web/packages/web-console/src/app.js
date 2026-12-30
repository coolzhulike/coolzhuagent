const bindings = new Map();
const actionButtons = new Map();
const selectedMessageIds = new Set();
// File 仅留在当前页面的内存中。每个工程、聊天室有独立的文字与附件。
const composerDrafts = new Map();
let activeComposerDraft = null;
let pendingComposerSubmission = null;
let pendingFileAttachments = [];
let filePickerDraft = null;
let composerComposing = false;
let composerNoticeTimer = null;
let desktopTasksRunning = false;
let reportedConsoleBusy = null;
const composerDraftPrefix = "coolzhu.composer.draft.";
const chatRecipientStoragePrefix = "coolzhu.chat.recipients.v1.";

let agentRegistry = { agents: [], active_agent_ids: [] };
let sessionRegistry = { sessions: [], active_session_id: null, max_sessions: 10 };
let avatarManifest = [];
let avatarManifestByFile = new Map();
const DEFAULT_BRAND_AVATAR_PATH = CoolzhuBrandAvatars.fallback;
const WUXIA_ICON_ALIASES = new Map([
  ["project-tree", "project"],
  ["settings", "settings"],
  ["chat", "chat"],
  ["screen-cast", "browser"],
  ["play-test", "media"],
  ["image-preview", "media"],
  ["cli", "terminal"],
  ["task-list", "tasks"],
  ["wheel", "tasks"],
  ["skill", "memory"],
  ["inner-vision", "vision"],
  ["vision", "vision"],
  ["warn-log", "logs"],
  ["info-log", "logs"],
  ["ok-log", "logs"],
  ["error-log", "alert-triangle"],
  ["fail", "alert-triangle"],
  ["file-type", "file"],
  ["loading", "refresh"],
  ["media-audio-wave", "speaker"],
  ["media-video-film", "media"],
  ["monitor-on", "vision"],
  ["result", "check"],
  ["session-new", "plus"],
  ["success", "check"],
  ["system-message", "logs"],
  ["thinking", "context-ring"],
  ["robot-message", "chat"],
  ["bot vision", "vision"],
  ["refresh", "refresh"],
  ["search", "search"],
  ["save", "save"],
  ["delete", "delete"],
  ["link", "link"],
  ["send", "send"],
  ["microphone", "microphone"],
  ["upload", "upload"],
  ["lock", "lock"],
  ["unlock", "unlock"],
  ["camera", "camera"],
  ["code", "diff"],
  ["diff", "diff"],
  ["folder", "folder"],
  ["file", "file"],
  ["collapse", "chevron"],
  ["route-plan", "route-plan"],
]);
const DEFAULT_PACKAGED_ICON_URL = "./assets/icons-wuxia/file.svg";
let chatRoomRegistry = { rooms: [], active_room_id: null, max_rooms: 8 };
let chatRoomSearchQuery = "";
let chatRoster = { room_id: null, members: [] };
let chatHandoffs = [];
let taskPendingApprovals = [];
let taskAuditEntries = [];
let taskProtectedRules = [];
let taskGoals = [];
let taskRuntimeItems = [];
let chatJadeSuccessSweepTimer = 0;
let chatSealStampTimer = 0;
let chatSealStampLastPlayedAt = 0;
let taskStatusFeedbackBaseline = null;
const CHAT_SEAL_STAMP_DEDUP_MS = 280;
let realtimeSessionRuntimeTask = null;
let visionRealtimeRuntimeTask = null;
const videoRuntimeTasks = new Map(); // message_id -> 视频生成任务项（进度/时长/状态），完成或中断后移除
let taskFullAccessStatus = { active: false, ttl_secs_remaining: 0 };
let taskScheduleRegistry = { tasks: [], due_count: 0, dev_open_permissions: false };
let taskScheduleGoalRegistry = { goals: [] };
let scheduleRequestId = 0;
let scheduleDraftEdited = false;
let displayedScheduleView = null;
let goalEventSources = new Map();
const seenGoalEventIds = new Set();
let goalEventRefreshTimer = null;
let goalRefreshPollTimer = null;
let visionRealtimeEventSource = null;
let realtimeSessionEventSource = null;
let realtimeSessionEventRefreshTimer = null;
const realtimeSessionLastEvents = [];
let visionRealtimeLastStatus = {};
let visionRealtimeLastElements = [];
let visionRealtimeSelectedElement = null;
let visionRealtimeSelectedElementKey = "";
let goalRoleRegistry = { roles: [], commander_session_id: null, generated_at: null };
let activeSessionId = null;
let activeChatRoomId = null;
let chatRoomSwitchSerial = 0;
function setActiveChatRoom(room) {
  if (activeChatRoomId !== room) chatRoomSwitchSerial++;
  activeChatRoomId = room;
}
let chatHistorySync = null;
let chatHistoryLoadVersion = 0;
const terminalWindowState = {
  handle: null, cursor: 0, scopeKey: "", pollTimer: 0, resizeTimer: 0,
  busy: false, closed: false, epoch: 0, vtMode: "text", vtCsi: "",
  vtLines: [], vtRow: 0, vtColumn: 0, vtEraseBlank: false, vtTruncated: false,
  lastSize: "",
};
let activeChatRoomDiagnostics = { enabled: true, auto_refresh: false, show_stream_interrupts: true, show_details: true };
let activeChatAbortController = null;
let activeServerTurnId = null;
let activeChatTurnScope = null;
let activeChatStreamPromise = null;
let activeChatTurnReadyPromise = null;
let activeChatTurnReadyResolve = null;
let activeChatInterruptPromise = null;
let activeChatInterruptPending = false;
let activeChatLocalAbortReason = null;
const CHAT_TURN_START_TIMEOUT_MS = 1800;
let activeOverviewVisionAgent = null;
let visionUnderstandingAgents = [];
let activeWorkspaceKey = "default";
// 服务端的工程身份与草稿用的显示路径分开保存。
let activeWorkspaceId = null;
const chatRequestSerials = new Map();
const CHAT_LAYOUT_STORAGE_PREFIX = "coolzhu.chat.layout.v1.";
const CHAT_LAYOUT_COMPACT_MEDIA = "(max-width: 980px)";
const CHAT_LAYOUT_NARROW_MEDIA = "(max-width: 980px)";
const CHAT_LAYOUT_PANEL_STATES = new Set(["open", "closed", "auto"]);
const CHAT_LAYOUT_GEOMETRY_VERSION = 2;
const CHAT_LAYOUT_DEFAULT_WIDTHS = Object.freeze({ left: 285, right: 480 });
const CHAT_MEMBERS_DEFAULT_WIDTH = 312;
const CHAT_LAYOUT_KEYBOARD_STEP = 16;
const CHAT_LAYOUT_CONTROL_ICON_PATHS = Object.freeze({
  left: Object.freeze({
    open: "./assets/icons-wuxia/split-pane.svg",
    close: "./assets/icons-wuxia/split-pane.svg",
  }),
  right: Object.freeze({
    open: "./assets/icons-wuxia/split-pane.svg",
    close: "./assets/icons-wuxia/stop.svg",
  }),
  focus: "./assets/icons-wuxia/maximize.svg",
});
const CHAT_APPROVAL_CONTROL_ICON_PATHS = Object.freeze({
  once: "./assets/icons-wuxia/check.svg",
  rule: "./assets/icons-wuxia/shield.svg",
  reject: "./assets/icons-wuxia/stop.svg",
});
let chatLayoutState = {
  workspaceKey: "default",
  left: "auto",
  right: "auto",
  focus: false,
  leftWidth: CHAT_LAYOUT_DEFAULT_WIDTHS.left,
  rightWidth: CHAT_LAYOUT_DEFAULT_WIDTHS.right,
  memberWidth: CHAT_MEMBERS_DEFAULT_WIDTH,
  membersCollapsed: false,
  narrowOpen: null,
};
let chatLayoutCompactQuery = null;
let chatLayoutNarrowQuery = null;
let chatLayoutInitialized = false;
let chatLayoutScrollRestoreToken = 0;
let chatLayoutScrollRestoreTimer = 0;
let chatLayoutDragCleanup = null;
let taskChainReturnFocus = null;
let messagePaging = { roomId: null, hasMore: false, nextBefore: null };
let toolCatalog = { categories: [], summary: null, notes: [] };
let toolDetailCache = new Map();
let toolCallStatuses = new Map();
let mcpServerRegistry = { servers: [], config_path: "" };
let clawbotChannel = {
  status: null,
  commands: [],
  bindings: [],
  gatewayLogin: null,
  gatewayMetrics: null,
  sidecarHealth: null,
  sessionRegistry: null,
  roomRegistry: null,
  contacts: [],
  administrator: null,
  lastResult: null,
};
let clawbotLoginPollTimer = null;
let clawbotLoginPollInFlight = false;
let handoffDrawerOpen = false;
const CHAT_TOOL_WINDOW_META = Object.freeze({
  schedules: Object.freeze({ label: "任务", kicker: "运行概览", asset: "./assets/icons-wuxia/tasks.svg" }),
  preview: Object.freeze({ label: "内容预览", kicker: "文件与媒体", asset: "./assets/icons-wuxia/file.svg" }),
  trace: Object.freeze({ label: "运行轨迹", kicker: "过程记录", asset: "./assets/icons-wuxia/route-plan.svg" }),
  history: Object.freeze({ label: "聊天记录", kicker: "搜索与定位", asset: "./assets/icons-wuxia/search.svg" }),
  usage: Object.freeze({ label: "统计信息", kicker: "使用统计", asset: "./assets/icons-wuxia/context-ring.svg" }),
  "local-model": Object.freeze({ label: "服务设置", kicker: "服务管理", asset: "./assets/icons-wuxia/model-scroll.svg" }),
  project: Object.freeze({ label: "工程目录", kicker: "工程工具", asset: "./assets/icons-wuxia/project.svg" }),
  tasks: Object.freeze({ label: "任务中心", kicker: "任务工具", asset: "./assets/icons-wuxia/tasks.svg" }),
  terminal: Object.freeze({ label: "终端", kicker: "开发工具", asset: "./assets/icons-wuxia/terminal.svg" }),
  browser: Object.freeze({ label: "浏览器", kicker: "浏览工具", asset: "./assets/icons-wuxia/browser.svg" }),
  skills: Object.freeze({ label: "技能", kicker: "本地目录", asset: "./assets/icons-wuxia/skill-star.svg" }),
  "plugin-market": Object.freeze({ label: "插件市场", kicker: "本地目录", asset: "./assets/icons-wuxia/package-crate.svg" }),
  "app-update": Object.freeze({ label: "软件更新", kicker: "版本检查", asset: "./assets/icons-wuxia/package-crate.svg" }),
  settings: Object.freeze({ label: "设置", kicker: "控制工具", asset: "./assets/icons-wuxia/settings.svg" }),
  clawbot: Object.freeze({ label: "微信连接", kicker: "连接工具", asset: "./assets/icons-wuxia/link.svg" }),
  memory: Object.freeze({ label: "记忆知识", kicker: "知识工具", asset: "./assets/icons-wuxia/memory.svg" }),
  vision: Object.freeze({ label: "视觉实验", kicker: "视觉工具", asset: "./assets/icons-wuxia/vision.svg" }),
});
const CHAT_TOOL_WINDOW_IDS = new Set(Object.keys(CHAT_TOOL_WINDOW_META));
const CHAT_RIGHT_RAIL_TABS = Object.freeze(["collaboration", "tasks", "executions", "status", "tools"]);
let chatRightRailTab = "collaboration";
let chatToolWindowId = null;
let chatToolWindowOrigin = null;
let chatToolReturnTab = "collaboration";
let chatToolLayoutSnapshot = null;
let pendingChatToolWindowRequest = null;
const quickCatalogRequestSerial = { skills: 0, "plugin-market": 0 };
let appUpdateRequestSerial = 0;
let appUpdateCheckInFlight = false;
let lastAppUpdateStatus = null;
let selectedProjectPath = "";
let selectedProjectKind = "";
let projectTreeRoot = null;
let projectWorkspaceScope = "";
let projectWorkspaceGeneration = 0;
let projectTreeRequestSerial = 0;
let projectFileOpenSerial = 0;
let projectLineWindowSerial = 0;
let projectFileSaveSerial = 0;
let projectDiffRequestSerial = 0;
const expandedProjectPaths = new Set();
function projectRequestScope() {
  return { workspace: projectWorkspaceScope, generation: projectWorkspaceGeneration };
}
function projectRequestScopeCurrent(scope) {
  return scope.generation === projectWorkspaceGeneration && scope.workspace === projectWorkspaceScope;
}
function projectInvalidateWorkspaceRequests(workspace) {
  chatHistoryLoadVersion++;
  chatHistorySync?.stop();
  activeWorkspaceId = null;
  projectWorkspaceScope = String(workspace || "");
  projectWorkspaceGeneration += 1;
  projectTreeRequestSerial += 1;
  projectFileOpenSerial += 1;
  projectLineWindowSerial += 1;
  projectFileSaveSerial += 1;
  projectDiffRequestSerial += 1;
  window.dispatchEvent(new CustomEvent("coolzhu-project-scope-changed"));
}
// IDE 工程窗口 · 阶段D：View/Diff 合并按钮状态机（plan §4.6）
let ideViewDiffMode = "view"; // "view" | "diff"
let ideDiffLeft = "";  // 当前 diff 左侧文件相对路径
let ideDiffRight = ""; // 当前 diff 右侧文件相对路径
// IDE 工程窗口 · 阶段E：多文件标签页（plan §4.7 / 规格6）
// tab: { id, kind:"view"|"diff", title, path, right?, active, payload }
//   view payload: { content, lang, meta }
//   diff payload: { rows, meta }
const IDE_TAB_MAX = 12;
const IDE_TABS_STORAGE_KEY = "coolzhu.ide.tabs.v1";
let ideState = { tabs: [], activeTabId: null };
const ideWorkspaceStates = new Map();
let memoryWindowBeads = [];
let memoryWindowSelectedBeadId = null;
let memoryWindowSummary = null;
let memoryWindowPromptPreview = null;
let memoryWindowContextPreview = null;
let memoryWindowJobs = [];
let memoryWindowHistory = { turns: [], items: [], has_more: false, next_before: null };
let memoryWindowPreviewTimer = null;
let memoryWindowMode = "enabled";
const DEFAULT_BROWSER_SEARCH_ENGINE_URL = "https://www.baidu.com/s?wd={query}";
let browserRuntimeConfig = {
  browser: {
    search_engine_url: DEFAULT_BROWSER_SEARCH_ENGINE_URL,
  },
};
let activeBrowserHostName = "iframePreview";
let officeSceneState = null;
let visionLastLocate = null;
let realtimeSessionRunning = false;
let realtimeSessionStatus = null;
let realtimeVoiceCaptureDegradation = null;

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll("[data-bind]").forEach((node) => {
    bindings.set(node.dataset.bind, node);
  });
  document.querySelectorAll("[data-action]").forEach((node) => {
    actionButtons.set(node.dataset.action, node);
  });
  initializeIconControls();
  initializeWorkbenchWindows();
  initializeChatLayout();
  initializeBridgeVisualEffects();
  initClawbotSegments();

  actionButtons.get("capture")?.addEventListener("click", captureDesktop);
  actionButtons.get("stability-run")?.addEventListener("click", runStability);
  actionButtons.get("closed-loop")?.addEventListener("click", runClosedLoop);
  actionButtons.get("safe-click-test")?.addEventListener("click", runSafeClickTest);
  actionButtons.get("safe-context-menu-test")?.addEventListener("click", (event) => {
    runSafeIsolatedInputTest("context-menu", event.currentTarget);
  });
  actionButtons.get("safe-drag-select-test")?.addEventListener("click", (event) => {
    runSafeIsolatedInputTest("drag-select", event.currentTarget);
  });
  actionButtons.get("profile-run")?.addEventListener("click", runComputerUseProfile);
  actionButtons.get("send-message")?.addEventListener("click", () => submitComposer());
  actionButtons.get("stop-reply")?.addEventListener("click", stopComposerReply);
  actionButtons.get("chat-view-toggle")?.addEventListener("click", toggleChatView);
  document.querySelectorAll("[data-lm-open]").forEach(button => button.addEventListener("click", () => {
    window.CoolzhuWorkspacePanels.navigate("local-model");
    localModelsPanel?.show(button.dataset.lmOpen);
  }));
  actionButtons.get("composer-attach")?.addEventListener("click", () => {
    if (!activeComposerDraft?.roomId) return composerNotice("请先选择聊天室，再添加附件。", true);
    filePickerDraft = activeComposerDraft;
    document.querySelector('[data-role="composer-file-input"]')?.click();
  });
  actionButtons.get("stt-dictate")?.addEventListener("click", sttDictateToggle);
  actionButtons.get("tts-speak")?.addEventListener("click", ttsSpeakLastMessage);
  actionButtons.get("chat-tool-back")?.addEventListener("click", () => window.CoolzhuWorkspacePanels?.back());
  actionButtons.get("chat-tool-close")?.addEventListener("click", () => window.CoolzhuWorkspacePanels?.home({disposeBrowser:true}));
  actionButtons.get("allowed-root-add")?.addEventListener("click", allowedRootAdd);
  actionButtons.get("clawbot-refresh")?.addEventListener("click", () => refreshClawbotWindow({ silent: false }));
  actionButtons.get("clawbot-login-refresh")?.addEventListener("click", refreshClawbotLogin);
  actionButtons.get("clawbot-login-logout")?.addEventListener("click", logoutClawbotLogin);
  actionButtons.get("clawbot-save-binding")?.addEventListener("click", saveClawbotBinding);
  actionButtons.get("clawbot-preview-command")?.addEventListener("click", previewClawbotCommand);
  clawbotRole("clawbot-diagnostic-deliver")?.addEventListener("change", (event) => {
    actionButtons.get("clawbot-apply-command").textContent = event.target.checked ? "执行并回传…" : "在本机执行";
  });
  for (const role of ["clawbot-account-id", "clawbot-peer-id"]) {
    clawbotRole(role)?.addEventListener("input", () => validateClawbotBinding(false));
  }
  actionButtons.get("clawbot-apply-command")?.addEventListener("click", applyClawbotCommandFromForm);
  actionButtons.get("clawbot-administrator-claim")?.addEventListener("click", claimClawbotAdministrator);
  actionButtons.get("clawbot-administrator-clear")?.addEventListener("click", clearClawbotAdministrator);
  for (const action of ["list", "info", "get", "write"]) {
    actionButtons.get(`clawbot-file-${action}`)?.addEventListener("click", () => runClawbotFileAction(action));
  }
  for (const action of ["refresh", "detail", "continue", "stop"]) {
    actionButtons.get(`clawbot-task-${action}`)?.addEventListener("click", () => runClawbotTaskAction(action));
  }
  document
    .querySelector('[data-role="clawbot-binding-list"]')
    ?.addEventListener("click", handleClawbotBindingListClick);
  window.addEventListener("beforeunload", stopClawbotLoginPolling);
  window.addEventListener("beforeunload", releaseVoiceResourcesOnUnload);
  initTtsVoiceSelector();
  initAudioDeviceSelectors();
  document.querySelectorAll('[data-action="audio-realtime-start"]').forEach((node) => {
    node.addEventListener("click", audioRealtimeStart);
  });
  document.querySelectorAll('[data-action="audio-realtime-stop"]').forEach((node) => {
    node.addEventListener("click", audioRealtimeStop);
  });
  document.querySelectorAll('[data-action="realtime-session-start"]').forEach((node) => {
    node.addEventListener("click", realtimeSessionStart);
  });
  document.querySelectorAll('[data-action="realtime-session-stop"]').forEach((node) => {
    node.addEventListener("click", realtimeSessionStop);
  });
  actionButtons.get("realtime-model-probe")?.addEventListener("click", realtimeModelStreamProbe);
  actionButtons.get("realtime-tts-probe")?.addEventListener("click", realtimeTtsProbe);
  actionButtons.get("open-dispatch-diagnostics")?.addEventListener("click", openDispatchDiagnostics);
  actionButtons.get("diagnostics-functional")?.addEventListener("click", runFunctionalDiagnostics);
  actionButtons.get("session-new")?.addEventListener("click", createSession);
  actionButtons.get("session-save")?.addEventListener("click", saveSelectedSession);
  actionButtons.get("session-resume")?.addEventListener("click", () => resumeSelectedSession());
  actionButtons.get("session-fork")?.addEventListener("click", () => forkSelectedSession());
  actionButtons.get("session-reset")?.addEventListener("click", resetSelectedSession);
  actionButtons.get("session-delete")?.addEventListener("click", deleteSelectedSession);
  actionButtons.get("session-avatar-toggle")?.addEventListener("click", toggleAvatarPicker);
  actionButtons.get("goal-role-bootstrap")?.addEventListener("click", bootstrapGoalRoleSessions);
  actionButtons.get("goal-role-heartbeat")?.addEventListener("click", sendGoalRoleHeartbeat);
  actionButtons.get("goal-role-assign")?.addEventListener("click", applyGoalRoleAssignments);
  actionButtons.get("fusion-team-save")?.addEventListener("click", saveFusionTeam);
  actionButtons.get("message-load-older")?.addEventListener("click", loadOlderMessages);
  actionButtons.get("message-delete-selected")?.addEventListener("click", deleteSelectedMessages);
  actionButtons.get("chat-room-new")?.addEventListener("click", () => enterChatRoom(createChatRoom));
  initChatRoomManager();
  actionButtons.get("chat-permission-save")?.addEventListener("click", saveChatRoomPermission);
  const topChatPermissions = document.querySelector(".top-chat-permissions");
  const permissionSelect = topChatPermissions?.querySelector('[data-role="chat-permission-select"]');
  topChatPermissions?.addEventListener("toggle", () => {
    updatePermissionDraft(true);
    if (topChatPermissions.open) focusPermissionEditor();
  });
  permissionSelect?.addEventListener("change", () => updatePermissionDraft());
  topChatPermissions?.querySelector('[data-role="chat-permission-close"]').addEventListener("click", () => closeTopChatPermissions({focusSummary:true}));
  topChatPermissions?.querySelector('[data-role="chat-permission-reset"]').addEventListener("click", () => {
    updatePermissionDraft(true);
    permissionSelect.focus();
  });
  topChatPermissions?.querySelector('[data-role="chat-permission-retry"]').addEventListener("click", async () => {
    await refreshFullAccessStatus();
    if (topChatPermissions.open && document.activeElement === document.body) focusPermissionEditor();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !topChatPermissions?.open || event.isComposing || event.keyCode === 229
      || event.target.closest?.("dialog[open]")) return;
    event.preventDefault();
    closeTopChatPermissions({ focusSummary: true });
  }, true);
  actionButtons.get("chat-workspace-edit")?.addEventListener("click", () => beginWorkspaceEdit('[data-role="chat-workspace-path"]'));
  actionButtons.get("overview-agent-settings")?.addEventListener("click", focusChatAgentTargets);
  initProjectActionMenus();
  const tabBar = document.querySelector('[data-role="ide-tabbar"]');
  if (tabBar) {
    tabBar.addEventListener("focusin", event => revealIdeTab(tabBar, event.target.closest(".ide-tab")));
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => revealIdeTab(tabBar)).observe(tabBar);
    }
  }
  actionButtons.get("project-refresh")?.addEventListener("click", () => loadProjectTree());
  actionButtons.get("project-save")?.addEventListener("click", () => saveActiveIdeFile());
  actionButtons.get("project-new-file")?.addEventListener("click", () => createProjectEntry("file"));
  actionButtons.get("project-new-dir")?.addEventListener("click", () => createProjectEntry("dir"));
  actionButtons.get("project-rename")?.addEventListener("click", renameSelectedProjectEntry);
  actionButtons.get("project-delete")?.addEventListener("click", deleteSelectedProjectEntry);
  actionButtons.get("project-symbol-index")?.addEventListener("click", buildProjectSymbolIndex);
  actionButtons.get("project-mode-toggle")?.addEventListener("click", () => toggleIdeViewDiffMode());
  document.querySelector('[data-role="ide-diff-right"]')?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void submitIdeDiffRightFromInput();
    }
  });

  const sessionTrigger = document.querySelector('[data-role="session-trigger"]');
  const sessionWrap = document.querySelector(".session-select-wrap");
  const setSessionListOpen = (open, { focusTrigger = false } = {}) => {
    const isOpen = Boolean(open);
    sessionWrap?.classList.toggle("open", isOpen);
    sessionTrigger?.setAttribute("aria-expanded", String(isOpen));
    if (!isOpen && focusTrigger) {
      sessionTrigger?.focus({ preventScroll: true });
    }
  };
  sessionTrigger?.addEventListener("click", () => {
    setSessionListOpen(!sessionWrap?.classList.contains("open"));
  });

  document.addEventListener("click", (event) => {
    if (topChatPermissions?.open && !topChatPermissions.contains(event.target) && !event.target.closest(".console-action-review")) {
      closeTopChatPermissions();
    }
    if (!event.target.closest(".session-select-wrap")) {
      setSessionListOpen(false);
    }
    if (!event.target.closest(".agent-dropdown-wrap")) {
      const agentDropdownWrap = document.querySelector(".agent-dropdown-wrap");
      agentDropdownWrap?.classList.remove("open");
      agentDropdownWrap?.querySelector('[data-role="agent-trigger"]')?.setAttribute("aria-expanded", "false");
    }
    if (!event.target.closest(".avatar-config-field") && !event.target.closest('[data-role="avatar-picker"]')) {
      closeAvatarPicker();
    }
  });

  document.querySelector('[data-role="session-list"]')?.addEventListener("click", async (event) => {
    const option = event.target.closest("button[data-session-id]");
    if (!option) {
      return;
    }
    activeSessionId = option.dataset.sessionId;
    const trigger = document.querySelector('[data-role="session-trigger"]');
    if (trigger) {
      trigger.textContent = option.textContent;
    }
    setSessionListOpen(false, { focusTrigger: true });
    await openSelectedSession();
  });

  document.querySelector('[data-role="chat-room-list"]')?.addEventListener("click", async (event) => {
    const option = event.target.closest("[data-room-id]");
    if (!option || activeChatAbortController) {
      return;
    }
    await enterChatRoom(() => openSelectedChatRoom(option.dataset.roomId));
  });

  document.querySelector('[data-role="chat-room-list"]')?.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const row = event.target.closest(".chat-room-row");
    if (row && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      row.querySelector(event.key === "ArrowRight" ? "[data-manage-room]" : "[data-room-id]")?.focus();
      return;
    }
    const option = event.target.closest("button[data-room-id]");
    if (!option || (event.key !== "Enter" && event.key !== " ")) {
      return;
    }
    event.preventDefault();
    option.click();
  });

  document.querySelector('[data-role="chat-room-search"]')?.addEventListener("input", (event) => {
    chatRoomSearchQuery = String(event.target.value || "").trim().toLocaleLowerCase();
    renderChatRoomList(chatRoomRegistry.rooms, activeChatRoomId);
  });

  const agentTrigger = document.querySelector('[data-role="agent-trigger"]');
  const toggleAgentDropdown = () => {
    const wrap = document.querySelector(".agent-dropdown-wrap");
    const open = wrap?.classList.toggle("open") === true;
    agentTrigger.setAttribute("aria-expanded", String(open));
  };
  agentTrigger?.addEventListener("click", toggleAgentDropdown);
  agentTrigger?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    agentTrigger.click();
  });
  document.querySelector('[data-role="agent-targets"]')?.addEventListener("change", () => {
    setAgentTargetWarning("");
    updateAgentTriggerText();
    persistAgentTargets(activeChatRoomId);
    window.CoolzhuChatExperience?.recipientTargetsChanged(getSelectedAgentIds());
  });

  // 视觉理解模型选择：设置窗口与总览共用同一 handler，选中即设为当前视觉理解会话（可随时更换）。
  const onVisionAgentChange = async (event) => {
    const select = event.target;
    const agentId = select.value;
    select.disabled = true;
    try {
      await requestJson("/api/config/vision-agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId }),
      });
      await refreshState();
    } catch (error) {
      renderVisionAgentSelect(activeOverviewVisionAgent);
      addMessage({ author: "视觉Agent", text: `切换失败：${error.message}`, kind: "thought", icon: "error-log" });
    } finally { select.disabled = false; }
  };
  document.querySelector('[data-role="settings-vision-agent"]')?.addEventListener("change", onVisionAgentChange);
  document.querySelector('[data-role="overview-vision-agent"]')?.addEventListener("change", onVisionAgentChange);

  document.querySelector('[data-role="tool-catalog"]')?.addEventListener("click", onToolCatalogClick);
  document.querySelectorAll('[data-action="tool-inventory-manage"]').forEach((node) => {
    node.addEventListener("click", onToolInventoryManage);
  });
  actionButtons.get("mcp-servers-refresh")?.addEventListener("click", () => refreshMcpServers({ silent: false }));
  document.querySelector('[data-role="mcp-server-list"]')?.addEventListener("click", onMcpServerListClick);
  actionButtons.get("mcp-call")?.addEventListener("click", runMcpCall);
  actionButtons.get("tool-dispatch-run")?.addEventListener("click", runToolSemanticDispatch);
  document.querySelector('[data-role="tool-dispatch-intent"]')?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runToolSemanticDispatch();
    }
  });
  document.querySelector('[data-role="composer-file-input"]')?.addEventListener("change", onComposerFilesSelected);
  document.querySelector('[data-role="composer-file-input"]')?.addEventListener("cancel", () => { filePickerDraft = null; });
  document.querySelector('[data-role="composer-attachments"]')?.addEventListener("click", onComposerAttachmentClick);
  document.querySelector('[data-role="composer-references"]')?.addEventListener("click", onComposerReferenceClick);
  document.querySelector('[data-role="memory-bead-list"]')?.addEventListener("click", onMemoryBeadListClick);
  document.querySelector('[data-role="memory-constellation"]')?.addEventListener("click", onMemoryBeadListClick);
  document.querySelector('[data-role="memory-window-filters"]')?.addEventListener("input", memoryWindowApplyFilters);
  document.querySelector('[data-role="memory-window-filters"]')?.addEventListener("change", memoryWindowApplyFilters);
  document.querySelector('[data-role="memory-window-mode"]')?.addEventListener("change", memoryWindowUpdateMode);
  document.querySelectorAll('[data-action="memory-job-start"]').forEach((node) => {
    node.addEventListener("click", (event) => memoryWindowStartJob(event.currentTarget));
  });
  document.querySelector('[data-action="memory-jobs-refresh"]')?.addEventListener("click", (event) => {
    memoryWindowRefreshJobs(event.currentTarget);
  });
  document.querySelector('[data-action="memory-history-refresh"]')?.addEventListener("click", (event) => {
    memoryWindowRefreshHistory(event.currentTarget);
  });
  document.querySelector('[data-action="memory-history-validate-events"]')?.addEventListener("click", (event) => {
    memoryWindowValidateEvents(event.currentTarget);
  });
  document.querySelector('[data-role="memory-history-list"]')?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-history-action]");
    if (!button) {
      return;
    }
    const cursor = button.dataset.historyCursor || "";
    if (button.dataset.historyAction === "fork") {
      void forkSelectedSession(cursor);
    } else if (button.dataset.historyAction === "rollback") {
      void rollbackSelectedSession(cursor);
    }
  });
  document.querySelector('[data-role="memory-job-list"]')?.addEventListener("click", (event) => {
    const button = event.target.closest('[data-action="memory-job-retry"]');
    if (button) {
      memoryWindowStartJob(button, true);
    }
  });
  actionButtons.get("memory-window-refresh")?.addEventListener("click", async () => {
    const button = actionButtons.get("memory-window-refresh");
    setBusy(button, true, "刷新中");
    try {
      await memoryWindowRefresh();
    } catch (error) {
      addMessage({ author: "记忆窗口", text: `刷新失败：${error.message}`, kind: "thought", icon: "error-log" });
    } finally {
      setBusy(button, false);
    }
  });
  actionButtons.get("browser-window-go")?.addEventListener("click", browserWindowNavigate);
  actionButtons.get("browser-window-reload")?.addEventListener("click", browserWindowReload);
  actionButtons.get("browser-window-back")?.addEventListener("click", browserWindowBack);
  actionButtons.get("browser-window-forward")?.addEventListener("click", browserWindowForward);
  actionButtons.get("browser-window-stop")?.addEventListener("click", browserWindowStop);
  document.querySelector('[data-role="browser-window-input"]')?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && !event.repeat) {
      event.preventDefault();
      browserWindowNavigate();
    }
  });
  actionButtons.get("terminal-window-run")?.addEventListener("click", terminalWindowRunPowerShell);
  actionButtons.get("terminal-window-clear")?.addEventListener("click", terminalWindowClear);
  actionButtons.get("terminal-window-interrupt")?.addEventListener("click", terminalWindowInterrupt);
  actionButtons.get("terminal-window-close")?.addEventListener("click", terminalWindowClose);
  // Enter 直接运行，Shift+Enter 换行；输入法组字中的回车不触发。
  const terminalCommand = document.querySelector('[data-role="terminal-command"]');
  terminalCommand?.addEventListener("input", terminalWindowUpdateControls);
  terminalCommand?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    if (event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) void terminalWindowRunPowerShell();
  });
  const terminalOutput = document.querySelector('[data-role="terminal-window-output"]');
  if (terminalOutput && typeof ResizeObserver === "function") {
    new ResizeObserver(() => terminalWindowResizeSoon()).observe(terminalOutput);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) window.clearTimeout(terminalWindowState.resizeTimer);
    else terminalWindowResizeSoon();
  });
  initCatalogNavigation();
  actionButtons.get("app-update-check")?.addEventListener("click", () => refreshAppUpdateStatus({ check: true }));
  actionButtons.get("self-update-plan-refresh")?.addEventListener("click", refreshSelfUpdatePlan);
  document.querySelector('[data-role="project-tree"]')?.addEventListener("click", onProjectTreeClick);
  document.querySelector('[data-role="project-tree"]')?.addEventListener("dblclick", onProjectTreeDblClick);
  document.querySelector('[data-role="project-tree"]')?.addEventListener("contextmenu", onProjectTreeContextMenu);
  actionButtons.get("lsp-preview-start")?.addEventListener("click", startLspPreview);
  actionButtons.get("lsp-preview-refresh")?.addEventListener("click", () => refreshLspPreviewDiagnostics());
  actionButtons.get("lsp-preview-definition")?.addEventListener("click", () => navigateLspPreview("definition"));
  actionButtons.get("lsp-preview-references")?.addEventListener("click", () => navigateLspPreview("references"));
  actionButtons.get("lsp-preview-close")?.addEventListener("click", closeLspPreview);
  document.querySelector('[data-role="project-file-preview"]')?.addEventListener("click", captureLspPreviewPosition);
  document.querySelector('[data-role="project-file-preview"]')?.addEventListener("keyup", captureLspPreviewPosition);
  document.querySelector('[data-bind="project.path"]')?.addEventListener("dblclick", beginWorkspaceEdit);
  document.querySelector('[data-role="overview-workspace-name"]')?.addEventListener("click", focusChatWorkspaceSettings);

  window.addEventListener("resize", positionAvatarPicker);
  window.addEventListener("beforeunload", (event) => {
    const hasUnsavedFile = ideState.tabs.some((tab) => tab.dirty)
      || Array.from(ideWorkspaceStates.values()).some((state) => state.tabs.some((tab) => tab.dirty));
    if (hasUnsavedFile) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sessionWrap?.classList.contains("open")) {
      event.preventDefault();
      setSessionListOpen(false, { focusTrigger: true });
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      const active = ideState.tabs.find((tab) => tab.id === ideState.activeTabId);
      if (active?.kind === "view" && active.payload?.editable) {
        event.preventDefault();
        if (document.querySelector("dialog[open]")) return;
        void saveActiveIdeFile();
      }
    }
  });
  document.addEventListener("scroll", positionAvatarPicker, true);

  const providerSelect = document.querySelector('[data-role="session-provider"]');
  providerSelect?.addEventListener("change", () => {
    updateModelOptions();
    updateCustomProviderFields();
    setSessionAvatarForm(currentAvatarPathFromForm());
  });

  const modelSelect = document.querySelector('[data-role="session-model"]');
  modelSelect?.addEventListener("change", () => {
    renderModelTypeSelect();
    updateReasoningEffortOptions();
    setSessionAvatarForm(currentAvatarPathFromForm());
  });
  document.querySelector('[data-role="session-custom-model"]')?.addEventListener("input", () => {
    renderModelTypeSelect();
    updateReasoningEffortOptions();
    setSessionAvatarForm(currentAvatarPathFromForm());
  });
  document.querySelector('[data-role="session-reasoning-effort"]')?.addEventListener("change", () => {
    renderSessionReasoningHint();
  });

  const apiSecret = document.querySelector('[data-role="session-api-secret"]');
  apiSecret?.addEventListener("input", () => {
    apiSecret.dataset.saved = "0";
  });

  refreshSystemInfo();
  refreshAudioStatus();
  refreshRealtimeSessionStatus();

  const messageInput = document.querySelector('[data-role="message-input"]');
  messageInput?.addEventListener("compositionstart", () => {
    composerComposing = true;
    closeSlashPopover();
  });
  messageInput?.addEventListener("compositionend", () => {
    composerComposing = false;
    saveComposerDraft();
    renderSlashPopover(messageInput);
  });
  messageInput?.addEventListener("input", (event) => {
    composerNotice("");
    saveComposerDraft();
    if (!composerComposing && !event.isComposing) renderSlashPopover(event.target);
  });
  messageInput?.addEventListener("paste", onComposerPaste);
  messageInput?.addEventListener("keydown", onComposerKeydown);
  messageInput?.addEventListener("focus", () => renderSlashPopover(messageInput));
  if (messageInput && typeof ResizeObserver !== "undefined") {
    const panel = messageInput.closest(".chat-window-panel");
    const recipients = panel?.querySelector(".chat-recipients");
    const composer = messageInput.closest(".composer");
    let width = 0;
    const observer = new ResizeObserver(entries => {
      const next = entries.find(entry => entry.target === messageInput)?.contentRect.width;
      if (next && width !== next) { width = next; resizeComposerInput(messageInput); }
      if (!panel || !recipients || !chatLayoutIsNarrow()) return;
      const bounds = panel.getBoundingClientRect();
      if (!bounds.height) return;
      // 附件、引用和多行草稿会改变输入区高度，抽屉始终让出收件人与停止按钮。
      const reserve = Math.ceil(bounds.bottom - recipients.getBoundingClientRect().top);
      panel.style.setProperty("--chat-composer-reserve", `${reserve}px`);
    });
    for (const node of [messageInput, composer, recipients, panel]) if (node) observer.observe(node);
  }
  messageInput?.addEventListener("blur", () => setTimeout(closeSlashPopover, 120));
  restoreComposerDraft();
  browserWindowUpdateNavigationControls();
  terminalWindowUpdateControls();

  chatMessageList()?.addEventListener("click", (event) => {
    const select = event.target.closest("[data-message-select]");
    if (!select && event.target.closest(interactiveMessageSelector())) return;
    const article = event.target.closest(".message");
    if (!article?.dataset.messageId || article.classList.contains("is-streaming")) return;
    // 拖选正文以便复制时，不改变下一条消息的引用。
    const selection = window.getSelection();
    if (!select && selection && !selection.isCollapsed && selection.containsNode(article, true)) return;
    article.classList.toggle("is-selected");
    if (article.classList.contains("is-selected")) {
      selectedMessageIds.add(article.dataset.messageId);
    } else {
      selectedMessageIds.delete(article.dataset.messageId);
    }
    updateReferenceSelection();
  });

  const initialRefresh = refreshAll();
  document
    .querySelector('[data-action="tool-audit-refresh"]')
    ?.addEventListener("click", refreshToolAudit);
  actionButtons.get("task-refresh")?.addEventListener("click", taskRefreshWindow);
  actionButtons.get("goal-create")?.addEventListener("click", taskCreateGoal);
  document.querySelector('[data-role="goal-refresh"]')?.addEventListener("click", refreshGoals);
  document.querySelector('[data-role="goal-consult-title"]')?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void taskCreateGoal();
    }
  });
  actionButtons.get("full-access-enable")?.addEventListener("click", enableFullAccessGrant);
  actionButtons.get("full-access-revoke")?.addEventListener("click", revokeFullAccessGrant);
  actionButtons.get("task-schedule-create")?.addEventListener("click", taskScheduleCreate);
  initScheduleControls();
  actionButtons.get("task-schedule-reset")?.addEventListener("click", () => resetTaskScheduleForm());
  actionButtons.get("schedule-follow-room")?.addEventListener("click", () => {
    delete scheduleField("room").dataset.manual;
    renderTaskScheduleRoomOptions();
    markScheduleEdited();
  });
  scheduleField("room")?.addEventListener("change", event => { event.target.dataset.manual = "true"; });
  scheduleField("relay-timeout")?.addEventListener("input", event => { event.target.dataset.edited = "true"; });
  const scheduleForm = document.querySelector(".task-schedule-create");
  const markScheduleEdited = () => {
    scheduleDraftEdited = true;
    showScheduleFeedback();
    updateScheduleSummary();
  };
  scheduleForm?.addEventListener("change", markScheduleEdited);
  scheduleForm?.addEventListener("input", markScheduleEdited);
  document.querySelector('[data-role="task-schedule-kind"]')?.addEventListener("change", taskScheduleSyncKindVisibility);
  document.querySelector('[data-role="task-schedule-task-kind"]')?.addEventListener("change", taskScheduleSyncTaskKindVisibility);
  actionButtons.get("task-schedule-run-due")?.addEventListener("click", taskScheduleRunDue);
  actionButtons.get("task-schedule-relay-timeout-save")?.addEventListener("click", saveRelayTimeout);
  document
    .querySelector('[data-role="task-approval-list"]')
    ?.addEventListener("click", approvalHandleTaskListClick);
  document
    .querySelector('[data-role="goal-consult-list"]')
    ?.addEventListener("click", taskHandleGoalListClick);
  document
    .querySelector('[data-role="task-schedule-list"]')
    ?.addEventListener("click", taskScheduleHandleListClick);
  taskInitializeWindow();
  initialRefresh.finally(() => {
    startToolApprovalStream();
    refreshToolAudit();
    taskRefreshWindow();
    startPetDroppedAttachmentsPolling();
  });
});

// 轮询拉取"拖到桌宠的文件"附件，加入 composer（桌宠进程移好文件后入队，前端取出）。
let petDroppedAttachmentsTimer = null;
function startPetDroppedAttachmentsPolling() {
  if (petDroppedAttachmentsTimer) {
    return;
  }
  petDroppedAttachmentsTimer = setInterval(pollPetDroppedAttachments, 3000);
}
async function pollPetDroppedAttachments() {
  const draft = activeComposerDraft;
  if (!draft?.roomId || window.CoolzhuChatExperience?.changingEnvironment) return;
  let data;
  try {
    data = await requestJson("/api/pet/pending-attachments");
  } catch {
    return; // 服务器忙/未就绪时静默跳过
  }
  const incoming = Array.isArray(data?.attachments) ? data.attachments : [];
  if (!incoming.length || composerDrafts.get(draft.key) !== draft) {
    return;
  }
  incoming.forEach((att) => {
    if (!att?.url) {
      return;
    }
    // 已是服务器附件（有 url、无 File 对象）→ 发送时会跳过上传直接用。去重按 url。
    if (draft.attachments.some((a) => a.url === att.url)) {
      return;
    }
    draft.attachments.push({
      id: `pet-drop-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      kind: att.kind || "file",
      name: att.name || "拖入文件",
      url: att.url,
      mime_type: att.mime_type || null,
      source: "pet-drop",
    });
  });
  rememberAttachmentCount(draft);
  if (draft !== activeComposerDraft) return;
  renderComposerAttachments();
  addMessage({
    author: "桌宠",
    text: `已接收 ${incoming.length} 个拖入文件，加入待发送附件。`,
    kind: "thought",
    icon: "robot-message",
  });
}

document.addEventListener("DOMContentLoaded", () => {
  visionWindowInitialize();
  diagnosticsWindowInitialize();
});

function visionWindowInitialize() {
  actionButtons.get("vision-window-refresh")?.addEventListener("click", visionWindowRefreshAll);
  actionButtons.get("vision-realtime-start")?.addEventListener("click", (event) => {
    visionWindowStartRealtime(event.currentTarget);
  });
  actionButtons.get("vision-realtime-stop")?.addEventListener("click", (event) => {
    visionWindowStopRealtime(event.currentTarget);
  });
  actionButtons.get("vision-realtime-dry-run-selected")?.addEventListener("click", (event) => {
    visionWindowRunSelectedRealtimeElementDryRun(event.currentTarget);
  });
  document.querySelector('.vision-workbench-window [data-role="vision-realtime-elements"]')?.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-vision-element-index]");
    if (trigger) {
      visionWindowSelectRealtimeElement(Number(trigger.dataset.visionElementIndex));
    }
  });
  document.querySelector('.vision-workbench-window [data-role="vision-window-evidence"]')?.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-vision-element-index]");
    if (trigger) {
      visionWindowSelectRealtimeElement(Number(trigger.dataset.visionElementIndex));
    }
  });
  actionButtons.get("vision-describe-dry-run")?.addEventListener("click", (event) => {
    visionWindowRunDryRun(event.currentTarget, "vision.describe_screen");
  });
  actionButtons.get("vision-locate-dry-run")?.addEventListener("click", (event) => {
    visionWindowRunDryRun(event.currentTarget, "vision.find_target");
  });
  actionButtons.get("vision-locate-native")?.addEventListener("click", (event) => {
    visionWindowRunNativeLocate(event.currentTarget);
  });
  actionButtons.get("vision-verify-native")?.addEventListener("click", (event) => {
    visionWindowRunNativeVerify(event.currentTarget);
  });
  groundingRenderSummary({
    backend: "未运行",
    point: "-",
    bbox: "-",
    confidence: "-",
    plan: "等待屏幕描述、目标定位或闭环操作结果……",
  });
  visionWindowRefreshAll({ silent: true });
}

async function visionWindowRefreshAll(options = {}) {
  await Promise.allSettled([
    visionWindowRefreshEvidence(options),
    visionWindowRefreshBackends(options),
  ]);
}

async function visionWindowRefreshEvidence(options = {}) {
  const button = actionButtons.get("vision-window-refresh");
  setBusy(button, true, "刷新中");
  try {
    const state = await requestJson("/api/state");
    setVisionPreview(state.latest_capture);
    const capture = state.latest_capture || {};
    visionWindowSetRoleText(
      "vision-window-evidence-status",
      capture.exists ? `已加载 ${formatFileSize(capture.bytes || 0)}` : "暂无截图",
    );
    if (state.stability?.mode) {
      setText("stability.mode", state.stability.mode);
    }
  } catch (error) {
    visionWindowSetRoleText("vision-window-evidence-status", `刷新失败：${error.message}`);
    if (!options.silent) {
      addMessage({ author: "视觉实验", text: `刷新截图证据失败：${error.message}`, kind: "thought", icon: "error-log" });
    }
  } finally {
    setBusy(button, false);
  }
}

async function visionWindowRefreshBackends(options = {}) {
  try {
    const [backends, capabilities, realtimeStatus, realtimeElements] = await Promise.all([
      requestJson("/api/vision/grounding/backends"),
      requestJson("/api/vision/tool-service/capabilities"),
      requestJson("/api/vision/realtime/status"),
      requestJson("/api/vision/realtime/elements"),
    ]);
    visionWindowRenderBackends(backends);
    visionWindowRenderCapabilities(capabilities);
    visionWindowRenderRealtimeStatus(realtimeStatus);
    visionWindowRenderRealtimeElements(realtimeElements);
  } catch (error) {
    visionWindowSetRoleText("vision-capabilities", `视觉能力加载失败：${error.message}`);
    visionWindowSetRoleText("vision-realtime-status", `实时视觉状态加载失败：${error.message}`);
    if (!options.silent) {
      addMessage({ author: "视觉实验", text: `视觉后端能力加载失败：${error.message}`, kind: "thought", icon: "error-log" });
    }
  }
}

async function visionWindowStartRealtime(button) {
  setBusy(button, true, "启动中");
  try {
    const response = await requestJson("/api/vision/realtime/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ use_latest_capture: true }),
    });
    visionWindowRenderRealtimeStatus(response);
  } catch (error) {
    visionWindowSetRoleText("vision-realtime-status", `启动失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

async function visionWindowStopRealtime(button) {
  setBusy(button, true, "停止中");
  try {
    const response = await requestJson("/api/vision/realtime/stop", { method: "POST" });
    visionWindowRenderRealtimeStatus(response);
  } catch (error) {
    visionWindowSetRoleText("vision-realtime-status", `停止失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

async function visionWindowRunDryRun(button, toolId) {
  if (!toolId) {
    return;
  }
  setBusy(button, true, "预演中");
  groundingRenderSummary({
    backend: toolId,
    point: "-",
    bbox: "-",
    confidence: "-",
    plan: "安全预演请求已发送，正在等待后端返回……",
  });
  try {
    const result = await requestJson(`/api/tools/${encodeURIComponent(toolId)}/dry-run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: defaultToolDryRunInput(toolId) }),
    });
    groundingRenderToolResult(result);
    await visionWindowRefreshEvidence({ silent: true });
  } catch (error) {
    groundingRenderSummary({
      backend: toolId,
      point: "-",
      bbox: "-",
      confidence: "-",
      plan: `安全预演失败：${error.message}`,
    });
  } finally {
    setBusy(button, false);
  }
}

async function visionWindowRunNativeLocate(button) {
  const target = visionWindowLocateTarget();
  setBusy(button, true, "定位中");
  groundingRenderSummary({
    backend: "视觉定位路由",
    point: "-",
    bbox: "-",
    confidence: "-",
    plan: `正在定位目标：${target}`,
  });
  try {
    const response = await requestJson("/api/vision/locate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: { kind: "natural", text: target },
        diagnostics: true,
        cross_verify: false,
      }),
    });
    visionLastLocate = response;
    groundingRenderLocateResponse(response);
    await visionWindowRefreshEvidence({ silent: true });
  } catch (error) {
    groundingRenderSummary({
      backend: "视觉定位路由",
      point: "-",
      bbox: "-",
      confidence: "-",
      plan: `目标定位失败：${error.message}`,
    });
  } finally {
    setBusy(button, false);
  }
}

async function visionWindowRunNativeVerify(button) {
  const point = visionLastLocate?.point;
  if (!point) {
    groundingRenderSummary({
      backend: "定位校验",
      point: "-",
      bbox: "-",
      confidence: "-",
      plan: "请先运行路由定位；当前没有可供校验的坐标点。",
    });
    return;
  }
  setBusy(button, true, "校验中");
  try {
    const response = await requestJson("/api/vision/locate/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: visionWindowLocateTarget(),
        point,
      }),
    });
    groundingRenderSummary({
      backend: "定位校验",
      point: groundingFormatPoint(point),
      bbox: groundingFormatBBox(visionLastLocate?.bbox),
      confidence: String(response.confidence ?? "-"),
      plan: `结论：${response.verdict || "-"}\n依据：${response.reasoning || "-"}\n耗时：${response.elapsed_ms ?? 0} 毫秒`,
    });
  } catch (error) {
    groundingRenderSummary({
      backend: "定位校验",
      point: groundingFormatPoint(point),
      bbox: "-",
      confidence: "-",
      plan: `校验失败：${error.message}`,
    });
  } finally {
    setBusy(button, false);
  }
}

function visionWindowLocateTarget() {
  return document.querySelector('[data-role="vision-locate-target"]')?.value?.trim() || "Windows 开始按钮";
}

function visionWindowSetRoleText(role, text) {
  const node = document.querySelector(`.vision-workbench-window [data-role="${role}"]`);
  if (node) {
    node.textContent = text;
  }
}

function visionWindowRenderBackends(response) {
  const host = document.querySelector('.vision-workbench-window [data-role="vision-backends"]');
  if (!host) {
    return;
  }
  host.replaceChildren();
  const backends = Array.isArray(response?.backends) ? response.backends : [];
  if (!backends.length) {
    const empty = document.createElement("li");
    empty.textContent = "尚未发现可用的视觉定位后端。";
    host.append(empty);
    return;
  }
  backends.forEach((backend) => {
    const item = document.createElement("li");
    item.innerHTML = `
      <strong>${escapeHtml(backend.id || "-")}</strong>
      <span>${escapeHtml(backend.status || (backend.enabled ? "就绪" : "已停用"))}</span>
      <small>${escapeHtml(backend.model || backend.version || backend.provider || "")}</small>
    `;
    host.append(item);
  });
}

function visionWindowRenderCapabilities(response) {
  const node = document.querySelector('.vision-workbench-window [data-role="vision-capabilities"]');
  if (!node) {
    return;
  }
  const capabilities = response?.capabilities || response || {};
  node.textContent = groundingCompactJson({
    "服务": response?.service || response?.name || "视觉工具服务",
    "能力": capabilities,
  });
}

function visionWindowRenderRealtimeStatus(response) {
  visionRealtimeLastStatus = { ...visionRealtimeLastStatus, ...response };
  syncVisionRealtimeEventStream();
  syncVisionRealtimeTask(visionRealtimeLastStatus);
  setWorkbenchMotionState(
    "vision",
    WORKBENCH_MOTION_STATES.vision,
    Boolean(visionRealtimeLastStatus?.loop_running),
  );
  const node = document.querySelector('.vision-workbench-window [data-role="vision-realtime-status"]');
  if (!node) {
    return;
  }
  const status = visionRealtimeLastStatus;
  node.textContent = groundingCompactJson({
    "状态": status?.status || "-",
    "活动循环": status?.active_loop || "-",
    "正在运行": Boolean(status?.loop_running),
    "已处理帧数": status?.frames_processed ?? 0,
    "帧率": status?.fps ?? "-",
    "检测后端": status?.detection_backend || "-",
    "模型": status?.detection_model || "-",
    "服务地址": status?.detection_base_url || "未配置",
    "元素数": status?.element_count ?? 0,
    "最近错误": status?.last_error || "",
    "资源切换": status?.resource_switch || {},
  });
}

function visionWindowRenderRealtimeElements(response) {
  const host = document.querySelector('.vision-workbench-window [data-role="vision-realtime-elements"]');
  const elements = Array.isArray(response?.elements) ? response.elements : [];
  visionRealtimeLastElements = elements;
  if (!elements.length) {
    visionRealtimeSelectedElement = null;
    visionRealtimeSelectedElementKey = "";
  } else if (visionRealtimeSelectedElementKey) {
    const stillSelected = elements.find((element, index) =>
      visionWindowRealtimeElementSelectionKey(element, index) === visionRealtimeSelectedElementKey
    );
    if (stillSelected) {
      visionRealtimeSelectedElement = stillSelected;
    } else {
      visionRealtimeSelectedElement = null;
      visionRealtimeSelectedElementKey = "";
    }
  }
  visionWindowRenderRealtimeOverlay(elements);
  if (!host) {
    return;
  }
  host.replaceChildren();
  if (!elements.length) {
    const empty = document.createElement("li");
    empty.textContent = "暂无实时检测元素。";
    host.append(empty);
    visionWindowSyncRealtimeSelectedElementUi();
    return;
  }
  elements.slice(0, 12).forEach((element, index) => {
    const item = document.createElement("li");
    const selectionKey = visionWindowRealtimeElementSelectionKey(element, index);
    item.className = selectionKey === visionRealtimeSelectedElementKey ? "is-selected" : "";
    const bbox = element.bbox || {};
    item.innerHTML = `
      <button class="vision-realtime-element-pick" type="button" data-vision-element-index="${index}" data-vision-element-key="${escapeHtml(selectionKey)}">
        <strong>${escapeHtml(element.kind || "未知类型")}</strong>
        <span>${escapeHtml(visionWindowRealtimeElementLabel(element))}</span>
        <small>${escapeHtml(`${element.confidence ?? "-"} @ ${bbox.x1 ?? "-"},${bbox.y1 ?? "-"},${bbox.x2 ?? "-"},${bbox.y2 ?? "-"}`)}</small>
      </button>
    `;
    host.append(item);
  });
  visionWindowSyncRealtimeSelectedElementUi();
}

function visionWindowEnsureRealtimeOverlay(host = null) {
  const preview = host || document.querySelector('.vision-workbench-window [data-role="vision-window-evidence"]');
  if (!preview) {
    return document.createElement("div");
  }
  let overlay = preview.querySelector('[data-role="vision-realtime-overlay"]');
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.className = "vision-realtime-overlay";
    overlay.dataset.role = "vision-realtime-overlay";
    overlay.setAttribute("aria-hidden", "true");
    preview.append(overlay);
  }
  return overlay;
}

function visionWindowRenderRealtimeOverlay(elements = []) {
  const overlay = visionWindowEnsureRealtimeOverlay();
  if (!overlay?.isConnected) {
    return;
  }
  overlay.replaceChildren();
  (Array.isArray(elements) ? elements : []).slice(0, 30).forEach((element, index) => {
    const box = visionWindowNormalizedBBox(element?.bbox);
    if (!box) {
      return;
    }
    const selectionKey = visionWindowRealtimeElementSelectionKey(element, index);
    const marker = document.createElement("div");
    marker.className = "vision-realtime-box";
    if (selectionKey === visionRealtimeSelectedElementKey) {
      marker.classList.add("is-selected");
    }
    marker.dataset.visionElementIndex = String(index);
    marker.dataset.visionElementKey = selectionKey;
    marker.dataset.visionElementId = element.id || "";
    marker.style.left = `${box.x1 * 100}%`;
    marker.style.top = `${box.y1 * 100}%`;
    marker.style.width = `${(box.x2 - box.x1) * 100}%`;
    marker.style.height = `${(box.y2 - box.y1) * 100}%`;
    marker.title = [element.text, element.label, element.kind, element.confidence].filter(Boolean).join(" · ");
    const label = document.createElement("span");
    label.textContent = element.text || element.label || element.kind || "元素";
    marker.append(label);
    overlay.append(marker);
  });
}

function visionWindowSelectRealtimeElement(index) {
  if (!Number.isInteger(index) || index < 0 || index >= visionRealtimeLastElements.length) {
    return;
  }
  const element = visionRealtimeLastElements[index];
  visionRealtimeSelectedElement = element;
  visionRealtimeSelectedElementKey = visionWindowRealtimeElementSelectionKey(element, index);
  const label = visionWindowRealtimeElementLabel(element);
  const targetInput = document.querySelector('[data-role="vision-locate-target"]');
  if (targetInput && label && label !== "-") {
    targetInput.value = label;
  }
  const box = visionWindowNormalizedBBox(element?.bbox);
  const confidence = element?.confidence ?? element?.score ?? "-";
  groundingRenderSummary({
    backend: "UI-DETR 实时元素",
    point: box ? visionWindowFormatNormalizedPoint((box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2) : "-",
    bbox: box ? visionWindowFormatNormalizedBBox(box) : "-",
    confidence: String(confidence),
    plan: [
      `已选择：${label}`,
      box ? `归一化边界框：${visionWindowFormatNormalizedBBox(box)}` : "未提供边界框",
      "安全动作：仅执行 computer.visual_action 预演，不进行真实操作",
    ].join("\n"),
  });
  visionWindowRenderRealtimeOverlay(visionRealtimeLastElements);
  visionWindowSyncRealtimeSelectedElementUi();
}

async function visionWindowRunSelectedRealtimeElementDryRun(button) {
  const element = visionRealtimeSelectedElement;
  const box = visionWindowNormalizedBBox(element?.bbox);
  if (!element || !box) {
    groundingRenderSummary({
      backend: "UI-DETR 实时元素",
      point: "-",
      bbox: "-",
      confidence: "-",
      plan: "请先从实时元素列表或截图覆盖框中选择一个带边界框的目标。",
    });
    return;
  }
  const label = visionWindowRealtimeElementLabel(element);
  const rawResponse = visionWindowRealtimeElementRawResponse(element, box);
  setBusy(button, true, "预演中");
  try {
    const result = await requestJson("/api/tools/computer.visual_action/dry-run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: {
          target: label,
          action: "left_click",
          raw_response: JSON.stringify(rawResponse),
          use_latest_capture: true,
          use_model: false,
          execute: false,
        },
      }),
    });
    groundingRenderToolResult(result);
  } catch (error) {
    groundingRenderSummary({
      backend: "UI-DETR 实时元素",
      point: "-",
      bbox: visionWindowFormatNormalizedBBox(box),
      confidence: String(element?.confidence ?? element?.score ?? "-"),
      plan: `所选边界框预演失败：${error.message}`,
    });
  } finally {
    setBusy(button, false);
  }
}

function visionWindowSyncRealtimeSelectedElementUi() {
  const node = document.querySelector('.vision-workbench-window [data-role="vision-realtime-selected"]');
  const button = actionButtons.get("vision-realtime-dry-run-selected");
  const hasSelection = Boolean(visionRealtimeSelectedElement && visionWindowNormalizedBBox(visionRealtimeSelectedElement?.bbox));
  if (button) {
    button.disabled = !hasSelection;
  }
  if (node) {
    node.textContent = hasSelection
      ? `已选：${visionWindowRealtimeElementLabel(visionRealtimeSelectedElement)}`
      : "未选择检测框";
  }
  document.querySelectorAll(".vision-realtime-element-pick").forEach((item) => {
    item.classList.toggle("is-selected", item.dataset.visionElementKey === visionRealtimeSelectedElementKey);
  });
}

function visionWindowRealtimeElementSelectionKey(element = {}, index = 0) {
  const bbox = element?.bbox || {};
  return [
    element.id || "",
    element.kind || "",
    element.text || "",
    element.label || "",
    bbox.x1 ?? "",
    bbox.y1 ?? "",
    bbox.x2 ?? "",
    bbox.y2 ?? "",
    index,
  ].join("|");
}

function visionWindowRealtimeElementLabel(element = {}) {
  return element.text || element.label || element.kind || element.id || "已选实时元素";
}

function visionWindowRealtimeElementRawResponse(element, box) {
  return {
    bbox: [box.x1, box.y1, box.x2, box.y2],
    confidence: Number(element?.confidence ?? element?.score ?? 0.5),
    label: element?.label || element?.kind || "元素",
    text: element?.text || "",
    id: element?.id || "",
  };
}

function visionWindowFormatNormalizedPoint(x, y) {
  return `(${x.toFixed(3)}, ${y.toFixed(3)})`;
}

function visionWindowFormatNormalizedBBox(box) {
  return `${box.x1.toFixed(3)}, ${box.y1.toFixed(3)}, ${box.x2.toFixed(3)}, ${box.y2.toFixed(3)}`;
}

function visionWindowNormalizedBBox(bbox = {}) {
  const x1 = visionWindowClampUnit(bbox.x1);
  const y1 = visionWindowClampUnit(bbox.y1);
  const x2 = visionWindowClampUnit(bbox.x2);
  const y2 = visionWindowClampUnit(bbox.y2);
  if ([x1, y1, x2, y2].some((value) => value == null)) {
    return null;
  }
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  if (right - left <= 0 || bottom - top <= 0) {
    return null;
  }
  return { x1: left, y1: top, x2: right, y2: bottom };
}

function visionWindowClampUnit(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return null;
  }
  return Math.max(0, Math.min(1, number));
}

function startVisionRealtimeEventStream() {
  if (!window.EventSource || visionRealtimeEventSource) {
    return;
  }
  const source = new EventSource("/api/vision/realtime/events");
  visionRealtimeEventSource = source;
  source.addEventListener("element-table-updated", (event) => {
    try {
      const payload = JSON.parse(event.data || "{}");
      visionWindowRenderRealtimeStatus({
        status: payload.status || "updated",
        active_loop: payload.active_loop || "element_table_ready",
        fps: payload.fps ?? "-",
        detection_backend: payload.backend,
        detection_model: payload.model,
        element_count: payload.element_count,
        resource_switch: payload.resource_switch || {},
      });
      visionWindowRenderRealtimeElements({ elements: payload.elements || [] });
    } catch (error) {
      visionWindowSetRoleText("vision-realtime-status", `事件解析失败：${error.message}`);
    }
  });
  source.onerror = () => {
    try {
      source.close();
    } catch {
      // ignore close failures
    }
    visionRealtimeEventSource = null;
    window.setTimeout(syncVisionRealtimeEventStream, 2500);
  };
}

function syncVisionRealtimeEventStream() {
  if (visionRealtimeLastStatus?.loop_running) {
    startVisionRealtimeEventStream();
  } else if (visionRealtimeEventSource) {
    visionRealtimeEventSource.close();
    visionRealtimeEventSource = null;
  }
}

function startRealtimeSessionEventStream() {
  if (!window.EventSource || realtimeSessionEventSource) {
    return;
  }
  const source = new EventSource("/api/realtime/session/events");
  realtimeSessionEventSource = source;
  [
    "session_started",
    "session_stopped",
    "audio_segment",
    "partial_transcript",
    "final_transcript",
    "vision_frame",
    "assistant_started",
    "assistant_text",
    "assistant_done",
    "action_step",
    "barge_in_decision",
    "tts_synthesis_started",
    "tts_synthesis_ready",
    "tts_synthesis_error",
    "tts_chunk",
    "tts_stream_chunk",
    "tts_audio_chunk",
    "tts_playback_started",
    "tts_playback_segment",
    "tts_playback_ended",
    "tts_playback_stopped",
  ].forEach((kind) => {
    source.addEventListener(kind, (event) => {
      handleRealtimeSessionEvent(kind, event);
    });
  });
  source.addEventListener("lagged", () => {
    scheduleRealtimeSessionEventRefresh();
  });
  source.onerror = () => {
    try {
      source.close();
    } catch {
      // ignore close failures
    }
    realtimeSessionEventSource = null;
    window.setTimeout(syncRealtimeSessionEventStream, 2500);
  };
}

function syncRealtimeSessionEventStream() {
  if (realtimeSessionRunning || audioRealtimeRunning) {
    startRealtimeSessionEventStream();
  } else if (realtimeSessionEventSource) {
    realtimeSessionEventSource.close();
    realtimeSessionEventSource = null;
  }
}

function handleRealtimeSessionEvent(kind, event) {
  const envelope = safeJsonParse(event.data || "{}") || {};
  const isLocalEvent = envelope.local === true;
  const payload = envelope.payload || {};
  realtimeSessionLastEvents.push({
    kind,
    at_ms: envelope.at_ms || Date.now(),
    session_id: envelope.session_id || null,
    payload,
  });
  while (realtimeSessionLastEvents.length > 80) {
    realtimeSessionLastEvents.shift();
  }
  if (!realtimeSessionStatus) {
    realtimeSessionStatus = {};
  }
  if (kind === "session_started") {
    realtimeSessionRunning = true;
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      running: true,
      requested_mode: payload.requested_mode || realtimeSessionStatus.requested_mode,
      active_mode: payload.active_mode || realtimeSessionStatus.active_mode,
      main_state: "listening",
    };
  } else if (kind === "session_stopped") {
    realtimeSessionRunning = false;
    audioRealtimeRunning = false;
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      running: false,
      main_state: "idle",
      audio_in_state: "off",
      vision_state: "off",
      audio_out_state: "idle",
    };
  } else if (kind === "audio_segment") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      audio_segments_received: payload.audio_segments_received ?? realtimeSessionStatus.audio_segments_received,
      audio_bytes_received: payload.audio_bytes_received ?? realtimeSessionStatus.audio_bytes_received,
      audio_payload_chunks_received: payload.audio_payload_chunks_received ?? realtimeSessionStatus.audio_payload_chunks_received,
      active_stt_transport: payload.active_stt_transport || realtimeSessionStatus.active_stt_transport,
    };
  } else if (kind === "partial_transcript" || kind === "final_transcript") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      last_partial_text: payload.text || realtimeSessionStatus.last_partial_text,
      last_partial_confidence: payload.confidence ?? realtimeSessionStatus.last_partial_confidence,
      last_partial_is_final: kind === "final_transcript",
      partial_asr_provider: payload.provider || realtimeSessionStatus.partial_asr_provider,
      barge_in_state: payload.barge_in_state || realtimeSessionStatus.barge_in_state,
      audio_out_state: payload.should_interrupt ? "cancelled" : realtimeSessionStatus.audio_out_state,
    };
  } else if (kind === "vision_frame") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      vision_state: payload.status || realtimeSessionStatus.vision_state,
      vision_element_count: payload.element_count ?? realtimeSessionStatus.vision_element_count,
      detection_backend: payload.backend || realtimeSessionStatus.detection_backend,
      detection_model: payload.model || realtimeSessionStatus.detection_model,
    };
  } else if (kind === "assistant_started") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      main_state: "reasoning",
      reasoning_state: "thinking",
      last_assistant_agent: payload.agent_name || payload.agent_id || realtimeSessionStatus.last_assistant_agent,
      last_assistant_message_id: payload.message_id || realtimeSessionStatus.last_assistant_message_id,
      last_assistant_text: "",
    };
  } else if (kind === "assistant_text") {
    const existingText = realtimeSessionStatus.last_assistant_message_id === payload.message_id
      ? String(realtimeSessionStatus.last_assistant_text || "")
      : "";
    const nextText = `${existingText}${payload.delta || ""}`;
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      main_state: "responding",
      reasoning_state: "responding",
      last_assistant_agent: payload.agent_name || payload.agent_id || realtimeSessionStatus.last_assistant_agent,
      last_assistant_message_id: payload.message_id || realtimeSessionStatus.last_assistant_message_id,
      last_assistant_text: nextText.slice(-1200),
    };
  } else if (kind === "assistant_done") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      main_state: "assistant_done",
      reasoning_state: "idle",
      last_assistant_agent: payload.agent_name || payload.agent_id || realtimeSessionStatus.last_assistant_agent,
      last_assistant_message_id: payload.message_id || realtimeSessionStatus.last_assistant_message_id,
      last_assistant_text: payload.content || realtimeSessionStatus.last_assistant_text || "",
    };
  } else if (kind === "action_step") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      main_state: "acting",
      reasoning_state: "tool_calling",
      last_action_status: payload.status || realtimeSessionStatus.last_action_status,
      last_action_tool: payload.tool_name || realtimeSessionStatus.last_action_tool,
      last_action_summary: payload.summary || realtimeSessionStatus.last_action_summary,
    };
  } else if (kind === "barge_in_decision") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      barge_in_state: payload.barge_in_state || realtimeSessionStatus.barge_in_state,
      audio_out_state: payload.should_interrupt ? "cancelled" : realtimeSessionStatus.audio_out_state,
      last_barge_in_decision: payload.decision || realtimeSessionStatus.last_barge_in_decision,
      last_barge_in_reason: payload.reason || realtimeSessionStatus.last_barge_in_reason,
    };
    handleRealtimeBargeInDecision({
      decision: payload.decision,
      barge_in_state: payload.barge_in_state,
      should_interrupt: Boolean(payload.should_interrupt),
      reason: payload.reason,
      recommended_action: payload.recommended_action,
    });
  } else if (kind === "tts_synthesis_started") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      audio_out_state: "synthesizing",
      last_tts_source: payload.source || realtimeSessionStatus.last_tts_source,
      last_tts_backend: payload.backend || realtimeSessionStatus.last_tts_backend,
      last_tts_segment_count: payload.segment_count ?? realtimeSessionStatus.last_tts_segment_count,
    };
  } else if (kind === "tts_synthesis_ready") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      audio_out_state: "ready",
      last_tts_source: payload.source || realtimeSessionStatus.last_tts_source,
      last_tts_backend: payload.backend || realtimeSessionStatus.last_tts_backend,
      last_tts_segment_count: payload.segment_count ?? realtimeSessionStatus.last_tts_segment_count,
      last_tts_duration_ms: payload.duration_ms ?? realtimeSessionStatus.last_tts_duration_ms,
    };
  } else if (kind === "tts_synthesis_error") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      audio_out_state: "error",
      last_error: payload.error || realtimeSessionStatus.last_error,
    };
  } else if (kind === "tts_chunk" || kind === "tts_stream_chunk" || kind === "tts_audio_chunk") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      audio_out_state: "speaking",
      tts_transport: "chunked_tts_stream",
      last_tts_source: payload.source || realtimeSessionStatus.last_tts_source,
      last_tts_played: payload.index ?? payload.chunk_index ?? realtimeSessionStatus.last_tts_played,
      last_tts_segment_count: payload.total ?? payload.chunk_count ?? realtimeSessionStatus.last_tts_segment_count,
    };
    enqueueRealtimeTtsChunk(payload);
  } else if (kind === "tts_playback_started" || kind === "tts_playback_segment") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      audio_out_state: "speaking",
      last_tts_source: payload.source || realtimeSessionStatus.last_tts_source,
      last_tts_played: payload.index ?? realtimeSessionStatus.last_tts_played,
      last_tts_segment_count: payload.total ?? payload.segment_count ?? realtimeSessionStatus.last_tts_segment_count,
    };
  } else if (kind === "tts_playback_ended" || kind === "tts_playback_stopped") {
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      audio_out_state: kind === "tts_playback_stopped" ? "stopped" : "idle",
      last_tts_source: payload.source || realtimeSessionStatus.last_tts_source,
      last_tts_played: payload.played ?? realtimeSessionStatus.last_tts_played,
      last_tts_segment_count: payload.total ?? payload.segment_count ?? realtimeSessionStatus.last_tts_segment_count,
    };
  }
  renderRealtimeSessionStatus(realtimeSessionStatus);
  syncRealtimeSessionTask(realtimeSessionStatus);
  if (kind === "session_stopped") syncRealtimeSessionEventStream();
  if (!isLocalEvent) {
    scheduleRealtimeSessionEventRefresh();
  }
}

function emitLocalRealtimeSessionEvent(kind, payload = {}) {
  handleRealtimeSessionEvent(kind, {
    data: JSON.stringify({
      kind,
      local: true,
      at_ms: Date.now(),
      session_id: realtimeSessionStatus?.session_id || null,
      payload,
    }),
  });
}

function scheduleRealtimeSessionEventRefresh() {
  if (realtimeSessionEventRefreshTimer) {
    return;
  }
  realtimeSessionEventRefreshTimer = window.setTimeout(async () => {
    realtimeSessionEventRefreshTimer = null;
    await refreshRealtimeSessionStatus();
  }, 350);
}

function groundingRenderLocateResponse(response) {
  const attempts = Array.isArray(response?.attempts) ? response.attempts : [];
  const attemptLines = attempts.map((attempt) => {
    const point = attempt.point ? groundingFormatPoint(attempt.point) : "-";
    const conf = attempt.confidence == null ? "-" : attempt.confidence;
    return `${attempt.backend || "-"} ${attempt.status || "-"} point=${point} confidence=${conf}${attempt.error ? ` error=${attempt.error}` : ""}`;
  });
  const planLines = [
    `status: ${response?.status || "-"}`,
    `target: ${response?.target_description || "-"}`,
    `chosen_backend: ${response?.chosen_backend || "-"}`,
    `capture: ${response?.capture_path || "-"}`,
    response?.degradation_reason ? `degradation: ${response.degradation_reason}` : "",
    ...attemptLines,
    ...(response?.notes || []),
  ].filter(Boolean);
  groundingRenderSummary({
    backend: response?.chosen_backend || response?.status || "grounding router",
    point: groundingFormatPoint(response?.point),
    bbox: groundingFormatBBox(response?.bbox),
    confidence: response?.confidence == null ? "-" : String(response.confidence),
    plan: planLines.join("\n") || groundingCompactJson(response),
  });
}

function groundingRenderToolResult(result) {
  const output = result?.output || {};
  const grounding = output.grounding || output.locate?.grounding || {};
  const actionPlan = output.action_plan || output.dispatch_plan?.action_plan || {};
  const point = grounding.point || output.point || output.locate?.point || actionPlan.point;
  const bbox = grounding.bbox || output.bbox || output.locate?.bbox || actionPlan.roi;
  const confidence = grounding.confidence ?? output.confidence ?? output.locate?.confidence ?? "-";
  const backend =
    output.chosen_backend ||
    output.source ||
    output.backend?.name ||
    output.backend?.id ||
    output.backend?.provider ||
    result?.tool_id ||
    "dry-run";
  const planLines = [
    summarizeToolDryRun(result),
    output.status ? `status: ${output.status}` : "",
    output.description ? `description: ${output.description}` : "",
    output.target ? `target: ${output.target}` : "",
    output.notes?.length ? `notes: ${output.notes.join(" / ")}` : "",
  ].filter(Boolean);
  groundingRenderSummary({
    backend,
    point: groundingFormatPoint(point),
    bbox: groundingFormatBBox(bbox),
    confidence: confidence === "-" ? "-" : String(confidence),
    plan: planLines.join("\n") || groundingCompactJson(output),
  });
}

function groundingRenderSummary(summary) {
  visionWindowSetRoleText("grounding-backend", summary.backend || "-");
  visionWindowSetRoleText("grounding-point", summary.point || "-");
  visionWindowSetRoleText("grounding-bbox", summary.bbox || "-");
  visionWindowSetRoleText("grounding-confidence", summary.confidence || "-");
  visionWindowSetRoleText("grounding-plan", summary.plan || "-");
}

function groundingFormatPoint(point) {
  if (!point) {
    return "-";
  }
  const x = point.x ?? point.left ?? point[0];
  const y = point.y ?? point.top ?? point[1];
  if (x == null || y == null) {
    return "-";
  }
  return `(${x}, ${y})`;
}

function groundingFormatBBox(bbox) {
  if (!bbox) {
    return "-";
  }
  const x = bbox.x ?? bbox.left ?? bbox[0];
  const y = bbox.y ?? bbox.top ?? bbox[1];
  const width = bbox.width ?? bbox.w ?? bbox[2];
  const height = bbox.height ?? bbox.h ?? bbox[3];
  if ([x, y, width, height].some((value) => value == null)) {
    return "-";
  }
  return `${x}, ${y}, ${width}x${height}`;
}

function groundingCompactJson(value) {
  try {
    return JSON.stringify(value || {}, null, 2).slice(0, 1200);
  } catch {
    return String(value || "");
  }
}

function diagnosticsWindowInitialize() {
  actionButtons.get("diagnostics-window-refresh")?.addEventListener("click", diagnosticsWindowRefresh);
  diagnosticsSelfcheckHost()?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-selfcheck-retry]");
    if (!button) {
      return;
    }
    setBusy(button, true, "重试中");
    try {
      await diagnosticsWindowRefresh({ silent: false });
    } finally {
      setBusy(button, false);
    }
  });
  diagnosticsWindowRefresh({ silent: true });
}

function diagnosticsSelfcheckHost() {
  return document.querySelector('[data-role="module-selfcheck"]');
}

async function diagnosticsWindowRefresh(options = {}) {
  const button = actionButtons.get("diagnostics-window-refresh");
  setBusy(button, true, "检查中");
  try {
    const data = await requestJson(`/api/diagnostics/${"health"}`);
    diagnosticsWindowRenderHealth(data);
  } catch (error) {
    diagnosticsWindowRenderHealthError(error);
    if (!options.silent) {
      addMessage({ author: "模块自检", text: `健康检查失败：${error.message}`, kind: "thought", icon: "error-log" });
    }
  } finally {
    setBusy(button, false);
  }
}

async function runFunctionalDiagnostics(event) {
  const button = event?.currentTarget || actionButtons.get("diagnostics-functional");
  const output = document.querySelector('[data-role="functional-selfcheck-output"]');
  const status = document.querySelector('[data-role="functional-selfcheck-status"]');
  setBusy(button, true, "检查中");
  if (status) status.textContent = "运行中";
  try {
    const data = await requestJson("/api/diagnostics/functional");
    const summary = data?.summary || {};
    if (status) status.textContent = `${diagnosticStatusDisplay(summary.status)} · ${summary.ok || 0}/${(data?.checks || []).length}`;
    if (output) {
      output.textContent = [
        data?.note || "",
        `状态：${diagnosticStatusDisplay(summary.status)}　正常=${summary.ok || 0}　警告=${summary.warn || 0}　异常=${summary.error || 0}`,
        "",
        ...(data?.checks || []).map((check) => `[${diagnosticStatusDisplay(check.status)}] ${check.label || check.id}：${check.detail || ""}`),
      ].join("\n");
    }
  } catch (error) {
    if (status) status.textContent = "异常";
    if (output) output.textContent = `常用功能自检失败：${error.message}`;
  } finally {
    setBusy(button, false);
  }
}

function diagnosticsWindowRenderHealth(data) {
  const summary = data?.summary || {};
  const status = summary.status || "unknown";
  const card = diagnosticsSelfcheckHost()?.querySelector(".logs-window-health-card");
  if (card) {
    card.classList.remove("is-ok", "is-warn", "is-error", "is-unknown");
    card.classList.add(`is-${status}`);
  }
  diagnosticsWindowSetRoleText("logs-window-health-status", diagnosticStatusDisplay(status));
  diagnosticsWindowSetRoleText(
    "logs-window-health-counts",
    `正常 ${summary.ok ?? 0} / 警告 ${summary.warn ?? 0} / 异常 ${summary.error ?? 0}`,
  );
  diagnosticsWindowRenderChecks(data?.checks || []);
  diagnosticsWindowRenderSuggestions(data?.suggestions || []);
  pulseWorkbenchMotionState("tasks", WORKBENCH_MOTION_STATES.tasks, 920);
}

function diagnosticsWindowRenderHealthError(error) {
  const card = diagnosticsSelfcheckHost()?.querySelector(".logs-window-health-card");
  if (card) {
    card.classList.remove("is-ok", "is-warn", "is-unknown");
    card.classList.add("is-error");
  }
  diagnosticsWindowSetRoleText("logs-window-health-status", "异常");
  diagnosticsWindowSetRoleText("logs-window-health-counts", error.message || "健康检查失败");
  diagnosticsWindowRenderChecks([]);
  diagnosticsWindowRenderSuggestions([{ priority: "high", message: error.message || "健康检查接口不可用" }]);
  pulseWorkbenchMotionState("tasks", WORKBENCH_MOTION_STATES.tasks, 920);
}

function diagnosticsWindowRenderChecks(checks) {
  const host = diagnosticsSelfcheckHost()?.querySelector('[data-role="logs-window-checks"]');
  if (!host) {
    return;
  }
  const availableChecks = Array.isArray(checks) ? checks : [];
  const checkedAt = new Date().toLocaleTimeString();
  host.querySelectorAll("[data-selfcheck-module]").forEach((row) => {
    const moduleKey = row.dataset.selfcheckModule || "";
    const keys = MODULE_SELFCHECK_HEALTH_KEYS[moduleKey] || [moduleKey];
    const match = availableChecks.find((check) =>
      keys.some((key) => String(check?.id || "").includes(key))
    );
    const status = String(match?.status || "unknown").toLowerCase();
    const icon = row.querySelector(".module-selfcheck-icon");
    if (icon) {
      icon.src = moduleSelfcheckRowIcon(status);
    }
    row.classList.remove("is-ok", "is-warn", "is-error", "is-unknown");
    row.classList.add(
      status === "warning" ? "is-warn"
        : status === "error" ? "is-error"
          : status === "ok" ? "is-ok"
            : "is-unknown",
    );
    const statusEl = row.querySelector('[data-selfcheck-field="status"]');
    if (statusEl) {
      statusEl.textContent = match ? diagnosticStatusDisplay(match.status) : "—";
    }
    const detailEl = row.querySelector('[data-selfcheck-field="detail"]');
    if (detailEl) {
      detailEl.textContent = match?.detail || "未接入健康检查";
    }
    const timeEl = row.querySelector('[data-selfcheck-field="time"]');
    if (timeEl) {
      timeEl.textContent = checkedAt;
    }
  });
}

function diagnosticsWindowRenderSuggestions(suggestions) {
  const host = diagnosticsSelfcheckHost()?.querySelector('[data-role="logs-window-suggestions"]');
  diagnosticsWindowSetRoleText("logs-window-suggestion-count", String((suggestions || []).length));
  if (!host) {
    return;
  }
  host.replaceChildren();
  const list = document.createElement("ul");
  list.className = "logs-window-list";
  (suggestions || []).slice(0, 8).forEach((suggestion) => {
    const item = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = diagnosticPriorityDisplay(suggestion.priority);
    const detail = document.createElement("small");
    detail.textContent = suggestion.message || suggestion.check_id || "";
    item.append(title, detail);
    list.append(item);
  });
  if (!list.children.length) {
    const empty = document.createElement("p");
    empty.textContent = "暂无修复建议。";
    host.append(empty);
    return;
  }
  host.append(list);
}

function diagnosticStatusDisplay(status) {
  const normalized = String(status || "unknown").toLowerCase();
  const labels = {
    ok: "正常",
    ready: "就绪",
    pass: "通过",
    passed: "通过",
    active: "活动",
    warning: "警告",
    warn: "警告",
    error: "异常",
    failed: "失败",
    disabled: "已停用",
    unknown: "未知",
  };
  return labels[normalized] || status || "未知";
}

function diagnosticPriorityDisplay(priority) {
  const normalized = String(priority || "medium").toLowerCase();
  const labels = { low: "低", medium: "中", high: "高", critical: "严重" };
  return labels[normalized] || priority || "中";
}

function diagnosticsWindowSetRoleText(role, text) {
  const node = document.querySelector(`[data-role="${role}"]`);
  if (node) {
    node.textContent = text;
  }
}

async function refreshSelfUpdatePlan() {
  const button = actionButtons.get("self-update-plan-refresh");
  setBusy(button, true, "加载中");
  try {
    const plan = await requestJson("/api/system/self-update-plan");
    const status = document.querySelector('[data-role="self-update-status"]');
    const target = document.querySelector('[data-role="self-update-plan-summary"]');
    if (status) {
      status.textContent = plan.rollback_enabled ? "回滚已就绪" : "回滚已停用";
    }
    if (target) {
      target.textContent = [
        `当前版本槽：${plan.current_slot}`,
        `上一版本槽：${plan.previous_slot}`,
        `暂存目录：${plan.staging_dir}`,
        "",
        "更新步骤：",
        ...(plan.steps || []).map((step, index) => `${index + 1}. ${step}`),
        "",
        "回滚保护条件：",
        ...(plan.rollback_guards || []).map((guard, index) => `${index + 1}. ${guard}`),
      ].join("\n");
    }
  } catch (error) {
    const target = document.querySelector('[data-role="self-update-plan-summary"]');
    if (target) {
      target.textContent = `自更新计划加载失败：${error.message}`;
    }
  } finally {
    setBusy(button, false);
  }
}

const APP_UPDATE_STATUS_LABELS = Object.freeze({
  not_checked: "尚未检查更新",
  checking: "正在检查正式发布版本…",
  up_to_date: "已是当前渠道的最新正式版本",
  update_available: "有可用更新",
  unavailable: "当前渠道无法判断是否有更新",
  check_failed: "检查更新失败",
  no_published_release: "尚无正式发布版本",
});

function officialReleasePageUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.username || url.password) {
      return null;
    }
    if (!/^\/coolzhulike\/coolzhuagent\/releases(?:\/(?:latest|tag\/[^/]+))?\/?$/.test(url.pathname)) {
      return null;
    }
    return url.href;
  } catch (_) {
    return null;
  }
}

function renderAppUpdateStatus(data = {}) {
  const setRole = (role, value) => {
    const node = document.querySelector(`[data-role="${role}"]`);
    if (node) node.textContent = value;
  };
  const channel = data.channel === "release" ? "正式发行版" : data.channel === "development" ? "开发构建" : "未知";
  const currentVersion = data.current_version || (data.channel === "development" ? "未知（开发构建）" : "未知");
  const checkedMillis = Number(data.checked_at);
  const checkedDate = data.checked_at != null && Number.isFinite(checkedMillis) && checkedMillis > 0
    ? new Date(checkedMillis)
    : null;
  const checkedAt = checkedDate && !Number.isNaN(checkedDate.getTime())
    ? checkedDate.toLocaleString("zh-CN")
    : "尚未检查";
  const state = APP_UPDATE_STATUS_LABELS[data.status] || "更新状态未知";
  const hasPublishedRelease = ["up_to_date", "update_available", "unavailable"].includes(data.status)
    && Boolean(data.latest_version);
  setRole("app-update-current-version", currentVersion);
  setRole("app-update-channel", channel);
  setRole("app-update-latest-version", hasPublishedRelease ? data.latest_version : "尚未确认");
  setRole("app-update-checked-at", checkedAt);
  setRole("app-update-state", state);
  setRole("app-update-message", data.message || "");
  const status = document.querySelector('[data-role="app-update-state"]');
  if (status) status.dataset.updateStatus = data.status || "unknown";
  const release = document.querySelector('[data-role="app-update-release"]');
  const releaseUrl = hasPublishedRelease ? officialReleasePageUrl(data.release_url) : null;
  if (release) {
    release.hidden = !releaseUrl;
    if (releaseUrl) release.href = releaseUrl;
    else release.removeAttribute("href");
  }
  const railButton = document.querySelector('.quick-rail-update[data-window-target="app-update"]');
  if (railButton) railButton.dataset.updateStatus = data.status || "unknown";
}

async function refreshAppUpdateStatus({ check = false } = {}) {
  if (appUpdateCheckInFlight) return;
  const serial = ++appUpdateRequestSerial;
  const button = actionButtons.get("app-update-check");
  const state = document.querySelector('[data-role="app-update-state"]');
  const message = document.querySelector('[data-role="app-update-message"]');
  const release = document.querySelector('[data-role="app-update-release"]');
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), check ? 18000 : 8000);
  if (check) {
    appUpdateCheckInFlight = true;
    setBusy(button, true, "检查中");
  }
  if (state) {
    state.dataset.updateStatus = "checking";
    state.textContent = check ? "正在检查正式发布版本…" : "正在读取更新状态…";
  }
  if (release) release.hidden = true;
  if (message) message.textContent = "";
  try {
    const result = await requestJson(
      check ? "/api/system/app-update/check" : "/api/system/app-update",
      { method: check ? "POST" : "GET", signal: controller.signal },
    );
    if (serial === appUpdateRequestSerial) {
      lastAppUpdateStatus = result;
      renderAppUpdateStatus(result);
    }
  } catch (error) {
    if (serial === appUpdateRequestSerial) {
      renderAppUpdateStatus({
        ...lastAppUpdateStatus,
        status: "check_failed",
        message: controller.signal.aborted
          ? "更新检查超时。请确认本地服务是否仍在运行后重试。"
          : check ? error.message : `更新状态读取失败：${error.message}`,
      });
    }
  } finally {
    window.clearTimeout(timeout);
    if (check) {
      appUpdateCheckInFlight = false;
      setBusy(button, false);
    }
  }
}

// round3-v2 授权窗：模块自检行图标按真实健康状态切换（error/warn→alert-triangle，packaging→package-crate）。
function moduleSelfcheckRowIcon(status) {
  const normalized = String(status || "").toLowerCase();
  if (normalized === "ok" || normalized === "ready" || normalized === "pass" || normalized === "passed" || normalized === "active") {
    return "./assets/icons-wuxia/shield.svg";
  }
  if (normalized === "packaging" || normalized === "package") {
    return "./assets/icons-wuxia/package-crate.svg";
  }
  return "./assets/icons-wuxia/alert-triangle.svg";
}

// round3-v2 授权窗：同步"对哪个会话授权 + 生效范围 + 风险提示"到授权配置列。
function refreshAuthorizationSelectedRoom() {
  const roomEl = document.querySelector('[data-role="authorization-selected-room"]');
  const scopeEl = document.querySelector('[data-role="authorization-scope"]');
  const riskEl = document.querySelector('[data-role="authorization-risk"]');
  const room = chatRoomRegistry.rooms?.find((item) => item.id === activeChatRoomId);
  const workspace = room?.name || "";
  const fullAccess = (document.querySelector('[data-bind="tasks.fullAccessStatus"]')?.textContent || "").trim();
  const fullOn = /开启|启用|active|granted|enabled/i.test(fullAccess) || /(^|[^a-z])on([^a-z]|$)/i.test(fullAccess);
  if (roomEl) {
    roomEl.textContent = workspace && workspace !== "—" ? workspace : "未选择会话";
  }
  if (scopeEl) {
    scopeEl.textContent = fullOn ? "完全访问" : "工作区默认权限";
  }
  if (riskEl) {
    riskEl.textContent = fullOn
      ? "当前完全访问已生效：会话可执行任意命令与文件写入，进程重启或权限到期后失效。"
      : "授权前请确认风险：完全访问允许会话执行任意命令与文件写入，进程重启或权限到期后失效。";
  }
}

// round3-v2 授权窗：9 行模块自检从真实健康检查端点映射状态与图标。
const MODULE_SELFCHECK_HEALTH_KEYS = {
  "web-console": ["web.state", "web.bind"],
  "desktop-pet": ["desktop.pet"],
  "local-model": ["llm.providers", "llm.local", "local-model"],
  "vision": ["vision.capture", "vision"],
  "tts-stt": ["audio.voice_monitor", "audio"],
  "mcp": ["mcp"],
  "plugin": ["plugin", "tools.catalog"],
  "packaging": ["packaging", "package"],
  "logs": ["logs", "config.coolzhu_toml"],
};

async function refreshModuleSelfcheckRows() {
  let checks = [];
  try {
    const data = await requestJson(`/api/diagnostics/${"health"}`);
    checks = Array.isArray(data?.checks) ? data.checks : [];
  } catch (error) {
    console.warn("module selfcheck health failed", error);
  }
  document.querySelectorAll("[data-selfcheck-module]").forEach((row) => {
    const moduleKey = row.getAttribute("data-selfcheck-module");
    const keys = MODULE_SELFCHECK_HEALTH_KEYS[moduleKey] || [moduleKey];
    const match = checks.find((check) => keys.some((key) => String(check.id || "").includes(key)));
    const status = match ? match.status : (moduleKey === "packaging" ? "packaging" : "unknown");
    const icon = row.querySelector(".module-selfcheck-icon");
    if (icon) icon.src = moduleSelfcheckRowIcon(status);
    row.classList.toggle("is-error", status === "error");
    row.classList.toggle("is-warn", status === "warn" || status === "warning");
    const statusEl = row.querySelector('[data-selfcheck-field="status"]');
    if (statusEl) statusEl.textContent = match ? (match.status || "—") : "—";
    const detailEl = row.querySelector('[data-selfcheck-field="detail"]');
    if (detailEl) detailEl.textContent = match ? (match.detail || "") : "未接入健康检查";
    const timeEl = row.querySelector('[data-selfcheck-field="time"]');
    if (timeEl) timeEl.textContent = new Date().toLocaleTimeString();
  });
}

async function refreshAllStep(label, operation) {
  try {
    await operation();
  } catch (error) {
    console.warn(`refresh step failed: ${label}`, error);
  }
}

async function refreshAll() {
  const steps = [
    ["avatars", loadAvatarManifest],
    ["state", refreshState],
    ["model capabilities", loadModelCapabilities],
    ["agents", loadAgents],
    ["sessions", loadSessions],
    ["目标角色", loadGoalRoles],
    ["chat rooms", loadChatRooms],
    ["clawbot", () => refreshClawbotWindow({ silent: true })],
    ["task schedules", refreshTaskSchedules],
    ["realtime session", refreshRealtimeSessionStatus],
    ["self update", refreshSelfUpdatePlan],
    ["module selfcheck", refreshModuleSelfcheckRows],
    ["authorization room", refreshAuthorizationSelectedRoom],
    ["project tree", loadProjectTree],
    ["memory", memoryWindowRefresh],
    ["tools", loadToolsCatalog],
    ["office scene", () => loadOfficeScene({ silent: true })],
  ];
  for (const [label, operation] of steps) {
    await refreshAllStep(label, operation);
  }
}

// 操作内容只以文本显示，焦点默认落在取消。Esc 和系统关闭均视为取消。
function confirmConsoleAction(title, description, lines, action, { destructive = false, cancelLabel = "取消", confirmName = "" } = {}) {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "console-action-review";
    if (destructive) dialog.classList.add("is-destructive");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", title);
    const heading = document.createElement("h2");
    heading.textContent = title;
    const hint = document.createElement("p");
    hint.textContent = description;
    const list = document.createElement("ul");
    for (const line of lines) {
      const item = document.createElement("li");
      item.textContent = line;
      list.append(item);
    }
    const footer = document.createElement("footer");
    for (const [text, value] of [[cancelLabel, "cancel"], [action, "accept"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.value = value;
      button.autofocus = value === "cancel";
      button.textContent = text;
      button.addEventListener("click", () => dialog.close(value));
      footer.append(button);
    }
    dialog.append(heading, hint, list, footer);
    if (confirmName) {
      const label = document.createElement("label");
      label.textContent = `工程名「${confirmName}」`;
      const input = document.createElement("input");
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      const accept = footer.querySelector('[value="accept"]');
      accept.disabled = true;
      input.addEventListener("input", event => { accept.disabled = event.isComposing || input.value !== confirmName; });
      input.addEventListener("compositionend", () => { accept.disabled = input.value !== confirmName; });
      label.append(input);
      footer.before(label);
    }
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "accept");
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

function showPanelFeedback(role, message, error = false) {
  const node = document.querySelector(`[data-role="${role}"]`);
  if (!node) return;
  node.textContent = message;
  node.hidden = !message;
  node.classList.toggle("is-error", error);
}

function clawbotRole(role) {
  return document.querySelector(`.clawbot-workbench-window [data-role="${role}"]`);
}

function setClawbotText(role, value) {
  const node = clawbotRole(role);
  if (node) {
    node.textContent = value == null || value === "" ? "—" : String(value);
  }
}

function setClawbotOutput(role, value) {
  const node = clawbotRole(role);
  if (!node) {
    return;
  }
  node.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function clawbotInputValue(role) {
  return clawbotRole(role)?.value?.trim() || "";
}

function setClawbotInputValue(role, value) {
  const node = clawbotRole(role);
  if (node) {
    node.value = value || "";
  }
}

function setClawbotChecked(role, checked) {
  const node = clawbotRole(role);
  if (node) {
    node.checked = Boolean(checked);
  }
}

function clawbotTargetsFromText(value) {
  return String(value || "")
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function clawbotStatusLabel(status) {
  const normalized = String(status || "").toLowerCase();
  if (normalized === "ready") return "就绪";
  if (normalized === "disabled") return "已停用";
  return status || "未知";
}

function clawbotLoginLabel(state) {
  const labels = {
    logged_out: "未登录",
    refresh_requested: "正在请求二维码",
    awaiting_scan: "等待扫码",
    online: "在线",
    expired: "二维码已过期",
    error: "异常",
  };
  return labels[String(state || "").toLowerCase()] || "未知";
}

function isClawbotQrLink(value) {
  return typeof value === "string"
    && /^https:\/\/liteapp\.weixin\.qq\.com\/q\//.test(value);
}

function clawbotQrUtf8Bytes(value) {
  if (typeof TextEncoder !== "undefined") {
    return Array.from(new TextEncoder().encode(String(value || "")));
  }
  return Array.from(unescape(encodeURIComponent(String(value || ""))), (ch) => ch.charCodeAt(0));
}

function clawbotQrAppendBits(bits, value, length) {
  for (let i = length - 1; i >= 0; i -= 1) {
    bits.push((value >>> i) & 1);
  }
}

function clawbotQrGfMul(left, right) {
  let product = 0;
  let a = left;
  let b = right;
  while (b > 0) {
    if ((b & 1) !== 0) {
      product ^= a;
    }
    a <<= 1;
    if ((a & 0x100) !== 0) {
      a ^= 0x11d;
    }
    b >>>= 1;
  }
  return product & 0xff;
}

function clawbotQrReedSolomonDivisor(degree) {
  const result = Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < result.length; j += 1) {
      result[j] = clawbotQrGfMul(result[j], root);
      if (j + 1 < result.length) {
        result[j] ^= result[j + 1];
      }
    }
    root = clawbotQrGfMul(root, 0x02);
  }
  return result;
}

function clawbotQrReedSolomonRemainder(data, degree) {
  const divisor = clawbotQrReedSolomonDivisor(degree);
  const result = Array(degree).fill(0);
  for (const value of data) {
    const factor = value ^ result.shift();
    result.push(0);
    for (let i = 0; i < divisor.length; i += 1) {
      result[i] ^= clawbotQrGfMul(divisor[i], factor);
    }
  }
  return result;
}

function clawbotQrFormatBits(mask) {
  const errorCorrectionLevelLow = 1;
  const data = (errorCorrectionLevelLow << 3) | (mask & 7);
  let remainder = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if (((remainder >>> i) & 1) !== 0) {
      remainder ^= 0x537 << (i - 10);
    }
  }
  return (((data << 10) | (remainder & 0x3ff)) ^ 0x5412) & 0x7fff;
}

function clawbotLiteappQrDataUrl(value) {
  if (!isClawbotQrLink(value)) {
    return "";
  }
  const version = 5;
  const size = 17 + version * 4;
  const dataCodewords = 108;
  const eccCodewords = 26;
  const maxByteLength = 106;
  const mask = 0;
  const bytes = clawbotQrUtf8Bytes(value);
  if (bytes.length > maxByteLength) {
    return "";
  }

  const bits = [];
  clawbotQrAppendBits(bits, 0x4, 4);
  clawbotQrAppendBits(bits, bytes.length, 8);
  for (const byte of bytes) {
    clawbotQrAppendBits(bits, byte, 8);
  }
  const capacityBits = dataCodewords * 8;
  clawbotQrAppendBits(bits, 0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | bits[i + j];
    }
    data.push(byte);
  }
  for (let pad = 0xec; data.length < dataCodewords; pad ^= 0xfd) {
    data.push(pad);
  }
  const codewords = data.concat(clawbotQrReedSolomonRemainder(data, eccCodewords));
  const modules = Array.from({ length: size }, () => Array(size).fill(false));
  const functionModules = Array.from({ length: size }, () => Array(size).fill(false));
  const setFunctionModule = (row, col, dark) => {
    if (row < 0 || row >= size || col < 0 || col >= size) {
      return;
    }
    modules[row][col] = Boolean(dark);
    functionModules[row][col] = true;
  };
  const drawFinder = (row, col) => {
    for (let y = -1; y <= 7; y += 1) {
      for (let x = -1; x <= 7; x += 1) {
        const yy = row + y;
        const xx = col + x;
        const inFinder = y >= 0 && y <= 6 && x >= 0 && x <= 6;
        const border = y === 0 || y === 6 || x === 0 || x === 6;
        const center = y >= 2 && y <= 4 && x >= 2 && x <= 4;
        setFunctionModule(yy, xx, inFinder && (border || center));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);
  for (let i = 8; i < size - 8; i += 1) {
    setFunctionModule(6, i, i % 2 === 0);
    setFunctionModule(i, 6, i % 2 === 0);
  }
  const alignmentCenter = 30;
  for (let y = -2; y <= 2; y += 1) {
    for (let x = -2; x <= 2; x += 1) {
      setFunctionModule(
        alignmentCenter + y,
        alignmentCenter + x,
        Math.max(Math.abs(x), Math.abs(y)) !== 1,
      );
    }
  }
  const drawFormatBits = () => {
    const format = clawbotQrFormatBits(mask);
    const bit = (index) => ((format >>> index) & 1) !== 0;
    for (let i = 0; i <= 5; i += 1) {
      setFunctionModule(i, 8, bit(i));
    }
    setFunctionModule(7, 8, bit(6));
    setFunctionModule(8, 8, bit(7));
    setFunctionModule(8, 7, bit(8));
    for (let i = 9; i < 15; i += 1) {
      setFunctionModule(8, 14 - i, bit(i));
    }
    for (let i = 0; i < 8; i += 1) {
      setFunctionModule(8, size - 1 - i, bit(i));
    }
    for (let i = 8; i < 15; i += 1) {
      setFunctionModule(size - 15 + i, 8, bit(i));
    }
    setFunctionModule(size - 8, 8, true);
  };
  drawFormatBits();

  const codewordBits = [];
  for (const byte of codewords) {
    clawbotQrAppendBits(codewordBits, byte, 8);
  }
  let bitIndex = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right -= 1;
    }
    for (let vert = 0; vert < size; vert += 1) {
      const row = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const col = right - j;
        if (!functionModules[row][col]) {
          modules[row][col] = bitIndex < codewordBits.length && codewordBits[bitIndex] === 1;
          bitIndex += 1;
        }
      }
    }
    upward = !upward;
  }
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (!functionModules[row][col] && (row + col) % 2 === 0) {
        modules[row][col] = !modules[row][col];
      }
    }
  }
  drawFormatBits();

  const quietZone = 4;
  const viewSize = size + quietZone * 2;
  const rects = [];
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (modules[row][col]) {
        rects.push(`<rect x="${col + quietZone}" y="${row + quietZone}" width="1" height="1"/>`);
      }
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects.join("")}</g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function parseClawbotCommandText(input) {
  const trimmed = String(input || "").trim();
  if (!trimmed.startsWith("/")) {
    return null;
  }
  const match = trimmed.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const name = match?.[1] || "";
  const rest = (match?.[2] || "").trim();
  switch (name) {
    case "/room":
      return rest ? { type: "select_room", room: rest } : null;
    case "/use":
      return rest ? { type: "use_session_or_model", selector: rest } : null;
    case "/target": {
      const target_agent_ids = clawbotTargetsFromText(rest);
      return target_agent_ids.length ? { type: "select_targets", target_agent_ids } : null;
    }
    case "/continue":
      return rest ? { type: "continue_task", task_id: rest } : null;
    case "/rooms":
      return { type: "list_rooms" };
    case "/sessions":
      return { type: "list_sessions" };
    case "/tasks":
      return { type: "list_tasks" };
    case "/status":
      return { type: "status" };
    case "/new":
      return rest ? { type: "use_session_or_model", selector: rest } : null;
    case "/help":
      return { type: "help" };
    default:
      return null;
  }
}

async function refreshClawbotWindow({ silent = false } = {}) {
  if (!document.querySelector(".clawbot-workbench-window")) {
    return;
  }
  try {
    const [status, commands, bindings, gatewayLogin, gatewayMetrics, sidecarHealth, sessions, rooms] = await Promise.all([
      requestJson("/api/channels/clawbot/status"),
      requestJson("/api/channels/clawbot/commands"),
      requestJson("/api/channels/clawbot/bindings"),
      requestJson("/api/channels/clawbot/gateway/login"),
      requestJson("/api/channels/clawbot/gateway/metrics"),
      requestJson("/api/channels/clawbot/sidecar/health"),
      requestJson("/api/sessions"),
      requestJson("/api/chat/rooms"),
    ]);
    let contacts = [];
    let administrator = null;
    const accountId = String(gatewayLogin?.account_id || "").trim();
    const loginOnline = String(gatewayLogin?.state || "").toLowerCase() === "online";
    if (loginOnline && accountId) {
      const accountQuery = encodeURIComponent(accountId);
      [contacts, administrator] = await Promise.all([
        requestJson(`/api/channels/clawbot/contacts?account_id=${accountQuery}`),
        requestJson(`/api/channels/clawbot/administrator?account_id=${accountQuery}`),
      ]);
      contacts = Array.isArray(contacts) ? contacts : [];
    }
    clawbotChannel = {
      ...clawbotChannel,
      status,
      commands: Array.isArray(commands) ? commands : (Array.isArray(status?.commands) ? status.commands : []),
      bindings: Array.isArray(bindings) ? bindings : [],
      gatewayLogin,
      gatewayMetrics,
      sidecarHealth,
      sessionRegistry: sessions,
      roomRegistry: rooms,
      contacts,
      administrator,
    };
    renderClawbotWindow();
    if (clawbotLoginNeedsPolling(gatewayLogin?.state)) {
      startClawbotLoginPolling();
    } else {
      stopClawbotLoginPolling();
    }
  } catch (error) {
    console.warn("clawbot refresh failed", error);
    if (!silent) {
      setClawbotOutput("clawbot-preview-output", `微信连接状态加载失败：${error.message}`);
    }
  }
}

function renderClawbotWindow() {
  const status = clawbotChannel.status || {};
  const bindingsList = Array.isArray(clawbotChannel.bindings) ? clawbotChannel.bindings : [];
  const commands = Array.isArray(clawbotChannel.commands) ? clawbotChannel.commands : [];
  const statusLabel = clawbotStatusLabel(status.status);
  setClawbotText("clawbot-status", statusLabel);
  setClawbotText("clawbot-binding-count", String(bindingsList.length));
  setClawbotText("clawbot-capabilities", (status.capabilities || []).join(", ") || "text");
  const statusCard = document.querySelector(".clawbot-status-card");
  statusCard?.classList.toggle("is-ready", String(status.status || "").toLowerCase() === "ready");
  statusCard?.classList.toggle("is-disabled", String(status.status || "").toLowerCase() === "disabled");
  renderClawbotGatewayState();
  renderClawbotSidecarState();
  renderClawbotCommands(commands);
  renderClawbotRouteOptions();
  renderClawbotAdministrator();
  renderClawbotBindings(bindingsList);
}

function clawbotLoggedInAccountId() {
  const login = clawbotChannel.gatewayLogin || {};
  return String(login.state || "").toLowerCase() === "online"
    ? String(login.account_id || "").trim()
    : "";
}

function renderClawbotAdministrator() {
  const select = clawbotRole("clawbot-administrator-select");
  const administrator = clawbotChannel.administrator;
  const contacts = Array.isArray(clawbotChannel.contacts) ? clawbotChannel.contacts : [];
  if (select) {
    const previous = select.value;
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = contacts.length ? "请选择已识别私聊联系人" : "请先与机器人私聊一次";
    select.replaceChildren(placeholder);
    contacts.forEach((contact) => {
      const option = document.createElement("option");
      option.value = contact.peer_id || "";
      option.textContent = `${contact.peer_name || "未命名联系人"} · ${contact.peer_id || "—"}`;
      select.append(option);
    });
    const preferred = administrator?.peer_id || previous;
    if (contacts.some((contact) => contact.peer_id === preferred)) {
      select.value = preferred;
    }
    select.disabled = !clawbotLoggedInAccountId() || !contacts.length;
  }
  setClawbotText(
    "clawbot-administrator-status",
    administrator
      ? `已认领：${administrator.peer_name || administrator.peer_id}`
      : (clawbotLoggedInAccountId() ? "尚未认领" : "登录后可认领"),
  );
  const claimButton = actionButtons.get("clawbot-administrator-claim");
  const clearButton = actionButtons.get("clawbot-administrator-clear");
  if (claimButton) {
    claimButton.disabled = !clawbotLoggedInAccountId() || !contacts.length;
    claimButton.textContent = administrator ? "更换 / 更新管理员" : "认领操作管理员";
  }
  if (clearButton) {
    clearButton.disabled = !administrator;
  }
}

async function claimClawbotAdministrator() {
  const button = actionButtons.get("clawbot-administrator-claim");
  const accountId = clawbotLoggedInAccountId();
  const peerId = clawbotInputValue("clawbot-administrator-select");
  if (!accountId || !peerId) {
    setClawbotOutput("clawbot-preview-output", "认领失败：请先登录，并选择一个由真实私聊识别的联系人。");
    return;
  }
  try {
    setBusy(button, true, "保存中");
    clawbotChannel.administrator = await requestJson("/api/channels/clawbot/administrator", {
      method: "PUT",
      body: JSON.stringify({ account_id: accountId, peer_id: peerId, bot_mention_aliases: [] }),
    });
    setClawbotOutput("clawbot-preview-output", `操作管理员已认领：${clawbotChannel.administrator.peer_name || peerId}`);
    await refreshClawbotWindow({ silent: true });
  } catch (error) {
    setClawbotOutput("clawbot-preview-output", `认领操作管理员失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

async function clearClawbotAdministrator() {
  const button = actionButtons.get("clawbot-administrator-clear");
  const accountId = clawbotLoggedInAccountId();
  if (!accountId || !clawbotChannel.administrator) {
    return;
  }
  if (!window.confirm("确认撤销当前微信连接账号的操作管理员？撤销后将不能继续管理私聊绑定。")) {
    return;
  }
  try {
    setBusy(button, true, "撤销中");
    await requestJson(`/api/channels/clawbot/administrator?account_id=${encodeURIComponent(accountId)}`, {
      method: "DELETE",
    });
    setClawbotOutput("clawbot-preview-output", "操作管理员认领已撤销。");
    await refreshClawbotWindow({ silent: true });
  } catch (error) {
    setClawbotOutput("clawbot-preview-output", `撤销操作管理员失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

function renderClawbotSidecarState() {
  const health = clawbotChannel.sidecarHealth || {};
  const provider = health.provider || {};
  const available = Boolean(health.available);
  const connected = !health.error && Boolean(health.sidecar_version || health.provider || health.gateway_base_url);
  const providerStatus = provider.online ? "provider 在线" : "provider 未在线";
  setClawbotText(
    "clawbot-sidecar-health",
    available ? "可用" : (connected ? "sidecar 已连接" : "sidecar 不可用"),
  );
  const detail = connected
    ? `版本 ${health.sidecar_version || "unknown"} · ${providerStatus}${provider.last_error ? ` · ${provider.last_error}` : ""}${health.last_tick_error ? ` · tick：${health.last_tick_error}` : ""}`
    : (health.error || provider.last_error || health.last_tick_error || "sidecar 不可用：未收到 sidecar 健康响应。");
  setClawbotText("clawbot-sidecar-detail", detail);
  setClawbotText(
    "clawbot-sidecar-provider",
    `provider：${provider.provider || "—"}${provider.provider_version ? ` / ${provider.provider_version}` : ""}${provider.account_id ? ` · ${provider.account_id}` : ""}`,
  );
  const card = document.querySelector(".clawbot-sidecar-card");
  card?.classList.toggle("is-online", connected);
  card?.classList.toggle("is-error", !connected);
}

function renderClawbotGatewayState() {
  const login = clawbotChannel.gatewayLogin || {};
  const metrics = clawbotChannel.gatewayMetrics || {};
  const state = String(login.state || "logged_out").toLowerCase();
  setClawbotText("clawbot-login-state", clawbotLoginLabel(state));
  setClawbotText("clawbot-inbox-completed", metrics.inbox_completed ?? 0);
  setClawbotText("clawbot-outbox-pending", metrics.outbox_pending ?? 0);
  setClawbotText("clawbot-outbox-dead-letter", metrics.outbox_dead_letter ?? 0);

  const qrImage = document.getElementById("clawbot-qr-image");
  const qrLink = document.getElementById("clawbot-qr-link");
  const qrHint = clawbotRole("clawbot-qr-hint");
  const qrData = typeof login.qr_code_data_url === "string" && login.qr_code_data_url.startsWith("data:image/")
    ? login.qr_code_data_url
    : "";
  const qrUrl = isClawbotQrLink(login.qr_code_data_url) ? login.qr_code_data_url : "";
  const generatedQrData = !qrData && qrUrl ? clawbotLiteappQrDataUrl(qrUrl) : "";
  const visibleQrData = qrData || generatedQrData;
  if (qrImage) {
    if (visibleQrData && state === "awaiting_scan") {
      qrImage.src = visibleQrData;
      qrImage.alt = generatedQrData ? "微信扫码登录二维码" : "微信连接登录二维码";
      qrImage.hidden = false;
    } else {
      qrImage.removeAttribute("src");
      qrImage.hidden = true;
    }
  }
  if (qrLink) {
    qrLink.href = qrUrl || "#";
    qrLink.hidden = true;
  }
  if (qrHint) {
    qrHint.hidden = Boolean(visibleQrData && state === "awaiting_scan");
    qrHint.textContent = state === "refresh_requested"
      ? "刷新请求已提交，等待 sidecar 上报二维码。"
      : state === "expired"
        ? "二维码已过期，请重新刷新。"
        : state === "online"
          ? `已登录${login.account_id ? `：${login.account_id}` : ""}`
          : qrUrl && state === "awaiting_scan"
            ? "二维码链接过长或生成失败，请刷新二维码后重试。"
          : state === "error"
            ? (login.last_error || "sidecar 报告登录错误。")
            : "点击刷新二维码，等待 sidecar 上报。";
  }
  setClawbotText(
    "clawbot-login-detail",
    login.last_error
      ? `最近错误：${login.last_error}`
      : `generation=${login.generation ?? 0} · 凭据仅由 sidecar 持有`,
  );
  const qrCard = document.querySelector(".clawbot-qr-card");
  qrCard?.classList.toggle("is-online", state === "online");
  qrCard?.classList.toggle("is-error", state === "error" || state === "expired");
}

function clawbotLoginNeedsPolling(state) {
  return ["refresh_requested", "awaiting_scan"].includes(String(state || "").toLowerCase());
}

function stopClawbotLoginPolling() {
  if (clawbotLoginPollTimer) {
    clearInterval(clawbotLoginPollTimer);
  }
  clawbotLoginPollTimer = null;
}

function setClawbotLoginStatusOutput(login = clawbotChannel.gatewayLogin || {}) {
  const state = String(login?.state || "").toLowerCase();
  if (state === "awaiting_scan") {
    setClawbotOutput("clawbot-preview-output", "二维码已刷新；请直接在微信连接登录卡片中用微信扫码。");
  } else if (state === "error") {
    setClawbotOutput(
      "clawbot-preview-output",
      `刷新微信连接二维码失败：${login?.last_error || "sidecar 未返回可用登录状态"}`,
    );
  } else if (state === "online") {
    setClawbotOutput(
      "clawbot-preview-output",
      `微信连接已登录${login?.account_id ? `：${login.account_id}` : ""}`,
    );
  } else {
    setClawbotOutput("clawbot-preview-output", `微信连接登录状态已更新：${clawbotLoginLabel(state)}`);
  }
}

async function pollClawbotLoginOnce() {
  if (clawbotLoginPollInFlight) {
    return;
  }
  clawbotLoginPollInFlight = true;
  try {
    clawbotChannel.gatewayLogin = await requestJson("/api/channels/clawbot/gateway/login/poll", {
      method: "POST",
      body: JSON.stringify({}),
    });
    renderClawbotGatewayState();
    if (!clawbotLoginNeedsPolling(clawbotChannel.gatewayLogin?.state)) {
      stopClawbotLoginPolling();
      setClawbotLoginStatusOutput(clawbotChannel.gatewayLogin);
      await refreshClawbotWindow({ silent: true });
    }
  } catch (error) {
    console.warn("clawbot login poll failed", error);
  } finally {
    clawbotLoginPollInFlight = false;
  }
}

function startClawbotLoginPolling() {
  if (clawbotLoginPollTimer || !clawbotLoginNeedsPolling(clawbotChannel.gatewayLogin?.state)) {
    return;
  }
  clawbotLoginPollTimer = setInterval(() => void pollClawbotLoginOnce(), 2000);
}

async function refreshClawbotLogin() {
  const button = actionButtons.get("clawbot-login-refresh");
  try {
    setBusy(button, true, "请求中");
    clawbotChannel.gatewayLogin = await requestJson("/api/channels/clawbot/gateway/login/refresh", {
      method: "POST",
      body: JSON.stringify({}),
    });
    renderClawbotGatewayState();
    const loginState = clawbotChannel.gatewayLogin?.state || "";
    if (clawbotLoginNeedsPolling(loginState)) {
      startClawbotLoginPolling();
    } else {
      stopClawbotLoginPolling();
    }
    setClawbotLoginStatusOutput(clawbotChannel.gatewayLogin);
  } catch (error) {
    setClawbotOutput("clawbot-preview-output", `刷新微信连接二维码失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

async function logoutClawbotLogin() {
  const button = actionButtons.get("clawbot-login-logout");
  try {
    setBusy(button, true, "退出中");
    clawbotChannel.gatewayLogin = await requestJson("/api/channels/clawbot/gateway/login/logout", {
      method: "POST",
      body: JSON.stringify({}),
    });
    stopClawbotLoginPolling();
    renderClawbotGatewayState();
    setClawbotOutput("clawbot-preview-output", "微信连接登录状态已清除；sidecar 应同步释放本地登录会话。 ");
  } catch (error) {
    setClawbotOutput("clawbot-preview-output", `退出微信连接登录失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

// Phase 4 W3：微信连接主控台分段视图（绑定管理 / 私聊操作 / 管理员）。
function initClawbotSegments() {
  const tabs = Array.from(document.querySelectorAll("[data-clawbot-segment-tab]"));
  if (!tabs.length) {
    return;
  }
  const panels = Array.from(document.querySelectorAll("[data-clawbot-segment]"));
  const activate = (segment) => {
    tabs.forEach((tab) => {
      tab.classList.toggle("is-active", tab.dataset.clawbotSegmentTab === segment);
    });
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.clawbotSegment !== segment;
    });
  };
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => activate(tab.dataset.clawbotSegmentTab));
  });
  activate("binding");
}

function renderClawbotCommands(commands) {
  const list = clawbotRole("clawbot-command-list");
  if (!list) {
    return;
  }
  list.replaceChildren();
  const commandCount = clawbotRole("clawbot-command-count");
  if (commandCount) {
    commandCount.textContent = `${commands.length} 条`;
  }
  if (!commands.length) {
    const empty = document.createElement("div");
    empty.className = "clawbot-empty";
    empty.textContent = "命令清单未加载。";
    list.append(empty);
    return;
  }
  commands.forEach((command) => {
    const row = document.createElement("div");
    row.className = "clawbot-command-row";
    const name = document.createElement("span");
    name.textContent = command.name || "命令";
    const desc = document.createElement("small");
    desc.textContent = command.description || "等待说明";
    row.append(name, desc);
    list.append(row);
  });
}

function replaceClawbotRouteOptions(select, entries, placeholder, previousValue, preferredId, labelFor) {
  if (!select) {
    return;
  }
  const placeholderOption = document.createElement("option");
  placeholderOption.value = "";
  placeholderOption.textContent = placeholder;
  select.replaceChildren(placeholderOption);
  entries.forEach((entry) => {
    const option = document.createElement("option");
    option.value = entry.id;
    option.textContent = labelFor(entry);
    select.append(option);
  });
  const selectedId = entries.some((entry) => entry.id === previousValue)
    ? previousValue
    : (entries.some((entry) => entry.id === preferredId) ? preferredId : "");
  select.value = selectedId;
}

function renderClawbotRouteOptions() {
  const roomRegistry = clawbotChannel.roomRegistry || chatRoomRegistry || {};
  const sessionCatalog = clawbotChannel.sessionRegistry || sessionRegistry || {};
  const rooms = Array.isArray(roomRegistry.rooms) ? roomRegistry.rooms : [];
  const sessions = Array.isArray(sessionCatalog.sessions) ? sessionCatalog.sessions.filter(s => s.backend_kind !== "retired") : [];
  const roomSelect = clawbotRole("clawbot-room-id");
  const sessionSelect = clawbotRole("clawbot-session-id");
  const previousRoom = roomSelect?.value || "";
  const previousSession = sessionSelect?.value || "";
  const preferredRoom = rooms.find((room) => room.name === "测试环境")?.id
    || roomRegistry.active_room_id
    || "";
  const preferredSession = sessions.find((session) => (session.display_name || session.name) === "GLM5.2")?.id
    || sessionCatalog.active_session_id
    || "";
  replaceClawbotRouteOptions(
    roomSelect,
    rooms,
    "请选择已配置聊天室",
    previousRoom,
    preferredRoom,
    (room) => `${room.name || "未命名聊天室"} · ${room.id}`,
  );
  replaceClawbotRouteOptions(
    sessionSelect,
    sessions,
    "请选择已配置会话",
    previousSession,
    preferredSession,
    (session) => {
      const name = session.display_name || session.name || "未命名会话";
      return `${name} · ${session.provider || "未知 Provider"} / ${session.model || "未知模型"}`;
    },
  );
}

function clawbotRoomDisplayName(roomId) {
  const rooms = clawbotChannel.roomRegistry?.rooms || chatRoomRegistry?.rooms || [];
  const room = rooms.find((candidate) => candidate.id === roomId);
  return room ? `${room.name} (${room.id})` : (roomId || "未绑定");
}

function clawbotSessionDisplayName(sessionId) {
  const sessions = clawbotChannel.sessionRegistry?.sessions || sessionRegistry?.sessions || [];
  const session = sessions.find((candidate) => candidate.id === sessionId);
  if (!session) {
    return sessionId || "未绑定";
  }
  const name = session.display_name || session.name || session.id;
  return `${name} · ${session.provider || "未知 Provider"}/${session.model || "未知模型"} (${session.id})`;
}

function renderClawbotBindings(bindingsList) {
  const list = clawbotRole("clawbot-binding-list");
  if (!list) {
    return;
  }
  list.replaceChildren();
  if (!bindingsList.length) {
    const empty = document.createElement("div");
    empty.className = "clawbot-empty";
    empty.textContent = "尚未绑定微信联系人。填写上方表单后保存即可创建。";
    list.append(empty);
    return;
  }
  // 同一联系人在历次 sidecar 登录会话下会积累不同 account_id 的旧绑定：
  // 当前登录账号的绑定排前，其余标记为「历史」并减淡，避免占据主视野。
  const activeAccount = clawbotLoggedInAccountId();
  const entries = bindingsList
    .map((binding, index) => ({ binding, index }))
    .sort((a, b) => {
      const aStale = activeAccount && a.binding.account_id !== activeAccount ? 1 : 0;
      const bStale = activeAccount && b.binding.account_id !== activeAccount ? 1 : 0;
      return aStale - bStale || a.index - b.index;
    });
  entries.forEach(({ binding, index }) => {
    const stale = Boolean(activeAccount && binding.account_id !== activeAccount);
    const card = document.createElement("article");
    card.className = "clawbot-binding-card" + (stale ? " is-stale" : "");
    const title = binding.peer_name || binding.peer_id || "未命名联系人";
    const targets = Array.isArray(binding.target_agent_ids) && binding.target_agent_ids.length
      ? binding.target_agent_ids.join(", ")
      : "默认接收者";
    card.innerHTML = `
      <div class="clawbot-binding-card-main">
        <strong>${escapeHtml(title)}</strong>
        <span>${escapeHtml(binding.account_id || "—")} / ${escapeHtml(binding.peer_id || "—")}</span>
        <small>room=${escapeHtml(clawbotRoomDisplayName(binding.chat_room_id))}</small>
        <small>session=${escapeHtml(clawbotSessionDisplayName(binding.default_session_id))}</small>
        <small>target=${escapeHtml(targets)} · workspace=${escapeHtml(binding.workspace_id || "default")}</small>
      </div>
      <div class="clawbot-binding-flags">
        <b class="${binding.allowlisted ? "is-on" : "is-off"}">${binding.allowlisted ? "Allowlist" : "Blocked"}</b>
        <b class="${binding.enabled ? "is-on" : "is-off"}">${binding.enabled ? "Enabled" : "Disabled"}</b>
        ${stale ? '<b class="is-stale-flag" title="该绑定属于旧登录会话生成的账号，当前登录账号不再使用它">历史</b>' : ""}
      </div>
    `;
    const button = document.createElement("button");
    button.className = "mini-button";
    button.type = "button";
    button.dataset.clawbotBindingIndex = String(index);
    button.textContent = "填入表单";
    card.append(button);
    list.append(card);
  });
}

function handleClawbotBindingListClick(event) {
  const trigger = event.target.closest("[data-clawbot-binding-index]");
  if (!trigger) {
    return;
  }
  const index = Number.parseInt(trigger.dataset.clawbotBindingIndex || "-1", 10);
  const binding = clawbotChannel.bindings?.[index];
  if (binding) {
    fillClawbotBindingForm(binding);
  }
}

function fillClawbotBindingForm(binding) {
  setClawbotInputValue("clawbot-account-id", binding.account_id || "");
  setClawbotInputValue("clawbot-peer-id", binding.peer_id || "");
  setClawbotInputValue("clawbot-peer-name", binding.peer_name || "");
  setClawbotInputValue("clawbot-room-id", binding.chat_room_id || "");
  setClawbotInputValue("clawbot-session-id", binding.default_session_id || "");
  setClawbotInputValue("clawbot-target-agents", (binding.target_agent_ids || []).join(", "));
  setClawbotChecked("clawbot-allowlisted", binding.allowlisted);
  setClawbotChecked("clawbot-enabled", binding.enabled);
  setClawbotInputValue("clawbot-command-account", binding.account_id || "");
  setClawbotInputValue("clawbot-command-peer", binding.peer_id || "");
  validateClawbotBinding(false);
  setClawbotOutput("clawbot-preview-output", `已载入 ${binding.peer_name || binding.peer_id} 的绑定，可修改后保存。`);
}

function currentClawbotBindingPayload() {
  return {
    account_id: clawbotInputValue("clawbot-account-id"),
    peer_id: clawbotInputValue("clawbot-peer-id"),
    peer_name: clawbotInputValue("clawbot-peer-name") || null,
    chat_room_id: clawbotInputValue("clawbot-room-id") || null,
    default_session_id: clawbotInputValue("clawbot-session-id") || null,
    target_agent_ids: clawbotTargetsFromText(clawbotInputValue("clawbot-target-agents")),
    workspace_id: activeWorkspaceKey || "default",
    last_context_token: null,
    allowlisted: Boolean(clawbotRole("clawbot-allowlisted")?.checked),
    enabled: Boolean(clawbotRole("clawbot-enabled")?.checked),
  };
}

function validateClawbotBinding(submit) {
  let firstInvalid = null;
  for (const role of ["clawbot-account-id", "clawbot-peer-id"]) {
    const field = clawbotRole(role);
    if (!field) continue;
    const invalid = !field.value.trim() && (submit || field.getAttribute("aria-invalid") === "true");
    field.setAttribute("aria-invalid", String(invalid));
    const hint = document.getElementById(field.getAttribute("aria-describedby"));
    if (hint) hint.hidden = !invalid;
    if (invalid) firstInvalid ??= field;
  }
  showPanelFeedback("clawbot-binding-feedback", firstInvalid ? "请补全账号和私聊联系人 ID" : "", Boolean(firstInvalid));
  if (submit) firstInvalid?.focus();
  return !firstInvalid;
}

async function saveClawbotBinding() {
  const button = actionButtons.get("clawbot-save-binding");
  if (!validateClawbotBinding(true)) return;
  const payload = currentClawbotBindingPayload();
  try {
    setBusy(button, true, "保存中");
    const binding = await requestJson("/api/channels/clawbot/bindings", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    clawbotChannel.lastResult = binding;
    fillClawbotBindingForm(binding);
    showPanelFeedback("clawbot-binding-feedback", `已保存 · ${payload.peer_name || payload.peer_id}`);
    setClawbotOutput("clawbot-preview-output", binding);
    await refreshClawbotWindow({ silent: true });
  } catch (error) {
    showPanelFeedback("clawbot-binding-feedback", `保存绑定失败：${error.message}`, true);
    setClawbotOutput("clawbot-preview-output", `保存绑定失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

function previewClawbotCommand() {
  const text = clawbotInputValue("clawbot-command-text");
  const command = parseClawbotCommandText(text);
  const effects = {
    select_room: "切换联系人绑定的聊天室", use_session_or_model: "更改会话或模型",
    select_targets: "更改接收会话", continue_task: "继续指定任务",
    list_rooms: "列出聊天室", list_sessions: "列出会话", list_tasks: "列出任务",
    status: "查看当前状态", help: "查看命令帮助",
  };
  const effect = effects[command?.type] || "暂不支持预览这条命令，请检查命令名称和参数";
  setClawbotOutput("clawbot-command-result", `仅预览 · 未执行，未回传\n${effect}\n${text}`);
}

async function runClawbotPrivateCommand(commandText, outputRole, button) {
  const diagnostic = outputRole === "clawbot-command-result";
  const account_id = clawbotInputValue(diagnostic ? "clawbot-command-account" : "clawbot-account-id");
  const peer_id = clawbotInputValue(diagnostic ? "clawbot-command-peer" : "clawbot-peer-id");
  const deliver = Boolean(clawbotRole(diagnostic ? "clawbot-diagnostic-deliver" : "clawbot-command-deliver")?.checked);
  const command_text = String(commandText || "").trim();
  if (!account_id || !peer_id) {
    setClawbotOutput(outputRole, "执行失败：请先从联系人绑定列表载入一个已启用且已放行的私聊联系人。");
    return null;
  }
  if (!command_text.startsWith("/")) {
    setClawbotOutput(outputRole, "执行失败：请输入以 / 开头的有效微信命令。");
    return null;
  }
  if (diagnostic || deliver) {
    const accepted = await confirmConsoleAction(deliver ? "执行命令并回传微信" : "在本机执行命令",
      deliver ? "命令将实际执行，结果会发到以下微信私聊。" : "命令可能修改绑定或任务状态。结果仅在本机显示。",
      [`微信账号 · ${account_id}`, `私聊联系人 · ${peer_id}`, command_text],
      deliver ? `执行并发送给 ${peer_id}` : "确认执行");
    if (!accepted) return null;
  }
  try {
    button.dataset.label = button.textContent.trim();
    setBusy(button, true, "执行中");
    const result = await requestJson("/api/channels/clawbot/commands/execute", {
      method: "POST",
      body: JSON.stringify({
        account_id,
        peer_id,
        command_text,
        deliver_to_wechat: deliver,
      }),
    });
    const delivery = result.delivery_queued
      ? "\n\n已加入微信发送队列。"
      : "\n\n结果仅显示在本机，未回传微信。";
    const code = result.state === "failed" ? `[${result.code || "failed"}] ` : "";
    const text = `${code}${result.message || "命令没有返回内容。"}${delivery}`;
    setClawbotOutput(outputRole, text);
    setClawbotOutput("clawbot-command-result", text);
    setClawbotOutput("clawbot-preview-output", text);
    return result;
  } catch (error) {
    const message = `命令执行失败：${error.message}`;
    setClawbotOutput(outputRole, message);
    setClawbotOutput("clawbot-command-result", message);
    return null;
  } finally {
    setBusy(button, false);
  }
}

async function runClawbotFileAction(action) {
  const path = clawbotInputValue("clawbot-file-path");
  const button = actionButtons.get(`clawbot-file-${action}`);
  let commandText = "";
  if (action === "list") {
    commandText = `/file list ${path || "."}`;
  } else if (action === "write") {
    const content = clawbotInputValue("clawbot-file-content");
    if (!path || !content) {
      setClawbotOutput("clawbot-file-result", "写入失败：相对路径与写入内容均不能为空。");
      return;
    }
    commandText = `/file write ${path}\n${content}`;
  } else {
    if (!path) {
      setClawbotOutput("clawbot-file-result", "执行失败：请输入工作区内相对路径。");
      return;
    }
    commandText = `/file ${action} ${path}`;
  }
  await runClawbotPrivateCommand(commandText, "clawbot-file-result", button);
}

async function runClawbotTaskAction(action) {
  const selector = clawbotInputValue("clawbot-task-selector");
  const button = actionButtons.get(`clawbot-task-${action}`);
  let commandText = "/tasks";
  if (action === "detail") {
    if (!selector) {
      setClawbotOutput("clawbot-task-result", "查看详情前请输入任务编号或 ID。");
      return;
    }
    commandText = `/task ${selector}`;
  } else if (action === "continue") {
    if (!selector) {
      setClawbotOutput("clawbot-task-result", "继续任务前请输入任务编号或 ID。");
      return;
    }
    commandText = `/continue ${selector}`;
  } else if (action === "stop") {
    commandText = selector ? `/stop ${selector}` : "/stop";
  }
  await runClawbotPrivateCommand(commandText, "clawbot-task-result", button);
}

async function applyClawbotCommandFromForm() {
  const button = actionButtons.get("clawbot-apply-command");
  const commandText = clawbotInputValue("clawbot-command-text");
  await runClawbotPrivateCommand(commandText, "clawbot-command-result", button);
}

// 舰桥船员 → 对应工作窗口（点击直达）：Commander→设置 / Operations→任务授权 / Memory→记忆 / Envoy→聊天室。
const OFFICE_ROBOT_WINDOW = {
  commander: "settings",
  pilot: "browser",
  operations: "tasks",
  memory: "memory",
  envoy: "chat",
  security: "tasks",
};
let bridgeVisualEffectsStarted = false;
let bridgeThreeModulePromise = null;

async function loadOfficeScene({ silent = false } = {}) {
  const scene = document.querySelector('[data-role="office-scene"]');
  if (!scene) {
    return;
  }
  ensureOfficeSceneInteractions(scene);
  try {
    const data = await requestJson("/api/office/scene");
    officeSceneState = data;
    renderOfficeScene(data);
  } catch (error) {
    if (!silent) {
      renderOfficeSceneError(error);
    }
  }
}

// 舰桥交互（事件委托一次性绑定）：船员点击 → 打开对应窗口。
function ensureOfficeSceneInteractions(scene) {
  if (!scene || scene.dataset.interactionsBound === "1") {
    return;
  }
  scene.dataset.interactionsBound = "1";
  scene.addEventListener("click", (event) => {
    const crew = event.target.closest(".bridge-crewmate");
    if (crew) {
      const target = OFFICE_ROBOT_WINDOW[crew.dataset.crewId];
      if (target) {
        document.querySelector(`[data-window-target="${target}"]`)?.click();
      }
      return;
    }
  });
}

function renderOfficeScene(scene) {
  if (!scene) {
    return;
  }
  const robotsHost = document.querySelector('[data-role="office-robots"]');
  if (robotsHost) {
    robotsHost.replaceChildren(...(scene.robots || []).map(renderBridgeCrewmate));
  }
}

function renderOfficeSceneError(error) {
  console.warn("Starship bridge scene sync failed:", error);
}

function renderBridgeCrewmate(robot) {
  const node = document.createElement("article");
  node.className = `bridge-crewmate ${officeRobotStateClass(robot?.state)}`;
  node.dataset.crewId = robot?.id || "crew";
  node.dataset.kind = robot?.kind || "astronaut";
  node.dataset.lane = robot?.lane || "middle";
  const x = Number.isFinite(Number(robot?.x)) ? Number(robot.x) : 50;
  const y = Number.isFinite(Number(robot?.y)) ? Number(robot.y) : 58;
  node.style.setProperty("--x", String(x));
  node.style.setProperty("--y", String(y));
  node.style.zIndex = String(Math.max(1, Math.round(y)));
  const avatar = avatarUrl(robot?.avatar || "assets/ui-redesign/bridge/crew-astronaut-pilot.png");
  node.innerHTML = `
    <img class="crew-avatar" src="${escapeHtml(avatar)}" alt="" />
  `;
  return node;
}

function officeRobotStateClass(state) {
  const normalized = String(state || "idle").toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `is-${normalized || "idle"}`;
}

function initializeBridgeVisualEffects() {
  if (bridgeVisualEffectsStarted) {
    return;
  }
  bridgeVisualEffectsStarted = true;
  const flightCanvas = document.querySelector('[data-role="bridge-webgl-flight-canvas"]');
  const earthCanvas = document.querySelector('[data-role="bridge-hologram-earth-canvas"]');
  if (!flightCanvas && !earthCanvas) {
    return;
  }
  const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (prefersReducedMotion) {
    document.body.classList.add("bridge-webgl-reduced-motion");
    return;
  }
  loadThreeModule()
    .then((THREE) => {
      initBridgeFlightScene(THREE, flightCanvas);
      initBridgeHologramEarthScene(THREE, earthCanvas);
    })
    .catch((error) => {
      console.warn("Bridge WebGL effects unavailable", error);
      document.body.classList.add("bridge-webgl-unavailable");
    });
}

const bridgeVisualResizeCallbacks = new Set();
let bridgeVisualResizeFrame = 0;
let bridgeVisualResizeTimer = 0;

function requestBridgeVisualEffectsResize() {
  if (!bridgeVisualResizeCallbacks.size) {
    return;
  }
  const run = () => {
    bridgeVisualResizeFrame = 0;
    bridgeVisualResizeCallbacks.forEach((resize) => resize());
  };
  if (!bridgeVisualResizeFrame) {
    bridgeVisualResizeFrame = requestAnimationFrame(run);
  }
  window.clearTimeout(bridgeVisualResizeTimer);
  bridgeVisualResizeTimer = window.setTimeout(() => {
    bridgeVisualResizeCallbacks.forEach((resize) => resize());
  }, 140);
}

function loadThreeModule() {
  if (!bridgeThreeModulePromise) {
    const url = new URL("./assets/vendor/three.module.min.js", document.baseURI).href;
    bridgeThreeModulePromise = import(url);
  }
  return bridgeThreeModulePromise;
}

function initBridgeFlightScene(THREE, canvas) {
  if (!THREE || !canvas) {
    return;
  }
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
    powerPreference: "low-power",
  });
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1200);
  camera.position.z = 18;

  const starCount = 420;
  const positions = new Float32Array(starCount * 3);
  const velocities = new Float32Array(starCount);
  for (let index = 0; index < starCount; index += 1) {
    seedBridgeStar(positions, velocities, index, true);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: 0x9be8ff,
    size: 2.15,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const spriteUrl = new URL("./assets/ui-redesign/bridge/starfield-flight-texture.png", document.baseURI).href;
  new THREE.TextureLoader().load(spriteUrl, (texture) => {
    if ("SRGBColorSpace" in THREE) {
      texture.colorSpace = THREE.SRGBColorSpace;
    }
    material.map = texture;
    material.needsUpdate = true;
  });
  const points = new THREE.Points(geometry, material);
  scene.add(points);

  let lastTime = performance.now();
  const resize = () => resizeBridgeRenderer(renderer, canvas, camera);
  observeBridgeCanvasResize(canvas, resize);
  const animate = (now) => {
    const delta = Math.min((now - lastTime) / 1000, 0.045);
    lastTime = now;
    for (let index = 0; index < starCount; index += 1) {
      const offset = index * 3;
      positions[offset + 2] += velocities[index] * delta;
      if (positions[offset + 2] > 22) {
        seedBridgeStar(positions, velocities, index, false);
      }
    }
    geometry.attributes.position.needsUpdate = true;
    points.rotation.z += delta * 0.006;
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  };
  canvas.dataset.webglReady = "1";
  requestAnimationFrame(animate);
}

function seedBridgeStar(positions, velocities, index, spreadDepth) {
  const offset = index * 3;
  const depth = spreadDepth ? -(80 + Math.random() * 900) : -(760 + Math.random() * 220);
  const spread = 26 + Math.abs(depth) * 0.072;
  positions[offset] = (Math.random() - 0.5) * spread * 2.35;
  positions[offset + 1] = (Math.random() - 0.5) * spread * 0.82;
  positions[offset + 2] = depth;
  velocities[index] = 130 + Math.random() * 165;
}

function initBridgeHologramEarthScene(THREE, canvas) {
  if (!THREE || !canvas) {
    return;
  }
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
    powerPreference: "low-power",
  });
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 20);
  camera.position.z = 3.4;

  const group = new THREE.Group();
  const globeMaterial = new THREE.MeshBasicMaterial({
    color: 0x86f7ff,
    transparent: true,
    opacity: 0.74,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const textureUrl = new URL("./assets/ui-redesign/bridge/hologram-earth-texture.png", document.baseURI).href;
  new THREE.TextureLoader().load(textureUrl, (texture) => {
    if ("SRGBColorSpace" in THREE) {
      texture.colorSpace = THREE.SRGBColorSpace;
    }
    globeMaterial.map = texture;
    globeMaterial.needsUpdate = true;
  });
  const globe = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), globeMaterial);
  const wire = new THREE.Mesh(
    new THREE.SphereGeometry(1.012, 28, 14),
    new THREE.MeshBasicMaterial({
      color: 0x9ffcff,
      transparent: true,
      opacity: 0.28,
      wireframe: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  const orbit = new THREE.Mesh(
    new THREE.TorusGeometry(1.22, 0.008, 8, 96),
    new THREE.MeshBasicMaterial({
      color: 0x75edff,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  orbit.rotation.x = Math.PI / 2.8;
  orbit.rotation.z = -0.25;
  group.add(globe, wire, orbit);
  scene.add(group);

  let lastTime = performance.now();
  const resize = () => resizeBridgeRenderer(renderer, canvas, camera);
  observeBridgeCanvasResize(canvas, resize);
  const animate = (now) => {
    const delta = Math.min((now - lastTime) / 1000, 0.045);
    lastTime = now;
    globe.rotation.y += delta * 0.24;
    wire.rotation.y += delta * 0.18;
    orbit.rotation.z += delta * 0.12;
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  };
  canvas.dataset.webglReady = "1";
  requestAnimationFrame(animate);
}

function resizeBridgeRenderer(renderer, canvas, camera) {
  const rect = canvas.getBoundingClientRect();
  const fallback = rect.width > 1 && rect.height > 1
    ? null
    : canvas.closest(".bridge-hologram-earth, .bridge-viewport, .agent-office-scene")?.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width > 1 ? rect.width : fallback?.width || 1));
  const height = Math.max(1, Math.round(rect.height > 1 ? rect.height : fallback?.height || 1));
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.6);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  canvas.dataset.webglWidth = String(width);
  canvas.dataset.webglHeight = String(height);
}

function observeBridgeCanvasResize(canvas, resize) {
  bridgeVisualResizeCallbacks.add(resize);
  resize();
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => resize());
    observer.observe(canvas);
    const host = canvas.closest(".bridge-hologram-earth, .bridge-viewport, .agent-office-scene");
    if (host) {
      observer.observe(host);
    }
  }
  window.addEventListener("resize", resize, { passive: true });
}

// ---------------------------------------------------------------------------
// REQ-TOOL-008 Phase C-7：工具审批面板
// ---------------------------------------------------------------------------

const toolApproval = {
  activeCallId: null,
  activeRecord: null,
  source: null,
  retryMs: 1500,
  retryTimer: null,
};

function normalizeApprovalScopeValue(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function approvalScopeSnapshot() {
  return {
    session_id: normalizeApprovalScopeValue(activeSessionId),
    chat_room_id: normalizeApprovalScopeValue(activeChatRoomId),
  };
}

function approvalScopeIsComplete(scope) {
  return Boolean(scope?.session_id && scope?.chat_room_id);
}

function approvalScopesEqual(left, right) {
  return normalizeApprovalScopeValue(left?.session_id) === normalizeApprovalScopeValue(right?.session_id)
    && normalizeApprovalScopeValue(left?.chat_room_id) === normalizeApprovalScopeValue(right?.chat_room_id);
}

function approvalRecordMatchesScope(record, scope) {
  return approvalScopeIsComplete(scope)
    && normalizeApprovalScopeValue(record?.session_id) === scope.session_id
    && normalizeApprovalScopeValue(record?.chat_room_id) === scope.chat_room_id;
}

function approvalRecordMatchesActiveScope(record) {
  return approvalRecordMatchesScope(record, approvalScopeSnapshot());
}

function clearStaleApprovalForActiveScope() {
  taskPendingApprovals = taskPendingApprovals.filter(approvalRecordMatchesActiveScope);
  const activeCallId = toolApproval.activeCallId;
  const activeRecordStale = Boolean(toolApproval.activeRecord)
    && !approvalRecordMatchesActiveScope(toolApproval.activeRecord);
  const activeCallStale = Boolean(activeCallId)
    && !taskPendingApprovals.some((record) => record.call_id === activeCallId);
  if (activeRecordStale || activeCallStale) {
    hideApprovalPanel();
    return;
  }
  taskRenderApprovals(taskPendingApprovals);
}

function startToolApprovalStream() {
  const panel = document.querySelector('[data-role="tool-approval-panel"]');
  if (!panel || typeof EventSource === "undefined") return;

  document
    .querySelector('[data-action="approval-approve-once"]')
    ?.addEventListener("click", () => respondToApproval("approve", "once"));
  document
    .querySelector('[data-action="approval-approve-session"]')
    ?.addEventListener("click", () => respondToApproval("approve", "session"));
  document
    .querySelector('[data-action="approval-reject"]')
    ?.addEventListener("click", () => respondToApproval("reject"));

  connectToolEventSource();
}

function connectToolEventSource() {
  if (toolApproval.source) {
    try { toolApproval.source.close(); } catch { /* ignore */ }
  }
  const source = new EventSource("/api/tools/events");
  toolApproval.source = source;

  source.addEventListener("permission-required", (event) => {
    const record = safeJsonParse(event.data);
    if (!record || !approvalRecordMatchesActiveScope(record)) return;
    renderApprovalPanel(record);
  });
  source.addEventListener("approved", (event) => {
    const payload = safeJsonParse(event.data);
    if (payload && payload.call_id === toolApproval.activeCallId) {
      hideApprovalPanel();
    }
  });
  source.addEventListener("rejected", (event) => {
    const payload = safeJsonParse(event.data);
    if (payload && payload.call_id === toolApproval.activeCallId) {
      hideApprovalPanel();
    }
  });
  source.addEventListener("todos-changed", (event) => {
    const payload = safeJsonParse(event.data);
    // 只刷新当前房间；防抖合并模型连续多次 TodoWrite 产生的事件。
    if (!payload || payload.room_id !== activeChatRoomId) return;
    scheduleTodosRefresh();
  });
  source.addEventListener("lagged", () => {
    // 发生 lagged 时服务端建议前端拉一次 /api/tools/pending 补齐
    refreshPendingApprovals();
  });
  source.onerror = () => {
    if (toolApproval.retryTimer) return;
    toolApproval.retryTimer = window.setTimeout(() => {
      toolApproval.retryTimer = null;
      connectToolEventSource();
    }, toolApproval.retryMs);
  };
}

function safeJsonParse(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

let todosRefreshTimer = null;
function scheduleTodosRefresh() {
  if (todosRefreshTimer) return;
  todosRefreshTimer = window.setTimeout(() => {
    todosRefreshTimer = null;
    window.CoolzhuChatExperience?.todosRefresh?.();
  }, 150);
}

function chatMessageList() {
  return document.querySelector('[data-role="chat-message-list"]');
}

// 流式通道异常或中止后，收口当前聊天室残留的视觉扫描标记。
function clearChatStreamingMarkers() {
  window.CoolzhuChatExperience?.finish();
  // 正常结束/中止后重读资源事实，新的隔离不能继续沿用启动时的徽记。
  void refreshAttributionAndRecovery();
  const list = chatMessageList();
  if (!list) {
    return;
  }
  list.querySelectorAll(".message.is-streaming").forEach((message) => {
    message.classList.remove("is-streaming");
  });
}

function renderChatMessageEmptyState(list = chatMessageList(), title, hint = "") {
  if (!list || list.querySelector(".message")) {
    return;
  }
  const previous = list.querySelector('[data-role="chat-message-empty-state"]');
  const start = !title && (!activeChatRoomId ? "room" : sendableTargets().length ? "member" : "model");
  // 历史增量轮询空结果时保留正在用键盘操作的按钮。
  if (start && previous?.dataset.start === start) return;
  previous?.remove();
  const empty = document.createElement("div");
  empty.className = "chat-message-empty-state";
  empty.dataset.role = "chat-message-empty-state";
  empty.setAttribute("role", "status");
  const emblem = document.createElement("span");
  emblem.setAttribute("aria-hidden", "true");
  emblem.append(wuxiaIconElement("chat"));
  const copy = document.createElement("div");
  const heading = document.createElement("strong");
  const description = document.createElement("p");
  copy.append(heading, description);
  const actions = document.createElement("div");
  actions.className = "chat-start-actions";
  const add = (label, run) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", async () => {
      if (window.CoolzhuChatExperience?.changingEnvironment || button.disabled) return;
      button.disabled = true;
      try { await run(); } finally { button.disabled = false; }
    });
    actions.append(button);
  };
  if (start) {
    empty.dataset.start = start;
    if (start === "room") {
      title = "暂无聊天室";
      hint = "新建一个聊天室，即可选择成员并开始对话。";
      add("新建聊天室", () => enterChatRoom(createChatRoom));
    } else if (start === "model") {
      title = "还没有可发送的会话";
      hint = "在模型设置中连接或启用一个会话，它的头像会出现在成员栏。";
      add("连接模型", () => openModelSettings()?.querySelector('[data-ms="name"]')?.focus());
    } else {
      title = "竹简待书";
      hint = "点成员头像选择发送对象，写好消息后按 Enter 发送。";
      add("选择成员", openChatMemberPicker);
    }
    add("打开工程文件", () => window.CoolzhuWorkspacePanels.navigate("project"));
  } else if (title === "记录加载失败" && activeChatRoomId) {
    const id = activeChatRoomId;
    add("重新加载", () => activeChatRoomId === id && enterChatRoom(() => openSelectedChatRoom(id)));
  }
  heading.textContent = title;
  description.textContent = hint;
  if (actions.childElementCount) copy.append(actions);
  empty.append(emblem, copy);
  list.append(empty);
}

function chatLayoutElements() {
  const panel = document.querySelector(".chat-workbench-window .chat-window-panel, .chat-window-panel");
  const scope = panel || document;
  return {
    panel,
    leftRail: scope.querySelector('[data-role="chat-left-rail"], .chat-left-rail'),
    rightRail: scope.querySelector('[data-role="chat-right-rail"], .chat-right-rail'),
    leftSeparator: scope.querySelector('[data-role="chat-left-rail-resizer"]'),
    rightSeparator: scope.querySelector('[data-role="chat-right-rail-resizer"]'),
  };
}

function chatLayoutActionNodes(action) {
  return Array.from(document.querySelectorAll(`[data-action="${action}"]`));
}

function bindChatLayoutAction(action, handler) {
  chatLayoutActionNodes(action).forEach((node) => {
    if (node.dataset.chatLayoutBound === "1") {
      return;
    }
    node.dataset.chatLayoutBound = "1";
    node.addEventListener("click", handler);
  });
}

function chatLayoutStorageKey(workspaceKey = activeWorkspaceKey) {
  return `${CHAT_LAYOUT_STORAGE_PREFIX}${workspaceKey || "default"}`;
}

function chatLayoutPanelState(value) {
  return CHAT_LAYOUT_PANEL_STATES.has(value) ? value : "auto";
}

function chatLayoutWidthBounds(side, elements = chatLayoutElements()) {
  const separator = side === "left" ? elements.leftSeparator : elements.rightSeparator;
  const fallback = side === "left"
    ? { min: 190, max: 360 }
    : { min: 240, max: 500 };
  const minAttribute = separator?.getAttribute("aria-valuemin");
  const maxAttribute = separator?.dataset?.widthLimit || separator?.getAttribute("aria-valuemax");
  const min = minAttribute == null || minAttribute === "" ? Number.NaN : Number(minAttribute);
  const max = maxAttribute == null || maxAttribute === "" ? Number.NaN : Number(maxAttribute);
  return {
    min: Number.isFinite(min) ? min : fallback.min,
    max: Number.isFinite(max) && max > (Number.isFinite(min) ? min : fallback.min) ? max : fallback.max,
  };
}

function normalizeChatLayoutWidth(side, value, elements = chatLayoutElements()) {
  const bounds = chatLayoutWidthBounds(side, elements);
  const fallback = CHAT_LAYOUT_DEFAULT_WIDTHS[side];
  const number = Number(value);
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, Number.isFinite(number) ? number : fallback)));
}

// 分栏时为输入区和分隔条预留空间。缩窗只限制显示宽度，放大后恢复用户选过的宽度。
function visibleChatLayoutBounds(side, elements = chatLayoutElements()) {
  const bounds = chatLayoutWidthBounds(side, elements);
  const width = elements.panel?.clientWidth;
  if (side !== "right" || !width || chatLayoutIsCompact()) return bounds;
  return { min: bounds.min, max: Math.max(bounds.min, Math.min(bounds.max, width - 456)) };
}

function readChatLayoutState(workspaceKey) {
  try {
    const parsed = JSON.parse(localStorage.getItem(chatLayoutStorageKey(workspaceKey)) || "null");
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function migrateChatLayoutGeometry(stored) {
  if (!stored || typeof stored !== "object") {
    return { state: stored, needsPersist: false };
  }
  if (stored.geometryVersion != null) {
    return { state: stored, needsPersist: false };
  }

  const migrated = { ...stored, geometryVersion: CHAT_LAYOUT_GEOMETRY_VERSION };
  if (Number(stored.leftWidth) === 280) {
    migrated.leftWidth = CHAT_LAYOUT_DEFAULT_WIDTHS.left;
  }
  if (Number(stored.rightWidth) === 470) {
    migrated.rightWidth = CHAT_LAYOUT_DEFAULT_WIDTHS.right;
  }
  return { state: migrated, needsPersist: true };
}

function persistChatLayoutState(workspaceKey = chatLayoutState.workspaceKey || activeWorkspaceKey) {
  if (!chatLayoutInitialized) {
    return;
  }
  try {
    localStorage.setItem(chatLayoutStorageKey(workspaceKey), JSON.stringify({
      version: 1,
      geometryVersion: CHAT_LAYOUT_GEOMETRY_VERSION,
      left: chatLayoutPanelState(chatLayoutState.left),
      right: chatLayoutPanelState(chatLayoutState.right),
      focus: Boolean(chatLayoutState.focus),
      leftWidth: normalizeChatLayoutWidth("left", chatLayoutState.leftWidth),
      rightWidth: normalizeChatLayoutWidth("right", chatLayoutState.rightWidth),
      memberWidth: chatLayoutState.memberWidth,
      membersCollapsed: chatLayoutState.membersCollapsed,
    }));
  } catch {
    // localStorage 不可用时仍保留本页状态。
  }
}

function restoreChatLayoutState(workspaceKey = activeWorkspaceKey, options = {}) {
  const key = workspaceKey || "default";
  const migration = migrateChatLayoutGeometry(readChatLayoutState(key));
  const stored = migration.state;
  const elements = chatLayoutElements();
  const preservedNarrowOpen = chatLayoutState.workspaceKey === key
    ? chatLayoutState.narrowOpen
    : null;
  chatLayoutState = {
    workspaceKey: key,
    left: chatLayoutPanelState(stored?.left),
    // 工具栏的开关和预览宽度不应覆盖用户对成员栏的选择。
    right: chatToolWindowId || pendingChatToolWindowRequest ? "open" : stored?.membersCollapsed ? "closed" : "auto",
    membersCollapsed: stored?.membersCollapsed === true,
    memberWidth: normalizeChatLayoutWidth("right", stored?.memberWidth ?? CHAT_MEMBERS_DEFAULT_WIDTH, elements),
    focus: stored?.focus === true,
    leftWidth: normalizeChatLayoutWidth("left", stored?.leftWidth, elements),
    // 预览宽度按会话保存；旧工作区布局仅在尚未加载该作用域时作为兜底。
    rightWidth: normalizeChatLayoutWidth("right", window.CoolzhuWorkspacePanels?.currentWidth() ?? stored?.rightWidth, elements),
    narrowOpen: preservedNarrowOpen,
  };
  applyChatLayoutState({ persist: false, preserveScroll: options.preserveScroll !== false });
  if (migration.needsPersist) {
    persistChatLayoutState(key);
  }
}

function updateActiveWorkspaceKey(nextKey, options = {}) {
  const normalized = String(nextKey || "default").trim() || "default";
  const previous = activeWorkspaceKey;
  if (previous !== normalized) parkComposerDraft();
  activeWorkspaceKey = normalized;
  if (previous !== normalized) {
    chatHistoryLoadVersion++;
    chatHistorySync?.stop();
    window.dispatchEvent(new CustomEvent("coolzhu-workspace-changed", { detail: { workspaceId: normalized } }));
  }
  if (!chatLayoutInitialized) {
    return;
  }
  if (previous === normalized && chatLayoutState.workspaceKey === normalized) {
    return;
  }
  if (chatLayoutState.workspaceKey) {
    persistChatLayoutState(chatLayoutState.workspaceKey);
  }
  restoreChatLayoutState(normalized, options);
}

function chatLayoutIsCompact() {
  return chatLayoutCompactQuery?.matches ?? window.innerWidth <= 980;
}

function chatLayoutIsNarrow() {
  return chatLayoutNarrowQuery?.matches ?? window.innerWidth <= 980;
}

function chatLayoutAutoOpen(side) {
  if (chatLayoutIsNarrow()) {
    return false;
  }
  if (side === "left") {
    return false;
  }
  if (side === "right" && chatLayoutIsCompact()) {
    return false;
  }
  return true;
}

function chatLayoutRailOpen(side) {
  if (chatLayoutState.focus) {
    return false;
  }
  const mode = chatLayoutPanelState(chatLayoutState[side]);
  if (chatLayoutIsNarrow()) {
    return mode !== "closed" && chatLayoutState.narrowOpen === side;
  }
  if (mode === "open") {
    return true;
  }
  if (mode === "closed") {
    return false;
  }
  return chatLayoutAutoOpen(side);
}

function setChatLayoutInert(node, inert) {
  if (!node) {
    return;
  }
  try {
    node.inert = inert;
  } catch {
    // 旧 WebView 仍通过 inert 属性降级。
  }
  if (inert) {
    node.setAttribute("inert", "");
  } else {
    node.removeAttribute("inert");
  }
}

function updateChatRailAccessibility(side, open, elements) {
  const rail = side === "left" ? elements.leftRail : elements.rightRail;
  const separator = side === "left" ? elements.leftSeparator : elements.rightSeparator;
  const toggles = chatLayoutActionNodes(`chat-${side}-rail-toggle`);
  const label = side === "left" ? "聊天导航侧栏" : "扩展栏";
  const separatorAvailable = open && (side === "left" ? !chatLayoutIsNarrow() : !chatLayoutIsCompact());
  const fallbackToggle = toggles.find((toggle) => !rail?.contains(toggle))
    || (side === "right" && document.querySelector('[data-role="chat-members-toggle"]')) || toggles[0];

  if (rail) {
    rail.setAttribute("aria-hidden", String(!open));
    setChatLayoutInert(rail, !open);
  }
  toggles.forEach((toggle) => {
    if (rail?.id) {
      toggle.setAttribute("aria-controls", rail.id);
    }
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", `${open ? "隐藏" : "显示"}${label}`);
    toggle.dataset.layoutState = chatLayoutPanelState(chatLayoutState[side]);
  });
  if (separator) {
    separator.setAttribute("aria-hidden", String(!separatorAvailable));
    separator.setAttribute("aria-disabled", String(!separatorAvailable));
    separator.tabIndex = separatorAvailable ? 0 : -1;
    setChatLayoutInert(separator, !separatorAvailable);
  }

  if (!open && rail?.contains(document.activeElement)) {
    fallbackToggle?.focus({ preventScroll: true });
  } else if (!open && separator === document.activeElement) {
    fallbackToggle?.focus({ preventScroll: true });
  }
}

function syncChatLayoutControlIcons(leftOpen, rightOpen, focus) {
  const iconSpecs = [
    {
      selector: '[data-role="chat-left-rail-toggle-icon"]',
      src: CHAT_LAYOUT_CONTROL_ICON_PATHS.left[leftOpen ? "close" : "open"],
      label: leftOpen ? "隐藏聊天导航侧栏" : "显示聊天导航侧栏",
    },
    {
      selector: '[data-role="chat-right-rail-toggle-icon"]',
      src: CHAT_LAYOUT_CONTROL_ICON_PATHS.right[rightOpen ? "close" : "open"],
      label: rightOpen ? "隐藏扩展栏" : "显示扩展栏",
    },
    {
      selector: '[data-role="chat-focus-layout-icon"]',
      src: CHAT_LAYOUT_CONTROL_ICON_PATHS.focus,
      label: focus ? "退出专注聊天布局" : "进入专注聊天布局",
    },
  ];
  iconSpecs.forEach(({ selector, src, label }) => {
    document.querySelectorAll(selector).forEach((icon) => {
      icon.src = src;
      icon.alt = "";
      icon.setAttribute("aria-hidden", "true");
      const button = icon.closest("button");
      if (button) {
        button.title = label;
      }
    });
  });
}

function captureChatMessageScrollAnchor() {
  const list = chatMessageList();
  if (!list || list.clientHeight <= 0) {
    return null;
  }
  const distanceFromBottom = Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight);
  const listRect = list.getBoundingClientRect();
  const message = Array.from(list.querySelectorAll(".message[data-message-id]"))
    .find((node) => node.getBoundingClientRect().bottom > listRect.top + 1);
  return {
    stickToBottom: distanceFromBottom <= 36,
    messageId: message?.dataset.messageId || null,
    messageOffset: message ? message.getBoundingClientRect().top - listRect.top : 0,
    scrollTop: list.scrollTop,
    scrollHeight: list.scrollHeight,
  };
}

function restoreChatMessageScrollAnchor(anchor) {
  const list = chatMessageList();
  if (!anchor || !list) {
    return;
  }
  if (anchor.stickToBottom) {
    list.scrollTop = list.scrollHeight;
    return;
  }
  if (anchor.messageId) {
    const message = Array.from(list.querySelectorAll(".message[data-message-id]"))
      .find((node) => node.dataset.messageId === anchor.messageId);
    if (message) {
      const currentOffset = message.getBoundingClientRect().top - list.getBoundingClientRect().top;
      list.scrollTop += currentOffset - anchor.messageOffset;
      return;
    }
  }
  const maxScrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
  list.scrollTop = Math.max(0, Math.min(maxScrollTop, anchor.scrollTop));
}

function scheduleChatMessageScrollRestore(anchor) {
  if (!anchor) {
    return;
  }
  const token = ++chatLayoutScrollRestoreToken;
  window.clearTimeout(chatLayoutScrollRestoreTimer);
  window.requestAnimationFrame(() => {
    if (token !== chatLayoutScrollRestoreToken) {
      return;
    }
    restoreChatMessageScrollAnchor(anchor);
    window.requestAnimationFrame(() => {
      if (token === chatLayoutScrollRestoreToken) {
        restoreChatMessageScrollAnchor(anchor);
      }
    });
  });
  chatLayoutScrollRestoreTimer = window.setTimeout(() => {
    if (token === chatLayoutScrollRestoreToken) {
      restoreChatMessageScrollAnchor(anchor);
    }
  }, 280);
}

function chatRailWidthKey(side) {
  return side === "right" && !chatToolWindowId && chatRightRailTab === "collaboration"
    ? "memberWidth" : `${side}Width`;
}

function applyChatLayoutState(options = {}) {
  chatLayoutState.left = "closed";
  if (chatLayoutState.narrowOpen === "left") chatLayoutState.narrowOpen = null;
  const elements = chatLayoutElements();
  if (!elements.panel) {
    return;
  }
  const anchor = options.preserveScroll === false ? null : captureChatMessageScrollAnchor();
  chatLayoutState.leftWidth = normalizeChatLayoutWidth("left", chatLayoutState.leftWidth, elements);
  chatLayoutState.rightWidth = normalizeChatLayoutWidth("right", chatLayoutState.rightWidth, elements);
  const leftOpen = chatLayoutRailOpen("left");
  const rightOpen = chatLayoutRailOpen("right");
  const narrow = chatLayoutIsNarrow();
  const compact = chatLayoutIsCompact();

  elements.panel.style.setProperty("--chat-left-width", `${chatLayoutState.leftWidth}px`);
  const rightBounds = visibleChatLayoutBounds("right", elements);
  const rightWidth = Math.min(rightBounds.max, chatLayoutState[chatRailWidthKey("right")]);
  elements.panel.style.setProperty("--chat-right-width", `${rightWidth}px`);
  const membersOpen = rightOpen && !chatToolWindowId && chatRightRailTab === "collaboration";
  document.querySelector('[data-role="chat-members-toggle"]')?.setAttribute("aria-expanded", String(membersOpen));
  const shortcuts = document.querySelector('[data-role="chat-member-shortcuts"]');
  if (shortcuts) shortcuts.hidden = membersOpen;
  elements.panel.dataset.leftCollapsed = String(!leftOpen);
  elements.panel.dataset.rightCollapsed = String(!rightOpen);
  elements.panel.dataset.leftState = chatLayoutPanelState(chatLayoutState.left);
  elements.panel.dataset.rightState = chatLayoutPanelState(chatLayoutState.right);
  elements.panel.dataset.focusMode = String(Boolean(chatLayoutState.focus));
  elements.panel.classList.toggle("is-focus-layout", Boolean(chatLayoutState.focus));
  elements.panel.classList.toggle("is-left-overlay-open", narrow && leftOpen);
  elements.panel.classList.toggle("is-right-overlay-open", compact && rightOpen);

  if (elements.leftSeparator) {
    elements.leftSeparator.setAttribute("aria-valuenow", String(chatLayoutState.leftWidth));
  }
  if (elements.rightSeparator) {
    elements.rightSeparator.setAttribute("aria-valuemax", String(rightBounds.max));
    elements.rightSeparator.setAttribute("aria-valuenow", String(rightWidth));
  }
  updateChatRailAccessibility("left", leftOpen, elements);
  updateChatRailAccessibility("right", rightOpen, elements);
  syncChatLayoutControlIcons(leftOpen, rightOpen, Boolean(chatLayoutState.focus));
  chatLayoutActionNodes("chat-focus-layout").forEach((button) => {
    button.setAttribute("aria-pressed", String(Boolean(chatLayoutState.focus)));
    button.setAttribute("aria-label", chatLayoutState.focus ? "退出专注布局" : "进入专注布局");
  });

  scheduleChatMessageScrollRestore(anchor);
  if (options.persist) {
    persistChatLayoutState();
  }
}

function toggleChatLayoutRail(side) {
  if (side !== "left" && side !== "right") {
    return;
  }
  const wasOpen = chatLayoutRailOpen(side);
  if (side === "right" && !chatLayoutIsNarrow() && !chatToolWindowId && chatRightRailTab === "collaboration") {
    chatLayoutState.membersCollapsed = wasOpen;
  }
  if (side === "right" && chatToolWindowId && wasOpen) {
    closeChatToolWindow({
      focusChat: false,
      restoreTab: true,
      restoreLayout: false,
      discardLayoutSnapshot: true,
    });
  }
  if (chatLayoutState.focus) {
    chatLayoutState.focus = false;
    chatLayoutState[side] = "open";
    chatLayoutState.narrowOpen = chatLayoutIsNarrow() ? side : null;
  } else if (chatLayoutIsNarrow()) {
    if (wasOpen) {
      chatLayoutState[side] = "closed";
      chatLayoutState.narrowOpen = null;
    } else {
      chatLayoutState[side] = "open";
      chatLayoutState.narrowOpen = side;
    }
  } else {
    chatLayoutState[side] = wasOpen ? "closed" : "open";
    chatLayoutState.narrowOpen = null;
  }
  applyChatLayoutState({ persist: true, preserveScroll: true });
}

function toggleChatFocusLayout() {
  chatLayoutState.focus = !chatLayoutState.focus;
  applyChatLayoutState({ persist: true, preserveScroll: true });
}

function toggleChatMembers() {
  if (chatToolWindowId || chatRightRailTab !== "collaboration") {
    setChatRightRailTab("collaboration", { fromUser: true });
    if (chatLayoutRailOpen("right")) {
      if (!chatLayoutIsNarrow()) chatLayoutState.membersCollapsed = false;
      applyChatLayoutState({ persist: true });
      return;
    }
  }
  toggleChatLayoutRail("right");
}

// 环境切换直接在顶栏下拉完成。
function focusChatRoomSelector() {
  window.CoolzhuChatExperience?.popup("room");
}

// 顶栏 Agent 入口直接切换当前会话环境。
function focusChatAgentTargets() {
  window.CoolzhuChatExperience?.popup("agent");
}

// 顶栏工程目录入口直接打开目录切换下拉。
function focusChatWorkspaceSettings() {
  window.CoolzhuChatExperience?.popup("workspace");
}

function chatLayoutHandleEscape(event) {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || composerComposing || event.keyCode === 229
    || document.querySelector("dialog[open], .ide-file-menu[data-open], .environment-popover")) {
    return;
  }
  const agentDropdownWrap = document.querySelector(".agent-dropdown-wrap.open");
  if (agentDropdownWrap) {
    event.preventDefault();
    agentDropdownWrap.classList.remove("open");
    const trigger = agentDropdownWrap.querySelector('[data-role="agent-trigger"]');
    trigger?.setAttribute("aria-expanded", "false");
    trigger?.focus({ preventScroll: true });
    return;
  }
  const taskChainModal = document.querySelector(".task-chain-modal");
  if (taskChainModal) {
    event.preventDefault();
    closeTaskChainModal(taskChainModal);
    return;
  }
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
    return;
  }
  if (chatToolWindowId) {
    event.preventDefault();
    closeChatToolWindow({ focusChat: true, restoreTab: true });
    return;
  }
  const elements = chatLayoutElements();
  const overlaySide = elements.panel?.classList.contains("is-left-overlay-open")
    ? "left"
    : elements.panel?.classList.contains("is-right-overlay-open") ? "right" : null;
  if (overlaySide) {
    event.preventDefault();
    if (chatLayoutIsNarrow()) {
      chatLayoutState.narrowOpen = null;
      applyChatLayoutState({ persist: false, preserveScroll: true });
    } else {
      chatLayoutState[overlaySide] = "closed";
      applyChatLayoutState({ persist: true, preserveScroll: true });
    }
    const toggle = overlaySide === "right" ? document.querySelector('[data-role="chat-members-toggle"]')
      : chatLayoutActionNodes("chat-left-rail-toggle")[0];
    toggle?.focus({ preventScroll: true });
    return;
  }
  if (chatLayoutState.focus) {
    event.preventDefault();
    chatLayoutState.focus = false;
    applyChatLayoutState({ persist: true, preserveScroll: true });
    chatLayoutActionNodes("chat-focus-layout")[0]?.focus({ preventScroll: true });
  }
}

function setChatLayoutWidth(side, value, options = {}) {
  if (side !== "left" && side !== "right") {
    return;
  }
  const key = options.tool ? "rightWidth" : chatRailWidthKey(side);
  chatLayoutState[key] = normalizeChatLayoutWidth(side, value);
  if (key === "rightWidth" && options.persist !== false) window.CoolzhuWorkspacePanels?.widthChanged(chatLayoutState.rightWidth);
  applyChatLayoutState({
    persist: options.persist !== false,
    preserveScroll: options.preserveScroll !== false,
  });
}

function resetChatLayoutWidth(side) {
  const width = chatRailWidthKey(side) === "memberWidth" ? CHAT_MEMBERS_DEFAULT_WIDTH : CHAT_LAYOUT_DEFAULT_WIDTHS[side];
  setChatLayoutWidth(side, width, { persist: true, preserveScroll: true });
}

function chatLayoutHandleSeparatorKeydown(side, event) {
  const bounds = visibleChatLayoutBounds(side);
  const current = Math.min(bounds.max, chatLayoutState[chatRailWidthKey(side)]);
  const step = CHAT_LAYOUT_KEYBOARD_STEP * (event.shiftKey ? 2 : 1);
  let next = null;
  if (event.key === "Home") {
    next = bounds.min;
  } else if (event.key === "End") {
    next = bounds.max;
  } else if (event.key === "ArrowLeft") {
    next = current + (side === "left" ? -step : step);
  } else if (event.key === "ArrowRight") {
    next = current + (side === "left" ? step : -step);
  }
  if (next == null) {
    return;
  }
  event.preventDefault();
  setChatLayoutWidth(side, Math.min(next, bounds.max), { persist: true, preserveScroll: true });
}

function beginChatLayoutSeparatorDrag(side, separator, event) {
  if (event.isPrimary === false || (event.pointerType === "mouse" && event.button !== 0) || !chatLayoutRailOpen(side)) {
    return;
  }
  event.preventDefault();
  chatLayoutDragCleanup?.();
  const elements = chatLayoutElements();
  const anchor = captureChatMessageScrollAnchor();
  const pointerId = event.pointerId;
  const startX = event.clientX;
  const widthKey = chatRailWidthKey(side);
  const startWidth = Math.min(visibleChatLayoutBounds(side, elements).max, chatLayoutState[widthKey]);
  elements.panel?.classList.add("is-resizing-rails");
  try {
    separator.setPointerCapture(pointerId);
  } catch {
    // window 级监听仍可完成拖动。
  }

  const move = (moveEvent) => {
    if (moveEvent.pointerId !== pointerId) {
      return;
    }
    moveEvent.preventDefault();
    const delta = moveEvent.clientX - startX;
    const next = startWidth + (side === "left" ? delta : -delta);
    chatLayoutState[widthKey] = Math.min(visibleChatLayoutBounds(side, elements).max, normalizeChatLayoutWidth(side, next, elements));
    applyChatLayoutState({ persist: false, preserveScroll: false });
    restoreChatMessageScrollAnchor(anchor);
  };
  const finish = (finishEvent) => {
    if (finishEvent?.pointerId != null && finishEvent.pointerId !== pointerId) {
      return;
    }
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    elements.panel?.classList.remove("is-resizing-rails");
    try {
      separator.releasePointerCapture(pointerId);
    } catch {
      // 捕获已自动释放。
    }
    chatLayoutDragCleanup = null;
    if (widthKey === "rightWidth") window.CoolzhuWorkspacePanels?.widthChanged(chatLayoutState.rightWidth);
    persistChatLayoutState();
    scheduleChatMessageScrollRestore(anchor);
  };
  chatLayoutDragCleanup = () => finish();
  window.addEventListener("pointermove", move, { passive: false });
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
}

function bindChatLayoutSeparator(side, separator) {
  if (!separator || separator.dataset.chatLayoutBound === "1") {
    return;
  }
  separator.dataset.chatLayoutBound = "1";
  separator.style.touchAction = "none";
  separator.addEventListener("pointerdown", (event) => beginChatLayoutSeparatorDrag(side, separator, event));
  separator.addEventListener("keydown", (event) => chatLayoutHandleSeparatorKeydown(side, event));
  separator.addEventListener("dblclick", (event) => {
    event.preventDefault();
    resetChatLayoutWidth(side);
  });
}

function initializeChatLayout() {
  if (chatLayoutInitialized) {
    return;
  }
  const elements = chatLayoutElements();
  if (!elements.panel) {
    return;
  }
  chatLayoutInitialized = true;
  window.CoolzhuChatExperience?.init();
  chatLayoutCompactQuery = window.matchMedia?.(CHAT_LAYOUT_COMPACT_MEDIA) ?? null;
  chatLayoutNarrowQuery = window.matchMedia?.(CHAT_LAYOUT_NARROW_MEDIA) ?? null;

  bindChatLayoutAction("chat-left-rail-toggle", () => toggleChatLayoutRail("left"));
  bindChatLayoutAction("chat-right-rail-toggle", () => toggleChatLayoutRail("right"));
  document.querySelector('[data-role="chat-members-toggle"]')?.addEventListener("click", toggleChatMembers);
  document.querySelector('[data-role="chat-recipient-current"]')?.addEventListener("click", openChatMemberPicker);
  document.querySelector('[data-role="chat-members-more"]')?.addEventListener("click", openChatMemberPicker);
  bindChatLayoutAction("chat-focus-layout", toggleChatFocusLayout);
  bindChatLayoutAction("chat-handoff-manual", () => void manualHandoffSelectedMessages());
  bindChatLayoutAction("chat-task-chain", openCurrentTaskChain);
bindChatLayoutAction("chat-terminal-open", () => openChatToolWindow("terminal"));
  bindChatLayoutAction("top-chat-room", focusChatRoomSelector);
  initializeChatRightRailTabs();
  bindChatLayoutSeparator("left", elements.leftSeparator);
  bindChatLayoutSeparator("right", elements.rightSeparator);
  if (typeof ResizeObserver === "function") {
    let previousWidth = elements.panel.clientWidth;
    new ResizeObserver(() => {
      if (previousWidth === elements.panel.clientWidth) return;
      previousWidth = elements.panel.clientWidth;
      applyChatLayoutState({ persist: false, preserveScroll: true });
    }).observe(elements.panel);
  }
  document.addEventListener("keydown", chatLayoutHandleEscape);

  const onBreakpointChange = () => {
    chatLayoutState.narrowOpen = chatToolWindowId && chatLayoutState.right === "open" && chatLayoutIsNarrow() ? "right" : null;
    if (!chatToolWindowId && chatRightRailTab === "collaboration") {
      chatLayoutState.right = chatLayoutState.membersCollapsed ? "closed" : "auto";
    }
    applyChatLayoutState({ persist: false, preserveScroll: true });
  };
  for (const query of [chatLayoutCompactQuery, chatLayoutNarrowQuery]) {
    query?.addEventListener?.("change", onBreakpointChange);
    if (!query?.addEventListener) {
      query?.addListener?.(onBreakpointChange);
    }
  }
  window.addEventListener("beforeunload", () => {
    chatLayoutDragCleanup?.();
    persistChatLayoutState();
  });
  restoreChatLayoutState(activeWorkspaceKey, { preserveScroll: false });
  flushPendingChatToolWindowRequest();
}

async function refreshPendingApprovals() {
  const requestedScope = approvalScopeSnapshot();
  if (!approvalScopeIsComplete(requestedScope)) {
    clearStaleApprovalForActiveScope();
    return;
  }
  try {
    const query = new URLSearchParams();
    query.set("session_id", requestedScope.session_id);
    query.set("chat_room_id", requestedScope.chat_room_id);
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const res = await fetch(`/api/tools/pending${suffix}`);
    if (!res.ok) return;
    if (!approvalScopesEqual(requestedScope, approvalScopeSnapshot())) return;
    const data = await res.json();
    taskPendingApprovals = (Array.isArray(data.pending) ? data.pending : [])
      .filter((record) => approvalRecordMatchesScope(record, requestedScope));
    taskRenderApprovals(taskPendingApprovals);
    const first = taskPendingApprovals[0];
    if (first) {
      renderApprovalPanel(first);
    } else if (toolApproval.activeCallId) {
      hideApprovalPanel();
    }
  } catch {
    if (approvalScopesEqual(requestedScope, approvalScopeSnapshot())) {
      clearStaleApprovalForActiveScope();
    }
  }
}

function renderApprovalPanel(record) {
  if (!approvalRecordMatchesActiveScope(record)) return;
  const panel = document.querySelector('[data-role="tool-approval-panel"]');
  if (!panel) return;
  taskUpsertApproval(record);
  toolApproval.activeCallId = record.call_id;
  toolApproval.activeRecord = record;
  setBindText("approval.toolName", record.tool_name || "-");
  setBindText("approval.caller", record.caller || "-");
  setBindText("approval.inputSummary", record.input_summary || "-");
  const perm = record.permission || {};
  setBindText("approval.decisionLabel", taskPermissionDecisionDisplay(perm.decision));
  setBindText("approval.reason", perm.reason || "-");
  const paths = Array.isArray(perm.affected_paths) ? perm.affected_paths.join(", ") : "";
  setBindText("approval.affectedPaths", paths || "-");
  panel.hidden = false;
}

function hideApprovalPanel() {
  const panel = document.querySelector('[data-role="tool-approval-panel"]');
  const callId = toolApproval.activeCallId;
  if (panel) panel.hidden = true;
  toolApproval.activeCallId = null;
  toolApproval.activeRecord = null;
  if (callId) {
    taskPendingApprovals = taskPendingApprovals.filter((item) => item.call_id !== callId);
    taskRenderApprovals(taskPendingApprovals);
  }
}

function setBindText(key, text) {
  const node = bindings.get(key);
  if (node) node.textContent = text;
}

async function respondToApproval(kind, scope) {
  const callId = toolApproval.activeCallId;
  if (!callId) return;
  const activeScope = approvalScopeSnapshot();
  const activeRecord = toolApproval.activeRecord;
  const listRecord = taskPendingApprovals.find((item) => item.call_id === callId) || null;
  if (!approvalScopeIsComplete(activeScope)
    || (!activeRecord && !listRecord)
    || (activeRecord && !approvalRecordMatchesScope(activeRecord, activeScope))
    || (listRecord && !approvalRecordMatchesScope(listRecord, activeScope))) {
    window.alert("该审批所属会话或聊天室与当前上下文不匹配，未执行任何操作。");
    hideApprovalPanel();
    void refreshPendingApprovals();
    return;
  }
  const url = kind === "approve" ? "/api/tools/approve" : "/api/tools/reject";
  const scopedFields = {
    session_id: activeScope.session_id,
    chat_room_id: activeScope.chat_room_id,
  };
  const needsSecondConfirmation = kind === "approve"
    && (activeRecord || listRecord)?.permission?.decision === "require-confirm";
  if (needsSecondConfirmation && !window.confirm(
    `此操作需要再次确认。\n\n${(activeRecord || listRecord)?.tool_name || "工具调用"}\n\n确认后才会执行。`,
  )) return;
  const body = kind === "approve"
    ? { call_id: callId, scope: scope || "once", confirmed_twice: needsSecondConfirmation, ...scopedFields }
    : { call_id: callId, reason: "user-rejected", ...scopedFields };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let detail = `${res.status}`;
      try {
        const data = await res.json();
        if (data && data.error) detail = data.error;
      } catch { /* ignore */ }
      console.warn("[tool-approval]", url, res.status, detail);
      window.alert(`${kind === "approve" ? "批准" : "拒绝"}操作未完成：${detail}`);
      return;
    }
    const response = kind === "approve" ? await res.json() : null;
    hideApprovalPanel();
    if (response?.outcome?.tool_name?.startsWith("mcp-")
      || response?.outcome?.tool_name?.startsWith("mcp__")) {
      setMcpOutput(response.outcome);
      void refreshMcpServers({ silent: true });
    }
    // 审批完成后刷新审计记录，给用户"刚刚做了什么"的即时反馈
    refreshToolAudit();
    refreshPendingApprovals();
  } catch (err) {
    console.warn("[tool-approval] network error", err);
  }
}

// ---------------------------------------------------------------------------
// REQ-TOOL-009 Phase C-8：工具调用记录（审计）前端
// ---------------------------------------------------------------------------

async function refreshToolAudit() {
  const body = document.querySelector('[data-role="tool-audit-body"]');
  if (!body) return;
  const summary = bindings.get("tools.auditSummary");
  try {
    const res = await fetch("/api/tools/audit?limit=50");
    if (!res.ok) {
      if (summary) summary.textContent = `加载失败 ${res.status}`;
      return;
    }
    const data = await res.json();
    taskAuditEntries = data.entries || [];
    renderToolAudit(body, taskAuditEntries);
    taskRenderAuditSummary(taskAuditEntries);
    if (summary) summary.textContent = `最近 ${taskAuditEntries.length} 条`;
  } catch (err) {
    if (summary) summary.textContent = "网络错误";
    taskRenderAuditSummary(taskAuditEntries);
    console.warn("[tool-audit] fetch failed", err);
  }
}

function renderToolAudit(body, entries) {
  body.innerHTML = "";
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "tool-audit-empty";
    empty.textContent = "暂无审计记录";
    body.appendChild(empty);
    return;
  }
  // 新的在前
  const ordered = entries.slice().reverse();
  const table = document.createElement("table");
  table.className = "tool-audit-table";
  const thead = document.createElement("thead");
  thead.innerHTML =
    "<tr><th>时间</th><th>工具</th><th>调用方</th><th>状态</th><th>决策</th><th>耗时</th></tr>";
  table.appendChild(thead);
  const tbody = document.createElement("tbody");
  for (const entry of ordered) {
    const tr = document.createElement("tr");
    tr.dataset.callId = entry.call_id || "";

    const tsCell = document.createElement("td");
    tsCell.textContent = formatAuditTs(entry.ts);
    tr.appendChild(tsCell);

    const toolCell = document.createElement("td");
    toolCell.className = "mono";
    toolCell.textContent = entry.tool_name || "-";
    tr.appendChild(toolCell);

    const callerCell = document.createElement("td");
    callerCell.textContent = entry.caller || "-";
    tr.appendChild(callerCell);

    const statusCell = document.createElement("td");
    statusCell.className = `status status-${entry.status || "unknown"}`;
    statusCell.textContent = toolStatusLabel(entry.status);
    tr.appendChild(statusCell);

    const decisionCell = document.createElement("td");
    const perm = entry.permission || {};
    decisionCell.textContent = taskPermissionDecisionDisplay(perm.decision);
    if (perm.protected_match) {
      decisionCell.title = `命中受保护规则：${perm.protected_match}`;
    }
    tr.appendChild(decisionCell);

    const elapsedCell = document.createElement("td");
    elapsedCell.textContent = entry.elapsed_ms == null ? "-" : `${entry.elapsed_ms} 毫秒`;
    tr.appendChild(elapsedCell);

    // 展开行：点击主行后展开 input_summary + reason + affected_paths
    const detail = document.createElement("tr");
    detail.className = "tool-audit-detail";
    detail.hidden = true;
    const detailCell = document.createElement("td");
    detailCell.colSpan = 6;
    detailCell.innerHTML = `
      <div><b>call_id</b>: ${escapeHtml(entry.call_id || "")}</div>
      <div><b>workspace</b>: ${escapeHtml(entry.workspace_id || "")}</div>
      <div><b>session</b>: ${escapeHtml(entry.session_id || "")}</div>
      <div><b>input</b>: <code>${escapeHtml(entry.input_summary || "")}</code></div>
      <div><b>reason</b>: ${escapeHtml(perm.reason || "")}</div>
      <div><b>paths</b>: ${escapeHtml((perm.affected_paths || []).join(", "))}</div>
      <div><b>summary</b>: ${escapeHtml(entry.summary_text || "")}</div>
    `;
    detail.appendChild(detailCell);

    tr.addEventListener("click", () => {
      detail.hidden = !detail.hidden;
    });

    tbody.appendChild(tr);
    tbody.appendChild(detail);
  }
  table.appendChild(tbody);
  body.appendChild(table);
}

const TOOL_CALL_STATUS_META = {
  idle: { className: "is-idle", text: "tool_call_idle", label: "未调用" },
  running: { className: "is-running", text: "tool_call_running", label: "执行中" },
  complete: { className: "is-complete", text: "tool_call_complete", label: "执行完成" },
  error: { className: "is-error", text: "tool_call_error", label: "执行失败" },
};

function normalizeToolCallStatus(status) {
  if (status === "running" || status === "complete" || status === "error" || status === "failed") {
    if (status === "failed") {
      return "error";
    }
    return status;
  }
  return "idle";
}

function toolCallStatusMeta(toolId) {
  const current = toolCallStatuses.get(toolId) || { status: "idle" };
  return TOOL_CALL_STATUS_META[normalizeToolCallStatus(current.status)] || TOOL_CALL_STATUS_META.idle;
}

function renderToolCallIndicator(toolId, label) {
  const status = toolCallStatusMeta(toolId);
  const indicator = document.createElement("span");
  indicator.className = `tool-call-indicator ${status.className}`;
  indicator.dataset.toolCallId = toolId;
  indicator.dataset.toolCallLabel = label;
  indicator.title = `${label}: ${status.label}`;
  indicator.setAttribute("aria-label", `${label}: ${status.label}`);
  indicator.append(document.createElement("i"));
  const text = document.createElement("b");
  text.textContent = status.text;
  indicator.append(text);
  return indicator;
}

function renderToolStatusStrip(catalog = toolCatalog) {
  const host = document.querySelector('[data-role="tool-status-strip"]');
  if (!host) {
    return;
  }
  const known = new Map([["tools.semantic_dispatch", "Semantic dispatch"]]);
  (catalog.categories || []).forEach((category) => {
    (category.items || []).slice(0, 3).forEach((item) => {
      known.set(item.id, item.display_name || item.name || item.id);
    });
  });
  host.replaceChildren(
    ...Array.from(known.entries())
      .slice(0, 8)
      .map(([toolId, label]) => renderToolCallIndicator(toolId, label))
  );
}

function syncToolCallStatusUi(toolId) {
  document.querySelectorAll(`[data-tool-call-id="${CSS.escape(toolId)}"]`).forEach((node) => {
    const label = node.dataset.toolCallLabel || toolId;
    const status = toolCallStatusMeta(toolId);
    node.classList.remove("is-idle", "is-running", "is-complete", "is-error");
    node.classList.add(status.className);
    node.title = `${label}: ${status.label}`;
    node.setAttribute("aria-label", `${label}: ${status.label}`);
    const text = node.querySelector("b");
    if (text) {
      text.textContent = status.text;
    }
  });
}

function setToolCallStatus(toolId, status, label = toolId) {
  if (!toolId) {
    return;
  }
  toolCallStatuses.set(toolId, {
    status: normalizeToolCallStatus(status),
    label,
    updated_at: Date.now(),
  });
  if (!document.querySelector(`[data-tool-call-id="${CSS.escape(toolId)}"]`)) {
    renderToolStatusStrip(toolCatalog);
  }
  document.querySelectorAll(`[data-tool-call-id="${CSS.escape(toolId)}"]`).forEach((node) => {
    node.dataset.toolCallLabel = label;
  });
  syncToolCallStatusUi(toolId);
}

function formatAuditTs(ts) {
  if (!ts) return "-";
  const secs = Number.parseFloat(ts);
  if (!Number.isFinite(secs)) return ts;
  const d = new Date(secs * 1000);
  const pad = (n) => n.toString().padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function escapeHtml(str) {
  return (str == null ? "" : String(str))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function taskInitializeWindow() {
  taskRenderGoals(taskGoals);
  taskRenderApprovals(taskPendingApprovals);
  taskRenderProtectedRules(taskProtectedRules);
  taskRenderFullAccessStatus(taskFullAccessStatus);
  taskRenderHandoffSummary(chatHandoffs);
  taskRenderAuditSummary(taskAuditEntries);
  taskRenderSchedules(taskScheduleRegistry);
  taskScheduleSyncKindVisibility();
  renderOverviewActiveRoles(goalRoleRegistry.roles || []);
  renderGoalRoleAssignmentMatrix();
  syncTaskCardFromGoals(taskGoals, mergedRuntimeTaskItems());
}

async function taskRefreshWindow() {
  await Promise.allSettled([
    refreshPendingApprovals(),
    refreshToolAudit(),
    refreshAllowedRoots(),
    refreshFullAccessStatus(),
    refreshTaskSchedules(),
    refreshGoalRoleRisks(),
    refreshGoals(),
    refreshFusionTasks(),
    activeChatRoomId ? refreshChatCollaboration(activeChatRoomId) : Promise.resolve(),
  ]);
}

async function refreshGoalRoleRisks() {
  try {
    goalRoleRegistry = await requestJson("/api/goals/roles");
    taskRenderGoalRoleRisks(goalRoleRegistry.roles || []);
    renderOverviewActiveRoles(goalRoleRegistry.roles || []);
    renderGoalRoleAssignmentMatrix();
    setGoalRoleForm(activeSessionId);
  } catch (error) {
    taskRenderGoalRoleRisks([], error);
    renderOverviewActiveRoles([]);
    renderGoalRoleAssignmentMatrix();
  }
}

async function refreshGoals() {
  const scope = chatViewScope("goals");
  try {
    // 目标页与可绑定目标使用同一范围，避免从第 31～50 项跳转后找不到卡片。
    const browsingGoals = document.querySelector('[data-task-pane="goals"]')?.hidden === false;
    const data = await requestJson(browsingGoals ? "/api/goals?limit=50" : "/api/goals?limit=30");
    if (!scope.current()) return;
    taskGoals = Array.isArray(data.goals) ? data.goals : [];
    taskRenderGoals(taskGoals);
    syncTaskCardFromGoals(taskGoals, mergedRuntimeTaskItems());
    syncGoalRefreshPolling(taskGoals);
    refreshOpenGoalTaskChain();
  } catch (error) {
    if (!scope.current()) return;
    taskRenderGoals(taskGoals, error);
    syncTaskCardFromGoals(taskGoals, mergedRuntimeTaskItems());
    syncGoalRefreshPolling(taskGoals);
    refreshOpenGoalTaskChain();
  }
}

async function refreshTaskSchedules() {
  const scope = projectRequestScope();
  const request = ++scheduleRequestId;
  const previousGoals = taskScheduleGoalRegistry;
  try {
    const [registry, goals] = await Promise.all([
      requestJson("/api/task-schedules"),
      requestJson("/api/goals").catch(error => ({ ...previousGoals, loadError: error.message })),
    ]);
    if (request !== scheduleRequestId || !projectRequestScopeCurrent(scope)) return;
    // 新建目标时可能刚好收到较早发出的刷新响应，保留刚绑定的目标。
    if (taskScheduleGoalRegistry === previousGoals) taskScheduleGoalRegistry = goals;
    taskScheduleRegistry = registry;
    taskRenderSchedules(registry);
    loadRelayTimeout();
  } catch (error) {
    if (request !== scheduleRequestId || !projectRequestScopeCurrent(scope)) return;
    taskScheduleRegistry = { tasks: [], loadError: error.message };
    renderScheduleList(taskScheduleRegistry);
  }
}

// 接力式群发的单会话超时（秒），来自 config.session.relay_timeout_ms；用于定时任务面板的"接力超时"控件。
async function loadRelayTimeout() {
  const input = document.querySelector('[data-role="task-schedule-relay-timeout"]');
  if (!input) {
    return;
  }
  try {
    const cfg = await requestJson("/api/chat/relay-config");
    if (!input.dataset.edited && cfg && Number.isFinite(cfg.relay_timeout_seconds)) {
      input.value = cfg.relay_timeout_seconds;
    }
  } catch (_error) {
    // 配置可选：读取失败保留默认值，不打断面板。
  }
}

async function saveRelayTimeout(event) {
  const button = event?.currentTarget || actionButtons.get("task-schedule-relay-timeout-save");
  const input = document.querySelector('[data-role="task-schedule-relay-timeout"]');
  const seconds = Number(input?.value);
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 600) {
    showPanelFeedback("relay-feedback", "请输入 5 到 600 之间的整数秒数", true);
    return;
  }
  setBusy(button, true, "保存中");
  try {
    const cfg = await requestJson("/api/chat/relay-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ relay_timeout_seconds: seconds }),
    });
    if (input && Number(input.value) === seconds && cfg && Number.isFinite(cfg.relay_timeout_seconds)) {
      input.value = cfg.relay_timeout_seconds;
      delete input.dataset.edited;
    }
    showPanelFeedback("relay-feedback", `已保存接力超时 · ${cfg.relay_timeout_seconds} 秒`);
  } catch (error) {
    showPanelFeedback("relay-feedback", `保存失败 · ${error.message}`, true);
  } finally {
    setBusy(button, false);
  }
}

// ===== 权限三档之第二档：workspace 外目录授权（任务4）=====
async function refreshAllowedRoots() {
  try {
    const data = await requestJson("/api/tools/allowed-roots");
    renderAllowedRoots(Array.isArray(data.roots) ? data.roots : []);
  } catch (error) {
    renderAllowedRoots([], error);
  }
  try {
    const ws = await requestJson("/api/workspace");
    setText("tasks.currentWorkspace", ws.workspace || "—");
  } catch (_) {}
}

function renderAllowedRoots(roots, error) {
  const list = document.querySelector('[data-role="allowed-root-list"]');
  if (!list) return;
  if (error) {
    list.innerHTML = '<div class="task-window-empty">加载授权目录失败。</div>';
    return;
  }
  if (!roots.length) {
    list.innerHTML = '<div class="task-window-empty">暂无外部目录授权。</div>';
    return;
  }
  list.innerHTML = "";
  for (const root of roots) {
    const row = document.createElement("div");
    row.className = "auth-dir-row";
    const span = document.createElement("span");
    span.className = "auth-dir-path";
    span.textContent = root.replace(/^\\\\\?\\/, "");
    span.title = root;
    const btn = document.createElement("button");
    btn.className = "mini-button";
    btn.type = "button";
    btn.textContent = "撤销";
    btn.addEventListener("click", () => allowedRootRemove(root));
    row.append(span, btn);
    list.appendChild(row);
  }
}

async function allowedRootAdd() {
  const input = document.querySelector('[data-role="allowed-root-input"]');
  const path = input?.value?.trim();
  if (!path) return;
  const btn = actionButtons.get("allowed-root-add");
  setBusy(btn, true, "授权中");
  try {
    const data = await requestJson("/api/tools/allowed-roots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    if (input) input.value = "";
    renderAllowedRoots(Array.isArray(data.roots) ? data.roots : []);
  } catch (error) {
    alert("授权目录失败：" + error.message);
  } finally {
    setBusy(btn, false);
  }
}

async function allowedRootRemove(path) {
  try {
    const data = await requestJson("/api/tools/allowed-roots", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    renderAllowedRoots(Array.isArray(data.roots) ? data.roots : []);
  } catch (error) {
    alert("撤销失败：" + error.message);
  }
}

function scheduleField(name) {
  return document.querySelector(`[data-role="task-schedule-${name}"]`);
}

// 矮窗口的提交栏会滚出视口。复用同一个提示区，随校验字段移动。
function showScheduleFeedback(message = "", error = false, field = "") {
  const note = document.getElementById("schedule-feedback");
  if (!note || (!message && note.hidden)) return;
  const previous = document.querySelector('.task-schedule-create [aria-describedby~="schedule-feedback"]');
  if (previous) {
    previous.removeAttribute("aria-invalid");
    const ids = previous.getAttribute("aria-describedby").split(/\s+/).filter(id => id !== note.id);
    if (ids.length) previous.setAttribute("aria-describedby", ids.join(" "));
    else previous.removeAttribute("aria-describedby");
  }
  const target = field && scheduleField(field);
  const control = field === "weekdays" ? target?.querySelector("input") : target;
  if (control) {
    target.after(note);
    control.setAttribute("aria-describedby", [control.getAttribute("aria-describedby"), note.id].filter(Boolean).join(" "));
    if (error) control.setAttribute("aria-invalid", "true");
  } else {
    document.querySelector(".task-schedule-footer-row").prepend(note);
  }
  showPanelFeedback("schedule-feedback", message, error);
  if (control) {
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "center", inline: "nearest" });
  }
}

function scheduleTimingLabel(task) {
  if (task.schedule_kind === "once") return task.run_at_ms ? new Date(task.run_at_ms).toLocaleString() : "请选择时间";
  if (task.schedule_kind === "interval") return `立即首次执行 · 每 ${task.interval_ms / 60000} 分钟`;
  const time = [task.wall_hour, task.wall_minute].map(n => String(n).padStart(2, "0")).join(":");
  if (task.schedule_kind === "weekly") {
    const days = (task.weekdays || []).map(day => "日一二三四五六"[day]).join("、");
    return days ? `每周${days} ${time}` : "请选择星期";
  }
  return `每天 ${time}`;
}

function schedulePermissionLabel(task) {
  const permissions = task.permissions || [];
  if (!permissions.length) return "无额外授权";
  return permissions.map(id => ({"full-access":"完全访问", "external-files":"外部文件"})[id] || id).join("、");
}

function scheduleDestination(task) {
  if (task.task_kind === "goal") {
    return (taskScheduleGoalRegistry.goals || []).find(goal => goal.id === task.goal_id)?.title || task.goal_id || "请选择目标";
  }
  if (!task.chat_room_id) return task.id ? "定时任务（系统聊天室）" : "请选择聊天室";
  return (chatRoomRegistry.rooms || []).find(room => room.id === task.chat_room_id)?.name || "聊天室不可用";
}

function scheduleTargetName(task) {
  const session = sessionById(task.target_session_id);
  return session?.display_name || session?.name || task.target_session_name || task.target_session_id || "请选择会话";
}

function scheduleRouteLabel(task) {
  return task.task_kind === "goal"
    ? `目标 · ${scheduleDestination(task)}（按阶段角色执行）`
    : `${scheduleTargetName(task)} → ${scheduleDestination(task)}`;
}

function scheduleGoalNotice(goal) {
  if (!goal) return "目标任务由阶段角色执行。请选择已有目标，或新建并绑定。";
  if (["cancelled", "completed"].includes(goal.status)) return "该目标已结束，定时触发时将停止推进。";
  if (goal.status === "paused") return "该目标已暂停，恢复后才能继续推进。";
  if (!goal.phases?.length) return "目标尚无阶段。请先生成计划并分配角色，定时触发后才能推进。";
  if (!goalRolesReady()) return "请核对阶段角色分配，缺少执行会话的阶段无法推进。";
  return "各阶段按目标中的角色分配执行。";
}

function updateScheduleSummary() {
  const node = document.querySelector('[data-role="schedule-summary"]');
  if (!node) return;
  const task = taskSchedulePayloadFromForm();
  const other = document.querySelector('[data-role="schedule-other-room"]');
  other.hidden = !task.chat_room_id || task.chat_room_id === activeChatRoomId || !activeChatRoomId;
  const isGoal = task.task_kind === "goal";
  if (isGoal) {
    const goal = (taskScheduleGoalRegistry.goals || []).find(item => item.id === task.goal_id);
    scheduleField("open-goal").hidden = !goal;
    scheduleField("goal-hint").textContent = scheduleGoalNotice(goal);
  }
  scheduleField("files-hint").hidden = !task.permissions.includes("external-files");
  const grant = task.permissions.includes("full-access") ? "（每次授权 5 分钟）" : "";
  const detail = isGoal ? `关联会话 · ${scheduleTargetName(task)}` : schedulePermissionLabel(task) + grant;
  node.textContent = `${scheduleRouteLabel(task)}\n${scheduleTimingLabel(task)} · ${detail}`;
  node.classList.toggle("has-grant", Boolean(task.permissions.length));
}

function resetTaskScheduleForm(message = "") {
  const form = document.querySelector(".task-schedule-create");
  if (!form) return;
  scheduleDraftEdited = false;
  for (const input of form.querySelectorAll("input,textarea")) {
    if (input.type === "checkbox") input.checked = input.defaultChecked;
    else input.value = input.defaultValue;
  }
  for (const select of form.querySelectorAll("select")) select.selectedIndex = 0;
  scheduleField("session").value = scheduleInitialSessionId();
  delete scheduleField("room").dataset.manual;
  renderTaskScheduleRoomOptions();
  taskScheduleSyncKindVisibility();
  taskScheduleSyncTaskKindVisibility();
  showScheduleFeedback(message);
  updateScheduleSummary();
}

// 只在新建或主动重置时取聊天室单选。多人、团队、待确认名单都需要明确选择会话。
function scheduleInitialSessionId() {
  if (!activeChatRoomId || window.CoolzhuChatExperience?.changingEnvironment) return "";
  const ids = getSelectedAgentIds();
  if (ids.length !== 1 || agentTargetSelectionError(ids)) return "";
  return sessionById(ids[0])?.id || "";
}

function renderTaskScheduleSessionOptions() {
  const select = document.querySelector('[data-role="task-schedule-session"]');
  if (!select) {
    return;
  }
  const current = select.value;
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "请选择一个会话";
  select.append(placeholder);
  (sessionRegistry.sessions || []).filter(s => s.backend_kind !== "retired").forEach((session) => {
    const option = document.createElement("option");
    option.value = session.id;
    option.textContent = session.display_name || session.name || session.id;
    select.append(option);
  });
  // 刷新时不能把草稿里已删除的会话自动替换成其他执行人。
  select.value = sessionById(current)?.id || "";
}

function renderTaskScheduleRoomOptions() {
  const select = document.querySelector('[data-role="task-schedule-room"]');
  if (!select) return;
  const rooms = chatRoomRegistry.rooms || [];
  const current = select.dataset.manual === "true" ? select.value : (activeChatRoomId || "");
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "请选择结果聊天室";
  select.append(placeholder);
  rooms.forEach((room) => {
    const option = document.createElement("option");
    option.value = room.id;
    option.textContent = `结果聊天室：${room.name || room.id}`;
    select.append(option);
  });
  // 已删除目标保持空选项，不能无提示改投其它房间。
  select.value = current;
  updateScheduleSummary();
}

// 目标推进型：把可绑定目标填入选择器（数据来自 refreshTaskSchedules 拉取的 /api/goals）。
function renderTaskScheduleGoalOptions() {
  const select = document.querySelector('[data-role="task-schedule-goal"]');
  if (!select) {
    return;
  }
  const current = select.value || "";
  select.replaceChildren();
  const goals = taskScheduleGoalRegistry.goals || [];
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = taskScheduleGoalRegistry.loadError ? "目标读取失败，请刷新"
    : goals.length ? "请选择要推进的目标" : "暂无目标，可新建并绑定";
  select.append(placeholder);
  goals.forEach((goal) => {
    const option = document.createElement("option");
    option.value = goal.id;
    const status = goal.status ? ` [${goalStatusDisplay(goal.status)}]` : "";
    option.textContent = `${goal.title || goal.id}${status}`;
    select.append(option);
  });
  select.value = goals.some(goal => goal.id === current) ? current : "";
}

// 任务类型切换：目标推进型显示目标选择器并调整内容输入框提示。
function taskScheduleSyncTaskKindVisibility() {
  const kind = document.querySelector('[data-role="task-schedule-task-kind"]')?.value || "poll";
  const goalSelect = document.querySelector('[data-role="task-schedule-goal"]');
  const roomSelect = document.querySelector('[data-role="task-schedule-room"]');
  const content = document.querySelector('[data-role="task-schedule-content"]');
  if (goalSelect) {
    goalSelect.hidden = kind !== "goal";
  }
  scheduleField("goal-tools").hidden = kind !== "goal";
  scheduleField("permissions").hidden = kind === "goal";
  scheduleField("session-label").textContent = kind === "goal" ? "关联会话" : "执行会话";
  if (roomSelect) roomSelect.hidden = kind === "goal";
  if (content) {
    content.placeholder =
      kind === "goal"
        ? "目标说明（目标推进型：每次到点推进一个阶段，整体完成后自动停止）"
        : "发送给目标会话的任务内容（轮询型：每次发送相同内容）";
  }
}

function initScheduleControls() {
  scheduleField("new")?.addEventListener("click", () => showScheduleEditor(true));
  scheduleField("back")?.addEventListener("click", () => showScheduleEditor(false));
  scheduleField("refresh")?.addEventListener("click", async event => {
    const button = event.currentTarget;
    setBusy(button, true, "刷新中");
    try { await refreshTaskSchedules(); }
    finally { setBusy(button, false); }
  });
  for (const field of ["search", "grant", "state"]) {
    scheduleField(field)?.addEventListener(field === "search" ? "input" : "change", () => {
      showPanelFeedback("schedule-list-feedback", "");
      renderScheduleList();
    });
  }
  scheduleField("clear")?.addEventListener("click", () => {
    clearScheduleFilters();
    renderScheduleList();
    scheduleField("search").focus();
  });
  initScheduleGoalDialog();
}

function showScheduleEditor(open, focus = true) {
  const editor = document.querySelector('[data-role="schedule-editor"]');
  const list = document.querySelector('[data-role="schedule-list-view"]');
  if (!editor || !list) return;
  editor.hidden = !open;
  list.hidden = open;
  const newButton = scheduleField("new");
  newButton.textContent = scheduleDraftEdited ? "继续编辑" : "新建计划";
  if (open) {
    if (scheduleDraftEdited) updateScheduleSummary();
    else resetTaskScheduleForm();
  }
  if (!focus || editor.closest("[data-task-pane]")?.hidden) return;
  const control = open ? scheduleField("session") : newButton;
  control.focus({ preventScroll: true });
  const panel = document.querySelector('[data-role="schedules-panel"]');
  if (panel) panel.scrollTop = 0;
}

function clearScheduleFilters() {
  for (const field of ["search", "grant", "state"]) scheduleField(field).value = "";
  showPanelFeedback("schedule-list-feedback", "");
}

function scheduleFilters() {
  return {
    search: scheduleField("search").value.trim().toLowerCase(),
    grant: scheduleField("grant").value,
    state: scheduleField("state").value,
  };
}

// 列表、计数、人工运行核对共用相同的权限与领取状态判定。双授权可分别命中两项。
function scheduleView(registry, filters = scheduleFilters()) {
  const tasks = registry.tasks || [];
  const claimed = new Map((registry.occurrences || []).map(item => [`${item.id}:${Number(item.scheduled_for_ms)}`, item]));
  const counts = { "": tasks.length, extra: 0, "full-access": 0, "external-files": 0, none: 0 };
  const rows = [];
  const runnable = [];
  let reviewCount = 0;
  let extraCount = 0;
  for (const task of tasks) {
    const permissions = task.permissions || [];
    const group = permissions.length ? "extra" : "none";
    counts[group]++;
    for (const grant of ["full-access", "external-files"]) {
      if (permissions.includes(grant)) counts[grant]++;
    }
    if (filters.grant && filters.grant !== group && !permissions.includes(filters.grant)) continue;
    const occurrence = claimed.get(`${task.id}:${Number(task.run_at_ms)}`);
    const due = task.status === "scheduled" && task.run_at_ms <= registry.generated_at;
    const state = occurrence ? "review" : due ? "due"
      : task.status === "scheduled" ? "upcoming" : task.status;
    const issue = task.last_error || ["failed", "error"].includes(task.status);
    if (filters.state && !(filters.state === "error" ? issue : state === filters.state)) continue;
    if (filters.search && ![task.content, scheduleTargetName(task), scheduleDestination(task)]
      .some(value => String(value || "").toLowerCase().includes(filters.search))) continue;
    rows.push({ task, occurrence, state });
    if (due && !occurrence) runnable.push(task);
    if (state === "review") reviewCount++;
    if (permissions.length) extraCount++;
  }
  return { rows, runnable, counts, reviewCount, extraCount, filtered: Object.values(filters).some(Boolean) };
}

function updateDueButton(view) {
  const button = actionButtons.get("task-schedule-run-due");
  if (!button || button.getAttribute("aria-busy") === "true") return;
  const count = view.runnable.length;
  const label = view.filtered ? "运行筛选内到期任务" : "运行全部到期任务";
  button.textContent = button.dataset.label = `${label}（${count}）`;
  button.setAttribute("aria-label", button.textContent);
  button.disabled = !count;
}

function taskRenderSchedules(registry = taskScheduleRegistry) {
  renderTaskScheduleSessionOptions();
  renderTaskScheduleRoomOptions();
  renderTaskScheduleGoalOptions();
  taskScheduleSyncTaskKindVisibility();
  updateScheduleSummary();
  renderScheduleList(registry);
}

function renderScheduleList(registry = taskScheduleRegistry) {
  const list = scheduleField("list");
  if (!list) return;
  const filters = scheduleFilters();
  const view = scheduleView(registry, filters);
  displayedScheduleView = { registry, filters, view };
  updateDueButton(view);
  const { rows, counts, extraCount, reviewCount, filtered } = view;
  const count = document.querySelector('[data-role="schedule-count"]');
  count.textContent = registry.loadError ? "计划列表" : filtered ? `显示 ${rows.length} / ${counts[""]} 项` : `全部 ${rows.length} 项`;
  scheduleField("filters").hidden = !counts[""] && !filtered;
  scheduleField("operations").hidden = !counts[""];
  for (const option of scheduleField("grant").options) {
    option.dataset.label ||= option.textContent;
    option.textContent = `${option.dataset.label}（${counts[option.value]}）`;
  }
  scheduleField("clear").disabled = !filtered;
  scheduleField("scope").hidden = !filtered;
  setBindText("tasks.scheduleDue", [
    `${view.runnable.length} 项可执行`,
    reviewCount && `${reviewCount} 项待核对`,
    extraCount && `${extraCount} 项有额外授权`,
  ].filter(Boolean).join(" · "));
  const expanded = new Set(Array.from(list.querySelectorAll("details[open]"), node => node.closest("article").dataset.scheduleId));
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const focusedId = focused?.closest("article")?.dataset.scheduleId;
  list.replaceChildren();
  if (registry.loadError || !rows.length) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = registry.loadError ? `定时任务读取失败，请刷新重试。${registry.loadError}`
      : counts[""] ? "没有符合条件的计划。可清除筛选后查看全部。" : "还没有计划。点击「新建计划」安排任务。";
    list.append(empty);
    return;
  }
  const describeSchedule = (task) => {
    const hh = String(task.wall_hour ?? 0).padStart(2, "0");
    const mm = String(task.wall_minute ?? 0).padStart(2, "0");
    const names = ["日", "一", "二", "三", "四", "五", "六"];
    if (task.schedule_kind === "daily") return `每天 ${hh}:${mm}`;
    if (task.schedule_kind === "weekly") {
      const days = (task.weekdays || []).map((d) => "周" + (names[d] || d)).join("、");
      return `${days ? "每" + days : "每周（全周）"} ${hh}:${mm}`;
    }
    if (task.schedule_kind === "interval" && task.interval_ms) {
      return `每 ${Math.round(task.interval_ms / 60000)} 分钟`;
    }
    return "一次性";
  };
  const goalTitleOf = (goalId) => {
    const goal = (taskScheduleGoalRegistry.goals || []).find((item) => item.id === goalId);
    return goal ? goal.title || goal.id : goalId;
  };
  function taskScheduleMetaLine(task, state) {
    const parts = [describeSchedule(task)];
    const status = String(task.status || "").trim().toLowerCase();
    const runAt = Number(task.run_at_ms || 0);
    if (Number.isFinite(runAt) && runAt > 0) {
      parts.push(`${["scheduled", "pending"].includes(status) ? "下次" : "计划"} ${new Date(runAt).toLocaleString()}`);
    }
    if (status) {
      parts.push(({ due: "到期可执行", review: "待核对", upcoming: "未到期", executed: "已执行" })[state] || goalStatusDisplay(status));
    }
    return parts.join(" · ");
  }
  rows.forEach(({ task, occurrence, state }) => {
    const item = document.createElement("article");
    item.className = `task-schedule-item is-${task.status || "scheduled"}`;
    item.dataset.scheduleId = task.id;
    const occurrenceLine = occurrence
      ? `<small class="task-schedule-error"><img class="wuxia-inline-icon" src="./assets/icons-wuxia/alert-triangle.svg" alt="" /> ${escapeHtml(occurrence.message || "执行状态暂不可用，请核查")}</small>`
      : "";
    const isGoal = task.task_kind === "goal";
    const kindBadge = isGoal
      ? '<img class="wuxia-inline-icon" src="./assets/icons-wuxia/tasks.svg" alt="" /> 目标推进'
      : '<img class="wuxia-inline-icon" src="./assets/icons-wuxia/refresh.svg" alt="" /> 轮询';
    const goalLine =
      isGoal && task.goal_id
        ? `<small class="task-schedule-goal-line">目标：${escapeHtml(goalTitleOf(task.goal_id))}</small>`
        : "";
    const resultRoom = (chatRoomRegistry.rooms || []).find((room) => room.id === task.chat_room_id);
    const roomLine = isGoal ? "" : `<small>结果聊天室：${escapeHtml(task.chat_room_id
      ? (resultRoom?.name || "已删除或不可用")
      : "定时任务（系统聊天室）")}</small>`;
    const errLine = task.last_error
      ? `<small class="task-schedule-error"><img class="wuxia-inline-icon" src="./assets/icons-wuxia/alert-triangle.svg" alt="" /> ${escapeHtml(task.last_error)}</small>`
      : "";
    const targetName = scheduleTargetName(task);
    const content = String(task.content || "");
    const characters = Array.from(content);
    const needsFullText = characters.length > 72 || content.split("\n").length > 3;
    const preview = needsFullText ? characters.slice(0, 72).join("").split("\n").slice(0, 3).join("\n") + "…" : content;
    const fullContent = needsFullText ? `<details class="task-schedule-full-content"${expanded.has(task.id) ? " open" : ""}><summary>任务全文</summary><pre>${escapeHtml(content)}</pre></details>` : "";
    const grantNote = isGoal ? "（按阶段角色执行）"
      : task.permissions?.includes("full-access") ? "（完全访问每次 5 分钟）" : "";
    item.innerHTML = `
      <div>
        <header class="task-schedule-heading"><strong title="${escapeHtml(targetName)}">${escapeHtml(targetName)}</strong><span class="task-schedule-badge ${isGoal ? "is-goal" : "is-poll"}">${kindBadge}</span></header>
        ${goalLine}
        ${roomLine}
        ${task.permissions?.length ? `<small class="schedule-grant">权限标记 · ${escapeHtml(schedulePermissionLabel(task))}${grantNote}</small>` : ""}
        <small class="task-schedule-status">${escapeHtml(taskScheduleMetaLine(task, state))}</small>
        ${occurrenceLine}
        ${errLine}
        <p class="task-schedule-preview">${escapeHtml(preview)}</p>
        ${fullContent}
      </div>
      <button type="button" class="task-schedule-delete" data-schedule-delete="${escapeHtml(task.id || "")}" title="删除定时任务" aria-label="删除定时任务 · ${escapeHtml(targetName)} · ${escapeHtml(preview.slice(0, 32))}"><img class="wuxia-inline-icon" src="./assets/icons-wuxia/delete.svg" alt="" /></button>
    `;
    list.append(item);
    if (focusedId === task.id) {
      item.querySelector(focused.tagName === "SUMMARY" ? "summary" : "button")?.focus({ preventScroll: true });
    }
  });
}

function taskScheduleSyncKindVisibility() {
  const kind = document.querySelector('[data-role="task-schedule-kind"]')?.value || "daily";
  const wall = document.querySelector('[data-role="task-schedule-wall-time"]');
  const week = document.querySelector('[data-role="task-schedule-weekdays"]');
  const once = document.querySelector('[data-role="task-schedule-time"]');
  const interval = document.querySelector('[data-role="task-schedule-interval-min"]');
  if (wall) wall.hidden = !(kind === "daily" || kind === "weekly");
  if (week) week.hidden = kind !== "weekly";
  if (once) once.hidden = kind !== "once";
  if (interval) interval.hidden = kind !== "interval";
}

function taskSchedulePayloadFromForm() {
  const permissions = [];
  if (document.querySelector('[data-role="task-schedule-permission-full"]')?.checked) {
    permissions.push("full-access");
  }
  if (document.querySelector('[data-role="task-schedule-permission-files"]')?.checked) {
    permissions.push("external-files");
  }
  const kind = document.querySelector('[data-role="task-schedule-kind"]')?.value || "daily";
  const taskKind = document.querySelector('[data-role="task-schedule-task-kind"]')?.value || "poll";
  const goalId = document.querySelector('[data-role="task-schedule-goal"]')?.value || "";
  const tzOffset = -new Date().getTimezoneOffset(); // 东八区 = +480
  const payload = {
    target_session_id: document.querySelector('[data-role="task-schedule-session"]')?.value || "",
    content: document.querySelector('[data-role="task-schedule-content"]')?.value || "",
    permissions: taskKind === "poll" ? permissions : [],
    schedule_kind: kind,
    tz_offset_minutes: tzOffset,
    task_kind: taskKind,
    goal_id: taskKind === "goal" ? goalId : null,
    chat_room_id: taskKind === "poll" ? (document.querySelector('[data-role="task-schedule-room"]')?.value || "") : null,
  };
  if (kind === "daily" || kind === "weekly") {
    const wall = document.querySelector('[data-role="task-schedule-wall-time"]')?.value || "10:00";
    const parts = wall.split(":");
    payload.wall_hour = Number.parseInt(parts[0], 10) || 0;
    payload.wall_minute = Number.parseInt(parts[1], 10) || 0;
    if (kind === "weekly") {
      payload.weekdays = Array.from(
        document.querySelectorAll('[data-role="task-schedule-weekdays"] input:checked'),
      ).map((el) => Number.parseInt(el.value, 10));
    }
  } else if (kind === "interval") {
    const min = Number.parseInt(document.querySelector('[data-role="task-schedule-interval-min"]')?.value, 10) || 60;
    payload.interval_ms = Math.max(1, min) * 60000;
    payload.run_at_ms = Date.now();
  } else {
    const timeInput = document.querySelector('[data-role="task-schedule-time"]');
    payload.run_at_ms = timeInput?.value ? new Date(timeInput.value).getTime() : null;
  }
  return payload;
}

async function taskScheduleCreate(event) {
  const button = event?.currentTarget || actionButtons.get("task-schedule-create");
  const payload = taskSchedulePayloadFromForm();
  const issue = (message, field) => showScheduleFeedback(message, true, field);
  if (!payload.target_session_id) return issue(payload.task_kind === "goal" ? "请选择关联会话" : "请选择执行会话", "session");
  if (payload.task_kind === "goal" && !payload.goal_id) {
    return issue("请选择要推进的目标，或点击「新建并绑定目标」", "goal");
  }
  if (payload.task_kind === "poll" && !payload.chat_room_id) {
    return issue("请选择接收任务结果的聊天室", "room");
  }
  if (payload.schedule_kind === "once" && !(payload.run_at_ms > Date.now())) return issue("请选择未来的执行时间", "time");
  if (payload.schedule_kind === "weekly" && !payload.weekdays.length) return issue("请选择每周的执行日", "weekdays");
  if (["daily", "weekly"].includes(payload.schedule_kind) && !scheduleField("wall-time").value) return issue("请选择触发时刻", "wall-time");
  if (payload.schedule_kind === "interval" && (!scheduleField("interval-min").value || !scheduleField("interval-min").checkValidity())) return issue("执行间隔必须是正整数分钟", "interval-min");
  if (!payload.content.trim()) return issue("请填写任务内容", "content");
  const scope = projectRequestScope();
  const form = document.querySelector(".task-schedule-create");
  if (form.inert) return;
  form.inert = true;
  scheduleField("back").disabled = true;
  setBusy(button, true, "创建中");
  try {
    const registry = await requestJson("/api/task-schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!projectRequestScopeCurrent(scope)) return;
    scheduleRequestId++;
    taskScheduleRegistry = registry;
    resetTaskScheduleForm();
    clearScheduleFilters();
    taskRenderSchedules(taskScheduleRegistry);
    showScheduleEditor(false);
    showPanelFeedback("schedule-list-feedback", `计划已创建 · ${scheduleRouteLabel(payload)}`);
  } catch (error) {
    if (projectRequestScopeCurrent(scope)) issue(`创建失败 · ${error.message}`);
  } finally {
    form.inert = false;
    scheduleField("back").disabled = false;
    setBusy(button, false);
  }
}

async function taskScheduleRunDue(event) {
  const button = event?.currentTarget || actionButtons.get("task-schedule-run-due");
  if (button?.getAttribute("aria-busy") === "true") return;
  if (!displayedScheduleView || displayedScheduleView.registry !== taskScheduleRegistry) return;
  const { filters, view } = displayedScheduleView;
  const sameFilters = () => JSON.stringify(filters) === JSON.stringify(scheduleFilters());
  if (!view.runnable.length || !sameFilters()) return;
  const scope = projectRequestScope();
  const workspaceId = taskScheduleRegistry.workspace_id;
  const clicked = new Map(view.runnable.map(task => [task.id, task.run_at_ms]));
  const request = ++scheduleRequestId;
  setBusy(button, true, "正在核对");
  try {
    const latest = await requestJson("/api/task-schedules");
    if (!projectRequestScopeCurrent(scope)) return;
    if (request !== scheduleRequestId || !sameFilters() || (workspaceId && workspaceId !== latest.workspace_id)) {
      return showPanelFeedback("schedule-list-feedback", "列表或筛选已变化，请重新核对到期任务。", true);
    }
    taskScheduleRegistry = latest;
    taskRenderSchedules(latest);
    // 点击后才到期、刚改期或不再满足筛选条件的任务，一律留给下一次核对。
    const tasks = scheduleView(latest, filters).runnable.filter(task =>
      clicked.has(task.id) && clicked.get(task.id) === task.run_at_ms);
    if (!tasks.length) return showPanelFeedback("schedule-list-feedback", "原清单中已无可执行的到期任务。");
    const lines = tasks.map(task => `${scheduleRouteLabel(task)}\n${schedulePermissionLabel(task)} · ${task.content}`);
    const accepted = await confirmConsoleAction(`运行 ${tasks.length} 项到期任务？`,
      view.filtered ? "仅运行当前筛选内列出的计划。其余计划仍按原定时间自动调度。"
        : "范围为当前工程。仅执行下列仍到期且配置未变的任务。", lines, "确认运行");
    if (!accepted || !projectRequestScopeCurrent(scope)) return;
    if (!sameFilters() || request !== scheduleRequestId) {
      return showPanelFeedback("schedule-list-feedback", "列表或筛选已变化，请重新核对到期任务。", true);
    }
    setBusy(button, true, "执行中");
    const result = await requestJson("/api/task-schedules/run-due/reviewed", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace_id: latest.workspace_id, tasks }),
    });
    if (!projectRequestScopeCurrent(scope)) return;
    const ran = (result.ran || []).filter(item => item.status === "executed").length;
    showPanelFeedback("schedule-list-feedback", `已执行 ${ran} 项 · 跳过或未完成 ${tasks.length - ran} 项`);
    await refreshTaskSchedules();
  } catch (error) {
    if (projectRequestScopeCurrent(scope)) showPanelFeedback("schedule-list-feedback", `执行失败 · ${error.message}`, true);
  } finally {
    setBusy(button, false);
    if (displayedScheduleView) updateDueButton(displayedScheduleView.view);
  }
}

async function taskScheduleHandleListClick(event) {
  const deleteButton = event.target.closest("[data-schedule-delete]");
  if (!deleteButton) {
    return;
  }
  const scheduleId = deleteButton.dataset.scheduleDelete;
  if (!scheduleId) {
    return;
  }
  const task = taskScheduleRegistry.tasks.find(item => item.id === scheduleId);
  const scope = projectRequestScope();
  if (!task || !await confirmConsoleAction("删除定时任务？", "删除后将停止后续调度。",
    [scheduleRouteLabel(task), `${schedulePermissionLabel(task)} · ${task.content}`], "删除计划", { destructive: true })) return;
  if (!projectRequestScopeCurrent(scope)) return;
  setBusy(deleteButton, true, "删除中");
  try {
    const registry = await requestJson(`/api/task-schedules/${encodeURIComponent(scheduleId)}`, {
      method: "DELETE",
    });
    if (!projectRequestScopeCurrent(scope)) return;
    scheduleRequestId++;
    taskScheduleRegistry = registry;
    taskRenderSchedules(taskScheduleRegistry);
    showPanelFeedback("schedule-list-feedback", `计划已删除 · ${scheduleTargetName(task)}`);
    if (deleteButton === document.activeElement || document.activeElement === document.body) {
      scheduleField("search")?.focus({ preventScroll: true });
    }
  } catch (error) {
    if (projectRequestScopeCurrent(scope)) showPanelFeedback("schedule-list-feedback", `删除失败 · ${error.message}`, true);
  } finally {
    setBusy(deleteButton, false);
  }
}

const GOAL_EVENT_NAMES = [
  "goal-created",
  "goal-plan-updated",
  "goal-paused",
  "goal-resumed",
  "goal-cancelled",
  "goal-phase-dispatched",
  "goal-loop-started",
  "goal-loop-stop-requested",
  "goal-loop-stopped",
  "goal-commander-review",
  "goal-role-consultation",
  "goal-role-risk",
  "goal-phase-verification-blocked",
  "goal-phase-verification-attention-required",
  "goal-phase-blocked-needs-replan",
  "goal-phase-replan-escalated",
  "goal-phase-verdict",
  "goal-phase-retry",
  "goal-phase-blocked",
  "goal-phase-unblocked",
  // GL-14：补齐 GL-08 刹车 / GL-12 续跑 / GL-13 人工确认的事件，
  // 让每次前进·回退·阻塞·刹车·人工介入都能在事件流里回看。
  "goal-phase-command-gate-failed",
  "goal-iteration-budget-exhausted",
  "goal-budget-raised",
  "goal-resumed-from-phase",
  "goal-phase-awaiting-ack",
  "goal-phase-ack-approved",
  "goal-phase-ack-rejected",
  "goal-context-compacted",
  "phase-started",
  "phase-completed",
  "failed",
  "paused",
  "completed",
  "iteration",
];
// HTTP/1 同源连接通常只有 6 槽：审批/视觉/语音最多 3 条，加 Goal 1 条，
// 保留模型流式和普通 API 各 1 条；其它 Goal 由 2 秒轮询补齐。
const GOAL_EVENT_STREAM_LIMIT = 1;
const GOAL_REFRESH_POLL_MS = 2000;
const GOAL_EVENT_STREAM_CLOSED_STATUSES = new Set(["completed", "cancelled", "paused", "failed", "skipped"]);

function goalIsOpen(goal = {}) {
  return Boolean(goal?.id) && !GOAL_EVENT_STREAM_CLOSED_STATUSES.has(String(goal.status || "").toLowerCase());
}

function goalEventStreamCandidates(goals = []) {
  return (goals || [])
    .slice()
    .sort((left, right) => goalUpdatedAt(right) - goalUpdatedAt(left))
    .filter((goal) => goalIsOpen(goal))
    .slice(0, GOAL_EVENT_STREAM_LIMIT);
}

function syncGoalEventSources(goals = []) {
  if (typeof EventSource === "undefined") {
    return;
  }
  const nextIds = new Set(goalEventStreamCandidates(goals).map((goal) => goal.id));
  goalEventSources.forEach((source, goalId) => {
    if (!nextIds.has(goalId)) {
      try { source.close(); } catch { /* ignore */ }
      goalEventSources.delete(goalId);
    }
  });
  nextIds.forEach((goalId) => {
    if (!goalEventSources.has(goalId)) {
      connectGoalEventSource(goalId);
    }
  });
}

function connectGoalEventSource(goalId) {
  const source = new EventSource(`/api/goals/${encodeURIComponent(goalId)}/events`);
  goalEventSources.set(goalId, source);
  GOAL_EVENT_NAMES.forEach((eventName) => {
    source.addEventListener(eventName, (event) => {
      handleGoalEventMessage(goalId, eventName, event);
      scheduleGoalEventRefresh();
    });
  });
  source.addEventListener("lagged", () => scheduleGoalEventRefresh());
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) {
      goalEventSources.delete(goalId);
    }
  };
}

function handleGoalEventMessage(goalId, eventName, event) {
  const data = parseGoalEventPayload(event);
  const dedupeId = goalEventMessageId(data) || `${goalId}:${eventName}:${data.created_at || ""}:${data.message || ""}`;
  if (seenGoalEventIds.has(dedupeId)) {
    return;
  }
  seenGoalEventIds.add(dedupeId);
  const stage = goalEventMessageText(goalId, eventName, data);
  if (!stage?.text) {
    return;
  }
  if (goalEventShouldFinalize(eventName, data)) {
    finalizeGoalConversation(goalId, data, stage);
    return;
  }
  refreshOpenGoalTaskChain(goalId);
}

function finalizeGoalConversation(goalId, data, stage) {
  removeGoalTransientMessages(goalId);
  addMessage({
    id: `goal-final-${goalId}-${data?.id || Date.now()}`,
    author: goalCommanderAuthor(goalId, data),
    text: goalFinalMessageText(goalId, data, stage),
    kind: "tool-summary",
    icon: "success",
    goalId,
    goalTransient: false,
  });
}

function removeGoalTransientMessages(goalId) {
  const list = chatMessageList();
  if (!list || !goalId) {
    return;
  }
  list
    .querySelectorAll(`[data-goal-id="${CSS.escape(goalId)}"][data-goal-transient="true"]`)
    .forEach((node) => node.remove());
}

function parseGoalEventPayload(event) {
  try {
    return event?.data ? JSON.parse(event.data) : {};
  } catch (error) {
    console.warn("Unable to parse goal event:", error, event?.data);
    return {};
  }
}

function goalEventMessageId(data) {
  return data?.id ? `goal-event-${data.id}` : "";
}

function goalEventMessageKind(eventName) {
  return ["goal-phase-dispatched", "phase-completed", "goal-loop-started", "goal-loop-stopped"].includes(eventName)
    ? "tool-summary"
    : "thought";
}

function goalEventMessageText(goalId, eventName, data = {}) {
  if (eventName === "hello") {
    return null;
  }
  const payload = data.payload || {};
  const role = payload.assigned_role || roleFromPhase(goalId, payload.phase_id) || "commander";
  const target = payload.assigned_session_id ? agentLabel(payload.assigned_session_id) : roleSessionLabel(goalId, role);
  const evidence = payload.evidence ? compactGoalText(payload.evidence, 320) : "";
  const lines = [];
  if (eventName === "goal-created") {
    lines.push("主控已接收用户请求，并识别为需要持续推进的目标任务。");
    lines.push(`目标：${goalTitle(goalId)}`);
  } else if (eventName === "goal-role-consultation") {
    lines.push("主控已进入目标模式，并载入当前角色配置。");
    lines.push(payload.roles_ready ? "角色配置已就绪，可以继续推进任务链。" : "部分目标角色尚未配置，需要用户确认。");
    if (payload.commander_display_name) {
      lines.push(`主控：${payload.commander_display_name}`);
    }
  } else if (eventName === "goal-plan-updated") {
    lines.push("主控已更新任务链，供规划、实施与验证角色依次移交。");
    lines.push(`目标：${goalTitle(goalId)}`);
  } else if (eventName === "goal-loop-started") {
    lines.push("主控已启动目标执行循环。");
    lines.push(`进度：${payload.completed_steps ?? 0}/${payload.max_steps ?? "-"}`);
  } else if (eventName === "goal-phase-dispatched" || eventName === "phase-started") {
    lines.push(`${goalRoleDisplay(role)}已接收当前阶段任务。`);
    if (payload.phase_id) {
      lines.push(`阶段：${payload.phase_id}`);
    }
    lines.push(`会话：${target || "未分配"}`);
    if (payload.handoff_id) {
      lines.push(`移交记录：${payload.handoff_id}`);
    }
  } else if (eventName === "phase-completed") {
    lines.push(`${goalRoleDisplay(role)}已完成当前阶段，并将结果交回主控。`);
    if (payload.phase_id) {
      lines.push(`阶段：${payload.phase_id}`);
    }
    if (evidence) {
      lines.push(`证据：${evidence}`);
    }
  } else if (eventName === "goal-commander-review") {
    lines.push("主控已检查角色可用性、依赖关系与任务风险。");
    if (data.message) {
      lines.push(compactGoalText(data.message, 220));
    }
  } else if (eventName === "goal-loop-stopped") {
    lines.push(payload.goal_status === "completed" ? "目标已完成，主控正在整理最终结果。" : "目标执行循环已停止。");
    lines.push(`进度：${payload.completed_steps ?? 0}/${payload.max_steps ?? "-"}`);
    if (data.message) {
      lines.push(compactGoalText(data.message, 220));
    }
  } else {
    if (data.message) {
      lines.push(compactGoalText(data.message, 240));
    }
  }
  if (!lines.length) {
    return null;
  }
  return {
    author: goalEventAuthor(goalId, eventName, data),
    text: lines.join("\n"),
    kind: goalEventMessageKind(eventName),
    icon: eventName === "phase-completed" ? "success" : "task-list",
  };
}

function goalEventShouldFinalize(eventName, data = {}) {
  const payload = data.payload || {};
  if (eventName !== "goal-loop-stopped") {
    return false;
  }
  const status = String(payload.goal_status || "").toLowerCase();
  return ["completed", "cancelled", "failed", "paused"].includes(status)
    || Boolean(payload.stop_requested)
    || /stop|fail|cancel|pause|interrupt/i.test(String(data.message || ""));
}

function goalEventAuthor(goalId, eventName, data = {}) {
  const payload = data?.payload || {};
  const role = payload.assigned_role || roleFromPhase(goalId, payload.phase_id);
  if (role) {
    return `目标角色 · ${goalRoleDisplay(role)}`;
  }
  return goalCommanderAuthor(goalId, data);
}

function goalCommanderAuthor(goalId, data = {}) {
  const payload = data?.payload || {};
  const commanderId = payload.commander_session_id || goalRoleRegistry.commander_session_id || activeSessionId;
  const label = payload.commander_display_name || (commanderId ? agentLabel(commanderId) : "");
  return label ? `${label}（主控）` : "目标主控";
}

function goalFinalMessageText(goalId, data = {}, stage = {}) {
  const goal = taskGoals.find((candidate) => candidate.id === goalId);
  const payload = data.payload || {};
  const phases = goal?.phases || [];
  const completed = phases.filter((phase) => phase.status === "completed").length;
  const artifacts = goalArtifacts(goal, payload);
  const status = payload.goal_status || goal?.status || "completed";
  const lines = [
    `目标摘要：${goal?.title || goalId}`,
    `状态：${goalStatusDisplay(status)}；阶段：${completed}/${phases.length || payload.max_steps || "-"}`,
  ];
  if (artifacts.length) {
    lines.push(`产物：${artifacts.join("、")}`);
  }
  if (stage?.text) {
    lines.push(compactGoalText(stage.text, 260));
  }
  lines.push("临时目标角色和任务范围记忆已清理，或已安排清理。");
  return lines.join("\n");
}

function goalArtifacts(goal, payload = {}) {
  const values = new Set();
  (goal?.phases || []).forEach((phase) => {
    (phase.output_artifacts || []).forEach((path) => values.add(path));
  });
  const evidence = String(payload.evidence || goal?.recent_events?.find((event) => event.event_type === "phase-completed")?.payload?.evidence || "");
  for (const match of evidence.matchAll(/(?:^|\s)([A-Za-z]:\\[^\s'"<>]+\.html|[\w./-]+\.html)(?=$|\s|[,.，。])/g)) {
    values.add(match[1]);
  }
  return Array.from(values).filter(Boolean);
}

function goalTitle(goalId) {
  return taskGoals.find((goal) => goal.id === goalId)?.title || goalId;
}

function roleFromPhase(goalId, phaseId) {
  if (!phaseId) {
    return "";
  }
  const goal = taskGoals.find((candidate) => candidate.id === goalId);
  return goal?.phases?.find((phase) => phase.id === phaseId)?.assigned_role || "";
}

function roleSessionLabel(goalId, role) {
  const goal = taskGoals.find((candidate) => candidate.id === goalId);
  const phase = goal?.phases?.find((item) => item.assigned_role === role);
  return phase?.assigned_session_display_name || (phase?.assigned_session_id ? agentLabel(phase.assigned_session_id) : "");
}

function goalRoleDisplay(role) {
  const normalized = String(role || "role").toLowerCase();
  const labels = {
    commander: "主控",
    planner: "规划者",
    implementer: "实施者",
    verifier: "验证者",
    role: "角色",
  };
  return labels[normalized] || String(role || "角色").replace(/[-_]+/g, " ");
}

function goalStatusDisplay(status) {
  const normalized = String(status || "").toLowerCase();
  const labels = {
    pending: "待开始",
    running: "进行中",
    paused: "已暂停",
    completed: "已完成",
    cancelled: "已取消",
    failed: "失败",
    skipped: "已跳过",
    blocked: "受阻",
  };
  return labels[normalized] || status || "未知";
}

function goalRiskDisplay(risk) {
  const normalized = String(risk || "normal").toLowerCase();
  const labels = {
    normal: "正常",
    low: "低风险",
    medium: "中风险",
    high: "高风险",
    critical: "严重风险",
    stuck: "受阻",
  };
  return labels[normalized] || risk || "正常";
}

function compactGoalText(text, maxLength = 240) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

function scheduleGoalEventRefresh() {
  if (goalEventRefreshTimer) {
    return;
  }
  goalEventRefreshTimer = window.setTimeout(() => {
    goalEventRefreshTimer = null;
    refreshGoals();
  }, 300);
}

function syncGoalRefreshPolling(goals = []) {
  if (goalRefreshPollTimer) {
    window.clearTimeout(goalRefreshPollTimer);
    goalRefreshPollTimer = null;
  }
  if (!(goals || []).some((goal) => goalIsOpen(goal))) {
    return;
  }
  goalRefreshPollTimer = window.setTimeout(() => {
    goalRefreshPollTimer = null;
    refreshGoals();
  }, GOAL_REFRESH_POLL_MS);
}

function closeGoalEventSources() {
  goalEventSources.forEach((source) => {
    try { source.close(); } catch { /* ignore */ }
  });
  goalEventSources.clear();
  if (goalEventRefreshTimer) {
    window.clearTimeout(goalEventRefreshTimer);
    goalEventRefreshTimer = null;
  }
  if (goalRefreshPollTimer) {
    window.clearTimeout(goalRefreshPollTimer);
    goalRefreshPollTimer = null;
  }
}

async function refreshProtectedPaths() {
  try {
    const data = await requestJson("/api/tools/protected-paths");
    taskProtectedRules = Array.isArray(data.rules) ? data.rules : [];
    taskRenderProtectedRules(taskProtectedRules);
  } catch (error) {
    taskRenderProtectedRules(taskProtectedRules, error);
  }
}

function closeTopChatPermissions({ focusSummary = false } = {}) {
  const details = document.querySelector(".top-chat-permissions");
  if (!details?.open) return;
  details.open = false;
  if (focusSummary) details.querySelector("summary")?.focus({ preventScroll: true });
}

function chatPermissionStatusKnown(roomId = activeChatRoomId) {
  return Boolean(roomId && projectWorkspaceScope && taskFullAccessStatus?.room_id === roomId
    && !taskFullAccessStatus.error && !taskFullAccessStatus.loading);
}

async function refreshFullAccessStatus() {
  const roomId = activeChatRoomId;
  if (chatPermissionInFlight?.room === roomId && projectRequestScopeCurrent(chatPermissionInFlight.scope)) return chatPermissionInFlight.promise;
  const scopeKey=projectRequestScope();
  const entry={room:roomId,scope:scopeKey,promise:null};
  entry.promise=loadFullAccessStatus().finally(()=>{if(chatPermissionInFlight===entry)chatPermissionInFlight=null;});
  chatPermissionInFlight=entry;
  return entry.promise;
}

async function loadFullAccessStatus() {
  const roomId = activeChatRoomId;
  const scope = projectRequestScope();
  const requestSerial = ++chatPermissionRequestSerial;
  if (!roomId) {
    closeTopChatPermissions();
    taskRenderFullAccessStatus({});
    return;
  }
  taskRenderFullAccessStatus({ room_id: roomId, loading: true });
  try {
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),10000);
    let status;try {status=await requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/permissions`,{signal:controller.signal});}finally{clearTimeout(timeout);}
    if (!chatPermissionRequestCurrent(roomId, scope, requestSerial)) return;
    taskRenderFullAccessStatus(status);
  } catch (error) {
    if (!chatPermissionRequestCurrent(roomId, scope, requestSerial)) return;
    taskRenderFullAccessStatus({ room_id: roomId, error: error.message });
  }
}

let chatPermissionRequestSerial = 0;
let chatDiagnosticsRequestSerial = 0;
let chatPermissionInFlight = null;
function chatDiagnosticsRequestCurrent(roomId, scope, serial) {
  return activeChatRoomId === roomId && projectRequestScopeCurrent(scope) && chatDiagnosticsRequestSerial === serial;
}
function chatPermissionRequestCurrent(roomId, scope, requestSerial) {
  return activeChatRoomId === roomId && projectRequestScopeCurrent(scope) && chatPermissionRequestSerial === requestSerial;
}

function focusPermissionEditor() {
  const panel = document.querySelector(".top-chat-permission-dialog");
  const target = panel.querySelector('select:enabled, [data-role="chat-permission-retry"]:not([hidden])')
    || panel.querySelector('[data-role="chat-permission-close"]');
  target.focus({preventScroll:true});
}

// 顶栏只显示服务端已确认的权限。下拉框的选择仅在本次展开期间有效。
function updatePermissionDraft(reset = false) {
  const panel = document.querySelector(".top-chat-permission-dialog");
  if (!panel) return;
  const field = role => panel.querySelector(`[data-role="chat-permission-${role}"]`);
  const select = field("select"), save = actionButtons.get("chat-permission-save");
  const status = taskFullAccessStatus;
  const known = chatPermissionStatusKnown(), busy = save.classList.contains("is-busy");
  const active = known && status.permission_profile === "full-access" && status.full_access === true;
  const profile = active ? "full-access" : "workspace-write";
  const room = chatRoomRegistry.rooms?.find(item => item.id === activeChatRoomId);
  const name = activeChatRoomId ? room?.name || (known && status.room_name) || activeChatRoomId : "尚未选择聊天室";
  field("room").textContent = name;
  field("room").title = name;
  field("current").textContent = known ? (active ? "已生效 · 完全访问" : "已生效 · 默认权限") : "尚未确认权限";
  if (reset || !known) select.value = known ? profile : "";
  const changed = known && select.value !== profile;
  const elevate = select.value === "full-access";
  select.disabled = !known || busy;
  field("reset").hidden = !changed || busy;
  field("retry").hidden = !activeChatRoomId || known || Boolean(status.loading) || busy;
  showPanelFeedback("chat-permission-error", "", false);
  panel.classList.toggle("is-risk", known && elevate);
  const hint = !activeChatRoomId ? "请先选择聊天室。"
    : !known ? status.loading ? "正在读取本聊天室的权限…" : "无法确认当前权限，请重新读取。"
    : changed && elevate ? "尚未生效。完全访问允许执行命令和写入工程外文件，需两次确认。应用重启后失效。"
    : changed ? "应用后将撤销本聊天室的完全访问权限。"
    : active ? "仅限本聊天室，应用重启后失效。选择默认权限可撤销。"
    : "仅更改本聊天室的权限。开启完全访问需要两次确认。";
  field("hint").textContent = hint + (known && status.dev_open_permissions
    ? " 工程调试权限已开放，桌面操作仍需本聊天室的完全访问授权。" : "");
  if (!busy) {
    save.textContent = changed ? (elevate ? "确认开启…" : "恢复默认权限") : "应用更改";
    save.dataset.label = save.textContent;
    save.disabled = !changed;
  }
  save.hidden = !known && !busy;
}

function taskRenderFullAccessStatus(status = {}) {
  const hasRoom = Boolean(activeChatRoomId);
  const known = hasRoom && Boolean(projectWorkspaceScope) && status.room_id === activeChatRoomId && !status.error && !status.loading;
  // 顶栏与授权详情描述当前聊天室已保存的授权；工程调试开放不等于 CU 房间授权。
  const active = known && status.permission_profile === "full-access" && status.full_access === true;
  setBindText("tasks.fullAccessStatus", !hasRoom ? "未选择聊天室" : !known ? (status.loading ? "加载中" : status.error ? "读取失败" : "状态未知") : active ? "已启用 · 完全访问" : "未启用 · 工作区范围");
  const permissionStatus = document.querySelector('[data-role="chat-permission-status"]');
  if (permissionStatus) {
    permissionStatus.textContent = !hasRoom ? "未选择" : !known ? (status.loading ? "加载中" : status.error ? "读取失败" : "状态未知") : active ? "完全访问" : "默认权限";
    permissionStatus.title = known && status.dev_open_permissions && !active
      ? "工程默认开放不代表当前聊天室已授权桌面操作；computer-use 仍需本聊天室的完全访问授权。"
      : permissionStatus.textContent;
  }
  const roomName = status.room_name || chatRoomRegistry.rooms?.find((item) => item.id === activeChatRoomId)?.name;
  const roomEl = document.querySelector('[data-role="authorization-selected-room"]');
  const scopeEl = document.querySelector('[data-role="authorization-scope"]');
  const riskEl = document.querySelector('[data-role="authorization-risk"]');
  if (roomEl) roomEl.textContent = hasRoom ? roomName || "当前聊天室" : "尚未选择聊天室";
  if (scopeEl) scopeEl.textContent = !hasRoom ? "尚未选择聊天室" : !known ? "权限状态未知" : active ? "当前聊天室可完全访问" : "当前聊天室限工作区访问";
  if (riskEl) {
    riskEl.textContent = !hasRoom
      ? "请选择聊天室后查看权限。"
      : !known
      ? "权限状态未知，已暂停更改；请刷新后重试。"
      : status.dev_open_permissions && !active
      ? "工程默认开放不代表当前聊天室已授权桌面操作；computer-use 需单独授予该聊天室完全访问。"
      : active
      ? "此聊天室已启用完全访问；可随时撤销，应用重启后自动恢复默认权限。"
      : "完全访问只在本次运行中对当前聊天室生效；启用后可执行任意命令和文件写入。";
  }
  const panel = document.querySelector(".task-full-access");
  panel?.classList.toggle("is-active", active);
  setWorkbenchMotionState("tasks", WORKBENCH_MOTION_STATES.tasks, active);
  const revoke = actionButtons.get("full-access-revoke");
  if (revoke && !revoke.classList.contains("is-busy")) {
    revoke.disabled = !known || !(status.full_access || status.permission_profile === "full-access");
  }
  const enable = actionButtons.get("full-access-enable");
  if (enable && !enable.classList.contains("is-busy")) enable.disabled = !known;
  taskFullAccessStatus = status;
  updatePermissionDraft(true);
  renderChatRightRailStatus();
}

async function saveChatRoomPermission(event) {
  const button = event?.currentTarget || actionButtons.get("chat-permission-save");
  const select = document.querySelector('[data-role="chat-permission-select"]');
  const roomId = activeChatRoomId;
  const scope = projectRequestScope();
  if (!roomId || !select || select.disabled || button?.disabled) {
    return;
  }
  if (!chatPermissionStatusKnown(roomId) || !scope.workspace) {
    addMessage({ author: "聊天室权限", text: "权限状态未知，请刷新后再保存。", kind: "thought", icon: "error-log" });
    return;
  }
  const selectedProfile = select.value === "full-access" ? "full-access" : "workspace-write";
  const currentProfile = taskFullAccessStatus.permission_profile || "workspace-write";
  if (selectedProfile === currentProfile) {
    taskRenderFullAccessStatus(taskFullAccessStatus);
    closeTopChatPermissions();
    return;
  }
  let riskAcknowledged = false;
  let confirmedTwice = false;
  if (selectedProfile === "full-access") {
    const serial = chatPermissionRequestSerial;
    const roomName = chatRoomRegistry.rooms?.find(item => item.id === roomId)?.name || taskFullAccessStatus.room_name || roomId;
    const valid = () => chatPermissionRequestCurrent(roomId, scope, serial) && chatPermissionStatusKnown(roomId)
      && select.value === selectedProfile && document.querySelector(".top-chat-permissions")?.open;
    riskAcknowledged = await confirmConsoleAction("允许完全访问？",
      "本聊天室将可以执行命令、写入工程外的文件，并在已配置时使用桌面操作。", [`聊天室　${roomName}`], "继续核对");
    if (!valid()) return;
    confirmedTwice = riskAcknowledged && await confirmConsoleAction("再次确认完全访问",
      "仍受工具审批和安全策略约束。可随时恢复默认权限，应用重启后授权失效。",
      [`聊天室　${roomName}`, workspaceDisplayPath(scope.workspace)], "开启完全访问");
    if (!valid()) return;
    if (!confirmedTwice) {
      updatePermissionDraft(true);
      select.focus();
      return;
    }
  }
  if (activeChatRoomId !== roomId || !projectRequestScopeCurrent(scope)) return;
  const requestSerial = ++chatPermissionRequestSerial;
  chatPermissionInFlight=null;
  setBusy(button, true, "保存中");
  updatePermissionDraft();
  let saveError = "";
  try {
    const status = await requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/permissions`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expected_workspace: scope.workspace,
        permission_profile: selectedProfile,
        risk_acknowledged: riskAcknowledged,
        confirmed_twice: confirmedTwice,
      }),
    });
    if (!chatPermissionRequestCurrent(roomId, scope, requestSerial)) {
      if (activeChatRoomId === roomId && projectRequestScopeCurrent(scope)) void refreshFullAccessStatus();
      return;
    }
    taskRenderFullAccessStatus(status);
    closeTopChatPermissions({focusSummary:true});
    if (["skills","plugin-market"].includes(chatToolWindowId)) void refreshQuickCatalogWindow(chatToolWindowId);
    await refreshToolAudit();
  } catch (error) {
    if (!chatPermissionRequestCurrent(roomId, scope, requestSerial)) return;
    saveError = `权限保存失败。${error.message}`;
    await refreshFullAccessStatus();
  } finally {
    setBusy(button, false);
    updatePermissionDraft(true);
    if (saveError && activeChatRoomId === roomId && projectRequestScopeCurrent(scope)) {
      if (document.querySelector(".top-chat-permissions")?.open) {
        showPanelFeedback("chat-permission-error", saveError, true);
        if (document.activeElement === document.body) focusPermissionEditor();
      } else window.CoolzhuChatExperience?.report(saveError);
    }
  }
}

async function refreshChatRoomDiagnosticsPreferences() {
  const roomId = activeChatRoomId;
  const scope = projectRequestScope();
  const requestSerial = ++chatDiagnosticsRequestSerial;
  if (!roomId) {
    activeChatRoomDiagnostics = { enabled: true, auto_refresh: false, show_stream_interrupts: true, show_details: true };
    return activeChatRoomDiagnostics;
  }
  try {
    const diagnostics = await requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/diagnostics`);
    if (!chatDiagnosticsRequestCurrent(roomId, scope, requestSerial)) return activeChatRoomDiagnostics;
    activeChatRoomDiagnostics = diagnostics;
    if (activeChatRoomDiagnostics.enabled && activeChatRoomDiagnostics.auto_refresh) {
      void diagnosticsWindowRefresh({ silent: true });
    }
  } catch (error) {
    if (!chatDiagnosticsRequestCurrent(roomId, scope, requestSerial)) return activeChatRoomDiagnostics;
    console.warn("聊天室诊断偏好读取失败", error);
  }
  return activeChatRoomDiagnostics;
}

async function openChatRoomDiagnosticsSettings(event) {
  const button = event?.currentTarget || actionButtons.get("chat-room-diagnostics");
  const roomId = activeChatRoomId;
  const scope = projectRequestScope();
  if (!roomId || !scope.workspace) {
    addMessage({ author: "聊天室诊断", text: "请先选择聊天室。", kind: "thought", icon: "error-log" });
    return;
  }
  const requestSerial = ++chatDiagnosticsRequestSerial;
  setBusy(button, true, "读取中");
  try {
    const [data, permission] = await Promise.all([
      requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/diagnostics`),
      requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/permissions`),
    ]);
    if (!chatDiagnosticsRequestCurrent(roomId, scope, requestSerial)) return;
    document.querySelector(".chat-room-diagnostics-modal")?.remove();
    const modal = document.createElement("div");
    modal.className = "task-chain-modal chat-room-diagnostics-modal";
    modal.innerHTML = `
      <div class="task-chain-dialog" role="dialog" aria-modal="true" aria-label="聊天室诊断设置">
        <header><strong>聊天室诊断设置</strong><button type="button" class="mini-button" data-diagnostics-close>关闭</button></header>
        <p>设置仅保存到当前聊天室，不会开启完全访问或改变工具审批。</p>
        <label><input type="checkbox" data-diagnostics-field="enabled" ${data.enabled ? "checked" : ""}> 启用聊天室诊断</label>
        <label><input type="checkbox" data-diagnostics-field="auto_refresh" ${data.auto_refresh ? "checked" : ""}> 切换聊天室时自动刷新</label>
        <label><input type="checkbox" data-diagnostics-field="show_stream_interrupts" ${data.show_stream_interrupts ? "checked" : ""}> 显示流式中断原因</label>
        <label><input type="checkbox" data-diagnostics-field="show_details" ${data.show_details ? "checked" : ""}> 显示详细检查项</label>
        <hr>
        <strong>聊天室有效能力（只会收紧全局配置）</strong>
        <label><input type="checkbox" data-diagnostics-field="real_llm_enabled" ${data.real_llm_enabled ? "checked" : ""}> 允许真实模型调用</label>
        <label><input type="checkbox" data-diagnostics-field="llm_tools_enabled" ${data.llm_tools_enabled ? "checked" : ""}> 允许模型工具调用</label>
        <label><input type="checkbox" data-diagnostics-field="computer_use_enabled" ${data.computer_use_enabled ? "checked" : ""}> 允许计算机操作（仍需审批）</label>
        <label>文件读写/命令权限档位<select data-diagnostics-permission>
          <option value="workspace-write" ${(permission.permission_profile || "workspace-write") === "workspace-write" ? "selected" : ""}>工作区写入（默认）</option>
          <option value="full-access" ${permission.permission_profile === "full-access" ? "selected" : ""}>完全访问（双重确认与审批）</option>
        </select></label>
        <small>完全访问不会由此弹窗静默开启，必须再次确认风险并通过权限闸门。</small>
        <footer><span data-role="diagnostics-save-status">未保存</span><button type="button" class="mini-button is-primary-control" data-diagnostics-save>保存</button></footer>
      </div>`;
    const close = () => modal.remove();
    modal.addEventListener("click", (click) => {
      if (click.target === modal || click.target.closest("[data-diagnostics-close]")) close();
    });
    modal.querySelector("[data-diagnostics-save]")?.addEventListener("click", async (saveEvent) => {
      const saveButton = saveEvent.currentTarget;
      const status = modal.querySelector('[data-role="diagnostics-save-status"]');
      if (!modal.isConnected || activeChatRoomId !== roomId || !projectRequestScopeCurrent(scope)) {
        close();
        return;
      }
      const saveSerial = ++chatDiagnosticsRequestSerial;
      const payload = {};
      modal.querySelectorAll("[data-diagnostics-field]").forEach((input) => {
        payload[input.dataset.diagnosticsField] = Boolean(input.checked);
      });
      setBusy(saveButton, true, "保存中");
      try {
        const saved = await requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/diagnostics`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!chatDiagnosticsRequestCurrent(roomId, scope, saveSerial)) {
          close();
          return;
        }
        const permissionSelect = modal.querySelector("[data-diagnostics-permission]");
        if (permissionSelect && permissionSelect.value !== (permission.permission_profile || "workspace-write")) {
          const selectedProfile = permissionSelect.value;
          const riskAck = selectedProfile === "full-access" && window.confirm("确认将当前聊天室权限提升为完全访问？这会允许更广泛的文件和命令操作。");
          const confirmedTwice = selectedProfile === "full-access" && riskAck && window.confirm("再次确认：完全访问仍受工具审批和安全策略约束，是否继续？");
          if (selectedProfile === "full-access" && (!riskAck || !confirmedTwice)) {
            throw new Error("完全访问未完成双重确认，已保持原权限");
          }
          if (!chatDiagnosticsRequestCurrent(roomId, scope, saveSerial)) {
            close();
            return;
          }
          const permissionStatus = await requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/permissions`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expected_workspace: scope.workspace, permission_profile: selectedProfile, risk_acknowledged: riskAck, confirmed_twice: confirmedTwice }),
          });
          if (!chatDiagnosticsRequestCurrent(roomId, scope, saveSerial)) {
            close();
            if (activeChatRoomId === roomId && projectRequestScopeCurrent(scope)) void refreshFullAccessStatus();
            return;
          }
          taskRenderFullAccessStatus(permissionStatus);
        }
        activeChatRoomDiagnostics = saved;
        if (status) status.textContent = `已保存 · ${new Date((saved.updated_at || Date.now())).toLocaleTimeString()}`;
        refreshAuthorizationSelectedRoom();
      } catch (error) {
        if (!chatDiagnosticsRequestCurrent(roomId, scope, saveSerial)) {
          close();
          return;
        }
        if (status) status.textContent = `保存失败：${error.message}`;
        void refreshFullAccessStatus();
      } finally {
        setBusy(saveButton, false);
      }
    });
    document.body.append(modal);
  } catch (error) {
    if (!chatDiagnosticsRequestCurrent(roomId, scope, requestSerial)) return;
    addMessage({ author: "聊天室诊断", text: `读取诊断设置失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

async function enableFullAccessGrant(event) {
  const button = event?.currentTarget || actionButtons.get("full-access-enable");
  const roomId = activeChatRoomId;
  const scope = projectRequestScope();
  if (!roomId) {
    addMessage({ author: "工具权限", text: "请先选择聊天室，再启用完全访问。", kind: "thought", icon: "error-log" });
    return;
  }
  if (!chatPermissionStatusKnown(roomId) || !scope.workspace) {
    addMessage({ author: "工具权限", text: "权限状态未知，请刷新后再授权。", kind: "thought", icon: "error-log" });
    return;
  }
  const roomName = chatRoomRegistry.rooms?.find((item) => item.id === roomId)?.name || roomId;
  const ok = window.confirm(`确认向聊天室“${roomName}”授予持续有效的完全访问权限？撤销前，该聊天室可执行任意命令和文件写入。`);
  if (!ok) {
    return;
  }
  const confirmedTwice = window.confirm(`请再次确认聊天室“${roomName}”的完全访问权限。应用重启后此权限失效，需重新确认。`);
  if (!confirmedTwice) {
    return;
  }
  if (activeChatRoomId !== roomId || !projectRequestScopeCurrent(scope)) return;
  const requestSerial = ++chatPermissionRequestSerial;
  setBusy(button, true, "授权中");
  try {
    const status = await requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/permissions`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expected_workspace: scope.workspace,
        permission_profile: "full-access",
        confirmed_twice: confirmedTwice,
        risk_acknowledged: ok,
      }),
    });
    if (!chatPermissionRequestCurrent(roomId, scope, requestSerial)) {
      if (activeChatRoomId === roomId && projectRequestScopeCurrent(scope)) void refreshFullAccessStatus();
      return;
    }
    taskRenderFullAccessStatus(status);
    closeTopChatPermissions();
    await refreshToolAudit();
  } catch (error) {
    if (!chatPermissionRequestCurrent(roomId, scope, requestSerial)) return;
    addMessage({ author: "工具权限", text: `完全访问授权失败：${error.message}`, kind: "thought", icon: "error-log" });
    void refreshFullAccessStatus();
  } finally {
    setBusy(button, false);
    if (button) button.disabled = !chatPermissionStatusKnown();
  }
}

async function revokeFullAccessGrant(event) {
  const button = event?.currentTarget || actionButtons.get("full-access-revoke");
  const roomId = activeChatRoomId;
  const scope = projectRequestScope();
  if (!roomId || !chatPermissionStatusKnown(roomId) || !scope.workspace) {
    addMessage({ author: "工具权限", text: "权限状态未知，请刷新后再撤销。", kind: "thought", icon: "error-log" });
    return;
  }
  const requestSerial = ++chatPermissionRequestSerial;
  setBusy(button, true, "撤销中");
  try {
    const status = await requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/permissions`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_workspace: scope.workspace, permission_profile: "workspace-write" }),
    });
    if (!chatPermissionRequestCurrent(roomId, scope, requestSerial)) {
      if (activeChatRoomId === roomId && projectRequestScopeCurrent(scope)) void refreshFullAccessStatus();
      return;
    }
    taskRenderFullAccessStatus(status);
    closeTopChatPermissions();
    await refreshToolAudit();
  } catch (error) {
    if (!chatPermissionRequestCurrent(roomId, scope, requestSerial)) return;
    addMessage({ author: "工具权限", text: `完全访问撤销失败：${error.message}`, kind: "thought", icon: "error-log" });
    void refreshFullAccessStatus();
  } finally {
    setBusy(button, false);
    if (button) button.disabled = !chatPermissionStatusKnown()
      || !(taskFullAccessStatus.full_access || taskFullAccessStatus.permission_profile === "full-access");
  }
}

function taskUpsertApproval(record) {
  if (!record?.call_id || !approvalRecordMatchesActiveScope(record)) {
    return;
  }
  const index = taskPendingApprovals.findIndex((item) => item.call_id === record.call_id);
  if (index >= 0) {
    taskPendingApprovals.splice(index, 1, record);
  } else {
    taskPendingApprovals.unshift(record);
  }
  taskRenderApprovals(taskPendingApprovals);
}

// 任务卡片审批徽标：仅有待审批工具调用时显示并高亮，否则隐藏（瘦身后的三层结构辅助层）。
function renderTaskCardApprovalBadge(pending = []) {
  const badge = document.querySelector('[data-role="task-summary-approval-badge"]');
  if (!badge) {
    return;
  }
  const count = Array.isArray(pending) ? pending.length : 0;
  badge.hidden = count === 0;
  badge.classList.toggle("is-active", count > 0);
  const label = badge.querySelector('[data-bind="approval.decisionLabel"]');
  if (label && count > 0) {
    const decision = pending[0]?.permission?.decision;
    label.textContent = taskPermissionDecisionDisplay(decision);
  }
}

function taskRenderApprovals(pending = []) {
  const normalizedPending = (Array.isArray(pending) ? pending : [])
    .filter(approvalRecordMatchesActiveScope);
  const list = document.querySelector('[data-role="task-approval-list"]');
  setBindText("tasks.pendingCount", String(normalizedPending.length));
  renderTaskCardApprovalBadge(normalizedPending);
  const runtimeTasks = mergedRuntimeTaskItems();
  const visibleGoals = taskCardVisibleGoals(taskGoals, runtimeTasks);
  const snapshot = taskStatusSnapshot(visibleGoals, runtimeTasks);
  syncChatTaskFeedback({
    completed: snapshot.completed,
    failed: snapshot.failed,
    pendingApprovalCount: normalizedPending.length,
    compareTaskCounts: false,
  });
  if (!list) {
    return;
  }
  list.replaceChildren();
  if (!normalizedPending.length) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = "暂无待审批工具调用。";
    list.append(empty);
    return;
  }
  normalizedPending.forEach((record) => {
    const item = document.createElement("article");
    item.className = "task-window-approval-item";
    item.dataset.callId = record.call_id || "";
    const perm = record.permission || {};
    const paths = Array.isArray(perm.affected_paths) ? perm.affected_paths.join(", ") : "";
    item.innerHTML = `
      <header>
        <strong>${escapeHtml(record.tool_name || "-")}</strong>
        <span>${escapeHtml(taskPermissionDecisionDisplay(perm.decision))}</span>
      </header>
      <p>${escapeHtml(record.input_summary || perm.reason || "等待用户授权")}</p>
      <dl>
        <dt>调用方</dt><dd>${escapeHtml(record.caller || "-")}</dd>
        <dt>风险</dt><dd>${escapeHtml(perm.risk || perm.required_permission || "-")}</dd>
        <dt>命中规则</dt><dd>${escapeHtml(perm.protected_match || "-")}</dd>
        <dt>相关路径</dt><dd>${escapeHtml(paths || "-")}</dd>
      </dl>
      <div class="task-window-approval-actions">
        <button type="button" data-approval-action="reject"><img src="${CHAT_APPROVAL_CONTROL_ICON_PATHS.reject}" alt="" aria-hidden="true" /><span>拒绝</span></button>
        <button type="button" data-approval-action="approve-once"><img src="${CHAT_APPROVAL_CONTROL_ICON_PATHS.once}" alt="" aria-hidden="true" /><span>授权本次</span></button>
        <button type="button" data-approval-action="approve-session"><img src="${CHAT_APPROVAL_CONTROL_ICON_PATHS.rule}" alt="" aria-hidden="true" /><span>授权本会话</span></button>
      </div>
    `;
    list.append(item);
  });
}

function taskPermissionDecisionDisplay(decision) {
  const normalized = String(decision || "").toLowerCase();
  const labels = {
    pending: "待审批",
    approve: "已批准",
    approved: "已批准",
    reject: "已拒绝",
    rejected: "已拒绝",
    allow: "允许",
    deny: "拒绝",
    "require-confirm": "需要确认",
  };
  return labels[normalized] || decision || "待审批";
}

function chatTaskStatusKey(status) {
  const normalized = String(status || "").toLowerCase();
  if (["complete", "completed", "success", "succeeded", "done"].includes(normalized)) {
    return "completed";
  }
  if (["blocked", "obstructed", "stuck"].includes(normalized)) {
    return "blocked";
  }
  if (["awaiting", "awaiting-human", "awaiting_human", "human_ack", "human-ack"].includes(normalized)) {
    return "awaiting";
  }
  if (["failed", "error", "rejected"].includes(normalized)) {
    return "failed";
  }
  if (["running", "active", "in-progress", "in_progress", "inprogress"].includes(normalized)) {
    return "running";
  }
  if (["paused"].includes(normalized)) {
    return "paused";
  }
  if (["cancelled", "canceled"].includes(normalized)) {
    return "cancelled";
  }
  if (["skipped"].includes(normalized)) {
    return "skipped";
  }
  return "pending";
}

function chatTaskStatusLabel(status) {
  const labels = {
    running: "运行中",
    pending: "排队中",
    completed: "已完成",
    failed: "失败",
    blocked: "受阻",
    awaiting: "待确认",
    paused: "已暂停",
    cancelled: "已取消",
    skipped: "已跳过",
  };
  return labels[chatTaskStatusKey(status)] || "排队中";
}

function chatTaskExecutorLabel(task = {}) {
  const key = String(task.owner_agent || "").toLowerCase();
  const raw = String(task.executor_agent || task.owner_agent || "运行任务").trim();
  const labels = {
    "realtime-session": "实时会话",
    "vision-realtime": "实时视觉检测",
    "video-generation": "视频生成",
    "realtime vision voice session": "实时视觉语音会话",
    "realtime vision detector": "实时视觉检测",
  };
  return labels[key] || labels[raw.toLowerCase()] || raw;
}

function chatTaskRuntimeDisplayTitle(task = {}) {
  const rawTitle = String(task.title || task.name || "").trim();
  const normalizedTitle = rawTitle.toLowerCase();
  const executorLabel = chatTaskExecutorLabel(task);
  const knownTitles = {
    "realtime-session": "实时会话",
    "realtime session": "实时会话",
    "realtime vision voice session": "实时视觉语音会话",
    "realtime vision detector": "实时视觉检测",
    "vision-realtime": "实时视觉检测",
    "video-generation": "视频生成",
    "video generation": "视频生成",
  };
  if (knownTitles[normalizedTitle]) {
    return knownTitles[normalizedTitle];
  }
  return rawTitle || executorLabel;
}

function chatTaskValueLabel(value, key = "", fallbackStatus = "") {
  const rawValue = value === null || value === undefined || String(value).trim() === "" ? "-" : String(value).trim();
  const normalized = rawValue.toLowerCase();
  const labels = {
    idle: "空闲",
    pending: "排队中",
    running: "运行中",
    active: "运行中",
    completed: "已完成",
    complete: "已完成",
    succeeded: "已完成",
    failed: "失败",
    rejected: "已拒绝",
    blocked: "受阻",
    awaiting: "待确认",
    paused: "已暂停",
    cancelled: "已取消",
    canceled: "已取消",
    skipped: "已跳过",
    reserved: "待启动",
    warming: "准备中",
    listening: "监听中",
    speaking: "播报中",
    stopped: "已停止",
    degraded: "受限运行",
    confirmed: "已确认",
    half_duplex_guarded: "受控半双工",
    full_streaming: "全流式",
    reserved_realtime_perception: "待启动·实时视觉检测",
    "delta-ok": "增量可用",
    "reachable-no-chunk": "可达但无分块",
    segmented_tts_queue: "分段语音队列",
    chunked_tts_stream: "分块流式语音",
    available: "可用",
    unavailable: "不可用",
    configured: "已配置",
    "configured-unreachable": "已配置但不可达",
    "not-configured": "未配置",
    not_configured: "未配置",
    "not-run": "未检测",
    not_run: "未检测",
    "(not configured)": "未配置",
    "(not-configured)": "未配置",
    "not configured": "未配置",
    "not-recorded": "未记录",
    recorded: "已记录",
    exists: "存在",
    missing: "缺失",
    reachable: "可达",
    high: "高",
    medium: "中",
    low: "低",
    safe: "安全",
    quiet: "安静",
    "-": "未提供",
    none: "无",
    "null": "无",
    "true": "是",
    "false": "否",
    yes: "是",
    no: "否",
    offline: "离线",
    unknown: "未知",
    guarded: "受控",
    off: "关闭",
  };
  const keyName = String(key || "").trim().toLowerCase();
  if ([
    "state",
    "mode",
    "action",
    "status",
    "substate",
    "vision_state",
    "audio_in_state",
    "reasoning_state",
    "audio_out_state",
    "barge_in_state",
    "playback",
    "transport",
  ].includes(keyName)) {
    return labels[normalized] || chatTaskStatusLabel(fallbackStatus || "running") || "处理中";
  }
  if (keyName === "risk" || keyName === "decision") {
    return labels[normalized] || "未知";
  }
  return labels[normalized] || rawValue;
}

function chatTaskRuntimeSummary(task = {}) {
  const executor = chatTaskRuntimeDisplayTitle(task);
  const raw = String(task.summary || "").trim();
  const elapsed = formatTaskElapsed(task.startedAt);
  if (!raw) {
    return `${executor}：${chatTaskStatusLabel(task.status)} · 已耗时 ${elapsed}`;
  }
  if (raw.includes("=")) {
    const keyLabels = {
      state: "状态",
      mode: "模式",
      action: "动作",
      status: "状态",
      tool: "工具",
      backend: "检测后端",
      model: "检测模型",
      endpoint: "服务地址",
      service: "服务状态",
      model_path: "模型路径",
      exists: "路径状态",
      launcher: "启动方式",
      profile: "运行配置",
      showui: "ShowUI 状态",
      uidetr: "UI-DETR 状态",
      tts: "语音合成",
      transport: "传输方式",
      index_tts: "IndexTTS",
      streaming_tts: "流式语音",
      source: "来源",
      playback: "播放状态",
      duration_ms: "耗时",
      next: "下一步",
      frames: "帧数",
      elements: "元素",
      segments: "片段",
      bytes: "字节数",
      payload_chunks: "载荷分块",
      partial: "局部转写",
      partial_provider: "识别提供方",
      last_asr_text: "最近转写",
      agent: "执行 Agent",
      text: "文本",
      delta_count: "增量数",
      first_delta_ms: "首增量耗时",
      evidence: "证据",
      risk: "风险",
      decision: "决策",
      retry: "重试次数",
      error: "错误",
      reason: "原因",
      message: "说明",
    };
    const parsedDetails = raw
      .split(/\s+\/\s+|\s*;\s*/)
      .map((part) => part.match(/^([a-z_]+)=(.*)$/i))
      .filter((match) => match && keyLabels[match[1].toLowerCase()]);
    const uniqueDetails = [];
    const seenKeys = new Set();
    parsedDetails.forEach((match) => {
      const key = match[1].toLowerCase();
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        uniqueDetails.push(match);
      }
    });
    const priorityKeys = ["error", "reason", "message"];
    const prioritizedDetails = priorityKeys
      .map((key) => uniqueDetails.find((match) => match[1].toLowerCase() === key))
      .filter(Boolean);
    const details = [
      ...prioritizedDetails,
      ...uniqueDetails.filter((match) => !priorityKeys.includes(match[1].toLowerCase())),
    ]
      .slice(0, 3)
      .map((match) => `${keyLabels[match[1].toLowerCase()]}：${chatTaskValueLabel(match[2], match[1], task.status)}`);
    return `${executor}：${details.length ? details.join(" · ") : chatTaskStatusLabel(task.status)} · 已耗时 ${elapsed}`;
  }
  return `${executor}：${compactGoalText(raw, 104)} · 已耗时 ${elapsed}`;
}

function taskChainReadableDetailText(value, fallbackStatus = "") {
  const raw = String(value || "").trim();
  if (!raw || !raw.includes("=")) {
    return raw;
  }
  const labels = {
    state: "状态",
    mode: "模式",
    action: "动作",
    status: "状态",
    phase: "阶段",
    role: "角色",
    route: "路由原因",
    retry: "重试次数",
    verdict: "结论",
    reason: "原因",
    progress: "进度",
    evidence: "证据",
    backend: "检测后端",
    model: "检测模型",
    endpoint: "服务地址",
    frames: "帧数",
    elements: "元素",
    segments: "片段",
    payload_chunks: "载荷分块",
    model_probe: "模型探测",
  };
  return raw
    .split(/\s+\/\s+|\s*;\s*/)
    .map((part) => {
      const match = part.match(/^([a-z_]+)=(.*)$/i);
      if (!match) return String(part || "").replace(/=/g, "：");
      const key = match[1].toLowerCase();
      return `${labels[key] || "运行细节"}：${chatTaskValueLabel(match[2], key, fallbackStatus)}`;
    })
    .filter(Boolean)
    .join(" · ");
}

function taskRenderProtectedRules(rules = [], error = null) {
  const list = document.querySelector('[data-role="task-protected-rules"]');
  setBindText("tasks.protectedCount", String(rules.length));
  if (!list) {
    return;
  }
  list.replaceChildren();
  if (error) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = `受保护路径规则加载失败：${error.message}`;
    list.append(empty);
    return;
  }
  if (!rules.length) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = "暂无受保护路径规则。";
    list.append(empty);
    return;
  }
  rules.slice(0, 12).forEach((rule) => {
    const item = document.createElement("article");
    item.className = "task-protected-rule";
    item.innerHTML = `
      <strong>${escapeHtml(rule.id || "-")}</strong>
      <code>${escapeHtml(rule.glob || "-")}</code>
      <small>${escapeHtml(rule.access || "any")}</small>
    `;
    list.append(item);
  });
}

function approvalHandleTaskListClick(event) {
  const action = event.target.closest("[data-approval-action]")?.dataset.approvalAction;
  const item = event.target.closest("[data-call-id]");
  if (!action || !item?.dataset.callId) {
    return;
  }
  toolApproval.activeCallId = item.dataset.callId;
  toolApproval.activeRecord = taskPendingApprovals.find(
    (record) => record.call_id === toolApproval.activeCallId,
  ) || null;
  if (action === "reject") {
    respondToApproval("reject");
    return;
  }
  respondToApproval("approve", action === "approve-session" ? "session" : "once");
}

async function createGoalRecord(title, roomId, scope) {
  const result = await requestJson("/api/goals", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title, chat_room_id: roomId, max_iterations: 20, background: true,
      completion_condition: { type: "UserConfirm" },
    }),
  });
  if (!projectRequestScopeCurrent(scope)) return null;
  const goal = result.goal;
  if (!goal?.id || (goal.chat_room_id && goal.chat_room_id !== roomId)) {
    throw new Error("未能核对返回的目标，请刷新目标列表。");
  }
  taskScheduleGoalRegistry = {
    ...taskScheduleGoalRegistry,
    goals: [goal, ...(taskScheduleGoalRegistry.goals || []).filter(item => item.id !== goal.id)],
    loadError: null,
  };
  renderTaskScheduleGoalOptions();
  return goal;
}

async function taskCreateGoal() {
  const input = document.querySelector('[data-role="goal-consult-title"]');
  const button = actionButtons.get("goal-create");
  if (!input || button.disabled) return;
  const title = input.value.trim();
  if (!title) {
    showPanelFeedback("goal-create-feedback", "请填写目标标题。", true);
    input.focus();
    return;
  }
  if (!activeChatRoomId) return showPanelFeedback("goal-create-feedback", "请先选择聊天室。", true);
  const scope = projectRequestScope();
  setBusy(button, true, "创建中");
  input.readOnly = true;
  try {
    const goal = await createGoalRecord(title, activeChatRoomId, scope);
    if (!goal) return;
    input.value = "";
    showPanelFeedback("goal-create-feedback", `已创建目标 · ${goal.title || title}`);
    await refreshGoals();
  } catch (error) {
    if (projectRequestScopeCurrent(scope)) showPanelFeedback("goal-create-feedback", `创建失败 · ${error.message}`, true);
  } finally {
    input.readOnly = false;
    setBusy(button, false);
  }
}

function initScheduleGoalDialog() {
  const dialog = document.querySelector('[data-role="schedule-goal-dialog"]');
  if (!dialog) return;
  const input = dialog.querySelector("input");
  const cancel = dialog.querySelector('button[type="button"]');
  const submit = dialog.querySelector('button[type="submit"]');
  let context = null;
  scheduleField("new-goal").addEventListener("click", () => {
    const room = chatRoomRegistry.rooms.find(item => item.id === activeChatRoomId);
    if (!room) return showScheduleFeedback("请先选择目标所属的聊天室。", true, "goal");
    context = { scope: projectRequestScope(), roomId: room.id };
    dialog.querySelector("#schedule-goal-room").textContent = `所属聊天室 · ${room.name || room.id}`;
    input.value = "";
    showPanelFeedback("schedule-goal-feedback", "");
    dialog.showModal();
    input.focus();
  });
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (submit.disabled) event.preventDefault(); });
  dialog.querySelector("form").addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled || !context) return;
    const { scope, roomId } = context;
    const title = input.value.trim();
    if (!title) {
      showPanelFeedback("schedule-goal-feedback", "请填写目标标题。", true);
      input.focus();
      return;
    }
    if (!projectRequestScopeCurrent(scope) || roomId !== activeChatRoomId) {
      dialog.close();
      return showScheduleFeedback("聊天室已变化，请重新选择。", true, "goal");
    }
    setBusy(submit, true, "创建中");
    cancel.disabled = input.readOnly = true;
    try {
      const goal = await createGoalRecord(title, roomId, scope);
      if (!goal) return;
      dialog.close();
      void refreshGoals();
      if (roomId !== activeChatRoomId || scheduleField("task-kind").value !== "goal") {
        return showScheduleFeedback("目标已保存。当前聊天室或类型已变化，请手动选择目标。", true);
      }
      scheduleField("goal").value = goal.id;
      scheduleDraftEdited = true;
      updateScheduleSummary();
      showScheduleFeedback(`已绑定「${goal.title || title}」，计划尚未创建。`, false, "goal");
    } catch (error) {
      if (projectRequestScopeCurrent(scope)) showPanelFeedback("schedule-goal-feedback", `创建失败 · ${error.message}`, true);
    } finally {
      cancel.disabled = input.readOnly = false;
      setBusy(submit, false);
    }
  });
}

function goalPhaseNote(goal, phase, complete) {
  const dialog = document.createElement("dialog");
  dialog.className = "console-action-review goal-phase-note";
  const title = complete ? "完成阶段" : "拒绝阶段";
  dialog.setAttribute("aria-label", title);
  dialog.innerHTML = `<h2>${title}</h2><p></p>
    <label>${complete ? "完成证据" : "拒绝理由（选填）"}<textarea rows="3"></textarea></label>
    <footer><button type="button" value="cancel" autofocus>取消</button>
    <button type="button" value="accept">${complete ? "确认完成" : "确认拒绝"}</button></footer>`;
  dialog.querySelector("p").textContent = `${goal.title || goal.id} · ${phase.title || phase.id}`;
  const note = dialog.querySelector("textarea");
  for (const button of dialog.querySelectorAll("button")) {
    button.addEventListener("click", () => dialog.close(button.value));
  }
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "accept" ? note.value.trim() : null);
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    note.focus();
  });
}

function goalActionFeedback(goalId, message, error = false) {
  const host = document.querySelector('[data-role="goal-consult-list"]');
  const item = Array.from(host?.children || []).find(node => node.dataset.goalId === goalId);
  const chain = document.querySelector(".goal-chain-modal");
  const targets = [item, chain?.dataset.goalId === goalId && chain].filter(Boolean);
  if (!targets.length) return showPanelFeedback("goal-create-feedback", message, error);
  for (const target of targets) {
    const status = target.querySelector(".goal-action-feedback");
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("is-error", error);
  }
}

function goalActionResult(action, result, label) {
  if (action === "goal-status") return [goalStatusDisplay(result.goal?.status), result.latest_event?.message].filter(Boolean).join(" · ");
  if (action === "loop-status") {
    const state = result.stop_requested && result.running ? "正在停止" : result.running ? "运行中" : "未运行";
    return [`循环${state}`, `${result.completed_steps || 0} / ${result.max_steps || 0} 步`, result.stopped_reason].filter(Boolean).join(" · ");
  }
  if (action === "commander-review") {
    return [result.pause_recommended ? "审查建议暂停" : "已审查", ...(result.blocking_reasons || [])].join(" · ");
  }
  if (action === "run-all") return [`已执行 ${result.runs?.length || 0} 步`, result.stopped_reason].filter(Boolean).join(" · ");
  if (action === "run-next" && result.blocked_reason) return `暂时无法推进 · ${result.blocked_reason}`;
  return `已提交 · ${label}`;
}

function goalReviewKey(goal) {
  if (!goal) return "";
  return JSON.stringify([goal.id, goal.title, goal.status, goal.chat_room_id, goal.current_iteration,
    (goal.phases || []).map(phase => [phase.id, phase.title, phase.status, phase.human_ack,
      phase.assigned_role, phase.assigned_session_id])]);
}

const pendingPhaseAcks = new Set();
async function taskHandleGoalListClick(event) {
  const button = event.target.closest("[data-goal-action]");
  const item = event.target.closest("[data-goal-id]");
  const id = item?.dataset.goalId;
  const goal = taskGoals.find(candidate => candidate.id === id);
  if (!button || !id || !goal || button.disabled || item.getAttribute("aria-busy") === "true") return;
  const action = button.dataset.goalAction;
  if (action === "task-chain") return openGoalTaskChain(id);
  const scope = projectRequestScope();
  const phaseId = button.dataset.phaseId;
  const phase = goal.phases?.find(candidate => candidate.id === phaseId);
  if (action.startsWith("phase-") && !phase) return;
  const ack = action === "phase-approve" || action === "phase-reject";
  const ackKey = ack && JSON.stringify([scope.workspace, scope.generation, id, phaseId]);
  if (ack && (phase.human_ack !== "awaiting" || ["completed", "cancelled"].includes(goal.status))) {
    return goalActionFeedback(id, "此阶段已不需要审批，请核对当前进度。", true);
  }
  if (ack && pendingPhaseAcks.has(ackKey)) return goalActionFeedback(id, "正在提交该阶段的审批。");
  const reviewed = goalReviewKey(goal);
  const reviews = {
    "cancel": ["取消目标？", "目标将停止继续推进。", "确认取消目标"],
    "run-all": ["执行全部可用阶段？", "将按计划连续执行，本次最多执行 8 步。", "确认执行"],
    "loop-start": ["启动目标循环？", "将持续推进可用阶段，本次最多执行 20 步。", "启动循环"],
    "phase-approve": ["批准此阶段？", "批准后，该阶段可以继续派发。", "批准阶段"],
  };
  if (reviews[action]) {
    const [title, hint, accept] = reviews[action];
    const details = [goal.title || id, phase?.title || phaseId, phase && goalPhaseRoleTargetText(phase)].filter(Boolean);
    if (!await confirmConsoleAction(title, hint, details, accept, {
      destructive: action === "cancel", cancelLabel: action === "cancel" ? "保留目标" : "取消",
    })) return;
  }
  let note = null;
  if (action === "phase-complete" || action === "phase-reject") {
    note = await goalPhaseNote(goal, phase, action === "phase-complete");
    if (note === null) return;
  }
  if (!projectRequestScopeCurrent(scope)) return;
  const latest = taskGoals.find(candidate => candidate.id === id);
  if (goalReviewKey(latest) !== reviewed || item.isConnected === false) {
    return goalActionFeedback(id, "目标状态已变化，请重新核对。", true);
  }
  if (action === "confirm-roles-plan") return confirmGoalRolesAndPlan(latest, button);

  const controls = {
    "goal-status": { path: "/status", method: "GET" },
    "goal-pause": { path: "/pause" },
    "goal-resume": { path: "/resume" },
    "cancel": { path: "/cancel" },
    "seed-plan": { path: "/plan" },
    "commander-review": { path: "/commander/review", failure: "目标指挥官审查失败" },
    "dispatch-ready": { path: "/dispatch-ready", handoffs: true },
    "run-next": { path: "/run-next", handoffs: true, roles: true, failure: "目标执行下一阶段失败" },
    "run-all": { path: "/run-all", body: { max_steps: 8 }, handoffs: true, roles: true, failure: "目标执行全部失败" },
    "loop-start": { path: "/loop/start", body: { max_steps: 20 }, handoffs: true, roles: true },
    "loop-stop": { path: "/loop/stop", handoffs: true, roles: true },
    "loop-status": { path: "/loop/status", method: "GET" },
    "phase-complete": { path: `/phases/${encodeURIComponent(phaseId)}/complete`, body: { evidence: note }, roles: true },
    "phase-run": { path: `/phases/${encodeURIComponent(phaseId)}/run`, handoffs: true, roles: true, failure: "目标阶段执行失败" },
    "phase-approve": { path: `/phases/${encodeURIComponent(phaseId)}/ack`, body: { approved: true, reason: null } },
    "phase-reject": { path: `/phases/${encodeURIComponent(phaseId)}/ack`, body: { approved: false, reason: note } },
  };
  const control = controls[action];
  if (!control?.path) return;
  const label = button.textContent.trim();
  const restoreFocus = document.activeElement === button;
  if (action === "seed-plan") control.body = goalSeedPlanPayload(latest);
  if (ack) {
    if (pendingPhaseAcks.has(ackKey)) return;
    pendingPhaseAcks.add(ackKey);
  }
  item.setAttribute("aria-busy", "true");
  setBusy(button, true, "处理中");
  try {
    const result = await requestJson(`/api/goals/${encodeURIComponent(id)}${control.path}`, {
      method: control.method || "POST",
      headers: control.body ? { "Content-Type": "application/json" } : undefined,
      body: control.body ? JSON.stringify(control.body) : undefined,
    });
    if (!projectRequestScopeCurrent(scope)) return;
    const operations = [refreshGoals()];
    if (control.handoffs) operations.push(refreshHandoffs());
    if (control.roles) operations.push(loadGoalRoles());
    await Promise.allSettled(operations);
    if (!projectRequestScopeCurrent(scope)) return;
    goalActionFeedback(id, goalActionResult(action, result, label));
  } catch (error) {
    if (projectRequestScopeCurrent(scope)) goalActionFeedback(id, `${control.failure || label + "失败"} · ${error.message}`, true);
  } finally {
    if (ack) pendingPhaseAcks.delete(ackKey);
    setBusy(button, false);
    item.removeAttribute("aria-busy");
    if (restoreFocus && document.activeElement === document.body && item.isConnected && !item.closest("[hidden]")) {
      const next = Array.from(item.querySelectorAll("[data-goal-action]")).find(node =>
        node.dataset.goalAction === action && node.dataset.phaseId === phaseId);
      (next || item.querySelector("button"))?.focus({ preventScroll: true });
    }
  }
}

function goalSeedPlanPayload(goal) {
  const title = goal?.title || "目标任务";
  const outputArtifacts = goalOutputArtifactsForTitle(title);
  const verification = outputArtifacts.length
    ? { type: "FilesExist", paths: outputArtifacts }
    : { type: "UserConfirm" };
  return {
    phases: [
      {
        id: "plan",
        title: `规划：${title}`,
        assigned_role: "planner",
        depends_on: [],
        skills_required: ["plan", "decompose"],
        output_artifacts: [],
        verification: { type: "UserConfirm" },
      },
      {
        id: "implement",
        title: `实施：${title}`,
        assigned_role: "implementer",
        depends_on: ["plan"],
        skills_required: ["implement", "test"],
        output_artifacts: outputArtifacts,
        verification,
      },
      {
        id: "verify",
        title: `验证：${title}`,
        assigned_role: "verifier",
        depends_on: ["implement"],
        skills_required: ["verify"],
        output_artifacts: outputArtifacts,
        verification,
      },
    ],
  };
}

function goalOutputArtifactsForTitle(title) {
  const lower = String(title || "").toLowerCase();
  if (lower.includes("html") || lower.includes("web page") || lower.includes("webpage") || String(title || "").includes("网页")) {
    return [`goal-artifacts/${goalSlug(title)}-goal-output.html`];
  }
  return [];
}

function goalSlug(value) {
  const slug = String(value || "")
    .split("")
    .map((ch) => /[a-z0-9_-]/i.test(ch) ? ch.toLowerCase() : "-")
    .join("")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "task";
}

function goalPhaseRoleTargetText(phase) {
  const role = phase?.assigned_role || "implementer";
  const target = phase?.assigned_session_display_name || phase?.assigned_session_id || "缺少目标角色会话";
  const state = phase?.assigned_session_available ? "就绪" : "缺失";
  return `${goalRoleDisplay(role)} → ${target}（${state}）`;
}

// GL-11：把 GL-04/05/06 落库的 verdict / retry / 回退原因渲染成任务卡上的徽标。
// 无结论（首次未跑）不渲染；blocked 优先展示；fail 带重试计数与回退原因。
function goalPhaseVerdictBadge(phase) {
  if (!phase) return "";
  const retry = Number(phase.retry_count) || 0;
  const max = Number(phase.max_retries) || 0;
  const verdict = String(phase.last_verdict || "").toLowerCase();
  const reason = phase.last_reason ? String(phase.last_reason) : "";
  let kind = "";
  let label = "";
  // GL-13：等待人工确认优先展示——这是需要用户立刻行动的状态。
  if (phase.human_ack === "awaiting") {
    const title = ' title="该阶段标记为高风险，派发前需人工批准"';
    return `<span class="task-goal-phase-verdict verdict-await"${title}>待人工确认</span>`;
  }
  if (phase.status === "blocked") {
    kind = "blocked";
    label = `受阻 · 超重试上限 ${retry}/${max}`;
  } else if (verdict === "fail") {
    kind = "fail";
    label = retry > 0 ? `未过 · 重试 ${retry}/${max}` : "未过";
  } else if (verdict === "pass") {
    kind = "pass";
    label = "通过";
  } else {
    return "";
  }
  const title = reason ? ` title="${escapeHtml(reason)}"` : "";
  const reasonShort = reason.length > 60 ? `${reason.slice(0, 60)}…` : reason;
  const reasonText = reason
    ? `<em class="task-goal-phase-verdict-reason">${escapeHtml(reasonShort)}</em>`
    : "";
  return `<span class="task-goal-phase-verdict verdict-${kind}"${title}>${escapeHtml(label)}</span>${reasonText}`;
}

function goalPhaseAckControls(goal, phase, className) {
  if (phase.human_ack !== "awaiting" || ["completed", "cancelled"].includes(goal.status)) return "";
  const id = escapeHtml(phase.id || "");
  return `<div class="${className}">
    <button type="button" class="phase-ack-approve" data-goal-action="phase-approve" data-phase-id="${id}">批准</button>
    <button type="button" class="phase-ack-reject" data-goal-action="phase-reject" data-phase-id="${id}">拒绝</button>
  </div>`;
}

function goalCardMarkup(goal) {
  const phases = goal.phases || [];
  const terminal = ["completed", "cancelled"].includes(goal.status);
  const paused = goal.status === "paused";
  const awaiting = phases.filter(phase => phase.human_ack === "awaiting").length;
  const done = phases.filter(phase => phase.status === "completed").length;
  const phaseItems = phases.map(phase => {
    const id = escapeHtml(phase.id || "");
    const canRun = !terminal && !paused && phase.status === "running" && phase.human_ack !== "awaiting";
    return `<li class="task-goal-phase-target ${phase.assigned_session_available ? "available" : "missing"}">
      <span>${escapeHtml(taskChainPhaseStatusMeta(phase.status).label)}</span>
      <strong>${escapeHtml(phase.title || phase.id || "阶段")}</strong>
      ${goalPhaseVerdictBadge(phase)}
      <small>${escapeHtml(goalPhaseRoleTargetText(phase))}</small>
      ${goalPhaseAckControls(goal, phase, "task-goal-phase-buttons")}
      ${canRun ? `<div class="task-goal-phase-buttons">
        <button type="button" data-goal-action="phase-run" data-phase-id="${id}">执行阶段</button>
        <button type="button" data-goal-action="phase-complete" data-phase-id="${id}">完成阶段</button>
      </div>` : ""}
    </li>`;
  }).join("");
  const room = (chatRoomRegistry.rooms || []).find(item => item.id === goal.chat_room_id);
  const event = goal.recent_events?.[0]?.message;
  return `<div class="goal-card-title">
      <strong>${escapeHtml(goal.title || goal.id || "目标")}</strong>
      <span>${escapeHtml(taskChainPhaseStatusMeta(goal.status).label)}</span>
    </div>
    <small>${escapeHtml(room?.name || goal.chat_room_id || "当前工程")} · ${phases.length ? `已完成 ${done} / ${phases.length} 个阶段` : "暂无阶段"} · 第 ${Number(goal.current_iteration) || 0} / ${Number(goal.max_iterations) || 0} 轮</small>
    ${event ? `<small class="goal-card-event">${escapeHtml(event)}</small>` : ""}
    <div class="task-goal-actions">
      <button type="button" data-goal-action="task-chain">任务链</button>
      ${terminal ? "" : paused
        ? '<button type="button" data-goal-action="goal-resume" title="继续当前目标"><img src="./assets/icons-wuxia/send.svg" alt="" aria-hidden="true" />继续</button>'
        : '<button type="button" data-goal-action="goal-pause" title="暂停当前目标"><img src="./assets/icons-wuxia/pause.svg" alt="" aria-hidden="true" />暂停</button>'}
      ${!terminal && !paused && !phases.length ? '<button type="button" data-goal-action="seed-plan">生成计划</button>' : ""}
    </div>
    ${phaseItems ? `<details class="goal-phases"${awaiting ? " open" : ""}>
      <summary>阶段详情${awaiting ? ` <b>${awaiting} 项待审批</b>` : ""}</summary>
      <ol class="task-goal-phase-list">${phaseItems}</ol>
    </details>` : ""}
    <details class="goal-more">
      <summary>更多操作</summary>
      <div class="task-goal-actions">
        <button type="button" data-goal-action="goal-status">目标状态</button>
        ${!terminal && !paused ? `<button type="button" data-goal-action="confirm-roles-plan">确认角色${phases.length ? "" : "并规划"}</button>
          <button type="button" data-goal-action="commander-review">审查</button>` : ""}
      </div>
      ${phases.length && !terminal && !paused ? `<div class="task-goal-actions">
        <button type="button" data-goal-action="dispatch-ready">派发</button>
        <button type="button" data-goal-action="run-next">执行下一阶段</button>
        <button type="button" data-goal-action="run-all">执行全部</button>
      </div>` : ""}
      ${phases.length ? `<div class="task-goal-actions">
        <button type="button" data-goal-action="loop-status">循环状态</button>
        ${!terminal && !paused ? '<button type="button" data-goal-action="loop-start">启动循环</button>' : ""}
        ${!terminal ? '<button type="button" data-goal-action="loop-stop">停止循环</button>' : ""}
      </div>` : ""}
      ${!terminal ? '<div class="task-goal-actions"><button type="button" data-goal-action="cancel">取消目标</button></div>' : ""}
    </details>`;
}

const goalCardTemplates = new WeakMap();
function taskRenderGoals(goals = [], error = null) {
  const host = document.querySelector('[data-role="goal-consult-list"]');
  setBindText("tasks.goalCount", String(goals.length));
  if (!host) return;
  syncGoalEventSources(goals);
  if (error || !goals.length) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = error ? `目标读取失败，请刷新重试。${error.message}` : "暂无目标。输入标题创建目标后，可在这里查看阶段进度。";
    host.replaceChildren(empty);
    return;
  }
  // 轮询时复用未变化的卡片。进度更新也保留原有的展开状态、反馈和键盘焦点。
  const previous = new Map(Array.from(host.children, item => [item.dataset.goalId, item]));
  const focus = host.contains(document.activeElement) ? document.activeElement : null;
  const focusId = focus?.closest("article")?.dataset.goalId;
  goals.forEach((goal, index) => {
    const item = previous.get(goal.id) || document.createElement("article");
    const markup = goalCardMarkup(goal);
    if (goalCardTemplates.get(item) !== markup) {
      const previousPhases = item.querySelector(".goal-phases");
      const more = item.querySelector(".goal-more")?.open;
      const feedback = item.querySelector(".goal-action-feedback") || document.createElement("div");
      feedback.className = feedback.className || "goal-action-feedback";
      feedback.setAttribute("role", "status");
      feedback.hidden = !feedback.textContent;
      item.className = `task-goal-phase task-goal-item status-${goal.status || "unknown"}`;
      item.dataset.goalId = goal.id;
      item.innerHTML = markup;
      item.append(feedback);
      const phases = item.querySelector(".goal-phases");
      if (phases && previousPhases && !(phases.open && !previousPhases.querySelector(".verdict-await"))) {
        phases.open = previousPhases.open;
      }
      if (more) item.querySelector(".goal-more").open = true;
      goalCardTemplates.set(item, markup);
    }
    if (host.children[index] !== item) host.insertBefore(item, host.children[index] || null);
    previous.delete(goal.id);
  });
  previous.forEach(item => item.remove());
  if (focusId && document.activeElement !== focus) {
    const item = Array.from(host.children).find(node => node.dataset.goalId === focusId);
    const control = focus.dataset.goalAction
      ? Array.from(item?.querySelectorAll("[data-goal-action]") || []).find(node =>
        node.dataset.goalAction === focus.dataset.goalAction && node.dataset.phaseId === focus.dataset.phaseId)
      : item?.querySelector(focus.closest(".goal-more") ? ".goal-more summary" : ".goal-phases summary");
    (control || item?.querySelector("button"))?.focus({ preventScroll: true });
  }
}

// 任务链弹层顶部摘要头：承载从任务卡片迁出的摘要 / 成功率 / todo 清单 / 计划数。
// 每次刷新按当前状态计算，数据口径与任务卡片一致。
function taskChainSummaryHeadHtml({ goal = null, runtimeTask = null } = {}) {
  // 从目标卡打开的任务链只统计该目标，不能混入其他目标或聊天室的后台任务。
  const runtimeItems = goal ? [] : mergedRuntimeTaskItems();
  const visibleGoals = goal ? [goal] : taskCardVisibleGoals(taskGoals, runtimeItems);
  const summaryGoal = goal || selectTaskCardGoal(visibleGoals);
  const summaryText = runtimeTask
    ? chatTaskRuntimeSummary(runtimeTask)
    : taskCardSummaryText({ activeGoal: summaryGoal });
  const snapshot = taskStatusSnapshot(visibleGoals, runtimeItems);
  const finished = snapshot.completed + snapshot.failed;
  const todoItems = collectTaskTodoItems(visibleGoals, runtimeItems)
    .filter(item => !["completed", "cancelled", "skipped"].includes(item.status)).slice(0, 6);
  const scheduleDue = Number(taskScheduleRegistry?.due_count || 0);

  const todoRows = todoItems.length
    ? todoItems
        .map((item) => {
          const meta = taskTodoStatusMeta(item.status);
          const badge = item.retry > 0 && meta.cls === "failed" ? `${meta.label} · 已重试 ${item.retry} 次` : meta.label;
          return `
            <li class="task-todo-item">
              <span class="task-todo-name" title="${escapeHtml(item.title || item.name || "")}">${escapeHtml(item.name)}</span>
              <em class="task-todo-badge ${meta.cls}">${escapeHtml(badge)}</em>
              <b class="task-todo-time">${escapeHtml(taskTodoTimeText(item))}</b>
            </li>`;
        })
        .join("")
    : '<li class="task-todo-empty">暂无进行中的任务</li>';

  return `
    <li class="task-chain-summary-head">
      <p class="task-chain-summary-line"><span>摘要</span><b>${escapeHtml(summaryText || "暂无摘要")}</b></p>
      <div class="task-chain-summary-rate">
        <span>已结束${goal ? "阶段" : "任务"}成功率</span>
        <div class="task-success-rate-track" aria-hidden="true"><i data-role="task-chain-summary-rate-bar" style="width:${snapshot.successRate}%"></i></div>
        <b>${finished ? `${snapshot.successRate}%（${snapshot.completed}/${finished}）` : "暂无结果"}</b>
      </div>
      <ul class="task-todo-list task-chain-summary-todo">${todoRows}</ul>
      ${goal ? "" : `<p class="task-chain-summary-plan"><span>工程定时计划</span><b>${scheduleDue} 项到期</b></p>`}
    </li>
  `;
}

const goalChainTemplates = new WeakMap();
function openGoalTaskChain(goalId) {
  const previousModal = document.querySelector(".task-chain-modal");
  if (!previousModal && document.activeElement instanceof HTMLElement) {
    taskChainReturnFocus = document.activeElement;
  }
  previousModal?.close?.();
  previousModal?.remove();
  const modal = document.createElement("dialog");
  modal.className = "task-chain-modal goal-chain-modal";
  modal.setAttribute("aria-label", "目标任务链");
  modal.dataset.goalId = goalId || "";
  modal.innerHTML = `
    <div class="task-chain-dialog">
      <header>
        <div>
          <strong>任务链</strong>
          <span data-chain-title></span>
          <div class="goal-action-feedback" role="status" hidden></div>
        </div>
        <button type="button" data-chain-pending hidden>定位待审批</button>
        <button type="button" data-task-chain-close autofocus aria-label="关闭任务链"><img class="wuxia-icon-only" src="./assets/icons-wuxia/stop.svg" alt="" /></button>
      </header>
      <ol class="task-chain-list" tabindex="0" aria-label="任务阶段和进度"></ol>
    </div>
  `;
  modal.addEventListener("cancel", event => {
    event.preventDefault();
    closeTaskChainModal(modal);
  });
  modal.addEventListener("click", event => {
    if (event.target === modal || event.target.closest("[data-task-chain-close]")) {
      closeTaskChainModal(modal);
      return;
    }
    if (event.target.closest("[data-chain-pending]")) {
      const pending = Array.from(modal.querySelectorAll(".task-chain-ack [data-goal-action='phase-approve']"));
      const index = pending.findIndex(button => button.dataset.phaseId === modal.dataset.lastPending);
      const next = pending[index + 1] || pending[0];
      if (!next) return;
      modal.dataset.lastPending = next.dataset.phaseId;
      const row = next.closest("li");
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "center", inline: "nearest" });
      return;
    }
    if (event.target.closest("[data-goal-action]")) void taskHandleGoalListClick(event);
  });
  document.body.append(modal);
  refreshOpenGoalTaskChain(goalId);
  modal.showModal();
}

function closeTaskChainModal(modal = document.querySelector(".task-chain-modal")) {
  if (!modal) return;
  modal.close?.();
  modal.remove();
  const returnFocus = taskChainReturnFocus;
  taskChainReturnFocus = null;
  if (returnFocus?.isConnected) {
    returnFocus.focus({ preventScroll: true });
  } else if (modal.dataset.goalId) {
    // 进度更新可能替换了打开任务链的按钮。
    const cards = document.querySelectorAll('[data-role="goal-consult-list"] [data-goal-id]');
    const card = Array.from(cards).find(item => item.dataset.goalId === modal.dataset.goalId);
    card?.querySelector('[data-goal-action="task-chain"]')?.focus({ preventScroll: true });
  }
}

function refreshOpenGoalTaskChain(goalId = null) {
  const modal = document.querySelector(".goal-chain-modal");
  const openGoalId = modal?.dataset.goalId;
  if (!openGoalId || (goalId && openGoalId !== goalId)) return;
  const goal = taskGoals.find(candidate => candidate.id === openGoalId);
  const list = modal.querySelector(".task-chain-list");
  const markup = (goal ? taskChainSummaryHeadHtml({ goal }) : "") + goalTaskChainRows(goal).join("");
  if (goalChainTemplates.get(list) === markup) return;
  const focus = list.contains(document.activeElement) ? document.activeElement : null;
  const scroll = list.scrollTop;
  modal.querySelector("[data-chain-title]").textContent = goal?.title || openGoalId;
  list.innerHTML = markup;
  goalChainTemplates.set(list, markup);
  const pending = list.querySelectorAll(".task-chain-ack").length;
  const jump = modal.querySelector("[data-chain-pending]");
  jump.hidden = !pending;
  jump.textContent = `定位待审批（${pending}）`;
  list.scrollTop = scroll;
  if (focus && focus !== list) {
    const control = Array.from(list.querySelectorAll("[data-goal-action]")).find(button =>
      button.dataset.phaseId === focus.dataset.phaseId && button.dataset.goalAction === focus.dataset.goalAction);
    (control || list).focus({ preventScroll: true });
  }
}

function openCurrentTaskChain() {
  const runtimeItems = mergedRuntimeTaskItems();
  const activeRuntimeItems = chatRightRailActiveRuntimeTasks(runtimeItems);
  const visibleGoals = taskCardVisibleGoals(taskGoals, activeRuntimeItems);
  const activeGoal = selectTaskCardGoal(visibleGoals);
  if (activeGoal?.id) {
    openGoalTaskChain(activeGoal.id);
    return;
  }
  const runtimeTask = activeRuntimeItems[0] || runtimeItems[0] || realtimeSessionRuntimeTask;
  openRuntimeTaskChain(runtimeTask);
}

function openRuntimeTaskChain(runtimeTask = null) {
  const previousModal = document.querySelector(".task-chain-modal");
  if (!previousModal && document.activeElement instanceof HTMLElement) {
    taskChainReturnFocus = document.activeElement;
  }
  previousModal?.remove();
  const modal = document.createElement("div");
  modal.className = "task-chain-modal";
  modal.dataset.runtimeTaskId = runtimeTask?.id || "";
  const title = chatTaskRuntimeDisplayTitle(runtimeTask || {});
  modal.innerHTML = `
    <div class="task-chain-dialog" role="dialog" aria-modal="true" aria-label="运行任务链">
      <header>
        <div>
          <strong>任务链</strong>
          <span>${escapeHtml(title)}</span>
        </div>
        <button type="button" data-task-chain-close aria-label="关闭任务链"><img class="wuxia-icon-only" src="./assets/icons-wuxia/stop.svg" alt="" /></button>
      </header>
      <ol class="task-chain-list">
        ${taskChainSummaryHeadHtml({ runtimeTask })}
        ${runtimeTaskChainRows(runtimeTask).join("")}
      </ol>
    </div>
  `;
  modal.addEventListener("click", (event) => {
    if (event.target === modal || event.target.closest("[data-task-chain-close]")) {
      closeTaskChainModal(modal);
    }
  });
  document.body.append(modal);
  window.requestAnimationFrame(() => modal.querySelector("[data-task-chain-close]")?.focus({ preventScroll: true }));
}

function chatTaskReachabilityLabel(value) {
  if (value === true) return "可达";
  if (value === false) return "离线";
  return "未检测";
}

function chatTaskPresenceLabel(value) {
  if (value === true) return "存在";
  if (value === false) return "缺失";
  return "未检测";
}

// 任务链阶段状态 → 状态灯类名 + 中文标签
const TASK_CHAIN_PHASE_STATUS = {
  completed: { cls: "done", label: "已完成" },
  running: { cls: "running", label: "执行中" },
  pending: { cls: "pending", label: "待执行" },
  planning: { cls: "pending", label: "规划中" },
  queued: { cls: "pending", label: "排队中" },
  paused: { cls: "muted", label: "已暂停" },
  failed: { cls: "failed", label: "失败/阻塞" },
  rejected: { cls: "failed", label: "校验未过" },
  blocked: { cls: "failed", label: "已阻塞" },
  cancelled: { cls: "muted", label: "已取消" },
  canceled: { cls: "muted", label: "已取消" },
  skipped: { cls: "muted", label: "已跳过" },
  awaiting: { cls: "pending", label: "待确认" },
  awaiting_human: { cls: "pending", label: "待确认" },
  in_progress: { cls: "running", label: "执行中" },
};
function taskChainPhaseStatusMeta(status) {
  const normalized = String(status || "").toLowerCase();
  return TASK_CHAIN_PHASE_STATUS[normalized]
    || { cls: "pending", label: chatTaskValueLabel(normalized, "status", "pending") };
}
function goalTaskChainProgress(goal) {
  const phases = Array.isArray(goal?.phases) ? goal.phases : [];
  if (!phases.length) {
    return { percent: goal?.status === "completed" ? 100 : 0, done: 0, total: 0 };
  }
  const done = phases.filter((phase) => phase.status === "completed").length;
  return { percent: Math.round((done / phases.length) * 100), done, total: phases.length };
}

function goalTaskChainRows(goal) {
  if (!goal) {
    return ['<li><strong>目标</strong><p>未找到目标。</p></li>'];
  }
  const rows = [];
  const progress = goalTaskChainProgress(goal);
  // 顶部总进度条
  rows.push(`
    <li class="task-chain-progress-row">
      <strong>总进度</strong>
      <div class="task-chain-progress-bar"><span style="width:${progress.percent}%"></span></div>
      <small>${progress.percent}% · ${progress.done}/${progress.total} 阶段完成 · 状态 ${escapeHtml(taskChainPhaseStatusMeta(goal.status || "planning").label)}</small>
    </li>
  `);
  rows.push(`
    <li class="task-chain-node is-commander">
      <span class="task-chain-dot done"></span>
      <strong>指挥官</strong>
      <p>${escapeHtml(goal.title || goal.id || "目标")}</p>
      <small>${escapeHtml(taskChainReadableDetailText(goal.recent_events?.[0]?.message || "等待任务事件…"))}</small>
    </li>
  `);
  (goal.phases || []).forEach((phase, index) => {
    const meta = taskChainPhaseStatusMeta(phase.status);
    const ackControls = goalPhaseAckControls(goal, phase, "task-chain-ack");
    rows.push(`
      <li class="task-chain-node"${ackControls ? ' tabindex="-1"' : ""}>
        <span class="task-chain-dot ${meta.cls}"></span>
        <strong>${index + 1}. ${escapeHtml(goalRoleDisplay(phase.assigned_role || "role"))}</strong>
        <p>${escapeHtml(phase.title || phase.id || "阶段")} <em class="task-chain-status-tag ${meta.cls}">${escapeHtml(meta.label)}</em>${goalPhaseVerdictBadge(phase)}</p>
        <small>${escapeHtml(goalPhaseRoleTargetText(phase))}</small>
        ${ackControls}
      </li>
    `);
  });
  // 近期事件（执行进度细节）
  const events = (goal.recent_events || []).slice(0, 8);
  if (events.length) {
    rows.push('<li class="task-chain-events-head"><strong>执行进度事件</strong></li>');
  }
  events.forEach((event) => {
    const detail = goalTaskChainEventDetail(event);
    const message = taskChainReadableDetailText(event.message || detail || "");
    rows.push(`
      <li class="task-chain-event">
        <span class="task-chain-dot ${taskChainEventDotClass(event.event_type)}"></span>
        <strong>${escapeHtml(taskChainEventLabel(event.event_type))}</strong>
        <p>${escapeHtml(compactGoalText(message, 180))}</p>
        ${detail && detail !== message ? `<small>${escapeHtml(compactGoalText(detail, 220))}</small>` : ""}
      </li>
    `);
  });
  return rows;
}

function runtimeVisionTaskChainDetails(status = {}) {
  const vision = visionRealtimeLastStatus || {};
  const resourceSwitch = status.resource_switch || vision.resource_switch || {};
  const resourceParts = [
    resourceSwitch.mode ? `模式：${chatTaskValueLabel(resourceSwitch.mode, "mode")}` : null,
    resourceSwitch.active_profile ? `配置：${chatTaskValueLabel(resourceSwitch.active_profile, "profile")}` : null,
    resourceSwitch.showui_state ? `ShowUI 状态：${chatTaskValueLabel(resourceSwitch.showui_state, "state")}` : null,
    resourceSwitch.uidetr_state ? `UI-DETR 状态：${chatTaskValueLabel(resourceSwitch.uidetr_state, "state")}` : null,
  ].filter(Boolean);
  const detectionService = status.detection_service_reachable ?? vision.detection_service_reachable;
  const modelPath = status.detection_model_path || vision.detection_model_path || "(not configured)";
  const modelPathExists = status.detection_model_path_exists ?? vision.detection_model_path_exists;
  return [
    `已处理帧：${status.vision_frames_processed || vision.frames_processed || 0}`,
    `检测元素：${status.vision_element_count || vision.element_count || 0}`,
    `检测后端：${chatTaskValueLabel(status.detection_backend || vision.detection_backend || "(not configured)", "backend")}`,
    `检测模型：${chatTaskValueLabel(status.detection_model || vision.detection_model || "(not configured)", "model")}`,
    `服务地址：${chatTaskValueLabel(status.detection_base_url || vision.detection_base_url || "(not configured)", "endpoint")}`,
    `检测服务：${chatTaskReachabilityLabel(detectionService)}`,
    `模型路径：${chatTaskValueLabel(modelPath, "model_path")}`,
    `路径状态：${chatTaskPresenceLabel(modelPathExists)}`,
    `启动方式：${chatTaskValueLabel(status.detection_launcher_hint || vision.detection_launcher_hint || "(not configured)", "launcher")}`,
    `资源切换：${resourceParts.join("，") || "未配置"}`,
  ].join("; ");
}

function runtimeModelProbeTaskChainDetails(probe = null) {
  if (!probe) {
    return "模型探测：未检测";
  }
  return [
    `模型探测：${probe.ok ? "增量可用" : "失败"}`,
    `增量数：${probe.delta_count || 0}`,
    `首个增量耗时：${probe.first_delta_ms ?? "未提供"} 毫秒`,
    `证据：${probe.runtime_evidence_recorded ? "已记录" : "未记录"}`,
    probe.error ? `错误：${taskChainReadableDetailText(compactGoalText(probe.error, 120))}` : null,
  ].filter(Boolean).join(" · ");
}

function runtimeAudioOutputTaskChainDetails(status = {}) {
  const ttsState = status.tts_available === true ? "可用" : status.tts_available === false ? "不可用" : "未检测";
  const backend = status.tts_backend || "(not configured)";
  const indexBaseUrl = status.index_tts_base_url || "";
  const streamingTtsUrl = status.streaming_tts_url || "";
  const streamingTtsConfigured = Boolean(status.streaming_tts_url_configured || streamingTtsUrl);
  const ttsTransport = status.tts_transport || status.streaming_risk?.tts_transport || "segmented_tts_queue";
  const ttsProbe = status.last_streaming_tts_probe || null;
  const ttsProbeState = ttsProbe
    ? `${ttsProbe.chunk_received ? "已收到分块" : (ttsProbe.reachable ? "可达但无分块" : "离线")}${ttsProbe.bytes ? `（${ttsProbe.bytes} 字节）` : ""}`
    : "未检测";
  const indexState = status.index_tts_available === true
    ? "可用"
    : (indexBaseUrl ? "已配置但不可达" : "未配置");
  const nextAction = status.tts_available === false
    ? "使用备用语音合成，或配置可达的 IndexTTS 地址"
    : (ttsTransport === "chunked_tts_stream" && !streamingTtsConfigured
      ? "配置流式语音地址以启用分块输出"
      : (status.index_tts_available
        ? "使用 IndexTTS 播放实时最终回复"
        : (indexBaseUrl ? "检查 IndexTTS 地址可达性" : "配置 IndexTTS 地址")));
  return [
    `语音合成：${ttsState}`,
    `后端：${chatTaskValueLabel(backend, "backend")}`,
    `传输方式：${chatTaskValueLabel(ttsTransport, "transport")}`,
    `IndexTTS：${indexState}`,
    `IndexTTS 地址：${chatTaskValueLabel(indexBaseUrl || "(not configured)", "endpoint")}`,
    `流式语音：${streamingTtsConfigured ? "已配置" : "未配置"}`,
    `流式语音地址：${chatTaskValueLabel(streamingTtsUrl || "(not configured)", "endpoint")}`,
    `流式语音超时：${status.streaming_tts_timeout_seconds || 30} 秒`,
    `流式语音探测：${ttsProbeState}`,
    ttsProbe?.error ? `探测错误：${taskChainReadableDetailText(compactGoalText(ttsProbe.error, 120))}` : null,
    `来源：${chatTaskValueLabel(status.last_tts_source || "(not configured)", "source")}`,
    `播放状态：${chatTaskValueLabel(status.audio_out_state || "idle", "playback")}`,
    `已播放片段：${status.last_tts_played || 0}/${status.last_tts_segment_count || 0}`,
    `播放耗时：${status.last_tts_duration_ms ?? "未提供"} 毫秒`,
    `下一步：${nextAction}`,
  ].filter(Boolean).join("; ");
}

function runtimeAudioInputTaskChainDetails(status = {}) {
  return [
    `接收片段：${status.audio_segments_received || 0}`,
    `字节数：${status.audio_bytes_received || 0}`,
    `载荷分块：${status.audio_payload_chunks_received || 0}`,
    `最近载荷：${status.last_audio_payload_bytes || 0} 字节`,
    `局部转写：${status.partial_transcripts_received || 0}`,
    `识别提供方：${chatTaskValueLabel(status.partial_asr_provider || "(not configured)", "provider")}`,
    `最近转写：${taskChainReadableDetailText(compactGoalText(status.last_partial_text || "", 120)) || "暂无"}`,
  ].join("; ");
}

function runtimeTaskChainRows(task = null) {
  if (!task) {
    return ['<li><strong>运行任务</strong><p>暂无可展示的运行任务链。</p></li>'];
  }
  const gates = Array.isArray(task.readiness_gates) ? task.readiness_gates : [];
  const readyGateCount = gates.filter((gate) => gate?.ready).length;
  const percent = gates.length ? Math.round((readyGateCount / gates.length) * 100) : 0;
  const statusMeta = taskChainPhaseStatusMeta(runtimeTaskTodoStatus(task));
  const rows = [];
  rows.push(`
    <li class="task-chain-progress-row">
      <strong>总进度</strong>
      <div class="task-chain-progress-bar"><span style="width:${percent}%"></span></div>
      <small>${percent}% · ${readyGateCount}/${gates.length || 0} 个全流式门控已就绪 · ${escapeHtml(statusMeta.label)}</small>
    </li>
  `);
  rows.push(`
    <li class="task-chain-node is-commander">
      <span class="task-chain-dot ${statusMeta.cls}"></span>
      <strong>${escapeHtml(`${chatTaskRuntimeDisplayTitle(task)} · 指挥节点`)}</strong>
      <p>${escapeHtml(chatTaskRuntimeDisplayTitle(task))} <em class="task-chain-status-tag ${statusMeta.cls}">${escapeHtml(statusMeta.label)}</em></p>
      <small>${escapeHtml(chatTaskRuntimeSummary(task))}</small>
    </li>
  `);
  const status = realtimeSessionStatus || {};
  const modelProbe = status.last_model_stream_probe || null;
  const modelProbeDetail = runtimeModelProbeTaskChainDetails(modelProbe);
  const substates = [
    ["视觉循环", status.vision_state || "off", "vision_state", runtimeVisionTaskChainDetails(status)],
    [
      "音频输入循环",
      status.audio_in_state || "off",
      "audio_in_state",
      runtimeAudioInputTaskChainDetails(status),
    ],
    [
      "助手流",
      status.reasoning_state || "idle",
      "reasoning_state",
      `执行 Agent：${chatTaskValueLabel(status.last_assistant_agent || "(not configured)", "agent")}；文本：${taskChainReadableDetailText(compactGoalText(status.last_assistant_text || "", 120)) || "暂无"}；${modelProbeDetail}`,
    ],
    [
      "操作循环",
      status.last_action_status || "idle",
      "state",
      `工具：${chatTaskValueLabel(status.last_action_tool || "(not configured)", "tool")}；摘要：${taskChainReadableDetailText(compactGoalText(status.last_action_summary || "", 120)) || "暂无"}`,
    ],
    ["音频输出循环", status.audio_out_state || "idle", "audio_out_state", runtimeAudioOutputTaskChainDetails(status)],
    [
      "抢话保护",
      status.barge_in_state || "quiet",
      "barge_in_state",
      `模式：${chatTaskValueLabel(status.active_mode || "off", "mode")}；风险：${chatTaskValueLabel(status.streaming_risk?.risk_level || "unknown", "risk")}；决策：${chatTaskValueLabel(status.last_barge_in_decision || "unknown", "decision")}；原因：${taskChainReadableDetailText(compactGoalText(status.last_barge_in_reason || "", 120)) || "暂无"}`,
    ],
  ];
  substates.forEach(([label, state, stateKey, detail], index) => {
    const active = ["running", "listening", "speaking", "confirmed", "degraded", "warming"].some((needle) =>
      String(state || "").toLowerCase().includes(needle),
    );
    const meta = active ? taskChainPhaseStatusMeta("running") : taskChainPhaseStatusMeta("pending");
    rows.push(`
      <li class="task-chain-node">
        <span class="task-chain-dot ${meta.cls}"></span>
        <strong>${index + 1}. ${escapeHtml(label)}</strong>
        <p>${escapeHtml(chatTaskValueLabel(state, stateKey, runtimeTaskTodoStatus(task)))} <em class="task-chain-status-tag ${meta.cls}">${escapeHtml(meta.label)}</em></p>
        <small>${escapeHtml(detail)}</small>
      </li>
    `);
  });
  if (gates.length) {
    rows.push('<li class="task-chain-events-head"><strong>全流式就绪门控</strong></li>');
  }
  gates.forEach((gate) => {
    const meta = taskChainPhaseStatusMeta(gate.ready ? "completed" : "pending");
    const label = realtimeReadinessGateLabel(gate);
    rows.push(`
      <li class="task-chain-event">
        <span class="task-chain-dot ${meta.cls}"></span>
        <strong>${escapeHtml(label)}</strong>
        <p>${escapeHtml(gate.ready ? "已就绪" : "未就绪")} <em class="task-chain-status-tag ${meta.cls}">${escapeHtml(meta.label)}</em></p>
       <small>${escapeHtml(taskChainReadableDetailText(gate.reason || ""))}</small>
      </li>
    `);
  });
  return rows;
}

// 事件类型 → 状态灯颜色
function taskChainEventDotClass(eventType) {
  const t = String(eventType || "").toLowerCase();
  if (t.includes("completed") || t === "completed") return "done";
  if (t.includes("blocked") || t.includes("rejected") || t.includes("failed") || t.includes("escalat") || t.includes("attention")) return "failed";
  if (t.includes("dispatched") || t.includes("started") || t.includes("loop")) return "running";
  if (t.includes("paused") || t.includes("cancel")) return "muted";
  return "pending";
}
// 事件类型 → 中文标签
function taskChainEventLabel(eventType) {
  const map = {
    "goal-created": "目标创建",
    "goal-plan-updated": "计划更新",
    "goal-phase-dispatched": "阶段派发",
    "phase-started": "阶段开始",
    "phase-completed": "阶段完成",
    "goal-loop-started": "循环开始",
    "goal-loop-stopped": "循环停止",
    "goal-commander-review": "指挥官审视",
    "goal-phase-verification-blocked": "校验未过·回退实现者",
    "goal-phase-verification-attention-required": "需人工介入",
    "goal-phase-blocked-needs-replan": "受阻·回退规划者",
    "goal-phase-replan-escalated": "重规划升级",
    "goal-phase-verdict": "校验结论",
    "goal-phase-retry": "重试·回退修复",
    "goal-phase-blocked": "超重试上限·受阻暂停",
    "goal-phase-unblocked": "重规划解阻·预算重置",
    "goal-phase-command-gate-failed": "命令门未过",
    "goal-iteration-budget-exhausted": "迭代预算耗尽·刹车",
    "goal-budget-raised": "预算已抬高",
    "goal-resumed-from-phase": "断点续跑",
    "goal-phase-awaiting-ack": "等待人工确认",
    "goal-phase-ack-approved": "人工已批准",
    "goal-phase-ack-rejected": "人工已拒绝",
    "goal-paused": "已暂停",
    "goal-resumed": "已恢复",
    "goal-cancelled": "已取消",
  };
  return map[String(eventType || "").toLowerCase()] || eventType || "事件";
}

function goalTaskChainEventDetail(event = {}) {
  const payload = event.payload || {};
  const parts = [];
  if (payload.phase_id) parts.push(`阶段：${payload.phase_id}`);
  if (payload.assigned_role) parts.push(`角色：${goalRoleDisplay(payload.assigned_role)}`);
  if (payload.assigned_session_id) parts.push(`执行会话：${agentLabel(payload.assigned_session_id) || payload.assigned_session_id}`);
  if (payload.handoff_id) parts.push(`任务链：${payload.handoff_id}`);
  // GL-14：把路由/重试/刹车的因果信息显示出来，事件流才真的能回看
  // "为什么现在轮到它、第几次重试、卡在哪"。
  if (payload.route_reason) parts.push(`路由原因：${taskChainReadableDetailText(String(payload.route_reason))}`);
  if (payload.retry_count !== undefined && payload.max_retries !== undefined) {
    parts.push(`重试次数：${payload.retry_count}/${payload.max_retries}`);
  } else if (payload.retry_count) {
    parts.push(`重试次数：${payload.retry_count}`);
  }
  if (payload.verdict) parts.push(`结论：${chatTaskValueLabel(payload.verdict, "decision")}`);
  if (payload.reason) parts.push(`原因：${taskChainReadableDetailText(String(payload.reason).slice(0, 60))}`);
  if (payload.current_iteration !== undefined && payload.max_iterations !== undefined) {
    parts.push(`迭代次数：${payload.current_iteration}/${payload.max_iterations}`);
  }
  if (Array.isArray(payload.depends_on) && payload.depends_on.length) {
    parts.push(`依赖阶段：${payload.depends_on.join(",")}`);
  }
  if (payload.goal_status) parts.push(`目标状态：${chatTaskValueLabel(payload.goal_status, "status")}`);
  if (payload.completed_steps !== undefined || payload.max_steps !== undefined) {
    parts.push(`进度：${payload.completed_steps ?? 0}/${payload.max_steps ?? "未提供"}`);
  }
  if (payload.stop_requested) parts.push("已发出停止请求");
  if (payload.evidence) parts.push(`证据：${taskChainReadableDetailText(compactGoalText(payload.evidence, 180))}`);
  if (Array.isArray(payload.missing_artifacts) && payload.missing_artifacts.length) {
    parts.push(`缺少产物：${payload.missing_artifacts.join(", ")}`);
  }
  return parts.join("; ") || taskChainReadableDetailText(event.message || "");
}

function taskRenderGoalPlaceholder() {
  const host = document.querySelector('[data-role="goal-consult-list"]');
  setBindText("tasks.goalCount", "0");
  if (!host) {
    return;
  }
  host.replaceChildren();
  const empty = document.createElement("div");
  empty.className = "task-window-empty";
  empty.textContent = "暂无目标任务，可在任务中心创建目标后查看阶段进度";
  host.append(empty);
}

function taskRenderHandoffSummary(handoffs = []) {
  const list = document.querySelector('[data-role="task-handoff-list"]');
  setBindText("tasks.handoffCount", String(handoffs.length));
  if (!list) {
    return;
  }
  list.replaceChildren();
  if (!handoffs.length) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = "暂无任务链。";
    list.append(empty);
    return;
  }
  handoffs.slice(0, 8).forEach((handoff) => {
    const item = document.createElement("article");
    item.className = `task-handoff-item is-${handoff.status || "unknown"}`;
    item.innerHTML = `
      <strong>${escapeHtml(agentLabel(handoff.from_agent_id))} -> ${escapeHtml(agentLabel(handoff.to_agent_id))}</strong>
      <p>${escapeHtml(handoff.intent || "")}</p>
      <small>${escapeHtml(handoff.status || "-")} / depth ${handoff.depth ?? 0}</small>
    `;
    list.append(item);
  });
}

function taskRenderGoalRoleRisks(roles = [], error = null) {
  const list = document.querySelector('[data-role="task-role-risk-list"]');
  const risky = Array.isArray(roles)
    ? roles.filter((role) => role?.risk_level && role.risk_level !== "normal")
    : [];
  setBindText("tasks.roleRiskCount", String(risky.length));
  if (!list) {
    return;
  }
  list.replaceChildren();
  if (error) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = `角色风险加载失败：${error.message}`;
    list.append(empty);
    return;
  }
  if (!risky.length) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = "暂无角色风险。";
    list.append(empty);
    return;
  }
  risky.slice(0, 8).forEach((role) => {
    const item = document.createElement("article");
    item.className = `task-role-risk-item is-${role.risk_level || "unknown"}`;
    const status = role.stuck ? "stuck" : role.online ? "online" : "offline";
    item.innerHTML = `
      <strong>${escapeHtml(role.display_name || role.session_id || "-")}</strong>
      <p>${escapeHtml(role.role || "unassigned")} / ${escapeHtml(role.risk_level || "-")}</p>
      <small>${escapeHtml(status)} · heartbeat ${escapeHtml(String(role.heartbeat_timeout_ms || 0))}ms · task ${escapeHtml(String(role.task_timeout_ms || 0))}ms</small>
    `;
    list.append(item);
  });
}

function renderOverviewActiveRoles(roles = []) {
  const host = document.querySelector('[data-role="overview-active-roles"]');
  const activeRoles = (Array.isArray(roles) ? roles : []).filter((role) => role?.active_task_started_at);
  setBindText("overview.activeRoleCount", String(activeRoles.length));
  if (!host) {
    return;
  }
  host.replaceChildren();
  if (!activeRoles.length) {
    host.textContent = "暂无正在执行任务的目标角色。";
    return;
  }
  activeRoles.slice(0, 12).forEach((role) => {
    const chip = document.createElement("span");
    chip.className = `overview-role-chip is-${role.risk_level || "normal"}`;
    chip.textContent = `${role.role || "role"}: ${role.display_name || role.session_id || "-"}`;
    chip.title = [
      role.responsibility,
      role.online ? "online" : "offline",
      role.risk_level || "normal",
    ].filter(Boolean).join(" / ");
    host.append(chip);
  });
}

function agentHealthSnapshot(registry = agentRegistry) {
  const agents = (Array.isArray(registry?.agents) ? registry.agents : [])
    .filter((agent) => agent?.selectable && !agent?.system);
  const activeIds = new Set(Array.isArray(registry?.active_agent_ids) ? registry.active_agent_ids : []);
  const unavailablePattern = /(missing|invalid|error|failed|未配置|未检查|未确认|尚未登录|未登录|不可用|无效|失败|错误)/i;
  const ready = agents.filter((agent) => {
    const keyStatus = String(agent.api_key_status || "").trim();
    return agent.enabled !== false && !unavailablePattern.test(keyStatus);
  }).length;
  const active = agents.filter((agent) => activeIds.has(agent.id)).length;
  const total = agents.length;
  const percent = total ? Math.round((ready / total) * 100) : 0;
  const tone = total === 0 ? "idle" : percent >= 80 ? "good" : percent >= 50 ? "warn" : "critical";
  return { total, ready, active, percent, tone };
}

function topStatusLabel(kind, state) {
  if (kind === "ready") {
    return {
      good: "Agent 就绪：良好 · 凭据已确认",
      warn: "Agent 就绪：需留意",
      critical: "Agent 就绪：凭据/配置未就绪",
      idle: "Agent 就绪：等待自检",
    }[state] || "Agent 就绪：等待自检";
  }
  if (kind === "alert") {
    return {
      error: "系统警示：任务异常",
      critical: "系统警示：健康异常",
      warn: "系统警示：健康需留意",
      idle: "系统警示：无异常",
    }[state] || "系统警示：无异常";
  }
  return {
    approval: "系统状态灯：待审批",
    running: "系统状态灯：运行中",
    active: "系统状态灯：可用",
    error: "系统状态灯：异常",
    idle: "系统状态灯：等待自检",
  }[state] || "系统状态灯：等待自检";
}

function renderChatTopReadyStatus(snapshot = agentHealthSnapshot()) {
  const node = document.querySelector('[data-role="chat-top-status-ready"]');
  if (!node) {
    return;
  }
  const state = snapshot.tone || "idle";
  const label = topStatusLabel("ready", state);
  node.dataset.state = state;
  node.classList.toggle("is-lit", state === "good");
  node.classList.toggle("is-dim", state !== "good");
  node.setAttribute("aria-label", label);
  node.title = label;
}

function renderChatTopAlertStatus({ healthTone = "idle", taskState = null } = {}) {
  const node = document.querySelector('[data-role="chat-top-status-alert"]');
  if (!node) {
    return;
  }
  const normalizedHealthTone = ["good", "warn", "critical"].includes(healthTone) ? healthTone : "idle";
  const effectiveTaskState = taskState == null ? node.dataset.taskState || "idle" : taskState;
  const normalizedTaskState = effectiveTaskState === "error" ? "error" : "idle";
  const state = normalizedTaskState === "error"
    ? "error"
    : normalizedHealthTone === "critical"
      ? "critical"
      : normalizedHealthTone === "warn"
        ? "warn"
        : "idle";
  const label = topStatusLabel("alert", state);
  node.dataset.taskState = normalizedTaskState;
  node.dataset.healthState = normalizedHealthTone;
  node.dataset.state = state;
  node.classList.toggle("is-alert", state === "critical" || state === "error");
  node.classList.toggle("is-dim", state !== "critical" && state !== "error");
  node.setAttribute("aria-label", label);
  node.title = label;
}

function renderOverviewHealth(registry = agentRegistry) {
  const snapshot = agentHealthSnapshot(registry);
  setBindText("overview.healthPercent", `${snapshot.percent}%`);
  setBindText("overview.healthDetail", `${snapshot.ready}/${snapshot.total} 就绪 · ${snapshot.active} 活动`);
  const host = document.querySelector('[data-role="overview-health"]');
  const bar = document.querySelector('[data-role="overview-health-bar"]');
  const inlineStatus = document.querySelector('[data-role="overview-health-inline"]');
  if (bar) {
    bar.style.width = `${snapshot.percent}%`;
  }
  if (inlineStatus) {
    inlineStatus.textContent = `${snapshot.ready}/${snapshot.total} 就绪 · ${snapshot.active} 活动`;
  }
  renderChatTopReadyStatus(snapshot);
  renderChatTopAlertStatus({ healthTone: snapshot.tone });
  if (host) {
    host.classList.toggle("is-good", snapshot.tone === "good");
    host.classList.toggle("is-warn", snapshot.tone === "warn");
    host.classList.toggle("is-critical", snapshot.tone === "critical");
    host.classList.toggle("is-idle", snapshot.tone === "idle");
  }
}

function selectedAgentRecords(registry = agentRegistry) {
  const agents = Array.isArray(registry?.agents) ? registry.agents : [];
  const byId = new Map(agents.map((agent) => [String(agent?.id || ""), agent]));
  return getSelectedAgentIds()
    .map((agentId) => byId.get(String(agentId)))
    .filter(canSendToAgent);
}

function renderOverviewMascot() {
  const image = document.querySelector('[data-role="overview-mascot-avatar"]');
  if (!image) {
    return;
  }
  const agents = Array.isArray(agentRegistry?.agents) ? agentRegistry.agents : [];
  const activeIds = new Set(Array.isArray(agentRegistry?.active_agent_ids) ? agentRegistry.active_agent_ids : []);
  const selectedAgents = selectedAgentRecords();
  const selectedAgent = selectedAgents[0] || null;
  const agent = selectedAgent || agents.find((candidate) => activeIds.has(candidate.id))
    || sessionById(activeSessionId)
    || agents.find((candidate) => candidate?.selectable)
    || null;
  const configuredAvatar = avatarForSession(agent);
  const fallbackAvatar = avatarManifest.length
    ? avatarPathFromFile(avatarManifest[0].file)
    : DEFAULT_BRAND_AVATAR_PATH;
  const avatar = configuredAvatar || fallbackAvatar;
  document.querySelectorAll(".chat-right-agent-avatar").forEach((portrait) => {
    portrait.src = avatarUrl(avatarForSession(sessionById(activeSessionId) || agent));
  });
  const label = document.querySelector('[data-role="overview-agent-label"]');
  image.src = avatarUrl(avatar);
  const selectedNames = selectedAgents
    .map((candidate) => candidate?.display_name || candidate?.name || candidate?.id)
    .filter(Boolean);
  const needsConfirmation = document.querySelector('[data-role="agent-target-warning"]')?.dataset.requiresConfirmation === "true";
  const hasRecipientControls = Boolean(document.querySelector('[data-role="agent-targets"]'));
  const targetLabel = selectedNames.length
    ? selectedNames.join("、")
    : hasRecipientControls
      ? "未配置"
      : agent?.display_name || agent?.name || "未配置";
  const labelText = !activeChatRoomId ? "未选聊天室" : needsConfirmation ? `${targetLabel}（需确认）` : targetLabel;
  image.title = selectedNames.length
    ? `当前发送对象：${selectedNames.join("、")}`
    : hasRecipientControls ? "当前发送对象未配置" : agent?.display_name || agent?.name || "智能体概览";
  if (label) {
    label.textContent = labelText;
    label.title = !activeChatRoomId ? "请先新建或选择聊天室" : selectedNames.length
      ? `当前发送对象：${selectedNames.join("、")}${needsConfirmation ? "；历史选择包含不可用对象，请重新确认" : ""}`
      : "当前发送对象未配置";
  }
  image.closest(".overview-mascot")?.style.setProperty("--avatar-theme", avatarThemeForPath(avatar));
}

function goalUpdatedAt(goal = {}) {
  return Number(goal.updated_at || goal.updatedAt || goal.created_at || goal.createdAt || 0);
}

// GL-13：`paused` 必须在内——为等人工确认而暂停的 goal，恰恰是用户最需要看见并处理的那个。
// 此前它不在集合里，导致「一进入等待确认就从任务卡消失」，人再也点不到批准/拒绝。
const TASK_CARD_OPEN_GOAL_STATUSES = new Set(["created", "planning", "planned", "pending", "running", "in_progress", "awaiting", "awaiting_human", "blocked", "paused"]);

/// GL-13：该 goal 是否有阶段正卡在人工确认上（有的话必须优先露出，别被 runtime 任务遮蔽）。
function goalHasAwaitingHumanAck(goal = {}) {
  return (goal.phases || []).some((phase) => phase?.human_ack === "awaiting");
}
// 任务卡片只反映最近活跃的 goal：超过此时长未更新的视为遗留 / 中断任务，不再占用任务卡片。
const TASK_CARD_GOAL_MAX_AGE_MS = 30 * 60 * 1000;

function goalIsCurrentTaskCardCandidate(goal = {}) {
  const status = String(goal.status || "").toLowerCase();
  if (!TASK_CARD_OPEN_GOAL_STATUSES.has(status)) {
    return false;
  }
  // 不显示遗留之前的中断任务：仅最近 N 分钟内更新过的 goal 才进任务卡片。
  const updated = goalUpdatedAt(goal);
  if (updated > 0 && Date.now() - updated > TASK_CARD_GOAL_MAX_AGE_MS) {
    return false;
  }
  return true;
}

function taskCardVisibleGoals(goals = [], runtimeTasks = taskRuntimeItems) {
  const ordered = (Array.isArray(goals) ? goals : [])
    .filter((goal) => Boolean(goal?.id))
    .filter(goalIsCurrentTaskCardCandidate)
    .slice()
    .sort((left, right) => goalUpdatedAt(right) - goalUpdatedAt(left));
  // GL-13：卡在人工确认上的 goal 在等用户操作，优先级高于 runtime 任务——
  // 否则只要有 runtime 任务在跑，用户就永远看不到需要自己批准的阶段。
  const awaiting = ordered.filter(goalHasAwaitingHumanAck);
  if (awaiting.length) {
    return [awaiting[0]];
  }
  if (Array.isArray(runtimeTasks) && runtimeTasks.length) {
    return [];
  }
  if (ordered.length) {
    return [ordered[0]];
  }
  return [];
}

function visionRealtimeTaskItem(status = {}) {
  const hasDetectorConfig = Boolean(
    status.detection_backend || status.detection_model || status.detection_base_url || status.detection_launcher_hint,
  );
  const loopActive = Boolean(status.loop_running || status.loop_requested);
  const resourceIssue = status.detection_service_reachable === false || status.detection_model_path_exists === false;
  // 只有真正请求过/运行过（或有 last_error 失败事实）的检测循环，资源缺失才计为执行失败；
  // 从未请求的预留配置缺资源只是未就绪信息，不制造 failed 任务误报“任务异常”。
  const hasRunEvidence = Boolean(
    loopActive
    || (status.frames_processed || 0) > 0
    || status.started_at_ms
    || status.last_frame_ms
    || status.stopped_at_ms
  );
  const executionFailed = Boolean(status.last_error) || (resourceIssue && hasRunEvidence);
  if (!hasDetectorConfig || (!loopActive && !resourceIssue && !executionFailed)) {
    return null;
  }
  const states = [
    `state=${status.active_loop || status.status || "reserved"}`,
    `backend=${status.detection_backend || "-"}`,
    `model=${status.detection_model || "-"}`,
    `endpoint=${status.detection_base_url || "(not configured)"}`,
    status.detection_service_reachable ? "service=reachable" : "service=offline",
    status.detection_model_path_exists ? "model_path=exists" : "model_path=missing",
    `frames=${status.frames_processed || 0}`,
    `elements=${status.element_count || 0}`,
  ];
  if (status.last_error) {
    states.push(`last_error=${status.last_error}`);
  }
  if (status.detection_launcher_hint) {
    states.push(`launcher=${status.detection_launcher_hint}`);
  }
  return {
    id: "runtime-vision-realtime",
    owner_agent: "vision-realtime",
    executor_agent: "Realtime vision detector",
    status: executionFailed ? "failed" : (loopActive ? "running" : "pending"),
    summary: states.join(" / "),
    readiness_gates: [],
    startedAt: Number(status.started_at_ms || status.last_frame_ms || Date.now()),
    timeout_ms: 0,
  };
}

function syncVisionRealtimeTask(status = visionRealtimeLastStatus) {
  visionRealtimeRuntimeTask = visionRealtimeTaskItem(status);
  syncTaskCardFromGoals(taskGoals, mergedRuntimeTaskItems());
}

function mergedRuntimeTaskItems() {
  return [
    ...(Array.isArray(taskRuntimeItems) ? taskRuntimeItems : []),
    realtimeSessionRuntimeTask,
    visionRealtimeRuntimeTask,
    ...videoRuntimeTasks.values(),
  ].filter(Boolean);
}

// 视频生成任务进度/状态变化后刷新任务卡片（复用 goal / runtime 任务卡片渲染）。
function refreshVideoTaskCard() {
  syncTaskCardFromGoals(taskGoals, mergedRuntimeTaskItems());
}

function realtimeModeLabel(mode) {
  return {
    off: "已关闭",
    half_duplex_guarded: "受控半双工",
    full_streaming: "全流式",
  }[String(mode || "").toLowerCase()] || mode || "未知";
}

function realtimeSessionTaskItem(status = {}) {
  if (!status?.running) {
    return null;
  }
  const startedAt = Number(status.started_at_ms || Date.now());
  const ttsAvailable = status.tts_available !== false;
  const ttsStateLabel = ttsAvailable ? "tts=available" : "tts=missing";
  const streamingTtsConfigured = Boolean(status.streaming_tts_url_configured || status.streaming_tts_url);
  const streamingTtsProbe = status.last_streaming_tts_probe || null;
  const streamingTtsProbeLabel = streamingTtsProbe
    ? (streamingTtsProbe.chunk_received ? "chunk_ok" : (streamingTtsProbe.reachable ? "reachable_no_chunk" : "offline"))
    : "not_run";
  const modelStreamProbe = status.last_model_stream_probe || null;
  const modelStreamProbeLabel = modelStreamProbe
    ? (modelStreamProbe.ok ? `delta_ok:${modelStreamProbe.delta_count || 0}` : "failed")
    : "not_run";
  const activeMode = status.active_mode || status.streaming_risk?.recommended_mode || "half_duplex_guarded";
  const modeStateLabel = `模式=${realtimeModeLabel(activeMode)}`;
  const riskLevel = status.streaming_risk?.risk_level || "unknown";
  const riskStateLabel = riskLevel === "guarded" ? "risk=guarded" : `risk=${riskLevel}`;
  const gates = Array.isArray(status.streaming_risk?.readiness_gates)
    ? status.streaming_risk.readiness_gates
    : [];
  const readyGateCount = gates.filter((gate) => gate?.ready).length;
  const gateStateLabel = gates.length ? `gates=${readyGateCount}/${gates.length}` : "gates=0/0";
  const states = [
    `state=${status.main_state || "idle"}`,
    modeStateLabel,
    `vision=${status.vision_state || "off"}`,
    `detector=${status.detection_service_reachable === false ? "offline" : (status.detection_service_reachable ? "reachable" : "unknown")}`,
    `detector_model_path=${status.detection_model_path_exists ? "exists" : "missing"}`,
    `audio=${status.audio_in_state || "off"}`,
    `segments=${status.audio_segments_received || 0}`,
    `bytes=${status.audio_bytes_received || 0}`,
    `payload_chunks=${status.audio_payload_chunks_received || 0}`,
    `last_payload=${status.last_audio_payload_bytes || 0}`,
    `partial=${status.partial_transcripts_received || 0}`,
    `partial_conf=${status.last_partial_confidence ?? "-"}`,
    `partial_provider=${status.partial_asr_provider || "none"}`,
    `last_asr_text=${compactGoalText(status.last_partial_text || "", 90) || "-"}`,
    `assistant=${status.reasoning_state || "idle"}`,
    `assistant_agent=${status.last_assistant_agent || "-"}`,
    `assistant_text=${compactGoalText(status.last_assistant_text || "", 90) || "-"}`,
    `model_probe=${modelStreamProbeLabel}`,
    `model_probe_first_delta_ms=${modelStreamProbe?.first_delta_ms ?? "-"}`,
    `action=${status.last_action_status || "idle"}`,
    `tool=${status.last_action_tool || "-"}`,
    ttsStateLabel,
    `tts_state=${status.audio_out_state || "idle"}`,
    `tts_transport=${status.tts_transport || status.streaming_risk?.tts_transport || "segmented_tts_queue"}`,
    `streaming_tts=${streamingTtsConfigured ? "configured" : "not_configured"}`,
    `streaming_tts_url=${compactGoalText(status.streaming_tts_url || "", 90) || "-"}`,
    `tts_probe=${streamingTtsProbeLabel}`,
    `tts_source=${status.last_tts_source || "-"}`,
    `tts_segments=${status.last_tts_played || 0}/${status.last_tts_segment_count || 0}`,
    riskStateLabel,
    gateStateLabel,
    `barge=${status.barge_in_state || "quiet"}`,
    `barge_decision=${status.last_barge_in_decision || "-"}`,
    `frames=${status.vision_frames_processed || 0}`,
    `elements=${status.vision_element_count || 0}`,
  ];
  return {
    id: "runtime-realtime-session",
    owner_agent: "realtime-session",
    executor_agent: "Realtime vision voice session",
    status: "running",
    summary: states.join(" / "),
    readiness_gates: gates.map((gate) => ({
      id: gate?.id || "",
      label: gate?.label || "",
      ready: Boolean(gate?.ready),
      reason: gate?.reason || "",
    })),
    startedAt,
    timeout_ms: 0,
  };
}

function syncRealtimeSessionTask(status = realtimeSessionStatus) {
  realtimeSessionRuntimeTask = realtimeSessionTaskItem(status);
  syncTaskCardFromGoals(taskGoals, mergedRuntimeTaskItems());
}

function selectTaskCardGoal(goals = []) {
  const ordered = Array.isArray(goals)
    ? goals.slice().sort((left, right) => goalUpdatedAt(right) - goalUpdatedAt(left))
    : [];
  return ordered[0] || null;
}

function taskCardActivePhase(goal = {}) {
  const phases = Array.isArray(goal.phases) ? goal.phases : [];
  return phases.find((phase) => ["running", "pending", "failed"].includes(phase.status))
    || phases[phases.length - 1]
    || null;
}

function taskCardSummaryText({ activeGoal = null, runtimeTask = null } = {}) {
  if (runtimeTask) {
    return chatTaskRuntimeSummary(runtimeTask);
  }
  if (activeGoal) {
    const phase = taskCardActivePhase(activeGoal);
    const phaseLabel = phase?.title || activeGoal.title || activeGoal.id || "目标";
    const role = phase?.assigned_role ? goalRoleDisplay(phase.assigned_role) : "";
    const status = ["cancelled", "completed", "paused", "failed"].includes(activeGoal.status)
      ? goalStatusDisplay(activeGoal.status)
      : phase?.human_ack === "awaiting" ? "待审批" : taskChainPhaseStatusMeta(phase?.status || activeGoal.status).label;
    return compactGoalText([role, phaseLabel, status].filter(Boolean).join(" · "), 120);
  }
  return "";
}

function setTaskCardSummary(summary) {
  const summaryEl = bindings.get("task.currentSummary");
  if (!summaryEl) {
    return;
  }
  const text = String(summary || "").trim();
  summaryEl.textContent = text || "暂无摘要";
  summaryEl.title = text;
}

function syncTaskCardFromGoals(goals = [], runtimeTasks = taskRuntimeItems) {
  const titleEl = bindings.get("task.currentTitle");
  const progressEl = bindings.get("task.currentProgress");
  const summaryEl = bindings.get("task.currentSummary");
  if (!titleEl && !progressEl && !summaryEl) {
    return;
  }
  const progressBar = document.querySelector('[data-role="task-card-progress-bar"]');
  const visibleGoals = taskCardVisibleGoals(goals, runtimeTasks);
  renderTaskStatusSummary(visibleGoals, runtimeTasks);
  const activeGoal = selectTaskCardGoal(visibleGoals);
  if (!activeGoal) {
    const runtimeTask = Array.isArray(runtimeTasks) && runtimeTasks.length ? runtimeTasks[0] : null;
    if (runtimeTask) {
      const name = chatTaskRuntimeDisplayTitle(runtimeTask);
      const runtimeStatus = runtimeTaskTodoStatus(runtimeTask);
      // 视频等待时长（mm:ss）+ 进度%进任务卡片：summary 形如"视频生成中 35%"时提取百分比，
      // startedAt 折算等待时长（每轮轮询刷新，时长随之增长）。
      const pctMatch = /(\d+)\s*%/.exec(runtimeTask.summary || "");
      const pct = pctMatch ? Number(pctMatch[1]) : null;
      const elapsed = formatTaskElapsed(runtimeTask.startedAt);
      let progressText;
      let progressWidth;
      if (runtimeStatus === "completed") {
        progressText = "100%";
        progressWidth = "100%";
      } else if (runtimeStatus === "failed") {
        progressText = "异常";
        progressWidth = "15%";
      } else if (runtimeStatus === "pending") {
        progressText = pct != null ? `${pct}% · ${elapsed}` : `待处理 · ${elapsed}`;
        progressWidth = pct != null ? `${Math.max(5, pct)}%` : "10%";
      } else {
        progressText = pct != null ? `${pct}% · ${elapsed}` : `进行中 · ${elapsed}`;
        progressWidth = pct != null ? `${Math.max(5, pct)}%` : "45%";
      }
      if (titleEl) { titleEl.textContent = taskCardBriefName(name); titleEl.title = chatTaskRuntimeSummary(runtimeTask); }
      if (progressEl) progressEl.textContent = progressText;
      if (progressBar) progressBar.style.width = progressWidth;
      setTaskCardSummary(taskCardSummaryText({ runtimeTask }));
      renderTaskTodoList(visibleGoals, runtimeTasks);
      return;
    }
    if (titleEl) { titleEl.textContent = "空闲"; titleEl.title = ""; }
    if (progressEl) progressEl.textContent = "0%";
    if (progressBar) progressBar.style.width = "0%";
    setTaskCardSummary("");
    renderTaskTodoList(visibleGoals, runtimeTasks);
    return;
  }
  // 任务卡片只显示简要任务名（截断 + 悬浮全名）
  const fullName = activeGoal.title || activeGoal.id || "Goal";
  if (titleEl) {
    titleEl.textContent = taskCardBriefName(fullName);
    titleEl.title = fullName;
  }
  const phases = Array.isArray(activeGoal.phases) ? activeGoal.phases : [];
  const progress = phases.length
    ? Math.round((phases.filter((phase) => phase.status === "completed").length / phases.length) * 100)
    : (activeGoal.status === "completed" ? 100 : 0);
  const activePhase = phases.find((phase) => ["running", "pending", "failed"].includes(phase.status))
    || phases[phases.length - 1];
  const phaseStatus = activeGoal.status === "paused" ? "paused" : (activePhase?.status || activeGoal.status || "-");
  if (progressBar) {
    progressBar.style.width = `${progress}%`;
    progressBar.parentElement?.parentElement?.classList?.toggle("is-paused", activeGoal.status === "paused");
  }
  if (progressEl) {
    const label = phaseStatus === "paused" ? `${progress}% · 暂停` : `${progress}%`;
    progressEl.textContent = label;
    progressEl.title = phases.length ? `${phases.filter((p) => p.status === "completed").length}/${phases.length} 阶段完成 · ${phaseStatus}` : label;
  }
  setTaskCardSummary(taskCardSummaryText({ activeGoal }));
  // 任务卡片 todo 清单（参考截图：任务名 + 状态徽章 + 耗时）
  renderTaskTodoList(visibleGoals, runtimeTasks);
}

// 任务状态 → 徽章类名 + 中文标签（运行中/排队中/完成/失败重试），与截图配色一致
const TASK_TODO_STATUS = {
  running: { cls: "running", label: "运行中" },
  awaiting: { cls: "pending", label: "待审批" },
  pending: { cls: "pending", label: "排队中" },
  completed: { cls: "done", label: "完成" },
  succeeded: { cls: "done", label: "完成" },
  failed: { cls: "failed", label: "失败" },
  rejected: { cls: "failed", label: "校验未过" },
  blocked: { cls: "failed", label: "已阻塞" },
  paused: { cls: "pending", label: "已暂停" },
  cancelled: { cls: "muted", label: "已取消" },
  canceled: { cls: "muted", label: "已取消" },
  skipped: { cls: "muted", label: "已跳过" },
};
function taskTodoStatusMeta(status) {
  return TASK_TODO_STATUS[String(status || "").toLowerCase()] || { cls: "pending", label: status || "排队中" };
}

function normalizeRuntimeTaskItems(tasks = []) {
  const now = Date.now();
  return (Array.isArray(tasks) ? tasks : []).map((task, index) => {
    const explicitTimestamp = task.updatedAt
      || task.updated_at
      || task.completedAt
      || task.completed_at
      || task.finishedAt
      || task.finished_at
      || task.createdAt
      || task.created_at
      || task.startedAt
      || task.started_at;
    return {
      id: task.id || `runtime-${index}`,
      title: task.title || task.name || "",
      name: task.name || task.title || "",
      owner_agent: task.owner_agent || "",
      executor_agent: task.executor_agent || "运行任务",
      status: task.status || "pending",
      summary: task.summary || "",
      readiness_gates: Array.isArray(task.readiness_gates) ? task.readiness_gates : [],
      startedAt: task.startedAt || task.started_at || now,
      updatedAt: task.updatedAt || task.updated_at || null,
      completedAt: task.completedAt || task.completed_at || null,
      finishedAt: task.finishedAt || task.finished_at || null,
      createdAt: task.createdAt || task.created_at || null,
      hasExplicitTimestamp: Boolean(explicitTimestamp),
      timeout_ms: task.timeout_ms || 0,
    };
  });
}

function runtimeTaskTodoStatus(task = {}) {
  const normalizedStatus = String(task.status || "").toLowerCase();
  if (["complete", "completed", "success", "succeeded", "done"].includes(normalizedStatus)) return "completed";
  if (["cancelled", "canceled"].includes(normalizedStatus)) return "cancelled";
  if (normalizedStatus === "skipped") return "skipped";
  if (["running", "active", "in-progress", "in_progress", "inprogress"].includes(normalizedStatus)) return "running";
  const text = `${task.status || ""} ${task.summary || ""}`.toLowerCase();
  if (text.includes("受阻") || text.includes("blocked") || text.includes("obstructed")) return "blocked";
  if (text.includes("失败") || text.includes("failed") || text.includes("rejected") || text.includes("拒绝")) return "failed";
  if (text.includes("压缩") || text.includes("完成") || text.includes("已") || text.includes("ok")) return "completed";
  if (text.includes("运行") || text.includes("running")) return "running";
  return "pending";
}

function runtimeTaskTodoName(task = {}) {
  return compactGoalText(chatTaskRuntimeSummary(task), 84) || chatTaskRuntimeDisplayTitle(task);
}

function realtimeReadinessGateLabel(gate = {}) {
  const labels = {
    provider_native_partial_asr: "原生流式语音识别",
    far_end_reference_aec: "远端回声参考",
    realtime_model_adapter: "实时模型适配器",
    streaming_tts_output: "流式语音输出",
  };
  return gate.label || labels[gate.id] || gate.id || "就绪门控";
}

function runtimeTaskReadinessGateTodoItems(task = {}) {
  const gates = Array.isArray(task.readiness_gates) ? task.readiness_gates : [];
  return gates.map((gate) => {
    const label = realtimeReadinessGateLabel(gate);
    const reason = gate.reason || (gate.ready ? "已就绪" : "未就绪");
    return {
      name: `全流式门控：${label}${gate.ready ? "" : ` · ${compactGoalText(taskChainReadableDetailText(reason), 48)}`}`,
      status: gate.ready ? "completed" : "pending",
      startedAt: task.startedAt || Date.now(),
      retry: 0,
      title: `${label}: ${taskChainReadableDetailText(reason)}`,
    };
  });
}

// 把毫秒时长格式化为 mm:ss 或 HH:mm:ss；无开始时间显示 --:--
function formatTaskElapsed(startedAt) {
  const start = Number(startedAt);
  if (!Number.isFinite(start) || start <= 0) {
    return "--:--";
  }
  let secs = Math.max(0, Math.floor((Date.now() - start) / 1000));
  const h = Math.floor(secs / 3600);
  secs -= h * 3600;
  const m = Math.floor(secs / 60);
  const s = secs - m * 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function taskTodoTimeText(item = {}) {
  const status = String(item.status || "").toLowerCase();
  if (status === "running") {
    return formatTaskElapsed(item.startedAt);
  }
  if (status === "completed") {
    return "已完成";
  }
  return "--:--";
}

// 把多个 goal 的阶段聚合成 todo 条目（每个 phase 一条），按状态优先级排序
function collectTaskTodoItems(goals = [], runtimeTasks = taskRuntimeItems) {
  const items = [];
  (Array.isArray(goals) ? goals : []).forEach((goal) => {
    const phases = Array.isArray(goal.phases) ? goal.phases : [];
    if (!phases.length) {
      // 无阶段的 goal 退化为单条
      items.push({
        name: goal.title || goal.id || "Goal",
        status: goal.status || "pending",
        startedAt: goalUpdatedAt(goal),
        retry: 0,
      });
      return;
    }
    phases.forEach((phase) => {
      const status = ["completed", "cancelled", "skipped", "failed", "rejected", "blocked"].includes(phase.status)
        ? phase.status : ["paused", "cancelled"].includes(goal.status) ? goal.status
        : phase.human_ack === "awaiting" ? "awaiting" : phase.status || "pending";
      items.push({
        name: phase.title || phase.id || "阶段",
        status,
        startedAt: phase.updated_at || phase.created_at || goalUpdatedAt(goal),
        retry: Number(phase.retry_count || phase.impl_retry_count || 0),
      });
    });
  });
  (Array.isArray(runtimeTasks) ? runtimeTasks : []).forEach((task) => {
    items.push({
      name: runtimeTaskTodoName(task),
      status: runtimeTaskTodoStatus(task),
      startedAt: task.startedAt || Date.now(),
      retry: 0,
    });
    items.push(...runtimeTaskReadinessGateTodoItems(task));
  });
  // 待审批项需要用户响应，展示在正在运行和排队的阶段之前。
  const order = { awaiting: -1, running: 0, pending: 1, paused: 1, failed: 2, rejected: 2, blocked: 2, completed: 3, cancelled: 4, skipped: 4 };
  items.sort((a, b) => (order[a.status] ?? 5) - (order[b.status] ?? 5));
  return items;
}

function taskStatusSnapshot(goals = [], runtimeTasks = taskRuntimeItems) {
  const snapshot = { running: 0, queued: 0, completed: 0, failed: 0, successRate: 0 };
  collectTaskTodoItems(goals, runtimeTasks).forEach((item) => {
    const status = String(item.status || "pending").toLowerCase();
    if (status === "running") {
      snapshot.running += 1;
    } else if (["completed"].includes(status)) {
      snapshot.completed += 1;
    } else if (["failed", "rejected", "blocked"].includes(status)) {
      snapshot.failed += 1;
    } else if (!["cancelled", "skipped"].includes(status)) {
      snapshot.queued += 1;
    }
  });
  const terminal = snapshot.completed + snapshot.failed;
  snapshot.successRate = terminal ? Math.round((snapshot.completed / terminal) * 100) : 0;
  return snapshot;
}

function playChatJadeSuccessSweep() {
  const sweep = document.querySelector('[data-role="chat-success-sweep"]');
  if (!sweep) {
    return;
  }
  if (chatJadeSuccessSweepTimer) {
    window.clearTimeout(chatJadeSuccessSweepTimer);
    chatJadeSuccessSweepTimer = 0;
  }
  sweep.hidden = false;
  sweep.classList.remove("is-playing");
  void sweep.offsetWidth;
  sweep.classList.add("is-playing");
  chatJadeSuccessSweepTimer = window.setTimeout(() => {
    sweep.classList.remove("is-playing");
    sweep.hidden = true;
    chatJadeSuccessSweepTimer = 0;
  }, 320);
}

window.playChatJadeSuccessSweep = playChatJadeSuccessSweep;

function playChatSealStamp(kind = "approval") {
  const seal = document.querySelector('.chat-atmosphere-seal');
  if (!seal) {
    return;
  }
  const state = kind === "error" ? "error" : "approval";
  const glyph = seal.querySelector('[data-role="chat-seal-glyph"]');
  if (glyph) {
    glyph.textContent = state === "error" ? "错" : "批";
    glyph.dataset.state = state;
  }
  seal.dataset.state = state;
  const now = Date.now();
  if (now - chatSealStampLastPlayedAt < CHAT_SEAL_STAMP_DEDUP_MS) {
    return;
  }
  chatSealStampLastPlayedAt = now;
  if (chatSealStampTimer) {
    window.clearTimeout(chatSealStampTimer);
    chatSealStampTimer = 0;
  }
  seal.classList.remove("is-stamping", "is-stamped");
  void seal.offsetWidth;
  seal.classList.add("is-stamping");
  chatSealStampTimer = window.setTimeout(() => {
    seal.classList.remove("is-stamping");
    seal.classList.add("is-stamped");
    chatSealStampTimer = 0;
  }, 250);
}

window.playChatSealStamp = playChatSealStamp;

function syncChatTaskFeedback({
  completed = 0,
  failed = 0,
  pendingApprovalCount = 0,
  compareTaskCounts = true,
} = {}) {
  completed = Number.isFinite(Number(completed)) ? Number(completed) : 0;
  failed = Number.isFinite(Number(failed)) ? Number(failed) : 0;
  pendingApprovalCount = Number.isFinite(Number(pendingApprovalCount)) ? Number(pendingApprovalCount) : 0;
  if (taskStatusFeedbackBaseline == null) {
    taskStatusFeedbackBaseline = { completed, pendingApprovalCount, failed };
    return;
  }
  const completedGrew = compareTaskCounts && completed > taskStatusFeedbackBaseline.completed;
  const pendingApprovalsGrew = pendingApprovalCount > taskStatusFeedbackBaseline.pendingApprovalCount;
  const failedGrew = compareTaskCounts && failed > taskStatusFeedbackBaseline.failed;
  if (completedGrew) {
    playChatJadeSuccessSweep();
  }
  if (failedGrew) {
    playChatSealStamp("error");
  } else if (pendingApprovalsGrew) {
    playChatSealStamp("approval");
  }
  if (compareTaskCounts) {
    taskStatusFeedbackBaseline.completed = completed;
    taskStatusFeedbackBaseline.failed = failed;
  }
  taskStatusFeedbackBaseline.pendingApprovalCount = pendingApprovalCount;
}

function renderTaskStatusSummary(goals = [], runtimeTasks = taskRuntimeItems) {
  const snapshot = taskStatusSnapshot(goals, runtimeTasks);
  desktopTasksRunning = snapshot.running > 0;
  reportConsoleActivity();
  setBindText("task.statusRunning", String(snapshot.running));
  setBindText("task.statusQueued", String(snapshot.queued));
  setBindText("task.statusCompleted", String(snapshot.completed));
  setBindText("task.statusFailed", String(snapshot.failed));
  setBindText("task.successRate", `${snapshot.successRate}%`);
  const bar = document.querySelector('[data-role="task-success-rate-bar"]');
  if (bar) {
    bar.style.width = `${snapshot.successRate}%`;
  }
  const host = document.querySelector('[data-role="task-success-rate"]');
  if (host) {
    host.classList.toggle("has-failures", snapshot.failed > 0);
    host.classList.toggle("is-complete", snapshot.completed > 0 && snapshot.failed === 0 && snapshot.running === 0 && snapshot.queued === 0);
  }
  const pendingApprovalCount = Array.isArray(taskPendingApprovals) ? taskPendingApprovals.length : 0;
  syncChatTaskFeedback({
    completed: snapshot.completed,
    pendingApprovalCount,
    failed: snapshot.failed,
  });
}

function renderTaskTodoList(goals = [], runtimeTasks = taskRuntimeItems) {
  const host = document.querySelector('[data-role="task-todo-list"]');
  if (!host) {
    return;
  }
  const items = collectTaskTodoItems(goals, runtimeTasks).slice(0, 6);
  host.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("li");
    empty.className = "task-todo-empty";
    empty.textContent = "暂无进行中的任务";
    host.append(empty);
    return;
  }
  items.forEach((item) => {
    const meta = taskTodoStatusMeta(item.status);
    const li = document.createElement("li");
    li.className = "task-todo-item";
    li.title = item.title || item.name || "";
    const name = document.createElement("span");
    name.className = "task-todo-name";
    name.textContent = item.name;
    name.title = item.title || item.name;
    const badge = document.createElement("em");
    badge.className = `task-todo-badge ${meta.cls}`;
    badge.textContent = item.retry > 0 && meta.cls === "failed" ? `${meta.label} · 已重试 ${item.retry} 次` : meta.label;
    const time = document.createElement("b");
    time.className = "task-todo-time";
    // 只有运行中的当前任务滚动计时；完成/排队显示明确状态，避免旧任务出现数百小时计时。
    time.textContent = taskTodoTimeText(item);
    time.dataset.startedAt = item.status === "running" ? String(item.startedAt || 0) : "";
    li.append(name, badge, time);
    host.append(li);
  });
}

// 每秒刷新运行中任务的耗时文本（只改时间，不重建 DOM）
function tickTaskTodoTimers() {
  document.querySelectorAll('[data-role="task-todo-list"] .task-todo-time').forEach((node) => {
    const started = Number(node.dataset.startedAt);
    if (Number.isFinite(started) && started > 0) {
      node.textContent = formatTaskElapsed(started);
    }
  });
}

// 任务卡片简要名：去掉冗长前缀、截断到约 18 字符
function taskCardBriefName(name) {
  const text = String(name || "").trim();
  if (text.length <= 18) {
    return text;
  }
  return `${text.slice(0, 17)}…`;
}

function taskRenderAuditSummary(entries = []) {
  const list = document.querySelector('[data-role="task-audit-summary"]');
  setBindText("tasks.auditCount", String(entries.length));
  if (!list) {
    return;
  }
  list.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "task-window-empty";
    empty.textContent = "暂无审计摘要。";
    list.append(empty);
    return;
  }
  entries.slice().reverse().slice(0, 8).forEach((entry) => {
    const item = document.createElement("article");
    item.className = `task-audit-item is-${entry.status || "unknown"}`;
    const perm = entry.permission || {};
    item.innerHTML = `
      <strong>${escapeHtml(entry.tool_name || "-")}</strong>
      <p>${escapeHtml(entry.summary_text || entry.input_summary || "")}</p>
      <small>${escapeHtml(entry.caller || "-")} / ${escapeHtml(entry.status || "-")} / ${escapeHtml(perm.decision || "-")}</small>
    `;
    list.append(item);
  });
}

async function refreshState() {
  const requestedProjectGeneration = projectWorkspaceGeneration;
  try {
    const [state, vision] = await Promise.all([
      requestJson("/api/state"), requestJson("/api/agents/understanding"),
    ]);
    if (requestedProjectGeneration !== projectWorkspaceGeneration) return;
    if (projectWorkspaceScope !== String(state.workspace || "")) {
      if (projectWorkspaceScope) {
        resetWorkspaceBoundUiState(state.workspace);
      } else {
        projectInvalidateWorkspaceRequests(state.workspace);
        restoreIdeTabsOnInit();
      }
    }
    setText("overview.activeAgentCount", String(state.overview?.active_agent_count ?? 0));
    // 下拉框只反映实际保存的视觉配置，候选能力由后端按会话参数解析。
    visionUnderstandingAgents = (vision.agents || []).map(agent => ({...agent, id:agent.session_id}));
    activeOverviewVisionAgent = visionUnderstandingAgents.find(agent => agent.id === vision.active_session_id) || null;
    renderVisionAgentSelect(activeOverviewVisionAgent);
    setText("overview.chatRoomCount", String(state.overview?.chat_room_count ?? 0));
    activeWorkspaceId = state.workspace_id || null;
    updateActiveWorkspaceKey(composerDraftWorkspaceKey(state.workspace));
    setText("project.path", state.workspace);
    setChatWorkspacePath(state.workspace);
    setText("config.provider", state.models.reasoning);
    setText("config.model", state.models.vision);
    setVisionPreview(state.latest_capture);
    setText("tools.cli", state.tools.cli);
    setText("tools.skills", state.tools.skills);
    setText("tools.plugins", state.tools.plugins);
    setText("stability.mode", state.stability.mode);
  } catch (error) {
    if (requestedProjectGeneration !== projectWorkspaceGeneration) return;
    addMessage({
      author: "系统消息",
      text: `后端暂未连接：${error.message}`,
      kind: "thought",
      icon: "system-message",
    });
  }
}

function setSystemInfoText(role, value, title = "") {
  const node = document.querySelector(`[data-role="${role}"]`);
  if (!node) {
    return;
  }
  const text = value == null || value === "" ? "—" : String(value);
  node.textContent = text;
  node.title = title || text;
}

function setSystemConnectionState(state, text, title = "") {
  const dot = document.querySelector('[data-role="system-status-dot"]');
  const label = document.querySelector('[data-role="system-connection"]');
  const normalizedState = ["pending", "ok", "error"].includes(state) ? state : "pending";
  const displayText = text || "连接中";
  const accessibleText = title || `系统连接状态：${displayText}`;
  if (dot) {
    dot.classList.remove("is-pending", "is-ok", "is-error");
    dot.classList.add(`is-${normalizedState}`);
    dot.setAttribute("aria-label", accessibleText);
  }
  if (label) {
    label.classList.remove("is-pending", "is-ok", "is-error");
    label.classList.add(`is-${normalizedState}`);
    label.textContent = displayText;
    label.title = accessibleText;
  }
}

async function refreshSystemInfo() {
  try {
    setSystemConnectionState("pending", "连接中", "正在连接本地后端");
    const info = await requestJson("/api/system/info");
    setSystemConnectionState("ok", "已连接", "本地后端已连接");
    setSystemInfoText("system-workspace", workspaceLeafName(info.workspace) || "未配置", info.workspace);
    setSystemInfoText("system-port", info.port ? `:${info.port}` : "—");
    setSystemInfoText("system-build", info.build_version);
    setSystemInfoText("system-sessions", `${info.active_sessions ?? 0} 个`);
    await refreshAttributionAndRecovery();
    setOverviewWorkspaceName(info.workspace);
  } catch (error) {
    setSystemInfoText("system-workspace", "后端未连接", error.message);
    setSystemInfoText("system-port", "—");
    setSystemInfoText("system-build", "—");
    setSystemInfoText("system-sessions", "—");
    setSystemInfoText("system-attribution", "—");
    setSystemConnectionState("error", "未连接", `本地后端未连接：${error.message}`);
    syncSystemSafetyBadge({ unavailable: true });
    setOverviewWorkspaceName("");
  }
}

// RD4-05：归属／恢复呈现。三类“未确认”状态必须**如实**显示，不得显示成已完成：
// - 历史归属未记录（迁移前写入的运行，本就不会被补值）；
// - 遗留运行待收敛（收敛需先满足恢复前置条件）；
// - 非终态运行行：**它不等于提交失败**——正在执行的轮次也在这里；只有“执行已结束但终态提交失败”时
//   才会以这种形式残留，且不会被报成已完成（恢复走既有 orphan 收敛）。
let systemSafetyRefreshSerial = 0;
async function refreshAttributionAndRecovery() {
  const serial = ++systemSafetyRefreshSerial;
  try {
    const surface = await requestJson("/api/system/attribution-and-recovery");
    if (serial !== systemSafetyRefreshSerial) return;
    setSystemInfoText(
      "system-attribution",
      describeAttributionAndRecovery(surface),
      attributionDetailText(surface)
    );
    syncReleaseIsolationButton(surface?.input_safety_recovery);
    syncSystemSafetyBadge(surface?.input_safety_recovery);
    bindComputerUseRunsButton();
  } catch (error) {
    if (serial !== systemSafetyRefreshSerial) return;
    setSystemInfoText("system-attribution", "归属状态未知", error.message);
    syncReleaseIsolationButton(null);
    syncSystemSafetyBadge({ unavailable: true });
  }
}

function syncSystemSafetyBadge(safety) {
  const badge = document.querySelector('[data-role="chat-trace-safety-badge"]');
  if (!badge) return;
  // human_review_required 是保留的历史处置记录数；放行不删除记录，不能把它当当前待办。
  const unknown = !safety || safety.unavailable;
  const reviews = Number(safety?.unacknowledged_open_blocks ?? 0)
    + Number(safety?.unacknowledged_legacy_runs ?? 0);
  const pending = Number(safety?.pending_recovery_operations ?? 0);
  const label = unknown ? "状态未知"
    : reviews > 0 ? `待人工复核 ${reviews}`
    : pending > 0 ? "恢复处理中"
    : safety.accepts_new_input === false ? "输入隔离"
    : safety.accepts_new_input === true && safety.resource_state === "safe" ? ""
    : "状态未知";
  badge.textContent = label;
  badge.hidden = !label;
  badge.classList.toggle("needs-attention", !unknown && (reviews > 0 || (pending === 0 && safety.accepts_new_input === false)));
  badge.setAttribute("role", !unknown && reviews > 0 ? "alert" : "status");
  badge.setAttribute("aria-live", "polite");
}

function describeAttributionAndRecovery(surface) {
  const state = String(surface?.computer_use_store_state || "");
  if (state === "not-initialized") return "归属存储未初始化";
  if (state === "unreadable") return "归属存储不可读";
  const legacy = Number(surface?.legacy_unconverged_runs ?? 0);
  const intents = Number(surface?.pending_convergence_intents ?? 0);
  const live = Array.isArray(surface?.live_runtime_runs) ? surface.live_runtime_runs.length : 0;
  return (
    `历史归属未记录待收敛 ${legacy} · 收敛待对账 ${intents} · 非终态运行行 ${live}` +
    describeInputSafetyRecovery(surface?.input_safety_recovery)
  );
}

// 输入安全恢复（PR-01／P0-1）：把“还在办（待对账）”“在等人（待人工复核）”“真的挡路
// （未获放行的阻断／未获接受的遗留运行）”**分开**报。合并成一个“待处理 N”会掩盖到底在等谁——
// 那正是“一个无法判定的遗留运行导致永久隔离”长期不被发现的原因（台账 §B-80）。
function describeInputSafetyRecovery(safety) {
  if (!safety) return "";
  if (safety.unavailable) {
    return " · 输入安全状态不可读，当前输入状态未知（不代表没有待办或已开放）";
  }
  const pending = Number(safety.pending_recovery_operations ?? 0);
  const human = Number(safety.human_review_required ?? 0);
  const blocks = Number(safety.unacknowledged_open_blocks ?? 0);
  const runs = Number(safety.unacknowledged_legacy_runs ?? 0);
  const inputState = safety.accepts_new_input === true
    ? "当前输入已开放"
    : safety.accepts_new_input === false
      ? `当前输入仍隔离（资源状态：${safety.resource_state === "unknown" ? "未知" : safety.resource_state === "isolated" ? "隔离" : safety.resource_state || "未确认"}）`
      : "当前输入状态未知（不代表已开放）";
  return ` · 待对账恢复 ${pending} · 历史人工复核记录 ${human} · 未获放行阻断 ${blocks} · 待收敛遗留 ${runs} · ${inputState}`;
}

// 只有“真的挡路”的项才需要放行；纯 pending（还在办）不该提示人工介入。
function inputSafetyNeedsRelease(safety) {
  if (!safety || safety.unavailable) return false;
  return (
    Number(safety.unacknowledged_open_blocks ?? 0) > 0 ||
    Number(safety.unacknowledged_legacy_runs ?? 0) > 0
  );
}

function syncReleaseIsolationButton(safety) {
  const button = document.querySelector('[data-role="release-isolation"]');
  if (!button) return;
  const needed = inputSafetyNeedsRelease(safety);
  button.hidden = !needed;
  button.onclick = needed ? () => void releaseInputIsolation() : null;
}

// 人工恢复只收理由；确认和身份由可信桌面宿主产生，网页不持有证明或自报责任人。
async function releaseInputIsolation() {
  const invoke = tauriInvoke();
  if (!invoke) {
    window.alert("请从 CoolzhuAgent 桌面窗口进行输入安全恢复。普通浏览器不能代替原生人工确认。");
    return;
  }
  const button = document.querySelector('[data-role="release-isolation"]');
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    const surface = await requestJson("/api/system/attribution-and-recovery");
    const safety = surface?.input_safety_recovery;
    if (!inputSafetyNeedsRelease(safety)) {
      window.alert("当前没有需要人工接受的阻断或遗留运行；待对账、待复核不等同于已允许输入。");
      return;
    }
    const reason = (window.prompt("恢复理由（写清已核查的依据；下一步由桌面原生窗口确认）", "") || "").trim();
    if (!reason) return;
    const challenge = await requestJson("/api/system/recovery-challenge", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reason, evidence_refs: [],
        acknowledged_block_ids: safety.unacknowledged_block_ids || [],
        acknowledged_run_ids: safety.unacknowledged_run_ids || [],
      }),
    });
    if (!challenge.native_available || !challenge.challenge_id) {
      throw new Error(challenge.native_unavailable_reason || "可信桌面确认尚未就绪，输入保持隔离。");
    }
    const result = await invoke("confirm_recovery", { challengeId: challenge.challenge_id });
    window.alert(`已记录人工决定 ${result.decision_id || ""}\n结果：${result.outcome || "等待机器重新评估"}\n${result.message || "人工决定不等于已经解除输入隔离。"}`);
  } catch (error) {
    window.alert(`恢复未完成：${error?.message || error}\n当前输入状态以机器重新评估结果为准。`);
  } finally {
    if (button) button.disabled = false;
    await refreshAttributionAndRecovery();
  }
}

function attributionDetailText(surface) {
  const note = String(surface?.recovery_entry_note || "").trim();
  const base =
    "非终态运行行包含正在执行的轮次；“执行已结束但终态提交失败”时该轮会残留在这里，" +
    "不会被报成已完成。历史归属未记录是迁移前的真实缺口，不会被补值。" +
    "输入安全恢复分三态：待对账（还在办）／待人工复核（等人）／未获放行的阻断（真的挡路，可由人工放行解除）。" +
    "人工决定由桌面原生确认记录可信身份与理由，不删除事故记录、不重置安全库；是否开放输入仍由机器重新评估。";
  const safety = surface?.input_safety_recovery;
  const release = safety?.latest_release
    ? `最近放行：${safety.latest_release.operator}（epoch ${safety.latest_release.release_epoch}）`
    : "尚无人工放行记录。";
  const body = `${base}
${release}`;
  return note ? `${body}
${note}` : body;
}

// CU-01 的 UI 落列：列出最近的 CU 运行及其事实摘要。
//
// 为什么要有它：单个运行的报告要 call_id，而界面此前没有「选一个运行」的位置。
// 这里把列表与每条的事实摘要（每步输入状态计数／统一计数／基线是否成对／未确认释放事故数）
// 一次说清；**不谎报**——库不可读时如实说，而不是给一份空列表。
async function showComputerUseRuns() {
  let payload;
  try {
    payload = await requestJson("/api/computer-use/runs?limit=20");
  } catch (error) {
    addMessage({
      author: "Computer Use 运行",
      text: `读取运行列表失败：${error.message}`,
      kind: "thought",
      icon: "monitor-on",
    });
    return;
  }
  if (payload?.unavailable) {
    addMessage({
      author: "Computer Use 运行",
      text: `运行库不可用：${payload.unavailable}`,
      kind: "thought",
      icon: "monitor-on",
    });
    return;
  }
  const runs = Array.isArray(payload?.runs) ? payload.runs : [];
  if (runs.length === 0) {
    addMessage({
      author: "Computer Use 运行",
      text: "还没有 Computer Use 运行记录。",
      kind: "bot",
      icon: "monitor-on",
    });
    return;
  }
  const lines = runs.map((run) => {
    const statuses = run.step_status_counts || {};
    const statusText = ["complete", "partial", "unknown", "none"]
      .map((key) => `${key}:${Number(statuses[key] || 0)}`)
      .join(" ");
    const evidence = `基线${run.has_baseline ? "有" : "无"}/末帧${run.has_final_frame ? "有" : "无"}`;
    return (
      `· ${run.call_id}（${run.state}）` +
      ` 尝试${run.attempts} 已发送${run.input_sent} 部分${run.partial_input} 验收通过${run.verified_steps}` +
      ` ｜ 每步 ${statusText} ｜ ${evidence} ｜ 未确认释放事故 ${run.cleanup_incidents}`
    );
  });
  addMessage({
    author: "Computer Use 运行",
    text: `最近 ${runs.length} 次运行（部分／未知都**不会**算作完成，也不会自动重放）：
${lines.join("\n")}`,
    kind: "bot",
    icon: "monitor-on",
  });
}

function bindComputerUseRunsButton() {
  const button = document.querySelector('[data-role="cu-runs"]');
  if (button) {
    button.onclick = () => void showComputerUseRuns();
  }
}

// 总览卡头部工作区名：显示路径末段目录名，完整路径存 dataset 供点击复制
function setOverviewWorkspaceName(workspace) {
  const label = document.querySelector('[data-role="overview-workspace-label"]');
  const button = document.querySelector('[data-role="overview-workspace-name"]');
  const full = String(workspace || "").trim();
  const baseName = workspaceLeafName(full);
  if (label) {
    label.textContent = baseName || "当前工作区";
  }
  if (button) {
    const changed = button.dataset.workspacePath !== full;
    button.dataset.workspacePath = full;
    button.title = full ? `切换工程目录：${workspaceDisplayPath(full)}` : "工作区路径未就绪";
    // 完整路径就绪后才挂载配置页，不把截断的草稿存储键当作工程ID。
    if (changed && full) window.CoolzhuChatExperience?.syncModelSession(activeSessionId);
  }
}

function workspaceLeafName(workspace) {
  const full = String(workspace || "").trim();
  return full ? full.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || full : "";
}

// 只转换界面显示；工程身份、权限校验及请求仍使用原始路径。
function workspaceDisplayPath(workspace) {
  const path = String(workspace || "").trim();
  if (/^\\\\\?\\UNC\\/i.test(path)) return `\\\\${path.slice(8)}`;
  if (/^\\\\\?\\[a-z]:\\/i.test(path)) return path.slice(4);
  return path;
}

async function copyOverviewWorkspacePath() {
  const button = document.querySelector('[data-role="overview-workspace-name"]');
  const full = button?.dataset.workspacePath || "";
  if (!full) {
    return;
  }
  try {
    await navigator.clipboard.writeText(workspaceDisplayPath(full));
    button.classList.add("is-copied");
    window.setTimeout(() => button.classList.remove("is-copied"), 1200);
  } catch (error) {
    console.warn("[overview] copy workspace path failed", error);
  }
}

function overviewVisionAgentLabel(agent) {
  if (!agent) {
    return "未配置";
  }
  const name = agent.display_name || agent.name || agent.id || "视觉 Agent";
  return agent.model ? `${name} · ${agent.model}` : name;
}

function renderVisionAgentSelect(activeVisionAgent) {
  // 同时渲染设置窗口与总览的视觉理解模型选择器（候选 = vision/multimodal/video 会话；
  // ShowUI 是 grounding 后端不算 Agent）。选中项即 active_vision_session_id，可随时更换。
  const selects = [
    document.querySelector('[data-role="settings-vision-agent"]'),
    document.querySelector('[data-role="overview-vision-agent"]'),
  ].filter(Boolean);
  if (!selects.length) return;
  selects.forEach((select) => {
    select.replaceChildren();
    const noneOpt = document.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = "未配置 · 请选择视觉模型";
    select.append(noneOpt);
    visionUnderstandingAgents.forEach((session) => {
      const opt = document.createElement("option");
      opt.value = session.id;
      opt.textContent = session.display_name || session.name || session.id;
      select.append(opt);
    });
    const configured = activeVisionAgent?.id || "";
    select.value = visionUnderstandingAgents.some(session => session.id === configured) ? configured : "";
  });
}

function beginWorkspaceEdit(target = '[data-bind="project.path"]') {
  const node = typeof target === "string" ? document.querySelector(target) : target;
  if (!node || node.querySelector("input")) {
    return;
  }
  const current = node.textContent.trim();
  const input = document.createElement("input");
  input.className = "project-path-input";
  input.value = current;
  input.setAttribute("aria-label", "工程目录路径");
  node.replaceChildren(input);
  input.focus();
  input.select();
  let finalized = false;
  const restore = () => {
    const value = current || "未设置";
    if (node.dataset.role === "chat-workspace-path") {
      setChatWorkspacePath(value);
    } else {
      setText("project.path", current);
    }
  };
  input.addEventListener("keydown", async (event) => {
    if (event.key === "Escape") {
      finalized = true;
      restore();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      finalized = true;
      await saveWorkspacePath(input.value, current);
    }
  });
  input.addEventListener("blur", () => {
    if (!finalized && document.activeElement !== input) {
      restore();
    }
  });
}

async function saveWorkspacePath(path, fallbackPath) {
  const trimmed = String(path || "").trim();
  if (!trimmed) {
    setText("project.path", fallbackPath);
    setChatWorkspacePath(fallbackPath);
    return;
  }
  try {
    const result = await requestJson("/api/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: trimmed }),
    });
    setText("project.path", result.workspace);
    setChatWorkspacePath(result.workspace);
    await refreshWorkspaceBoundState(result.workspace);
    addMessage({
      author: "工程目录",
      text: `${result.message}\n${workspaceDisplayPath(result.workspace)}`,
      kind: "thought",
      icon: "task-list",
    });
  } catch (error) {
    setText("project.path", fallbackPath);
    setChatWorkspacePath(fallbackPath);
    addMessage({
      author: "工程目录",
      text: `路径切换失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  }
}

function setChatWorkspacePath(workspace) {
  const node = document.querySelector('[data-role="chat-workspace-path"]');
  const full = String(workspace || "").trim();
  const display = workspaceDisplayPath(full) || "未设置";
  setOverviewWorkspaceName(full);
  if (node) {
    node.replaceChildren();
    node.textContent = display;
    node.title = workspaceDisplayPath(full) || "工作目录未就绪";
  }
  const summary = document.querySelector('[data-role="chat-workspace-summary-path"]');
  if (summary) {
    summary.textContent = display;
    summary.title = workspaceDisplayPath(full) || "工作目录未就绪";
  }
  renderChatRightRailStatus();
}

async function refreshWorkspaceBoundState(workspace) {
  resetWorkspaceBoundUiState(workspace);
  await refreshState();

  const refreshSteps = [
    ["项目目录树", loadProjectTree],
    ["受保护路径规则", refreshProtectedPaths],
    ["完全访问权限", refreshFullAccessStatus],
    ["会话配置", loadSessions],
    ["智能体发送对象", loadAgents],
    ["聊天室", loadChatRooms],
    ["工具目录", loadToolsCatalog],
    ["工具审计", refreshToolAudit],
    ["目标任务", refreshGoals],
  ];

  for (const [label, loader] of refreshSteps) {
    try {
      await loader();
    } catch (error) {
      addMessage({
        author: "工程目录",
        text: `${label} 刷新失败：${error.message}`,
        kind: "thought",
        icon: "error-log",
      });
    }
  }
}

function resetWorkspaceBoundUiState(workspace) {
  closeTopChatPermissions();
  document.querySelector(".chat-room-diagnostics-modal")?.remove();
  if (projectWorkspaceScope) ideWorkspaceStates.set(projectWorkspaceScope, ideState);
  projectInvalidateWorkspaceRequests(workspace);
  const indexStatus = document.querySelector('[data-role="project-symbol-index-status"]');
  if (indexStatus) indexStatus.hidden = true;
  if (projectTreeClickTimer) {
    clearTimeout(projectTreeClickTimer);
    projectTreeClickTimer = null;
  }
  if (ideOmniState.debounceTimer) {
    window.clearTimeout(ideOmniState.debounceTimer);
    ideOmniState.debounceTimer = 0;
  }
  ideOmniState.pendingSeq += 1;
  if (ideOmniState.input) ideOmniState.input.value = "";
  hideIdeOmniResults();
  ideState = { tabs: [], activeTabId: null };
  ideEditorState = { path: "", startLine: 1, lineCount: 0, truncated: false, editable: false };
  ideViewDiffMode = "view";
  ideDiffLeft = "";
  ideDiffRight = "";
  updateIdeModeToggleButton();
  syncIdeDiffPathsUI();
  ideOutlineSeq += 1;
  void updateLspPreviewForFile("");
  setBusy(actionButtons.get("project-refresh"), false);
  setBusy(actionButtons.get("project-save"), false);
  setWorkbenchMotionState("project", WORKBENCH_MOTION_STATES.project, false);
  updateActiveWorkspaceKey(composerDraftWorkspaceKey(workspace), { preserveScroll: false });
  agentRegistry = { agents: [], active_agent_ids: [] };
  fusionTeams = [];
  sessionRegistry = { sessions: [], active_session_id: null, max_sessions: 10 };
  goalRoleRegistry = { roles: [], commander_session_id: null, generated_at: null };
  chatRoomRegistry = { rooms: [], active_room_id: null, max_rooms: 8 };
  resetRoomSearch();
  chatRoster = { room_id: null, members: [] };
  chatHandoffs = [];
  taskGoals = [];
  taskStatusFeedbackBaseline = null;
  handoffDrawerOpen = false;
  activeSessionId = null;
  setActiveChatRoom(null);
  scheduleRequestId++;
  taskScheduleRegistry = { tasks: [], due_count: 0, occurrences: [] };
  taskScheduleGoalRegistry = { goals: [] };
  document.querySelector('[data-role="schedule-goal-dialog"]')?.close();
  closeTaskChainModal(document.querySelector(".goal-chain-modal, .handoff-modal"));
  const goalTitle = document.querySelector('[data-role="goal-consult-title"]');
  if (goalTitle) goalTitle.value = "";
  showPanelFeedback("goal-create-feedback", "");
  showPanelFeedback("goal-role-feedback", "");
  clearScheduleFilters();
  resetTaskScheduleForm();
  showScheduleEditor(false, false);
  taskRenderSchedules(taskScheduleRegistry);
  taskRenderGoals(taskGoals);
  clearStaleApprovalForActiveScope();
  activeOverviewVisionAgent = null;
  visionUnderstandingAgents = [];
  taskFullAccessStatus = { full_access: false, permission_profile: "workspace-write" };
  selectedProjectPath = "";
  projectTreeRoot = null;
  expandedProjectPaths.clear();
  toolDetailCache = new Map();
  selectedMessageIds.clear();
  parkComposerDraft();
  closeGoalEventSources();

  renderAgentOptions([], []);
  renderSessionList([], null);
  renderChatRoomList([], null);
  renderHandoffList([]);
  taskRenderGoalRoleRisks([]);
  renderVisionAgentSelect(null);
  renderProjectTree([]);
  updateProjectPreview("请选择要预览的文件。", "工作区已切换");
  setSessionForm(null);
  updateSessionTrigger("暂无会话");
  updateChatRoomTrigger("主聊天室");
  setChatWorkspacePath(workspace);
  taskRenderFullAccessStatus(taskFullAccessStatus);
  setText("session.active", "加载中");
  setText("chat.current", "加载中");
  clearChatMessagesUi();
  restoreIdeTabsOnInit();
}

async function loadAvatarManifest() {
  try {
    const response = await fetch("./assets/avatars/manifest.json", { cache: "no-store" });
    if (!response.ok) {
      avatarManifest = [];
      avatarManifestByFile = new Map();
      renderAvatarPicker();
      renderOverviewMascot();
      return;
    }
    const manifest = await response.json();
    avatarManifest = Array.isArray(manifest) ? manifest.filter((item) => avatarPathAllowed(item?.file)) : [];
    avatarManifestByFile = new Map(avatarManifest.map((item) => [avatarPathFromFile(item.file), item]));
    renderSessionList(sessionRegistry.sessions || [], activeSessionId);
    // 头像清单可能晚于房间选择返回，不能用默认会话重置当前收件人。
    renderAgentOptions(sendableTargets(), getSelectedAgentIds());
    renderAvatarPicker();
    renderOverviewMascot();
  } catch (error) {
    avatarManifest = [];
    avatarManifestByFile = new Map();
    renderAvatarPicker();
    renderOverviewMascot();
  }
}

function avatarPathAllowed(file) {
  const value = String(file || "").trim().replace(/\\/g, "/");
  return /^(?:brand-v1\/)?[a-z0-9][a-z0-9._-]*\.(png|webp)$/i.test(value);
}

function avatarPathFromFile(file) {
  return `assets/avatars/${String(file || "").trim().replace(/\\/g, "/")}`;
}

function migrateLegacyAvatarPath(path, session) {
  return CoolzhuBrandAvatars.migrate(path, session);
}

function avatarUrl(path) {
  return CoolzhuBrandAvatars.url(path);
}

function iconUrl(icon) {
  const normalized = String(icon || "").trim().replace(/\.png$/i, "");
  const wuxiaIcon = WUXIA_ICON_ALIASES.get(normalized);
  if (wuxiaIcon) {
    return `./assets/icons-wuxia/${wuxiaIcon}.svg`;
  }
  return DEFAULT_PACKAGED_ICON_URL;
}

const WUXIA_ICON_ALLOW_LIST = new Set([
  "alert-triangle",
  "chat",
  "chevron",
  "delete",
  "stop",
  "send", "refresh", "search", "browser", "terminal", "check", "file", "settings",
  "save", "plus", "upload", "package-crate", "crosshair", "shield", "tasks", "context-ring",
  "maximize", "media", "vision", "diff", "link", "folder", "rename", "pause",
]);

function wuxiaIconElement(name, className = "wuxia-inline-icon") {
  const requested = String(name || "").trim();
  const safeName = WUXIA_ICON_ALLOW_LIST.has(requested) ? requested : "alert-triangle";
  const image = document.createElement("img");
  image.className = className;
  image.src = `./assets/icons-wuxia/${safeName}.svg`;
  image.alt = "";
  image.setAttribute("aria-hidden", "true");
  return image;
}

function setWuxiaIconOnly(node, name, label) {
  if (!node) {
    return;
  }
  // 权限异常徽记属于用户必须看到的状态，不能随按钮文案一起移除。
  const badge = node.querySelector('[data-role="chat-trace-safety-badge"]');
  node.replaceChildren(wuxiaIconElement(name, "wuxia-icon-only"));
  if (badge) node.append(badge);
  node.dataset.iconOnly = "true";
  node.dataset.label = label;
  node.setAttribute("aria-label", label);
  node.title = label;
}

// 仅转换固定操作控件，保留模型、工程、聊天室等选择器的当前值文字。
function initializeIconControls() {
  const actions = {
    "browser-window-back": ["chevron", "后退"],
    "browser-window-forward": ["chevron", "前进"],
    "browser-window-reload": ["refresh", "刷新网页"],
    "skills-catalog-refresh": ["refresh", "刷新 SKILL 目录"],
    "plugin-market-refresh": ["refresh", "刷新插件目录"],
    "dsh-market-search": ["search", "搜索插件"],
    "dsh-market-prev": ["chevron", "上一页"],
    "dsh-market-next": ["chevron", "下一页"],
    "chat-terminal-open": ["terminal", "在右栏打开终端"],
    "chat-history-open": ["search", "搜索聊天记录（Ctrl+Shift+F）"],
    "session-save": ["save", "保存模型会话配置"],
    "session-create": ["plus", "新建模型会话"],
    "session-reset": ["refresh", "重置模型会话"],
    "session-delete": ["delete", "删除模型会话"],
    "message-load-older": ["chevron", "加载更早消息"],
    "project-refresh": ["refresh", "刷新工程文件"],
    "lsp-preview-start": ["settings", "配置并启动语言服务"],
    "lsp-preview-refresh": ["refresh", "刷新语言服务诊断"],
    "lsp-preview-definition": ["crosshair", "跳转定义"],
    "lsp-preview-references": ["search", "查找引用"],
    "lsp-preview-close": ["stop", "关闭语言服务预览"],
  };
  for (const [action, [icon, label]] of Object.entries(actions)) {
    setWuxiaIconOnly(actionButtons.get(action), icon, label);
  }
  // 终端操作保留动词，区分中断一条命令与结束整个进程。
  const terminalActions = {
    "terminal-window-interrupt": ["pause", "中断当前命令（向终端发送 Ctrl+C）"],
    "terminal-window-close": ["stop", "结束终端及正在运行的命令"],
  };
  for (const [action, [icon, label]] of Object.entries(terminalActions)) {
    const button = actionButtons.get(action);
    if (!button) continue;
    button.prepend(wuxiaIconElement(icon));
    button.title = label;
    button.setAttribute("aria-label", label);
  }
  setWuxiaIconOnly(document.querySelector('[data-role="chat-usage-refresh"]'), "refresh", "刷新统计");
  const roles = {
    "chat-trace-refresh": ["refresh", "刷新运行轨迹"],
    "chat-trace-more": ["chevron", "查看更早轮次"],
    "preview-tabs-reopen": ["file", "打开已保留的预览标签"],
  };
  for (const [role, [icon, label]] of Object.entries(roles)) {
    setWuxiaIconOnly(document.querySelector(`[data-role="${role}"]`), icon, label);
  }
}

function sessionByAuthor(author) {
  const label = String(author || "").trim();
  if (!label) return null;
  const sessions = Array.isArray(sessionRegistry.sessions) ? sessionRegistry.sessions : [];
  return sessions.find((session) => {
    const display = session.display_name || `${session.name || session.id} (${session.model || "-"})`;
    return label === session.id || label === session.name || label === display || label.startsWith(display) || label.startsWith(session.name);
  }) || null;
}

function sessionById(sessionId) {
  const sessions = Array.isArray(sessionRegistry.sessions) ? sessionRegistry.sessions : [];
  return sessions.find((session) => session.id === sessionId) || null;
}

function avatarForSession(session) {
  return CoolzhuBrandAvatars.resolve(session);
}

function avatarForAuthor(author, sessionId, role, kind) {
  if (role === "user" || role === "tool" || kind === "user" || String(kind || "").startsWith("tool-") || kind === "computer-use") return null;
  const session = role === "assistant"
    ? chatMessageRecipient(sessionRegistry.sessions || [], sessionId, author)
    : sessionById(sessionId) || sessionByAuthor(author);
  return session ? avatarForSession(session) : null;
}

function avatarThemeForPath(path) {
  return avatarManifestByFile.get(migrateLegacyAvatarPath(path))?.theme_color || "#8fd3b1";
}

function defaultIconUrlForIcon(icon) {
  if (icon === "mario" || icon === "robot-message") {
    return `./${DEFAULT_BRAND_AVATAR_PATH}`;
  }
  return iconUrl(icon);
}

function defaultIconUrlForMessage(message) {
  return defaultIconUrlForIcon(iconForMessage(message));
}

function currentAvatarPathFromForm() {
  return document.querySelector('[data-action="session-avatar-toggle"]')?.dataset.avatar || "";
}

function setSessionAvatarForm(path) {
  const raw = String(path || "").trim();
  const normalized = CoolzhuBrandAvatars.isLegacy(raw) ? "" : raw;
  const automatic = avatarForSession({ provider: sessionProviderValue(), model: sessionModelValueFromForm() });
  const trigger = document.querySelector('[data-action="session-avatar-toggle"]');
  const preview = document.querySelector('[data-role="session-avatar-preview"]');
  const label = document.querySelector('[data-role="session-avatar-label"]');
  if (trigger) {
    trigger.dataset.avatar = normalized;
    trigger.style.setProperty("--avatar-theme", normalized ? avatarThemeForPath(normalized) : "#ffd552");
  }
  if (preview) {
    preview.src = avatarUrl(normalized || automatic);
  }
  if (label) {
    label.textContent = normalized ? (avatarManifestByFile.get(normalized)?.name || "自定义头像") : "随模型自动选择";
  }
  document.querySelectorAll("[data-avatar-choice]").forEach((node) => {
    node.classList.toggle("is-selected", node.dataset.avatarChoice === normalized);
  });
}

function renderAvatarPicker() {
  const picker = document.querySelector('[data-role="avatar-picker"]');
  if (!picker) return;
  picker.replaceChildren();
  const defaultButton = document.createElement("button");
  defaultButton.type = "button";
  defaultButton.className = "avatar-choice is-default";
  defaultButton.dataset.avatarChoice = "";
  defaultButton.innerHTML = `<span class="avatar-choice-fallback">默认</span><b>随模型自动选择</b>`;
  picker.append(defaultButton);

  avatarManifest.forEach((item) => {
    const path = avatarPathFromFile(item.file);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "avatar-choice";
    button.dataset.avatarChoice = path;
    button.style.setProperty("--avatar-theme", item.theme_color || "#ffd552");
    const img = document.createElement("img");
    img.src = avatarUrl(path);
    img.alt = "";
    const text = document.createElement("b");
    text.textContent = item.name || item.file;
    button.append(img, text);
    picker.append(button);
  });

  picker.querySelectorAll("[data-avatar-choice]").forEach((button) => {
    button.addEventListener("click", () => {
      setSessionAvatarForm(button.dataset.avatarChoice || "");
      closeAvatarPicker();
    });
  });
  setSessionAvatarForm(currentAvatarPathFromForm());
}

function mountAvatarPickerPortal() {
  const picker = document.querySelector('[data-role="avatar-picker"]');
  if (!picker) return null;
  if (!picker.classList.contains("is-portal")) {
    document.body.append(picker);
    picker.classList.add("is-portal");
  }
  return picker;
}

function positionAvatarPicker() {
  const picker = document.querySelector('[data-role="avatar-picker"]');
  const trigger = document.querySelector('[data-action="session-avatar-toggle"]');
  if (!picker || !trigger || picker.hidden || !picker.classList.contains("is-portal")) return;

  const viewportGap = 12;
  const triggerGap = 8;
  const triggerRect = trigger.getBoundingClientRect();
  const width = Math.min(360, Math.max(240, window.innerWidth - viewportGap * 2));
  const availableBelow = window.innerHeight - triggerRect.bottom - triggerGap - viewportGap;
  const availableAbove = triggerRect.top - triggerGap - viewportGap;
  const placeBelow = availableBelow >= Math.min(260, picker.scrollHeight) || availableBelow >= availableAbove;
  const availableHeight = placeBelow ? availableBelow : availableAbove;
  const maxHeight = Math.max(160, Math.min(350, availableHeight));
  const left = Math.min(
    Math.max(viewportGap, triggerRect.right - width),
    Math.max(viewportGap, window.innerWidth - width - viewportGap),
  );
  const top = placeBelow
    ? triggerRect.bottom + triggerGap
    : Math.max(viewportGap, triggerRect.top - triggerGap - maxHeight);

  picker.style.left = `${Math.round(left)}px`;
  picker.style.top = `${Math.round(top)}px`;
  picker.style.width = `${Math.round(width)}px`;
  picker.style.maxHeight = `${Math.round(maxHeight)}px`;
}

function toggleAvatarPicker(event) {
  event?.preventDefault();
  const picker = mountAvatarPickerPortal();
  if (!picker) return;
  if (!avatarManifest.length) {
    renderAvatarPicker();
  }
  const opening = picker.hidden;
  picker.hidden = !opening;
  if (opening) {
    requestAnimationFrame(positionAvatarPicker);
  }
}

function closeAvatarPicker() {
  const picker = document.querySelector('[data-role="avatar-picker"]');
  if (picker) picker.hidden = true;
}

// ── Fusion Team：模型聚合发送对象与设置面板 ────────────────────────────
// 发送对象是伪目标 `fusion:<id>`；只在「启用 + 主持/执行者配置完整 + 会话有效」时出现，
// 停用或配置残缺自动隐藏（后端保存接口与发送接口有同样的校验）。

let fusionTeams = [];

function fusionSendableTargets() {
  return (Array.isArray(fusionTeams) ? fusionTeams : [])
    .filter((team) => team?.enabled && team?.sendable && team?.target_id)
    .map((team) => ({
      id: team.target_id,
      name: `${team.name || "Fusion Team"}（团队）`,
      display_name: `${team.name || "Fusion Team"}（团队）`,
      selectable: true,
      enabled: true,
      fusion: true,
    }));
}

function sendableTargets() {
  const agents = Array.isArray(agentRegistry?.agents) ? agentRegistry.agents : [];
  return [...agents.filter(canSendToAgent), ...fusionSendableTargets()];
}

function setFusionTeamStatus(text) {
  const status = document.querySelector('[data-role="fusion-team-status"]');
  if (!status) return;
  status.textContent = text || "";
  status.hidden = !text;
}

async function loadFusionTeams() {
  const scope = projectRequestScope();
  try {
    const registry = await requestJson("/api/fusion/teams");
    if (!projectRequestScopeCurrent(scope)) return;
    fusionTeams = Array.isArray(registry?.teams) ? registry.teams : [];
  } catch (error) {
    if (!projectRequestScopeCurrent(scope)) return;
    fusionTeams = [];
    console.warn("Fusion Team 加载失败:", error);
  }
  renderFusionTeamPanel();
}

function renderFusionTeamPanel() {
  const section = document.querySelector('[data-role="fusion-team-section"]');
  if (!section) return;
  const team = fusionTeams[0] || null;
  const sessions = goalConsultCandidateSessions();
  const fill = (name, value, emptyText) => {
    const select = document.querySelector(`[data-role="fusion-team-${name}"]`);
    if (!select) return;
    select.replaceChildren();
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = emptyText;
    select.append(empty);
    sessions.forEach((session) => {
      const option = document.createElement("option");
      option.value = session.id;
      option.textContent = session.display_name || `${session.name || session.id} (${session.model || "-"})`;
      select.append(option);
    });
    select.value = sessions.some((session) => session.id === value) ? value : "";
  };
  fill("host", team?.members?.host?.session_id || "", "选择会话配置");
  fill("executor", team?.members?.executor?.session_id || "", "选择会话配置");
  fill("querier", team?.members?.querier?.session_id || "", "同执行者");
  const enabled = document.querySelector('[data-role="fusion-team-enabled"]');
  if (enabled) enabled.value = team?.enabled ? "true" : "false";
  const nameInput = document.querySelector('[data-role="fusion-team-name"]');
  if (nameInput) nameInput.value = team?.name || "";
  const web = document.querySelector('[data-role="fusion-team-web"]');
  if (web) web.value = team?.settings?.host_web_access ? "true" : "false";
  setFusionTeamStatus(
    team
      ? (team.sendable
          ? `已启用：发送对象中显示「${team.name || "Fusion Team"}（团队）」。`
          : `发送对象中不显示：${(team.issues || []).join("；") || (team.enabled ? "配置不完整" : "未启用")}`)
      : "尚未创建团队。配置主持/执行者并启用后，发送对象中才会出现 Team。",
  );
}

async function saveFusionTeam() {
  const button = actionButtons.get("fusion-team-save");
  const team = fusionTeams[0] || null;
  const payload = {
    name: document.querySelector('[data-role="fusion-team-name"]')?.value?.trim() || "Fusion Team",
    enabled: document.querySelector('[data-role="fusion-team-enabled"]')?.value === "true",
    host_session_id: document.querySelector('[data-role="fusion-team-host"]')?.value || "",
    executor_session_id: document.querySelector('[data-role="fusion-team-executor"]')?.value || "",
    querier_session_id: document.querySelector('[data-role="fusion-team-querier"]')?.value || "",
    settings: {
      host_web_access: document.querySelector('[data-role="fusion-team-web"]')?.value === "true",
    },
  };
  setBusy(button, true, "保存中");
  try {
    const saved = await requestJson(team ? `/api/fusion/teams/${team.id}` : "/api/fusion/teams", {
      method: team ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const index = fusionTeams.findIndex((item) => item.id === saved.id);
    if (index >= 0) fusionTeams[index] = saved; else fusionTeams.push(saved);
    // 发送对象联动：先重建勾选列表再按现有选择恢复，禁用/残缺时 Team 自动消失。
    const currentSelection = getSelectedAgentIds();
    renderAgentOptions(sendableTargets(), currentSelection);
    restoreAgentTargets(sendableTargets(), currentSelection, activeChatRoomId);
    renderFusionTeamPanel();
  } catch (error) {
    setFusionTeamStatus(`保存失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

async function loadAgents() {
  const scope = projectRequestScope();
  try {
    const registry = await requestJson("/api/agents");
    if (!projectRequestScopeCurrent(scope)) return;
    agentRegistry = registry;
    await loadFusionTeams();
    if (!projectRequestScopeCurrent(scope) || agentRegistry !== registry) return;
    const selectable = registry.agents.filter(canSendToAgent);
    const active = selectable.find((agent) => registry.active_agent_ids.includes(agent.id)) ?? selectable[0];

    setText("agent.current", active ? `${active.name} (${active.model})` : "未选择");
    setText("agent.provider", active?.provider ?? "未配置");
    setText("agent.model", active?.model ?? "未配置");
    setText("agent.key", active?.api_key_status ?? "待配置");
    setText("agent.memoryState", registry.memory.architecture === "beads" ? "beads 分层" : "会话独立");
    setText("agent.memory", registry.memory.scope);
    setText("agent.window", registry.memory.window_strategy);
    renderAgentOptions(sendableTargets(), registry.active_agent_ids);
    restoreAgentTargets(sendableTargets(), registry.active_agent_ids, activeChatRoomId);
    renderGoalRoleAssignmentMatrix();
    renderOverviewHealth(agentRegistry);
    renderOverviewMascot();
  } catch (error) {
    if (!projectRequestScopeCurrent(scope)) return;
    agentRegistry = { agents: [], active_agent_ids: [] };
    fusionTeams = [];
    setText("agent.current", "加载失败");
    setText("agent.provider", "加载失败");
    setText("agent.model", "加载失败");
    setText("agent.key", "加载失败");
    setText("agent.memoryState", "加载失败");
    renderAgentOptions([], []);
    renderOverviewHealth(agentRegistry);
    renderOverviewMascot();
    addMessage({
      author: "Agent 状态",
      text: `Agent 状态加载失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  }
  renderChatRightRailStatus();
}

async function loadSessions() {
  try {
    const registry = await requestJson("/api/sessions");
    sessionRegistry = registry;
    activeSessionId = registry.active_session_id ?? registry.sessions[0]?.id ?? null;
    clearStaleApprovalForActiveScope();
    renderSessionList(registry.sessions, activeSessionId);
    renderChatRoster();
    renderTaskScheduleSessionOptions();
    renderGoalRoleAssignmentMatrix();
    renderFusionTeamPanel();
    renderVisionAgentSelect(activeOverviewVisionAgent);
    renderOverviewMascot();

    const active = registry.sessions.find((session) => session.id === activeSessionId) ?? registry.sessions[0];
    setSessionForm(active);
    syncActiveSessionSummary(active);
    if (active) {
      setText("agent.current", active.display_name);
      setText("agent.provider", active.provider);
      setText("agent.model", active.model);
      setText("agent.key", active.api_key_status || "待配置");
      setText("agent.memoryState", "会话独立");
      setText("session.active", active.display_name);
    } else {
      setText("session.active", "暂无会话");
    }
  } catch (error) {
    sessionRegistry = { sessions: [], active_session_id: null, max_sessions: 10 };
    activeSessionId = null;
    clearStaleApprovalForActiveScope();
    renderSessionList([], null);
    renderGoalRoleAssignmentMatrix();
    renderFusionTeamPanel();
    setSessionForm(null);
    setText("agent.current", "加载失败");
    setText("session.active", "加载失败");
    addMessage({
      author: "会话管理",
      text: `会话加载失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  }
  renderChatRightRailStatus();
  window.CoolzhuChatExperience?.syncModelSession(activeSessionId);
}

function syncActiveSessionSummary(session) {
  window.CoolzhuWorkspacePanels?.scopeChanged();
  if (chatToolWindowId === "terminal") void terminalWindowRestore();
  if (!session) {
    setText("session.active", "暂无会话");
    setText("agent.current", "暂无会话");
    setText("agent.provider", "-");
    setText("agent.model", "-");
    setText("agent.key", "-");
    setText("agent.memoryState", "-");
    renderChatRightRailStatus();
    return;
  }
  setText("session.active", session.display_name);
  setText("agent.current", session.display_name);
  setText("agent.provider", session.provider || "-");
  setText("agent.model", session.model || "-");
  setText("agent.key", session.api_key_status || "待配置");
  setText("agent.memoryState", "会话独立");
  renderChatRightRailStatus();
}

async function loadChatRooms() {
  const scope = projectRequestScope();
  const serial = chatRoomSwitchSerial;
  const registry = await requestJson("/api/chat/rooms");
  if (!projectRequestScopeCurrent(scope) || serial !== chatRoomSwitchSerial) return;
  chatRoomRegistry = registry;
  const active = registry.rooms.find(room => room.id === registry.active_room_id) ?? registry.rooms[0];
  await showActiveChatRoom(active);
}

function clearChatMessagesUi(label = "暂无聊天记录") {
  chatHistoryLoadVersion++;
  chatHistorySync?.stop();
  const list = chatMessageList();
  list?.replaceChildren();
  renderChatMessageEmptyState(list, label);
  messagePaging = { roomId: null, hasMore: false, nextBefore: null };
  selectedMessageIds.clear();
  updateLoadOlderButton();
  updateReferenceSelection();
  setText("chat.current", label || "暂无聊天室");
  renderChatRoster();
  renderHandoffList([]);
}

function memoryWindowSessionId() {
  return activeSessionId || sessionRegistry.active_session_id || sessionRegistry.sessions?.[0]?.id || "";
}

function memoryWindowSessionEndpoint(suffix = "") {
  const sessionId = memoryWindowSessionId();
  if (!sessionId) {
    return "";
  }
  return `/api/sessions/${encodeURIComponent(sessionId)}${suffix}`;
}

function memoryWindowBeadEndpoint(beadId) {
  return memoryWindowSessionEndpoint(`/beads/${encodeURIComponent(beadId)}`);
}

async function loadSessionBeads(sessionId = memoryWindowSessionId()) {
  const scope = chatViewScope("beads");
  if (!sessionId) {
    memoryWindowMode = "enabled";
    memoryWindowRenderMode();
    memoryWindowSetBeads([], memoryWindowDeriveSummary([]));
    return [];
  }
  const response = await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/beads`);
  if (!scope.current()) return [];
  memoryWindowMode = memoryWindowNormalizeMode(response.session?.memory_mode);
  memoryWindowRenderMode();
  memoryWindowSetBeads(response.beads || [], response.summary);
  return memoryWindowBeads;
}

async function memoryWindowRefresh() {
  const beads = await loadSessionBeads();
  await memoryWindowRefreshPreviews();
  await memoryWindowRefreshJobs();
  await memoryWindowRefreshHistory();
  return beads;
}

function memoryJobTypeLabel(type) {
  return {
    extraction: "提取",
    edges: "关联图",
    consolidation: "巩固",
  }[String(type || "")] || String(type || "作业");
}

function memoryJobStatusLabel(status) {
  return {
    queued: "排队中",
    running: "执行中",
    succeeded: "已完成",
    failed: "失败",
  }[String(status || "")] || String(status || "未知");
}

function memoryWindowRenderJobs() {
  const list = document.querySelector('[data-role="memory-job-list"]');
  const status = document.querySelector('[data-role="memory-job-status"]');
  if (!list) {
    return;
  }
  list.replaceChildren();
  const active = memoryWindowJobs.filter((job) => ["queued", "running"].includes(job.status));
  if (status) {
    status.textContent = active.length
      ? `${active.length} 个执行中`
      : (memoryWindowJobs.length ? `最近：${memoryJobStatusLabel(memoryWindowJobs[0].status)}` : "暂无作业");
  }
  if (!memoryWindowJobs.length) {
    const empty = document.createElement("span");
    empty.className = "memory-window-job-empty";
    empty.textContent = "暂无生命周期作业。";
    list.append(empty);
    return;
  }
  memoryWindowJobs.slice(0, 6).forEach((job) => {
    const row = document.createElement("div");
    row.className = `memory-window-job-row is-${job.status || "unknown"}`;
    const meta = document.createElement("span");
    meta.className = "memory-window-job-meta";
    meta.textContent = `${memoryJobTypeLabel(job.job_type)} · ${memoryJobStatusLabel(job.status)} · ${Number(job.progress || 0)}%`;
    row.append(meta);
    if (job.result_count !== null && job.result_count !== undefined) {
      const result = document.createElement("small");
      result.textContent = `结果 ${job.result_count}`;
      row.append(result);
    }
    if (job.error) {
      const error = document.createElement("small");
      error.className = "memory-window-job-error";
      error.title = job.error;
      error.textContent = job.error;
      row.append(error);
    }
    if (job.status === "failed") {
      const retry = document.createElement("button");
      retry.className = "mini-button";
      retry.dataset.action = "memory-job-retry";
      retry.dataset.memoryJobType = job.job_type || "";
      retry.type = "button";
      retry.textContent = "重试";
      row.append(retry);
    }
    list.append(row);
  });
}

async function memoryWindowRefreshJobs(button = null) {
  const endpoint = memoryWindowSessionEndpoint("/memory/jobs");
  if (!endpoint) {
    memoryWindowJobs = [];
    memoryWindowRenderJobs();
    return [];
  }
  if (button) {
    setBusy(button, true, "刷新中");
  }
  try {
    const response = await requestJson(endpoint);
    memoryWindowJobs = Array.isArray(response.jobs) ? response.jobs : [];
    memoryWindowRenderJobs();
    if (memoryWindowJobs.some((job) => ["queued", "running"].includes(job.status))) {
      window.setTimeout(() => memoryWindowRefreshJobs(), 900);
    }
    return memoryWindowJobs;
  } catch (error) {
    memoryWindowJobs = [];
    memoryWindowRenderJobs();
    addMessage({ author: "记忆窗口", text: `作业状态加载失败：${error.message}`, kind: "thought", icon: "error-log" });
    return [];
  } finally {
    if (button) {
      setBusy(button, false);
    }
  }
}

function memoryHistoryStatusLabel(status) {
  return {
    open: "进行中",
    completed: "已完成",
    compacted: "已压缩",
  }[String(status || "")] || String(status || "未知");
}

function memoryWindowRenderHistory() {
  const list = document.querySelector('[data-role="memory-history-list"]');
  const status = document.querySelector('[data-role="memory-history-status"]');
  if (!list) {
    return;
  }
  list.replaceChildren();
  const turns = Array.isArray(memoryWindowHistory.turns) ? memoryWindowHistory.turns : [];
  const items = Array.isArray(memoryWindowHistory.items) ? memoryWindowHistory.items : [];
  if (status) {
    status.textContent = turns.length
      ? `${turns.length} 个轮次 · ${items.length} 个条目${memoryWindowHistory.has_more ? " · 还有更早" : ""}`
      : "暂无历史";
  }
  if (!turns.length) {
    const empty = document.createElement("span");
    empty.className = "memory-window-history-empty";
    empty.textContent = "暂无可分页的会话历史。";
    list.append(empty);
    return;
  }
  const itemsByTurn = new Map();
  items.forEach((item) => {
    const bucket = itemsByTurn.get(item.turn_id) || [];
    bucket.push(item);
    itemsByTurn.set(item.turn_id, bucket);
  });
  turns.forEach((turn) => {
    const row = document.createElement("div");
    row.className = `memory-window-history-row is-${turn.status || "unknown"}`;
    const meta = document.createElement("span");
    meta.className = "memory-window-history-meta";
    meta.textContent = `${memoryHistoryStatusLabel(turn.status)} · ${turn.item_ids?.length || 0} 个条目`;
    row.append(meta);
    const preview = document.createElement("small");
    const turnItems = itemsByTurn.get(turn.id) || [];
    preview.textContent = turnItems
      .map((item) => `${item.kind}: ${String(item.content || "").replace(/\s+/g, " ").slice(0, 120)}`)
      .join(" | ");
    row.append(preview);
    if (turn.status !== "compacted") {
      const actions = document.createElement("span");
      actions.className = "memory-window-history-actions";
      const fork = document.createElement("button");
      fork.type = "button";
      fork.className = "mini-button";
      fork.dataset.historyAction = "fork";
      fork.dataset.historyCursor = turn.id;
      fork.textContent = "分叉";
      fork.title = "从该轮次创建独立会话分支";
      actions.append(fork);
      if (turn.status === "completed") {
        const rollback = document.createElement("button");
        rollback.type = "button";
        rollback.className = "mini-button danger";
        rollback.dataset.historyAction = "rollback";
        rollback.dataset.historyCursor = turn.id;
        rollback.append(
          Object.assign(document.createElement("img"), {
            src: "./assets/icons-wuxia/refresh.svg",
            alt: "",
          }),
          document.createTextNode("回滚"),
        );
        rollback.querySelector("img")?.setAttribute("aria-hidden", "true");
        rollback.title = "移除该轮次之后的消息与自动压缩记忆";
        actions.append(rollback);
      }
      row.append(actions);
    }
    list.append(row);
  });
}

async function memoryWindowRefreshHistory(button = null) {
  const endpoint = memoryWindowSessionEndpoint("/history?limit=6");
  if (!endpoint) {
    memoryWindowHistory = { turns: [], items: [], has_more: false, next_before: null };
    memoryWindowRenderHistory();
    return memoryWindowHistory;
  }
  if (button) {
    setBusy(button, true, "刷新中");
  }
  try {
    const response = await requestJson(endpoint);
    memoryWindowHistory = {
      turns: Array.isArray(response.turns) ? response.turns : [],
      items: Array.isArray(response.items) ? response.items : [],
      has_more: Boolean(response.has_more),
      next_before: response.next_before || null,
    };
    memoryWindowRenderHistory();
    return memoryWindowHistory;
  } catch (error) {
    memoryWindowHistory = { turns: [], items: [], has_more: false, next_before: null };
    memoryWindowRenderHistory();
    addMessage({ author: "记忆窗口", text: `历史加载失败：${error.message}`, kind: "thought", icon: "error-log" });
    return memoryWindowHistory;
  } finally {
    if (button) {
      setBusy(button, false);
    }
  }
}

async function memoryWindowValidateEvents(button = null) {
  const endpoint = memoryWindowSessionEndpoint("/events?limit=6");
  const status = document.querySelector('[data-role="memory-history-events-status"]');
  if (!endpoint) {
    if (status) {
      status.textContent = "事件回放不可用：暂无会话";
    }
    return;
  }
  if (button) {
    setBusy(button, true, "校验中");
  }
  try {
    const response = await fetch(endpoint, { headers: { Accept: "application/x-ndjson" } });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(text || `HTTP ${response.status}`);
    }
    const lines = text.split(/\r?\n/).filter((line) => line.trim());
    const events = lines.map((line) => JSON.parse(line));
    const schemaOk = events.every((event) => event.schema === "coolzhu.agent.event.v1");
    const sequenceOk = events.every((event, index) => Number(event.sequence) === index);
    const idsOk = events.every((event) => typeof event.event_id === "string" && event.event_id.length > 0);
    if (!schemaOk || !sequenceOk || !idsOk) {
      throw new Error("schema / sequence / event_id 校验失败");
    }
    if (status) {
      const toolCalls = events.filter((event) => event.event_type === "tool.call").length;
      const toolResults = events.filter((event) => event.event_type === "tool.result").length;
      const reasoningEvents = events.filter((event) => event.event_type === "reasoning.completed").length;
      status.textContent = `${events.length} 个事件 · coolzhu.agent.event.v1 · JSONL 有序 · 推理 ${reasoningEvents} / 工具调用 ${toolCalls} / 工具结果 ${toolResults}`;
    }
    return events;
  } catch (error) {
    if (status) {
      status.textContent = `JSONL 校验失败：${error.message}`;
    }
    addMessage({ author: "记忆窗口", text: `事件回放校验失败：${error.message}`, kind: "thought", icon: "error-log" });
    return [];
  } finally {
    if (button) {
      setBusy(button, false);
    }
  }
}

async function memoryWindowStartJob(button, retry = false) {
  const endpoint = memoryWindowSessionEndpoint("/memory/jobs");
  const jobType = button?.dataset?.memoryJobType || "";
  if (!endpoint || !jobType) {
    return;
  }
  setBusy(button, true, retry ? "重试中" : "排队中");
  try {
    const response = await requestJson(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job_type: jobType, retry }),
    });
    const job = response.job;
    if (job) {
      memoryWindowJobs = [job, ...memoryWindowJobs.filter((entry) => entry.id !== job.id)];
      memoryWindowRenderJobs();
    }
    await memoryWindowRefreshJobs();
  } catch (error) {
    addMessage({ author: "记忆窗口", text: `记忆${memoryJobTypeLabel(jobType)}作业启动失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

function memoryWindowSetBeads(beads = [], summary = null) {
  memoryWindowBeads = Array.isArray(beads) ? beads : [];
  memoryWindowSummary = summary || memoryWindowDeriveSummary(memoryWindowBeads);
  memoryWindowPopulateFilterOptions(memoryWindowBeads);
  memoryWindowRenderInsights();
  memoryWindowRenderBeadList();
}

function memoryWindowDeriveSummary(beads = []) {
  const explicit = beads.filter((bead) => {
    const id = String(bead.id || "");
    return !id.endsWith("-person") && !id.endsWith("-task");
  }).length;
  return {
    total: beads.length,
    explicit,
    defaulted: explicit === 0 && beads.length > 0,
    pinned: beads.filter((bead) => bead.pinned).length,
    prompt_candidates: beads.filter((bead) => bead.layer !== "L4").length,
    by_layer: {},
    by_kind: {},
    max_beads: 0,
  };
}

function memoryWindowSetRoleText(role, value) {
  const node = document.querySelector(`[data-role="${role}"]`);
  if (node) {
    node.textContent = String(value ?? "-");
  }
}

function memoryWindowNormalizeMode(value) {
  return ["enabled", "disabled", "polluted"].includes(String(value || "")) ? String(value) : "enabled";
}

function memoryWindowRenderMode() {
  const select = document.querySelector('[data-role="memory-window-mode"]');
  if (select) {
    select.value = memoryWindowNormalizeMode(memoryWindowMode);
  }
}

async function memoryWindowUpdateMode(event) {
  const endpoint = memoryWindowSessionEndpoint("/memory-mode");
  if (!endpoint) {
    memoryWindowRenderMode();
    return;
  }
  const previous = memoryWindowMode;
  const requested = memoryWindowNormalizeMode(event?.target?.value);
  memoryWindowMode = requested;
  try {
    const response = await requestJson(endpoint, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memory_mode: requested }),
    });
    memoryWindowMode = memoryWindowNormalizeMode(response.memory_mode || response.session?.memory_mode);
    memoryWindowRenderMode();
    await loadSessions();
    await memoryWindowRefreshPreviews();
  } catch (error) {
    memoryWindowMode = previous;
    memoryWindowRenderMode();
    addMessage({ author: "记忆窗口", text: `记忆模式切换失败：${error.message}`, kind: "thought", icon: "error-log" });
  }
}

function memoryWindowRenderInsights() {
  const summary = memoryWindowSummary || memoryWindowDeriveSummary(memoryWindowBeads);
  const tokenBudget = memoryWindowContextPreview?.token_budget;
  memoryWindowSetRoleText("memory-summary-total", summary.total ?? memoryWindowBeads.length);
  memoryWindowSetRoleText("memory-summary-pinned", summary.pinned ?? 0);
  memoryWindowSetRoleText("memory-summary-prompt", summary.prompt_candidates ?? 0);
  memoryWindowSetRoleText("memory-context-total", tokenBudget?.total ?? 0);
}

function memoryWindowPopulateFilterOptions(beads = []) {
  memoryWindowPopulateSelect("memory-window-kind", beads.map((bead) => bead.kind).filter(Boolean));
  memoryWindowPopulateSelect("memory-window-layer", beads.map((bead) => bead.layer).filter(Boolean));
  memoryWindowPopulateSelect("memory-window-source-filter", beads.map((bead) => bead.source || bead.origin_table).filter(Boolean));
}

function memoryWindowPopulateSelect(role, values) {
  const select = document.querySelector(`[data-role="${role}"]`);
  if (!select) {
    return;
  }
  const current = select.value;
  select.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = "全部";
  select.append(all);
  Array.from(new Set(values.map((value) => String(value).trim()).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b, "zh-CN"))
    .forEach((value) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      select.append(option);
    });
  select.value = Array.from(select.options).some((option) => option.value === current) ? current : "";
}

function memoryWindowFilters() {
  return {
    query: document.querySelector('[data-role="memory-window-query"]')?.value?.trim().toLowerCase() || "",
    kind: document.querySelector('[data-role="memory-window-kind"]')?.value || "",
    layer: document.querySelector('[data-role="memory-window-layer"]')?.value || "",
    pinned: document.querySelector('[data-role="memory-window-pinned"]')?.value || "",
    source: document.querySelector('[data-role="memory-window-source-filter"]')?.value || "",
  };
}

function memoryWindowApplyFilters() {
  memoryWindowSelectedBeadId = null;
  memoryWindowRenderBeadList();
  memoryWindowSchedulePreviewRefresh();
}

function memoryWindowFilteredBeads() {
  const filters = memoryWindowFilters();
  return memoryWindowBeads.filter((bead) => {
    if (filters.kind && bead.kind !== filters.kind) return false;
    if (filters.layer && bead.layer !== filters.layer) return false;
    if (filters.pinned && String(Boolean(bead.pinned)) !== filters.pinned) return false;
    const source = bead.source || bead.origin_table || "";
    if (filters.source && source !== filters.source) return false;
    if (filters.query && !memoryWindowSearchText(bead).includes(filters.query)) return false;
    return true;
  });
}

function memoryWindowSearchText(bead) {
  return [
    bead.id,
    bead.summary,
    bead.kind,
    bead.layer,
    bead.source,
    bead.origin_table,
    bead.origin_message_id,
  ].filter(Boolean).join(" ").toLowerCase();
}

function memoryWindowRenderBeadList() {
  const list = document.querySelector('[data-role="memory-bead-list"]');
  if (!list) {
    return;
  }
  list.replaceChildren();
  const visible = memoryWindowFilteredBeads();
  setText("memoryWindow.count", `${visible.length} / ${memoryWindowBeads.length} 条记忆`);
  if (!visible.length) {
    const empty = document.createElement("div");
    empty.className = "memory-window-empty";
    empty.textContent = memoryWindowBeads.length ? "当前筛选下没有匹配记忆。" : "暂无显式记忆。";
    list.append(empty);
    memoryWindowRenderConstellation([]);
    memoryWindowRenderDetail(null);
    return;
  }

  if (!visible.some((bead) => bead.id === memoryWindowSelectedBeadId)) {
    memoryWindowSelectedBeadId = visible[0]?.id ?? null;
  }

  visible.forEach((bead) => {
    const item = document.createElement("article");
    item.className = "memory-bead-item";
    item.dataset.beadId = bead.id;
    item.classList.toggle("is-active", bead.id === memoryWindowSelectedBeadId);

    const select = document.createElement("button");
    select.type = "button";
    select.className = "memory-window-bead-select";
    select.dataset.action = "memory-bead-select";
    select.dataset.beadId = bead.id;

    const title = document.createElement("strong");
    title.title = bead.summary || bead.id;
    title.textContent = bead.summary || bead.id || "未命名记忆";

    const meta = document.createElement("span");
    meta.textContent = [
      bead.layer || "L?",
      bead.kind || "kind?",
      bead.pinned ? "pinned" : "",
      bead.token_count ? `${bead.token_count} tok` : "",
    ].filter(Boolean).join(" · ");

    const source = document.createElement("small");
    source.textContent = bead.source || bead.origin_table || "无来源";
    select.append(title, meta, source);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "mini-button danger";
    button.dataset.action = "memory-bead-delete";
    button.dataset.beadId = bead.id;
    button.dataset.beadSummary = bead.summary || bead.id;
    setWuxiaIconOnly(button, "delete", "删除记忆");
    item.append(select, button);
    list.append(item);
  });

  memoryWindowRenderConstellation(visible);
  memoryWindowRenderDetail(visible.find((bead) => bead.id === memoryWindowSelectedBeadId) || visible[0]);
}

// 记忆星状图：以当前会话为中心节点，记忆 beads 为外围星点。
// 环半径 = Layer(L1 最近/L4 最远)；颜色 = Kind；星点大小 = 置信度；pinned 高亮描边。
// 点击星点 = 选中该记忆（复用 memoryWindowSelectedBeadId）；hover 显示摘要。
const MEMORY_LAYER_RING = { L1: 0.30, L2: 0.50, L3: 0.70, L4: 0.92 };
const MEMORY_KIND_COLOR = {
  chat: "#4da3ff",
  decision: "#ffb454",
  tool: "#5fd28b",
  fact: "#c08cff",
  task: "#ff7a91",
};
function memoryConstellationColor(kind) {
  return MEMORY_KIND_COLOR[String(kind || "").toLowerCase()] || "#9aa7c7";
}
function memoryWindowRenderConstellation(beads = []) {
  const host = document.querySelector('[data-role="memory-constellation"]');
  if (!host) {
    return;
  }
  host.replaceChildren();
  if (!beads.length) {
    const empty = document.createElement("div");
    empty.className = "memory-window-empty";
    empty.textContent = "暂无记忆可视化。";
    host.append(empty);
    return;
  }
  const W = 360;
  const H = 320;
  const cx = W / 2;
  const cy = H / 2;
  const maxR = Math.min(W, H) / 2 - 26;
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "memory-constellation-svg");
  svg.setAttribute("role", "img");

  // 同心环（Layer 参考线）
  ["L1", "L2", "L3", "L4"].forEach((layer) => {
    const ring = document.createElementNS(NS, "circle");
    ring.setAttribute("cx", cx);
    ring.setAttribute("cy", cy);
    ring.setAttribute("r", (MEMORY_LAYER_RING[layer] * maxR).toFixed(1));
    ring.setAttribute("class", "memory-constellation-ring");
    svg.append(ring);
  });

  // 计算每个 bead 的关联度（连接的其它消息数）：同 source 或关键词重叠≥2。
  // 关联度越高 = 价值越大 = 星点越大、越亮；关联度低 = 易被老化 = 暗淡。
  const beadKeywords = (text) => new Set(
    String(text || "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .flatMap((seg) => (/[一-鿿]/.test(seg) ? Array.from(seg).filter((c) => /[一-鿿]/.test(c)) : (seg.length >= 2 ? [seg] : [])))
  );
  const kwCache = beads.map((b) => beadKeywords(b.summary));
  const degreeOf = (i) => {
    let degree = 0;
    for (let j = 0; j < beads.length; j += 1) {
      if (i === j) continue;
      if (beads[i].source && beads[i].source === beads[j].source) { degree += 1; continue; }
      let shared = 0;
      kwCache[i].forEach((k) => { if (kwCache[j].has(k)) shared += 1; });
      if (shared >= 2) degree += 1;
    }
    return degree;
  };
  const degrees = beads.map((_, i) => degreeOf(i));
  const maxDegree = Math.max(1, ...degrees);
  const degreeById = new Map(beads.map((b, i) => [b.id, degrees[i]]));

  // 按 layer 分组、在各自环上均匀分布角度
  const byLayer = {};
  beads.forEach((bead) => {
    const layer = MEMORY_LAYER_RING[bead.layer] ? bead.layer : "L2";
    (byLayer[layer] = byLayer[layer] || []).push(bead);
  });

  Object.entries(byLayer).forEach(([layer, items]) => {
    const r = MEMORY_LAYER_RING[layer] * maxR;
    items.forEach((bead, index) => {
      const angle = (index / items.length) * Math.PI * 2 - Math.PI / 2;
      const x = cx + r * Math.cos(angle);
      const y = cy + r * Math.sin(angle);
      const confidence = Number(bead.confidence);
      const degree = degreeById.get(bead.id) || 0;
      // 大小主要由关联度（价值）决定，置信度次之；pinned 给最小尺寸保底。
      const valueRatio = degree / maxDegree;
      const size = 4 + valueRatio * 9 + (Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.5) * 3;
      // 价值越低越暗淡（提示该记忆最易被老化淘汰）；pinned 始终明亮。
      const valueOpacity = bead.pinned ? 1 : (0.45 + valueRatio * 0.55);

      // 连接中心的线
      const link = document.createElementNS(NS, "line");
      link.setAttribute("x1", cx);
      link.setAttribute("y1", cy);
      link.setAttribute("x2", x.toFixed(1));
      link.setAttribute("y2", y.toFixed(1));
      link.setAttribute("class", "memory-constellation-link");
      svg.append(link);

      const star = document.createElementNS(NS, "circle");
      star.setAttribute("cx", x.toFixed(1));
      star.setAttribute("cy", y.toFixed(1));
      star.setAttribute("r", size.toFixed(1));
      star.setAttribute("fill", memoryConstellationColor(bead.kind));
      star.setAttribute("fill-opacity", valueOpacity.toFixed(2));
      star.setAttribute("class", "memory-constellation-star");
      star.classList.toggle("is-pinned", Boolean(bead.pinned));
      star.classList.toggle("is-active", bead.id === memoryWindowSelectedBeadId);
      star.dataset.action = "memory-bead-select";
      star.dataset.beadId = bead.id;
      const tip = document.createElementNS(NS, "title");
      tip.textContent = `[${bead.layer || "L?"} · ${bead.kind || "kind?"} · 关联${degree}${bead.pinned ? " · pinned" : ""}] ${bead.summary || bead.id || ""}`;
      star.append(tip);
      svg.append(star);
    });
  });

  // 中心节点（当前会话）
  const core = document.createElementNS(NS, "circle");
  core.setAttribute("cx", cx);
  core.setAttribute("cy", cy);
  core.setAttribute("r", 14);
  core.setAttribute("class", "memory-constellation-core");
  svg.append(core);
  const coreLabel = document.createElementNS(NS, "text");
  coreLabel.setAttribute("x", cx);
  coreLabel.setAttribute("y", cy + 4);
  coreLabel.setAttribute("text-anchor", "middle");
  coreLabel.setAttribute("class", "memory-constellation-core-label");
  coreLabel.textContent = "会话";
  svg.append(coreLabel);

  host.append(svg);

  // 图例
  const legend = document.createElement("div");
  legend.className = "memory-constellation-legend";
  Object.entries(MEMORY_KIND_COLOR).forEach(([kind, color]) => {
    if (!beads.some((bead) => String(bead.kind || "").toLowerCase() === kind)) {
      return;
    }
    const tag = document.createElement("span");
    tag.className = "memory-constellation-legend-item";
    const dot = document.createElement("i");
    dot.style.background = color;
    tag.append(dot, document.createTextNode(kind));
    legend.append(tag);
  });
  if (legend.childElementCount) {
    host.append(legend);
  }
}

function memoryWindowRenderDetail(bead) {
  const detail = document.querySelector('[data-role="memory-window-detail"]');
  const source = document.querySelector('[data-role="memory-window-source"]');
  if (!detail) {
    return;
  }
  detail.replaceChildren();

  if (!bead) {
    const empty = document.createElement("div");
    empty.className = "memory-window-empty";
    empty.textContent = "选择一条记忆查看详情。";
    detail.append(empty);
    memoryWindowRenderSource(null, source);
    return;
  }

  const title = document.createElement("h2");
  title.textContent = bead.summary || bead.id || "未命名记忆";
  const summary = document.createElement("p");
  summary.className = "memory-window-summary";
  summary.textContent = bead.summary || "无摘要内容。";

  const meta = document.createElement("dl");
  meta.className = "memory-window-meta";
  memoryWindowAppendMeta(meta, "编号", bead.id || "-");
  memoryWindowAppendMeta(meta, "类型", bead.kind || "-");
  memoryWindowAppendMeta(meta, "层级", bead.layer || "-");
  memoryWindowAppendMeta(meta, "已固定", bead.pinned ? "是" : "否");
  memoryWindowAppendMeta(meta, "置信度", Number.isFinite(bead.confidence) ? bead.confidence.toFixed(2) : "-");
  memoryWindowAppendMeta(meta, "词元数", bead.token_count ?? "-");
  memoryWindowAppendMeta(meta, "创建时间", memoryWindowTimeLabel(bead.created_at));

  const actions = document.createElement("div");
  actions.className = "memory-window-actions";
  const pinButton = document.createElement("button");
  pinButton.type = "button";
  pinButton.className = "mini-button";
  pinButton.dataset.action = "memory-bead-pin-toggle";
  pinButton.dataset.beadId = bead.id || "";
  pinButton.textContent = bead.pinned ? "取消固定" : "固定";
  const editButton = document.createElement("button");
  editButton.type = "button";
  editButton.className = "mini-button";
  editButton.dataset.action = "memory-bead-edit";
  editButton.dataset.beadId = bead.id || "";
  editButton.textContent = "编辑";
  const sourceButton = document.createElement("button");
  sourceButton.type = "button";
  sourceButton.className = "mini-button";
  sourceButton.disabled = true;
  sourceButton.textContent = "来源见右侧";
  actions.append(pinButton, editButton, sourceButton);

  detail.append(title, summary, meta, actions);
  memoryWindowRenderSource(bead, source);
}

function memoryWindowAppendMeta(list, label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value == null || value === "" ? "-" : String(value);
  list.append(dt, dd);
}

function memoryWindowRenderSource(bead, source) {
  if (!source) {
    return;
  }
  const body = source.querySelector(".memory-window-source-body") || source;
  body.replaceChildren();
  if (!bead) {
    body.textContent = "暂无选中来源。";
    return;
  }
  const list = document.createElement("dl");
  list.className = "memory-window-meta";
  memoryWindowAppendMeta(list, "来源", bead.source || "-");
  memoryWindowAppendMeta(list, "来源表", bead.origin_table || "-");
  memoryWindowAppendMeta(list, "来源消息", bead.origin_message_id || "-");
  memoryWindowAppendMeta(list, "目标阶段", bead.origin_table === "goal_phases" ? bead.origin_message_id || "待接入" : "非目标来源");
  body.append(list);
}

function memoryWindowSchedulePreviewRefresh() {
  if (memoryWindowPreviewTimer) {
    window.clearTimeout(memoryWindowPreviewTimer);
  }
  memoryWindowPreviewTimer = window.setTimeout(() => {
    memoryWindowPreviewTimer = null;
    memoryWindowRefreshPreviews().catch((error) => {
      memoryWindowRenderPromptPreview(null, `提示记忆预览失败：${error.message}`);
      memoryWindowRenderContextPreview(null, `上下文预览失败：${error.message}`);
    });
  }, 180);
}

async function memoryWindowRefreshPreviews() {
  const endpoint = memoryWindowSessionEndpoint();
  if (!endpoint) {
    memoryWindowMode = "enabled";
    memoryWindowRenderMode();
    memoryWindowSummary = memoryWindowDeriveSummary([]);
    memoryWindowPromptPreview = null;
    memoryWindowContextPreview = null;
    memoryWindowRenderPromptPreview(null);
    memoryWindowRenderContextPreview(null);
    memoryWindowRenderInsights();
    return;
  }
  const filters = memoryWindowFilters();
  const selected = memoryWindowBeads.find((bead) => bead.id === memoryWindowSelectedBeadId);
  const promptParams = new URLSearchParams({ prompt_only: "true", limit: "8" });
  if (filters.query) promptParams.set("q", filters.query);
  if (filters.kind) promptParams.set("kind", filters.kind);
  if (filters.layer) promptParams.set("layer", filters.layer);
  const contextParams = new URLSearchParams();
  if (activeChatRoomId) contextParams.set("room_id", activeChatRoomId);
  const contextPrompt = filters.query || selected?.summary || "";
  if (contextPrompt) contextParams.set("prompt", contextPrompt);
  const [summaryResponse, promptResponse, contextResponse] = await Promise.all([
    requestJson(`${endpoint}/beads/summary`),
    requestJson(`${endpoint}/beads/prompt?${promptParams.toString()}`),
    requestJson(`${endpoint}/context-preview${contextParams.size ? `?${contextParams.toString()}` : ""}`),
  ]);
  memoryWindowSummary = summaryResponse.summary || memoryWindowDeriveSummary(memoryWindowBeads);
  memoryWindowPromptPreview = promptResponse;
  memoryWindowContextPreview = contextResponse;
  memoryWindowRenderPromptPreview(memoryWindowPromptPreview);
  memoryWindowRenderContextPreview(memoryWindowContextPreview);
  memoryWindowRenderInsights();
}

function memoryWindowRenderPromptPreview(response, fallback = "未选择提示记忆。") {
  const node = document.querySelector('[data-role="memory-prompt-preview"]');
  if (!node) {
    return;
  }
  if (!response) {
    node.textContent = fallback;
    return;
  }
  const beadLines = (response.beads || [])
    .map((bead, index) => `${index + 1}. [${bead.layer || "L?"}/${bead.kind || "note"}] ${bead.summary || bead.id}`)
    .join("\n");
  node.textContent = [
    response.context ? `上下文块：\n${response.context}` : "",
    beadLines ? `已选记忆珠：\n${beadLines}` : "已选记忆珠：无",
  ].filter(Boolean).join("\n\n").slice(0, 2400);
}

function memoryWindowRenderContextPreview(response, fallback = "暂无上下文预览。") {
  const node = document.querySelector('[data-role="memory-context-preview"]');
  if (!node) {
    return;
  }
  if (!response) {
    node.textContent = fallback;
    return;
  }
  const budget = response.token_budget || {};
  const messages = Array.isArray(response.messages) ? response.messages.length : 0;
  const beads = Array.isArray(response.memory_beads) ? response.memory_beads.length : 0;
  const memoryIds = Array.isArray(response.memory_bead_ids) ? response.memory_bead_ids : [];
  const memorySelection = response.memory_selection || {};
  const memoryCandidates = Array.isArray(memorySelection.candidate_ids) ? memorySelection.candidate_ids : [];
  const memorySelected = Array.isArray(memorySelection.selected_ids) ? memorySelection.selected_ids : [];
  const historySelection = response.history_selection || {};
  const historyCandidates = Array.isArray(historySelection.candidate_ids) ? historySelection.candidate_ids : [];
  const historySelected = Array.isArray(historySelection.selected_ids) ? historySelection.selected_ids : [];
  const historyExcluded = Array.isArray(historySelection.excluded_ids) ? historySelection.excluded_ids : [];
  const runtime = response.runtime_snapshot || {};
  const compaction = response.compaction_item || null;
  const rules = [];
  const scopes = new Map([["project", "工程规则"], ["room", "栏目规则"], ["submission", "单次规则"]]);
  for (const id of memorySelected) {
    const ref = memorySelection.rule_sources?.[id];
    if (!ref?.message_id || !scopes.has(ref.scope)) continue;
    rules.push(`${scopes.get(ref.scope)} · ${ref.entity_key} v${ref.version} · 来源消息 ${ref.message_id}`);
  }
  const systemSnippet = String(response.system_prompt || "").slice(0, 500);
  node.textContent = [
    `上下文快照：${response.context_snapshot_id || "-"}　记忆版本：${response.memory_revision || "-"}`,
    window.CoolzhuWorkspacePanels?.policyLabel?.(runtime.harness_policy),
    ...rules.slice(0, 5),
    rules.length > 5 ? `另有 ${rules.length - 5} 条规则，详见已选记忆。` : "",
    `记忆选择：${memorySelection.strategy || "-"}　候选：${memoryCandidates.join("、") || "无"}　已选：${memorySelected.join("、") || "无"}`,
    `记忆词元：${memorySelection.used_tokens ?? 0}/${memorySelection.token_budget ?? 0}　已过期或无效：${(memorySelection.expired_or_invalid_ids || []).join("、") || "无"}　已取代：${(memorySelection.superseded_ids || []).join("、") || "无"}　因预算跳过：${(memorySelection.budget_skipped_ids || []).join("、") || "无"}`,
    `运行快照：${runtime.snapshot_id || "-"}　工作区：${runtime.workspace_id || "-"}　聊天室：${runtime.chat_room_id || "-"}　权限：${runtime.permission_profile || "-"}　记忆模式：${runtime.memory_mode || memoryWindowMode || "-"}`,
    `运行模型：${runtime.model || "-"}　提供方：${runtime.provider || "-"}　工具目录版本：${runtime.tool_catalog_revision || "-"}`,
    `消息：${messages}　历史消息：${response.history_message_count ?? 0}　记忆珠：${beads}`,
    `已加载记忆：${memoryIds.join("、") || "无"}　历史下限：${response.history_floor_millis ?? "无"}`,
    `历史来源：${historySelection.source || "未知"}　候选：${historyCandidates.join("、") || "无"}　已加载：${historySelected.join("、") || "无"}　已排除：${historyExcluded.join("、") || "无"}`,
    `词元：总计 ${budget.total ?? 0}/${budget.budget ?? 0}　系统 ${budget.system ?? 0}　记忆 ${budget.memory ?? 0}　历史 ${budget.history ?? 0}　用户 ${budget.user ?? 0}`,
    `内容已截断：${response.truncated ? "是" : "否"}`,
    compaction
      ? `压缩记录：${compaction.id || "-"}　状态：${compaction.status || "-"}　消息：${compaction.message_count ?? 0}　词元：${compaction.token_count ?? 0}`
      : "压缩记录：无",
    systemSnippet ? `系统提示摘要：\n${systemSnippet}` : "",
  ].filter(Boolean).join("\n").slice(0, 2400);
}

function memoryWindowTimeLabel(value) {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw <= 0) {
    return "-";
  }
  const millis = raw < 10_000_000_000 ? raw * 1000 : raw;
  return new Date(millis).toLocaleString("zh-CN", { hour12: false });
}

async function onMemoryBeadListClick(event) {
  return beadListClick(event);
}

async function beadListClick(event) {
  const select = event.target.closest('[data-action="memory-bead-select"]');
  if (select?.dataset.beadId) {
    memoryWindowSelectedBeadId = select.dataset.beadId;
    memoryWindowRenderBeadList();
    memoryWindowSchedulePreviewRefresh();
    return;
  }

  const pinButton = event.target.closest('[data-action="memory-bead-pin-toggle"]');
  if (pinButton?.dataset.beadId) {
    const bead = memoryWindowBeads.find((item) => item.id === pinButton.dataset.beadId);
    await memoryWindowPatchBead(pinButton, pinButton.dataset.beadId, { pinned: !Boolean(bead?.pinned) });
    return;
  }

  const editButton = event.target.closest('[data-action="memory-bead-edit"]');
  if (editButton?.dataset.beadId) {
    const bead = memoryWindowBeads.find((item) => item.id === editButton.dataset.beadId);
    const nextSummary = window.prompt("Edit memory summary", bead?.summary || "");
    if (nextSummary == null) {
      return;
    }
    const summary = nextSummary.trim();
    if (!summary) {
      addMessage({ author: "记忆", text: "记忆摘要不能为空。", kind: "thought", icon: "error-log" });
      return;
    }
    await memoryWindowPatchBead(editButton, editButton.dataset.beadId, { summary });
    return;
  }

  const button = event.target.closest('[data-action="memory-bead-delete"]');
  if (!button?.dataset.beadId) {
    return;
  }
  const summary = button.dataset.beadSummary || button.dataset.beadId;
  const ok = window.confirm(`确认删除这条记忆？\n\n${summary}`);
  if (!ok) {
    return;
  }
  setBusy(button, true, "…");
  try {
    const endpoint = memoryWindowBeadEndpoint(button.dataset.beadId);
    if (!endpoint) {
      throw new Error("没有可用的会话");
    }
    const response = await requestJson(endpoint, { method: "DELETE" });
    if (memoryWindowSelectedBeadId === button.dataset.beadId) {
      memoryWindowSelectedBeadId = response.beads?.[0]?.id ?? null;
    }
    memoryWindowSetBeads(response.beads || [], response.summary);
    await memoryWindowRefreshPreviews();
  } catch (error) {
    addMessage({ author: "记忆", text: `删除记忆失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

async function memoryWindowPatchBead(button, beadId, payload) {
  setBusy(button, true, "...");
  try {
    const endpoint = memoryWindowBeadEndpoint(beadId);
    if (!endpoint) {
      throw new Error("没有可用的会话");
    }
    const response = await requestJson(endpoint, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    memoryWindowSelectedBeadId = beadId;
    memoryWindowSetBeads(response.beads || [], response.summary);
    await memoryWindowRefreshPreviews();
    if (payload?.pinned === true) {
      pulseWorkbenchMotionState("memory", WORKBENCH_MOTION_STATES.memory, 1050);
    }
  } catch (error) {
    addMessage({ author: "记忆", text: `记忆更新失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

async function browserProxyLoad() {
  try {
    const config = await requestJson("/api/browser/proxy");
    browserProxyRender(config);
  } catch (error) {
    browserProxyStatus(`代理配置加载失败：${error.message}`);
  }
}

function browserProxyRender(config = {}) {
  const system = document.querySelector('[data-role="browser-proxy-system"]');
  const proxy = document.querySelector('[data-role="browser-proxy-url"]');
  const bypass = document.querySelector('[data-role="browser-proxy-bypass"]');
  if (system) {
    system.checked = config.use_system_proxy !== false;
  }
  if (proxy) {
    proxy.value = config.proxy_url || "";
  }
  if (bypass) {
    bypass.value = config.bypass_list || "";
  }
  browserRuntimeConfig.browser.search_engine_url = config.search_engine_url || DEFAULT_BROWSER_SEARCH_ENGINE_URL;
  const hint = config.webview2_args_hint || (config.use_system_proxy ? "系统代理" : "直连");
  browserProxyStatus(hint);
}

function browserProxyStatus(text) {
  const status = document.querySelector('[data-role="browser-proxy-status"]');
  if (status) {
    status.textContent = text || "";
  }
}

async function browserProxySave(event) {
  const button = event?.currentTarget || actionButtons.get("browser-proxy-save");
  setBusy(button, true, "保存中");
  try {
    const result = await requestJson("/api/browser/proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        use_system_proxy: document.querySelector('[data-role="browser-proxy-system"]')?.checked !== false,
        proxy_url: document.querySelector('[data-role="browser-proxy-url"]')?.value || null,
        bypass_list: document.querySelector('[data-role="browser-proxy-bypass"]')?.value || null,
      }),
    });
    browserProxyRender(result);
  } catch (error) {
    browserProxyStatus(`代理配置保存失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

function browserWindowNormalizeTarget(raw) {
  const value = String(raw || "").trim();
  if (!value) {
    return "about:blank";
  }
  if (/^(https?:|file:|about:)/i.test(value)) {
    return value;
  }
  const ipv6Loopback = value.match(/^::1(?::(\d+))?([/?#].*)?$/i);
  if (ipv6Loopback) {
    return `http://[::1]${ipv6Loopback[1] ? `:${ipv6Loopback[1]}` : ""}${ipv6Loopback[2] || ""}`;
  }
  if (/^[\w.-]+\.[a-z]{2,}([/:?#].*)?$/i.test(value) || /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/:?#].*)?$/i.test(value)) {
    return `http://${value}`;
  }
  const template = browserRuntimeConfig.browser.search_engine_url || DEFAULT_BROWSER_SEARCH_ENGINE_URL;
  const encoded = encodeURIComponent(value);
  if (template.includes("{query}")) {
    return template.replaceAll("{query}", encoded);
  }
  const separator = template.includes("?") ? "&" : "?";
  return `${template}${separator}q=${encoded}`;
}

// 取 Tauri invoke（仅桌面壳内、远程页面被授权时存在）；非 Tauri 环境返回 null。
function tauriInvoke() {
  return window.__TAURI__?.core?.invoke || null;
}

function browserWindowIsLoopback(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#].*)?$/i.test(url);
  }
}

function browserWindowIsConsoleOrigin(url) {
  try {
    const target = new URL(url);
    const consoleUrl = new URL(window.location.href);
    return target.origin === consoleUrl.origin
      || (browserWindowIsLoopback(target.href) && browserWindowIsLoopback(consoleUrl.href)
        && target.port === consoleUrl.port);
  } catch {
    return false;
  }
}

function browserWindowClassifyTarget(url) {
  const value = String(url || "").trim();
  if (/^(about:|file:)/i.test(value)) {
    return "iframePreview";
  }
  if (/^https?:/i.test(value)) {
    if (!browserWindowIsConsoleOrigin(value) && window.CoolzhuNativeBrowserPanel?.available()) return "nativePanel";
    return "iframePreview";
  }
  return "iframePreview";
}

function browserWindowElements() {
  return {
    input: document.querySelector('[data-role=browser-window-input]'),
    frame: document.querySelector('[data-role=browser-window-frame]'),
    status: document.querySelector('[data-role=browser-window-status]'),
  };
}

function browserWindowSetStatus(text) {
  const status = document.querySelector('[data-role=browser-window-status]');
  if (status) {
    status.textContent = text || "";
  }
}

function browserWindowResetContext() {
  cancelBrowserProbe();
  const { input, frame } = browserWindowElements();
  if (input) input.value = "";
  if (frame) { frame.src = "about:blank"; delete frame.dataset.currentUrl; }
  browserWindowSetStatus("输入网址或关键词，按 Enter 打开。");
  activeBrowserHostName = window.CoolzhuNativeBrowserPanel?.available() ? "nativePanel" : "iframePreview";
  browserWindowUpdateNavigationControls();
}

const BROWSER_NAVIGATION_ACTIONS = ["back", "forward", "reload", "stop"];
let browserFrameProbe = null;

function cancelBrowserProbe() {
  browserFrameProbe?.abort();
  browserFrameProbe = null;
}

function browserWindowUpdateNavigationControls(hostName = activeBrowserHostName) {
  const externalOnly = hostName === "systemBrowser";
  const url = browserWindowElements().frame?.dataset.currentUrl;
  const empty = !url || url === "about:blank";
  const reason = "系统默认浏览器由外部进程管理，控制台无法发送此导航命令。";
  BROWSER_NAVIGATION_ACTIONS.forEach((action) => {
    const button = actionButtons.get(`browser-window-${action}`);
    if (!button) {
      return;
    }
    button.disabled = externalOnly || (browserFrameProbe ? action !== "stop" : empty);
    button.title = externalOnly ? reason : button.getAttribute("aria-label");
  });
}

function browserCommandPayload(name, url) {
  return name === "Navigate" ? { Navigate: { url } } : name;
}

async function browserWindowInvokeCommand(name, url) {
  const invoke = tauriInvoke();
  if (!invoke) {
    throw new Error("Tauri invoke unavailable");
  }
  return invoke("browser_window_command", {
    command: browserCommandPayload(name, url),
  });
}

async function browserWindowInvokeTauriControl(command, label) {
  try {
    await browserWindowInvokeCommand(command);
    browserWindowSetStatus(`已向独立浏览器窗口发送${label}命令。`);
    return { supported: true };
  } catch (error) {
    browserWindowSetStatus(`独立浏览器窗口${label}失败：${error.message}`);
    throw error;
  }
}

async function browserWindowOpenSystem(url) {
  try {
    await requestJson('/api/browser/open-external', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    return "system";
  } catch (error) {
    console.warn('系统浏览器打开失败，降级 window.open', error);
  }
  window.open(url, '_blank', 'noopener,noreferrer');
  return "popup";
}

const browserHosts = {
  nativePanel: {
    open: url => window.CoolzhuNativeBrowserPanel.navigate(url),
    navigate: url => window.CoolzhuNativeBrowserPanel.navigate(url),
    back: () => window.CoolzhuNativeBrowserPanel.back(),
    forward: () => window.CoolzhuNativeBrowserPanel.forward(),
    reload: () => window.CoolzhuNativeBrowserPanel.reload(),
    stop: () => window.CoolzhuNativeBrowserPanel.stop(),
    close: () => window.CoolzhuNativeBrowserPanel.close(),
  },
  iframePreview: {
    async open(url) {
      return this.navigate(url);
    },
    async navigate(url) {
      const { frame, status } = browserWindowElements();
      if (!frame) {
        return { opened: "none" };
      }
      if (/^https?:/i.test(url)) {
        const controller = new AbortController();
        browserFrameProbe = controller;
        browserWindowUpdateNavigationControls();
        if (status) {
          status.textContent = `正在探测是否可内嵌：${url} …`;
        }
        let embeddable = false;
        let reason = "";
        try {
          const probe = await requestJson('/api/browser/embeddable', {
            signal: controller.signal,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url }),
          });
          embeddable = probe.embeddable === true;
          reason = probe.reason || "";
        } catch (error) {
          embeddable = false;
          reason = error.message || "探测失败";
        }
        // 新地址、停止和收起面板都可取消探测，旧响应不得覆盖当前页面。
        if (controller !== browserFrameProbe) return { opened: "cancelled" };
        browserFrameProbe = null;
        if (!embeddable) {
          frame.src = 'about:blank';
          delete frame.dataset.currentUrl;
          browserWindowUpdateNavigationControls();
          if (status) {
            status.textContent = `此页面无法内嵌${reason ? `（${reason}）` : ''}。可复制地址到系统浏览器打开。`;
          }
          return { opened: "blocked", reason };
        }
      }
      frame.dataset.currentUrl = url;
      frame.src = url;
      browserWindowUpdateNavigationControls();
      if (status) {
        status.textContent = url === 'about:blank' ? '' : `已在主面板内嵌：${url}`;
      }
      return { opened: "iframe" };
    },
    back() {
      const { frame, status } = browserWindowElements();
      try {
        frame?.contentWindow?.history?.back();
      } catch {
        if (status) {
          status.textContent = "嵌入页面不允许访问 history，无法后退。";
        }
      }
    },
    forward() {
      const { frame, status } = browserWindowElements();
      try {
        frame?.contentWindow?.history?.forward();
      } catch {
        if (status) {
          status.textContent = "嵌入页面不允许访问 history，无法前进。";
        }
      }
    },
    reload() {
      const { frame } = browserWindowElements();
      if (frame?.src) {
        frame.src = frame.src;
        browserWindowSetStatus("已刷新主面板内嵌页面。");
      }
    },
    stop() {
      try {
        browserWindowElements().frame?.contentWindow?.stop?.();
        browserWindowSetStatus("已尝试停止主面板内嵌页面加载。");
      } catch (error) {
        browserWindowSetStatus(`内嵌页面不允许停止加载：${error.message}`);
      }
    },
    focus() {
      browserWindowElements().frame?.focus?.();
    },
    close() {
      const { frame } = browserWindowElements();
      if (frame) {
        frame.src = "about:blank";
        delete frame.dataset.currentUrl;
      }
    },
  },
  tauriWebview2: {
    async open(url) {
      return this.navigate(url);
    },
    async navigate(url) {
      await browserWindowInvokeCommand("Navigate", url);
      browserWindowSetStatus(`已用独立浏览器窗口打开：${url}`);
      return { opened: "tauri" };
    },
    async back() {
      return browserWindowInvokeTauriControl("Back", "后退");
    },
    async forward() {
      return browserWindowInvokeTauriControl("Forward", "前进");
    },
    async reload() {
      return browserWindowInvokeTauriControl("Reload", "刷新");
    },
    async stop() {
      return browserWindowInvokeTauriControl("Stop", "停止");
    },
    async focus() {
      return browserWindowInvokeTauriControl("Focus", "聚焦");
    },
    async close() {
      return browserWindowInvokeTauriControl("Close", "关闭");
    },
  },
  systemBrowser: {
    async open(url) {
      return { opened: await browserWindowOpenSystem(url) };
    },
    async navigate(url) {
      return this.open(url);
    },
    unsupported(action) {
      const reason = `系统默认浏览器由外部进程管理，控制台无法${action}。`;
      browserWindowSetStatus(reason);
      return { supported: false, reason };
    },
    back() { return this.unsupported("后退"); },
    forward() { return this.unsupported("前进"); },
    reload() { return this.unsupported("刷新"); },
    stop() { return this.unsupported("停止加载"); },
    focus() { return this.unsupported("聚焦"); },
    close() { return this.unsupported("关闭"); },
  },
};

function browserOpenedHowLabel(how) {
  return how === 'tauri' ? '独立浏览器窗口' : how === 'system' ? '系统默认浏览器' : how === 'blocked' ? '主面板' : '新标签页';
}

async function browserWindowOpenIndependent(url) {
  const result = await browserHosts.tauriWebview2.open(url);
  return typeof result === "object" ? result : { opened: result };
}

async function browserWindowNavigate() {
  const { input, frame } = browserWindowElements();
  cancelBrowserProbe();
  if (!input?.value.trim()) {
    browserWindowUpdateNavigationControls();
    browserWindowSetStatus("请先输入网址或搜索关键词。");
    input?.focus();
    return;
  }
  const url = browserWindowNormalizeTarget(input?.value);
  if (!frame) {
    return;
  }
  if (browserWindowIsConsoleOrigin(url)) {
    browserWindowUpdateNavigationControls();
    browserWindowSetStatus("当前控制台不能在浏览器预览中再次打开，请输入其他网页地址。");
    return;
  }
  pulseWorkbenchMotionState("browser", WORKBENCH_MOTION_STATES.browser, 1450);
  if (input) {
    input.value = url === 'about:blank' ? '' : url;
  }
  const nextHost = browserWindowClassifyTarget(url);
  try {
    if (activeBrowserHostName === "nativePanel" && nextHost !== "nativePanel") {
      await window.CoolzhuNativeBrowserPanel?.close();
    }
    activeBrowserHostName = nextHost;
    if (nextHost !== "iframePreview") frame.dataset.currentUrl = url;
    browserWindowUpdateNavigationControls();
    const result = await browserHosts[activeBrowserHostName].navigate(url);
    if (result?.opened && !["iframe", "nativePanel", "blocked", "cancelled"].includes(result.opened)) {
      browserWindowSetStatus(`已用${browserOpenedHowLabel(result.opened)}打开：${url}`);
    }
  } catch (error) {
    browserWindowSetStatus(`浏览器打开失败：${error.message}`);
  }
}

async function browserWindowRunNavigation(action, label) {
  const host = browserHosts[activeBrowserHostName];
  if (!host?.[action]) {
    browserWindowSetStatus(`当前浏览器宿主不支持${label}。`);
    return;
  }
  try {
    await host[action]();
  } catch (error) {
    browserWindowSetStatus(`${label}失败：${error.message}`);
  }
}

function browserWindowReload() {
  return browserWindowRunNavigation("reload", "刷新");
}

function browserWindowBack() {
  return browserWindowRunNavigation("back", "后退");
}

function browserWindowForward() {
  return browserWindowRunNavigation("forward", "前进");
}

function browserWindowStop() {
  if (browserFrameProbe) {
    cancelBrowserProbe();
    browserWindowUpdateNavigationControls();
    browserWindowSetStatus("已停止加载。");
    return;
  }
  return browserWindowRunNavigation("stop", "停止加载");
}

async function browserWindowOpenExternal() {
  const input = document.querySelector('[data-role="browser-window-input"]');
  const frame = document.querySelector('[data-role="browser-window-frame"]');
  const status = document.querySelector('[data-role="browser-window-status"]');
  const url = frame?.dataset.currentUrl || browserWindowNormalizeTarget(input?.value);
  if (!url || url === "about:blank") {
    return;
  }
  try {
    const result = await browserWindowOpenIndependent(url);
    await window.CoolzhuNativeBrowserPanel?.close();
    const how = result?.opened || "popup";
    activeBrowserHostName = how === "tauri" ? "tauriWebview2" : "systemBrowser";
    browserWindowUpdateNavigationControls();
    if (status) {
      status.textContent = result?.degraded_from
        ? `独立浏览器窗口打开失败（${result.error || "未知错误"}），已用${browserOpenedHowLabel(how)}打开：${url}`
        : `已用${browserOpenedHowLabel(how)}打开：${url}`;
    }
  } catch (error) {
    browserWindowSetStatus(`独立窗口打开失败：${error.message}`);
  }
}

function setBrowserBridgeOutput(value, { error = false } = {}) {
  const output = document.querySelector('[data-role="browser-bridge-output"]');
  if (!output) {
    return;
  }
  output.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  output.classList.toggle("is-error", error);
}

function initializeBrowserBridgeTargetUrl() {
  const input = document.querySelector('[data-role="browser-bridge-target-url"]');
  if (input && !input.value.trim()) {
    input.value = new URL("/tests/fixtures/computer-use-browser.html", window.location.origin).href;
  }
}

async function runBrowserBridgeDiagnostic(action, button) {
  const endpoints = {
    health: "/api/computer-use/browser/health",
    probe: "/api/computer-use/browser/probe",
    "self-test": "/api/computer-use/browser/self-test",
  };
  const endpoint = endpoints[action];
  if (!endpoint) {
    return;
  }
  let options;
  if (action === "self-test") {
    const kind = document.querySelector('[data-role="browser-bridge-self-test-kind"]')?.value || "slider";
    const url = document.querySelector('[data-role="browser-bridge-target-url"]')?.value?.trim() || "";
    const value = Math.max(0, Math.min(100, Number(
      document.querySelector('[data-role="browser-bridge-self-test-value"]')?.value || 80,
    )));
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setBrowserBridgeOutput("自测需要填写受控的 http/https 测试页 URL。", { error: true });
      return;
    }
    if (!window.confirm(
      `确认运行 Browser Bridge 自测？\n\n场景：${kind}\n测试页：${url}\n\n自测会操作浏览器测试页；多标签页场景会临时打开、激活并关闭标签页。`,
    )) {
      setBrowserBridgeOutput("已取消 Browser Bridge 自测。");
      return;
    }
    options = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, value, url }),
    };
  }
  setBusy(button, true, action === "self-test" ? "自测中" : "探测中");
  setBrowserBridgeOutput(`正在请求 ${endpoint}…`);
  try {
    const response = await requestJson(endpoint, options);
    setBrowserBridgeOutput(response, { error: response?.ok === false });
  } catch (error) {
    setBrowserBridgeOutput(`Browser Bridge 诊断失败：${error.message}`, { error: true });
  } finally {
    setBusy(button, false);
  }
}

// 外站先尝试当前内容宿主；受站点嵌入策略限制时明确显示原因。
// Static contract sample: browserWindowClassifyTarget("http://127.0.0.1:8765/health") === "iframePreview";

function terminalWindowScope() {
  if (!activeSessionId || !activeChatRoomId) return null;
  return { session_id: activeSessionId, room_id: activeChatRoomId };
}

function terminalWindowScopeKey(scope) {
  return scope ? `${activeWorkspaceKey}${scope.room_id}${scope.session_id}` : "";
}

function terminalWindowStatus(message) {
  const status = document.querySelector('[data-role="terminal-window-status"]');
  if (status && status.textContent !== message) status.textContent = message;
}

function terminalWindowUpdateControls() {
  const { handle, closed, busy } = terminalWindowState;
  const connected = Boolean(handle && !closed);
  const hasCommand = Boolean(document.querySelector('[data-role="terminal-command"]')?.value.trim());
  const run = actionButtons.get("terminal-window-run");
  const scope = terminalWindowScope();
  if (run) {
    const label = busy ? "处理中" : hasCommand || connected ? "运行" : "启动";
    if (run.textContent !== label) run.textContent = label;
    run.title = !scope ? "请先选择会话和聊天室" : hasCommand ? "运行命令（Enter）"
      : connected ? "请输入要运行的命令" : "启动 PowerShell";
    run.disabled = busy || !scope || (connected && !hasCommand);
    run.setAttribute("aria-busy", String(busy));
  }
  for (const action of ["interrupt", "close"]) {
    const button = actionButtons.get(`terminal-window-${action}`);
    if (button) button.disabled = !connected || busy;
  }
  const clear = actionButtons.get("terminal-window-clear");
  if (clear) clear.disabled = !handle || !document.querySelector('[data-role="terminal-window-output"]')?.textContent;
}

function terminalWindowStopPolling() {
  if (terminalWindowState.pollTimer) window.clearTimeout(terminalWindowState.pollTimer);
  terminalWindowState.pollTimer = 0;
}

function terminalWindowReset(scopeKey = "", { restarting = false } = {}) {
  terminalWindowStopPolling();
  terminalWindowState.busy = restarting;
  if (terminalWindowState.scopeKey !== scopeKey) {
    // 收起面板保留未提交的命令，切换工程、聊天室或会话时隔离命令输入。
    const field = document.querySelector('[data-role="terminal-command"]');
    if (field) field.value = "";
  }
  if (terminalWindowState.resizeTimer) window.clearTimeout(terminalWindowState.resizeTimer);
  terminalWindowState.resizeTimer = 0;
  terminalWindowState.handle = null;
  terminalWindowState.cursor = 0;
  terminalWindowState.scopeKey = scopeKey;
  terminalWindowState.closed = false;
  terminalWindowResetProjection();
  terminalWindowState.lastSize = "";
  terminalWindowState.epoch += 1;
  const output = document.querySelector('[data-role="terminal-window-output"]');
  if (output) output.textContent = "启动后可在当前工程目录运行 PowerShell 命令。";
  terminalWindowStatus(scopeKey ? "终端尚未启动" : "请先选择会话和聊天室");
  terminalWindowUpdateControls();
}

function terminalWindowResetProjection() {
  terminalWindowState.vtMode = "text";
  terminalWindowState.vtCsi = "";
  terminalWindowState.vtLines = [];
  terminalWindowState.vtRow = 0;
  terminalWindowState.vtColumn = 0;
  terminalWindowState.vtEraseBlank = false;
  terminalWindowState.vtTruncated = false;
}

function terminalWindowWriteCharacter(char) {
  const state = terminalWindowState;
  while (state.vtLines.length <= state.vtRow) state.vtLines.push([]);
  const cells = state.vtLines[state.vtRow];
  while (cells.length < state.vtColumn) cells.push(" ");
  cells[state.vtColumn] = char;
  state.vtColumn += 1;
  state.vtEraseBlank = false;
  if (cells.length > 110000) {
    cells.splice(0, 20000);
    state.vtColumn = Math.max(0, state.vtColumn - 20000);
    state.vtTruncated = true;
  }
}

function terminalWindowProjectCsi(command, parameters) {
  const state = terminalWindowState;
  const first = Number.parseInt(parameters.split(";")[0], 10);
  if (command === "H" || command === "f") {
    const parts = parameters.split(";");
    state.vtRow = Math.min(1000, Math.max(0, (Number.parseInt(parts[0], 10) || 1) - 1));
    state.vtColumn = Math.min(1000, Math.max(0, (Number.parseInt(parts[1], 10) || 1) - 1));
    // PSReadLine 从首页重绘当前屏幕；旧屏幕的长输出和空白尾行不再属于本轮画面。
    if (state.vtRow === 0 && state.vtColumn === 0) state.vtLines = [];
    state.vtEraseBlank = false;
  } else if (command === "J" && first === 2) {
    state.vtLines = [];
    state.vtRow = 0;
    state.vtColumn = 0;
    state.vtEraseBlank = false;
  } else if (command === "K") {
    const line = state.vtLines[state.vtRow];
    if (line !== undefined) {
      if (first === 2) line.length = 0;
      else if (first === 1) line.fill(" ", 0, Math.min(state.vtColumn + 1, line.length));
      else line.length = Math.min(line.length, state.vtColumn);
    }
    // PowerShell 用 K + CRLF 清理屏幕余下行；这些行不是新的命令输出。
    state.vtEraseBlank = !state.vtLines[state.vtRow]?.length;
  }
}

function terminalWindowProjectionText(text) {
  // 只投影文字与基本光标/擦除操作；颜色、窗口标题等终端控制序列不显示。
  const state = terminalWindowState;
  for (const char of String(text || "")) {
    const code = char.charCodeAt(0);
    const mode = state.vtMode;
    if (mode === "csi") {
      if (code >= 0x40 && code <= 0x7e) {
        terminalWindowProjectCsi(char, state.vtCsi);
        state.vtCsi = "";
        state.vtMode = "text";
      } else if (state.vtCsi.length < 24) state.vtCsi += char;
      continue;
    }
    if (mode === "string") {
      if (char === "\x07") state.vtMode = "text";
      else if (char === "\x1b") state.vtMode = "string-esc";
      continue;
    }
    if (mode === "string-esc") {
      state.vtMode = char === "\\" ? "text" : (char === "\x1b" ? "string-esc" : "string");
      continue;
    }
    if (mode === "esc-one") { state.vtMode = "text"; continue; }
    if (mode === "esc") {
      state.vtMode = char === "[" ? "csi"
        : "]_PX^".includes(char) ? "string"
          : "()#".includes(char) ? "esc-one" : "text";
      if (char === "[") state.vtCsi = "";
      continue;
    }
    if (char === "\x1b") { state.vtMode = "esc"; continue; }
    if (char === "\b") { state.vtColumn = Math.max(0, state.vtColumn - 1); continue; }
    if (char === "\r") { state.vtColumn = 0; continue; }
    if (char === "\n") {
      state.vtRow += 1;
      state.vtColumn = 0;
      if (!state.vtEraseBlank) {
        while (state.vtLines.length <= state.vtRow) state.vtLines.push([]);
      }
      state.vtEraseBlank = false;
      if (state.vtLines.length > 6000) {
        state.vtLines.splice(0, 1000);
        state.vtRow = Math.max(0, state.vtRow - 1000);
        state.vtTruncated = true;
      }
      continue;
    }
    if (char === "\t") {
      do { terminalWindowWriteCharacter(" "); } while (state.vtColumn % 8);
    } else if (code >= 0x20 && code !== 0x7f) terminalWindowWriteCharacter(char);
  }
  let length = state.vtLines.reduce((total, line) => total + line.length + 1, 0);
  let drop = 0;
  while ((state.vtLines.length - drop > 5000 || length > 100000)
      && state.vtLines.length - drop > 1) {
    length -= state.vtLines[drop].length + 1;
    drop += 1;
  }
  if (drop) {
    state.vtLines.splice(0, drop);
    state.vtRow = Math.max(0, state.vtRow - drop);
    state.vtTruncated = true;
  }
  if (state.vtLines.length === 1 && state.vtLines[0].length > 100000) {
    const removed = state.vtLines[0].length - 100000;
    state.vtLines[0].splice(0, removed);
    state.vtColumn = Math.max(0, state.vtColumn - removed);
    state.vtTruncated = true;
  }
  return `${state.vtTruncated ? "[较早输出已省略]\n" : ""}${state.vtLines.map((line) => line.join("")).join("\n")}`;
}

function terminalWindowResizeSoon() {
  if (terminalWindowState.resizeTimer) window.clearTimeout(terminalWindowState.resizeTimer);
  if (document.hidden || !terminalWindowState.handle || terminalWindowState.closed) return;
  terminalWindowState.resizeTimer = window.setTimeout(() => { void terminalWindowResize(); }, 180);
}

async function terminalWindowResize() {
  terminalWindowState.resizeTimer = 0;
  const scope = terminalWindowScope();
  const output = document.querySelector('[data-role="terminal-window-output"]');
  if (!scope || !output || document.hidden || !output.getClientRects().length
      || !terminalWindowState.handle || terminalWindowState.closed) return;
  const cols = Math.max(40, Math.min(200, Math.floor(output.clientWidth / 8)));
  const rows = Math.max(10, Math.min(80, Math.floor(output.clientHeight / 18)));
  const size = `${cols}x${rows}`;
  if (terminalWindowState.lastSize === size) return;
  const handle = terminalWindowState.handle;
  try {
    await requestJson(`/api/terminal/${encodeURIComponent(handle)}/resize`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...scope, cols, rows }),
    });
    if (handle === terminalWindowState.handle) terminalWindowState.lastSize = size;
  } catch (error) {
    if (handle === terminalWindowState.handle && error.status === 409) terminalWindowReset(terminalWindowScopeKey(scope));
  }
}

function terminalWindowApply(response, { replace = false } = {}) {
  const wasClosed = terminalWindowState.closed;
  if (replace) terminalWindowResetProjection();
  if (response?.handle) terminalWindowState.handle = response.handle;
  if (Number.isSafeInteger(response?.next_cursor)) terminalWindowState.cursor = response.next_cursor;
  terminalWindowState.closed = !!response?.closed;
  const output = document.querySelector('[data-role="terminal-window-output"]');
  if (output) {
    const raw = typeof response?.text === "string" ? response.text : "";
    if (replace || raw || response?.truncated) {
      const wasAtBottom = output.scrollHeight - output.clientHeight - output.scrollTop <= 24;
      if (response?.truncated) terminalWindowState.vtTruncated = true;
      const projected = terminalWindowProjectionText(raw);
      if (projected !== output.textContent) {
        output.textContent = projected;
        if (replace || wasAtBottom) output.scrollTop = output.scrollHeight;
      }
    }
  }
  terminalWindowStatus(response?.message || (response?.closed ? "终端已退出" : "终端正在运行"));
  if (replace || wasClosed !== terminalWindowState.closed || response?.text) terminalWindowUpdateControls();
  if (response?.closed) terminalWindowStopPolling();
  else terminalWindowResizeSoon();
}

function terminalWindowSchedulePoll(delay = 450) {
  terminalWindowStopPolling();
  if (!terminalWindowState.handle) return;
  terminalWindowState.pollTimer = window.setTimeout(() => { void terminalWindowPoll(); }, delay);
}

async function terminalWindowPoll() {
  const scope = terminalWindowScope();
  if (!scope || terminalWindowScopeKey(scope) !== terminalWindowState.scopeKey || !terminalWindowState.handle) {
    terminalWindowReset(terminalWindowScopeKey(scope));
    return;
  }
  const handle = terminalWindowState.handle;
  const cursor = terminalWindowState.cursor;
  const params = new URLSearchParams({ ...scope, cursor: String(cursor) });
  try {
    const response = await requestJson(`/api/terminal/${encodeURIComponent(handle)}/output?${params}`);
    if (handle !== terminalWindowState.handle || cursor !== terminalWindowState.cursor
        || terminalWindowScopeKey(scope) !== terminalWindowState.scopeKey) return;
    terminalWindowApply(response);
    // 退出只表示进程结束；已缓存的多页尾部仍需读至空页。
    if (!response.closed || response.text) terminalWindowSchedulePoll(response.closed ? 0 : 450);
  } catch (error) {
    if (handle !== terminalWindowState.handle) return;
    terminalWindowStatus(error.message || "终端连接中断");
    if (error.status === 409) terminalWindowReset(terminalWindowScopeKey(scope));
    else if (error.status !== 403) terminalWindowSchedulePoll(1500);
  }
}

async function terminalWindowRestore() {
  const scope = terminalWindowScope();
  const scopeKey = terminalWindowScopeKey(scope);
  if (scopeKey !== terminalWindowState.scopeKey) terminalWindowReset(scopeKey);
  if (!scope) {
    terminalWindowStatus("请先选择会话和聊天室");
    terminalWindowUpdateControls();
    return;
  }
  // 已连接时继续读取增量；重新打开侧栏不重置正在投影的输出。
  if (terminalWindowState.handle) {
    if (!terminalWindowState.closed) terminalWindowSchedulePoll();
    return;
  }
  if (terminalWindowState.busy) return;
  const epoch = terminalWindowState.epoch;
  try {
    const params = new URLSearchParams(scope);
    const response = await requestJson(`/api/terminal?${params}`);
    // 初始化恢复、侧栏打开和用户启动可能重叠，迟到恢复不得覆盖新句柄。
    if (epoch !== terminalWindowState.epoch || terminalWindowState.handle || terminalWindowState.busy
        || scopeKey !== terminalWindowScopeKey(terminalWindowScope())) return;
    if (!response.active || !response.handle) return;
    terminalWindowApply(response, { replace: true });
    if (!response.closed || response.text) terminalWindowSchedulePoll(response.closed ? 0 : 450);
  } catch (error) {
    if (epoch === terminalWindowState.epoch && !terminalWindowState.handle && !terminalWindowState.busy) {
      terminalWindowStatus(error.message || "终端状态不可用");
    }
  }
}

async function terminalWindowRunPowerShell() {
  if (terminalWindowState.busy) return;
  const scope = terminalWindowScope();
  if (!scope) { terminalWindowStatus("请先选择当前 Agent 和聊天室"); return; }
  const scopeKey = terminalWindowScopeKey(scope);
  if (scopeKey !== terminalWindowState.scopeKey) {
    await terminalWindowRestore();
    return;
  }
  const command = document.querySelector('[data-role="terminal-command"]')?.value || "";
  if (!command.trim() && terminalWindowState.handle && !terminalWindowState.closed) return;
  let epoch = terminalWindowState.epoch;
  const current = () => epoch === terminalWindowState.epoch && scopeKey === terminalWindowScopeKey(terminalWindowScope());
  terminalWindowState.busy = true;
  terminalWindowUpdateControls();
  try {
    if (terminalWindowState.handle && terminalWindowState.closed) {
      await requestJson(`/api/terminal/${encodeURIComponent(terminalWindowState.handle)}/close`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope),
      });
      if (!current()) return;
      terminalWindowReset(scopeKey, { restarting: true });
      epoch = terminalWindowState.epoch;
    }
    if (!terminalWindowState.handle) {
      const started = await requestJson("/api/terminal/start", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, cols: 90, rows: 30 }),
      });
      if (!current()) return;
      terminalWindowApply(started, { replace: true });
    }
    if (command.trim()) {
      await requestJson(`/api/terminal/${encodeURIComponent(terminalWindowState.handle)}/input`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, text: `${command.replace(/\r?\n/g, "\r\n")}\r\n` }),
      });
      if (!current()) return;
      const field = document.querySelector('[data-role="terminal-command"]');
      if (field && field.value === command) field.value = "";
      terminalWindowSchedulePoll(50);
    } else {
      terminalWindowSchedulePoll();
    }
  } catch (error) {
    if (current()) terminalWindowStatus(error.message || "终端运行失败");
  } finally {
    if (current()) {
      terminalWindowState.busy = false;
      terminalWindowUpdateControls();
    }
  }
}

async function terminalWindowRun() { return terminalWindowRunPowerShell(); }

async function terminalWindowInterrupt() {
  const scope = terminalWindowScope();
  const { handle, closed, busy, scopeKey } = terminalWindowState;
  if (!scope || !handle || closed || busy || scopeKey !== terminalWindowScopeKey(scope)) return;
  try {
    await requestJson(`/api/terminal/${encodeURIComponent(handle)}/interrupt`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope),
    });
    if (handle !== terminalWindowState.handle) return;
    terminalWindowStatus("正在中断当前命令…");
    terminalWindowSchedulePoll(50);
  } catch (error) { if (handle === terminalWindowState.handle) terminalWindowStatus(error.message || "中断失败"); }
}

async function terminalWindowClose() {
  const scope = terminalWindowScope();
  const { handle, closed, busy, scopeKey, epoch } = terminalWindowState;
  if (!scope || !handle || closed || busy || scopeKey !== terminalWindowScopeKey(scope)) return;
  const room = chatRoomRegistry.rooms?.find(item => item.id === scope.room_id)?.name || scope.room_id;
  const session = sessionRegistry.sessions?.find(item => item.id === scope.session_id)?.name || scope.session_id;
  const accepted = await confirmConsoleAction("结束终端？", "正在运行的命令会停止，当前输出会清空。只想回到聊天时，请使用「收起」。",
    [`聊天室　${room}`, `会话　${session}`], "结束终端", { destructive: true });
  const current = () => epoch === terminalWindowState.epoch && handle === terminalWindowState.handle
    && scopeKey === terminalWindowScopeKey(terminalWindowScope());
  if (!accepted || !current() || terminalWindowState.closed || terminalWindowState.busy) return;
  terminalWindowState.busy = true;
  terminalWindowUpdateControls();
  terminalWindowStopPolling();
  try {
    await requestJson(`/api/terminal/${encodeURIComponent(handle)}/close`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope),
    });
    if (!current()) return;
    terminalWindowReset(scopeKey);
    terminalWindowStatus("终端已关闭");
  } catch (error) {
    if (!current()) return;
    terminalWindowState.busy = false;
    terminalWindowUpdateControls();
    terminalWindowStatus(error.message || "结束终端失败");
    if (!terminalWindowState.closed) terminalWindowSchedulePoll(1500);
  }
}

function terminalWindowClear() {
  const output = document.querySelector('[data-role="terminal-window-output"]');
  terminalWindowResetProjection();
  if (output) output.textContent = "";
  terminalWindowUpdateControls();
}

function activateChatHistorySync() {
  if (!activeChatRoomId || !projectWorkspaceScope || !window.CoolzhuChatHistorySync || typeof EventSource === "undefined") return;
  if (!chatHistorySync) {
    chatHistorySync = window.CoolzhuChatHistorySync.create({
      sourceFactory: scope => new EventSource(`/api/chat/rooms/${encodeURIComponent(scope.room)}/history-events?workspace=${encodeURIComponent(scope.workspacePath)}`),
      busy: () => Boolean(activeChatAbortController || activeServerTurnId || document.hidden || document.querySelector('[data-role="chat-return-latest"]')?.hidden === false),
      read: async (scope, signal) => {
        const first = chatMessageList()?.querySelector('.message[data-history-committed="true"]');
        const boundary = first ? {id: first.dataset.messageId, created_at: Number(first.dataset.createdAt)} : null;
        return window.CoolzhuChatHistorySync.readWindow(async (before, limit, pageSignal) => {
          const url = new URL(`/api/chat/rooms/${encodeURIComponent(scope.room)}/history-messages`, location.origin);
          url.searchParams.set("workspace", scope.workspacePath);
          url.searchParams.set("limit", String(limit));
          if (before) url.searchParams.set("before", before);
          return requestJson(url.pathname + url.search, {signal: pageSignal});
        }, boundary, signal);
      },
      apply: (response, scope) => {
        if (scope.room !== activeChatRoomId || scope.workspace !== activeWorkspaceKey || scope.projectGeneration !== projectWorkspaceGeneration) return;
        reconcileChatHistory(response);
      },
      missing: () => { void loadChatRooms(); },
      permissionChanged: scope => {
        if (scope.room !== activeChatRoomId || scope.workspace !== activeWorkspaceKey || scope.projectGeneration !== projectWorkspaceGeneration) return;
        void refreshFullAccessStatus();
      },
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) chatHistorySync?.resume();
    });
    window.addEventListener("pagehide", () => chatHistorySync?.stop());
    window.addEventListener("pageshow", event => {
      if (event.persisted) activateChatHistorySync();
    });
  }
  chatHistorySync.activate({room: activeChatRoomId, workspace: activeWorkspaceKey,
    workspacePath: projectWorkspaceScope, projectGeneration: projectWorkspaceGeneration});
}

function reconcileChatHistory(response) {
  const list = chatMessageList();
  if (!list || !Array.isArray(response?.messages) || response.room?.id !== activeChatRoomId) return;
  const anchor = captureChatMessageScrollAnchor();
  const visible = (response.messages || []).filter(shouldRenderCompletedMessage);
  const ids = new Set(visible.map(message => message.id));
  for (const node of list.querySelectorAll('.message[data-history-committed="true"]')) {
    if (!ids.has(node.dataset.messageId)) {
      selectedMessageIds.delete(node.dataset.messageId);
      node.remove();
    }
  }
  let cursor = list.querySelector(".message");
  for (const message of visible) {
    const signature = JSON.stringify(message);
    let article = list.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`);
    if (!article || article.dataset.historySignature !== signature) {
      const hidden = article?.classList.contains("is-screen-hidden");
      article = upsertMessage(message);
      if (hidden) article?.classList.add("is-screen-hidden");
    }
    if (!article) continue;
    article.dataset.historySignature = signature;
    article.dataset.historyCommitted = "true";
    article.dataset.createdAt = String(message.created_at);
    if (article === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(article, cursor);
  }
  if (!visible.length) renderChatMessageEmptyState(list);
  updateChatViewButton();
  // fusion-* 消息到达时顺带刷新任务面板（节流 5s，避免每条消息一次请求）。
  if (visible.some((message) => String(message.kind || "").startsWith("fusion-"))
      && Date.now() - (refreshFusionTasks._lastAt || 0) > 5000) {
    refreshFusionTasks._lastAt = Date.now();
    void refreshFusionTasks();
  }
  messagePaging = {roomId: activeChatRoomId, hasMore: response.has_more, nextBefore: response.next_before};
  updateLoadOlderButton(); updateReferenceSelection();
  updateChatRoomTrigger(response.room.name);
  setText("chat.current", response.room.name);
  restoreChatMessageScrollAnchor(anchor);
  scheduleChatMessageScrollRestore(anchor);
  void window.CoolzhuChatExperience?.refreshInsights();
}

async function loadChatRoomMessages(roomId, { before = null, appendOlder = false } = {}) {
  const loadVersion = ++chatHistoryLoadVersion;
  chatHistorySync?.stop();
  const requestedWorkspace = activeWorkspaceKey;
  const requestedProject = projectRequestScope();
  window.CoolzhuChatExperience?.roomChanged(roomId);
  // 房间切换统一走此入口：任务清单随作用域刷新（同房间 /clear 另有兜底）。
  window.CoolzhuChatExperience?.todosRefresh?.();
  const url = new URL(`/api/chat/rooms/${encodeURIComponent(roomId)}/messages`, location.origin);
  url.searchParams.set("limit", "80");
  url.searchParams.set("visible", "true");
  if (before) {
    url.searchParams.set("before", before);
  }
  let response;
  try { response = await requestJson(url.pathname + url.search); }
  catch (error) {
    if (loadVersion === chatHistoryLoadVersion && roomId === activeChatRoomId && projectRequestScopeCurrent(requestedProject)) activateChatHistorySync();
    throw error;
  }
  if (loadVersion !== chatHistoryLoadVersion || roomId !== activeChatRoomId || requestedWorkspace !== activeWorkspaceKey || !projectRequestScopeCurrent(requestedProject)) return;
  const list = chatMessageList();
  if (!list) {
    return;
  }

  const previousScrollHeight = list.scrollHeight;
  if (!appendOlder) {
    restoreChatView();
    list.replaceChildren();
  }

  const visibleMessages = (response.messages || []).filter((message) => (
    shouldRenderCompletedMessage(message)
  ));
  const messages = appendOlder ? [...visibleMessages].reverse() : visibleMessages;
  messages.forEach((message) => {
    const article = addMessage({
      id: message.id,
      author: message.author,
      text: message.content,
      kind: kindForMessage(message),
      icon: iconForMessage(message),
      attachments: message.attachments,
      createdAt: message.created_at,
      prepend: appendOlder,
      role: message.role,
      sessionId: message.session_id,
    });
    if (article) {
      article.dataset.historyCommitted = "true";
      article.dataset.historySignature = JSON.stringify(message);
    }
    // 历史里仍是 pending 的视频消息（job 还在生成、未持久化前）：继续轮询，完成后替换为视频。
    if (message.kind === "assistant-video-pending") {
      scheduleVideoPolling(message.id);
    }
  });
  if (!appendOlder && messages.length === 0) {
    renderChatMessageEmptyState(list);
  }

  messagePaging = {
    roomId,
    hasMore: response.has_more,
    nextBefore: response.next_before,
  };
  updateLoadOlderButton();

  if (appendOlder) {
    list.scrollTop = list.scrollHeight - previousScrollHeight;
  } else {
    selectedMessageIds.clear();
  }
  updateReferenceSelection();
  setText("chat.current", response.room.name);
  if (!appendOlder) {
    await refreshChatCollaboration(roomId);
  }
  void window.CoolzhuChatExperience?.refreshInsights();
  if (loadVersion === chatHistoryLoadVersion && roomId === activeChatRoomId && requestedWorkspace === activeWorkspaceKey && projectRequestScopeCurrent(requestedProject)) {
    activateChatHistorySync();
  }
}

// 同一类刷新只接受最后一个请求。切走再返回时，房间 ID 相同，版本仍会变化。
function chatViewScope(channel, room = activeChatRoomId) {
  const project = projectRequestScope();
  const workspace = activeWorkspaceKey;
  const workspaceId = activeWorkspaceId;
  const session = activeSessionId;
  const generation = chatRoomSwitchSerial;
  const serial = (chatRequestSerials.get(channel) || 0) + 1;
  if (room === activeChatRoomId) chatRequestSerials.set(channel, serial);
  const sameRoom = () => projectRequestScopeCurrent(project)
    && workspace === activeWorkspaceKey && workspaceId === activeWorkspaceId
    && room === activeChatRoomId && generation === chatRoomSwitchSerial
    && serial === chatRequestSerials.get(channel);
  return {
    workspaceId, session_id: session, chat_room_id: room, sameRoom,
    current: () => sameRoom() && session === activeSessionId,
  };
}

async function refreshChatCollaboration(roomId = activeChatRoomId) {
  const scope = chatViewScope("collaboration", roomId);
  if (!scope.current()) return;
  if (!roomId) {
    chatRoster = { room_id: null, members: [] };
    chatHandoffs = [];
    renderHandoffList([]);
    taskRenderHandoffSummary([]);
    return;
  }
  try {
    const rosterUrl = new URL(`/api/chat/rooms/${encodeURIComponent(roomId)}/roster`, location.origin);
    if (activeSessionId) {
      rosterUrl.searchParams.set("me", activeSessionId);
    }
    const [roster, handoffs] = await Promise.all([
      requestJson(rosterUrl.pathname + rosterUrl.search),
      requestJson(`/api/chat/rooms/${encodeURIComponent(roomId)}/handoffs?limit=20`),
    ]);
    if (!scope.current()) return;
    chatRoster = roster ?? { room_id: roomId, members: [] };
    chatHandoffs = handoffs?.handoffs ?? [];
    renderHandoffList(chatHandoffs);
  } catch (error) {
    if (!scope.current()) return;
    chatRoster = { room_id: roomId, members: [] };
    chatHandoffs = [];
    renderHandoffList([]);
    taskRenderHandoffSummary([]);
    const status = document.querySelector('[data-role="handoff-status"]');
    if (status) {
      status.textContent = `加载失败：${error.message}`;
    }
  }
}

function chatRightRailTabNodes() {
  return Array.from(document.querySelectorAll('[data-role="chat-right-tabs"] [role="tab"]'));
}

const CHAT_RIGHT_RAIL_HEADING_META = Object.freeze({
  collaboration: Object.freeze({ kicker: "协作阵列", title: "聊天室成员" }),
  tasks: Object.freeze({ kicker: "任务链", title: "当前任务" }),
  executions: Object.freeze({ kicker: "执行卷轴", title: "子 Agent 与定时执行" }),
  status: Object.freeze({ kicker: "状态总览", title: "Agent 状态" }),
});

function renderChatRightRailHeading() {
  const rail = document.querySelector('[data-role="chat-right-rail"]');
  const kicker = document.querySelector('[data-role="chat-right-rail-kicker"]');
  const title = document.querySelector('[data-role="chat-right-rail-title"]');
  const toolMeta = chatToolWindowId ? CHAT_TOOL_WINDOW_META[chatToolWindowId] : null;
  const meta = chatRightRailTab === "tools" && toolMeta
    ? { kicker: toolMeta.kicker, title: toolMeta.label }
    : CHAT_RIGHT_RAIL_HEADING_META[chatRightRailTab] || CHAT_RIGHT_RAIL_HEADING_META.collaboration;
  if (kicker) {
    kicker.textContent = meta.kicker;
  }
  if (title) {
    title.textContent = meta.title;
    title.title = meta.title;
  }
  if (rail) {
    rail.dataset.activeTab = chatRightRailTab;
    rail.dataset.activeTool = chatToolWindowId || "";
    rail.classList.toggle("has-tool-view", Boolean(chatToolWindowId));
  }
}

function updateWorkbenchToolDock(activeTarget = "chat") {
  let pinned = false;
  document.querySelectorAll('[data-window-target], [data-pinned-target]').forEach((tab) => {
    const active = (tab.dataset.windowTarget || tab.dataset.pinnedTarget) === activeTarget;
    if (active && tab.dataset.pinnedTarget) pinned = true;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  const more = document.querySelector('[data-role="window-dock-more"]');
  const moreActive = Boolean(more?.querySelector(`.window-tab[data-window-target="${activeTarget}"]`));
  more?.querySelector("summary")?.classList.toggle("is-active", moreActive && !pinned);
}

function refreshQuickWorkbenchWindow(windowId) {
  if (windowId === "usage") {
    void window.CoolzhuChatExperience?.refreshUsage();
  } else if (windowId === "skills" || windowId === "plugin-market") {
    if (windowId === "plugin-market") setCatalogView("local");
    else void refreshQuickCatalogWindow(windowId);
  } else if (windowId === "app-update") {
    void refreshAppUpdateStatus();
  } else if (windowId === "local-model") {
    void renderLocalModelsSwitch();
  } else if (windowId === "terminal") {
    void terminalWindowRestore();
  } else if (windowId === "browser") {
    browserWindowUpdateNavigationControls();
  }
}

function chatToolWindowNode(windowId) {
  return Array.from(document.querySelectorAll('[data-window-id]'))
    .find((node) => node.dataset.windowId === windowId) || null;
}

function setChatToolHostMeta(windowId) {
  const meta = CHAT_TOOL_WINDOW_META[windowId];
  if (!meta) {
    return;
  }
  const host = document.querySelector('[data-role="chat-tool-host"]');
  const icon = document.querySelector('[data-role="chat-tool-host-icon"]');
  const kicker = document.querySelector('[data-role="chat-tool-host-kicker"]');
  const title = document.querySelector('[data-role="chat-tool-host-title"]');
  if (host) {
    host.setAttribute("aria-label", `${meta.label}工具面板`);
    host.dataset.toolWindow = windowId;
  }
  if (icon) {
    icon.src = meta.asset;
    icon.alt = "";
    icon.setAttribute("aria-hidden", "true");
  }
  if (kicker) {
    kicker.textContent = meta.kicker;
  }
  if (title) {
    title.textContent = meta.label;
    title.title = meta.label;
  }
}

function focusChatToolWindow() {
  const field = document.querySelector('[data-role="chat-tool-host-content"] [data-tool-focus]:enabled');
  if (field) {
    field.focus({ preventScroll: true });
    return;
  }
  const target = document.querySelector(
    '[data-role="chat-tool-host-content"] button:not([disabled]), '
      + '[data-role="chat-tool-host-content"] input:not([type="hidden"]):not([disabled]), '
      + '[data-role="chat-tool-host-content"] select:not([disabled]), '
      + '[data-role="chat-tool-host-content"] textarea:not([disabled])',
  );
  const host = document.querySelector('[data-role="chat-tool-host"]');
  (target || host)?.focus?.({ preventScroll: true });
}

function restoreChatToolWindowNode(node) {
  if (!node || !chatToolWindowOrigin) {
    return false;
  }
  const marker = chatToolWindowOrigin.marker;
  if (marker?.parentNode) {
    marker.parentNode.replaceChild(node, marker);
    return true;
  }
  const parent = chatToolWindowOrigin.parent?.isConnected
    ? chatToolWindowOrigin.parent
    : document.querySelector(".workbench-stage");
  if (!parent) {
    return false;
  }
  const nextSibling = chatToolWindowOrigin.nextSibling;
  if (nextSibling?.parentNode === parent) {
    parent.insertBefore(node, nextSibling);
  } else {
    parent.append(node);
  }
  return true;
}

function restoreChatToolLayoutSnapshot() {
  const snapshot = chatToolLayoutSnapshot;
  chatToolLayoutSnapshot = null;
  if (!snapshot || snapshot.workspaceKey !== chatLayoutState.workspaceKey) {
    return;
  }
  chatLayoutState.right = snapshot.right;
  chatLayoutState.focus = snapshot.focus;
  chatLayoutState.narrowOpen = snapshot.narrowOpen;
  applyChatLayoutState({ persist: true, preserveScroll: true });
}

function flushPendingChatToolWindowRequest() {
  if (!chatLayoutInitialized || !pendingChatToolWindowRequest) {
    return;
  }
  const windowId = pendingChatToolWindowRequest;
  pendingChatToolWindowRequest = null;
  window.setTimeout(() => {
    if (!chatLayoutInitialized) {
      pendingChatToolWindowRequest = windowId;
      return;
    }
    openChatToolWindow(windowId);
  }, 0);
}

function queueChatToolWindowRequest(windowId) {
  if (!CHAT_TOOL_WINDOW_IDS.has(windowId)) {
    return;
  }
  pendingChatToolWindowRequest = windowId;
  flushPendingChatToolWindowRequest();
}

function openChatToolWindow(windowId, options = {}) {
  if (windowId === "history") void window.CoolzhuChatExperience?.search();
  if (windowId === "trace") void refreshAttributionAndRecovery();
  if (!CHAT_TOOL_WINDOW_IDS.has(windowId)) {
    return false;
  }
  if (!chatLayoutInitialized) {
    pendingChatToolWindowRequest = windowId;
    return false;
  }
  const node = chatToolWindowNode(windowId);
  const content = document.querySelector('[data-role="chat-tool-host-content"]');
  const workbench = document.querySelector('[data-role="workbench"]');
  if (!node || !content || !workbench) {
    return false;
  }
  if (chatToolWindowId === windowId && node.parentElement === content) {
    workbench.dataset.activeWindow = "chat";
    workbench.dataset.activeTool = windowId;
    updateWorkbenchToolDock(windowId);
    chatLayoutState.focus = false;
    chatLayoutState.right = "open";
    chatLayoutState.narrowOpen = chatLayoutIsNarrow() ? "right" : null;
    applyChatLayoutState({ persist: true, preserveScroll: true });
    setChatToolHostMeta(windowId);
    window.CoolzhuWorkspacePanels?.panelOpened();
    setChatRightRailTab("tools", { internal: true });
    refreshQuickWorkbenchWindow(windowId);
    if (options.focus !== false) {
      focusChatToolWindow();
    }
    return true;
  }

  const preservedReturnTab = chatToolWindowId ? chatToolReturnTab : null;
  if (chatToolWindowId) {
    closeChatToolWindow({
      switching: true,
      focusChat: false,
      restoreTab: false,
      restoreLayout: false,
    });
  }
  if (!chatToolLayoutSnapshot) {
    chatToolLayoutSnapshot = {
      workspaceKey: chatLayoutState.workspaceKey,
      right: chatLayoutState.right,
      focus: Boolean(chatLayoutState.focus),
      narrowOpen: chatLayoutState.narrowOpen,
    };
  }
  chatToolReturnTab = preservedReturnTab
    || (chatRightRailTab !== "tools" && CHAT_RIGHT_RAIL_TABS.includes(chatRightRailTab) ? chatRightRailTab : "collaboration");
  const originParent = node.parentElement;
  if (!originParent) {
    return false;
  }
  const originNextSibling = node.nextSibling;
  const originMarker = document.createComment(`chat-tool-window:${windowId}`);
  originParent.insertBefore(originMarker, node);
  chatToolWindowOrigin = {
    parent: originParent,
    nextSibling: originNextSibling,
    marker: originMarker,
  };
  content.append(node);
  document.querySelectorAll('[data-window-id]').forEach((windowNode) => {
    windowNode.classList.toggle("is-active", windowNode === node || windowNode.dataset.windowId === "chat");
  });
  node.classList.add("is-active");
  chatToolWindowId = windowId;
  window.CoolzhuWorkspacePanels?.panelOpened();
  workbench.dataset.activeWindow = "chat";
  workbench.dataset.activeTool = windowId;
  workbench.classList.remove("is-folded");
  document.querySelector(".ui-redesign")?.classList.remove("all-windows-folded");
  updateWorkbenchToolDock(windowId);
  const more = workbench.querySelector('[data-role="window-dock-more"]');
  if (more) {
    more.open = false;
  }
  chatLayoutState.focus = false;
  chatLayoutState.right = "open";
  chatLayoutState.narrowOpen = chatLayoutIsNarrow() ? "right" : null;
  applyChatLayoutState({ persist: true, preserveScroll: true });
  setChatToolHostMeta(windowId);
  setChatRightRailTab("tools", { internal: true });
  refreshQuickWorkbenchWindow(windowId);
  if (windowId === "memory") {
    void memoryWindowRefresh().catch((error) => {
      console.warn("memory window refresh failed", error);
    });
  }
  requestBridgeVisualEffectsResize();
  if (options.focus !== false) {
    focusChatToolWindow();
  }
  return true;
}

function closeChatToolWindow(options = {}) {
  if (chatToolWindowId === "browser") {
    cancelBrowserProbe();
    if (activeBrowserHostName === "iframePreview") {
      // 预览卸载后保留地址草稿，不自动请求网页，也不继续展示上次的加载结果。
      browserWindowSetStatus(browserWindowElements().input?.value.trim()
        ? "已保留地址，按 Enter 重新打开。" : "输入网址或关键词，按 Enter 打开。");
    }
  }
  if (chatToolWindowId === "plugin-market") {
    window.dispatchEvent(new Event("dsh-market-close-panel"));
  }
  window.CoolzhuWorkspacePanels?.beforeClose(chatToolWindowId, {
    switching: options.switching === true, disposeBrowser: options.disposeBrowser === true,
  });
  const node = chatToolWindowId ? chatToolWindowNode(chatToolWindowId) : null;
  const returnTab = chatToolReturnTab;
  if (node) {
    node.classList.remove("is-active");
    restoreChatToolWindowNode(node);
  }
  chatToolWindowId = null;
  chatToolWindowOrigin = null;
  const workbench = document.querySelector('[data-role="workbench"]');
  if (workbench) {
    workbench.dataset.activeWindow = "chat";
    workbench.dataset.activeTool = "";
    workbench.classList.remove("is-folded");
  }
  updateWorkbenchToolDock("chat");
  if (options.restoreTab !== false) {
    setChatRightRailTab(returnTab, { internal: true });
  } else {
    renderChatRightRailHeading();
  }
  if (options.restoreLayout !== false) {
    restoreChatToolLayoutSnapshot();
  } else if (options.discardLayoutSnapshot) {
    chatToolLayoutSnapshot = null;
  }
  if (options.focusReturnTab) {
    if (chatLayoutRailOpen("right")) {
      chatRightRailTabNodes()
        .find((button) => button.dataset.rightTab === chatRightRailTab)
        ?.focus({ preventScroll: true });
    } else {
      chatLayoutActionNodes("chat-right-rail-toggle")[0]?.focus({ preventScroll: true });
    }
  }
  if (options.focusChat !== false) {
    document.querySelector('[data-role="message-input"]')?.focus({ preventScroll: true });
  }
  requestBridgeVisualEffectsResize();
  return Boolean(node);
}

function setChatRightRailTab(tab = chatRightRailTab, options = {}) {
  let selected = CHAT_RIGHT_RAIL_TABS.includes(tab) ? tab : "collaboration";
  if (selected === "tools" && !chatToolWindowId) {
    selected = "collaboration";
  }
  if (options.fromUser && selected !== "tools" && chatToolWindowId) {
    closeChatToolWindow({
      focusChat: false,
      restoreTab: false,
      restoreLayout: false,
      discardLayoutSnapshot: true,
    });
  }
  chatRightRailTab = selected;
  const tabs = chatRightRailTabNodes();
  const panels = Array.from(document.querySelectorAll('[data-role="chat-right-panels"] > [role="tabpanel"]'));
  tabs.forEach((button) => {
    const active = button.dataset.rightTab === selected;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  panels.forEach((panel) => {
    const active = panel.dataset.rightPanel === selected;
    panel.hidden = !active;
    panel.setAttribute("aria-hidden", String(!active));
  });
  renderChatRightRailHeading();
  renderChatRightRailStatus();
  applyChatLayoutState({ preserveScroll: true });
  if (options.focus) {
    tabs.find((button) => button.dataset.rightTab === selected)?.focus({ preventScroll: true });
  }
}

function initializeChatRightRailTabs() {
  const tablist = document.querySelector('[data-role="chat-right-tabs"]');
  const tabs = chatRightRailTabNodes();
  if (!tablist || !tabs.length || tablist.dataset.bound === "1") {
    return;
  }
  tablist.dataset.bound = "1";
  window.CoolzhuExecutionPanel?.mount(document.querySelector("#chat-right-panel-executions"), {
    getScope: projectRequestScope,
    getAvatar: executionAvatar,
  });
  tabs.forEach((button) => {
    button.addEventListener("click", () => setChatRightRailTab(button.dataset.rightTab, { fromUser: true }));
    button.addEventListener("keydown", (event) => {
      const visibleTabs = tabs.filter(tab => tab.getClientRects().length);
      const currentIndex = visibleTabs.indexOf(event.currentTarget);
      if (currentIndex < 0) {
        return;
      }
      let nextIndex = currentIndex;
      if (event.key === "ArrowRight") {
        nextIndex = (currentIndex + 1) % visibleTabs.length;
      } else if (event.key === "ArrowLeft") {
        nextIndex = (currentIndex - 1 + visibleTabs.length) % visibleTabs.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = visibleTabs.length - 1;
      } else {
        return;
      }
      event.preventDefault();
      setChatRightRailTab(visibleTabs[nextIndex].dataset.rightTab, { focus: true, fromUser: true });
    });
  });
  setChatRightRailTab(chatRightRailTab);
}

function updateChatRightRailBadge(role, count) {
  const node = document.querySelector(`[data-role="${role}"]`);
  if (!node) {
    return;
  }
  const value = Number(count);
  const visible = Number.isFinite(value) && value > 0;
  node.hidden = !visible;
  node.textContent = visible ? String(value) : "";
}

function chatRightRailActiveRuntimeTasks(runtimeTasks = mergedRuntimeTaskItems()) {
  const terminalStatuses = new Set([
    "complete",
    "completed",
    "success",
    "succeeded",
    "done",
    "failed",
    "error",
    "rejected",
    "cancelled",
    "canceled",
    "skipped",
  ]);
  return (Array.isArray(runtimeTasks) ? runtimeTasks : []).filter((task) => {
    const rawStatus = String(task?.status || "").toLowerCase();
    if (terminalStatuses.has(rawStatus)) {
      return false;
    }
    const status = runtimeTaskTodoStatus(task);
    return ["pending", "running", "blocked"].includes(status);
  });
}

function chatRightRailActiveTaskSnapshot() {
  const runtimeTasks = mergedRuntimeTaskItems();
  const activeRuntimeTasks = chatRightRailActiveRuntimeTasks(runtimeTasks);
  const visibleGoals = taskCardVisibleGoals(taskGoals, activeRuntimeTasks);
  const activeGoals = (Array.isArray(taskGoals) ? taskGoals : [])
    .filter(goalIsCurrentTaskCardCandidate)
    .slice()
    .sort((left, right) => goalUpdatedAt(right) - goalUpdatedAt(left));
  const goalIds = new Set(activeGoals.map((goal) => String(goal?.id || "")).filter(Boolean));
  const taskItems = [];
  const seenRuntimeKeys = new Set();

  activeGoals.forEach((goal) => {
    taskItems.push({ kind: "goal", value: goal });
  });
  activeRuntimeTasks.forEach((task, index) => {
    const runtimeKey = String(
      task?.goal_id
      || task?.goalId
      || task?.id
      || task?.task_id
      || task?.title
      || task?.name
      || task?.executor_agent
      || `runtime-${index}`,
    );
    if (goalIds.has(runtimeKey) || seenRuntimeKeys.has(runtimeKey)) {
      return;
    }
    seenRuntimeKeys.add(runtimeKey);
    taskItems.push({ kind: "runtime", value: task });
  });

  return { runtimeTasks, activeRuntimeTasks, activeGoals, visibleGoals, items: taskItems };
}

function setChatRightRailStatusValue(role, value, title = "") {
  const node = document.querySelector(`[data-role="${role}"]`);
  if (!node) {
    return;
  }
  const text = String(value || "未配置");
  node.textContent = text;
  node.title = title || text;
}

function chatRightRailPermissionLabel(status = {}) {
  if (!activeChatRoomId) return "未选择";
  if (!projectWorkspaceScope || status.room_id !== activeChatRoomId || status.error || status.loading) return "状态未知";
  const profile = String(status.permission_profile || "").toLowerCase();
  if (profile === "full-access" && status.full_access === true) {
    return "完全访问";
  }
  if (profile === "workspace-write") {
    return "工作区写入";
  }
  return "未配置";
}

function chatRightRailCurrentTaskValue(taskSnapshot = chatRightRailActiveTaskSnapshot()) {
  const { runtimeTasks, activeRuntimeTasks, visibleGoals } = taskSnapshot;
  const goal = visibleGoals[0];
  if (goal) {
    const phases = Array.isArray(goal.phases) ? goal.phases : [];
    const phase = phases.find((item) => item?.human_ack === "awaiting")
      || phases.find((item) => chatTaskStatusKey(item?.status) === "blocked")
      || taskCardActivePhase(goal);
    const status = phase?.human_ack === "awaiting"
      ? "awaiting"
      : chatTaskStatusKey(phase?.status || goal.status);
    return `${taskCardBriefName(goal.title || goal.id || "当前目标")} · ${chatTaskStatusLabel(status)}`;
  }
  const runtimeTask = activeRuntimeTasks[0];
  if (runtimeTask) {
    const status = String(runtimeTask.status || "").toLowerCase() === "blocked"
      ? "blocked"
      : chatTaskStatusKey(runtimeTaskTodoStatus(runtimeTask));
    const title = taskCardBriefName(chatTaskRuntimeDisplayTitle(runtimeTask));
    return `${title} · ${chatTaskStatusLabel(status)}`;
  }
  const failedRuntimeTask = runtimeTasks
    .filter((task) => chatTaskStatusKey(runtimeTaskTodoStatus(task)) === "failed")
    .sort((left, right) => Number(right.updatedAt || right.updated_at || right.startedAt || right.started_at || 0)
      - Number(left.updatedAt || left.updated_at || left.startedAt || left.started_at || 0))[0];
  if (failedRuntimeTask) {
    const title = taskCardBriefName(chatTaskRuntimeDisplayTitle(failedRuntimeTask));
    return `${title} · 失败`;
  }
  return "暂无";
}

function chatRecordStatusKeys(record = {}) {
  const values = [];
  if (record?.status != null) {
    values.push(record.status);
  }
  if (record?.summary) {
    values.push(record.summary);
  }
  if (Array.isArray(record?.phases)) {
    record.phases.forEach((phase) => {
      if (phase?.status != null) {
        values.push(phase.status);
      }
      if (phase?.human_ack === "awaiting") {
        values.push("awaiting");
      }
    });
  }
  return values.map((value) => {
    const raw = String(value || "").toLowerCase();
    const direct = chatTaskStatusKey(raw);
    const normalized = raw.replace(/_/g, "-");
    if (direct !== "pending" || ["pending", "queued", "created", "planning", "planned", "awaiting", "paused"].includes(normalized)) {
      return direct;
    }
    if (/(failed|error|rejected|失败|拒绝)/.test(normalized)) {
      return "failed";
    }
    if (/(blocked|obstructed|受阻)/.test(normalized)) {
      return "blocked";
    }
    if (/(running|active|in-progress|inprogress|运行|执行)/.test(normalized)) {
      return "running";
    }
    if (/(pending|queued|排队|待启动|等待)/.test(normalized)) {
      return "pending";
    }
    return direct;
  });
}

function chatRecordRawStatus(record = {}) {
  return String(record?.status || "").toLowerCase().replace(/_/g, "-");
}

const CHAT_RIGHT_RAIL_TERMINAL_TASK_STATE_KEYS = new Set([
  "completed",
  "failed",
  "blocked",
  "cancelled",
  "skipped",
]);
const CHAT_RIGHT_RAIL_TERMINAL_TASK_STATUSES = new Set([
  "complete",
  "completed",
  "success",
  "succeeded",
  "done",
  "failed",
  "error",
  "rejected",
  "blocked",
  "cancelled",
  "canceled",
  "skipped",
]);
const CHAT_RIGHT_RAIL_ACTIVE_HANDOFF_STATUSES = new Set([
  "created",
  "pending",
  "queued",
  "running",
  "in-progress",
  "awaiting",
  "awaiting-human",
  "dispatching",
  "delivering",
  "processing",
]);
const CHAT_RIGHT_RAIL_TERMINAL_HANDOFF_STATUSES = new Set([
  "complete",
  "completed",
  "success",
  "succeeded",
  "done",
  "delivered",
  "failed",
  "error",
  "rejected",
  "blocked",
  "cancelled",
  "canceled",
  "skipped",
]);

function chatRecordUpdatedAt(record = {}) {
  if (record?.hasExplicitTimestamp === false) {
    return 0;
  }
  for (const value of [
    record?.updated_at,
    record?.updatedAt,
    record?.updated_at_ms,
    record?.updatedAtMs,
    record?.completed_at,
    record?.completedAt,
    record?.finished_at,
    record?.finishedAt,
    record?.delivered_at,
    record?.deliveredAt,
    record?.created_at,
    record?.createdAt,
    record?.started_at,
    record?.startedAt,
  ]) {
    const timestamp = Number(value);
    if (Number.isFinite(timestamp) && timestamp > 0) {
      return timestamp;
    }
  }
  return 0;
}

function chatSortRecordsByUpdatedAt(records = []) {
  return (Array.isArray(records) ? records : [])
    .map((record, index) => ({ record, index, updatedAt: chatRecordUpdatedAt(record) }))
    .sort((left, right) => {
      if (left.updatedAt > 0 && right.updatedAt > 0) {
        return right.updatedAt - left.updatedAt || left.index - right.index;
      }
      return left.index - right.index;
    })
    .map(({ record }) => record);
}

function chatRecordCurrentStatusKeys(record = {}) {
  const rawStatus = chatRecordRawStatus(record);
  const directStatus = rawStatus ? chatTaskStatusKey(rawStatus) : "";
  if (directStatus && CHAT_RIGHT_RAIL_TERMINAL_TASK_STATE_KEYS.has(directStatus)) {
    return [directStatus];
  }

  const relevantStates = new Set(["failed", "blocked", "running", "pending", "awaiting", "paused"]);
  const summaryStates = record?.summary
    ? chatRecordStatusKeys({ summary: record.summary }).filter((state) => relevantStates.has(state))
    : [];
  if (summaryStates.some((state) => ["failed", "blocked"].includes(state))) {
    return summaryStates;
  }

  const phases = Array.isArray(record?.phases) ? record.phases : [];
  if (phases.length) {
    const latestPhase = chatSortRecordsByUpdatedAt(phases)[0];
    const phaseStates = chatRecordStatusKeys(latestPhase).filter((state) => relevantStates.has(state));
    if (phaseStates.length) {
      if (phaseStates.some((state) => ["failed", "blocked"].includes(state))) {
        return phaseStates;
      }
      if (directStatus === "running") {
        return [directStatus];
      }
      return phaseStates;
    }
  }
  if (directStatus === "running") {
    return [directStatus];
  }
  if (summaryStates.length) {
    return summaryStates;
  }
  return directStatus ? [directStatus] : chatRecordStatusKeys(record);
}

function chatRecordsHaveState(records = [], states = []) {
  const expected = new Set(states);
  return (Array.isArray(records) ? records : [])
    .some((record) => chatRecordCurrentStatusKeys(record).some((state) => expected.has(state)));
}

function chatRecordsHaveRawStatus(records = [], statuses = []) {
  const expected = new Set(statuses.map((status) => String(status).toLowerCase().replace(/_/g, "-")));
  return (Array.isArray(records) ? records : []).some((record) => {
    const values = [record?.status];
    if (Array.isArray(record?.phases)) {
      values.push(...record.phases.map((phase) => phase?.status));
    }
    return values.some((value) => expected.has(String(value || "").toLowerCase().replace(/_/g, "-")));
  });
}

function chatRightRailTaskRecordIsTerminal(record = {}) {
  const rawStatus = chatRecordRawStatus(record);
  return CHAT_RIGHT_RAIL_TERMINAL_TASK_STATUSES.has(rawStatus)
    || chatRecordCurrentStatusKeys(record).some((state) => CHAT_RIGHT_RAIL_TERMINAL_TASK_STATE_KEYS.has(state));
}

function chatRightRailRelevantTaskRecords(taskSnapshot = {}) {
  const goals = Array.isArray(taskGoals) ? taskGoals : [];
  const runtimeTasks = Array.isArray(taskSnapshot?.runtimeTasks) ? taskSnapshot.runtimeTasks : [];
  const activeTaskRecords = [
    ...goals.filter(goalIsCurrentTaskCardCandidate),
    ...chatRightRailActiveRuntimeTasks(runtimeTasks),
  ];
  if (activeTaskRecords.length) {
    return chatSortRecordsByUpdatedAt(activeTaskRecords);
  }
  const terminalTaskRecords = [...goals, ...runtimeTasks].filter(chatRightRailTaskRecordIsTerminal);
  return chatSortRecordsByUpdatedAt(terminalTaskRecords).slice(0, 1);
}

function chatRightRailRelevantHandoffRecords() {
  const handoffs = Array.isArray(chatHandoffs) ? chatHandoffs : [];
  const activeHandoffs = handoffs.filter((handoff) =>
    CHAT_RIGHT_RAIL_ACTIVE_HANDOFF_STATUSES.has(chatRecordRawStatus(handoff)));
  if (activeHandoffs.length) {
    return chatSortRecordsByUpdatedAt(activeHandoffs);
  }
  const terminalHandoffs = handoffs.filter((handoff) =>
    CHAT_RIGHT_RAIL_TERMINAL_HANDOFF_STATUSES.has(chatRecordRawStatus(handoff)));
  return chatSortRecordsByUpdatedAt(terminalHandoffs).slice(0, 1);
}

function chatRightRailLanternState(taskSnapshot = chatRightRailActiveTaskSnapshot()) {
  const statusPriority = ["approval", "error", "running", "active", "idle"];
  const taskRecords = chatRightRailRelevantTaskRecords(taskSnapshot);
  const handoffRecords = chatRightRailRelevantHandoffRecords();
  const hasPendingApprovals = taskPendingApprovals.length > 0;
  const hasTaskOrHandoffError = chatRecordsHaveState(taskRecords, ["failed", "blocked"])
    || chatRecordsHaveRawStatus(handoffRecords, ["failed", "error", "rejected", "blocked"]);
  const hasTaskOrHandoffRunning = chatRecordsHaveState(taskRecords, ["running"])
    || chatRecordsHaveRawStatus(handoffRecords, ["running", "in_progress", "dispatching", "delivering", "processing"]);
  const hasQueuedOrPendingWork = chatRecordsHaveState(taskRecords, ["pending", "awaiting", "paused"])
    || chatRecordsHaveRawStatus(handoffRecords, ["created", "queued", "pending", "awaiting", "awaiting_human"]);
  const hasAvailableAgent = (chatRoster.members || []).some((member) => member?.available)
    || agentHealthSnapshot(agentRegistry).ready > 0;
  const stateMatches = {
    approval: hasPendingApprovals,
    error: hasTaskOrHandoffError,
    running: hasTaskOrHandoffRunning,
    active: hasAvailableAgent || hasQueuedOrPendingWork,
    idle: true,
  };
  return statusPriority.find((state) => stateMatches[state]) || "idle";
}

function renderChatRightRailStatus() {
  if (!document.querySelector('[data-role="chat-right-status-list"]')) {
    return;
  }
  const room = selectedChatRoom();
  const session = sessionById(activeSessionId);
  const sessionAgent = agentRegistry?.agents?.find((agent) => agent.id === activeSessionId);
  const activeAgentIds = new Set(Array.isArray(agentRegistry?.active_agent_ids) ? agentRegistry.active_agent_ids : []);
  const activeRegistryAgent = agentRegistry?.agents?.find((agent) => activeAgentIds.has(agent.id));
  const activeAgent = session || sessionAgent || activeRegistryAgent;
  const taskSnapshot = chatRightRailActiveTaskSnapshot();
  const workspaceNode = document.querySelector('[data-role="chat-workspace-path"]');
  const workspace = String(workspaceNode?.textContent || "").trim();
  const roomName = room?.name || (activeChatRoomId ? "当前聊天室" : "未配置");
  const agentName = session?.display_name
    || session?.name
    || sessionAgent?.display_name
    || sessionAgent?.name
    || activeRegistryAgent?.display_name
    || activeRegistryAgent?.name
    || "未配置";
  const modelName = session?.model
    || sessionAgent?.model
    || activeRegistryAgent?.model
    || activeAgent?.model
    || "未配置";
  const healthSnapshot = agentHealthSnapshot(agentRegistry);
  setChatRightRailStatusValue("chat-right-status-room", roomName);
  setChatRightRailStatusValue(
    "chat-right-status-workspace",
    workspace && workspace !== "—" ? workspaceLeafName(workspace) : "未配置",
    workspace,
  );
  setChatRightRailStatusValue("chat-right-status-agent", agentName);
  setChatRightRailStatusValue("chat-right-status-model", modelName);
  setChatRightRailStatusValue("chat-right-status-permission", chatRightRailPermissionLabel(taskFullAccessStatus));
  setChatRightRailStatusValue("chat-right-status-task", chatRightRailCurrentTaskValue(taskSnapshot));
  updateChatRightRailBadge("chat-right-task-count", taskSnapshot.items.length);
  const taskState = chatRightRailLanternState(taskSnapshot);
  renderChatTopReadyStatus(healthSnapshot);
  renderChatTopAlertStatus({ healthTone: healthSnapshot.tone, taskState });
  const lantern = document.querySelector('[data-role="chat-top-status-lantern"]');
  if (lantern) {
    const previousState = lantern.dataset.state || "";
    const previousApprovalCount = Number(lantern.dataset.approvalCount || 0);
    const state = taskState;
    const approvalCount = taskPendingApprovals.length;
    const stateLabel = topStatusLabel("lantern", state);
    lantern.dataset.state = state;
    lantern.dataset.approvalCount = String(approvalCount);
    lantern.setAttribute("aria-label", stateLabel);
    lantern.title = stateLabel;
    lantern.classList.remove("is-idle", "is-lit", "is-dim");
    lantern.classList.add(state === "running" || state === "approval" ? "is-lit" : "is-dim");
    if (state === "approval" && (previousState !== "approval" || approvalCount > previousApprovalCount)) {
      lantern.classList.remove("is-approval-pulse");
      void lantern.offsetWidth;
      lantern.classList.add("is-approval-pulse");
    } else if (state !== "approval") {
      lantern.classList.remove("is-approval-pulse");
    }
  }
}

// 转交名单会排除当前会话。聊天选人应与发送接口共用会话注册表，团队也只算一个目标。
// 转交任务的 /roster 会排除当前会话。选人使用与发送菜单相同的会话和团队来源。
function chatMemberEntries() {
  const agents = (agentRegistry?.agents || []).filter(agent => agent.id && !agent.system);
  return [...agents, ...fusionSendableTargets()];
}

function chatMemberName(member, members) {
  const name = member.name || member.display_name || member.id;
  if (!members.some(other => other.id !== member.id && other.name === name)) return name;
  const full = member.display_name || name;
  return members.some(other => other.id !== member.id && (other.display_name || other.name) === full)
    ? `${full} · ${member.id}` : full;
}

function chatMemberAvatar(member) {
  const path = avatarForSession(sessionById(member.id) || member);
  const initial = () => {
    const node = document.createElement("span");
    node.className = "chat-member-initial";
    node.setAttribute("aria-hidden", "true");
    node.textContent = Array.from((member.name || member.display_name || member.id).trim())[0] || "?";
    return node;
  };
  if (!member.fusion && (!path || path === CoolzhuBrandAvatars.fallback)) return initial();
  const image = document.createElement("img");
  image.alt = "";
  image.addEventListener("error", () => image.replaceWith(initial()), { once: true });
  image.src = member.fusion ? "./assets/icons-wuxia/branch.svg" : avatarUrl(path);
  return image;
}

function focusAfterChatMemberPick() {
  if (chatLayoutIsNarrow() && !chatToolWindowId && chatRightRailTab === "collaboration" && chatLayoutRailOpen("right")) {
    toggleChatLayoutRail("right");
  }
  document.querySelector('[data-role="message-input"]')?.focus({ preventScroll: true });
}

function chooseChatMember(id) {
  if (setAgentTargets([id])) focusAfterChatMemberPick();
}

function openChatMemberPicker() {
  if (!activeChatRoomId || window.CoolzhuChatExperience?.changingEnvironment) return;
  const scope = chatRecipientStorageKey();
  const dialog = document.getElementById("chat-member-picker").content.firstElementChild.cloneNode(true);
  const choices = dialog.querySelector(".chat-member-choices");
  const status = dialog.querySelector('[role="status"]');
  const confirm = dialog.querySelector('[value="confirm"]');
  const selected = new Set(getSelectedAgentIds());
  const members = chatMemberEntries();
  // 对话框中的复选框只编辑待确认名单，取消或 Esc 不会改动实际收件人。
  for (const member of members.filter(canSendToAgent)) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = member.id;
    box.checked = selected.has(member.id);
    label.append(box, chatMemberAvatar(member), chatMemberName(member, members));
    choices.append(label);
  }
  const draft = () => Array.from(choices.querySelectorAll("input:checked"), box => box.value);
  const refresh = () => {
    const count = draft().length;
    confirm.disabled = !count;
    status.textContent = !choices.childElementCount ? "暂无可发送的会话"
      : count ? `已选 ${count} 个发送对象` : "请至少选择一个发送对象";
  };
  choices.addEventListener("change", refresh);
  dialog.querySelector('[value="cancel"]').addEventListener("click", () => dialog.close());
  confirm.addEventListener("click", () => {
    if (scope !== chatRecipientStorageKey() || !setAgentTargets(draft())) {
      status.textContent = "聊天室或会话已变化，请取消后重新选择。";
      return;
    }
    dialog.close();
    focusAfterChatMemberPick();
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  refresh();
  document.body.append(dialog);
  dialog.showModal();
}

// 老消息只有作者文本，不能用当前会话或前缀匹配来猜收件人。
function chatMessageRecipient(members, sessionId, author) {
  if (sessionId) return members.find(member => member.id === sessionId) || null;
  const label = String(author || "").trim();
  if (!label) return null;
  const matches = members.filter(member => !member.fusion && (
    label === member.display_name || label === member.name || label === member.id
    || (label === "coolzhu-model" && member.display_name?.endsWith("(coolzhu-model)"))
  ));
  return matches.length === 1 ? matches[0] : null;
}

function updateMessageRecipient(article, members, selected) {
  const portrait = article.querySelector(".portrait");
  if (!portrait) return;
  let button = portrait.closest(".message-recipient");
  const reply = article.dataset.messageRole === "assistant"
    && article.classList.contains("bot") && !article.classList.contains("tool");
  if (!reply) {
    if (button) button.replaceWith(portrait);
    return;
  }
  members ??= chatMemberEntries();
  selected ??= new Set(getSelectedAgentIds());
  const author = article.querySelector("strong")?.textContent || "";
  const member = chatMessageRecipient(members, article.dataset.sessionId, author);
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "message-recipient";
    portrait.replaceWith(button);
    button.append(portrait);
    button.addEventListener("click", () => chooseChatMember(button.dataset.chatRecipient));
  }
  button.disabled = !canSendToAgent(member);
  const label = member ? chatMemberName(member, members) : author;
  button.title = button.disabled ? "无法确定可用会话，请在成员列表选择" : `发给 ${label}`;
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(!button.disabled && selected.has(member?.id)));
  if (member) {
    button.dataset.chatRecipient = member.id;
    const avatarPath = avatarForSession(sessionById(member.id) || member);
    const url = member.fusion ? "./assets/icons-wuxia/branch.svg" : avatarUrl(avatarPath);
    if (portrait.getAttribute("src") !== url) portrait.src = url;
    article.classList.add("has-session-avatar");
  } else {
    delete button.dataset.chatRecipient;
  }
}

function refreshMessageRecipients(members) {
  const selected = new Set(getSelectedAgentIds());
  chatMessageList()?.querySelectorAll('.message[data-message-role="assistant"]').forEach(article => {
    updateMessageRecipient(article, members, selected);
  });
}

function syncChatMemberSelection(selectedIds = getSelectedAgentIds()) {
  const selected = new Set(selectedIds);
  const members = chatMemberEntries();
  const names = selectedIds.map(id => {
    const member = members.find(item => item.id === id);
    return member ? chatMemberName(member, members) : id;
  });
  const current = document.querySelector('[data-role="chat-recipient-current"]');
  if (current) {
    const warning = document.querySelector('[data-role="agent-target-warning"]')?.dataset.requiresConfirmation === "true";
    const pending = activeChatAbortController || activeServerTurnId;
    const label = `${pending ? "下一条" : ""}${names.length > 1 ? `群发 ${names.length} 人` : "发给"}`;
    const summary = warning ? "请重新确认名单" : names.join("、") || "选择会话";
    current.querySelector('[data-role="chat-recipient-label"]').textContent = label;
    const recipients = current.querySelector('[data-role="chat-recipient-names"]');
    recipients.textContent = !warning && names.length > 1 ? names[0] : summary;
    recipients.title = summary;
    current.classList.toggle("needs-confirmation", warning);
    current.disabled = !activeChatRoomId;
    current.title = current.disabled ? "请先新建或选择聊天室" : `${label} ${summary} · 点击选择发送对象`;
    current.setAttribute("aria-label", current.title);
    renderComposerDelivery();
  }
  document.querySelectorAll("[data-chat-recipient]").forEach(button => {
    const checked = !button.disabled && selected.has(button.dataset.chatRecipient);
    button.setAttribute("aria-pressed", String(checked));
    const marker = button.querySelector(".chat-member-mark");
    if (marker && !button.disabled) marker.textContent = checked ? "✓ 已选" : "";
  });
}

function renderChatRoster() {
  const strip = document.querySelector('[data-role="chat-roster"]');
  if (!strip) {
    return;
  }
  const members = chatMemberEntries();
  const shortcuts = document.querySelector('[data-role="chat-member-shortcuts"]');
  shortcuts?.replaceChildren();
  const count = document.querySelector('[data-role="chat-members-count"]');
  if (count) count.textContent = String(members.length);
  updateChatRightRailBadge("chat-right-roster-count", members.length);
  strip.replaceChildren();
  refreshMessageRecipients(members);
  if (!members.length) {
    const empty = document.createElement("div");
    empty.className = "chat-roster-empty";
    const icon = document.createElement("img");
    icon.src = "./assets/icons-wuxia/branch.svg";
    icon.alt = "";
    icon.setAttribute("aria-hidden", "true");
    const copy = document.createElement("span");
    copy.className = "chat-roster-empty-copy";
    const title = document.createElement("strong");
    title.textContent = "暂无可发送的会话";
    const hint = document.createElement("small");
    hint.textContent = "请先在模型设置中创建或启用会话。";
    copy.append(title, hint);
    empty.append(icon, copy);
    strip.append(empty);
    renderChatRightRailStatus();
    return;
  }
  members.forEach((member) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chat-roster-chip chip-channel";
    chip.dataset.sessionId = member.id;
    chip.dataset.chatRecipient = member.id;
    chip.disabled = !activeChatRoomId || !canSendToAgent(member);
    const displayName = chatMemberName(member, members);
    const detail = member.fusion ? "协作团队" : [member.provider, member.model].filter(Boolean).join(" · ");
    const action = !activeChatRoomId ? "请先选择聊天室" : chip.disabled ? (member.enabled ? "暂不可选" : "未启用") : "选为发送对象";
    chip.title = [displayName, detail, action].filter(Boolean).join(" · ");
    chip.setAttribute("aria-label", `${displayName}，${action}`);
    const session = sessionById(member.id) || member;
    const avatarPath = avatarForSession(session);
    if (avatarPath) {
      chip.style.setProperty("--channel-theme", avatarThemeForPath(avatarPath));
    }
    chip.append(chatMemberAvatar(member));
    const label = document.createElement("span");
    label.className = "chat-roster-label";
    const name = document.createElement("b");
    name.textContent = displayName;
    const model = document.createElement("small");
    model.textContent = detail || "会话";
    label.append(name, model);
    const marker = document.createElement("span");
    marker.className = "chat-member-mark";
    marker.setAttribute("aria-hidden", "true");
    if (chip.disabled) marker.textContent = action;
    chip.append(label, marker);
    chip.addEventListener("click", () => chooseChatMember(member.id));
    strip.append(chip);
    if (canSendToAgent(member) && shortcuts) {
      const quick = chip.cloneNode(false);
      quick.className = "chat-member-quick";
      quick.append(chatMemberAvatar(member), name.cloneNode(true));
      quick.addEventListener("click", () => chooseChatMember(member.id));
      shortcuts.append(quick);
    }
  });
  syncChatMemberSelection();
  renderChatRightRailStatus();
}

function renderHandoffList(handoffs = []) {
  const list = document.querySelector('[data-role="handoff-list"]');
  const status = document.querySelector('[data-role="handoff-status"]');
  updateChatRightRailBadge("chat-right-handoff-count", handoffs.length);
  if (status) {
    status.textContent = `${handoffs.length} 条`;
  }
  taskRenderHandoffSummary(handoffs);
  if (!list) {
    renderChatRightRailStatus();
    return;
  }
  list.replaceChildren();
  if (!handoffs.length) {
    const empty = document.createElement("div");
    empty.className = "handoff-empty";
    const icon = document.createElement("img");
    icon.src = "./assets/icons-wuxia/tasks.svg";
    icon.alt = "";
    icon.setAttribute("aria-hidden", "true");
    const copy = document.createElement("span");
    copy.className = "handoff-empty-copy";
    const title = document.createElement("strong");
    title.textContent = "暂无任务链";
    const hint = document.createElement("small");
    hint.textContent = "任务转交记录会显示在这里";
    copy.append(title, hint);
    empty.append(icon, copy);
    list.append(empty);
    renderChatRightRailStatus();
    return;
  }
  handoffs.forEach((handoff) => {
    const item = document.createElement("article");
    item.className = `handoff-item is-${handoff.status || "unknown"}`;
    const title = document.createElement("strong");
    title.textContent = `从 ${agentLabel(handoff.from_agent_id)} 到 ${agentLabel(handoff.to_agent_id)}`;
    const meta = document.createElement("small");
    const handoffStatusLabel = {
      queued: "排队中",
      running: "执行中",
      succeeded: "已完成",
      completed: "已完成",
      failed: "失败",
      rejected: "已拒绝",
    }[String(handoff.status || "").toLowerCase()] || "处理中";
    meta.textContent = `${handoffStatusLabel} / 深度 ${handoff.depth ?? 0}`;
    const text = document.createElement("p");
    text.textContent = handoff.intent || "";
    item.append(title, meta, text);
    if (handoff.rejected_reason) {
      const reason = document.createElement("em");
      reason.textContent = handoff.rejected_reason;
      item.append(reason);
    }
    list.append(item);
  });
  renderChatRightRailStatus();
}

function toggleHandoffDrawer() {
  handoffDrawerOpen = !handoffDrawerOpen;
  if (handoffDrawerOpen) {
    setChatRightRailTab("tasks");
    refreshChatCollaboration(activeChatRoomId);
  }
}

function handoffContext() {
  const project = projectRequestScope();
  const room = activeChatRoomId, session = activeSessionId, serial = chatRoomSwitchSerial;
  const ids = Array.from(selectedMessageIds);
  const current = () => room === activeChatRoomId && session === activeSessionId
    && serial === chatRoomSwitchSerial && projectRequestScopeCurrent(project);
  const sameSelection = () => ids.length === selectedMessageIds.size && ids.every(id => selectedMessageIds.has(id));
  return { current, sameSelection };
}

async function manualHandoffSelectedMessages() {
  if (!activeChatRoomId || !activeSessionId) {
    composerNotice("请先选择聊天室和会话，再转交任务。", true);
    return;
  }
  const context = handoffContext();
  if (chatRoster.room_id !== activeChatRoomId || !chatRoster.members?.length) {
    await refreshChatCollaboration(activeChatRoomId);
  }
  if (!context.current() || document.querySelector("dialog[open]")) return;
  if (!context.sameSelection()) {
    composerNotice("消息选择已变化，请重新确认要转交的内容。", true);
    return;
  }
  const members = availableHandoffTargets();
  if (!members.length) {
    composerNotice("没有可转交的目标 Agent，请在成员列表中检查会话状态。", true);
    return;
  }
  openManualHandoffModal(members);
}

function availableHandoffTargets() {
  return (Array.isArray(chatRoster.members) ? chatRoster.members : [])
    .filter((member) => member?.available && member.session_id)
    .filter(member => member.session_id !== activeSessionId);
}

function preferredHandoffTarget() {
  const available = availableHandoffTargets();
  const selectedTargetIds = new Set(getSelectedAgentIds().map(String));
  return available.find((member) => selectedTargetIds.has(String(member.session_id)))
    || available[0]
    || null;
}

function openManualHandoffModal(members) {
  const available = (Array.isArray(members) ? members : [])
    .filter((member) => member?.available && member.session_id);
  if (!available.length) {
    addMessage({ author: "任务链", text: "没有可转交的目标 Agent", kind: "thought", icon: "error-log" });
    return null;
  }
  const previousModal = document.querySelector(".task-chain-modal");
  if (previousModal) {
    closeTaskChainModal(previousModal);
  }
  if (document.activeElement instanceof HTMLElement) {
    taskChainReturnFocus = document.activeElement;
  }
  const selectedCount = selectedMessageIds.size;
  const defaultIntent = selectedCount
    ? `请接手这 ${selectedCount} 条已选历史并继续处理。`
    : "请接手当前任务并继续处理。";
  const defaultTarget = preferredHandoffTarget();
  const options = available.map((member) => {
    const name = member.display_name || member.name || member.session_id;
    const detail = [member.provider, member.model].filter(Boolean).join(" / ");
    const label = detail ? `${name} · ${detail}` : name;
    return `<option value="${escapeHtml(member.session_id)}">${escapeHtml(label)}</option>`;
  }).join("");
  const template = document.createElement("template");
  template.innerHTML = `
    <dialog class="task-chain-modal handoff-modal" role="dialog" aria-modal="true" aria-label="转交当前任务" aria-describedby="handoff-selected-count">
    <div class="task-chain-dialog handoff-dialog">
      <header>
        <div class="handoff-dialog-title">
          <img class="handoff-dialog-icon" src="./assets/icons-wuxia/send.svg" alt="" aria-hidden="true" />
          <div>
            <strong>转交任务</strong>
            <span>保留当前草稿和聊天发送对象</span>
          </div>
        </div>
        <button type="button" data-handoff-close aria-label="关闭转交表单" title="关闭转交表单"><img class="wuxia-icon-only" src="./assets/icons-wuxia/stop.svg" alt="" aria-hidden="true" /></button>
      </header>
      <form class="handoff-form" data-role="handoff-form" novalidate>
        <label for="handoff-target-select">目标 Agent
          <select id="handoff-target-select" data-role="handoff-target" aria-label="目标 Agent">${options}</select>
        </label>
        <label for="handoff-intent-input">任务意图
          <textarea id="handoff-intent-input" data-role="handoff-intent" rows="4" aria-label="任务意图">${escapeHtml(defaultIntent)}</textarea>
        </label>
        <p class="handoff-selected-count" id="handoff-selected-count" data-role="handoff-selected-count">已选消息：${selectedCount} 条 · ${selectedCount ? "转交时附带这些消息" : "转交时附带最近一条助手消息"}</p>
        <p class="handoff-form-status" data-role="handoff-form-status" role="status" aria-live="polite" tabindex="-1"></p>
        <div class="handoff-form-actions">
          <button type="button" data-handoff-cancel>取消</button>
          <button type="submit" data-handoff-confirm><img src="./assets/icons-wuxia/send.svg" alt="" aria-hidden="true" />确认转交</button>
        </div>
      </form>
    </div>
    </dialog>
  `;
  const modal = template.content.firstElementChild;
  modal.handoffContext = handoffContext();
  const targetSelect = modal.querySelector('[data-role="handoff-target"]');
  if (targetSelect) {
    targetSelect.value = String(defaultTarget?.session_id || available[0].session_id);
  }
  modal.addEventListener("input", () => {
    if (!modal.handoffPending) modal.querySelector('[data-role="handoff-form-status"]').textContent = "";
  });
  const close = () => {
    if (!modal.handoffPending) closeTaskChainModal(modal);
  };
  modal.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  modal.addEventListener("click", (event) => {
    const element = event.target instanceof Element ? event.target : null;
    if (event.target === modal || element?.closest("[data-handoff-close], [data-handoff-cancel]")) {
      close();
    }
  });
  modal.querySelector('[data-role="handoff-form"]')?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitManualHandoffFromModal(modal, available);
  });
  document.body.append(modal);
  modal.showModal();
  window.requestAnimationFrame(() => targetSelect?.focus({ preventScroll: true }));
  return modal;
}

async function submitManualHandoffFromModal(modal, members) {
  if (!modal?.isConnected || modal.handoffPending) return;
  const context = modal.handoffContext;
  const targetSelect = modal?.querySelector('[data-role="handoff-target"]');
  const intentInput = modal?.querySelector('[data-role="handoff-intent"]');
  const status = modal?.querySelector('[data-role="handoff-form-status"]');
  const confirmButton = modal?.querySelector('[data-handoff-confirm]');
  const target = (Array.isArray(members) ? members : [])
    .find((member) => String(member.session_id) === String(targetSelect?.value || ""));
  const intent = intentInput?.value.trim() || "";
  if (!context.current() || !context.sameSelection()) {
    status.textContent = "会话或已选消息有变化。请关闭后重新选择，没有执行转交。";
    return;
  }
  if (!target || chatRoster.room_id !== activeChatRoomId
      || !availableHandoffTargets().some(member => member.session_id === target.session_id)) {
    if (status) status.textContent = "该目标已不可用，请重新选择接手会话。";
    targetSelect?.focus({ preventScroll: true });
    return;
  }
  if (!intent) {
    if (status) status.textContent = "请填写转交任务。";
    intentInput?.focus({ preventScroll: true });
    return;
  }
  const selectedCount = selectedMessageIds.size;
  const payload = {
    from_agent_id: activeSessionId,
    to: target.session_id,
    intent,
    attach: selectedCount ? "message_ids" : "last_assistant",
    attach_message_ids: Array.from(selectedMessageIds),
  };
  const button = actionButtons.get("chat-handoff-manual");
  modal.handoffPending = true;
  const controls = modal.querySelectorAll("select, textarea, [data-handoff-cancel], [data-handoff-close]");
  controls.forEach(control => { control.disabled = true; });
  status.textContent = "正在转交…";
  status.focus({preventScroll:true});
  setBusy(button, true, "转交中");
  setBusy(confirmButton, true, "转交中");
  try {
    const response = await requestJson(`/api/chat/rooms/${encodeURIComponent(activeChatRoomId)}/handoffs/manual`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!context.current() || !modal.isConnected) return;
    if (response.handoff?.rejected_reason) {
      status.textContent = `转交被拦截：${response.handoff.rejected_reason}`;
      return;
    }
    if (response.handoff?.status !== "delivered" || !response.inbound_message) {
      status.textContent = "未收到送达回执，请先核对任务链记录。";
      return;
    }
    if (response.inbound_message) upsertMessage(response.inbound_message);
    handoffDrawerOpen = true;
    setChatRightRailTab("tasks");
    if (context.sameSelection()) {
      selectedMessageIds.clear();
      updateReferenceSelection();
    }
    closeTaskChainModal(modal);
    if (selectedCount) document.querySelector('[data-role="message-input"]')?.focus({ preventScroll: true });
    composerNotice(`已转交给 ${target.display_name || target.name || target.session_id}`);
  } catch (error) {
    if (context.current() && modal.isConnected) status.textContent = `转交失败：${error.message}`;
    return;
  } finally {
    modal.handoffPending = false;
    controls.forEach(control => { control.disabled = false; });
    setBusy(button, false);
    setBusy(confirmButton, false);
    if (modal.isConnected && context.current()) targetSelect?.focus({preventScroll:true});
  }
  await refreshChatCollaboration(activeChatRoomId);
}

function agentLabel(agentId) {
  const session = sessionRegistry.sessions?.find((item) => item.id === agentId);
  if (session) {
    return session.name || session.display_name || agentId;
  }
  const agent = agentRegistry.agents?.find((item) => item.id === agentId);
  return agent?.name || agentId;
}

async function loadOlderMessages() {
  if (!messagePaging.hasMore || !messagePaging.nextBefore || !messagePaging.roomId) {
    return;
  }
  const button = actionButtons.get("message-load-older");
  setBusy(button, true, "加载中");
  try {
    await loadChatRoomMessages(messagePaging.roomId, {
      before: messagePaging.nextBefore,
      appendOlder: true,
    });
  } catch (error) {
    addMessage({
      author: "会话管理",
      text: `加载历史失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
    updateLoadOlderButton();
  }
}

function updateLoadOlderButton() {
  const button = actionButtons.get("message-load-older");
  if (!button) {
    return;
  }
  button.disabled = !messagePaging.hasMore;
  button.classList.toggle("is-disabled", !messagePaging.hasMore);
  setWuxiaIconOnly(button, "chevron", messagePaging.hasMore ? "加载更早消息" : "无更早消息");
}

function onComposerFilesSelected(event) {
  const draft = filePickerDraft || activeComposerDraft;
  filePickerDraft = null;
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  if (!draft || composerDrafts.get(draft.key) !== draft) return;
  files.forEach(file => draft.attachments.push(attachmentFromFile(file, "local-file")));
  draft.missing = Math.max(0, draft.missing - files.length);
  rememberAttachmentCount(draft);
  if (draft === activeComposerDraft) renderComposerAttachments();
}

function onComposerPaste(event) {
  const items = Array.from(event.clipboardData?.items || []);
  const images = items
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (!images.length) {
    return;
  }
  event.preventDefault();
  if (!activeComposerDraft) return;
  images.forEach((file, index) => {
    pendingFileAttachments.push(attachmentFromFile(file, "pasted-image", pastedImageName(file, index)));
  });
  activeComposerDraft.missing = Math.max(0, activeComposerDraft.missing - images.length);
  renderComposerAttachments();
}

function attachmentFromFile(file, source, fallbackName = "附件") {
  const name = file.name || fallbackName;
  const url = URL.createObjectURL(file);
  return {
    id: `local-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    kind: attachmentKindForFile(file),
    name,
    url,
    mime_type: file.type || mimeForExtension(name),
    size: file.size,
    last_modified: file.lastModified || null,
    file,
    source,
    local_object_url: true,
  };
}

function pastedImageName(file, index) {
  const mimeExt = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/bmp": "bmp",
  }[file.type] || "png";
  return `pasted-image-${Date.now()}-${index + 1}.${mimeExt}`;
}

function onComposerAttachmentClick(event) {
  if (event.target.closest("[data-dismiss-missing]") && activeComposerDraft) {
    activeComposerDraft.missing = 0;
    renderComposerAttachments();
    return;
  }
  const removeButton = event.target.closest("[data-remove-attachment]");
  if (!removeButton) {
    return;
  }
  const id = removeButton.dataset.removeAttachment;
  const index = pendingFileAttachments.findIndex((attachment) => attachment.id === id);
  if (index === -1) {
    return;
  }
  if (pendingFileAttachments[index].local_object_url) {
    URL.revokeObjectURL(pendingFileAttachments[index].url);
  }
  pendingFileAttachments.splice(index, 1);
  renderComposerAttachments();
}

function renderComposerAttachments() {
  const host = document.querySelector('[data-role="composer-attachments"]');
  if (!host) {
    return;
  }
  host.replaceChildren();
  if (!activeComposerDraft?.missing) clearComposerNotice("missing");
  if (activeComposerDraft) rememberAttachmentCount(activeComposerDraft);
  if (activeComposerDraft?.missing) {
    const notice = document.createElement("span");
    notice.className = "composer-missing-files";
    notice.textContent = `${activeComposerDraft.missing} 个附件需重新选择`;
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.dataset.dismissMissing = "true";
    dismiss.textContent = "放弃这些附件";
    notice.append(dismiss);
    host.append(notice);
  }
  pendingFileAttachments.forEach((attachment) => {
    const chip = document.createElement("span");
    chip.className = "composer-attachment-chip";
    chip.title = `${attachment.name} (${formatFileSize(attachment.size)})`;
    const kind = attachmentKindForAttachment(attachment);
    const icon = document.createElement("img");
    icon.className = "composer-attachment-kind-icon";
    icon.alt = "";
    icon.src = attachmentIconForKind(kind);

    const name = document.createElement("span");
    name.className = "composer-attachment-name";
    name.textContent = attachment.name;

    const meta = document.createElement("span");
    meta.className = "composer-attachment-meta";
    meta.textContent = formatFileSize(attachment.size);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "composer-attachment-remove";
    remove.dataset.removeAttachment = attachment.id;
    setWuxiaIconOnly(remove, "stop", `移除附件 ${attachment.name}`);

    chip.append(icon, name, meta, remove);
    host.append(chip);
  });
  host.hidden = !host.childElementCount;
  renderComposerDelivery();
}

function renderComposerDelivery() {
  const node = document.querySelector('[data-role="composer-delivery"]');
  if (!node) return;
  const count = pendingFileAttachments.length;
  const room = chatRoomRegistry.rooms.find(item => item.id === activeChatRoomId);
  const recipients = document.querySelector('[data-role="chat-recipient-names"]');
  const names = recipients?.title || recipients?.textContent || "请选择发送对象";
  const pending = pendingComposerSubmission;
  const outgoing = pending?.draft === activeComposerDraft
    ? pending.attachments.filter(item => pendingFileAttachments.includes(item)).length : 0;
  const destination = outgoing
    ? `正在发给 ${pending.targetLabel} · ${outgoing} 个附件`
      + (count > outgoing ? ` ｜ 下一条发给 ${names} · ${count - outgoing} 个附件` : "")
    : `${names} · ${count} 个附件`;
  node.hidden = !count;
  node.textContent = count ? `${room?.name || activeChatRoomId || "未选择聊天室"} · ${destination}` : "";
  node.title = node.textContent;
}

function rememberAttachmentCount(draft) {
  // 刷新页面后只能提示重新选择，不持久化文件内容、文件名或对象 URL。
  try {
    const key = `${draft.key}.attachment-count`;
    const count = draft.attachments.length + draft.missing;
    if (count) sessionStorage.setItem(key, String(count));
    else sessionStorage.removeItem(key);
  } catch { /* 禁用存储时仍支持页面内切换 */ }
}

function releaseAttachments(draft, sent) {
  const ids = new Set(sent.map(item => item.id));
  for (let i = draft.attachments.length - 1; i >= 0; i--) {
    const item = draft.attachments[i];
    if (!ids.has(item.id)) continue;
    if (item.local_object_url) URL.revokeObjectURL(item.url);
    draft.attachments.splice(i, 1);
  }
  rememberAttachmentCount(draft);
}

function onComposerReferenceClick(event) {
  const button = event.target.closest("button");
  if (!button || !selectedMessageIds.size) return;
  if (button.hasAttribute("data-reference-handoff")) {
    void manualHandoffSelectedMessages();
    return;
  }
  if (button.hasAttribute("data-reference-clear")) {
    selectedMessageIds.clear();
    updateReferenceSelection();
  } else if (!button.hasAttribute("data-reference-reply")) {
    return;
  }
  // 引用与发送分开。保留草稿、附件、插入点和当前收件人。
  document.querySelector('[data-role="message-input"]')?.focus({ preventScroll: true });
}

function updateReferenceSelection() {
  setText("chat.selected", `${selectedMessageIds.size} 条已选历史`);
  for (const article of document.querySelectorAll('.message.is-selected, .message:has([data-message-select][aria-pressed="true"])')) {
    const selected = selectedMessageIds.has(article.dataset.messageId);
    article.classList.toggle("is-selected", selected);
    article.querySelector("[data-message-select]")?.setAttribute("aria-pressed", String(selected));
  }
  renderComposerReferences();
}

function renderComposerReferences() {
  const host = document.querySelector('[data-role="composer-references"]');
  if (!host) return;
  const count = selectedMessageIds.size;
  host.hidden = !count;
  if (!count) {
    host.replaceChildren();
    return;
  }
  // 只更新文案，后台同步记录或加载上一页时保留按钮焦点。
  if (!host.childElementCount) {
    host.innerHTML = `
      <span class="composer-reference-count" role="status"></span>
      <span class="composer-reference-preview"></span>
      <button type="button" data-reference-reply title="在输入框中回复，下一条消息将引用所选内容">引用回复</button>
      <button type="button" data-reference-handoff aria-haspopup="dialog" title="选择接手任务的会话，确认后才会转交">转交</button>
      <button type="button" data-reference-clear title="取消选择，保留草稿和附件">取消选择</button>`;
  }
  const preview = Array.from(selectedMessageIds).slice(0, 3).map(id => {
    const node = document.querySelector(`.message[data-message-id="${CSS.escape(id)}"]`);
    const author = node?.querySelector("strong")?.textContent?.trim() || "消息";
    const text = node?.querySelector('[data-role="message-content"]')?.textContent?.trim() || "附件";
    return `${author}　${text.slice(0, 64)}${text.length > 64 ? "…" : ""}`;
  });
  const summary = host.querySelector(".composer-reference-count");
  const details = host.querySelector(".composer-reference-preview");
  const label = `已选 ${count} 条`;
  if (summary.textContent !== label) summary.textContent = label;
  details.textContent = preview.join("　·　");
  details.title = summary.title = preview.join("\n") + (count > 3 ? `\n另有 ${count - 3} 条` : "");
}

function composerAttachmentForPayload(attachment) {
  const { id, file, source, local_object_url, size, last_modified, ...payload } = attachment;
  return { ...payload };
}

async function uploadComposerAttachments(submission, signal) {
  const uploaded = [];
  for (const attachment of submission.attachments) {
    assertComposerSubmissionCurrent(submission, signal);
    if (!attachment.local_object_url) {
      uploaded.push(composerAttachmentForPayload(attachment));
      continue;
    }
    if (!attachment.file) throw new Error(`请重新选择「${attachment.name}」`);
    const formData = new FormData();
    formData.append("file", attachment.file, attachment.name);
    formData.append("name", attachment.name);
    formData.append("kind", attachment.kind);
    if (attachment.mime_type) {
      formData.append("mime_type", attachment.mime_type);
    }
    formData.append("room_id", submission.roomId);
    formData.append("source", attachment.source || "local-file");
    let result;
    try {
      result = await requestJson("/api/attachments/upload", { method: "POST", body: formData, signal });
    } catch (error) {
      if (signal.aborted) throw new DOMException("附件上传已停止", "AbortError");
      throw new Error(`「${attachment.name}」上传失败。${error.message} 如文件已移动，请重新选择。`);
    }
    if (!result.attachment?.url) {
      throw new Error("附件上传返回异常");
    }
    uploaded.push(result.attachment);
  }
  return uploaded;
}

function composerDraftKey(roomId = activeChatRoomId) {
  return `${composerDraftPrefix}${activeWorkspaceKey}.${roomId || "default"}`;
}

function composerDraftWorkspaceKey(workspace) {
  const raw = String(workspace || "default").trim() || "default";
  try {
    return encodeURIComponent(raw) || "default";
  } catch {
    return "default";
  }
}

function persistComposerText(draft) {
  try {
    if (draft.text) localStorage.setItem(draft.key, draft.text);
    else localStorage.removeItem(draft.key);
  } catch (error) {
    console.warn("草稿保存失败:", error);
  }
}

function resizeComposerInput(input) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + 2}px`;
}

function saveComposerDraft() {
  const input = document.querySelector('[data-role="message-input"]');
  const draft = activeComposerDraft;
  if (!input || !draft) return;
  if (draft.text !== input.value) {
    draft.text = input.value;
    draft.version++;
    persistComposerText(draft);
  }
  resizeComposerInput(input);
}

function syncComposerRoomControls() {
  const ready = Boolean(activeChatRoomId && activeComposerDraft?.roomId === activeChatRoomId);
  const blocked = !ready || Boolean(window.CoolzhuChatExperience?.changingEnvironment);
  const hint = "请先新建或选择聊天室";
  const send = actionButtons.get("send-message");
  if (send) send.disabled = blocked || send.getAttribute("aria-busy") === "true";
  const attach = actionButtons.get("composer-attach");
  if (attach) {
    attach.disabled = blocked;
    attach.title = ready ? "选择附件" : hint;
  }
  const dictate = actionButtons.get("stt-dictate");
  if (dictate && !isDictating && !dictationTarget && !sttSessionId) {
    dictate.disabled = blocked || Boolean(dictate.dataset.unavailable);
    dictate.title = !ready ? hint : dictate.dataset.unavailable || "开始听写，识别后插入光标处";
  }
  const overview = document.querySelector('[data-role="overview-agent-trigger"]');
  if (overview) overview.disabled = blocked;
  const more = document.querySelector('[data-role="chat-members-more"]');
  if (more) more.disabled = blocked;
}

function parkComposerDraft() {
  const input = document.querySelector('[data-role="message-input"]');
  if (input) input.readOnly = true;
  if (input && activeComposerDraft) {
    saveComposerDraft();
    activeComposerDraft.cursor = input.selectionEnd;
    input.value = "";
    resizeComposerInput(input);
  }
  activeComposerDraft = null;
  pendingFileAttachments = [];
  syncComposerRoomControls();
  composerComposing = false;
  selectedMessageIds.clear();
  updateReferenceSelection();
  closeSlashPopover();
  composerNotice("");
  restoreChatView();
  renderComposerAttachments();
}

function readComposerDraft(roomId) {
  const key = composerDraftKey(roomId);
  const cached = composerDrafts.get(key);
  if (cached) return cached;
  let text = "", missing = 0;
  try { text = localStorage.getItem(key) || ""; } catch { /* 页面内草稿仍可用 */ }
  try { missing = Number(sessionStorage.getItem(`${key}.attachment-count`)) || 0; } catch {}
  return { key, roomId, text, cursor: text.length, attachments: [], missing, version: 0 };
}

function restoreComposerDraft(roomId = activeChatRoomId) {
  const input = document.querySelector('[data-role="message-input"]');
  if (!input || roomId !== activeChatRoomId) return;
  if (!roomId) {
    if (activeComposerDraft) parkComposerDraft();
    input.readOnly = true;
    input.placeholder = "请先选择聊天室";
    syncComposerRoomControls();
    return;
  }
  const key = composerDraftKey(roomId);
  if (activeComposerDraft?.key === key) return;
  if (activeComposerDraft) parkComposerDraft();
  const draft = readComposerDraft(roomId);
  composerDrafts.set(key, draft);
  activeComposerDraft = draft;
  pendingFileAttachments = draft.attachments;
  input.readOnly = false;
  input.placeholder = "输入消息，/ 查看命令";
  input.value = draft.text;
  input.setSelectionRange(draft.cursor, draft.cursor);
  resizeComposerInput(input);
  syncComposerRoomControls();
  renderComposerAttachments();
}

function clearComposerDraft(roomId = activeChatRoomId) {
  const key = composerDraftKey(roomId);
  const draft = composerDrafts.get(key);
  if (draft) {
    if (draft === activeComposerDraft) parkComposerDraft();
    draft.missing = 0;
    releaseAttachments(draft, draft.attachments);
    composerDrafts.delete(key);
  }
  try {
    localStorage.removeItem(key);
    sessionStorage.removeItem(`${key}.attachment-count`);
  } catch (error) {
    console.warn("草稿清理失败:", error);
  }
}

function attachmentKindForFile(file) {
  const kind = attachmentKindForAttachment({
    kind: "file",
    mime_type: file.type,
    url: file.name,
  });
  return kind || "file";
}

function formatFileSize(size) {
  if (!Number.isFinite(size)) {
    return "";
  }
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function resetRoomSearch() {
  chatRoomSearchQuery = "";
  const input = document.querySelector('[data-role="chat-room-search"]');
  if (input) input.value = "";
}

async function enterChatRoom(action) {
  const experience = window.CoolzhuChatExperience;
  if (await experience.changeEnvironment(action)) {
    experience.closePopup();
    document.querySelector('[data-role="message-input"]')?.focus({preventScroll:true});
  }
}

async function createChatRoom() {
  const scope = projectRequestScope();
  const button = actionButtons.get("chat-room-new");
  setBusy(button, true, "新建中");
  try {
    const result = await requestJson("/api/chat/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "" }),
    });
    if (!projectRequestScopeCurrent(scope) || !result?.room?.id) return false;
    chatRoomSwitchSerial++;
    resetRoomSearch();
    chatRoomRegistry.rooms = [...chatRoomRegistry.rooms.filter(item => item.id !== result.room.id), result.room];
    await showActiveChatRoom(result.room, "聊天室已新建");
    return projectRequestScopeCurrent(scope) && activeChatRoomId === result.room.id;
  } catch (error) {
    if (projectRequestScopeCurrent(scope)) window.CoolzhuChatExperience.report(`新建聊天室失败：${error.message}`);
    return false;
  } finally {
    setBusy(button, false);
  }
}

function selectedChatRoom() {
  return chatRoomRegistry.rooms.find((room) => room.id === activeChatRoomId)
    ?? chatRoomRegistry.rooms[0]
    ?? null;
}

function initChatRoomManager() {
  const dialog = document.querySelector('[data-role="chat-room-manager"]');
  const list = document.querySelector('[data-role="chat-room-list"]');
  if (!list || !dialog) return;
  const input = dialog.querySelector('input[name="name"]');
  const status = dialog.querySelector('[role="alert"]');
  const cancel = dialog.querySelector('[data-role="room-manager-cancel"]');
  const rename = actionButtons.get("chat-room-rename");
  const remove = actionButtons.get("chat-room-delete");
  let target = null;
  let busy = false;
  const report = message => {
    status.textContent = message;
    status.hidden = !message;
  };
  const updateControls = (validate = false) => {
    const name = input.value.trim();
    const tooLong = Array.from(name).length > 32;
    if (validate) report(tooLong ? "名称不能超过 32 个字。" : "");
    rename.disabled = busy || !name || tooLong || name === target?.name;
    cancel.disabled = remove.disabled = input.disabled = busy;
  };
  list.addEventListener("click", event => {
    const button = event.target.closest("[data-manage-room]");
    if (!button || busy || dialog.open || window.CoolzhuChatExperience.changingEnvironment) return;
    const room = chatRoomRegistry.rooms.find(item => item.id === button.dataset.manageRoom);
    if (!room) return;
    target = { id:room.id, name:room.name, scope:projectRequestScope() };
    dialog.querySelector("h2").textContent = `管理「${room.name}」`;
    dialog.querySelector("#room-manager-hint").textContent = room.id === activeChatRoomId
      ? "当前正在使用这个聊天室。" : "管理其他聊天室时，当前聊天和草稿会保留。";
    input.value = room.name;
    report("");
    updateControls();
    dialog.showModal();
    input.select();
  });
  const run = async deleting => {
    if (busy || !target || !dialog.open || (!deleting && rename.disabled)) return;
    const {id, name, scope} = target;
    const active = id === activeChatRoomId;
    const value = input.value.trim();
    busy = true;
    report("");
    updateControls();
    let done = false;
    try {
      await window.CoolzhuChatExperience.changeEnvironment(async () => {
        if (!projectRequestScopeCurrent(scope) || !chatRoomRegistry.rooms.some(room => room.id === id && room.name === name)) {
          report("聊天室已变化，请关闭后重新选择。");
          return;
        }
        done = deleting ? await deleteSelectedChatRoom(id, report) : await renameSelectedChatRoom(id, value);
      });
    } catch (error) {
      report(error.message);
    } finally {
      busy = false;
      updateControls();
    }
    if (done) {
      dialog.close();
      if (deleting && active) {
        window.CoolzhuChatExperience.closePopup();
        const focus = activeChatRoomId ? '[data-role="message-input"]' : '[data-start="room"] .chat-start-actions button';
        document.querySelector(focus)?.focus({preventScroll:true});
      }
    } else if (dialog.open) {
      (deleting ? cancel : input).focus();
    }
  };
  input.addEventListener("input", () => updateControls(true));
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    const origin = [...list.querySelectorAll("[data-manage-room]")].find(item => item.dataset.manageRoom === target?.id);
    target = null;
    if (list.closest(".environment-popover")) (origin || document.querySelector('[data-role="chat-room-search"]'))?.focus();
  });
  dialog.querySelector("form").addEventListener("submit", event => {
    event.preventDefault();
    void run(false);
  });
  remove.addEventListener("click", () => void run(true));
}

async function renameSelectedChatRoom(id, name) {
  const room = chatRoomRegistry.rooms.find(item => item.id === id);
  if (!room || !name || name === room.name || Array.from(name).length > 32) return false;
  const scope = projectRequestScope();
  const button = actionButtons.get("chat-room-rename");
  setBusy(button, true, "重命名中");
  try {
    const result = await requestJson(`/api/chat/rooms/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!projectRequestScopeCurrent(scope) || result?.room?.id !== id) throw new Error("未能核对聊天室，请重新打开列表。");
    chatRoomSwitchSerial++;
    chatRoomRegistry.rooms = chatRoomRegistry.rooms.map(item => item.id === id ? { ...item, ...result.room } : item);
    if (chatRoomSearchQuery && !result.room.name.toLocaleLowerCase().includes(chatRoomSearchQuery)
        && !id.toLocaleLowerCase().includes(chatRoomSearchQuery)) resetRoomSearch();
    renderChatRoomList(chatRoomRegistry.rooms, activeChatRoomId);
    renderTaskScheduleRoomOptions();
    if (id === activeChatRoomId) {
      updateChatRoomTrigger(result.room.name);
      setText("chat.current", result.room.name);
      renderComposerDelivery();
    }
    return true;
  } finally {
    setBusy(button, false);
  }
}

function reviewedRoomDetails(impact, roomId) {
  const counts = ["affected_messages", "affected_todos", "affected_beads", "affected_attachments"];
  if (impact?.room_id !== roomId || !impact.room_name || !impact.clear_revision
      || counts.some(key => !Number.isSafeInteger(impact[key]) || impact[key] < 0)) {
    throw new Error("无法核对完整删除范围，请刷新后重试。");
  }
  return [
    `${impact.affected_messages} 条消息 · ${impact.affected_todos} 项本聊待办`,
    `${impact.affected_beads} 条衍生记忆`,
    `最多清理 ${impact.affected_attachments} 个不再被引用的附件`,
  ];
}

async function deleteSelectedChatRoom(roomId = activeChatRoomId, report = message => window.CoolzhuChatExperience.report(message)) {
  const room = chatRoomRegistry.rooms.find(item => item.id === roomId);
  if (!room) {
    return;
  }
  const button = actionButtons.get("chat-room-delete");
  const scope = projectRequestScope();
  const origin = activeChatRoomId;
  const draft = activeComposerDraft;
  if ((room.id === origin && draft?.roomId !== room.id) || activeChatAbortController) return;
  const current = () => projectRequestScopeCurrent(scope) && activeChatRoomId === origin && draft === activeComposerDraft;
  setBusy(button, true, "检查中");
  try {
    const impact = await requestJson(`/api/chat/rooms/${encodeURIComponent(room.id)}/impact`);
    if (!current()) return;
    const details = reviewedRoomDetails(impact, room.id);
    if (impact.room_name !== room.name) throw new Error("聊天室名称已变化，请刷新后重新核对。");
    const target = readComposerDraft(room.id);
    const {version, text} = target;
    const files = target.attachments.length + target.missing;
    if (text || files) details.push(`本机未发送的内容也将丢失 · ${text ? "有文字草稿" : "无文字草稿"} · ${files} 个待发附件`);
    const ok = await confirmConsoleAction(
      `删除整个聊天室「${impact.room_name}」？`,
      "将删除聊天室及下列内容，删除后无法恢复。只想隐藏旧消息时，请取消并选择「清屏」。",
      details, "永久删除聊天室", { destructive: true },
    );
    if (!ok || !current()) return;
    const latest = readComposerDraft(room.id);
    if (activeChatAbortController || version !== latest.version || latest.text !== text || files !== latest.attachments.length + latest.missing) {
      throw new Error("当前草稿或运行状态已变化，请重新核对。");
    }
    setBusy(button, true, "删除中");
    const result = await requestJson(`/api/chat/rooms/${encodeURIComponent(room.id)}?revision=${encodeURIComponent(impact.clear_revision)}`, { method: "DELETE" });
    if (!current()) return;
    if (!Array.isArray(result?.rooms?.rooms) || result.rooms.rooms.some(item => item.id === room.id)) {
      throw new Error("未能核对删除结果，请刷新聊天室列表。");
    }
    chatRoomSwitchSerial++;
    clearComposerDraft(room.id);
    chatRoomRegistry = result.rooms;
    if (room.id !== origin && chatRoomRegistry.rooms.some(item => item.id === origin)) {
      renderChatRoomList(chatRoomRegistry.rooms, origin);
      renderTaskScheduleRoomOptions();
      return true;
    }
    const active = chatRoomRegistry.rooms.find(item => item.id === chatRoomRegistry.active_room_id) ?? chatRoomRegistry.rooms[0];
    await showActiveChatRoom(active, `已删除「${room.name}」`);
    return true;
  } catch (error) {
    if (projectRequestScopeCurrent(scope)) report(`删除聊天室失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

async function deleteSelectedMessages() {
  if (!activeChatRoomId || selectedMessageIds.size === 0) {
    return;
  }
  const ids = Array.from(selectedMessageIds);
  const ok = window.confirm(`确认删除当前聊天室中选中的 ${ids.length} 条消息？\n\n由这些消息自动沉淀的记忆也会一并删除。`);
  if (!ok) {
    return;
  }
  const button = actionButtons.get("message-delete-selected");
  setBusy(button, true, "删除中");
  try {
    for (const messageId of ids) {
      await requestJson(
        `/api/chat/rooms/${encodeURIComponent(activeChatRoomId)}/messages/${encodeURIComponent(messageId)}`,
        { method: "DELETE" },
      );
    }
    selectedMessageIds.clear();
    updateReferenceSelection();
    await loadChatRoomMessages(activeChatRoomId);
    await refreshActiveBeads();
  } catch (error) {
    addMessage({ author: "聊天室", text: `删除消息失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

function renderSessionList(sessions, activeId) {
  const list = document.querySelector('[data-role="session-list"]');
  if (!list) {
    return;
  }
  list.replaceChildren();
  sessions.forEach((session) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "session-option";
    option.dataset.sessionId = session.id;
    const portrait = document.createElement("img");
    portrait.className = "brand-session-avatar";
    portrait.src = avatarUrl(avatarForSession(session));
    portrait.alt = "";
    const text = document.createElement("span");
    text.textContent = session.display_name;
    option.append(portrait, text);
    option.setAttribute("role", "option");
    option.tabIndex = 0;
    option.setAttribute("aria-selected", String(session.id === activeId));
    option.classList.toggle("is-active", session.id === activeId);
    list.append(option);
  });
}

function selectedSessionId() {
  const active = document.querySelector('[data-role="session-list"] .session-option.is-active');
  return activeSessionId || active?.dataset.sessionId;
}

const CUSTOM_PROVIDER_MODEL_FALLBACK = "custom-model";
const modelCapabilities = {
  loaded: false,
  entries: [],
  byProvider: new Map(),
  byKey: new Map(),
  byAlias: new Map(),
  providerLabels: new Map(),
  error: "",
};

const LEGACY_PROVIDER_MIGRATIONS = new Map([
  ["deepseek", "deepseek"],
  ["DeepSeek", "deepseek"],
  ["智谱 AI", "zhipuai"],
  ["智谱 AI (Z.AI)", "zhipuai"],
  ["智谱", "zhipuai"],
  ["Zhipu AI", "zhipuai"],
  ["OpenAI", "openai"],
  ["Anthropic", "clawapi"],
  ["ClawAPI", "clawapi"],
  ["Anthropic / ClawAPI", "clawapi"],
  ["xAI (Grok)", "xai"],
  ["xAI", "xai"],
  ["阿里百炼", "alibaba-bailian"],
  ["Alibaba DashScope", "alibaba-bailian"],
  ["火山方舟", "bytedance"],
  ["ByteDance Ark", "bytedance"],
  ["百度千帆", "baidu"],
  ["Baidu Qianfan", "baidu"],
  ["Ollama (本地)", "custom"],
  ["Custom", "custom"],
  ["Custom OpenAI-compatible", "custom"],
]);

const PROVIDER_DISPLAY_LABELS = Object.freeze({
  clawapi: "Anthropic / ClawAPI",
  openai: "OpenAI",
  xai: "xAI (Grok)",
  zhipuai: "智谱 AI",
  "alibaba-bailian": "阿里百炼",
  bytedance: "火山方舟",
  baidu: "百度千帆",
  deepseek: "DeepSeek",
  custom: "自定义 / OpenAI-compatible",
});

const MODEL_TYPE_MAP = Object.create(null);

function canonicalProviderId(provider) {
  const raw = String(provider || "").trim();
  if (!raw) return "deepseek";
  if (LEGACY_PROVIDER_MIGRATIONS.has(raw)) return LEGACY_PROVIDER_MIGRATIONS.get(raw);
  const compact = raw.toLowerCase().replace(/[\s_.()\-]/g, "");
  const compactMap = {
    deepseek: "deepseek",
    zhipuai: "zhipuai",
    zhipu: "zhipuai",
    zai: "zhipuai",
    bigmodel: "zhipuai",
    openai: "openai",
    anthropic: "clawapi",
    clawapi: "clawapi",
    claw: "clawapi",
    xai: "xai",
    grok: "xai",
    alibababailian: "alibaba-bailian",
    alibaba: "alibaba-bailian",
    aliyun: "alibaba-bailian",
    bailian: "alibaba-bailian",
    dashscope: "alibaba-bailian",
    bytedance: "bytedance",
    bytedanceark: "bytedance",
    ark: "bytedance",
    volcengine: "bytedance",
    doubao: "bytedance",
    baidu: "baidu",
    baiduqianfan: "baidu",
    qianfan: "baidu",
    wenxin: "baidu",
    custom: "custom",
    customopenai: "custom",
    customopenaicompatible: "custom",
    ollama: "custom",
  };
  return compactMap[compact] || raw;
}

function providerDisplayLabel(provider, fallback = "") {
  const id = canonicalProviderId(provider);
  return modelCapabilities.providerLabels.get(id)
    || fallback
    || PROVIDER_DISPLAY_LABELS[id]
    || id
    || "未知供应商";
}

function capabilityKey(provider, model) {
  return `${canonicalProviderId(provider)}::${String(model || "").trim().toLowerCase()}`;
}

function fallbackReasoningOption() {
  return {
    value: "auto",
    label: "供应商自动",
    effective: "auto",
    status: "default",
    reason: "",
    selectable: true,
    note: null,
  };
}

function normalizeModelCapability(entry) {
  const providerId = canonicalProviderId(entry?.provider_id || entry?.provider);
  const modelId = String(entry?.model_id || entry?.model || "").trim();
  const sourceReasoning = entry?.reasoning || {};
  const rawOptions = Array.isArray(sourceReasoning.options)
    ? sourceReasoning.options
    : (Array.isArray(entry?.reasoning_options) ? entry.reasoning_options : []);
  const options = rawOptions.map((item) => {
    if (typeof item === "string") {
      const value = item.trim().toLowerCase();
      return {
        value,
        label: value === "auto" ? "供应商自动" : reasoningLabel(value, value),
        effective: value,
        status: value === "auto" ? "default" : "exact",
        reason: "",
        selectable: true,
        note: null,
      };
    }
    return {
      value: String(item?.value || "auto").trim().toLowerCase(),
      label: String(item?.label || item?.value || "auto"),
      effective: String(item?.effective || item?.value || "auto").trim().toLowerCase(),
      status: String(item?.status || "exact").trim().toLowerCase(),
      reason: String(item?.reason || ""),
      selectable: item?.selectable !== false,
      note: item?.note || null,
    };
  }).filter((item) => item.value);
  if (!options.length) options.push(fallbackReasoningOption());
  const modelType = String(entry?.model_type || "text").trim().toLowerCase() || "text";
  const normalized = {
    ...entry,
    provider_id: providerId,
    provider_label: String(entry?.provider_label || entry?.provider || providerDisplayLabel(providerId)),
    model_id: modelId,
    model_label: String(entry?.model_label || modelId),
    aliases: Array.isArray(entry?.aliases)
      ? Array.from(new Set(entry.aliases.map((alias) => String(alias || "").trim()).filter(Boolean)))
      : [],
    model_type: modelType,
    deprecated: Boolean(entry?.deprecated || sourceReasoning.deprecated),
    reasoning: {
      options,
      default: String(sourceReasoning.default || entry?.reasoning_default || "auto").toLowerCase(),
      strategy: String(sourceReasoning.strategy || entry?.reasoning_strategy || "provider_default"),
      protocol: String(sourceReasoning.protocol || entry?.reasoning_protocol || "openai_chat_completions"),
      status: String(sourceReasoning.status || entry?.reasoning_status || "unknown"),
      note: String(sourceReasoning.note || entry?.reasoning_note || ""),
      deprecated: Boolean(sourceReasoning.deprecated || entry?.deprecated),
    },
  };
  if (modelId) MODEL_TYPE_MAP[modelId] = modelType;
  return normalized;
}

function modelCapabilityFor(provider, model) {
  const key = capabilityKey(provider, model);
  return modelCapabilities.byKey.get(key) || modelCapabilities.byAlias.get(key) || null;
}

function modelCapabilityFallback(provider, model) {
  const providerId = canonicalProviderId(provider);
  const modelId = String(model || "").trim();
  return {
    provider_id: providerId,
    provider_label: providerDisplayLabel(provider),
    model_id: modelId,
    model_label: modelId,
    model_type: "text",
    deprecated: false,
    reasoning: {
      options: [fallbackReasoningOption()],
      default: "auto",
      strategy: "provider_default",
      protocol: "openai_chat_completions",
      status: "unknown",
      note: "能力目录不可用，仅保留当前会话并使用供应商默认。",
      deprecated: false,
    },
  };
}

function renderProviderOptions(preferredProvider) {
  const select = document.querySelector('[data-role="session-provider"]');
  if (!select) return;
  const current = canonicalProviderId(preferredProvider || select.value || "deepseek");
  const providers = [];
  if (modelCapabilities.loaded) {
    modelCapabilities.entries.forEach((entry) => {
      if (entry.provider_id && !entry.deprecated && !providers.includes(entry.provider_id)) {
        providers.push(entry.provider_id);
      }
    });
  }
  if (!providers.length || !providers.includes(current)) providers.unshift(current);
  select.replaceChildren();
  providers.forEach((providerId) => {
    const option = document.createElement("option");
    option.value = providerId;
    option.textContent = providerDisplayLabel(providerId);
    option.selected = providerId === current;
    select.append(option);
  });
  if (providers.includes(current)) select.value = current;
}

async function loadModelCapabilities() {
  try {
    const payload = await requestJson("/api/models/capabilities");
    const entries = Array.isArray(payload) ? payload.map(normalizeModelCapability).filter((entry) => entry.model_id) : [];
    modelCapabilities.loaded = true;
    modelCapabilities.entries = entries;
    modelCapabilities.error = "";
    modelCapabilities.byProvider = new Map();
    modelCapabilities.byKey = new Map();
    modelCapabilities.byAlias = new Map();
    modelCapabilities.providerLabels = new Map();
    entries.forEach((entry) => {
      const list = modelCapabilities.byProvider.get(entry.provider_id) || [];
      list.push(entry);
      modelCapabilities.byProvider.set(entry.provider_id, list);
      modelCapabilities.byKey.set(capabilityKey(entry.provider_id, entry.model_id), entry);
      if (entry.provider_id && entry.provider_label) {
        modelCapabilities.providerLabels.set(entry.provider_id, entry.provider_label);
      }
    });
    entries.forEach((entry) => {
      (entry.aliases || []).forEach((alias) => {
        const key = capabilityKey(entry.provider_id, alias);
        if (!modelCapabilities.byKey.has(key)) modelCapabilities.byAlias.set(key, entry);
      });
    });
    renderProviderOptions(sessionProviderValue());
    updateModelOptions(undefined, { allowCurrent: false });
  } catch (error) {
    modelCapabilities.loaded = false;
    modelCapabilities.entries = [];
    modelCapabilities.byProvider = new Map();
    modelCapabilities.byKey = new Map();
    modelCapabilities.byAlias = new Map();
    modelCapabilities.providerLabels = new Map();
    modelCapabilities.error = error?.message || "能力目录加载失败";
    // 能力服务不可用时只保留当前表单值；setSessionForm 在会话加载后会再次收敛到持久化值。
    renderProviderOptions(sessionProviderValue());
    updateModelOptions(undefined, { allowCurrent: true });
  }
}

function isCustomProvider(provider) {
  return canonicalProviderId(provider) === "custom";
}

function sessionProviderValue() {
  return canonicalProviderId(document.querySelector('[data-role="session-provider"]')?.value || "deepseek");
}

function sessionModelValueFromForm() {
  const provider = sessionProviderValue();
  if (isCustomProvider(provider)) {
    const customModel = document.querySelector('[data-role="session-custom-model"]')?.value?.trim();
    return customModel || CUSTOM_PROVIDER_MODEL_FALLBACK;
  }
  return document.querySelector('[data-role="session-model"]')?.value?.trim() || "";
}

function updateCustomProviderFields() {
  const custom = isCustomProvider(sessionProviderValue());
  document.querySelectorAll(".custom-provider-field").forEach((field) => {
    field.hidden = !custom;
  });
  const modelSelectField = document.querySelector('[data-role="session-model-select-field"]');
  if (modelSelectField) modelSelectField.hidden = custom;
  const customModel = document.querySelector('[data-role="session-custom-model"]');
  const modelSelect = document.querySelector('[data-role="session-model"]');
  if (custom && customModel && !customModel.value.trim()) {
    const selected = modelSelect?.value?.trim();
    if (selected && selected !== CUSTOM_PROVIDER_MODEL_FALLBACK) customModel.value = selected;
  }
}

function modelEntriesForProvider(provider, currentModel, allowCurrent) {
  const providerId = canonicalProviderId(provider);
  const current = String(currentModel || "").trim();
  if (!modelCapabilities.loaded) return allowCurrent && current ? [modelCapabilityFallback(providerId, current)] : [];
  const entries = (modelCapabilities.byProvider.get(providerId) || []).filter((entry) => !entry.deprecated);
  if (allowCurrent && current && !entries.some((entry) => entry.model_id === current)) {
    const persisted = modelCapabilityFor(providerId, current);
    entries.push(persisted
      ? { ...persisted, model_id: current }
      : modelCapabilityFallback(providerId, current));
  }
  return entries;
}

function updateModelOptions(preferredModel, { allowCurrent = Boolean(preferredModel) } = {}) {
  const provider = sessionProviderValue();
  const modelSelect = document.querySelector('[data-role="session-model"]');
  if (!modelSelect) return;
  const current = String(preferredModel || (allowCurrent ? sessionModelValueFromForm() : "")).trim();
  const entries = modelEntriesForProvider(provider, current, allowCurrent);
  const models = entries.map((entry) => entry.model_id).filter(Boolean);
  modelSelect.replaceChildren();
  entries.forEach((entry) => {
    const option = document.createElement("option");
    option.value = entry.model_id;
    option.textContent = entry.model_label || entry.model_id;
    option.title = entry.deprecated ? "已废弃，仅为兼容已有会话" : "";
    option.selected = entry.model_id === current;
    modelSelect.append(option);
  });
  if (!modelSelect.value && models.length > 0) modelSelect.value = models[0];
  if (!models.length && current) {
    const option = document.createElement("option");
    option.value = current;
    option.textContent = current;
    option.selected = true;
    modelSelect.append(option);
  }
  if (isCustomProvider(provider)) {
    const customModel = document.querySelector('[data-role="session-custom-model"]');
    if (customModel && current && current !== CUSTOM_PROVIDER_MODEL_FALLBACK) customModel.value = current;
  }
  updateCustomProviderFields();
  renderModelTypeSelect();
  updateReasoningEffortOptions();
}

function mediaModelTypeFallback(model) {
  const lower = String(model || "").toLowerCase();
  if (lower.includes("video")) return "video";
  if (lower.includes("audio") || lower.includes("whisper") || lower.includes("speech")) return "audio";
  if (lower.includes("embedding") || lower.includes("embed")) return "embedding";
  if (lower.includes("glm-4.6v") || lower.includes("vl") || lower.includes("vision")) return "vision";
  if (lower.includes("image") || lower.includes("dall-e") || lower.includes("flux") || lower.includes("imagen")) return "image";
  return "text";
}

function renderModelTypeSelect() {
  const model = sessionModelValueFromForm();
  const select = document.querySelector('[data-role="session-model-type"]');
  if (!select) return;
  const capability = modelCapabilityFor(sessionProviderValue(), model);
  const type = String(capability?.model_type || MODEL_TYPE_MAP[model] || mediaModelTypeFallback(model) || "text").toLowerCase();
  const current = select.value || (type === "vision" ? "vision" : type);
  const options = type === "multimodal" ? [{ v: "multimodal", l: "视觉理解" }, { v: "vision", l: "视觉" }, { v: "text", l: "文本推理" }]
    : type === "vision" ? [{ v: "vision", l: "视觉" }, { v: "multimodal", l: "视觉理解" }]
    : type === "audio" ? [{ v: "audio", l: "音频" }]
    : type === "image" ? [{ v: "image", l: "图片生成" }, { v: "text", l: "文本推理" }]
    : type === "video" ? [{ v: "video", l: "视频生成" }, { v: "text", l: "文本推理" }]
    : [{ v: "text", l: "文本推理" }, { v: "multimodal", l: "视觉理解" }];
  select.replaceChildren();
  options.forEach((opt) => {
    const option = document.createElement("option");
    option.value = opt.v;
    option.textContent = opt.l;
    option.selected = opt.v === current;
    select.append(option);
  });
}

function reasoningOptionDetailsForForm() {
  const provider = sessionProviderValue();
  const capability = modelCapabilityFor(provider, sessionModelValueFromForm());
  if (capability?.reasoning?.options?.length) return capability.reasoning.options;
  if (isCustomProvider(provider)) {
    const genericCapability = modelCapabilityFor(provider, CUSTOM_PROVIDER_MODEL_FALLBACK);
    if (genericCapability?.reasoning?.options?.length) return genericCapability.reasoning.options;
  }
  return [fallbackReasoningOption()];
}

function reasoningLabel(value, fallback = "供应商自动") {
  const labels = { auto: "供应商自动", none: "关闭", minimal: "极简", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最大" };
  return labels[String(value || "").toLowerCase()] || fallback;
}

function renderSessionReasoningHint(resolution = null) {
  const hint = document.querySelector('[data-role="session-reasoning-hint"]');
  if (!hint) return;
  const selected = document.querySelector('[data-role="session-reasoning-effort"]')?.value || "auto";
  const detail = reasoningOptionDetailsForForm().find((item) => item.value === selected);
  const configured = reasoningLabel(resolution?.requested || detail?.value || selected);
  const expected = reasoningLabel(resolution?.effective || detail?.effective || detail?.value || selected);
  let text = `配置：${configured} · 预计：${expected}`;
  const status = String(resolution?.status || detail?.status || "").toLowerCase();
  const reason = resolution?.reason || detail?.reason || "";
  if (["downgraded", "unsupported", "legacy_fallback"].includes(status) && reason) {
    text += ` · ${reason}`;
  }
  hint.textContent = text;
  hint.title = "";
}

function updateReasoningEffortOptions(preferredRequested = null, resolution = null) {
  const select = document.querySelector('[data-role="session-reasoning-effort"]');
  if (!select) return;
  const details = reasoningOptionDetailsForForm();
  const current = String(preferredRequested || select.value || "auto").trim().toLowerCase();
  const visibleDetails = details.filter((item) => item.selectable !== false || item.value === current);
  const fallback = visibleDetails.some((item) => item.value === current)
    ? current
    : (visibleDetails.find((item) => item.value === "auto")?.value || visibleDetails[0]?.value || "auto");
  select.replaceChildren();
  visibleDetails.forEach((item) => {
    const option = document.createElement("option");
    option.value = item.value;
    option.textContent = item.value === "auto" ? "供应商自动" : (item.label || reasoningLabel(item.value, item.value));
    option.title = item.reason || item.note || "";
    option.selected = item.value === fallback;
    select.append(option);
  });
  renderSessionReasoningHint(resolution);
}

function sessionPayloadFromForm() {
  const apiInput = document.querySelector('[data-role="session-api-secret"]');
  const apiSecret = apiInput?.value?.trim() ?? "";
  const provider = sessionProviderValue();
  const customProvider = isCustomProvider(provider);
  const payload = {
    name: document.querySelector('[data-role="session-name"]')?.value ?? "",
    provider,
    model: sessionModelValueFromForm(),
    model_type: document.querySelector('[data-role="session-model-type"]')?.value ?? "text",
    avatar: currentAvatarPathFromForm(),
    reasoning_effort: document.querySelector('[data-role="session-reasoning-effort"]')?.value ?? "auto",
  };
  payload.base_url = customProvider
    ? (document.querySelector('[data-role="session-base-url"]')?.value?.trim() ?? "")
    : "";
  payload.endpoint = customProvider
    ? (document.querySelector('[data-role="session-endpoint"]')?.value?.trim() ?? "")
    : "";
  if (apiInput?.dataset.saved !== "1" || apiSecret) payload.api_key_ref = apiSecret;
  return payload;
}

function setSessionForm(session) {
  const name = document.querySelector('[data-role="session-name"]');
  const provider = document.querySelector('[data-role="session-provider"]');
  const model = document.querySelector('[data-role="session-model"]');
  const customModel = document.querySelector('[data-role="session-custom-model"]');
  const baseUrl = document.querySelector('[data-role="session-base-url"]');
  const endpoint = document.querySelector('[data-role="session-endpoint"]');
  const reasoningEffort = document.querySelector('[data-role="session-reasoning-effort"]');
  const apiSecret = document.querySelector('[data-role="session-api-secret"]');
  const contextWindow = document.querySelector('[data-role="session-context-window"]');
  const maxOutput = document.querySelector('[data-role="session-max-output"]');
  if (!session) {
    if (name) name.value = "";
    renderProviderOptions("deepseek");
    if (provider) provider.value = "deepseek";
    updateModelOptions(undefined, { allowCurrent: false });
    if (model) model.value = model.options[0]?.value ?? "";
    const modelType = document.querySelector('[data-role="session-model-type"]');
    if (modelType) modelType.value = "text";
    if (reasoningEffort) reasoningEffort.value = "auto";
    updateReasoningEffortOptions();
    if (apiSecret) {
      apiSecret.value = "";
      apiSecret.placeholder = "sk-...";
      apiSecret.dataset.saved = "0";
    }
    if (customModel) customModel.value = "";
    if (baseUrl) baseUrl.value = "";
    if (endpoint) endpoint.value = "";
    if (contextWindow) {
      contextWindow.value = "";
      contextWindow.placeholder = "默认（留空沿用）";
      contextWindow.title = "";
      delete contextWindow.dataset.sessionId;
    }
    if (maxOutput) {
      maxOutput.value = "";
      maxOutput.placeholder = "默认（留空沿用）";
      maxOutput.title = "";
      delete maxOutput.dataset.sessionId;
    }
    setSessionAvatarForm("");
    updateCustomProviderFields();
    setGoalRoleForm(null);
    updateSessionTrigger("暂无会话");
    return;
  }
  if (name) name.value = session.name;
  const providerId = canonicalProviderId(session.provider);
  renderProviderOptions(providerId);
  if (provider) provider.value = providerId;
  if (model) model.value = session.model;
  if (customModel) customModel.value = isCustomProvider(providerId) ? session.model : "";
  if (baseUrl) baseUrl.value = session.base_url || "";
  if (endpoint) endpoint.value = session.endpoint || "";
  document.querySelectorAll(".chat-right-agent-avatar").forEach((portrait) => {
    portrait.src = avatarUrl(avatarForSession(session));
  });
  updateModelOptions(session.model, { allowCurrent: true });
  setSessionAvatarForm(session.avatar || "");
  if (session.model_type) {
    const mt = document.querySelector('[data-role="session-model-type"]');
    if (mt) mt.value = session.model_type;
  }
  const requestedReasoning = session.reasoning_effort
    || session.reasoning_resolution?.requested
    || "auto";
  updateReasoningEffortOptions(requestedReasoning, session.reasoning_resolution || null);
  if (apiSecret) {
    if (session.api_key_status
      && !session.api_key_status.includes("待配")
      && !session.api_key_status.includes("未配置")) {
      apiSecret.value = ""; apiSecret.placeholder = "已配置"; apiSecret.dataset.saved = "1";
    } else {
      apiSecret.value = ""; apiSecret.placeholder = "sk-..."; apiSecret.dataset.saved = "0";
    }
  }
  updateSessionTrigger(session.display_name);
  setGoalRoleForm(session.id);
  loadSessionModelLimit(session.id);
}

// custom provider 手填容量：回显当前生效/默认值（留空=沿用默认表）。
function loadSessionModelLimit(sessionId) {
  const ctxEl = document.querySelector('[data-role="session-context-window"]');
  const outEl = document.querySelector('[data-role="session-max-output"]');
  if (!ctxEl || !outEl || !sessionId) {
    return;
  }
  ctxEl.dataset.sessionId = sessionId;
  outEl.dataset.sessionId = sessionId;
  ctxEl.value = "";
  outEl.value = "";
  ctxEl.title = "";
  outEl.title = "";
  requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/model-limit`)
    .then((d) => {
      if (ctxEl.dataset.sessionId !== sessionId || outEl.dataset.sessionId !== sessionId) {
        return;
      }
      if (d.overridden) {
        if (d.context_window) ctxEl.value = d.context_window;
        if (d.max_output_tokens) outEl.value = d.max_output_tokens;
      }
      ctxEl.placeholder = `默认 ${d.default_context_window}（留空沿用）`;
      outEl.placeholder = `默认 ${d.default_max_output_tokens}（留空沿用）`;
    })
    .catch((error) => {
      if (ctxEl.dataset.sessionId !== sessionId || outEl.dataset.sessionId !== sessionId) {
        return;
      }
      ctxEl.placeholder = "模型容量加载失败";
      outEl.placeholder = "模型容量加载失败";
      ctxEl.title = error?.message || "模型容量加载失败";
      outEl.title = error?.message || "模型容量加载失败";
    });
}

async function persistSessionModelLimit(sessionId) {
  const ctx = Number.parseInt(document.querySelector('[data-role="session-context-window"]')?.value, 10) || 0;
  const out = Number.parseInt(document.querySelector('[data-role="session-max-output"]')?.value, 10) || 0;
  return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/model-limit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context_window: ctx, max_output_tokens: out }),
  });
}

async function loadGoalRoles() {
  try {
    goalRoleRegistry = await requestJson("/api/goals/roles");
    setGoalRoleForm(activeSessionId);
    taskRenderGoalRoleRisks(goalRoleRegistry.roles || []);
    renderOverviewActiveRoles(goalRoleRegistry.roles || []);
    renderGoalRoleAssignmentMatrix();
  } catch (error) {
    goalRoleRegistry = { roles: [], commander_session_id: null, generated_at: null };
    setGoalRoleStatus(`目标角色配置加载失败：${error.message}`);
    taskRenderGoalRoleRisks([], error);
    renderOverviewActiveRoles([]);
    renderGoalRoleAssignmentMatrix();
  }
}

function goalRoleForSession(sessionId) {
  return (goalRoleRegistry.roles || []).find((role) => role.session_id === sessionId) || null;
}

function setGoalRoleForm(sessionId) {
  const role = document.querySelector('[data-role="session-goal-role"]');
  const responsibility = document.querySelector('[data-role="session-goal-responsibility"]');
  const commander = document.querySelector('[data-role="session-goal-commander"]');
  const heartbeat = document.querySelector('[data-role="session-goal-heartbeat-timeout"]');
  const taskTimeout = document.querySelector('[data-role="session-goal-task-timeout"]');
  const config = goalRoleForSession(sessionId);
  if (role) role.value = config?.role || "";
  if (responsibility) responsibility.value = config?.responsibility || "";
  if (commander) commander.value = config?.commander ? "true" : "false";
  if (heartbeat) heartbeat.value = String(config?.heartbeat_timeout_ms || 60000);
  if (taskTimeout) taskTimeout.value = String(config?.task_timeout_ms || 600000);
  if (!sessionId) {
    setGoalRoleStatus("当前没有可配置目标角色的活动会话。");
    return;
  }
  if (!config) {
    setGoalRoleStatus("尚未分配目标角色；保存会话后可持久化角色配置。");
    return;
  }
  const flags = [
    config.commander ? "主控" : goalRoleDisplay(config.role),
    config.online ? "在线" : "离线",
    config.stuck ? "受阻" : goalRiskDisplay(config.risk_level),
  ];
  setGoalRoleStatus(`${config.display_name}: ${flags.join(" / ")}`);
}

function setGoalRoleStatus(text) {
  const status = document.querySelector('[data-role="goal-role-status"]');
  if (status) status.textContent = text || "";
}

const GOAL_CONSULT_ROLES = ["commander", "planner", "implementer", "verifier"];

function goalConsultCandidateSessions() {
  const sessions = Array.isArray(sessionRegistry.sessions) ? sessionRegistry.sessions : [];
  return sessions.filter(goalConsultEligibleSession);
}

function goalConsultEligibleSession(session) {
  if (!session?.id || session.backend_kind === "retired") {
    return false;
  }
  const activeVisionId = activeOverviewVisionAgent?.id || activeOverviewVisionAgent || "";
  const modelType = String(session.model_type || MODEL_TYPE_MAP[session.model] || "text").toLowerCase();
  return session.id !== activeVisionId && !["vision", "multimodal", "video"].includes(modelType);
}

function goalRoleConfigRoles(value) {
  return String(value || "")
    .split(/[;,|]/)
    .map((role) => role.trim().toLowerCase())
    .filter(Boolean);
}

function goalRoleConfigHasRole(value, roleName) {
  const normalized = String(roleName || "").trim().toLowerCase();
  return Boolean(normalized) && goalRoleConfigRoles(value).includes(normalized);
}

function goalRolesReady(registry = goalRoleRegistry) {
  const roles = Array.isArray(registry?.roles) ? registry.roles : [];
  const hasCommander = Boolean(
    registry?.commander_session_id ||
      roles.some((role) => role?.commander || goalRoleConfigHasRole(role?.role, "commander"))
  );
  return (
    hasCommander &&
    ["planner", "implementer", "verifier"].every((roleName) =>
      roles.some((role) => role && goalRoleConfigHasRole(role.role, roleName))
    )
  );
}

function goalRoleAssignedSessionId(roleName) {
  const normalized = String(roleName || "").toLowerCase();
  const roles = goalRoleRegistry.roles || [];
  if (normalized === "commander" && goalRoleRegistry.commander_session_id) {
    return goalRoleRegistry.commander_session_id;
  }
  return roles.find((role) => role && goalRoleConfigHasRole(role.role, normalized))?.session_id || "";
}

function renderGoalRoleAssignmentMatrix() {
  const selects = document.querySelectorAll("[data-goal-role-assignment]");
  if (!selects.length) return;
  const sessions = goalConsultCandidateSessions();
  selects.forEach((select) => {
    const role = select.dataset.goalRoleAssignment;
    let selected = goalRoleAssignedSessionId(role);
    if (!selected && role === "commander" && activeSessionId && sessions.some((session) => session.id === activeSessionId)) {
      selected = activeSessionId;
    }
    select.replaceChildren();
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "选择会话配置";
    select.append(empty);
    sessions.forEach((session) => {
      const option = document.createElement("option");
      option.value = session.id;
      option.textContent = session.display_name || `${session.name || session.id} (${session.model || "-"})`;
      select.append(option);
    });
    select.value = sessions.some((session) => session.id === selected) ? selected : "";
  });
}

function goalRoleResponsibility(roleName) {
  switch (roleName) {
    case "commander":
      return "协调角色分配、阶段派发、进度监控与收尾清理。";
    case "planner":
      return "将目标拆分为有序阶段、依赖关系、完成条件与验收证据。";
    case "implementer":
      return "在限定范围内完成实施阶段，并提交修改与验证说明。";
    case "verifier":
      return "检查完成证据、测试结果、回归风险与最终验收条件。";
    default:
      return "履行分配的目标角色职责，并提交简明证据。";
  }
}

function collectGoalRoleAssignments() {
  return Array.from(document.querySelectorAll("[data-goal-role-assignment]"))
    .map((select) => ({
      role: select.dataset.goalRoleAssignment,
      session_id: select.value,
      commander: select.dataset.goalRoleAssignment === "commander",
      responsibility: goalRoleResponsibility(select.dataset.goalRoleAssignment),
    }))
    .filter((assignment) => assignment.role && assignment.session_id);
}

async function submitGoalRoleAssignments(assignments) {
  if (!assignments.length) {
    setGoalRoleStatus("请至少选择一个目标角色会话。");
    return null;
  }
  goalRoleRegistry = await requestJson("/api/goals/roles/assign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ assignments }),
  });
  setGoalRoleForm(activeSessionId);
  taskRenderGoalRoleRisks(goalRoleRegistry.roles || []);
  renderOverviewActiveRoles(goalRoleRegistry.roles || []);
  renderGoalRoleAssignmentMatrix();
  return goalRoleRegistry;
}

async function applyGoalRoleAssignments() {
  const button = actionButtons.get("goal-role-assign");
  const scope = projectRequestScope();
  const report = (message, error = false) => {
    if (!projectRequestScopeCurrent(scope)) return;
    setGoalRoleStatus(message);
    showPanelFeedback("goal-role-feedback", message, error);
  };
  const assignments = collectGoalRoleAssignments();
  if (!assignments.length) {
    report("请至少选择一个目标角色会话。", true);
    return;
  }
  setBusy(button, true, "分配中");
  try {
    await submitGoalRoleAssignments(assignments);
    report(`已应用 ${assignments.length} 项目标角色分配。`);
  } catch (error) {
    report(`目标角色分配失败 · ${error.message}`, true);
  } finally {
    setBusy(button, false);
  }
}

async function confirmGoalRolesAndPlan(goal, button) {
  const scope = projectRequestScope();
  const report = (message, error = false) => {
    if (!projectRequestScopeCurrent(scope)) return;
    setGoalRoleStatus(message);
    goalActionFeedback(goal?.id, message, error);
  };
  if (!goal?.id) {
    setGoalRoleStatus("缺少目标标识。");
    return;
  }
  const assignments = collectGoalRoleAssignments();
  setBusy(button, true, "确认中");
  try {
    if (assignments.length) {
      await submitGoalRoleAssignments(assignments);
    } else {
      await loadGoalRoles();
    }
    if (!projectRequestScopeCurrent(scope)) return;
    if (!goalRolesReady()) {
      report("请在上方「角色分配」补齐所需角色。", true);
      return;
    }
    const hasPhases = Boolean(goal.phases?.length);
    if (!hasPhases) {
      await requestJson(`/api/goals/${encodeURIComponent(goal.id)}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(goalSeedPlanPayload(goal)),
      });
    }
    await refreshGoals();
    await loadGoalRoles();
    refreshOpenGoalTaskChain(goal.id);
    report(hasPhases ? "目标角色已确认。" : "目标角色已确认，并已生成串行计划。");
  } catch (error) {
    report(`角色确认失败 · ${error.message}`, true);
  } finally {
    setBusy(button, false);
  }
}

function goalRolePayloadFromForm() {
  const heartbeat = Number(document.querySelector('[data-role="session-goal-heartbeat-timeout"]')?.value || 60000);
  const taskTimeout = Number(document.querySelector('[data-role="session-goal-task-timeout"]')?.value || 600000);
  return {
    role: document.querySelector('[data-role="session-goal-role"]')?.value || "",
    responsibility: document.querySelector('[data-role="session-goal-responsibility"]')?.value || "",
    commander: document.querySelector('[data-role="session-goal-commander"]')?.value === "true",
    heartbeat_timeout_ms: Number.isFinite(heartbeat) ? heartbeat : 60000,
    task_timeout_ms: Number.isFinite(taskTimeout) ? taskTimeout : 600000,
  };
}

async function saveGoalRoleConfig(sessionId) {
  if (!sessionId) return;
  goalRoleRegistry = await requestJson(`/api/goals/roles/${encodeURIComponent(sessionId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(goalRolePayloadFromForm()),
  });
  setGoalRoleForm(sessionId);
  renderOverviewActiveRoles(goalRoleRegistry.roles || []);
}

async function bootstrapGoalRoleSessions() {
  const button = actionButtons.get("goal-role-bootstrap");
  const selectedRole = document.querySelector('[data-role="session-goal-role"]')?.value || "";
  const roles = selectedRole ? [selectedRole] : [];
  setBusy(button, true, "初始化中");
  try {
    const result = await requestJson("/api/goals/roles/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roles }),
    });
    goalRoleRegistry = result.roles || { roles: [], commander_session_id: null, generated_at: null };
    await loadSessions();
    setGoalRoleForm(activeSessionId);
    taskRenderGoalRoleRisks(goalRoleRegistry.roles || []);
    renderOverviewActiveRoles(goalRoleRegistry.roles || []);
    const created = Array.isArray(result.created) ? result.created : [];
    setGoalRoleStatus(created.length
      ? `已初始化 ${created.length} 个目标角色会话。`
      : "所需目标角色会话已存在。");
  } catch (error) {
    setGoalRoleStatus(`初始化失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

async function sendGoalRoleHeartbeat() {
  const sessionId = selectedSessionId();
  if (!sessionId) return;
  const button = actionButtons.get("goal-role-heartbeat");
  setBusy(button, true, "发送心跳中");
  try {
    goalRoleRegistry = await requestJson(`/api/goals/roles/${encodeURIComponent(sessionId)}/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task_active: false }),
    });
    setGoalRoleForm(sessionId);
    renderOverviewActiveRoles(goalRoleRegistry.roles || []);
  } catch (error) {
    setGoalRoleStatus(`心跳发送失败：${error.message}`);
  } finally {
    setBusy(button, false);
  }
}

async function createSession() {
  const button = actionButtons.get("session-new");
  setBusy(button, true, "新建中");
  try {
    const payload = sessionPayloadFromForm();
    payload.name = payload.name ? `${payload.name}-副本` : "";
    const result = await requestJson("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    activeSessionId = result.session.id;
    updateSessionTrigger(result.session.display_name);
    const configErrors = [];
    try {
      await persistSessionModelLimit(result.session.id);
    } catch (error) {
      configErrors.push(`模型容量：${error.message}`);
    }
    try {
      await saveGoalRoleConfig(result.session.id);
    } catch (error) {
      configErrors.push(`目标角色：${error.message}`);
    }
    await loadSessions();
    await loadAgents();
    await loadGoalRoles();
    // 反馈：选中并载入新会话到表单 + 提示，避免“点了没反应”的错觉（修复新建会话不生效）。
    renderSessionList(sessionRegistry.sessions, activeSessionId);
    setSessionForm(result.session);
    addMessage({
      author: "会话管理",
      text: configErrors.length
        ? `已新建会话：${result.session.display_name}；初始化配置未完全保存：${configErrors.join("；")}`
        : `已新建会话：${result.session.display_name}`,
      kind: configErrors.length ? "tool-summary" : "thought",
      icon: configErrors.length ? "error-log" : "session-new",
    });
  } catch (error) {
    addMessage({ author: "会话管理", text: `新建失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

async function openSelectedSession() {
  const sessionId = selectedSessionId();
  if (!sessionId) {
    return;
  }
  clearStaleApprovalForActiveScope();
  const result = await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/activate`, { method: "POST" });
  activeSessionId = result.session.id;
  window.CoolzhuChatExperience?.syncModelSession(activeSessionId);
  clearStaleApprovalForActiveScope();
  renderSessionList(sessionRegistry.sessions, activeSessionId);
  setSessionForm(result.session);
  await loadSessionBeads(activeSessionId);
  await loadAgents();
  syncActiveSessionSummary(result.session);
  await refreshPendingApprovals();
}

async function saveSelectedSession() {
  const sessionId = selectedSessionId();
  if (!sessionId) {
    return;
  }
  const button = actionButtons.get("session-save");
  setBusy(button, true, "保存中");
  setWorkbenchMotionState("settings", WORKBENCH_MOTION_STATES.settings, true);
  try {
    const session = sessionPayloadFromForm();
    await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(session),
    });
    await persistSessionModelLimit(sessionId);
    await saveGoalRoleConfig(sessionId);
    await loadSessions();
    await loadAgents();
    await loadGoalRoles();
  } catch (error) {
    addMessage({ author: "会话管理", text: `保存失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setWorkbenchMotionState("settings", WORKBENCH_MOTION_STATES.settings, false);
    setBusy(button, false);
  }
}

async function resumeSelectedSession() {
  const sessionId = selectedSessionId();
  if (!sessionId) {
    return;
  }
  const button = actionButtons.get("session-resume");
  setBusy(button, true, "继续中");
  try {
    const result = await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/resume`, { method: "POST" });
    activeSessionId = result.session.id;
    renderSessionList(sessionRegistry.sessions, activeSessionId);
    setSessionForm(result.session);
    await loadSessions();
    await loadAgents();
    await memoryWindowRefresh();
    syncActiveSessionSummary(result.session);
    addMessage({
      author: "会话管理",
      text: `${result.session.display_name} 已恢复，载入 ${result.history?.turns?.length || 0} 个历史轮次。`,
      kind: "tool-summary",
      icon: "refresh",
    });
  } catch (error) {
    addMessage({ author: "会话管理", text: `恢复失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

async function forkSelectedSession(cursor = null) {
  const sessionId = selectedSessionId();
  if (!sessionId) {
    return;
  }
  const session = sessionRegistry.sessions?.find((candidate) => candidate.id === sessionId);
  const label = session?.display_name || session?.name || sessionId;
  const suffix = cursor ? "（按选中的历史轮次分叉）" : "（复制完整历史）";
  const name = window.prompt(`请输入 ${label} 的分叉会话名称${suffix}`, `${session?.name || label} 分叉`);
  if (name === null) {
    return;
  }
  const button = actionButtons.get("session-fork");
  setBusy(button, true, "分叉中");
  try {
    const result = await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, before: cursor || null }),
    });
    await loadSessions();
    await loadAgents();
    await memoryWindowRefresh();
    addMessage({
      author: "会话管理",
      text: `已从 ${label} 分叉为 ${result.session.display_name}：复制 ${result.copied_messages} 条消息、${result.copied_memory_beads} 条记忆。`,
      kind: "tool-summary",
      icon: "route-plan",
    });
  } catch (error) {
    addMessage({ author: "会话管理", text: `分叉失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

async function rollbackSelectedSession(cursor) {
  const sessionId = selectedSessionId();
  if (!sessionId || !cursor) {
    return;
  }
  const session = sessionRegistry.sessions?.find((candidate) => candidate.id === sessionId);
  const label = session?.display_name || session?.name || sessionId;
  if (!window.confirm(`确认将 ${label} 回滚到该历史轮次？后续消息及其自动压缩记忆会被移除。`)) {
    return;
  }
  try {
    const result = await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ before: cursor, reason: "用户从 Thread history 发起回滚" }),
    });
    await loadSessions();
    await loadAgents();
    await memoryWindowRefresh();
    addMessage({
      author: "会话管理",
      text: `${label} 已回滚：保留 ${result.kept_messages} 条消息，移除 ${result.removed_messages} 条消息和 ${result.removed_memory_beads} 条记忆。`,
      kind: "tool-summary",
      icon: "refresh",
    });
  } catch (error) {
    addMessage({ author: "会话管理", text: `回滚失败：${error.message}`, kind: "thought", icon: "error-log" });
  }
}

async function deleteSelectedSession() {
  const sessionId = selectedSessionId();
  if (!sessionId) {
    return;
  }
  const button = actionButtons.get("session-delete");
  setBusy(button, true, "删除中");
  try {
    await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
    document.querySelectorAll(`.message[data-session-id="${CSS.escape(sessionId)}"]`).forEach((node) => node.remove());
    await loadSessions();
    await loadGoalRoles();
    await memoryWindowRefresh();
  } catch (error) {
    addMessage({ author: "会话管理", text: `删除失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

async function resetSelectedSession() {
  const sessionId = selectedSessionId();
  if (!sessionId) {
    return;
  }
  const session = sessionRegistry.sessions?.find((candidate) => candidate.id === sessionId);
  const label = session?.display_name || session?.name || sessionId;
  if (!window.confirm(`重置会话 ${label}？当前会话消息与显式 memory 会被清空，并开启新的远端上下文加载边界。`)) {
    return;
  }
  const button = actionButtons.get("session-reset");
  setBusy(button, true, "重置中");
  try {
    const result = await requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/reset`, { method: "POST" });
    document.querySelectorAll(`.message[data-session-id="${CSS.escape(sessionId)}"]`).forEach((node) => node.remove());
    await loadSessions();
    await loadGoalRoles();
    await memoryWindowRefresh();
    syncActiveSessionSummary(result.session);
    addMessage({
      author: "会话管理",
      text: `${label} 已重置，后续请求会按新的会话上下文边界加载。`,
      kind: "tool-summary",
      icon: "refresh",
    });
  } catch (error) {
    addMessage({ author: "会话管理", text: `重置失败：${error.message}`, kind: "thought", icon: "error-log" });
  } finally {
    setBusy(button, false);
  }
}

async function loadToolsCatalog() {
  const host = document.querySelector('[data-role="tool-catalog"]');
  if (!host) {
    return;
  }
  try {
    toolCatalog = await requestJson("/api/tools/catalog");
    renderToolsCatalog(toolCatalog);
    renderToolInventoryCatalogStatus(toolCatalog);
    renderToolScenarioMatrix(toolCatalog);
    renderToolStatusStrip(toolCatalog);
  } catch (error) {
    host.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "tool-catalog-empty";
    empty.textContent = `工具目录加载失败：${error.message}`;
    host.append(empty);
  }
}

function openModelSettings() {
  scrollModelSettingsToTop();
  if (!openChatToolWindow("settings", { focus:false })) return null;
  return document.querySelector('[data-role="unified-model-settings"]');
}

function scrollModelSettingsToTop() {
  const layout = document.querySelector('[data-role="unified-model-settings"]')?.closest(".settings-layout");
  if (layout) layout.scrollTop = 0;
}

function setCatalogView(view) {
  const community = view === "community";
  const local = document.querySelector('[data-role="plugin-market-local"]');
  const remote = document.querySelector('[data-role="dsh-market-root"]');
  if (!local || !remote) return;
  local.hidden = community;
  remote.hidden = !community;
  document.querySelectorAll("[data-catalog-view]").forEach(button =>
    button.setAttribute("aria-pressed", String(button.dataset.catalogView === view)));
  local.closest(".quick-catalog-panel").scrollTop = 0;
  if (community) {
    window.dispatchEvent(new Event("dsh-market-refresh"));
  } else {
    window.dispatchEvent(new Event("dsh-market-close-panel"));
    void refreshQuickCatalogWindow("plugin-market");
  }
}

function initCatalogNavigation() {
  document.querySelector('[data-settings-view="model"]')?.addEventListener("click", scrollModelSettingsToTop);
  document.querySelector("[data-settings-wechat]")?.addEventListener("click", () => window.CoolzhuWorkspacePanels.navigate("clawbot"));
  document.querySelectorAll("[data-catalog-view]").forEach(button => {
    button.addEventListener("click", () => setCatalogView(button.dataset.catalogView));
  });
  document.querySelectorAll(".catalog-workbench-window").forEach(panel => {
    const kind = panel.dataset.windowId;
    const select = panel.querySelector("[data-catalog-session]");
    select.addEventListener("change", () => {
      select.dataset.explicit = "true";
      void refreshQuickCatalogWindow(kind);
    });
    const refresh = kind === "skills" ? "skills-catalog-refresh" : "plugin-market-refresh";
    actionButtons.get(refresh)?.addEventListener("click", () => void refreshQuickCatalogWindow(kind));
    panel.querySelector("[data-catalog-settings]")?.addEventListener("click", () => {
      const sessionId = select.value;
      if (!openModelSettings()) return;
      void window.CoolzhuChatExperience?.focusSessionTools(sessionId, kind);
    });
    const install = panel.querySelector(".catalog-install");
    if (install) {
      install.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !install.open || event.isComposing) return;
        event.preventDefault();
        install.open = false;
        install.querySelector("summary").focus();
      });
      document.addEventListener("pointerdown", event => {
        if (install.open && !install.contains(event.target)) install.open = false;
      });
    }
  });
  window.addEventListener("coolzhu-workspace-changed", () => {
    document.querySelectorAll(".catalog-workbench-window").forEach(panel => {
      quickCatalogRequestSerial[panel.dataset.windowId]++;
      panel.querySelector(".quick-catalog-list").replaceChildren();
      panel.querySelector("[data-catalog-session]").replaceChildren();
      panel.querySelector("[data-catalog-filter]").value = "all";
      panel.querySelector('input[type="search"]').value = "";
    });
    document.querySelectorAll("dialog[data-role='quick-catalog-detail'], dialog.skill-create-dialog").forEach(dialog => dialog.close());
  });
}

function showQuickCatalogDetail(title, content) {
  document.querySelector('[data-role="quick-catalog-detail"]')?.close();
  const overlay = document.createElement("dialog");
  overlay.className = "catalog-detail-dialog";
  overlay.dataset.role = "quick-catalog-detail";
  overlay.setAttribute("aria-label", title);
  overlay.addEventListener("close", () => overlay.remove(), {once:true});
  const card = document.createElement("div");
  card.className = "tool-detail-card";
  const header = document.createElement("header");
  const heading = document.createElement("strong");
  heading.textContent = title;
  const close = document.createElement("button");
  close.type = "button";
  setWuxiaIconOnly(close, "stop", "关闭内容详情");
  close.addEventListener("click", () => overlay.close());
  header.append(heading, close);
  const body = document.createElement("pre");
  body.textContent = content;
  body.tabIndex = 0;
  card.append(header, body);
  overlay.append(card);
  document.body.append(overlay);
  overlay.showModal();
  return overlay;
}

function showSkillPage(title, id, response, workspaceId, workspaceKey, trigger) {
  const overlay = showQuickCatalogDetail(title, `${response.path}\n${response.permission_note}\n\n${response.content}`);
  // 请求期间触发键暂时禁用，原生弹窗无法自动记住它。
  overlay.addEventListener("close", () => {
    if (chatToolWindowId === "skills" && trigger?.isConnected && workspaceKey === activeWorkspaceKey) {
      trigger.focus({preventScroll:true});
    }
  }, {once:true});
  if (response.next_offset == null) return;
  const scope = projectRequestScope();
  const next = document.createElement("button");
  next.type = "button";
  next.textContent = "加载下一段";
  let offset = response.next_offset;
  next.onclick = async () => {
    if (next.disabled || !overlay.open) return;
    setBusy(next, true, "读取中");
    try {
      const result = await requestJson(`/api/extension-market/skills/${encodeURIComponent(id)}?offset=${offset}`);
      if (!overlay.open || result.workspace_id !== workspaceId || workspaceKey !== activeWorkspaceKey || !projectRequestScopeCurrent(scope)) return;
      const content = overlay.querySelector("pre");
      content.append(result.content);
      offset = result.next_offset;
      if (offset == null) {
        content.focus({ preventScroll:true });
        next.remove();
      }
    } catch (error) {
      next.dataset.label = `重试加载 · ${error.message}`;
    } finally { setBusy(next, false); }
  };
  overlay.querySelector(".tool-detail-card").append(next);
}
function showSkillCreator(workspaceId, workspaceKey, sessionId) {
  const scope = projectRequestScope();
  const dialog = document.createElement("dialog"); dialog.className = "skill-create-dialog";
  dialog.innerHTML = `<form><h2>创建 SKILL</h2><label>名称<input name="name" required pattern="[a-z0-9][a-z0-9-]{0,63}" placeholder="my-workflow"></label><label>描述<input name="description" required maxlength="1024" placeholder="说明用途及何时调用"></label><label>触发场景<textarea name="trigger" maxlength="4096" placeholder="例如：需要检查交付文件时"></textarea></label><label>正文<textarea name="body" rows="9" maxlength="65536">## 操作步骤
1. 理解当前需求及授权范围。
2. 读取所需资料，执行工作流。
3. 验证结果并报告依据。

## 示例
输入：请检查交付文件。
输出：检查结果、证据与待办。</textarea></label><p role="status"></p><div><button type="button" data-close>取消</button><button type="submit">创建（默认停用）</button></div></form>`;
  document.body.append(dialog); dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove(); dialog.showModal();
  dialog.querySelector("form").onsubmit = async event => {
    event.preventDefault(); const submit = dialog.querySelector('[type="submit"]'); setBusy(submit,true,"创建中");
    try {
      if (workspaceKey !== activeWorkspaceKey || !projectRequestScopeCurrent(scope)) throw new Error("工程已切换，请重新打开向导");
      const values = Object.fromEntries(new FormData(event.currentTarget));
      await requestJson("/api/extension-market/skills/create",{method:"POST",body:JSON.stringify({...values,expected_workspace:workspaceId,session_id:sessionId})});
      if (!projectRequestScopeCurrent(scope)) return;
      dialog.close(); await refreshQuickCatalogWindow("skills", {notice:"技能已创建，默认停用。"});
    } catch(error) { dialog.querySelector('[role="status"]').textContent=error.message; } finally {setBusy(submit,false);}
  };
}

// 目录里的会话只决定技能的保存位置和可用状态，不改聊天收件人。
function catalogSession(select, scope) {
  const agents = chatMemberEntries().filter(member => !member.fusion && canSendToAgent(member));
  const key = JSON.stringify([scope.workspace, scope.generation, activeChatRoomId]);
  const explicit = select.dataset.scope === key && select.dataset.explicit === "true";
  const selected = getSelectedAgentIds();
  const preferred = explicit ? select.value : selected.length === 1 ? selected[0] : activeSessionId;
  select.dataset.scope = key;
  if (!explicit) delete select.dataset.explicit;
  select.replaceChildren(new Option(agents.length ? "请选择会话" : "暂无可用会话", ""),
    ...agents.map(agent => new Option(chatMemberName(agent, agents), agent.id)));
  select.value = agents.some(agent => agent.id === preferred) ? preferred : "";
  select.title = select.selectedOptions[0]?.textContent || "请选择会话";
  select.disabled = !agents.length;
  return select.value;
}

function catalogEntryState(item, kind, access) {
  const skill = kind === "skills";
  const connector = !skill && ["opencode-zen@native", "huggingface-inference@native"].includes(item.id);
  const installed = skill || Boolean(item.installed) || item.kind === "builtin";
  const enabled = installed && Boolean(skill ? item.selected : item.enabled);
  let reason = "";
  if (connector) reason = "模型连接器，需配置模型会话";
  else if (!installed) reason = "尚未安装";
  else if (!enabled) reason = skill ? "此会话未启用" : "工程未启用";
  else if (access?.reason) reason = access.reason;
  else if (!access) reason = "可用状态未核实";
  else if (skill && !access.skill) reason = "请在工具设置中允许读取技能";
  else if (!skill && !Number.isInteger(access.plugins?.[item.id])) {
    if (access.restricted?.includes(item.id)) reason = "当前聊天室权限不足";
    else if (!item.loaded_in_chat) reason = "未加载聊天工具";
    else reason = "未列入此会话的工具清单";
  } else if (!skill && access.plugins[item.id] < 1) reason = "无可调用工具";
  return { connector, installed, enabled, ready: !reason, reason };
}

function catalogEntries(catalog, kind, access) {
  const plugins = catalog.plugins || [];
  const installed = new Set(plugins.filter(item => item.installed || item.kind === "builtin").map(item => item.name));
  const items = kind === "skills" ? catalog.skills || [] : [
    ...plugins,
    ...(catalog.candidates || []).filter(item => !installed.has(item.name)).map(item => ({
      ...item, kind:"external", installable:true, manageable:false, installed:false, enabled:false,
    })),
  ];
  return items.map(item => ({
    item, ...catalogEntryState(item, kind, access),
    search: [item.name, item.id, item.description, item.source, item.version].filter(Boolean).join(" ").toLowerCase(),
  })).sort((a,b) => Number(b.installed) - Number(a.installed) || Number(b.ready) - Number(a.ready)
    || Number(b.enabled) - Number(a.enabled) || String(a.item.name).localeCompare(String(b.item.name), "zh-CN"));
}

function catalogMatches(entry, filter, term) {
  if (term && !entry.search.includes(term.trim().toLowerCase())) return false;
  if (filter === "blocked") return !entry.ready;
  return filter === "all" || entry[filter] === true;
}

async function quickCatalogMutation(context, path, payload, button) {
  const { panel, current, status, kind, workspaceId } = context;
  if (!current() || button.disabled || panel.dataset.updating === "true") return;
  const controls = panel.querySelectorAll(".catalog-toolbar, .quick-catalog-list");
  panel.dataset.updating = "true";
  controls.forEach(node => { node.inert = true; });
  status.textContent = "正在处理，完成后将刷新本地目录…";
  setBusy(button, true, "处理中");
  let notice;
  try {
    const result = await requestJson(`/api/extension-market/${path}`, {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({...payload, expected_workspace:workspaceId}),
    });
    if (!current()) return;
    notice = result?.pending_call_id ? "等待权限审批，尚未启用。请核对来源和适用会话。"
      : result?.outcome && result.outcome.status !== "ok" ? result.outcome.summary_text || "操作未完成，请刷新后核对状态。"
      : "操作完成。";
  } catch (error) {
    if (current()) status.textContent = `操作失败：${error.message}`;
  } finally {
    delete panel.dataset.updating;
    controls.forEach(node => { node.inert = false; });
    setBusy(button, false);
  }
  if (!current()) return;
  if (notice) await refreshQuickCatalogWindow(kind, {notice, focusId:payload.id || payload.selected_id});
  else if (chatToolWindowId === kind && button.isConnected && !button.closest("details:not([open])")) {
    button.focus({preventScroll:true});
  }
}

function renderQuickCatalogItem(entry, context) {
  const {item, installed, enabled, ready, reason, connector} = entry;
  const {kind, workspaceId, workspaceKey, sessionId, room, current, status} = context;
  const card = document.createElement("article");
  card.className = "quick-catalog-item";
  card.dataset.catalogId = item.id;
  const title = document.createElement("strong");
  title.textContent = item.name || item.id || "未命名条目";
  const source = document.createElement("small");
  const version = kind === "skills" ? item.updated_at && new Date(item.updated_at).toLocaleDateString() : item.version;
  source.textContent = [item.source, version].filter(Boolean).join(" · ");
  source.title = source.textContent;
  const summary = document.createElement("p");
  summary.textContent = item.description || "暂无说明。";
  const badges = document.createElement("div");
  badges.className = "catalog-badges";
  const badge = (label, positive) => {
    const tag = document.createElement("span");
    tag.textContent = label;
    if (positive) tag.className = "is-on";
    badges.append(tag);
  };
  badge(item.kind === "builtin" ? "内置" : installed ? "已安装" : "本地候选", false);
  if (installed && !connector) badge(enabled ? "已启用" : "未启用", enabled);
  if (ready || enabled || connector) badge(ready ? "此会话可调用" : reason, ready);
  const actions = document.createElement("div");
  actions.className = "quick-catalog-actions";
  const action = (label, handler) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = `${label} · ${title.textContent}`;
    button.addEventListener("click", () => { if (current()) void handler(button); });
    actions.append(button);
    return button;
  };
  card.append(title, badges, summary, source, actions);
  if (connector) {
    action("配置模型会话", () => window.dispatchEvent(new CustomEvent("coolzhu-provider-configure", {detail:{id:item.id}})));
  } else if (kind === "skills") {
    const select = action(enabled ? "停用技能" : "启用技能", button =>
      quickCatalogMutation(context, "skills/select", {session_id:sessionId, selected_id:item.id, enabled:!enabled}, button));
    select.disabled = !sessionId;
    select.setAttribute("aria-pressed", String(enabled));
    if (!sessionId) select.title = "请先选择要使用技能的会话";
    action("查看内容", async button => {
      setBusy(button, true, "读取中");
      try {
        const response = await requestJson(`/api/extension-market/skills/${encodeURIComponent(item.id)}?session_id=${encodeURIComponent(sessionId)}`);
        if (!current() || chatToolWindowId !== kind || !button.isConnected) return;
        if (response.workspace_id !== workspaceId) throw new Error("工程目录已切换，请刷新");
        showSkillPage(title.textContent, item.id, response, workspaceId, workspaceKey, button);
      } catch (error) {
        if (current()) status.textContent = `内容读取失败：${error.message}`;
      } finally { setBusy(button, false); }
    });
  } else if (item.installable) {
    action("安装插件", async button => {
      if (!await confirmConsoleAction("安装本地插件", "请先核对本地来源。", [title.textContent, source.textContent], "确认安装")) return;
      await quickCatalogMutation(context, "plugins/install", {id:item.id}, button);
    });
  } else if (item.manageable) {
    const toggle = action(enabled ? "停用插件" : "启用插件", async button => {
      if (item.dsh && !enabled) {
        if (!await confirmConsoleAction("启用社区插件", "启用会运行第三方代码，读取工具定义。后续调用仍需权限审批。",
          [title.textContent, source.textContent, `会话　${context.sessionName}`], "确认启用")) return;
        await quickCatalogMutation(context, "dsh/enable", {id:item.id, expected_source_sha256:item.dsh_source_sha256,
          session_id:sessionId, chat_room_id:room, config:{}}, button);
      } else {
        await quickCatalogMutation(context, "plugins/action", {id:item.id, action:enabled ? "disable" : "enable"}, button);
      }
    });
    toggle.setAttribute("aria-pressed", String(enabled));
    if (item.dsh && !enabled && (!sessionId || !room)) {
      toggle.disabled = true;
      toggle.title = "请选择聊天室和可用会话";
    }
    if (item.kind === "external") {
      if (!item.dsh) action("更新", async button => {
        if (!await confirmConsoleAction("更新插件", "将更新当前工程中的插件。", [title.textContent, source.textContent], "确认更新")) return;
        await quickCatalogMutation(context, "plugins/action", {id:item.id,action:"update"}, button);
      });
      const remove = action("卸载", async button => {
        if (!await confirmConsoleAction("卸载插件", "卸载后，本工程的会话将无法继续使用此插件。", [title.textContent, source.textContent],
          "确认卸载", {destructive:true})) return;
        await quickCatalogMutation(context, "plugins/action", {id:item.id, action:"uninstall"}, button);
      });
      remove.className = "catalog-remove";
    }
  }
  if (!actions.childElementCount) actions.remove();
  return card;
}

function installLocalSkill(context) {
  const dialog = document.createElement("dialog");
  dialog.className = "skill-create-dialog";
  dialog.setAttribute("aria-label", "从本地安装技能");
  dialog.innerHTML = `<form>
    <h2>从本地安装技能</h2>
    <label>技能目录<input name="path" required autocomplete="off" placeholder="包含 SKILL.md 的目录绝对路径"></label>
    <p>请核对来源。本次只复制文件，安装后默认停用。</p>
    <div><button type="button" data-close>取消</button><button type="submit">确认安装</button></div>
  </form>`;
  const form = dialog.querySelector("form");
  const input = form.elements.path;
  dialog.querySelector("[data-close]").onclick = () => dialog.close();
  form.onsubmit = event => {
    event.preventDefault();
    const path = input.value.trim();
    if (!path) { input.value = ""; input.reportValidity(); return; }
    dialog.close();
    void quickCatalogMutation(context, "skills/install", {session_id:context.sessionId, package:"local", path}, context.local);
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function bindSkillActions(context, catalog) {
  const { panel, current, workspaceId, workspaceKey, sessionId } = context;
  const create = panel.querySelector('[data-action="skills-create"]');
  const bundle = panel.querySelector('[data-action="skills-install-bundle"]');
  const local = panel.querySelector('[data-action="skills-install-local"]');
  const menu = panel.querySelector(".catalog-install");
  create.onclick = () => { if (current()) showSkillCreator(workspaceId, workspaceKey, sessionId); };
  bundle.onclick = async () => {
    menu.open = false;
    menu.querySelector("summary").focus();
    if (!current() || !await confirmConsoleAction("安装 Superpowers", "使用随包资源，离线安装，不覆盖同名技能。安装后默认停用。",
      [`Superpowers ${catalog.bundle?.version || ""}（MIT）`, catalog.bundle?.source || "", catalog.bundle?.commit || ""], "确认安装")) return;
    await quickCatalogMutation(context, "skills/install", {session_id:sessionId, package:"superpowers"}, bundle);
  };
  local.onclick = () => {
    menu.open = false;
    menu.querySelector("summary").focus();
    if (current()) installLocalSkill({...context, local});
  };
}

function paintCatalog(context, entries, notice = "", focusId = "") {
  const { list, filter, search, status, kind } = context;
  const visible = entries.filter(entry => catalogMatches(entry, filter.value, search.value));
  const term = search.value.trim();
  const total = entries.length;
  const count = visible.length === total ? `共 ${total} 项` : `显示 ${visible.length} / ${total} 项`;
  const installed = kind === "skills" ? "" : `已安装 ${entries.filter(entry => entry.installed).length} 项`;
  status.textContent = [notice, count, installed, `已启用 ${entries.filter(entry => entry.enabled).length} 项`].filter(Boolean).join(" · ");
  list.replaceChildren(...visible.map(entry => renderQuickCatalogItem(entry, context)));
  if (!visible.length) {
    const empty = document.createElement("div");
    empty.className = "catalog-empty";
    empty.textContent = total ? "没有符合条件的条目。" : kind === "skills" ? "本工程还没有技能，可创建或从本地安装。" : "暂无本地插件，可前往社区目录浏览。";
    if (term || filter.value !== "all") {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.textContent = "清除筛选";
      reset.onclick = () => {
        search.value = "";
        filter.value = "all";
        paintCatalog(context, entries);
        search.focus();
      };
      empty.append(reset);
    }
    list.append(empty);
  }
  if (focusId && chatToolWindowId === kind && !list.closest("[hidden]")) {
    const card = Array.from(list.children).find(node => node.dataset.catalogId === focusId);
    const target = card?.querySelector("button:not(:disabled)") || search;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"nearest"});
  }
}

async function refreshQuickCatalogWindow(kind, { notice = "", focusId = "" } = {}) {
  if (kind !== "skills" && kind !== "plugin-market") return;
  const isSkill = kind === "skills";
  const prefix = isSkill ? "skills-catalog" : "plugin-market";
  const panel = document.querySelector(`[data-window-id="${kind}"]`);
  const list = panel?.querySelector(`[data-role="${prefix}-list"]`);
  const status = panel?.querySelector(`[data-role="${prefix}-status"]`);
  if (!list || !status) return;
  const scope = projectRequestScope();
  const workspaceKey = activeWorkspaceKey;
  const serial = ++quickCatalogRequestSerial[kind];
  const room = activeChatRoomId;
  const select = panel.querySelector("[data-catalog-session]");
  const sessionId = catalogSession(select, scope);
  const current = () => serial === quickCatalogRequestSerial[kind] && projectRequestScopeCurrent(scope)
    && workspaceKey === activeWorkspaceKey && room === activeChatRoomId && select.value === sessionId;
  const button = actionButtons.get(`${prefix}-refresh`);
  const search = panel.querySelector('input[type="search"]');
  const filter = panel.querySelector("[data-catalog-filter]");
  const actions = panel.querySelectorAll('[data-action^="skills-"]');
  const setActions = disabled => actions.forEach(node => {
    if (node !== button) node.disabled = disabled;
  });
  setActions(true);
  list.replaceChildren();
  search.oninput = filter.onchange = null;
  status.textContent = "正在读取本地目录…";
  setBusy(button, true, "读取中");
  try {
    const query = new URLSearchParams({session_id:sessionId, room_id:room || ""});
    // 核验失败时仍可搜索、阅读和管理本地条目，不将未知状态显示为可调用。
    const [catalog, check] = await Promise.all([
      requestJson(isSkill ? `/api/extension-market/skills?session_id=${encodeURIComponent(sessionId)}` : "/api/extension-market/plugins"),
      sessionId && room ? requestJson(`/api/extension-market/access?${query}`).catch(() => null) : null,
    ]);
    if (!current()) return;
    const workspaceId = catalog.workspace_id;
    const verified = check && check.workspace_id === workspaceId && check.session_id === sessionId && check.room_id === room;
    const access = !sessionId ? {reason:"请先选择会话"} : !room ? {reason:"请先选择聊天室"}
      : verified ? check.access : null;
    const entries = catalogEntries(catalog, kind, access);
    const context = {panel, list, filter, search, status, current, kind, workspaceKey, workspaceId, sessionId, room,
      sessionName:select.selectedOptions[0]?.textContent || sessionId};
    const warning = catalog.runtime_error ? `运行时未加载 · ${catalog.runtime_error}`
      : access?.reason || (!access ? "可用状态未核实，请刷新重试" : "");
    const paint = () => { if (current()) paintCatalog(context, entries, warning); };
    filter.onchange = search.oninput = paint;
    if (isSkill) bindSkillActions(context, catalog);
    setActions(false);
    paintCatalog(context, entries, [notice, warning].filter(Boolean).join(" · "), focusId);
  } catch (error) {
    if (!current()) return;
    status.textContent = `目录读取失败，请刷新重试。${error.message}`;
  } finally {
    if (serial === quickCatalogRequestSerial[kind]) setBusy(button, false);
  }
}
function openDispatchDiagnostics() {
  openChatToolWindow("tasks");
  const card = document.querySelector('[data-role="dispatch-diagnostic"]');
  if (card) {
    card.open = true;
    window.requestAnimationFrame(() => {
      card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }
}

function onToolInventoryManage(event) {
  const button = event.currentTarget;
  const controls = document.querySelector('[data-role="tool-legacy-controls"]');
  if (!button || !controls) {
    return;
  }
  const requestedTarget = button.dataset.toolTarget || "catalog";
  const detailTarget = requestedTarget === "catalog-mcp"
    ? "mcp"
    : requestedTarget.startsWith("catalog-")
      ? "catalog"
      : requestedTarget;
  const shouldClose =
    requestedTarget === "close"
    || (!controls.hidden && controls.dataset.activeTarget === requestedTarget);

  document.querySelectorAll('[data-action="tool-inventory-manage"]').forEach((node) => {
    node.setAttribute("aria-expanded", "false");
  });
  if (shouldClose) {
    controls.hidden = true;
    controls.dataset.activeTarget = "";
    return;
  }

  controls.hidden = false;
  controls.dataset.activeTarget = requestedTarget;
  button.setAttribute("aria-expanded", "true");
  controls.querySelectorAll("[data-tool-detail]").forEach((section) => {
    section.hidden = section.dataset.toolDetail !== detailTarget;
  });

  const titles = {
    "catalog-cli": "CLI 工具管理",
    "catalog-mcp": "MCP 工具管理",
    "catalog-skill": "Skill / 插件管理",
    "catalog-compute-use": "电脑操作工具管理",
    "semantic-dispatch": "语义调度计划配置",
  };
  const title = controls.querySelector('[data-role="tool-legacy-title"]');
  if (title) {
    title.textContent = titles[requestedTarget] || "工具管理详情";
  }

  if (requestedTarget === "catalog-compute-use") {
    toolCatalogSearch = "computer";
    renderToolsCatalog(toolCatalog);
  } else if (detailTarget === "catalog" && toolCatalogSearch) {
    toolCatalogSearch = "";
    renderToolsCatalog(toolCatalog);
  }
  if (requestedTarget === "catalog-mcp") {
    void refreshMcpServers({ silent: false });
  }

  window.requestAnimationFrame(() => {
    const activeSection = controls.querySelector(`[data-tool-detail="${detailTarget}"]`);
    activeSection?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    activeSection?.querySelector("input, select, button")?.focus({ preventScroll: true });
  });
}

function setMcpOutput(value, { error = false } = {}) {
  const output = document.querySelector('[data-role="mcp-output"]');
  if (!output) {
    return;
  }
  output.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  output.classList.toggle("is-error", error);
}

function setMcpServerStatus(text, { error = false } = {}) {
  const status = document.querySelector('[data-role="mcp-server-status"]');
  if (!status) {
    return;
  }
  status.textContent = text || "";
  status.classList.toggle("is-error", error);
}

function renderMcpServers(registry = mcpServerRegistry) {
  const list = document.querySelector('[data-role="mcp-server-list"]');
  const select = document.querySelector('[data-role="mcp-call-server"]');
  const servers = Array.isArray(registry?.servers) ? registry.servers : [];
  if (list) {
    list.replaceChildren();
    if (!servers.length) {
      const empty = document.createElement("div");
      empty.className = "tool-catalog-empty";
      empty.textContent = "未配置 MCP server。请先在 MCP 配置文件中添加本地 server。";
      list.append(empty);
    } else {
      servers.forEach((server) => {
        const card = document.createElement("article");
        card.className = `tool-mcp-server${server.connected ? " is-connected" : ""}${server.enabled === false || server.supported === false ? " is-disabled" : ""}`;
        const copy = document.createElement("div");
        copy.className = "tool-mcp-server-copy";
        const name = document.createElement("strong");
        name.textContent = server.name || server.id || "MCP server";
        const meta = document.createElement("small");
        meta.textContent = [
          server.id,
          server.transport || "stdio",
          server.supported === false ? "当前版本不支持此传输" : server.connected ? `已连接 · ${server.tool_count || 0} tools` : "未连接",
        ].filter(Boolean).join(" · ");
        const command = document.createElement("code");
        command.textContent = server.command || "未配置命令";
        command.title = server.command || "";
        copy.append(name, meta, command);

        const action = document.createElement("button");
        action.type = "button";
        action.className = `mini-button${server.connected ? "" : " is-primary-control"}`;
        action.dataset.mcpAction = server.connected ? "disconnect" : "connect";
        action.dataset.serverId = server.id || "";
        action.textContent = server.connected ? "断开" : "连接";
        action.disabled = !server.id || server.enabled === false || server.supported === false;
        action.title = server.enabled === false ? "该 server 在配置中已禁用。" : server.supported === false ? "当前仅支持 stdio 传输。" : "";
        card.append(copy, action);
        list.append(card);
      });
    }
  }
  if (select) {
    const previous = select.value;
    select.replaceChildren();
    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = servers.some((server) => server.connected) ? "选择已连接 server" : "无已连接 server";
    select.append(emptyOption);
    servers.filter((server) => server.connected).forEach((server) => {
      const option = document.createElement("option");
      option.value = server.id;
      option.textContent = `${server.name || server.id} · ${server.tool_count || 0} tools`;
      select.append(option);
    });
    if ([...select.options].some((option) => option.value === previous)) {
      select.value = previous;
    }
  }
}

async function refreshMcpServers({ silent = true } = {}) {
  const button = actionButtons.get("mcp-servers-refresh");
  if (!silent) {
    setBusy(button, true, "刷新中");
    setMcpServerStatus("正在读取 MCP server 状态…");
  }
  try {
    const response = await requestJson("/api/mcp/servers");
    mcpServerRegistry = {
      servers: Array.isArray(response?.servers) ? response.servers : [],
      config_path: response?.config_path || "",
    };
    renderMcpServers(mcpServerRegistry);
    const connected = mcpServerRegistry.servers.filter((server) => server.connected).length;
    setMcpServerStatus(
      `${mcpServerRegistry.servers.length} 个 server · ${connected} 个已连接${mcpServerRegistry.config_path ? ` · ${mcpServerRegistry.config_path}` : ""}`,
    );
    return mcpServerRegistry;
  } catch (error) {
    setMcpServerStatus(`MCP 状态加载失败：${error.message}`, { error: true });
    if (!silent) {
      setMcpOutput(`MCP 状态加载失败：${error.message}`, { error: true });
    }
    return null;
  } finally {
    if (!silent) {
      setBusy(button, false);
    }
  }
}

async function onMcpServerListClick(event) {
  const button = event.target.closest("[data-mcp-action][data-server-id]");
  if (!button) {
    return;
  }
  const serverId = button.dataset.serverId;
  const action = button.dataset.mcpAction;
  if (!serverId || !["connect", "disconnect"].includes(action)) {
    return;
  }
  if (action === "connect" && !window.confirm(
    `确认连接 MCP server “${serverId}”？\n\n连接可能启动配置中的本地进程；此操作不会自动调用任何工具。`,
  )) {
    return;
  }
  if (!activeSessionId || !activeChatRoomId) {
    setMcpOutput("请先选择当前会话和聊天室。", { error: true });
    return;
  }
  setBusy(button, true, action === "connect" ? "连接中" : "断开中");
  setMcpOutput(`${action === "connect" ? "正在连接" : "正在断开"} ${serverId}…`);
  try {
    const response = await requestJson(
      `/api/mcp/servers/${encodeURIComponent(serverId)}/${action}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: activeSessionId, chat_room_id: activeChatRoomId }),
      },
    );
    setMcpOutput(response);
    if (response?.pending_call_id) await refreshPendingApprovals();
    await refreshMcpServers({ silent: true });
  } catch (error) {
    setMcpOutput(`${action === "connect" ? "连接" : "断开"}失败：${error.message}`, { error: true });
  } finally {
    setBusy(button, false);
  }
}

async function runMcpCall(event) {
  const button = event?.currentTarget || actionButtons.get("mcp-call");
  const serverId = document.querySelector('[data-role="mcp-call-server"]')?.value?.trim() || "";
  const tool = document.querySelector('[data-role="mcp-call-tool"]')?.value?.trim() || "";
  const rawArguments = document.querySelector('[data-role="mcp-call-arguments"]')?.value?.trim() || "{}";
  if (!serverId || !tool) {
    setMcpOutput("请选择已连接的 server，并填写工具名。", { error: true });
    return;
  }
  if (!activeSessionId || !activeChatRoomId) {
    setMcpOutput("请先选择当前会话和聊天室。", { error: true });
    return;
  }
  let argumentsValue;
  try {
    argumentsValue = JSON.parse(rawArguments);
  } catch (error) {
    setMcpOutput(`Arguments JSON 无效：${error.message}`, { error: true });
    return;
  }
  const confirmation = [
    "确认提交 MCP 工具调用？后端会核对权限，必要时再请求审批。",
    `server: ${serverId}`,
    `tool: ${tool}`,
    `arguments:\n${JSON.stringify(argumentsValue, null, 2)}`,
  ].join("\n\n");
  if (!window.confirm(confirmation)) {
    setMcpOutput("已取消 MCP 工具调用。");
    return;
  }
  setBusy(button, true, "调用中");
  setMcpOutput(`正在调用 ${serverId}/${tool}…`);
  try {
    const response = await requestJson("/api/mcp/call", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        server_id: serverId, tool, arguments: argumentsValue,
        session_id: activeSessionId, chat_room_id: activeChatRoomId,
      }),
    });
    setMcpOutput(response);
    if (response?.pending_call_id) await refreshPendingApprovals();
  } catch (error) {
    setMcpOutput(`MCP 调用失败：${error.message}`, { error: true });
  } finally {
    setBusy(button, false);
  }
}

function renderToolInventoryCatalogStatus(catalog) {
  const summarize = (items) => {
    const total = items.length;
    const executable = items.filter((item) => item?.executable_now === true).length;
    if (total === 0) {
      return { executable, text: "无条目" };
    }
    if (executable === 0) {
      return {
        executable,
        text: `可执行 0/${total}`,
        title: `已收录 ${total} 项，当前不可执行`,
      };
    }
    return { executable, text: `可执行 ${executable}/${total}` };
  };

  TOOL_GROUP_DEFS.forEach((def) => {
    const summary = summarize(toolGroupItems(catalog || {}, def, ""));
    const status = document.querySelector(`[data-role="tool-inventory-status-${def.key}"]`);
    if (!status) {
      return;
    }
    status.textContent = summary.text;
    status.title = summary.title || "";
    status.classList.toggle("is-online", summary.executable > 0);
    status.classList.toggle("is-offline", summary.executable === 0);
  });

  const items = flattenToolCatalog(catalog);
  const computeRow = document.querySelector('[data-tool-inventory="compute-use"]');
  if (!computeRow) {
    return;
  }
  const summary = summarize(items.filter((item) => String(item?.id || "").toLowerCase().startsWith("computer.")));
  const status = computeRow.querySelector(".tool-inventory-status");
  const button = computeRow.querySelector('[data-action="tool-inventory-manage"]');
  if (status) {
    status.textContent = summary.text;
    status.title = summary.title || "";
    status.classList.toggle("is-online", summary.executable > 0);
    status.classList.toggle("is-offline", summary.executable === 0);
  }
  if (button) {
    button.textContent = "管理";
  }
}

async function captureDesktop() {
  const button = actionButtons.get("capture");
  setBusy(button, true, "采集中");
  try {
    const capture = await requestJson("/api/capture", { method: "POST" });
    setVisionPreview(capture);
    addMessage({
      author: "系统视觉 Agent",
      text: `已保存最新桌面截图：${capture.path}`,
      kind: "bot",
      icon: "inner-vision",
    });
  } catch (error) {
    addMessage({
      author: "系统视觉 Agent",
      text: `截图失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
  }
}

async function runStability() {
  const button = actionButtons.get("stability-run");
  setBusy(button, true, "测试中");
  try {
    const result = await requestJson("/api/stability/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dry_run: true }),
    });
    setText("stability.mode", `${result.status} / ${result.total_checks} 项`);
    const first = result.matrix.scenarios[0];
    const point = first?.points?.find((item) => item.resolution === "fhd-100") ?? first?.points?.[0];
    const summary = point
      ? `${first.target} ${first.action} -> ${point.resolution} 坐标 (${point.x}, ${point.y})`
      : "稳定性矩阵已生成。";
    addMessage({
      author: "系统工具执行 Agent",
      text: `${summary}。当前为安全预演，不执行真实点击。`,
      kind: "bot",
      icon: "result",
    });
  } catch (error) {
    addMessage({
      author: "稳定性测试",
      text: `测试失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
  }
}

async function runClosedLoop() {
  const button = actionButtons.get("closed-loop");
  setBusy(button, true, "闭环中");
  try {
    const result = await requestJson("/api/computer-use/closed-loop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenario: "desktop-icon-left-click",
        execute: false,
        confirm_after: true,
        roi_radius: 64,
      }),
    });
    const summary = `${result.target} ${result.action} -> (${result.point.x}, ${result.point.y})，ROI ${result.roi.width}x${result.roi.height}`;
    addMessage({
      author: "视觉键鼠闭环",
      text: `${summary}。当前为安全预演，前后截图已完成。`,
      kind: "bot",
      icon: "monitor-on",
    });
  } catch (error) {
    addMessage({
      author: "视觉键鼠闭环",
      text: `闭环失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
  }
}

async function runSafeClickTest() {
  const button = actionButtons.get("safe-click-test");
  setBusy(button, true, "点击中");
  try {
    const result = await requestJson("/api/computer-use/safe-click-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        startup_delay_ms: 900,
        marker_timeout_ms: 3500,
        layout: "random",
        use_visual_grounding: false,
      }),
    });
    const clickPoint = result.vision?.point ?? result.window.click_point;
    const source = result.vision?.source ?? "geometry-fallback";
    const summary = result.marker.hit
      ? `真实鼠标点击命中测试窗口，目标数字 ${result.target_number}，${source} 点击点 (${clickPoint.x}, ${clickPoint.y})。`
      : `真实鼠标点击未命中，目标数字 ${result.target_number}，${source} 点击点 (${clickPoint.x}, ${clickPoint.y})。`;
    addMessage({
      author: "真实输入测试",
      text: summary,
      kind: result.marker.hit ? "bot" : "thought",
      icon: result.marker.hit ? "success" : "fail",
    });
  } catch (error) {
    addMessage({
      author: "真实输入测试",
      text: `执行失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
  }
}

async function runSafeIsolatedInputTest(kind, button) {
  const specs = {
    "context-menu": {
      endpoint: "/api/computer-use/safe-context-menu",
      busy: "右键中",
      label: "隔离右键菜单",
    },
    "drag-select": {
      endpoint: "/api/computer-use/safe-drag-select",
      busy: "拖拽中",
      label: "隔离拖拽选择",
    },
  };
  const spec = specs[kind];
  if (!spec) {
    return;
  }
  setBusy(button, true, spec.busy);
  const evidenceStatus = document.querySelector('[data-role="vision-window-evidence-status"]');
  if (evidenceStatus) {
    evidenceStatus.textContent = `${spec.label}执行中`;
  }
  try {
    const result = await requestJson(spec.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        execute: true,
        layout: "random",
        startup_delay_ms: 300,
        startup_timeout_ms: 4000,
        marker_timeout_ms: 6000,
      }),
    });
    const hit = result?.marker?.hit === true;
    const coordinates = kind === "context-menu"
      ? `菜单点 (${result?.menu_point?.x ?? "-"}, ${result?.menu_point?.y ?? "-"})，选项点 (${result?.menu_item_point?.x ?? "-"}, ${result?.menu_item_point?.y ?? "-"})`
      : `起点 (${result?.start?.x ?? "-"}, ${result?.start?.y ?? "-"})，终点 (${result?.end?.x ?? "-"}, ${result?.end?.y ?? "-"})`;
    const failure = result?.input_error ? `；输入错误：${result.input_error}` : "";
    const summary = `${spec.label}${hit ? "命中" : "未命中"}，目标数字 ${result?.target_number ?? "-"}，${coordinates}${failure}。`;
    if (evidenceStatus) {
      evidenceStatus.textContent = `${spec.label} · ${hit ? "命中" : result?.status || "未命中"}`;
    }
    addMessage({
      author: "真实输入测试",
      text: summary,
      kind: hit ? "bot" : "thought",
      icon: hit ? "success" : "fail",
    });
  } catch (error) {
    if (evidenceStatus) {
      evidenceStatus.textContent = `${spec.label}失败`;
    }
    addMessage({
      author: "真实输入测试",
      text: `${spec.label}执行失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
  }
}

async function runComputerUseProfile() {
  const button = actionButtons.get("profile-run");
  setBusy(button, true, "分析中");
  try {
    const result = await requestJson("/api/computer-use/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenario: "desktop-icon-left-click",
        execute: false,
        confirm_after: true,
        roi_radius: 64,
        after_delay_ms: 120,
      }),
    });
    renderProfile(result);
    addMessage({
      author: "性能分析",
      text: `视觉键鼠链路总耗时 ${result.total_elapsed_ms}ms，主要阶段见测试实验室。`,
      kind: "bot",
      icon: "loading",
    });
  } catch (error) {
    addMessage({
      author: "性能分析",
      text: `耗时分析失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
  }
}

function clearComposerNotice(kind) {
  if (document.querySelector('[data-role="composer-notice"]')?.dataset.kind === kind) composerNotice("");
}

function composerNotice(message, error = false, kind = "") {
  const notice = document.querySelector('[data-role="composer-notice"]');
  if (!notice) return;
  clearTimeout(composerNoticeTimer);
  notice.hidden = !message;
  notice.dataset.kind = kind;
  notice.textContent = message;
  notice.classList.toggle("is-error", error);
  if (message) composerNoticeTimer = setTimeout(() => { notice.hidden = true; }, error ? 8000 : 4000);
}

function onComposerKeydown(event) {
  if (event.isComposing || composerComposing || event.keyCode === 229 || event.defaultPrevented) return;
  if (event.key === "Enter") {
    if (event.shiftKey) { closeSlashPopover(); return; }
    event.preventDefault();
    if (!event.repeat) submitComposer();
    return;
  }
  slashHandleKeydown(event.target, event);
}

function submitComposer() {
  if (composerComposing || window.CoolzhuChatExperience?.changingEnvironment) return;
  if (activeChatAbortController || activeServerTurnId) {
    composerNotice("正在回复，草稿已保留。请等待回复完成或点击「停止回复」。", false, "busy");
    return;
  }
  const input = document.querySelector('[data-role="message-input"]');
  if (!input) return;
  const parsed = slashParse(input.value);
  if (parsed && parsed.mode !== "unknown") {
    if (!slashState.open || slashState.value !== input.value) renderSlashPopover(input);
    chooseSlashItem(input, parsed);
    return;
  }
  closeSlashPopover();
  void sendMessage();
}

function reportConsoleActivity() {
  const invoke = tauriInvoke();
  const busy = Boolean(activeChatAbortController || activeServerTurnId || desktopTasksRunning);
  if (!invoke || reportedConsoleBusy === busy) return;
  reportedConsoleBusy = busy;
  invoke("report_console_activity", { busy }).catch(() => { reportedConsoleBusy = null; });
}

async function stopComposerReply() {
  const stop = actionButtons.get("stop-reply");
  if (!activeChatAbortController || !stop || stop.disabled) return;
  const controller = activeChatAbortController;
  stop.disabled = true;
  stop.querySelector('[data-role="stop-reply-label"]').textContent = "正在停止…";
  try {
    await interruptActiveChatTurn({ reason: "user", waitForDone: true });
  } finally {
    if (activeChatAbortController === controller) setSendButtonRunning(true);
  }
}

function assertComposerSubmissionCurrent(submission, signal) {
  if (signal.aborted || activeChatInterruptPending || !projectRequestScopeCurrent(submission.scope)
      || activeChatRoomId !== submission.roomId || activeComposerDraft !== submission.draft) {
    throw new DOMException("发送已取消", "AbortError");
  }
  if (submission.attachments.some(item => !submission.draft.attachments.includes(item))) {
    throw new Error("附件列表已更改，请核对后重新发送");
  }
}

async function sendMessage({ replaceActive = false, transcript = null } = {}) {
  if (window.CoolzhuChatExperience?.changingEnvironment || document.querySelector(".chat-member-picker[open]")) return;
  const draft = activeComposerDraft;
  if (!draft || !activeChatRoomId || draft.key !== composerDraftKey()) {
    composerNotice("请先打开聊天室，等待加载完成。");
    return;
  }
  const input = document.querySelector('[data-role="message-input"]');
  const realtime = transcript !== null;
  const text = String(transcript ?? input?.value ?? "").trim();
  if (!realtime && draft.missing) {
    composerNotice("请重新选择缺失的附件，或点击「放弃这些附件」后再发送。", true, "missing");
    return;
  }
  if (!text && (realtime || (!selectedMessageIds.size && !draft.attachments.length))) {
    input?.focus();
    return;
  }
  // 在第一个 await 之前确定投递内容。实时语音不消费手工输入的文字、引用或文件。
  const recipients = document.querySelector('[data-role="chat-recipient-names"]');
  const submission = {
    draft, realtime, version: draft.version, scope: projectRequestScope(), roomId: activeChatRoomId,
    sessionId: activeSessionId, targetIds: [...getSelectedAgentIds()],
    targetLabel: recipients?.title || recipients?.textContent || "已选对象",
    references: realtime ? [] : Array.from(selectedMessageIds),
    attachments: realtime ? [] : [...draft.attachments],
    nativePanel: chatToolWindowId === "browser" && chatRightRailTab === "tools"
      && chatLayoutRailOpen("right") && activeBrowserHostName === "nativePanel",
  };
  if (activeChatAbortController || activeServerTurnId) {
    if (!replaceActive) { composerNotice("正在回复，草稿已保留。"); return; }
    const terminal = await interruptActiveChatTurn({
      reason: "replace",
      waitForDone: true,
    });
    if (!terminal?.status || !["interrupted", "completed", "failed"].includes(terminal.status)
        || activeChatAbortController || draft !== activeComposerDraft || !projectRequestScopeCurrent(submission.scope)) {
      return;
    }
  }
  const targetError = agentTargetSelectionError(submission.targetIds);
  if (targetError) {
    addMessage({ author: "发送对象", text: targetError, kind: "thought", icon: "warn-log" });
    if (!document.querySelector('.environment-popover[aria-label="选择发送对象"]')) focusChatAgentTargets();
    return;
  }
  composerNotice("");
  const scope = chatViewScope("send");
  if (!scope.workspaceId) {
    addMessage({ author: "消息分发", text: "工程信息尚未就绪，请刷新后再试。", kind: "thought", icon: "warn-log" });
    return;
  }
  const abortController = new AbortController();
  activeChatAbortController = abortController;
  pendingComposerSubmission = submission;
  activeServerTurnId = null;
  activeChatTurnScope = null;
  activeChatStreamPromise = null;
  activeChatInterruptPromise = null;
  activeChatInterruptPending = false;
  activeChatLocalAbortReason = null;
  activeChatTurnReadyPromise = new Promise((resolve) => {
    activeChatTurnReadyResolve = resolve;
  });
  setSendButtonRunning(true);
  triggerComposerSignalWave();
  let payload = null;
  let terminal;
  try {
    const pendingAttachments = await uploadComposerAttachments(submission, abortController.signal);
    assertComposerSubmissionCurrent(submission, abortController.signal);
    if (!scope.sameRoom()) return;
    payload = {
      client_message_id: window.CoolzhuChatDelivery.newId(),
      expected_workspace_id: scope.workspaceId,
      session_id: submission.sessionId,
      chat_room_id: submission.roomId,
      target_agent_ids: submission.targetIds,
      // 冻结当前可见页面的后端选择，实际宿主身份及权限仍由服务端核验。
      native_browser_panel: submission.nativePanel,
      text,
      selected_message_ids: submission.references,
      attachments: [...attachmentsFromText(text), ...pendingAttachments],
    };
    submission.payload = payload;
    activeChatTurnScope = scope;
    // 通道只在提交前选择一次。响应丢失、解析失败、渲染异常都不能再次提交。
    activeChatStreamPromise = typeof ReadableStream === "undefined"
      ? sendMessageFallback(payload, scope)
      : streamChat(payload, { signal: abortController.signal });
    terminal = await activeChatStreamPromise;
  } catch (error) {
    if (!scope.current()) return;
    if (error?.name === "AbortError") {
      if (!payload) {
        composerNotice("已停止发送，草稿和附件已保留。");
        return;
      }
      const reason = activeChatLocalAbortReason === "server-interrupt-request-failed"
        ? "服务端中断请求失败，仅停止浏览器本地接收；服务端 turn 可能仍在运行"
        : activeChatLocalAbortReason === "local-before-turn"
          ? "服务端 turn 尚未建立，仅停止浏览器本地接收"
          : "页面或网络中断";
      addMessage({
        author: "消息分发",
        text: `本轮回复已停止展示（${reason}）。`,
        kind: "thought",
        icon: "warn-log",
      });
      return;
    }
    if (activeChatInterruptPending && !activeServerTurnId) {
      activeChatLocalAbortReason = "local-before-turn";
      addMessage({
        author: "消息分发",
        text: "本轮回复未建立服务端 turn，仅停止浏览器本地接收。",
        kind: "thought",
        icon: "warn-log",
      });
      return;
    }
    if (!payload) {
      composerNotice(error.message, true);
      return;
    }
    await reportChatDeliveryFailure(scope, payload, error);
    return;
  } finally {
    if (scope.current()) clearChatStreamingMarkers();
    if (activeChatAbortController === abortController) {
      if (pendingComposerSubmission === submission) pendingComposerSubmission = null;
      clearComposerNotice("busy");
      activeChatTurnReadyResolve?.(activeServerTurnId);
      activeChatTurnReadyResolve = null;
      activeChatAbortController = null;
      activeServerTurnId = null;
      activeChatTurnScope = null;
      activeChatStreamPromise = null;
      activeChatTurnReadyPromise = null;
      activeChatInterruptPromise = null;
      activeChatInterruptPending = false;
      activeChatLocalAbortReason = null;
      setSendButtonRunning(false);
      chatHistorySync?.resume();
    }
  }
  if (scope.current()) await refreshAfterChat(scope, terminal);
}

async function reportChatDeliveryFailure(scope, payload, error) {
  window.CoolzhuChatExperience?.streamEvent("error", {});
  let message = error.message || "发送失败";
  if (!error.rejected) {
    const receipt = await requestJson(window.CoolzhuChatDelivery.receiptUrl(payload)).catch(() => null);
    if (!scope.current()) return;
    if (receipt?.run_id) acceptComposerSubmission(payload);
    message = receipt?.run_id
      ? "服务端已接收本轮消息，运行编号 " + receipt.run_id + "。请刷新查看进度。"
      : "无法确认服务端是否已接收本轮消息，请先刷新核对。未自动重发。";
  }
  addMessage({ author: "消息分发", text: message, kind: "thought", icon: "warn-log" });
}

async function refreshAfterChat(scope, terminal) {
  // 刷新失败不能改变已确认的执行结果，也不能阻止其他独立查询。
  const updates = [refreshActiveBeads(), refreshChatCollaboration(scope.chat_room_id)];
  if (terminal?.tasks) {
    updates.push(refreshGoals());
    updates.push(Promise.resolve().then(() => {
      if (scope.current()) renderTaskList(terminal.tasks);
    }));
  }
  const results = await Promise.allSettled(updates);
  if (scope.current() && results.some(result => result.status === "rejected")) {
    addMessage({ author: "消息分发", text: "本轮已结束，部分面板刷新失败，请稍后刷新。", kind: "thought", icon: "warn-log" });
  }
}

async function interruptActiveChatTurn({ reason = "user", waitForDone = true } = {}) {
  if (activeChatInterruptPromise) {
    return activeChatInterruptPromise;
  }
  const controller = activeChatAbortController;
  if (!controller) {
    return null;
  }
  const readyPromise = activeChatTurnReadyPromise;
  const run = async () => {
    activeChatInterruptPending = true;
    let turnId = activeServerTurnId;
    if (!turnId && !activeChatStreamPromise) {
      activeChatLocalAbortReason = "local-before-turn";
      controller.abort();
      return { status: "local_only", outcome: "upload_cancelled" };
    }
    if (!turnId && readyPromise) {
      let timer = null;
      const timeout = new Promise((resolve) => {
        timer = window.setTimeout(() => resolve(null), CHAT_TURN_START_TIMEOUT_MS);
      });
      turnId = await Promise.race([readyPromise, timeout]);
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    }
    if (!turnId) {
      activeChatInterruptPending = false;
      activeChatLocalAbortReason = "local-before-turn";
      controller.abort();
      return { status: "local_only", outcome: "turn_not_started" };
    }
    const scope = activeChatTurnScope || {
      session_id: activeSessionId,
      chat_room_id: activeChatRoomId,
    };
    let response;
    try {
      response = await requestJson("/api/chat/turn/interrupt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: scope.session_id,
          chat_room_id: scope.chat_room_id,
          turn_id: turnId,
        }),
      });
      activeChatInterruptPending = false;
    } catch (error) {
      activeChatInterruptPending = false;
      activeChatLocalAbortReason = "server-interrupt-request-failed";
      controller.abort();
      return { status: "local_only", outcome: "interrupt_request_failed", error };
    }
    if (waitForDone && activeChatStreamPromise) {
      const done = await activeChatStreamPromise.catch(() => null);
      if (done?.status && ["interrupted", "completed", "failed"].includes(done.status)) {
        return done;
      }
      return { ...response, status: "unknown", outcome: "stream_terminal_event_missing" };
    }
    return response;
  };
  const promise = run();
  activeChatInterruptPromise = promise;
  try {
    return await promise;
  } finally {
    if (activeChatInterruptPromise === promise) {
      activeChatInterruptPromise = null;
    }
  }
}

function triggerComposerSignalWave() {
  const composer = document.querySelector(".composer");
  if (!composer) return;
  composer.classList.remove("signal-wave");
  void composer.offsetWidth;
  composer.classList.add("signal-wave");
  window.setTimeout(() => composer.classList.remove("signal-wave"), 460);
}

// 服务端接纳后再清空本次内容。上传或提交被拒绝时保留草稿。
function acceptComposerSubmission(payload) {
  const submission = pendingComposerSubmission;
  if (!submission || submission.payload !== payload) return;
  submission.accepted = true;
  pendingComposerSubmission = null;
  if (submission.realtime) return;
  const input = document.querySelector('[data-role="message-input"]');
  resetComposerSelection(input, submission);
}

async function streamChat(payload, { signal } = {}) {
  const scope = activeChatTurnScope;
  return window.CoolzhuChatDelivery.stream(payload, signal, event => {
    if (event.event === "started" || event.event === "done") acceptComposerSubmission(payload);
    // 即使已切房，仍要唤醒等待 turn_id 的中断操作。
    if (event.event === "started" || scope.current()) handleChatStreamEvent(event);
  });
}

function handleChatStreamEvent({ event, data }) {
  if (event === "started") {
    const turnId = String(data?.turn_id || "").trim();
    if (turnId) {
      activeServerTurnId = turnId;
      activeChatTurnScope = activeChatTurnScope || {
        session_id: activeSessionId,
        chat_room_id: activeChatRoomId,
      };
      // 停止点击若早于 started，interruptActiveChatTurn 正在等待此 Promise；
      // 这里解析后会在同一轮微任务中发送唯一的 interrupt POST，不再重复发起。
      activeChatTurnReadyResolve?.(turnId);
      activeChatTurnReadyResolve = null;
    }
    if (activeChatTurnScope?.current?.() !== false) window.CoolzhuChatExperience?.streamEvent(event, data);
    return data;
  }
  if (window.CoolzhuChatExperience?.streamEvent(event, data)) return data;
  if (event === "message" || event === "message_start" || event === "message_replace") {
    if (isGoalPhaseMessage(data)) {
      refreshOpenGoalTaskChain(data.goal_id || data.goalId);
      return data;
    }
    if (event === "message_start" && realtimeFullStreamOperational()) {
      realtimeTurn.messageId = data.id || realtimeTurn.messageId;
    }
    upsertMessage(data, { streaming: event === "message_start" });
    return data;
  }
  if (event === "message_delta") {
    commitRealtimeAssistantDelta(data);
    appendMessageText(data.id, data.delta);
    return data;
  }
  if (event === "message_done") {
    if (data?.kind === "reasoning") {
      upsertMessage(data, { streaming: false });
      return data;
    }
    if (!shouldRenderCompletedMessage(data)) {
      return data;
    }
    upsertMessage(data, { streaming: false });
    flushRealtimeAssistantSpeech(data);
    maybeAutoSpeakRealtimeReply(data);
    return data;
  }
  if (event === "done") {
    if (["completed", "interrupted", "failed"].includes(data?.status)) {
      clearChatStreamingMarkers();
    }
    if (data?.status === "interrupted") {
      addMessage({
        author: "消息分发",
        text: "本次回复已中断；服务端已停止后续模型轮次、工具派发与后续写回。",
        kind: "thought",
        icon: "warn-log",
      });
    } else if (data?.status === "failed") {
      addMessage({
        author: "消息分发",
        text: "本轮任务未完成，详情见回复与运行轨迹。",
        kind: "thought",
        icon: "error-log",
      });
    }
    return data;
  }
  if (event === "error") {
    clearChatStreamingMarkers();
    addMessage({
      author: "消息分发",
      text: data.message || "流式消息处理失败",
      kind: "thought",
      icon: "error-log",
    });
    return data;
  }
  return data;
}

function shouldRenderCompletedMessage(message, { includeReasoning = false } = {}) {
  if (!message) {
    return false;
  }
  if (isGoalPhaseMessage(message)) {
    return false;
  }
  const kind = String(message?.kind ?? kindForMessage(message || {})).trim().toLowerCase().replaceAll("_", "-");
  const reasoning = kind === "reasoning";
  const toolCall = ["tool-call", "tool-summary", "tool-result", "computer-use", "vision-computer-use"].includes(kind)
    || String(message.role || "").trim().toLowerCase() === "tool";
  if (reasoning && !includeReasoning) {
    return false;
  }
  return !toolCall;
}

function isSpeakableAssistantReplyForTts(message) {
  if (!message || !shouldRenderCompletedMessage(message) || isGoalPhaseMessage(message)) {
    return false;
  }
  const kind = String(message.kind || "").toLowerCase();
  const blockedKinds = new Set([
    "reasoning",
    "tool-call",
    "tool-summary",
    "tool-result",
    "approval-result",
    "computer-use",
    "vision-computer-use",
    "goal-phase",
    "task-summary",
    "scheduled-task",
    "fusion-brief",
    "fusion-result",
    "fusion-status",
    "fusion-plan",
  ]);
  if (blockedKinds.has(kind)) {
    return false;
  }
  if (kind === "assistant-reply" || kind === "assistant-fallback") {
    return true;
  }
  return message.role === "assistant" || kind === "";
}

async function waitForRealtimeStreamingTtsOutcome(messageId) {
  await realtimeTurn.ttsTail.catch(() => {});
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (realtimeTtsChunkPlaying || realtimeTtsChunkQueue.length > 0) {
      await Promise.race([
        realtimeTtsDrainPromise.catch(() => {}),
        new Promise((resolve) => window.setTimeout(resolve, 1500)),
      ]);
      continue;
    }
    if (realtimeTurn.streamingFailedMessageIds.has(messageId)) return "failed";
    if (realtimeTurn.streamingCancelledMessageIds.has(messageId)) return "cancelled";
    const expectedSegments = realtimeTurn.streamingExpectedSegments.get(messageId) || 0;
    const playedSegments = realtimeTurn.streamingPlayedSegments.get(messageId)?.size || 0;
    if (
      expectedSegments > 0
      && playedSegments >= expectedSegments
      && realtimeTurn.streamedMessageIds.has(messageId)
    ) {
      return "played";
    }
    await new Promise((resolve) => window.setTimeout(resolve, 100));
  }
  const expectedSegments = realtimeTurn.streamingExpectedSegments.get(messageId) || 0;
  const playedSegments = realtimeTurn.streamingPlayedSegments.get(messageId)?.size || 0;
  return expectedSegments > 0
    && playedSegments >= expectedSegments
    && realtimeTurn.streamedMessageIds.has(messageId)
    ? "played"
    : "failed";
}

async function maybeAutoSpeakRealtimeReply(message) {
  // 只在用户主动开启的实时语音模式中自动朗读。
  if (!audioRealtimeAutoTtsEnabled || (!audioRealtimeRunning && !audioRealtimeAwaitingReplyTts)) {
    return;
  }
  if (!isSpeakableAssistantReplyForTts(message)) {
    return;
  }
  const messageId = message.id || `${message.author || "assistant"}:${message.created_at || ""}:${message.content || ""}`;
  if (realtimeTurn.streamingAttemptedMessageIds.has(messageId)) {
    const streamingOutcome = await waitForRealtimeStreamingTtsOutcome(messageId);
    if (streamingOutcome === "played") {
      audioRealtimeSpokenMessageIds.add(messageId);
      audioRealtimeAwaitingReplyTts = false;
      audioRealtimeResumeAfterTts = false;
      audioRealtimeAutoTtsEnabled = realtimeSessionRunning || audioRealtimeRunning;
      return;
    }
    if (streamingOutcome === "cancelled") {
      audioRealtimeAwaitingReplyTts = false;
      audioRealtimeResumeAfterTts = false;
      return;
    }
  }
  if (audioRealtimeSpokenMessageIds.has(messageId)) {
    return;
  }
  const text = sanitizeAssistantMessageTextForTts(message.content);
  if (!text) {
    return;
  }
  try {
    await ttsSpeakText(text, {
      source: "realtime-auto",
      voice: selectedTtsVoice,
      segmented: true,
      // 增量流式播放失败时必须回落到可确认播放完成的普通 TTS。
      preferStreaming: false,
    });
    audioRealtimeSpokenMessageIds.add(messageId);
  } catch (error) {
    showSttStatus("实时朗读失败: " + error.message);
  } finally {
    if (audioRealtimeAwaitingReplyTts) {
      const shouldResumeListening = audioRealtimeResumeAfterTts && realtimeSessionRunning;
      audioRealtimeAwaitingReplyTts = false;
      audioRealtimeResumeAfterTts = false;
      audioRealtimeAutoTtsEnabled = audioRealtimeRunning || shouldResumeListening;
      if (shouldResumeListening) {
        await refreshRealtimeSessionStatus();
        if (realtimeSessionRunning) {
          await audioRealtimeStart({ backendStarted: true, status: realtimeSessionStatus });
        }
      }
    }
  }
}

function isGoalPhaseMessage(message) {
  if (!message) {
    return false;
  }
  const id = String(message.id || "");
  const author = String(message.author || "").toLowerCase();
  const target = String(message.target || "").toLowerCase();
  const kind = String(message.kind || "").toLowerCase();
  return Boolean(message.goalId || message.goal_id || message.goalTransient)
    || id.startsWith("msg-goal-")
    || id.startsWith("goal-event-")
    || kind === "goal-phase"
    || author.includes("goal phase")
    || target.includes("goal phase");
}

async function sendMessageFallback(payload, scope) {
  window.CoolzhuChatExperience?.streamEvent("started", {});
  const result = await requestJson("/api/chat/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  acceptComposerSubmission(payload);
  if (scope.current()) {
    for (const message of result.messages || []) {
      if (shouldRenderCompletedMessage(message)) upsertMessage(message, { sessionId: message.session_id || scope.session_id });
      else window.CoolzhuChatExperience?.intercept(message);
    }
    window.CoolzhuChatExperience?.streamEvent("done", result);
  }
  return result;
}

function resetComposerSelection(input, submission) {
  if (submission.draft !== activeComposerDraft) return;
  if (input && submission.version === activeComposerDraft.version) {
    input.value = "";
    saveComposerDraft();
    closeSlashPopover();
  }
  releaseAttachments(activeComposerDraft, submission.attachments);
  renderComposerAttachments();
  for (const id of submission.references) selectedMessageIds.delete(id);
  document.querySelectorAll(".message.is-selected").forEach(node => {
    if (!selectedMessageIds.has(node.dataset.messageId)) node.classList.remove("is-selected");
  });
  updateReferenceSelection();
}

async function refreshActiveBeads() {
  if (!activeSessionId) {
    return;
  }
  await loadSessionBeads(activeSessionId);
}

function renderAgentOptions(agents, activeIds) {
  const container = document.querySelector('[data-role="agent-targets"]');
  if (!container) {
    return;
  }
  container.replaceChildren();
  agents.forEach((agent) => {
    const label = document.createElement("label");
    label.className = agent.fusion ? "agent-cb fusion-team-target" : "agent-cb";
    const avatarPath = avatarForSession(sessionById(agent.id) || agent);
    if (avatarPath) {
      label.classList.add("has-avatar");
      label.style.setProperty("--agent-theme", avatarThemeForPath(avatarPath));
    }
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = agent.id;
    checkbox.checked = activeIds.includes(agent.id);
    label.append(checkbox);
    if (avatarPath) {
      const img = document.createElement("img");
      img.src = avatarUrl(avatarPath);
      img.alt = "";
      label.append(img);
    }
    label.append(` ${agent.name}`);
    container.append(label);
  });
  renderChatRoster();
  updateAgentTriggerText();
  const empty = document.querySelector('[data-role="chat-message-empty-state"][data-start]');
  if (empty) renderChatMessageEmptyState(empty.parentElement);
}

function chatRecipientStorageKey(roomId = activeChatRoomId) {
  const roomKey = encodeURIComponent(String(roomId || "default"));
  return `${chatRecipientStoragePrefix}${activeWorkspaceKey}.${roomKey}`;
}

function readPersistedAgentTargets(roomId = activeChatRoomId) {
  try {
    const stored = localStorage.getItem(chatRecipientStorageKey(roomId));
    if (stored === null) {
      return null;
    }
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) {
      console.warn("发送对象恢复失败：已保存的名单不是数组");
      return undefined;
    }
    return parsed.map(String);
  } catch (error) {
    console.warn("发送对象恢复失败:", error);
    return undefined;
  }
}

function persistAgentTargets(roomId = activeChatRoomId) {
  if (!roomId) {
    return;
  }
  try {
    localStorage.setItem(chatRecipientStorageKey(roomId), JSON.stringify(getSelectedAgentIds()));
  } catch (error) {
    console.warn("发送对象保存失败:", error);
  }
}

function setAgentTargetWarning(message, requiresConfirmation = false) {
  const warning = document.querySelector('[data-role="agent-target-warning"]');
  if (!warning) return;
  warning.textContent = message;
  warning.hidden = !message;
  warning.dataset.requiresConfirmation = String(Boolean(requiresConfirmation));
}

function restoreAgentTargets(agents, fallbackIds = [], roomId = activeChatRoomId) {
  const validIds = new Set((Array.isArray(agents) ? agents : []).map((agent) => String(agent.id)));
  const savedIds = readPersistedAgentTargets(roomId);
  const invalidSavedList = savedIds === undefined;
  const restoredIds = (Array.isArray(savedIds) ? savedIds : []).filter((id) => validIds.has(id));
  const unavailableIds = (Array.isArray(savedIds) ? savedIds : []).filter((id) => !validIds.has(id));
  const fallbackTargets = (Array.isArray(fallbackIds) ? fallbackIds : [])
    .map(String)
    .filter((id) => validIds.has(id));
  // 首次进入沿用可用的默认目标；已有选择即使变空，也不能静默换成别的 Agent。
  const selectedIds = savedIds !== null
    ? restoredIds
    : (fallbackTargets.length ? fallbackTargets : Array.from(validIds).slice(0, 1));
  const selected = new Set(selectedIds);
  document.querySelectorAll('[data-role="agent-targets"] input[type="checkbox"]').forEach((checkbox) => {
    checkbox.checked = selected.has(checkbox.value);
  });
  const warning = invalidSavedList
    ? "之前保存的发送名单已损坏，请重新选择发送对象后再发送。"
    : unavailableIds.length
      ? "之前选择的部分发送对象已不可用。请在此重新确认发送名单后再发送。"
    : selectedIds.length ? "" : "尚未选择发送对象，请先选择。";
  setAgentTargetWarning(warning, invalidSavedList || unavailableIds.length > 0);
  updateAgentTriggerText();
  window.CoolzhuChatExperience?.recipientTargetsChanged(selectedIds);
  if (savedIds === null && roomId && selectedIds.length) persistAgentTargets(roomId);
}

function setAgentTargets(ids) {
  if (!activeChatRoomId || !ids.length || window.CoolzhuChatExperience?.changingEnvironment) return false;
  const available = new Set(sendableTargets().map(target => target.id));
  const checkboxes = Array.from(document.querySelectorAll('[data-role="agent-targets"] input[type="checkbox"]'));
  if (ids.some(id => !available.has(id) || !checkboxes.some(box => box.value === id && !box.disabled))) return false;
  checkboxes.forEach((checkbox) => {
    checkbox.checked = ids.includes(checkbox.value);
  });
  setAgentTargetWarning("");
  updateAgentTriggerText();
  persistAgentTargets(activeChatRoomId);
  window.CoolzhuChatExperience?.recipientTargetsChanged(getSelectedAgentIds());
  return true;
}

// 临时清屏只改变当前视图。清空和删除始终单独核对，不通过补全键执行。

const SLASH_COMMANDS = [
  { name: "session", usage: "/session [会话名]", desc: "列出会话对象，选中并入发送名单" },
  { name: "hide", usage: "/hide", desc: "清屏或恢复显示，不删除记录" },
  { name: "delete", usage: "/delete 序号", desc: "预览并删除一条消息" },
  { name: "clear", usage: "/clear", desc: "核对并清空全部消息与待办" },
];

function sessionCandidates() {
  return (agentRegistry?.agents || []).filter(canSendToAgent);
}

function sessionMatches(query, limit = 8) {
  const needle = String(query || "").toLowerCase();
  return sessionCandidates()
    .map((agent) => {
      const name = agent.name || agent.display_name || "";
      const hay = name.toLowerCase();
      const score = !needle
        ? 10
        : hay === needle
          ? 1000
          : hay.startsWith(needle)
            ? 800
            : hay.includes(needle)
              ? 500 - hay.indexOf(needle)
              : -1;
      return { agent, score };
    })
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.agent);
}

// 输入解析："/" 开头才算命令；/cmd（无空格、完整命令名）与 /cmd arg 都进对应模式。
function slashParse(value) {
  if (!value.startsWith("/")) return null;
  const match = value.match(/^\/(\S*)(?:\s+(.*))?$/s);
  if (!match) return null;
  const cmd = (match[1] || "").toLowerCase();
  const arg = (match[2] ?? "").trim();
  const known = SLASH_COMMANDS.some((command) => command.name === cmd);
  if (known) return { mode: cmd, cmd, arg };
  if (!match[2] && SLASH_COMMANDS.some((command) => command.name.startsWith(cmd))) {
    return { mode: "commands", cmd, arg };
  }
  return { mode: "unknown", cmd, arg };
}

// 使用服务端消息索引，不能把分页位置、临时诊断行或隐藏的消息当作序号。
function messageSeqEntries() {
  if (messagePaging.roomId !== activeChatRoomId) return [];
  const entries = [];
  for (const article of chatMessageList()?.querySelectorAll(".message[data-message-id]") || []) {
    const match = article.querySelector(".message-run-meta")?.textContent.match(/^#([1-9]\d*)\b/);
    if (!match || article.classList.contains("is-screen-hidden")) continue;
    const content = (article.querySelector(".message-content")?.textContent || "").trim();
    const author = article.querySelector("strong")?.textContent?.trim() || "";
    const preview = content || (article.querySelector(".message-attachments") ? "附件消息" : "无文字内容");
    entries.push({seq:match[1], id:article.dataset.messageId, preview, author});
  }
  return entries;
}

function exactMessageEntry(arg) {
  const seq = String(arg).replace(/^#/, "");
  if (!/^[1-9]\d*$/.test(seq)) return null;
  const entries = messageSeqEntries().filter(entry => entry.seq === seq);
  return entries.length === 1 ? entries[0] : null;
}

const slashState = { open:false, value:"", items:[], active:0 };

function assistPopover() {
  return document.querySelector('[data-role="composer-assist-popover"]');
}

function completeSlash(input, value) {
  composerNotice("");
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  saveComposerDraft();
  input.focus();
  renderSlashPopover(input);
}

function assistItem(label, hint, completion, onPick) {
  const option = document.createElement("button");
  option.type = "button";
  option.tabIndex = -1;
  option.className = "assist-item";
  option.dataset.completion = completion || "";
  option.setAttribute("role", "option");
  const strong = document.createElement("b");
  strong.textContent = label;
  option.append(strong);
  if (hint) option.append(document.createTextNode(` ${hint}`));
  option.addEventListener("pointerdown", event => event.preventDefault());
  if (onPick) option.addEventListener("click", onPick);
  else option.setAttribute("aria-disabled", "true");
  return option;
}

function renderSlashPopover(input) {
  const pop = assistPopover();
  if (!pop) return;
  const parsed = slashParse(input.value);
  if (!parsed || composerComposing || activeChatAbortController) {
    closeSlashPopover();
    return;
  }
  const items = [];
  if (parsed.mode === "commands") {
    for (const command of SLASH_COMMANDS.filter(c => c.name.startsWith(parsed.cmd))) {
      const value = `/${command.name}${["session","delete"].includes(command.name) ? " " : ""}`;
      items.push(assistItem(command.usage, command.desc, value, () => completeSlash(input, value)));
    }
  } else if (parsed.mode === "session") {
    for (const agent of sessionMatches(parsed.arg)) {
      const name = agent.name || agent.display_name || agent.id;
      items.push(assistItem(name, agent.model || "", `/session ${name}`, () => applySessionPick(agent, input)));
    }
    if (!items.length) items.push(assistItem("无可选会话", "请检查会话名称"));
  } else if (parsed.mode === "delete") {
    const arg = parsed.arg.replace(/^#/, "");
    const entries = messageSeqEntries().filter(entry => entry.seq.startsWith(arg));
    entries.sort((a, b) => Number(b.seq === arg) - Number(a.seq === arg));
    for (const entry of entries.slice(0, 10)) {
      const value = `/delete ${entry.seq}`;
      items.push(assistItem(`#${entry.seq}`, entry.preview.slice(0, 42), value, () => {
        completeSlash(input, value);
        void runSlashDelete(entry, input);
      }));
    }
    if (!items.length) items.push(assistItem("未找到对应序号", "请核对已显示的消息编号"));
  } else if (parsed.mode === "clear") {
    items.push(assistItem("/clear", "核对后永久删除当前聊天室记录", "/clear", () => void runSlashClear(input)));
  } else if (parsed.mode === "hide") {
    items.push(assistItem("/hide", "暂时隐藏或恢复消息，保留全部记录", "/hide", () => {
      if (parsed.arg) return composerNotice("清屏请直接输入 /hide");
      consumeSlash(input);
      toggleChatView();
    }));
  } else {
    items.push(assistItem(`/${parsed.cmd}`, "未识别命令 · Enter 按原文发送"));
  }
  if (slashState.value !== input.value) slashState.active = 0;
  slashState.open = true;
  slashState.value = input.value;
  slashState.items = items;
  slashState.active = Math.min(slashState.active, Math.max(0, items.length - 1));
  pop.replaceChildren(...items);
  pop.hidden = false;
  input.setAttribute("aria-expanded", "true");
  highlightSlashItem(input);
}

function highlightSlashItem(input) {
  slashState.items.forEach((node, index) => {
    node.id = `composer-option-${index}`;
    const selected = index === slashState.active && node.getAttribute("aria-disabled") !== "true";
    node.classList.toggle("is-active", selected);
    node.setAttribute("aria-selected", String(selected));
    if (selected) input.setAttribute("aria-activedescendant", node.id);
  });
}

function closeSlashPopover() {
  const pop = assistPopover();
  Object.assign(slashState, { open:false, value:"", items:[], active:0 });
  if (pop) pop.hidden = true;
  const input = document.querySelector('[data-role="message-input"]');
  input?.setAttribute("aria-expanded", "false");
  input?.removeAttribute("aria-activedescendant");
}

function chooseSlashItem(input, parsed) {
  if (parsed.mode === "delete") {
    const entry = exactMessageEntry(parsed.arg);
    if (entry) void runSlashDelete(entry, input);
    else composerNotice("请输入完整、已显示的消息序号，例如 /delete 17。", true);
    return;
  }
  if (parsed.mode === "clear") { void runSlashClear(input); return; }
  slashState.items[slashState.active]?.click();
}

function slashHandleKeydown(input, event) {
  if (!slashState.open || !slashState.items.length) return;
  const count = slashState.items.length;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    slashState.active = (slashState.active + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
    highlightSlashItem(input);
    slashState.items[slashState.active]?.scrollIntoView({ block:"nearest" });
  } else if (event.key === "Tab" && !event.shiftKey) {
    const value = slashState.items[slashState.active]?.dataset.completion;
    if (!value) return;
    event.preventDefault();
    if (value === input.value) closeSlashPopover();
    else completeSlash(input, value);
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeSlashPopover();
  }
}

function consumeSlash(input) {
  input.value = "";
  closeSlashPopover();
  saveComposerDraft();
}

function applySessionPick(agent, input) {
  if (!agent) {
    closeSlashPopover();
    return;
  }
  // 选中 → 并入发送对象（不覆盖现有勾选）；命令文本消费掉。
  const checkbox = document.querySelector(
    `[data-role="agent-targets"] input[type="checkbox"][value="${CSS.escape(String(agent.id))}"]`,
  );
  if (checkbox && !checkbox.checked) {
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
  }
  input.value = "";
  closeSlashPopover();
  input.focus();
  saveComposerDraft();
}

function restoreChatView() {
  chatMessageList()?.querySelectorAll(".is-screen-hidden").forEach(node => node.classList.remove("is-screen-hidden"));
  updateChatViewButton();
}

function updateChatViewButton() {
  const button = actionButtons.get("chat-view-toggle");
  if (!button) return;
  const count = chatMessageList()?.querySelectorAll(".message.is-screen-hidden").length || 0;
  button.textContent = count ? `恢复 ${count} 条` : "清屏";
  button.title = count ? "恢复暂时隐藏的记录" : "暂时隐藏已显示的消息，随时可以恢复";
  button.setAttribute("aria-pressed", String(count > 0));
}

function toggleChatView() {
  const list = chatMessageList();
  const button = actionButtons.get("chat-view-toggle");
  if (!list || !button) return;
  if (button.getAttribute("aria-pressed") === "true") {
    restoreChatView();
    list.scrollTop = list.scrollHeight;
    composerNotice("已恢复显示聊天记录。");
    return;
  }
  if (activeChatAbortController) return composerNotice("请等当前回复结束后再清屏。");
  const messages = list.querySelectorAll(".message");
  if (!messages.length) return composerNotice("还没有可隐藏的消息。");
  messages.forEach(node => node.classList.add("is-screen-hidden"));
  selectedMessageIds.clear();
  messages.forEach(node => node.classList.remove("is-selected"));
  updateReferenceSelection();
  updateChatViewButton();
  composerNotice("已暂时隐藏旧消息，聊天记录和模型上下文保留。");
}

let slashReviewPending = false;

async function reviewChatDeletion(input, entry = null) {
  if (slashReviewPending || activeChatAbortController || window.CoolzhuChatExperience?.changingEnvironment) return;
  const room = activeChatRoomId, draft = activeComposerDraft, scope = projectRequestScope();
  const parsed = slashParse(input.value);
  if (!room || !draft || !parsed) return;
  if (!entry && (parsed.mode !== "clear" || parsed.arg)) {
    composerNotice("清空记录请单独输入 /clear，临时清屏请使用 /hide。", true);
    return;
  }
  const version = draft.version;
  const current = () => room === activeChatRoomId && draft === activeComposerDraft
    && version === draft.version && projectRequestScopeCurrent(scope) && !activeChatAbortController;
  const sameEntry = () => {
    const target = parsed.mode === "delete" && exactMessageEntry(parsed.arg);
    return target && target.id === entry.id && target.preview === entry.preview && target.author === entry.author;
  };
  slashReviewPending = true;
  closeSlashPopover();
  try {
    const path = `/api/chat/rooms/${encodeURIComponent(room)}`;
    let endpoint, title, description, details, action;
    if (entry) {
      if (!sameEntry()) return composerNotice("消息序号已变化，请重新核对。", true);
      const name = chatRoomRegistry.rooms.find(item => item.id === room)?.name || room;
      title = `删除「${name}」中的 #${entry.seq}？`;
      description = "此操作无法撤销。关联的衍生记忆和不再被引用的附件也会清理。";
      details = [`${entry.author || "消息"} · #${entry.seq}\n${entry.preview.slice(0, 500)}${entry.preview.length > 500 ? "…" : ""}`];
      endpoint = `${path}/messages/${encodeURIComponent(entry.id)}`;
      action = "删除这条消息";
    } else {
      const impact = await requestJson(`${path}/impact`);
      if (!current()) return;
      details = reviewedRoomDetails(impact, room);
      if (!impact.affected_messages && !impact.affected_todos) {
        return composerNotice("当前聊天室没有需要清空的消息或待办。");
      }
      title = `清空「${impact.room_name}」的全部记录？`;
      description = "保留聊天室，删除下列内容后无法撤销。只想暂时隐藏旧消息时，请取消并选择「清屏」。";
      endpoint = `${path}/messages?revision=${encodeURIComponent(impact.clear_revision)}`;
      action = "永久清空记录";
    }
    if (!await confirmConsoleAction(title, description, details, action, { destructive: true })) return;
    if (!current() || (entry && !sameEntry())) {
      if (activeComposerDraft === draft) composerNotice("当前内容已变化，未执行删除。", true);
      return;
    }
    const response = await requestJson(endpoint, { method: "DELETE" });
    if (draft !== activeComposerDraft || !projectRequestScopeCurrent(scope)) return;
    if (draft.version === version) consumeSlash(input);
    await loadChatRoomMessages(room);
    if (draft !== activeComposerDraft || !projectRequestScopeCurrent(scope)) return;
    window.CoolzhuChatExperience?.todosRefresh?.();
    composerNotice(entry ? `已删除 #${entry.seq}` : `已清空 ${response?.report?.deleted_messages ?? 0} 条消息和本聊待办`);
    void refreshActiveBeads().catch(error => console.warn("记忆刷新失败", error));
  } catch (error) {
    if (draft === activeComposerDraft && projectRequestScopeCurrent(scope)) composerNotice(error.message, true);
  } finally {
    slashReviewPending = false;
  }
}

function runSlashClear(input) {
  return reviewChatDeletion(input);
}

function runSlashDelete(entry, input) {
  return reviewChatDeletion(input, entry);
}

function updateRoomCreateButton() {
  const button = actionButtons.get("chat-room-new");
  const limit = chatRoomRegistry.max_rooms;
  const full = Number.isInteger(limit) && limit > 0 && chatRoomRegistry.rooms.length >= limit;
  if (button) {
    button.disabled = full;
    button.title = full ? `已达 ${limit} 个聊天室的上限` : "新建聊天室";
    button.setAttribute("aria-label", button.title);
  }
  return full;
}

function renderChatRoomList(rooms, activeId) {
  const list = document.querySelector('[data-role="chat-room-list"]');
  if (!list) return;
  const availableRooms = Array.isArray(rooms) ? rooms : [];
  const query = chatRoomSearchQuery;
  const filteredRooms = query
    ? availableRooms.filter((room) => {
      const name = String(room?.name || "").toLocaleLowerCase();
      const id = String(room?.id || "").toLocaleLowerCase();
      return name.includes(query) || id.includes(query);
    })
    : availableRooms;
  list.replaceChildren();
  const full = updateRoomCreateButton();
  const countNode = document.querySelector('[data-role="chat-room-count"]');
  if (countNode) {
    countNode.textContent = query ? `匹配 ${filteredRooms.length} / ${availableRooms.length}`
      : full ? `${availableRooms.length} 个 · 已满` : `${availableRooms.length} 个`;
  }
  if (!filteredRooms.length) {
    const empty = document.createElement("div");
    empty.className = "chat-room-list-empty";
    empty.setAttribute("role", "listitem");
    empty.textContent = query ? "没有匹配的聊天室" : "暂无聊天室";
    list.append(empty);
    return;
  }
  filteredRooms.forEach((room) => {
    const row = document.createElement("div");
    row.className = "chat-room-row";
    row.setAttribute("role", "listitem");
    const option = document.createElement("button");
    option.type = "button";
    option.className = "session-option chat-room-nav-item";
    option.dataset.roomId = room.id;
    option.title = room.name || room.id;
    if (room.id === activeId) option.setAttribute("aria-current", "true");
    option.classList.toggle("is-active", room.id === activeId);
    const icon = document.createElement("img");
    icon.src = "./assets/icons-wuxia/chat.svg";
    icon.alt = "";
    icon.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = room.name || room.id;
    option.append(icon, label);
    const draft = readComposerDraft(room.id);
    if (room.id === activeId || draft.text || draft.attachments.length || draft.missing) {
      const badge = document.createElement("small");
      badge.textContent = room.id === activeId ? "当前" : "草稿";
      option.append(badge);
    }
    const manage = document.createElement("button");
    manage.type = "button";
    manage.dataset.manageRoom = room.id;
    manage.title = `管理「${room.name || room.id}」`;
    manage.setAttribute("aria-label", manage.title);
    manage.setAttribute("aria-haspopup", "dialog");
    manage.textContent = "…";
    row.append(option, manage);
    list.append(row);
  });
}

let chatRoomActivationQueue = Promise.resolve();
async function openSelectedChatRoom(room) {
  if (!room || activeChatAbortController || !chatRoomRegistry.rooms.some(item => item.id === room)) return false;
  const scope = projectRequestScope(), serial = ++chatRoomSwitchSerial;
  const current = () => serial === chatRoomSwitchSerial && projectRequestScopeCurrent(scope);
  const started = performance.now();
  closeTopChatPermissions();
  document.querySelector(".chat-room-diagnostics-modal")?.remove();
  // 服务器接纳前，原来的房间、记录、草稿和收件人必须仍然指向同一处。
  try {
    const activation = chatRoomActivationQueue.catch(() => {}).then(() =>
      current() ? requestJson(`/api/chat/rooms/${encodeURIComponent(room)}/activate`, { method: "POST" }) : null);
    chatRoomActivationQueue = activation;
    const result = await activation;
    if (!current()) return false;
    if (result?.room?.id !== room) throw new Error("服务端未确认所选聊天室");
    if (!await showActiveChatRoom(result.room, "聊天室已切换") || !current()) return false;
    console.debug("[room-switch]", { room, ready_ms: Math.round(performance.now() - started) });
    return true;
  } catch (error) {
    if (current()) window.CoolzhuChatExperience.report(`切换聊天室失败：${error.message}`);
    return false;
  }
}

// 首次载入、新建、切换及删除后的接替房间共用同一条路径。服务器已确认的变更不因读取记录失败而撤销。
async function showActiveChatRoom(active, outcome = "") {
  const scope = projectRequestScope(), serial = chatRoomSwitchSerial;
  const id = active?.id ?? null;
  const changed = activeChatRoomId !== id;
  activeChatRoomId = id;
  chatRoomRegistry.active_room_id = id;
  closeTopChatPermissions();
  taskRenderFullAccessStatus(id ? { room_id: id, loading: true } : {});
  clearStaleApprovalForActiveScope();
  if (changed || !id) {
    const handoff = document.querySelector(".handoff-modal");
    if (handoff) closeTaskChainModal(handoff);
    chatRoster = { room_id: id, members: [] };
    chatHandoffs = [];
    clearChatMessagesUi(id ? "正在载入聊天记录…" : null);
  }
  restoreComposerDraft(id);
  restoreAgentTargets(id ? sendableTargets() : [], id ? agentRegistry.active_agent_ids : [], id);
  renderChatRoomList(chatRoomRegistry.rooms, id);
  renderTaskScheduleRoomOptions();
  updateChatRoomTrigger(active?.name || "暂无聊天室");
  if (changed && ["skills","plugin-market"].includes(chatToolWindowId)) void refreshQuickCatalogWindow(chatToolWindowId);
  if (!id) {
    window.CoolzhuChatExperience?.roomChanged?.(null);
    window.CoolzhuChatExperience?.todosRefresh?.();
  }
  const [history] = await Promise.allSettled([
    id ? loadChatRoomMessages(id) : null, refreshFullAccessStatus(), refreshChatRoomDiagnosticsPreferences(),
    refreshPendingApprovals(), refreshFusionTasks(id),
  ]);
  if (!projectRequestScopeCurrent(scope) || serial !== chatRoomSwitchSerial || id !== activeChatRoomId) return false;
  void terminalWindowRestore();
  if (history.status === "rejected") {
    renderChatMessageEmptyState(chatMessageList(), "记录加载失败", "当前聊天室和草稿都已保留。");
    composerNotice(`${outcome ? outcome + "，" : ""}「${active.name}」的记录加载失败。${history.reason?.message || "请重试"}`, true);
    return false;
  }
  return true;
}

function iconForMessage(message) {
  if (message.kind === "handoff-inbound") {
    return "chat";
  }
  if (message.role === "user") {
    return message.kind === "multimedia" ? "image-preview" : "robot-message";
  }
  if (message.kind === "task-summary") {
    return "task-list";
  }
  if (message.kind === "tool-call" || message.kind === "tool-summary" || message.kind === "computer-use") {
    return "cli";
  }
  if (message.kind === "vision" || message.kind === "vision-computer-use") {
    return "inner-vision";
  }
  if (message.kind === "reasoning") {
    return "thinking";
  }
  if (message.kind === "assistant-fallback") {
    return "info-log";
  }
  if (message.kind === "fusion-decision") {
    return "task-list";
  }
  if (message.kind === "multimedia") {
    return "image-preview";
  }
  return "robot-message";
}

function kindForMessage(message) {
  if (message.kind === "handoff-inbound") {
    return "thought handoff-inbound";
  }
  if (message.role === "user") {
    return message.kind === "multimedia" ? "user multimedia" : "user";
  }
  if (message.kind === "task-summary" || message.kind === "reasoning") {
    return `thought ${message.kind}`;
  }
  if (message.kind === "tool-call" || message.kind === "tool-summary" || message.kind === "computer-use" || message.kind === "vision-computer-use") {
    return `bot tool ${message.kind}`;
  }
  if (message.kind === "approval-result") {
    return "bot tool approval-result";
  }
  if (message.kind === "fusion-decision") {
    return "bot tool fusion-decision";
  }
  if (message.kind === "vision") {
    return "bot vision";
  }
  if (message.kind === "assistant-fallback") {
    return "bot assistant-fallback";
  }
  return "bot";
}

function renderTaskList(tasks) {
  const list = document.querySelector('[data-role="task-list"]');
  taskRuntimeItems = normalizeRuntimeTaskItems(tasks);
  syncTaskCardFromGoals(taskGoals, mergedRuntimeTaskItems());
  const count = document.querySelector('[data-role="task-runtime-count"]');
  if (count) {
    count.textContent = `${taskRuntimeItems.length + fusionTaskItems.length} 项`;
  }
  if (!list) {
    return;
  }
  list.replaceChildren();
  const visibleTasks = (Array.isArray(tasks) ? tasks : []).filter((task) => task.visible_in_chat);
  if (!visibleTasks.length && !fusionTaskItems.length) {
    const empty = document.createElement("li");
    empty.className = "task-window-empty";
    empty.textContent = "暂无运行任务。";
    list.append(empty);
    return;
  }
  visibleTasks.forEach((task) => {
    const item = document.createElement("li");
    item.innerHTML = `<strong></strong><span></span><small></small>`;
    item.querySelector("strong").textContent = task.executor_agent;
    item.querySelector("span").textContent = ` ${task.status} · ${task.summary}`;
    item.querySelector("small").textContent = `${task.timeout_ms}ms`;
    list.append(item);
  });
  renderFusionTaskItems(list);
}

// ── Fusion 任务面板状态：任务 + 工作项（blocked/awaiting/interrupted 高亮）──
let fusionTaskItems = [];

const FUSION_STATUS_LABELS = {
  planning: "规划中", executing: "执行中", awaiting_user: "等你决定",
  done: "完成", blocked: "受阻", failed: "失败", cancelled: "已取消",
};

async function refreshFusionTasks(roomId = activeChatRoomId) {
  const scope = chatViewScope("fusion", roomId);
  if (!scope.current()) return;
  if (!roomId) { fusionTaskItems = []; return; }
  try {
    const result = await requestJson(`/api/fusion/tasks?room_id=${encodeURIComponent(roomId)}`);
    if (!scope.current()) return;
    fusionTaskItems = Array.isArray(result?.tasks) ? result.tasks : [];
  } catch {
    if (!scope.current()) return;
    fusionTaskItems = [];
  }
  // 复用当前 runtime 任务数组触发一次重绘。
  const list = document.querySelector('[data-role="task-list"]');
  if (list) {
    const current = taskRuntimeItems.map((item) => ({ ...item, visible_in_chat: true }));
    renderTaskList(current);
  }
}

function renderFusionTaskItems(list) {
  fusionTaskItems.forEach((task) => {
    const items = Array.isArray(task.work_items) ? task.work_items : [];
    const done = items.filter((item) => item.status === "done").length;
    const item = document.createElement("li");
    item.className = "fusion-task-item";
    const awaiting = task.status === "awaiting_user" || (task.pending_decisions || 0) > 0;
    const blocked = task.status === "blocked" || items.some((entry) => entry.status === "blocked");
    const statusLabel = FUSION_STATUS_LABELS[task.status] || task.status;
    item.innerHTML = `<strong></strong><span></span><small></small>`;
    item.querySelector("strong").textContent = `⚡ ${task.title || "Fusion 任务"}`;
    const badge = blocked ? " · blocked" : awaiting ? " · 待决策" : "";
    item.querySelector("span").textContent = ` ${statusLabel}${badge} · ${done}/${items.length} 工作项`;
    const detail = items
      .filter((entry) => entry.status !== "done")
      .map((entry) => `${entry.title}:${entry.status}${entry.retry_count ? `(重试${entry.retry_count})` : ""}`)
      .join("，");
    item.querySelector("small").textContent = detail || "全部工作项完成";
    list.append(item);
  });
}

// MCP/SKILL 管理：搜索关键词 + 分类筛选（marketplace 风格，参考 Claude Code Discover）。
let toolCatalogSearch = "";
let toolCatalogCategoryFilter = "all";

// CLI / MCP / Skill 三个分组：把 5 个 catalog 分类归并到 3 个下拉。
const TOOL_GROUP_DEFS = [
  { key: "cli", label: "CLI 工具", categories: ["core-tools", "vision-tools", "computer-use"] },
  { key: "mcp", label: "MCP 工具", categories: ["plugins"] },
  { key: "skill", label: "Skill", categories: ["skills"] },
];

function toolGroupItems(catalog, def, query) {
  const items = [];
  (catalog.categories || []).forEach((category) => {
    if (!def.categories.includes(category.id)) {
      return;
    }
    (category.items || []).forEach((item) => {
      if (query) {
        const haystack = `${item.name || ""} ${item.display_name || ""} ${item.summary || ""} ${item.source_label || item.source || ""}`.toLowerCase();
        if (!haystack.includes(query)) {
          return;
        }
      }
      items.push(item);
    });
  });
  return items;
}

// 详情弹窗：展示选中工具的状态、功能介绍、使用方法、权限。
async function showToolDetailModal(toolId) {
  let item = null;
  try {
    const detail = await requestJson(`/api/tools/${encodeURIComponent(toolId)}`);
    item = detail?.item || null;
  } catch (error) {
    item = null;
  }
  document.querySelector('[data-role="tool-detail-modal"]')?.remove();
  const overlay = document.createElement("div");
  overlay.className = "tool-detail-modal";
  overlay.dataset.role = "tool-detail-modal";
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) {
      overlay.remove();
    }
  });

  const card = document.createElement("div");
  card.className = "tool-detail-card";
  const header = document.createElement("header");
  const heading = document.createElement("strong");
  heading.textContent = item ? item.display_name || item.name || toolId : toolId;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "tool-detail-close";
  setWuxiaIconOnly(close, "stop", "关闭工具详情");
  close.addEventListener("click", () => overlay.remove());
  header.append(heading, close);
  card.append(header);

  if (!item) {
    const failed = document.createElement("p");
    failed.textContent = "工具详情加载失败。";
    card.append(failed);
  } else {
    const meta = document.createElement("div");
    meta.className = "tool-detail-meta";
    [
      `状态：${toolStatusLabel(item.status)}`,
      `风险：${toolRiskLabel(item.risk)}`,
      `来源：${item.source_label || item.source || "—"}`,
      item.executable_now ? "可直接调用" : "暂不可调用",
    ].forEach((text) => {
      const pill = document.createElement("span");
      pill.className = "pill";
      pill.textContent = text;
      meta.append(pill);
    });
    card.append(meta);

    const usage =
      item.action_hint ||
      (item.command ? `${item.command} ${(item.args || []).join(" ")}`.trim() : "") ||
      "—";
    const sections = [
      ["功能介绍", item.summary || "—", false],
      ["使用方法", usage, true],
      ["权限", (item.permissions || []).join(", ") || "—", false],
    ];
    sections.forEach(([title, body, mono]) => {
      const h = document.createElement("h4");
      h.textContent = title;
      const p = document.createElement(mono ? "pre" : "p");
      p.textContent = body;
      card.append(h, p);
    });
    if ((item.notes || []).length > 0) {
      const h = document.createElement("h4");
      h.textContent = "说明";
      const ul = document.createElement("ul");
      item.notes.forEach((note) => {
        const li = document.createElement("li");
        li.textContent = note;
        ul.append(li);
      });
      card.append(h, ul);
    }
  }

  overlay.append(card);
  document.body.append(overlay);
}

// 本地服务面板独立于聊天会话和工具目录。只有后端确认的状态才会改变开关。
let localModelsPanel = null;

function renderLocalModelsSwitch() {
  const host = document.querySelector('[data-role="local-models"]');
  if (!host) return;
  if (!localModelsPanel) localModelsPanel = createLocalModelsPanel(host);
  localModelsPanel.show("chat");
  return localModelsPanel.refresh();
}

function localModelSummary(status) {
  const services = status?.services || [];
  const chat = services.find(item => item.role === "chat");
  const vision = services.filter(item => ["showui","uidetr"].includes(item.role));
  const active = item => Boolean(item?.running || item?.managed || item?.listening);
  const external = item => active(item) && !item.managed;
  const chatOn = active(chat);
  const visionOn = vision.some(active);
  const file = status?.model_path || "";
  return {
    chat, chatOn, visionOn, file,
    externalChat: Boolean(external(chat)),
    externalVision: vision.some(external),
    vision, external, active,
    canStart: Boolean(status?.model_path_exists && /\.gguf$/i.test(file)),
    endpoint: chat?.port ? `http://127.0.0.1:${chat.port}/v1` : "",
  };
}

function localModeReached(mode, status) {
  const info = localModelSummary(status);
  switch (mode) {
    case "chat": return Boolean(info.chat?.running);
    case "stop-chat": return !info.chatOn;
    case "uidetr": case "showui": return info.vision.some(item => item.role === mode && item.running);
    case "stop-uidetr": case "stop-showui": return info.vision.some(item => "stop-" + item.role === mode && !item.managed);
    case "off": return status.active_mode === "off" && !info.chatOn && !info.visionOn;
    default: return false;
  }
}

function createLocalModelsPanel(host) {
  const field = name => host.querySelector(`[data-lm="${name}"]`);
  const input = host.querySelector('[data-role="local-model-path"]');
  const toggle = field("toggle");
  const inventory = bindings.get("tools.localModel");
  const pages = {chat:"coolzhu-model", vision:"视觉工具", memory:"记忆设置"};
  const actions = {
    chat: "启动文本服务", "stop-chat": "停止文本服务",
    uidetr: "启动元素检测", "stop-uidetr": "停止元素检测",
    showui: "启动界面定位", "stop-showui": "停止界面定位",
  };
  let scope = projectRequestScope();
  let status = null;
  let busy = "";
  let serial = 0;
  let saved = "";
  const dirty = () => input.value.trim() !== saved;
  const current = ticket => ticket === serial && projectRequestScopeCurrent(scope);

  function show(page) {
    if (!pages[page]) return;
    field("name").textContent = pages[page];
    host.querySelectorAll("[data-lm-page]").forEach(section => { section.hidden = section.dataset.lmPage !== page; });
    host.querySelectorAll("[data-lm-tab]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.lmTab === page));
    });
    host.scrollTop = 0;
  }
  host.querySelectorAll("[data-lm-tab]").forEach(button => button.addEventListener("click", () => {
    show(button.dataset.lmTab);
    if (!busy) void run("refresh");
  }));

  function paintVision(info, locked) {
    for (const role of ["showui","uidetr"]) {
      const item = info.vision.find(service => service.role === role);
      const external = info.external(item);
      const other = info.vision.find(service => service.role !== role);
      const blocked = info.externalChat || (!status?.concurrent_vision && info.external(other));
      const state = field(role + "-state");
      const button = field(role);
      const stopping = busy === "stop-" + role;
      const active = Boolean(item?.managed);
      button.disabled = locked || !item || external || (!active && (blocked || Boolean(item.issue)));
      button.setAttribute("aria-checked", String(active || Boolean(item?.running)));
      field(role + "-label").textContent = stopping ? "停止中…" : busy === role ? "启动中…"
        : external ? "外部管理" : active ? "停止服务" : "启动服务";
      state.textContent = !item ? "状态未知" : item.running ? (external ? "外部运行" : "已就绪")
        : external ? "端口占用" : active ? "未就绪" : item.issue ? "不可启动" : "未启动";
      state.dataset.tone = item?.running ? "ready" : item?.issue || active ? "warn" : "";
      field(role + "-info").textContent = item ? [item.model, item.issue && !active ? "" : item.port].filter(Boolean).join(" · ") : "";
      field(role + "-hint").textContent = !item ? "请刷新状态。" : item.issue
        || (external ? "此服务由外部程序管理。" : active && !item.running ? "进程已登记，等待模型就绪。"
          : !active && blocked ? "请先在原程序中停止互斥的外部服务。"
          : role === "showui" ? "根据截图和文字描述查找目标位置。" : "识别界面中的控件并返回边界。");
    }
    field("policy").textContent = !status ? "" : status.concurrent_vision
      ? "允许两个视觉工具同时运行。启动前会确认是否停止本地聊天服务。"
      : "当前仅允许一个本地模型运行。切换前会列出需停止的服务。";
  }

  function paintMemory(data) {
    const state = field("memory-state");
    const labels = {disabled:"未启用", unverified:"未验证", available:"可用", degraded:"已降级"};
    const hints = {
      disabled: "当前工程未启用语义记忆。",
      unverified: "本次运行还没有嵌入请求，首次使用语义记忆后可查看结果。",
      available: "最近一次嵌入请求成功。",
      degraded: `最近一次嵌入请求失败，已改用本地词袋向量（${data?.fallback}）。等待 60 秒后，下一次请求会自动重试。`,
    };
    state.textContent = labels[data?.state] || "状态未知";
    state.dataset.tone = data?.state === "available" ? "ready" : data?.state === "degraded" ? "warn" : "";
    field("memory-model").textContent = data?.model || "—";
    field("memory-endpoint").textContent = data?.endpoint || "—";
    field("memory-time").textContent = data?.last_request_ms ? new Date(data.last_request_ms).toLocaleString("zh-CN") : "—";
    field("memory-hint").textContent = hints[data?.state] || "请刷新状态。";
  }

  function notice(message = "", error = false, detail = "") {
    field("response").hidden = !message;
    field("notice").textContent = message;
    field("response").classList.toggle("is-error", error);
    field("report").hidden = !detail || detail === "ok" || detail === message;
    field("report").open = false;
    field("report-text").textContent = detail;
  }

  function paint() {
    const info = localModelSummary(status);
    const { chat, chatOn, visionOn, externalChat, externalVision, canStart } = info;
    const changed = dirty();
    const path = input.value.trim();
    const valid = /\.gguf$/i.test(path);
    const locked = Boolean(busy) || !status;
    const changing = busy === "chat" || busy === "stop-chat";
    const label = !status ? (busy ? "检查中" : "状态未知")
      : chat.running ? (externalChat ? "外部运行" : "运行中") : chatOn ? "未就绪" : "未启动";
    field("state").textContent = label;
    host.dataset.state = !status ? "unknown" : chat.running ? "running" : chatOn ? "pending" : "off";
    host.setAttribute("aria-busy", String(Boolean(busy)));
    if (inventory) {
      inventory.textContent = label;
      inventory.classList.toggle("is-online", Boolean(chat?.running));
      inventory.classList.toggle("is-offline", !chat?.running);
    }
    field("state").dataset.tone = chat?.running ? "ready" : chatOn ? "warn" : "";
    field("chat-info").textContent = "本地文本推理" + (chat?.port ? ` · ${chat.port}` : "");
    toggle.setAttribute("aria-checked", String(chatOn));
    toggle.disabled = locked || externalChat || (!chatOn && (!canStart || changed || externalVision));
    field("toggle-label").textContent = changing ? (busy === "chat" ? "启动中…" : "停止中…")
      : externalChat ? "外部管理" : chatOn ? "停止服务" : "启动服务";
    field("guidance").textContent = !status ? (busy ? "正在读取本地服务状态…" : "请刷新状态后再操作。")
      : externalChat ? "此服务由外部程序管理，请在原程序中停止。"
      : chatOn ? (chat.running ? "收起面板不会停止服务。" : "已登记的实例尚未就绪，请刷新状态或停止后重试。")
      : externalVision ? "外部视觉服务正在运行，请在原程序中停止后刷新。"
      : changed ? "请先保存或撤销路径更改。"
      : !canStart ? (saved ? "已保存的文件不可用，请重新选择 GGUF 文件。" : "先选择并保存 GGUF 文件，即可启动。")
      : visionOn ? "启动前会请你确认是否停止视觉服务。" : "启动后可在模型会话中使用下方接口地址。";

    input.disabled = locked;
    input.title = input.value;
    input.setAttribute("aria-invalid", String(changed && !valid));
    // 路径框在窄栏会省略尾部，单独显示文件名以便核对模型版本。
    const filename = path.split(/[\\/]/).pop();
    field("file-name").textContent = filename;
    field("file-name").hidden = !valid || filename === path;
    field("refresh").disabled = Boolean(busy);
    field("pick").disabled = locked;
    field("pick").textContent = busy === "pick" ? "选择中…" : "选择文件";
    field("save").disabled = locked || !changed || !valid;
    field("save").textContent = busy === "save" ? "保存中…" : "保存路径";
    field("undo").hidden = !changed;
    field("undo").disabled = locked;
    field("file-state").textContent = changed ? "未保存" : !status ? "" : !saved ? "未配置" : canStart ? "文件可用" : "文件不可用";
    field("path-hint").textContent = changed && !valid ? "请输入以 .gguf 结尾的文件路径。"
      : chatOn ? "保存仅更新当前工程的配置，下次启动时生效。" : "仅保存到当前工程，不会自动启动。";
    field("endpoint").textContent = info.endpoint || "—";
    field("copy").disabled = !info.endpoint || Boolean(busy);
    paintVision(info, locked);
    paintMemory(status?.memory);
  }

  function receive(next, replaceDraft = false) {
    if (!Array.isArray(next?.services) || !next.services.some(item => item.role === "chat")) {
      throw new Error("无法识别本地服务状态，请重新刷新。");
    }
    if (scope.workspace && next.workspace && scope.workspace !== next.workspace) {
      throw new Error("工程已切换，请重新打开本地模型。");
    }
    const keep = !replaceDraft && dirty();
    status = next;
    saved = next.model_path || "";
    if (!keep) input.value = saved;
    paint();
  }

  // 只等待用户选定的服务，避免另一个未启用的视觉工具阻塞完成提示。
  async function pollLocalModelsMode(mode, ticket, switched) {
    const deadline = Date.now() + 45_000;
    while (!localModeReached(mode, status) && Date.now() < deadline) {
      notice(`正在等待${actions[mode]}完成…`, false, switched.message);
      await delay(2_000);
      if (!current(ticket)) return;
      const next = await requestJson("/api/local-models/status");
      if (!current(ticket)) return;
      receive(next);
    }
    if (localModeReached(mode, status)) {
      notice(`${actions[mode]}已完成。`, false, switched.message);
    } else {
      notice("尚未确认操作完成，请刷新状态或检查服务日志。", true, switched.message);
    }
  }

  async function run(action) {
    if (busy || !projectRequestScopeCurrent(scope) || (!status && action !== "refresh")) return;
    const ticket = ++serial;
    const expected_workspace = scope.workspace;
    busy = action;
    paint();
    try {
      if (action === "refresh") {
        const next = await requestJson("/api/local-models/status");
        if (!current(ticket)) return;
        receive(next);
        notice();
        return;
      }
      if (action === "pick" || action === "save") {
        const pick = action === "pick";
        const next = await requestJson(pick ? "/api/local-models/pick-model-file?preview=true" : "/api/local-models/model-path", {
          method:"POST", ...(pick ? {} : {body:JSON.stringify({ model_path:input.value.trim(), expected_workspace })}),
        });
        if (!current(ticket)) return;
        receive(next, !pick);
        if (pick && next.picked_path) input.value = next.picked_path;
        notice(pick ? (next.picked_path ? "已选择文件，保存路径后生效。" : "已取消选择，原路径保留。") : "模型路径已保存。");
        return;
      }
      notice(`正在${actions[action]}…`);
      const result = await requestJson("/api/local-models/switch", {
        method:"POST", body:JSON.stringify({
          mode:action, expected_workspace, expected_active_mode:status.active_mode,
          expected_managed:status.services.filter(item => item.managed).map(item => item.name),
          expected_concurrent_vision:status.concurrent_vision,
          ...(action === "chat" ? { expected_model_path:saved } : {}),
        }),
      });
      if (!current(ticket)) return;
      receive(result);
      if (result.outcome === "shutdown_incomplete") {
        notice("关闭或切换未完成，服务状态保持不变。", true, result.message || "ShutdownIncomplete");
        return;
      }
      if (result.outcome && result.outcome !== "applied") {
        notice(result.message || "服务操作未执行，请刷新状态重试。", true);
        return;
      }
      await pollLocalModelsMode(action, ticket, result);
    } catch (error) {
      if (!current(ticket)) return;
      if (action === "refresh" || actions[action]) {
        status = null;
        notice(`${action === "refresh" ? "读取状态失败" : "无法确认服务状态"}：${error.message}`, true);
      } else {
        notice(`${action === "save" ? "保存路径失败" : "选择文件失败"}：${error.message}`, true);
      }
    } finally {
      if (current(ticket)) {
        busy = "";
        paint();
      }
    }
  }

  async function change(mode) {
    if (!status || busy) return;
    const ticket = serial;
    const stopping = mode.startsWith("stop-");
    const affected = status.services.filter(item => {
      if (!item.managed) return false;
      if (stopping) return mode === "stop-" + item.role;
      return item.role !== mode && (mode === "chat" || item.role === "chat" || !status.concurrent_vision);
    }).map(item => item.name);
    const swap = !stopping && affected.length > 0;
    if (stopping && !affected.length) return;
    if (swap || stopping) {
      const message = swap ? "为释放显存，将先停止下列托管服务。新服务如果启动失败，原服务不会自动恢复。"
        : "将停止下列托管服务，可能影响使用中的会话。嵌入服务和外部程序不受影响。";
      if (!await confirmConsoleAction(`确认${actions[mode]}？`, message, affected,
        swap ? "停止并切换" : "确认停止", { destructive:true })) return;
    }
    if (current(ticket)) await run(mode);
  }

  field("refresh").addEventListener("click", () => void run("refresh"));
  field("pick").addEventListener("click", () => void run("pick"));
  field("save").addEventListener("click", () => void run("save"));
  field("undo").addEventListener("click", () => { input.value = saved; notice(); paint(); input.focus(); });
  input.addEventListener("input", () => { notice(); paint(); });
  toggle.addEventListener("click", () => void change(localModelSummary(status).chatOn ? "stop-chat" : "chat"));
  for (const role of ["showui","uidetr"]) {
    field(role).addEventListener("click", () => {
      const item = localModelSummary(status).vision.find(service => service.role === role);
      if (item && !field(role).disabled) void change(item.managed ? "stop-" + role : role);
    });
  }
  field("records").addEventListener("click", () => window.CoolzhuWorkspacePanels.navigate("memory"));
  field("settings").addEventListener("click", () => {
    scrollModelSettingsToTop();
    window.CoolzhuWorkspacePanels.navigate("settings");
  });
  field("copy").addEventListener("click", async () => {
    const ticket = serial;
    try {
      await navigator.clipboard.writeText(field("endpoint").textContent);
      if (current(ticket)) notice("接口地址已复制。");
    } catch {
      if (current(ticket)) notice("无法访问剪贴板，请手动复制下方地址。", true);
    }
  });
  window.addEventListener("coolzhu-project-scope-changed", () => {
    if (projectRequestScopeCurrent(scope)) return;
    ++serial;
    scope = projectRequestScope();
    busy = saved = input.value = "";
    status = null;
    notice();
    paint();
    if (chatToolWindowId === "local-model") void run("refresh");
  });
  return { show, refresh: () => run("refresh") };
}

function renderToolsCatalog(catalog) {
  const host = document.querySelector('[data-role="tool-catalog"]');
  if (!host) {
    return;
  }
  host.replaceChildren();

  // 搜索框：过滤三个分组下拉里已安装的工具。
  const controls = document.createElement("div");
  controls.className = "tool-catalog-controls";
  const search = document.createElement("input");
  search.type = "search";
  search.className = "tool-catalog-search";
  search.placeholder = "搜索已安装的 CLI / MCP / Skill 工具…";
  search.value = toolCatalogSearch;
  search.addEventListener("input", (event) => {
    toolCatalogSearch = event.target.value;
    renderToolsCatalog(catalog);
    const next = document.querySelector(".tool-catalog-search");
    if (next) {
      next.focus();
      const end = next.value.length;
      next.setSelectionRange(end, end);
    }
  });
  controls.append(search);
  host.append(controls);

  // CLI / MCP / Skill 三个紧凑下拉；下拉下方渲染当前项的真实动作，避免 inspect/dry-run 成为死代码。
  const query = toolCatalogSearch.trim().toLowerCase();
  let matchedTotal = 0;
  TOOL_GROUP_DEFS.forEach((def) => {
    const items = toolGroupItems(catalog, def, query);
    matchedTotal += items.length;

    const group = document.createElement("section");
    group.className = "tool-group";
    const row = document.createElement("div");
    row.className = "tool-group-row";

    const label = document.createElement("span");
    label.className = "tool-group-label";
    label.textContent = def.label;
    const count = document.createElement("b");
    count.className = "tool-group-count";
    count.textContent = String(items.length);
    label.append(count);

    const select = document.createElement("select");
    select.className = "tool-group-select";
    select.dataset.group = def.key;
    if (items.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = query ? "无匹配" : "（无）";
      select.append(opt);
      select.disabled = true;
    } else {
      items.forEach((item) => {
        const opt = document.createElement("option");
        opt.value = item.id;
        opt.textContent = `[${toolStatusLabel(item.status)}] ${item.display_name || item.name}`;
        select.append(opt);
      });
    }

    const detailBtn = document.createElement("button");
    detailBtn.type = "button";
    detailBtn.className = "tool-group-detail-btn";
    detailBtn.textContent = "详情";
    detailBtn.disabled = items.length === 0;
    detailBtn.addEventListener("click", () => {
      if (select.value) {
        showToolDetailModal(select.value);
      }
    });

    const selectedHost = document.createElement("div");
    selectedHost.className = "tool-group-selected";
    const renderSelectedItem = () => {
      const selected = items.find((item) => item.id === select.value);
      selectedHost.replaceChildren(...(selected ? [renderToolItem(selected)] : []));
      selectedHost.hidden = !selected;
    };
    select.addEventListener("change", renderSelectedItem);
    row.append(label, select, detailBtn);
    group.append(row, selectedHost);
    host.append(group);
    renderSelectedItem();
  });

  if (matchedTotal === 0 && query) {
    const empty = document.createElement("div");
    empty.className = "tool-catalog-empty";
    empty.textContent = `没有匹配“${toolCatalogSearch.trim()}”的工具`;
    host.append(empty);
  }
}

function renderToolItem(item) {
  const row = document.createElement("article");
  row.className = `tool-item risk-${item.risk || "medium"} status-${item.status || "unknown"}`;
  row.dataset.toolId = item.id;

  const main = document.createElement("div");
  main.className = "tool-item-main";
  const name = document.createElement("strong");
  name.textContent = item.display_name || item.name;
  const meta = document.createElement("span");
  meta.textContent = `${toolStatusLabel(item.status)} · ${item.source_label || item.source} · ${toolRiskLabel(item.risk)}`;
  main.append(name, meta, renderToolCallIndicator(item.id, item.display_name || item.name || item.id));

  const actions = document.createElement("div");
  actions.className = "tool-item-actions";
  (item.actions || []).forEach((action) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `mini-button tool-action ${action.enabled ? "" : "is-disabled"}`;
    button.dataset.toolAction = action.id;
    button.dataset.toolId = item.id;
    button.disabled = !action.enabled;
    button.title = action.hint || "";
    button.textContent = toolActionDisplay(action.id, action.label);
    actions.append(button);
  });

  const detail = document.createElement("div");
  detail.className = "tool-item-detail";
  detail.hidden = true;
  detail.append(renderToolDetail(item));

  row.append(main, actions, detail);
  return row;
}

function renderToolDetail(item, source = "catalog") {
  const box = document.createElement("div");
  box.className = "tool-detail-box";

  const summary = document.createElement("p");
  summary.textContent = item.summary || "暂无说明。";
  box.append(summary);

  const apiTrace = document.createElement("small");
  apiTrace.className = "tool-detail-api-trace";
  apiTrace.textContent = source === "detail-api" ? "工具详情已加载" : "工具目录摘要";
  box.append(apiTrace);

  const chips = document.createElement("div");
  chips.className = "tool-detail-chips";
  [item.category_name, item.source_label, ...(item.permissions || [])].filter(Boolean).forEach((label) => {
    const chip = document.createElement("span");
    chip.textContent = label;
    chips.append(chip);
  });
  box.append(chips);

  if (item.input_schema) {
    const schema = document.createElement("pre");
    schema.className = "tool-schema";
    schema.textContent = schemaSummary(item.input_schema);
    box.append(schema);
  }

  if (item.children?.length) {
    const children = document.createElement("div");
    children.className = "tool-children";
    item.children.slice(0, 4).forEach((child) => {
      const childNode = document.createElement("p");
      childNode.textContent = `${child.display_name || child.name}: ${child.summary || child.status}`;
      children.append(childNode);
    });
    box.append(children);
  }

  const notes = [...(item.notes || []), ...(item.migration_notes || [])].filter(Boolean);
  if (notes.length) {
    const noteList = document.createElement("ul");
    noteList.className = "tool-notes";
    notes.slice(0, 4).forEach((note) => {
      const li = document.createElement("li");
      li.textContent = note;
      noteList.append(li);
    });
    box.append(noteList);
  }

  // 上下文成本估算 + 本地目录扫描状态。远程 marketplace 下载尚未实现，不在这里承诺安装或加载。
  const costLine = document.createElement("div");
  costLine.className = "tool-detail-cost";
  costLine.textContent = `上下文成本估算：约 ${estimateContextCost(item)} 词元`;
  box.append(costLine);

  const isLocalLoadable =
    ["local-plugin", "local-skill"].includes(String(item.source || "").toLowerCase())
    && !["invalid", "candidate"].includes(String(item.status || "").toLowerCase());
  if (isLocalLoadable) {
    box.append(renderToolLoadStatusBox(item));
  }

  return box;
}

function estimateContextCost(item) {
  const summaryLen = (item.summary || "").length;
  const schemaLen = item.input_schema ? JSON.stringify(item.input_schema).length : 0;
  const childCount = (item.children || []).length;
  // 粗估：内容字符≈token * 4，子工具固定开销。
  return Math.max(50, Math.round((summaryLen + schemaLen) / 4) + childCount * 40);
}

function toolActionDisplay(actionId, fallback) {
  const labels = {
    "dry-run": "安全预演",
    inspect: "查看详情",
  };
  return labels[actionId] || fallback || "操作";
}

function renderToolLoadStatusBox(item) {
  const statusBox = document.createElement("div");
  statusBox.className = "tool-install-box";

  const localStatus = document.createElement("div");
  localStatus.className = "tool-will-install";
  const childCount = (item.children || []).length;
  localStatus.textContent = childCount
    ? `本地源已发现：${childCount} 个子工具。目录扫描不等于运行时已加载；当前未提供安装或加载操作。`
    : "本地源已发现。目录扫描不等于运行时已加载；当前未提供安装或加载操作。";
  statusBox.append(localStatus);
  return statusBox;
}

function onToolCatalogClick(event) {
  const button = event.target.closest("[data-tool-action]");
  if (!button) {
    return;
  }
  if (button.dataset.toolAction === "dry-run") {
    runToolDryRun(button);
    return;
  }
  if (button.dataset.toolAction !== "inspect") {
    return;
  }
  loadToolDetail(button);
}

async function loadToolDetail(button) {
  const toolId = button.dataset.toolId;
  if (!toolId) {
    return;
  }
  const row = button.closest(".tool-item");
  const detail = row?.querySelector(".tool-item-detail");
  if (!detail) {
    return;
  }
  const expanded = !detail.hidden;
  document.querySelectorAll(".tool-item-detail").forEach((node) => {
    node.hidden = true;
  });
  if (expanded && toolDetailCache.has(toolId)) {
    return;
  }
  detail.hidden = false;
  setBusy(button, true, "读取详情中");
  try {
    const cached = toolDetailCache.get(toolId);
    const response = cached || (await requestJson(`/api/tools/${encodeURIComponent(toolId)}`));
    if (!cached) {
      toolDetailCache.set(toolId, response);
    }
    detail.replaceChildren(renderToolDetail(response.item || response, "detail-api"));
  } catch (error) {
    const errorBox = document.createElement("div");
    errorBox.className = "tool-detail-error";
    errorBox.textContent = `详情接口请求失败：${error.message}`;
    detail.replaceChildren(errorBox);
  } finally {
    setBusy(button, false);
  }
}

async function runToolSemanticDispatch(event) {
  const button = event?.currentTarget || actionButtons.get("tool-dispatch-run");
  const input = document.querySelector('[data-role="tool-dispatch-intent"]');
  const output = document.querySelector('[data-role="tool-dispatch-output"]');
  const intent = input?.value?.trim() || "使用 Ctrl+L 聚焦浏览器地址栏";
  const dispatchToolId = "tools.semantic_dispatch";
  if (output) {
    output.textContent = "正在规划安全预演……";
  }
  setToolCallStatus(dispatchToolId, "running", "语义调度");
  setBusy(button, true, "规划中");
  try {
    const response = await requestJson("/api/tools/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        intent,
        execute: false,
        confirm_after: true,
        roi_radius: 64,
        use_latest_capture: true,
      }),
    });
    if (output) {
      output.textContent = formatToolDispatchResult(response);
    }
    setToolCallStatus(dispatchToolId, "complete", "语义调度");
    if (response.tool_id && response.tool_id !== dispatchToolId) {
      setToolCallStatus(response.tool_id, "complete", response.tool_id);
    }
  } catch (error) {
    if (output) {
      output.textContent = `语义调度失败：${error.message}`;
    }
    setToolCallStatus(dispatchToolId, "error", "语义调度");
  } finally {
    setBusy(button, false);
  }
}

function formatToolDispatchResult(response) {
  const plan = response?.dispatch_plan;
  const lines = [
    `路由：${response?.route || "未知"}`,
    `状态：${response?.status || "未知"}`,
  ];
  if (response?.scenario) {
    lines.push(`场景：${response.scenario}`);
  }
  if (plan) {
    lines.push(`工具：${plan.tool_id}`);
    lines.push(`动作：${plan.action}`);
    lines.push(`允许执行：${plan.execute_allowed ? "是" : "否"}`);
    lines.push(`安全闸门：${plan.safety_gate || "无"}`);
    const action = plan.action_plan || {};
    if (action.target || action.point || action.steps) {
      lines.push(`目标：${action.target || "-"}`);
      lines.push(`坐标：${action.point ? `${action.point.x},${action.point.y}` : "-"}`);
      lines.push(`步骤：${action.steps ?? "-"}`);
    }
    if (plan.llm_tool_call?.name) {
      lines.push(`模型工具调用：${plan.llm_tool_call.name}`);
    }
  }
  (response?.notes || []).slice(0, 4).forEach((note) => lines.push(`备注：${note}`));
  return lines.join("\n");
}

function renderToolScenarioMatrix(catalog) {
  const host = document.querySelector('[data-role="tool-scenario-matrix"]');
  if (!host) {
    return;
  }
  const items = flattenToolCatalog(catalog);
  const hasTool = (id) => items.some((item) => item.id === id);
  const rows = [
    {
      scenario: "工作区只读访问",
      tools: ["core.read_file", "core.glob_search", "core.grep_search"].filter(hasTool).join(" / ") || "核心只读工具",
      permission: "只读",
      verify: "审计记录与预览输出",
    },
    {
      scenario: "语义路由",
      tools: hasTool("tools.semantic_dispatch") ? "tools.semantic_dispatch" : "语义调度接口",
      permission: "仅安全预演",
      verify: "调度计划且不产生真实输入",
    },
    {
      scenario: "视觉定位操作",
      tools: ["vision.find_target", "computer.visual_action", "computer.closed_loop"].filter(hasTool).join(" / ") || "视觉定位与计算机操作",
      permission: "限时输入授权",
      verify: "定位证据与确认结果",
    },
    {
      scenario: "受保护写入",
      tools: "运行时执行与审批事件流",
      permission: "工作区写入 / 受保护",
      verify: "待审批项与审计轨迹",
    },
    {
      scenario: "多智能体调度",
      tools: "聊天调度与目标成员上下文",
      permission: "仅会话",
      verify: "按顺序调度并隔离成员上下文",
    },
  ];

  host.replaceChildren();
  const title = document.createElement("strong");
  title.textContent = "场景与权限矩阵";
  host.append(title);
  rows.forEach((row) => {
    const item = document.createElement("article");
    item.className = "tool-scenario-row";
    const heading = document.createElement("b");
    heading.textContent = row.scenario;
    const tools = document.createElement("span");
    tools.textContent = row.tools;
    const meta = document.createElement("small");
    meta.textContent = `${row.permission} · ${row.verify}`;
    item.append(heading, tools, meta);
    host.append(item);
  });
}

function flattenToolCatalog(catalog) {
  return (catalog?.categories || []).flatMap((category) => category.items || []);
}

async function runToolDryRun(button) {
  const toolId = button.dataset.toolId;
  if (!toolId) {
    return;
  }
  setBusy(button, true, "运行中");
  try {
    const result = await requestJson(`/api/tools/${encodeURIComponent(toolId)}/dry-run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: defaultToolDryRunInput(toolId) }),
    });
    const summary = summarizeToolDryRun(result);
    addMessage({
      author: "工具安全预演",
      text: summary,
      kind: result.status === "完成" ? "bot" : "thought",
      icon: result.status === "完成" ? "result" : "warn-log",
    });
    const row = button.closest(".tool-item");
    const detail = row?.querySelector(".tool-item-detail");
    if (detail) {
      detail.hidden = false;
      let output = detail.querySelector(".tool-run-output");
      if (!output) {
        output = document.createElement("pre");
        output.className = "tool-run-output";
        detail.append(output);
      }
      output.textContent = JSON.stringify(result.output, null, 2);
    }
    if (toolId.startsWith("vision.")) {
      await refreshState();
    }
  } catch (error) {
    addMessage({
      author: "工具安全预演",
      text: `${toolId} 安全预演失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
  }
}

function defaultToolDryRunInput(toolId) {
  const map = {
    "vision.capture_desktop": {},
    "vision.describe_screen": {},
    "vision.find_target": {
      target: "gold CONFIRM button",
      raw_response: '{"bbox":[0.35,0.42,0.65,0.58],"confidence":0.86,"label":"CONFIRM"}',
      use_latest_capture: true,
      use_model: false,
    },
    "vision.find_region": {
      target: "screen area to drag select",
      raw_response: '{"bbox":[0.22,0.24,0.52,0.48],"confidence":0.82,"label":"selectable region"}',
      use_latest_capture: true,
      use_model: false,
    },
    "computer.safe_context_menu": { execute: false, layout: "random" },
    "computer.safe_drag_select": { execute: false, layout: "random" },
    "computer.left_click": { x: 200, y: 180 },
    "computer.right_click": { x: 200, y: 180 },
    "computer.double_click": { x: 200, y: 180 },
    "computer.context_menu_select": {
      target: "desktop icon",
      menu_item: "Properties",
      x: 200,
      y: 180,
    },
    "computer.drag_select": {
      start: { x: 220, y: 220 },
      end: { x: 520, y: 420 },
    },
    "computer.visual_action": {
      target: "gold CONFIRM button",
      action: "left_click",
    },
    "computer.scroll": { delta: -480, x: 420, y: 360 },
    "computer.text_input": {
      target: "browser address bar",
      text: "https://example.com",
      x: 420,
      y: 88,
    },
    "computer.press_key": { key: "Enter" },
    "computer.hotkey": { keys: ["Ctrl", "L"] },
    "computer.closed_loop": {
      scenario: "desktop-icon-left-click",
      execute: false,
      confirm_after: true,
      roi_radius: 64,
    },
    "computer.profile": {
      scenario: "desktop-icon-left-click",
      execute: false,
      confirm_after: true,
      roi_radius: 64,
      after_delay_ms: 120,
    },
    "tools.semantic_dispatch": {
      intent: "请查看当前桌面并安全预演点击目标",
      execute: false,
      confirm_after: true,
      roi_radius: 64,
    },
    "core.read_file": { path: "docs/requirements-management.md", limit: 40 },
    "core.glob_search": { pattern: "*.md", path: "docs" },
    "core.grep_search": { pattern: "REQ-TOOL", path: "docs", head_limit: 20 },
    "core.ToolSearch": { query: "vision computer-use", max_results: 8 },
    "core.Sleep": { duration_ms: 0 },
  };
  return map[toolId] || {};
}

function summarizeToolDryRun(result) {
  const output = result.output || {};
  if (result.tool_id === "vision.find_target" || result.tool_id === "vision.find_region") {
    const grounding = output.grounding || {};
    const point = grounding.point ? `(${grounding.point.x}, ${grounding.point.y})` : "待生成";
    const bbox = grounding.bbox ? `${grounding.bbox.width}×${grounding.bbox.height}` : "无边界框";
    return `${result.tool_id} 安全预演完成：${toolStatusLabel(output.status || "ready")}，坐标 ${point}，边界框 ${bbox}`;
  }
  if (result.tool_id === "computer.safe_context_menu") {
    const itemPoint = output.menu_item_point
      ? `(${output.menu_item_point.x}, ${output.menu_item_point.y})`
      : "待生成";
    return `${result.tool_id} 安全预演完成：${toolStatusLabel(output.status || "ready")}，目标 ${output.target_number || "?"}，坐标 ${itemPoint}，真实执行：${output.executed ? "是" : "否"}`;
  }
  if (result.tool_id === "computer.safe_drag_select") {
    const start = output.start ? `(${output.start.x}, ${output.start.y})` : "待生成";
    const end = output.end ? `(${output.end.x}, ${output.end.y})` : "待生成";
    const points = Array.isArray(output.path) ? output.path.length : 0;
    return `${result.tool_id} 安全预演完成：${toolStatusLabel(output.status || "ready")}，${start} → ${end}，路径点 ${points}，真实执行：${output.executed ? "是" : "否"}`;
  }
  if ([
    "computer.left_click",
    "computer.right_click",
    "computer.double_click",
    "computer.context_menu_select",
    "computer.drag_select",
    "computer.visual_action",
    "computer.scroll",
    "computer.text_input",
    "computer.press_key",
    "computer.hotkey",
  ].includes(result.tool_id)) {
    const point = output.point ? `(${output.point.x}, ${output.point.y})` : "待生成";
    const steps = Array.isArray(output.action_steps) ? output.action_steps.length : 0;
    return `${result.tool_id} 安全预演完成：${output.action || "操作"} ${point}，步骤 ${steps}，真实执行：${output.executed ? "是" : "否"}`;
  }
  if (result.tool_id === "vision.capture_desktop" || result.tool_id === "vision.describe_screen") {
    const capture = output.capture || {};
    return `${result.tool_id} 安全预演完成：截图${capture.exists ? "可用" : "未找到"}，${capture.bytes || 0} 字节，预览地址：${capture.preview_url || "无"}`;
  }
  if (result.tool_id === "computer.closed_loop" || result.tool_id === "tools.semantic_dispatch") {
    const plan = output.dispatch_plan;
    if (plan) {
      const action = plan.action_plan || {};
      const point = action.point ? `(${action.point.x}, ${action.point.y})` : "待生成";
      const pathPoints = Array.isArray(action.path) ? action.path.length : 0;
      const call = plan.llm_tool_call?.name || plan.tool_id;
      return `${result.tool_id} 安全预演完成：${call} ${plan.action} ${point}，路径点 ${pathPoints}，允许执行：${plan.execute_allowed ? "是" : "否"}`;
    }
    const loop = output.closed_loop || output;
    const point = loop.point ? `(${loop.point.x}, ${loop.point.y})` : "未生成";
    return `${result.tool_id} 安全预演完成：${loop.target || loop.route || "工具路由"} ${loop.action || ""} ${point}`;
  }
  if (result.tool_id === "computer.profile") {
    return `${result.tool_id} 安全预演完成：总耗时 ${output.total_elapsed_ms || result.elapsed_ms} 毫秒，真实执行：${output.executed ? "是" : "否"}`;
  }
  if (result.tool_id === "core.glob_search") {
    return `${result.tool_id} 安全预演完成：匹配 ${output.numFiles ?? output.num_files ?? 0} 个文件。`;
  }
  if (result.tool_id === "core.grep_search") {
    return `${result.tool_id} 安全预演完成：匹配 ${output.numMatches ?? output.num_matches ?? 0} 处。`;
  }
  return `${result.tool_id} 安全预演完成，用时 ${result.elapsed_ms} 毫秒。`;
}

function schemaSummary(schema) {
  const required = Array.isArray(schema.required) ? schema.required.join(", ") : "";
  const properties = schema.properties ? Object.keys(schema.properties).join(", ") : "";
  return [
    `类型：${schema.type || "object"}`,
    required ? `必填：${required}` : null,
    properties ? `属性：${properties}` : null,
  ].filter(Boolean).join("\n");
}

function toolStatusLabel(status) {
  const labels = {
    available: "可用",
    ready: "就绪",
    running: "运行中",
    complete: "已完成",
    completed: "已完成",
    error: "异常",
    failed: "失败",
    candidate: "候选",
    disabled: "未启用",
    planned: "规划中",
    invalid: "异常",
    "dry-run-gated": "需闸门",
  };
  return labels[status] || status || "未知";
}

function toolRiskLabel(risk) {
  const labels = {
    low: "低风险",
    medium: "中风险",
    high: "高风险",
  };
  return labels[risk] || "中风险";
}

function renderProfile(result) {
  setText("profile.total", `${result.total_elapsed_ms}ms`);
  const list = document.querySelector('[data-role="profile-phases"]');
  if (!list) {
    return;
  }
  list.replaceChildren();
  result.phases.forEach((phase) => {
    const item = document.createElement("li");
    item.innerHTML = `<strong></strong><span></span>`;
    item.querySelector("strong").textContent = `${phase.name}: ${phase.elapsed_ms}ms`;
    item.querySelector("span").textContent = ` ${phase.status} · ${phase.description}`;
    list.append(item);
  });
}

function getSelectedAgentIds() {
  const checked = document.querySelectorAll('[data-role="agent-targets"] input[type="checkbox"]:checked');
  return Array.from(checked).filter((checkbox) => !checkbox.disabled).map((checkbox) => checkbox.value);
}

function canSendToAgent(agent) {
  return agent?.selectable === true && agent?.enabled === true;
}

function agentTargetSelectionError(targetIds = getSelectedAgentIds()) {
  if (!targetIds.length) return "请先在输入框上方选择发送对象。";
  const selectableIds = new Set(sendableTargets().map((agent) => String(agent.id)));
  if (targetIds.some((id) => !selectableIds.has(id))) {
    return "发送名单包含已不可用的 Agent，请重新确认。";
  }
  const warning = document.querySelector('[data-role="agent-target-warning"]');
  return warning?.dataset.requiresConfirmation === "true"
    ? warning.textContent || "历史发送名单已变化，请重新确认。"
    : "";
}

function updateAgentTriggerText() {
  const trigger = document.querySelector('[data-role="agent-trigger"]');
  if (!trigger) {
    return;
  }
  const selectedIds = getSelectedAgentIds();
  syncChatMemberSelection(selectedIds);
  const fusionTargets = fusionSendableTargets();
  const names = selectedIds.map((id) => {
    const agent = agentRegistry?.agents?.find((candidate) => candidate.id === id)
      || fusionTargets.find((candidate) => candidate.id === id);
    return agent?.display_name || agent?.name || id;
  });
  const label = document.createElement("span");
  label.textContent = names.length ? names.join(", ") : "选择发送对象";
  trigger.replaceChildren(label, wuxiaIconElement("chevron", "agent-trigger-chevron"));
  const targetDescription = !activeChatRoomId ? "请先新建或选择聊天室" : names.length ? `将发送给：${names.join("、")}` : "尚未选择发送对象";
  const sendButton = actionButtons.get("send-message");
  if (sendButton) {
    const running = sendButton.getAttribute("aria-busy") === "true";
    sendButton.title = running ? `正在回复，可继续编辑草稿。下一条${targetDescription}` : targetDescription;
    sendButton.setAttribute("aria-label", `发送消息。${sendButton.title}`);
  }
  const overviewTrigger = document.querySelector('[data-role="overview-agent-trigger"]');
  if (overviewTrigger) {
    overviewTrigger.dataset.selectedAgentIds = selectedIds.join(",");
    overviewTrigger.title = targetDescription;
    overviewTrigger.setAttribute("aria-label", `选择发送对象。${targetDescription}`);
  }
  renderOverviewMascot();
}

function updateSessionTrigger(label) {
  const trigger = document.querySelector('[data-role="session-trigger"]');
  if (trigger && label) {
    trigger.textContent = label;
  }
}

function updateChatRoomTrigger(label) {
  const nextLabel = label || "暂无聊天室";
  const summaryName = document.querySelector('[data-role="chat-room-summary-name"]');
  if (summaryName) {
    summaryName.textContent = nextLabel;
    summaryName.title = nextLabel;
  }
  const summaryStatus = document.querySelector('[data-role="chat-room-summary-status"]');
  if (summaryStatus) {
    summaryStatus.textContent = activeChatRoomId ? "当前会话" : "等待选择";
  }
  setText("chat.current", nextLabel);
  const title = document.querySelector('[data-role="chat-room-title"]');
  if (title) {
    title.textContent = nextLabel;
    title.title = nextLabel;
  }
  renderChatRightRailStatus();
}

function renderProjectTree(entries) {
  renderProjectApiTree(normalizeProjectTreeEntries(entries));
}

function normalizeProjectTreeEntries(entries) {
  return (Array.isArray(entries) ? entries : []).map((entry) => {
    const kind = entry.kind === "dir" || entry.kind === "directory" ? "dir" : "file";
    const relativePath = entry.relative_path || entry.path || entry.name || "";
    const fileSize = Number.isFinite(entry.file_size)
      ? entry.file_size
      : Number.isFinite(entry.size)
        ? entry.size
        : undefined;
    return {
      ...entry,
      name: entry.name || relativePath || "(root)",
      relative_path: relativePath,
      kind,
      file_size: fileSize,
      children: normalizeProjectTreeEntries(entry.children),
      omitted_count: entry.omitted_count || 0,
    };
  });
}

function projectTreeList() {
  return document.querySelector('[data-role="project-tree"]') || document.querySelector(".project-tree");
}

function projectPreviewText() {
  return document.querySelector('[data-role="project-file-preview"]');
}

function projectPreviewMeta() {
  return document.querySelector('[data-role="project-file-meta"]');
}

// 任务: 基础语法高亮关键字表（按语言）。
const SYNTAX_KEYWORDS = {
  rust: new Set(
    "fn let mut pub struct enum impl trait use mod match if else for while loop return self Self async await const static ref move where as dyn crate super in break continue type unsafe box".split(
      " "
    )
  ),
  js: new Set(
    "function let const var if else for while return class extends new this async await import export default from try catch finally throw typeof instanceof of in do switch case break continue yield null undefined true false void delete".split(
      " "
    )
  ),
  py: new Set(
    "def class if elif else for while return import from as try except finally raise with lambda yield pass break continue global nonlocal None True False and or not in is async await del".split(
      " "
    )
  ),
  default: new Set(
    "if else for while return function class import export const let var def fn pub struct enum impl true false null None void".split(
      " "
    )
  ),
};

function syntaxLangForPath(path) {
  const ext = (path || "").split(".").pop().toLowerCase();
  return (
    { rs: "rust", js: "js", mjs: "js", cjs: "js", ts: "js", jsx: "js", tsx: "js", py: "py", json: "js" }[
      ext
    ] || "default"
  );
}

// 轻量语法高亮（单行 token 扫描），生成安全 DOM（textContent，无 innerHTML 注入）。
function highlightLineFragment(lineText, keywords) {
  const frag = document.createDocumentFragment();
  const tokenRe =
    /(\/\/[^\n]*|#[^\n]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)|([\s\S])/g;
  let match;
  let guard = 0;
  while ((match = tokenRe.exec(lineText)) && guard++ < 50000) {
    let cls = null;
    if (match[1]) cls = "tok-comment";
    else if (match[2]) cls = "tok-string";
    else if (match[3]) cls = "tok-number";
    else if (match[4]) cls = keywords.has(match[4]) ? "tok-keyword" : null;
    if (cls) {
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = match[0];
      frag.append(span);
    } else {
      frag.append(document.createTextNode(match[0]));
    }
  }
  return frag;
}

// IDE 编辑器状态：当前载入段（行窗口）+ 截断标记，供 :n 跳转判定是否需远程加载。
const IDE_EDITOR_MAX_BYTES = 200 * 1024;
const IDE_EDITOR_LINE_WINDOW = 400;
let ideEditorState = { path: "", startLine: 1, lineCount: 0, truncated: false, editable: false };
let lspPreviewState = { path: "", handle: "", ready: false, line: 1, character: 1, seq: 0, startSeq: 0, watchSeq: 0 };

function lspPreviewNode(role) {
  return document.querySelector(`[data-role="lsp-preview-${role}"]`);
}

function setLspPreviewStatus(message) {
  const node = lspPreviewNode("status");
  if (node) node.textContent = message;
}

function showLspPreviewResults(title, items = []) {
  const panel = lspPreviewNode("results");
  if (!panel) return;
  panel.hidden = false;
  const heading = document.createElement("strong");
  heading.textContent = title;
  if (!items.length) {
    const empty = document.createElement("p");
    empty.textContent = "暂无结果。";
    panel.replaceChildren(heading, empty);
    return;
  }
  const rows = items.map((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.label;
    button.addEventListener("click", () => { void goToLspPreviewLocation(item.path, item.line, item.character); });
    return button;
  });
  panel.replaceChildren(heading, ...rows);
}

function renderLspPreviewControls({ configured = false, running = false, ready = false, handle = "", message = "" } = {}) {
  const toolbar = lspPreviewNode("toolbar");
  if (!toolbar) return;
  toolbar.hidden = !lspPreviewState.path;
  lspPreviewState.handle = running ? String(handle || "") : "";
  lspPreviewState.ready = running && ready;
  setLspPreviewStatus(message || (running ? "Rust 语言服务已启动" : "Rust 语言服务未启动"));
  const start = actionButtons.get("lsp-preview-start");
  if (start) {
    start.hidden = running;
    start.textContent = configured ? "启动 Rust 服务" : "配置并启动 Rust 服务";
  }
  for (const name of ["refresh", "definition", "references", "close"]) {
    const button = actionButtons.get(`lsp-preview-${name}`);
    if (button) {
      button.hidden = !running;
      if (name === "definition" || name === "references") button.disabled = !ready;
    }
  }
  const position = lspPreviewNode("position");
  if (position) position.hidden = !running;
}

// 仅在当前文件可见、服务索引中时短期刷新；换工程/聊天室/文件即停止。
async function watchLspPreviewReadiness(status) {
  const watchSeq = ++lspPreviewState.watchSeq;
  if (!status.running || status.ready || !status.handle) return;
  const { seq, path, handle } = lspPreviewState;
  const workspace = activeWorkspaceKey, room = activeChatRoomId, session = activeSessionId;
  const current = () => watchSeq === lspPreviewState.watchSeq && seq === lspPreviewState.seq
    && path === lspPreviewState.path && handle === lspPreviewState.handle
    && workspace === activeWorkspaceKey && room === activeChatRoomId && session === activeSessionId
    && !lspPreviewNode("toolbar")?.hidden;
  for (let count = 0; count < 36; count += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 5000));
    if (!current()) return;
    try {
      const latest = await requestJson("/api/lsp/status");
      if (!current()) return;
      renderLspPreviewControls(latest);
      if (!latest.running || latest.ready) return;
    } catch (error) {
      if (current()) setLspPreviewStatus(error.message);
      return;
    }
  }
  if (current()) setLspPreviewStatus("索引仍在进行，可稍后点击刷新查看状态；服务继续运行。");
}

async function updateLspPreviewForFile(path) {
  const seq = ++lspPreviewState.seq;
  lspPreviewState.path = /\.rs$/i.test(path || "") ? path : "";
  lspPreviewState.line = 1;
  lspPreviewState.character = 1;
  lspPreviewNode("results")?.setAttribute("hidden", "");
  if (!lspPreviewState.path) {
    renderLspPreviewControls();
    return;
  }
  try {
    const status = await requestJson("/api/lsp/status");
    if (seq !== lspPreviewState.seq || path !== lspPreviewState.path) return;
    renderLspPreviewControls(status);
    void watchLspPreviewReadiness(status);
    if (status.running && status.ready && status.handle) void refreshLspPreviewDiagnostics();
  } catch (error) {
    if (seq === lspPreviewState.seq) renderLspPreviewControls({ message: error.message });
  }
}

async function startLspPreview() {
  const path = lspPreviewState.path;
  if (!path) return;
  const startSeq = ++lspPreviewState.startSeq;
  const projectScope = projectRequestScope();
  const expectedWorkspace = projectScope.workspace;
  const layoutWorkspaceKey = activeWorkspaceKey;
  const sessionId = activeSessionId;
  const chatRoomId = activeChatRoomId;
  const scopeCurrent = () => layoutWorkspaceKey === activeWorkspaceKey
    && projectRequestScopeCurrent(projectScope)
    && sessionId === activeSessionId && chatRoomId === activeChatRoomId
    && path === lspPreviewState.path && startSeq === lspPreviewState.startSeq;
  if (!sessionId || !chatRoomId || !expectedWorkspace) {
    setLspPreviewStatus("请先选择当前工程、Agent 和聊天室");
    return;
  }
  if (activeIdeViewTab()?.dirty) {
    setLspPreviewStatus("请先保存当前文件，再启动语言服务分析磁盘内容");
    return;
  }
  const button = actionButtons.get("lsp-preview-start");
  if (button) button.disabled = true;
  setLspPreviewStatus("正在启动 Rust 语言服务…");
  try {
    const status = await requestJson("/api/lsp/status");
    if (!scopeCurrent()) return;
    if (!status.configured) {
      await requestJson("/api/lsp/configure", {
        method: "POST", body: JSON.stringify({ preset: "rust-analyzer" }),
      });
      if (!scopeCurrent()) return;
    }
    const started = await requestJson("/api/lsp/start", {
      method: "POST", body: JSON.stringify({
        path, session_id: sessionId, chat_room_id: chatRoomId,
        expected_workspace: expectedWorkspace,
      }),
    });
    if (!scopeCurrent() || path !== lspPreviewState.path) return;
    renderLspPreviewControls(started);
    void watchLspPreviewReadiness(started);
    if (started.ready) await refreshLspPreviewDiagnostics();
  } catch (error) {
    if (scopeCurrent()) setLspPreviewStatus(error.message);
  } finally {
    if (button && startSeq === lspPreviewState.startSeq) button.disabled = false;
  }
}

async function refreshLspPreviewDiagnostics(retry = 0) {
  const { handle, path, seq } = lspPreviewState;
  if (!handle || !path) return;
  if (activeIdeViewTab()?.dirty) {
    setLspPreviewStatus("当前文件未保存，请保存后刷新诊断");
    return;
  }
  try {
    if (!lspPreviewState.ready) {
      const status = await requestJson("/api/lsp/status");
      if (seq !== lspPreviewState.seq || handle !== lspPreviewState.handle) return;
      renderLspPreviewControls(status);
      if (!status.ready) { void watchLspPreviewReadiness(status); return; }
    }
    const result = await requestJson("/api/lsp/diagnostics", {
      method: "POST", body: JSON.stringify({ handle, path }),
    });
    if (seq !== lspPreviewState.seq || handle !== lspPreviewState.handle) return;
    const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : [];
    showLspPreviewResults(`诊断 · ${diagnostics.length}`, diagnostics.map((item) => ({
      path,
      line: Number(item.line) || 1,
      character: Number(item.character) || 1,
      label: `${item.line}:${item.character} ${item.severity || "提示"} · ${item.message || ""}`,
    })));
    if (!diagnostics.length && retry < 4) {
      window.setTimeout(() => { void refreshLspPreviewDiagnostics(retry + 1); }, 1600);
    }
  } catch (error) {
    if (seq === lspPreviewState.seq) {
      if (error.status === 409) renderLspPreviewControls({ configured: true, message: "语言服务已停止，请重新启动" });
      else setLspPreviewStatus(error.message);
    }
  }
}

function captureLspPreviewPosition(event) {
  if (!lspPreviewState.handle || !lspPreviewState.path) return;
  const textarea = event.target.closest?.(".ide-edit-surface");
  if (textarea) {
    const before = textarea.value.slice(0, textarea.selectionStart);
    const lines = before.split("\n");
    lspPreviewState.line = lines.length;
    lspPreviewState.character = lines.at(-1).length + 1;
  } else {
    const row = event.target.closest?.(".code-line");
    if (!row) return;
    lspPreviewState.line = Number(row.dataset.line) || 1;
    lspPreviewState.character = 1;
    const code = row.querySelector(".line-code");
    const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    const legacyCaret = !caret ? document.caretRangeFromPoint?.(event.clientX, event.clientY) : null;
    const node = caret?.offsetNode || legacyCaret?.startContainer;
    const offset = caret?.offset ?? legacyCaret?.startOffset;
    if (code && node && code.contains(node) && Number.isInteger(offset)) {
      const range = document.createRange();
      range.setStart(code, 0);
      range.setEnd(node, offset);
      lspPreviewState.character = range.toString().length + 1;
    }
  }
  const position = lspPreviewNode("position");
  if (position) position.textContent = `${lspPreviewState.line}:${lspPreviewState.character}`;
}

async function navigateLspPreview(kind) {
  const { handle, path, line, character, seq } = lspPreviewState;
  if (!handle || !path) return;
  const tab = activeIdeViewTab();
  if (tab?.dirty) {
    setLspPreviewStatus("请先保存文件，再查询定义或引用");
    return;
  }
  try {
    const result = await requestJson("/api/lsp/navigation", {
      method: "POST", body: JSON.stringify({ handle, path, line, character, kind }),
    });
    if (seq !== lspPreviewState.seq || handle !== lspPreviewState.handle) return;
    const locations = Array.isArray(result.locations) ? result.locations : [];
    showLspPreviewResults(kind === "definition" ? `定义 · ${locations.length}` : `引用 · ${locations.length}`,
      locations.map((item) => ({
        path: item.path,
        line: Number(item.line) || 1,
        character: Number(item.character) || 1,
        label: `${item.path}:${item.line}:${item.character}`,
      })));
  } catch (error) {
    if (seq === lspPreviewState.seq) setLspPreviewStatus(error.message);
  }
}

async function goToLspPreviewLocation(path, line, character = 1) {
  const scope = projectRequestScope();
  const tab = selectedProjectPath !== path ? await openProjectFile(path) : activeIdeViewTab();
  if (!projectRequestScopeCurrent(scope) || !tab || activeIdeViewTab() !== tab || tab.path !== path) return;
  jumpToIdeLine(line, { character });
}

async function closeLspPreview() {
  const handle = lspPreviewState.handle;
  if (!handle) return;
  try {
    await requestJson("/api/lsp/close", { method: "POST", body: JSON.stringify({ handle }) });
    await updateLspPreviewForFile(lspPreviewState.path);
  } catch (error) {
    setLspPreviewStatus(error.message);
  }
}

// 文件内容渲染：委托 renderIdeEditor（行号双栏 + :n 跳转）。保留原函数名兼容旧调用点。
function renderProjectContent(content, lang, meta = "") {
  renderIdeEditor(content, {
    lang,
    meta,
    path: selectedProjectPath,
    startLine: 1,
    highlightLine: null,
  });
}

// 行号 + 代码双栏渲染（plan §4.4）。gutter 用单块文本（保证万行文件滚动 60fps），
// 定宽按最大行号位数；code 逐行（保留行内搜索命中能力）；行号点击复制 path:line。
function renderIdeEditor(content, opts = {}) {
  const {
    lang = "default",
    meta = "",
    path = "",
    startLine = 1,
    highlightLine = null,
    forceTruncated = false,
    truncationNote = "",
  } = opts;
  const preview = projectPreviewText();
  if (!preview) {
    return;
  }
  preview.classList.remove("is-diff", "is-editable");
  preview.classList.add("is-code");

  const text = content || "";
  const allLines = text.split("\n");
  // >200KB 截断展示前 200KB（按完整行切，保留截断提示）。
  let truncated = forceTruncated;
  let displayLines = allLines;
  let effectiveStart = startLine;
  if (!forceTruncated && path && startLine === 1 && text.length > IDE_EDITOR_MAX_BYTES) {
    let len = 0;
    let cut = allLines.length;
    for (let i = 0; i < allLines.length; i++) {
      len += allLines[i].length + 1;
      if (len > IDE_EDITOR_MAX_BYTES) {
        cut = i;
        break;
      }
    }
    if (cut < allLines.length) {
      displayLines = allLines.slice(0, cut);
      truncated = true;
    }
  }
  ideEditorState = {
    path,
    startLine: effectiveStart,
    lineCount: displayLines.length,
    truncated,
    editable: false,
  };

  const editor = document.createElement("div");
  editor.className = "ide-editor";
  editor.dataset.role = "ide-editor";

  const lastNo = effectiveStart + displayLines.length - 1;
  const gutter = document.createElement("pre");
  gutter.className = "ide-gutter";
  const nums = [];
  for (let n = effectiveStart; n <= lastNo; n++) {
    nums.push(String(n));
  }
  gutter.textContent = nums.join("\n");
  gutter.style.minWidth = `${String(lastNo).length}ch`;

  const surface = document.createElement("div");
  surface.className = "ide-code-surface";
  const keywords = SYNTAX_KEYWORDS[lang] || SYNTAX_KEYWORDS.default;
  displayLines.forEach((line, idx) => {
    const row = document.createElement("div");
    row.className = "code-line";
    row.dataset.line = String(effectiveStart + idx);
    const code = document.createElement("span");
    code.className = "line-code";
    code.append(highlightLineFragment(line, keywords));
    row.append(code);
    surface.append(row);
  });

  if (truncated) {
    const notice = document.createElement("div");
    notice.className = "ide-truncate-notice";
    notice.textContent =
      truncationNote ||
      `大文件已截断展示前 ${Math.round(IDE_EDITOR_MAX_BYTES / 1024)}KB，:行号 跳转自动加载该段`;
    editor.append(notice);
  }

  editor.append(gutter, surface);
  preview.replaceChildren(editor);

  // 行号点击复制 path:line（按点击 Y / 行高估算行号）。
  gutter.addEventListener("click", (event) => {
    if (!path) {
      return;
    }
    const rect = gutter.getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(gutter).lineHeight) || 18;
    const y = event.clientY - rect.top;
    const lineNo = Math.max(
      effectiveStart,
      Math.min(lastNo, Math.floor(y / lh) + effectiveStart)
    );
    const text = `${path}:${lineNo}`;
    try {
      navigator.clipboard?.writeText(text);
    } catch (_e) {
      /* clipboard 不可用时静默 */
    }
  });

  const metaNode = projectPreviewMeta();
  if (metaNode) {
    metaNode.textContent = meta || "";
  }

  if (highlightLine) {
    jumpToIdeLine(highlightLine, { smooth: true });
  }
  refreshIdeOutline(path);
}

function ideSetOperationStatus(message, kind = "") {
  const node = document.querySelector('[data-role="ide-operation-status"]');
  if (!node) return;
  node.textContent = message || "";
  node.classList.toggle("is-error", kind === "error");
  node.classList.toggle("is-success", kind === "success");
}

function activeIdeViewTab() {
  const tab = ideState.tabs.find((item) => item.id === ideState.activeTabId);
  return tab?.kind === "view" && tab.workspaceScope === projectWorkspaceScope ? tab : null;
}

function updateIdeSaveButton() {
  const tab = activeIdeViewTab();
  const button = actionButtons.get("project-save");
  if (button) {
    button.disabled = !(tab?.payload?.editable && tab.dirty && !tab.saving);
    button.title = tab?.payload?.editable
      ? (tab.dirty ? "保存当前文件 (Ctrl+S)" : "当前文件已保存")
      : "当前内容只读";
  }
}

function renderIdeEditableEditor(content, opts = {}) {
  const { path = "", meta = "", lineEnding = "lf", encoding = "utf-8" } = opts;
  const preview = projectPreviewText();
  if (!preview) return;
  preview.classList.remove("is-diff");
  preview.classList.add("is-code", "is-editable");
  const editor = document.createElement("div");
  editor.className = "ide-editor is-editable";
  editor.dataset.role = "ide-editor";
  const gutter = document.createElement("pre");
  gutter.className = "ide-gutter";
  const textarea = document.createElement("textarea");
  textarea.className = "ide-edit-surface";
  textarea.dataset.role = "ide-edit-surface";
  textarea.value = content || "";
  textarea.spellcheck = false;
  textarea.wrap = "off";
  textarea.setAttribute("aria-label", `编辑 ${path}`);
  const refreshGutter = () => {
    const count = Math.max(1, textarea.value.split("\n").length);
    gutter.textContent = Array.from({ length: count }, (_, index) => String(index + 1)).join("\n");
    gutter.style.minWidth = `${String(count).length}ch`;
    ideEditorState.lineCount = count;
  };
  textarea.addEventListener("input", () => {
    const tab = activeIdeViewTab();
    if (!tab || tab.path !== path || !tab.payload) return;
    const wasDirty = Boolean(tab.dirty);
    tab.payload.content = textarea.value;
    tab.dirty = textarea.value !== tab.payload.savedContent;
    refreshGutter();
    if (wasDirty !== tab.dirty) renderIdeTabbar();
    updateIdeSaveButton();
    ideSetOperationStatus(tab.dirty ? `未保存：${path}` : `已保存：${path}`);
  });
  textarea.addEventListener("scroll", () => {
    gutter.scrollTop = textarea.scrollTop;
  });
  editor.append(gutter, textarea);
  preview.replaceChildren(editor);
  ideEditorState = {
    path,
    startLine: 1,
    lineCount: 1,
    truncated: false,
    editable: true,
  };
  refreshGutter();
  const metaNode = projectPreviewMeta();
  if (metaNode) {
    metaNode.textContent = `${meta} · 可编辑 · ${encoding.toUpperCase()} · ${lineEnding.toUpperCase()}`;
  }
  refreshIdeOutline(path);
  window.setTimeout(() => textarea.focus(), 0);
}

// Phase 5 P4.1：符号大纲侧条——拉取当前文件全部符号（api_project_symbols?path=），点击跳行。
let ideOutlineSeq = 0;
function ideOutlineSetEmpty(text) {
  const listNode = document.querySelector('[data-role="ide-outline-list"]');
  const countNode = document.querySelector('[data-role="ide-outline-count"]');
  if (countNode) {
    countNode.textContent = "0";
  }
  if (!listNode) {
    return;
  }
  const empty = document.createElement("div");
  empty.className = "ide-outline-empty";
  empty.textContent = text;
  listNode.replaceChildren(empty);
}
async function refreshIdeOutline(path) {
  const seq = ++ideOutlineSeq;
  if (!path) {
    ideOutlineSetEmpty("选择文件查看符号大纲。");
    return;
  }
  let resp;
  try {
    resp = await requestJson(`/api/project/symbols?path=${encodeURIComponent(path)}&limit=500`);
  } catch (_error) {
    if (seq === ideOutlineSeq) {
      ideOutlineSetEmpty("大纲加载失败。");
    }
    return;
  }
  if (seq !== ideOutlineSeq) {
    return;
  }
  const listNode = document.querySelector('[data-role="ide-outline-list"]');
  const countNode = document.querySelector('[data-role="ide-outline-count"]');
  const symbols = Array.isArray(resp?.symbols) ? resp.symbols : [];
  if (countNode) {
    countNode.textContent = String(symbols.length);
  }
  if (!listNode) {
    return;
  }
  if (!symbols.length) {
    ideOutlineSetEmpty(resp?.needs_index ? "符号索引未构建，先在搜索框构建索引。" : "该文件暂无符号。");
    return;
  }
  const rows = symbols.map((symbol) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "ide-outline-row";
    row.dataset.line = String(symbol.line || 1);
    const kind = document.createElement("i");
    kind.className = "ide-outline-kind";
    kind.textContent = (symbol.kind || "?").slice(0, 2);
    kind.title = symbol.kind || "";
    const name = document.createElement("span");
    name.className = "ide-outline-name";
    name.textContent = symbol.name || "";
    name.title = symbol.signature || symbol.name || "";
    const line = document.createElement("small");
    line.className = "ide-outline-line";
    line.textContent = String(symbol.line || "");
    row.append(kind, name, line);
    row.addEventListener("click", () => jumpToIdeLine(symbol.line, { smooth: true }));
    return row;
  });
  listNode.replaceChildren(...rows);
}

// :n 跳转：目标行在已载段内直接高亮滚屏；超出则按 ±400 行请求行窗口重新渲染。
function jumpToIdeLine(lineNo, { smooth = true, character = 1 } = {}) {
  lineNo = Number(lineNo);
  if (!Number.isInteger(lineNo) || lineNo < 1) {
    return false;
  }
  const editor = document.querySelector('.ide-editor[data-role="ide-editor"]');
  if (!editor) {
    return false;
  }
  // 图谱、符号大纲和语言服务共用跳转。编辑区直接按当前草稿定位，避免重载覆盖未保存内容。
  const textarea = editor.querySelector('[data-role="ide-edit-surface"]');
  if (textarea) {
    const lines = textarea.value.split("\n");
    const lineIndex = Math.min(lineNo - 1, lines.length - 1);
    const offset = lines.slice(0, lineIndex).reduce((sum, value) => sum + value.length + 1, 0)
      + Math.min(Math.max(0, character - 1), lines[lineIndex].length);
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(offset, offset);
    const style = getComputedStyle(textarea);
    const center = parseFloat(style.paddingTop) + (lineIndex + 0.5) * parseFloat(style.lineHeight);
    textarea.scrollTop = Math.max(0, center - textarea.clientHeight / 2);
    if (character === 1) textarea.scrollLeft = 0;
    captureLspPreviewPosition({ target: textarea });
    return true;
  }
  const row = editor.querySelector(`.code-line[data-line="${lineNo}"]`);
  if (row) {
    flashIdeLine(row);
    row.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
    return true;
  }
  if (ideEditorState.path) {
    fetchIdeLineWindow(ideEditorState.path, lineNo);
    return true;
  }
  return false;
}

function flashIdeLine(row) {
  row.classList.remove("ide-line-flash");
  void row.offsetWidth; // 强制 reflow 以重启动画
  row.classList.add("ide-line-flash");
  window.setTimeout(() => row.classList.remove("ide-line-flash"), 1300);
}

async function fetchIdeLineWindow(path, lineNo) {
  const scope = projectRequestScope();
  const requestSerial = ++projectLineWindowSerial;
  const tab = activeIdeViewTab();
  const content = tab?.payload?.content;
  const isCurrent = () => projectRequestScopeCurrent(scope)
    && requestSerial === projectLineWindowSerial
    && activeIdeViewTab() === tab
    && tab?.path === path
    && !tab.dirty
    && tab.payload?.content === content
    && ideEditorState.path === path
    && !ideEditorState.editable;
  if (!isCurrent()) return;
  const start = Math.max(1, lineNo - IDE_EDITOR_LINE_WINDOW);
  const end = lineNo + IDE_EDITOR_LINE_WINDOW;
  try {
    const meta = await requestJson(
      `/api/project/file/meta?path=${encodeURIComponent(path)}`
    );
    if (!isCurrent()) return;
    if (!meta.previewable) {
      updateProjectPreview(
        meta.binary ? "此文件为二进制文件，无法作为文本预览。"
          : `此文件超过只读预览上限 ${formatFileSize(meta.max_preview_bytes)}。`,
        "行窗口读取失败"
      );
      return;
    }
    const url = `/api/project/file?path=${encodeURIComponent(path)}&start_line=${start}&end_line=${end}`;
    const response = await requestJson(url);
    if (!isCurrent()) return;
    const metaText = `${meta.relative_path} · ${formatFileSize(meta.file_size)} · 行 ${response.start_line}-${response.end_line}/${response.total_lines || "?"}`;
    renderIdeEditor(response.content, {
      lang: syntaxLangForPath(path),
      meta: metaText,
      path,
      startLine: response.start_line || start,
      highlightLine: lineNo,
      forceTruncated: false,
      truncationNote: `已加载行 ${response.start_line}-${response.end_line}（共 ${response.total_lines || "?"} 行），:行号 可继续跳转`,
    });
  } catch (error) {
    if (isCurrent()) updateProjectPreview(error.message, "行窗口读取失败");
  }
}

function updateProjectPreview(content, meta = "") {
  const preview = projectPreviewText();
  if (preview) {
    preview.classList.remove("is-diff", "is-code", "is-editable");
    preview.textContent = content || "";
  }
  const metaNode = projectPreviewMeta();
  if (metaNode) {
    metaNode.textContent = meta || "";
  }
}

// === 阶段C：统一搜索框 omni-search（文件/@符号/:行）+ Ctrl+点击取词跳转（plan §4.3/§4.5） ===
let ideOmniState = {
  input: null,
  results: null,
  items: [],
  activeIndex: -1,
  debounceTimer: 0,
  pendingSeq: 0,
};

// 跨文件打开 + 跳行（阶段C 用；阶段E 多标签会扩展为真正的 view tab 管理）。
async function openViewTab(path, { line = null, smooth = true } = {}) {
  if (!path) {
    return;
  }
  const scope = projectRequestScope();
  const tab = await openProjectFile(path);
  if (!projectRequestScopeCurrent(scope) || !tab || activeIdeViewTab() !== tab) return;
  if (line && line > 0) {
    // openProjectFile 已从头渲染；目标行若不在已载段，jumpToIdeLine 会按行窗口远程加载。
    jumpToIdeLine(line, { smooth });
  }
}

function initIdeOmniSearch() {
  const input = document.querySelector('[data-role="ide-omni-search"]');
  const results = document.querySelector('[data-role="ide-omni-results"]');
  if (!input || !results || input.dataset.bound === "1") {
    return;
  }
  input.dataset.bound = "1";
  ideOmniState.input = input;
  ideOmniState.results = results;

  input.addEventListener("input", () => {
    if (ideOmniState.debounceTimer) {
      window.clearTimeout(ideOmniState.debounceTimer);
    }
    ideOmniState.debounceTimer = window.setTimeout(() => {
      ideOmniState.debounceTimer = 0;
      runIdeOmniQuery(input.value);
    }, 160);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveIdeOmniActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveIdeOmniActive(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const value = (input.value || "").trim();
      // :123 —— 当前激活 tab 内跳行。
      const lineMatch = value.match(/^:(\d+)$/);
      if (lineMatch) {
        const lineNo = parseInt(lineMatch[1], 10);
        if (lineNo > 0) {
          jumpToIdeLine(lineNo, { smooth: true });
        }
        hideIdeOmniResults();
        input.blur();
        return;
      }
      activateIdeOmniItem();
    } else if (event.key === "Escape") {
      event.preventDefault();
      hideIdeOmniResults();
      input.blur();
    }
  });

  input.addEventListener("blur", () => {
    // 延迟隐藏，给 click/mousedown 留时间触发选中。
    window.setTimeout(() => {
      if (document.activeElement !== input) {
        hideIdeOmniResults();
      }
    }, 180);
  });

  // Ctrl+点击编辑器内标识符 → 取词 → 符号搜索 → 唯一命中直接跳、多命中弹浮层预填 @词。
  const preview = projectPreviewText();
  if (preview && preview.dataset.ideCtrlBound !== "1") {
    preview.dataset.ideCtrlBound = "1";
    preview.addEventListener("click", (event) => {
      if (!(event.ctrlKey || event.metaKey)) {
        return;
      }
      const word = extractIdeWordAtPoint(event.clientX, event.clientY);
      if (!word) {
        return;
      }
      event.preventDefault();
      ideCtrlClickJump(word);
    });
  }
}

// 文件页和代码图谱请求同一份增量索引。切换工程后不复用旧工程的请求。
let projectIndexJob = null;
function requestProjectSymbolIndex() {
  if (projectIndexJob && projectRequestScopeCurrent(projectIndexJob.scope)) return projectIndexJob.request;
  const job = {scope:projectRequestScope()};
  job.request = requestJson("/api/project/symbol-index", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ full: false }),
  }).finally(() => {
    if (projectIndexJob === job) projectIndexJob = null;
  });
  projectIndexJob = job;
  return job.request;
}

async function buildProjectSymbolIndex(event) {
  const scope = projectRequestScope();
  const button = event?.currentTarget || actionButtons.get("project-symbol-index");
  const status = document.querySelector('[data-role="project-symbol-index-status"]');
  setBusy(button, true, "索引中");
  if (status) {
    status.hidden = false;
    status.textContent = "正在增量构建符号索引…";
    status.classList.remove("is-error");
  }
  try {
    const response = await requestProjectSymbolIndex();
    if (!projectRequestScopeCurrent(scope)) return;
    const summary = `增量索引完成：${response.file_count ?? 0} 个文件 · ${response.symbol_count ?? 0} 个符号 · ${response.elapsed_ms ?? 0}ms`;
    if (status) {
      status.textContent = summary;
    }
    const activeTab = ideState.tabs.find((tab) => tab.id === ideState.activeTabId);
    const outlinePath = activeTab?.kind === "view" ? activeTab.path : selectedProjectPath;
    await refreshIdeOutline(outlinePath || "");
    if (!projectRequestScopeCurrent(scope)) return;
    const currentQuery = ideOmniState.input?.value?.trim() || "";
    if (currentQuery) {
      await runIdeOmniQuery(currentQuery);
    }
  } catch (error) {
    if (!projectRequestScopeCurrent(scope)) return;
    if (status) {
      status.textContent = `符号索引失败：${error.message}`;
      status.classList.add("is-error");
    }
    addMessage({
      author: "工程索引",
      text: `增量索引失败：${error.message}`,
      kind: "thought",
      icon: "error-log",
    });
  } finally {
    setBusy(button, false);
  }
}

// 解析 omni 输入并拉取结果。
async function runIdeOmniQuery(rawValue) {
  const input = ideOmniState.input;
  const value = (rawValue ?? "").trim();
  if (!value) {
    hideIdeOmniResults();
    return;
  }
  // :行号 模式：不弹下拉，回车时由 keydown 处理跳转。
  if (/^:\d+$/.test(value)) {
    hideIdeOmniResults();
    return;
  }
  const mySeq = ++ideOmniState.pendingSeq;
  let kind = "file";
  let query = value;
  let pendingLine = null;
  if (value.startsWith("@")) {
    kind = "symbol";
    query = value.slice(1).trim();
  } else {
    // foo :45 → 文件搜索 + 打开后跳 45 行。
    const m = value.match(/^(.*?)\s*:\s*(\d+)\s*$/);
    if (m) {
      query = m[1].trim();
      pendingLine = parseInt(m[2], 10);
    }
  }
  if (!query) {
    hideIdeOmniResults();
    return;
  }
  try {
    let resp;
    if (kind === "symbol") {
      resp = await requestJson(
        `/api/project/symbols?query=${encodeURIComponent(query)}&limit=50`
      );
    } else {
      resp = await requestJson(
        `/api/project/search-files?query=${encodeURIComponent(query)}&limit=50`
      );
    }
    if (mySeq !== ideOmniState.pendingSeq) {
      return; // 被更新的输入抢占
    }
    renderIdeOmniResults(kind, resp, pendingLine);
  } catch (error) {
    if (mySeq === ideOmniState.pendingSeq) {
      renderIdeOmniError(error.message || "search failed");
    }
  }
}

function renderIdeOmniError(message) {
  const box = ideOmniState.results;
  if (!box) return;
  box.innerHTML = "";
  const empty = document.createElement("div");
  empty.className = "ide-omni-empty";
  empty.textContent = message;
  box.append(empty);
  box.hidden = false;
  ideOmniState.items = [];
  ideOmniState.activeIndex = -1;
}

function renderIdeOmniResults(kind, resp, pendingLine) {
  const box = ideOmniState.results;
  if (!box || !ideOmniState.input) return;
  box.innerHTML = "";
  ideOmniState.items = [];
  ideOmniState.activeIndex = -1;

  const items = [];
  if (kind === "symbol") {
    const symbols = (resp && Array.isArray(resp.symbols)) ? resp.symbols : [];
    if (resp && resp.needs_index) {
      const empty = document.createElement("div");
      empty.className = "ide-omni-empty";
      empty.textContent = "符号索引未构建，请点击「索引」按钮后再搜索 @符号。";
      box.append(empty);
      box.hidden = false;
      return;
    }
    const ordered = orderIdeSymbolsForCurrent(symbols);
    ordered.forEach((sym) => {
      items.push({ kind: "symbol", data: sym });
    });
  } else {
    const files = (resp && Array.isArray(resp.files)) ? resp.files : [];
    files.forEach((file) => {
      items.push({ kind: "file", data: file, line: pendingLine });
    });
  }

  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "ide-omni-empty";
    empty.textContent = "无匹配结果";
    box.append(empty);
    box.hidden = false;
    return;
  }

  items.forEach((item, index) => {
    const node = document.createElement("div");
    node.className = "ide-omni-item";
    node.setAttribute("role", "option");
    node.dataset.index = String(index);

    const main = document.createElement("div");
    main.className = "ide-omni-item-main";
    const nameSpan = document.createElement("span");
    nameSpan.className = "ide-omni-item-name";
    const pathSpan = document.createElement("span");
    pathSpan.className = "ide-omni-item-path";

    if (item.kind === "symbol") {
      nameSpan.textContent = item.data.name;
      const kindBadge = document.createElement("span");
      kindBadge.className = "ide-omni-item-kind";
      kindBadge.textContent = item.data.kind || "sym";
      main.append(nameSpan, kindBadge);
      pathSpan.textContent = `${item.data.path}:${item.data.line}`;
    } else {
      const path = item.data.path || "";
      nameSpan.textContent = path.split("/").pop() || path;
      const kindBadge = document.createElement("span");
      kindBadge.className = "ide-omni-item-kind";
      kindBadge.textContent = "file";
      main.append(nameSpan, kindBadge);
      pathSpan.textContent = item.line ? `${path}  ·  跳到 ${item.line} 行` : path;
    }
    node.append(main, pathSpan);

    node.addEventListener("mousedown", (event) => {
      event.preventDefault();
      ideOmniState.activeIndex = index;
      activateIdeOmniItem();
    });
    node.addEventListener("mouseenter", () => {
      ideOmniState.activeIndex = index;
      refreshIdeOmniActive();
    });
    box.append(node);
  });

  ideOmniState.items = items;
  ideOmniState.activeIndex = items.length ? 0 : -1;
  refreshIdeOmniActive();
  box.hidden = false;
}

function refreshIdeOmniActive() {
  const box = ideOmniState.results;
  if (!box) return;
  box.querySelectorAll(".ide-omni-item").forEach((node, index) => {
    node.classList.toggle("is-active", index === ideOmniState.activeIndex);
  });
  const active = box.querySelector(".ide-omni-item.is-active");
  if (active) {
    active.scrollIntoView({ block: "nearest" });
  }
}

function moveIdeOmniActive(delta) {
  const total = ideOmniState.items.length;
  if (!total) {
    return;
  }
  let next = ideOmniState.activeIndex + delta;
  if (next < 0) next = total - 1;
  if (next >= total) next = 0;
  ideOmniState.activeIndex = next;
  refreshIdeOmniActive();
}

function activateIdeOmniItem() {
  const item = ideOmniState.items[ideOmniState.activeIndex];
  if (!item) {
    return;
  }
  if (item.kind === "symbol") {
    openViewTab(item.data.path, { line: item.data.line });
  } else {
    openViewTab(item.data.path, { line: item.line || null });
  }
  hideIdeOmniResults();
  ideOmniState.input?.blur();
}

function hideIdeOmniResults() {
  if (ideOmniState.results) {
    ideOmniState.results.hidden = true;
    ideOmniState.results.innerHTML = "";
  }
  ideOmniState.items = [];
  ideOmniState.activeIndex = -1;
}

// 候选排序：当前文件优先、其次同目录、再全局（plan §4.5）。
function orderIdeSymbolsForCurrent(symbols) {
  const currentPath = ideEditorState.path || selectedProjectPath || "";
  const currentDir = currentPath.includes("/")
    ? currentPath.slice(0, currentPath.lastIndexOf("/"))
    : "";
  return symbols.slice().sort((a, b) => {
    const aCur = a.path === currentPath ? 0 : 1;
    const bCur = b.path === currentPath ? 0 : 1;
    if (aCur !== bCur) return aCur - bCur;
    const aDir = currentDir && a.path.startsWith(currentDir + "/") ? 0 : 1;
    const bDir = currentDir && b.path.startsWith(currentDir + "/") ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
    return 0;
  });
}

// Ctrl+点击取词：在点击坐标处扩展 [A-Za-z_][A-Za-z0-9_]* 边界。
function extractIdeWordAtPoint(x, y) {
  let range = null;
  if (typeof document.caretPositionFromPoint === "function") {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos && pos.offsetNode && pos.offsetNode.nodeType === Node.TEXT_NODE) {
      range = { node: pos.offsetNode, offset: pos.offset };
    }
  } else if (typeof document.caretRangeFromPoint === "function") {
    const r = document.caretRangeFromPoint(x, y);
    if (r && r.startContainer && r.startContainer.nodeType === Node.TEXT_NODE) {
      range = { node: r.startContainer, offset: r.startOffset };
    }
  }
  if (!range) {
    return null;
  }
  const text = range.node.textContent || "";
  const re = /[A-Za-z_][A-Za-z0-9_]*/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (range.offset >= m.index && range.offset <= m.index + m[0].length) {
      return m[0];
    }
  }
  return null;
}

async function ideCtrlClickJump(word) {
  if (!word) return;
  const mySeq = ++ideOmniState.pendingSeq;
  let resp;
  try {
    resp = await requestJson(
      `/api/project/symbols?query=${encodeURIComponent(word)}&limit=50`
    );
  } catch (error) {
    if (mySeq === ideOmniState.pendingSeq) renderIdeOmniError(error.message || "symbol search failed");
    return;
  }
  if (mySeq !== ideOmniState.pendingSeq) {
    return;
  }
  if (resp && resp.needs_index) {
    renderIdeOmniError(`符号索引未构建，无法跳转「${word}」，请先点击「索引」按钮。`);
    return;
  }
  const symbols = (resp && Array.isArray(resp.symbols)) ? resp.symbols : [];
  if (!symbols.length) {
    renderIdeOmniError(`未找到符号「${word}」`);
    return;
  }
  const ordered = orderIdeSymbolsForCurrent(symbols);
  if (ordered.length === 1) {
    const sym = ordered[0];
    openViewTab(sym.path, { line: sym.line });
    return;
  }
  // 多命中：弹浮层预填 @词。
  if (ideOmniState.input) {
    ideOmniState.input.value = "@" + word;
    ideOmniState.input.focus();
  }
  renderIdeOmniResults("symbol", { symbols: ordered }, null);
}

// 目录树/文件栏宽度可拖拽调节（splitter 改 .project-layout 的 --project-tree-w）。
function initProjectSplitter() {
  const splitter = document.querySelector('[data-role="project-splitter"]');
  const layout = document.querySelector(".project-layout");
  if (!splitter || !layout || splitter.dataset.bound === "1") {
    return;
  }
  splitter.dataset.bound = "1";
  let dragging = false;
  splitter.addEventListener("mousedown", (event) => {
    dragging = true;
    event.preventDefault();
    document.body.style.cursor = "col-resize";
  });
  document.addEventListener("mousemove", (event) => {
    if (!dragging) {
      return;
    }
    const rect = layout.getBoundingClientRect();
    const width = Math.max(140, Math.min(rect.width - 200, event.clientX - rect.left));
    layout.style.setProperty("--project-tree-w", `${width}px`);
  });
  document.addEventListener("mouseup", () => {
    if (dragging) {
      dragging = false;
      document.body.style.cursor = "";
    }
  });
}

// 任务1 side-by-side diff：LCS 行对齐两份完整文本，生成 same/del/add 对齐行。
function diffAlignLines(leftLines, rightLines) {
  const n = leftLines.length;
  const m = rightLines.length;
  // 超大文件退化为按行号对齐，避免 O(n*m) 爆内存。
  if (n * m > 4000000) {
    const rows = [];
    const max = Math.max(n, m);
    for (let i = 0; i < max; i++) {
      const l = i < n ? leftLines[i] : null;
      const r = i < m ? rightLines[i] : null;
      const type = l === r ? "same" : l === null ? "add" : r === null ? "del" : "chg";
      rows.push({ type, left: l, right: r });
    }
    return rows;
  }
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        leftLines[i] === rightLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const rows = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (leftLines[i] === rightLines[j]) {
      rows.push({ type: "same", left: leftLines[i], right: rightLines[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rows.push({ type: "del", left: leftLines[i], right: null });
      i++;
    } else {
      rows.push({ type: "add", left: null, right: rightLines[j] });
      j++;
    }
  }
  while (i < n) {
    rows.push({ type: "del", left: leftLines[i], right: null });
    i++;
  }
  while (j < m) {
    rows.push({ type: "add", left: null, right: rightLines[j] });
    j++;
  }
  return rows;
}

// 解析 unified diff 文本为 side-by-side 行（worktree diff 用）。
function parseUnifiedDiffRows(diffText) {
  const rows = [];
  diffText.split("\n").forEach((line) => {
    if (
      !line ||
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      return;
    }
    if (line.startsWith("@@")) {
      rows.push({ type: "hunk", left: line, right: line });
    } else if (line.startsWith("-")) {
      rows.push({ type: "del", left: line.slice(1), right: null });
    } else if (line.startsWith("+")) {
      rows.push({ type: "add", left: null, right: line.slice(1) });
    } else {
      const text = line.replace(/^ /, "");
      rows.push({ type: "same", left: text, right: text });
    }
  });
  return rows;
}

// side-by-side 渲染到共享预览区（两栏 + 差异高亮）。
function renderProjectDiffView(rows, meta = "") {
  const preview = projectPreviewText();
  if (preview) {
    preview.classList.remove("is-code", "is-editable");
    preview.classList.add("is-diff");
    const surface = document.createElement("div");
    surface.className = "diff-sxs";
    // 阶段D：diff 模式下右半 50% 作为拖拽 dropzone（plan §4.6）。
    if (ideViewDiffMode === "diff") {
      surface.classList.add("is-ide-dropzone");
      surface.addEventListener("dragover", (event) => {
        if (!event.dataTransfer?.types?.includes("text/coolzhu-path")) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        surface.classList.add("diff-dropzone-active");
      });
      surface.addEventListener("dragleave", (event) => {
        if (event.target === surface) {
          surface.classList.remove("diff-dropzone-active");
        }
      });
      surface.addEventListener("drop", (event) => {
        const path = event.dataTransfer?.getData("text/coolzhu-path")?.trim();
        if (!path) {
          return;
        }
        event.preventDefault();
        surface.classList.remove("diff-dropzone-active");
        void applyIdeDiffRight(path);
      });
    }
    rows.forEach((row) => {
      if (row.type === "hunk") {
        const hunk = document.createElement("div");
        hunk.className = "diff-row diff-hunk";
        hunk.textContent = row.left;
        surface.append(hunk);
        return;
      }
      const lineNode = document.createElement("div");
      lineNode.className = `diff-row diff-${row.type}`;
      const left = document.createElement("div");
      left.className = "diff-cell diff-left";
      left.textContent = row.left == null ? "" : row.left;
      const right = document.createElement("div");
      right.className = "diff-cell diff-right";
      right.textContent = row.right == null ? "" : row.right;
      lineNode.append(left, right);
      surface.append(lineNode);
    });
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "diff-row diff-hunk";
      empty.textContent = "选择文件后查看对比。";
      surface.append(empty);
    }
    preview.replaceChildren(surface);
  }
  const metaNode = projectPreviewMeta();
  if (metaNode) {
    metaNode.textContent = meta || "";
  }
}

async function loadProjectTree(path = "", successMessage = "目录已刷新。") {
  const scope = projectRequestScope();
  const requestSerial = ++projectTreeRequestSerial;
  const isCurrent = () => projectRequestScopeCurrent(scope) && requestSerial === projectTreeRequestSerial;
  const button = actionButtons.get("project-refresh");
  setBusy(button, true, "加载中");
  setWorkbenchMotionState("project", WORKBENCH_MOTION_STATES.project, true);
  try {
    let url = "/api/project/tree?depth=4&limit=400";
    if (path) {
      url += `&path=${encodeURIComponent(path)}`;
    }
    const response = await requestJson(url);
    if (!isCurrent() || (scope.workspace && response.workspace !== scope.workspace)) return;
    projectTreeRoot = response.root;
    setText("project.path", response.workspace);
    setChatWorkspacePath(response.workspace);
    renderProjectApiTree([response.root], response.warnings || []);
    if (Array.isArray(response.warnings) && response.warnings.length) {
      ideSetOperationStatus(
        `目录已加载，${response.warnings.length} 个异常条目已跳过；其余文件仍完整显示。`,
        "error",
      );
    } else {
      ideSetOperationStatus(successMessage, "success");
    }
    if (!selectedProjectPath && !ideState.activeTabId) {
      updateProjectPreview(
        "选择文件即可预览或编辑。Ctrl+P 搜文件 · @ 搜符号 · :行号 跳转",
        response.root?.name || "项目目录已加载。",
      );
    }
  } catch (error) {
    if (!isCurrent()) return;
    projectTreeRoot = null;
    renderProjectApiTree([]);
    ideSetOperationStatus(`目录刷新失败：${error.message}`, "error");
    if (!ideState.activeTabId) updateProjectPreview(error.message, "项目目录树加载失败");
  } finally {
    if (isCurrent()) {
      setWorkbenchMotionState("project", WORKBENCH_MOTION_STATES.project, false);
      setBusy(button, false);
    }
  }
}

function renderProjectApiTree(entries, warnings = []) {
  const list = projectTreeList();
  if (!list) {
    return;
  }
  list.replaceChildren();
  const nodes = entries || [];
  if (!nodes.length) {
    const item = document.createElement("li");
    item.className = "project-tree-empty";
    item.textContent = "工程目录为空或暂时不可用。";
    list.append(item);
    return;
  }
  const currentRoot = nodes[0];
  if (currentRoot?.kind === "dir" && currentRoot.relative_path) {
    list.append(renderProjectParentNode(currentRoot.relative_path));
  }
  nodes.forEach((entry) => {
    list.append(renderProjectTreeNode(entry, 0));
  });
  if (warnings.length) {
    const warning = document.createElement("li");
    warning.className = "project-tree-warning";
    warning.append(
      wuxiaIconElement("alert-triangle"),
      document.createTextNode(`跳过 ${warnings.length} 个不可读取或无法解析的条目`),
    );
    warning.title = warnings.join("\n");
    list.append(warning);
  }
}

function projectParentPath(path = "") {
  const parts = String(path || "")
    .split("/")
    .filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function renderProjectParentNode(currentPath) {
  const parentPath = projectParentPath(currentPath);
  const item = document.createElement("li");
  item.className = "project-tree-item";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "project-tree-node is-dir is-parent";
  button.dataset.projectPath = parentPath;
  button.dataset.projectKind = "dir";
  button.dataset.projectParent = "true";
  button.style.setProperty("--project-tree-depth", "0");

  const caret = document.createElement("span");
  caret.className = "project-tree-caret";
  const icon = document.createElement("img");
  icon.src = iconUrl("folder");
  icon.alt = "";
  const name = document.createElement("span");
  name.textContent = "返回上一级";
  const target = document.createElement("small");
  target.textContent = parentPath || "工作区根目录";
  button.append(caret, icon, name, target);
  item.append(button);
  return item;
}

function renderProjectTreeNode(entry, depth) {
  const item = document.createElement("li");
  item.className = "project-tree-item";
  const button = document.createElement("button");
  button.type = "button";
  button.className = `project-tree-node is-${entry.kind || "file"}`;
  button.dataset.projectPath = entry.relative_path || "";
  button.dataset.projectKind = entry.kind || "file";
  button.dataset.fileExt = projectFileExtension(entry);
  const gitStatus = projectGitStatus(entry);
  if (gitStatus) {
    button.dataset.gitStatus = gitStatus;
  }
  button.style.setProperty("--project-tree-depth", String(depth));
  button.classList.toggle("is-active", Boolean(selectedProjectPath) && selectedProjectPath === entry.relative_path);
  // 阶段D：树节点可拖拽，dragstart 写入 text/coolzhu-path 供 diff 右半 dropzone 取用（plan §4.6）。
  button.draggable = true;
  button.addEventListener("dragstart", (event) => {
    const dragPath = entry.relative_path || "";
    if (!dragPath || (entry.kind || "file") !== "file") {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData("text/coolzhu-path", dragPath);
    event.dataTransfer.effectAllowed = "copy";
  });

  const children = Array.isArray(entry.children) ? entry.children : [];
  const caret = document.createElement("span");
  caret.className = "project-tree-caret";
  if (entry.kind === "dir" && children.length) {
    caret.classList.add("has-children");
  }
  const icon = document.createElement("img");
  icon.src = iconUrl(projectIconForEntry(entry));
  icon.alt = "";
  const name = document.createElement("span");
  name.textContent = entry.name || entry.relative_path || "（根目录）";
  button.append(caret, icon, name);
  if (entry.kind === "file" && Number.isFinite(entry.file_size)) {
    const size = document.createElement("small");
    size.textContent = formatFileSize(entry.file_size);
    button.append(size);
  }
  item.append(button);

  if (children.length) {
    const childList = document.createElement("ul");
    childList.className = "project-tree-children";
    const expanded = depth === 0 || expandedProjectPaths.has(entry.relative_path || "");
    childList.hidden = !expanded;
    item.classList.toggle("is-expanded", expanded);
    children.forEach((child) => childList.append(renderProjectTreeNode(child, depth + 1)));
    item.append(childList);
  }
  if (entry.omitted_count) {
    const omitted = document.createElement("div");
    omitted.className = "project-tree-omitted";
    omitted.textContent = `另有 ${entry.omitted_count} 项未显示`;
    item.append(omitted);
  }
  return item;
}

function projectFileExtension(entry = {}) {
  if (entry.kind === "dir") {
    return "folder";
  }
  const name = String(entry.name || entry.relative_path || "");
  const match = name.toLowerCase().match(/\.([a-z0-9]+)$/);
  return match?.[1] || "file";
}

function projectIconForEntry(entry = {}) {
  if (entry.kind === "dir") {
    return "folder";
  }
  const ext = projectFileExtension(entry);
  if (["rs", "js", "ts", "tsx", "jsx", "py", "toml", "json", "md", "css", "html"].includes(ext)) {
    return "file-type";
  }
  return "file";
}

function projectGitStatus(entry = {}) {
  const raw = String(entry.git_status || entry.status || "").toLowerCase();
  if (["modified", "m", "changed"].includes(raw)) return "modified";
  if (["added", "a", "new"].includes(raw)) return "added";
  if (["deleted", "d", "removed"].includes(raw)) return "deleted";
  if (["untracked", "u", "unknown"].includes(raw)) return "untracked";
  return "";
}

let projectTreeClickTimer = null;

function toggleProjectTreeNode(node) {
  const item = node.closest(".project-tree-item");
  if (!item) {
    return;
  }
  const childList = item.querySelector(":scope > .project-tree-children");
  const expanded = !item.classList.contains("is-expanded");
  const path = node.dataset.projectPath || "";
  item.classList.toggle("is-expanded", expanded);
  if (childList) {
    childList.hidden = !expanded;
  }
  if (path) {
    if (expanded) {
      expandedProjectPaths.add(path);
    } else {
      expandedProjectPaths.delete(path);
    }
  }
  pulseWorkbenchMotionState("project", WORKBENCH_MOTION_STATES.project, 720);
}

function syncProjectTreeSelection() {
  const list = projectTreeList();
  if (!list) {
    return;
  }
  list.querySelectorAll(".project-tree-node").forEach((node) => {
    node.classList.toggle(
      "is-active",
      Boolean(selectedProjectPath) && node.dataset.projectPath === selectedProjectPath,
    );
  });
}

function onProjectTreeClick(event) {
  const node = event.target.closest("[data-project-path]");
  if (!node) {
    return;
  }
  const path = node.dataset.projectPath || "";
  const kind = node.dataset.projectKind || "file";
  if (kind !== "dir") {
    selectedProjectKind = "file";
    void openProjectFile(path);
    return;
  }
  // “返回上一级”：单击直接进入上级目录
  if (node.dataset.projectParent) {
    selectedProjectPath = "";
    selectedProjectKind = "dir";
    void loadProjectTree(path);
    return;
  }
  selectedProjectPath = path;
  selectedProjectKind = "dir";
  syncProjectTreeSelection();
  // 目录：单击展开/折叠；延迟触发以便与双击（进入子目录）区分
  if (projectTreeClickTimer) {
    clearTimeout(projectTreeClickTimer);
  }
  projectTreeClickTimer = setTimeout(() => {
    projectTreeClickTimer = null;
    toggleProjectTreeNode(node);
  }, 220);
}

function onProjectTreeContextMenu(event) {
  const node = event.target.closest("[data-project-path]");
  if (!node) return;
  event.preventDefault();
  if (node.dataset.projectParent) return;
  selectedProjectPath = node.dataset.projectPath || "";
  selectedProjectKind = node.dataset.projectKind || "file";
  syncProjectTreeSelection();
  ideSetOperationStatus(`已选择：${selectedProjectPath || "工作区根目录"}`);
  const menu = document.getElementById(selectedProjectPath ? "project-entry-menu" : "project-create-menu");
  if (!menu?.showPopover) return;
  if (menu.matches(":popover-open")) menu.hidePopover();
  menu.dataset.x = String(event.clientX);
  menu.dataset.y = String(event.clientY);
  menu.showPopover({ source: node });
}

async function onProjectTreeDblClick(event) {
  const node = event.target.closest("[data-project-path]");
  if (!node) {
    return;
  }
  if ((node.dataset.projectKind || "file") !== "dir") {
    return;
  }
  // 取消待执行的单击（展开/折叠），改为进入子目录
  if (projectTreeClickTimer) {
    clearTimeout(projectTreeClickTimer);
    projectTreeClickTimer = null;
  }
  selectedProjectPath = "";
  selectedProjectKind = "dir";
  await loadProjectTree(node.dataset.projectPath || "");
}

async function openProjectFile(path = selectedProjectPath, { forceReload = false } = {}) {
  if (!path) {
    updateProjectPreview("请先从项目目录树中选择文件。", "尚未选择文件");
    return null;
  }
  const scope = projectRequestScope();
  const requestSerial = ++projectFileOpenSerial;
  projectDiffRequestSerial += 1;
  projectLineWindowSerial += 1;
  const isCurrent = () => projectRequestScopeCurrent(scope)
    && requestSerial === projectFileOpenSerial && selectedProjectPath === path;
  const cached = findIdeTabByKind("view", path, "");
  const draft = forceReload && cached?.dirty ? { payload: cached.payload, content: cached.payload.content } : null;
  if (!forceReload && cached?.dirty && cached.payload?.editable) {
    activateIdeTab(cached.id);
    ideSetOperationStatus(`保留未保存编辑：${path}`);
    return cached;
  }
  const previousPath = selectedProjectPath;
  const previousKind = selectedProjectKind;
  selectedProjectPath = path;
  selectedProjectKind = "file";
  syncProjectTreeSelection();
  try {
    const meta = await requestJson(`/api/project/file/meta?path=${encodeURIComponent(path)}`);
    if (!isCurrent()) return null;
    const metaText = `${meta.relative_path} · ${formatFileSize(meta.file_size)}${meta.binary ? " · 二进制" : ""}`;
    if (!meta.previewable) {
      if (draft) {
        ideSetOperationStatus("磁盘版本无法预览，已保留未保存的编辑。", "error");
        return null;
      }
      updateProjectPreview(meta.binary ? "此文件为二进制文件，无法作为文本预览。"
        : `此文件超过只读预览上限 ${formatFileSize(meta.max_preview_bytes)}。`, metaText);
      void updateLspPreviewForFile("");
      return null;
    }
    const readLimit = meta.editable
      ? Math.max(1, Math.min(Number(meta.file_size) + 3, Number(meta.max_edit_bytes) || 262144))
      : 65536;
    const response = await requestJson(`/api/project/file?path=${encodeURIComponent(path)}&offset=0&limit=${readLimit}`);
    if (!isCurrent()) return null;
    const current = findIdeTabByKind("view", path, "");
    if (draft ? current !== cached || current.payload !== draft.payload || current.payload.content !== draft.content
      : current?.dirty) return null;
    const suffix = !meta.editable && response.next_offset
      ? "\n\n[仅显示文件开头，可在上方输入 :行号 跳转查看对应内容。]"
      : "";
    const content = `${response.content}${suffix}`;
    const lang = syntaxLangForPath(path);
    const payload = {
      content,
      savedContent: content,
      lang,
      meta: metaText,
      editable: Boolean(meta.editable),
      revision: meta.revision || "",
      encoding: meta.encoding || "utf-8",
      lineEnding: meta.line_ending || "lf",
    };
    const tab = openIdeViewTab(path, { payload });
    tab.dirty = false;
    if (meta.editable) {
      renderIdeEditableEditor(content, {
        path,
        meta: metaText,
        encoding: payload.encoding,
        lineEnding: payload.lineEnding,
      });
      ideSetOperationStatus(`可编辑：${path}`);
    } else {
      renderProjectContent(content, lang, `${metaText} · 只读`);
      ideSetOperationStatus(`只读：${path}${meta.binary ? "（二进制）" : "（文件过大或权限受限）"}`);
    }
    renderIdeTabbar();
    updateIdeSaveButton();
    void updateLspPreviewForFile(path);
    return tab;
  } catch (error) {
    if (!isCurrent()) return null;
    if (draft) {
      ideSetOperationStatus(`重新加载失败，已保留编辑：${error.message}`, "error");
      return null;
    }
    selectedProjectPath = previousPath;
    selectedProjectKind = previousKind;
    syncProjectTreeSelection();
    updateProjectPreview(error.message, "文件预览失败");
    void updateLspPreviewForFile("");
    return null;
  }
}

async function saveActiveIdeFile(tab = activeIdeViewTab(), { closing = false } = {}) {
  if (tab?.saving) return false;
  if (!tab?.payload?.editable) {
    ideSetOperationStatus("当前内容不可编辑。", "error");
    return false;
  }
  if (!tab.dirty) {
    ideSetOperationStatus(`无需保存：${tab.path}`);
    return true;
  }
  const scope = projectRequestScope();
  const requestSerial = ++projectFileSaveSerial;
  const originState = ideState;
  const payload = tab.payload;
  const submittedContent = payload.content;
  const submittedRevision = payload.revision;
  const isCurrent = () => projectRequestScopeCurrent(scope) && requestSerial === projectFileSaveSerial;
  const tabStillExists = () => originState.tabs.includes(tab)
    && tab.workspaceScope === scope.workspace && tab.payload === payload;
  const button = actionButtons.get("project-save");
  tab.saving = true;
  setBusy(button, true, "保存中");
  try {
    const result = await requestJson("/api/project/file", {
      method: "PUT",
      body: JSON.stringify({
        expected_workspace: scope.workspace,
        path: tab.path,
        content: submittedContent,
        revision: submittedRevision,
      }),
    });
    if (!tabStillExists()) return false;
    payload.revision = result.revision || payload.revision;
    payload.savedContent = submittedContent;
    tab.dirty = payload.content !== submittedContent;
    if (isCurrent()) {
      renderIdeTabbar();
      updateIdeSaveButton();
      if (activeIdeViewTab() === tab) {
        ideSetOperationStatus(tab.dirty ? `已保存提交时版本，后续编辑仍未保存：${tab.path}` : `已保存：${tab.path}`, "success");
      }
    }
    return isCurrent();
  } catch (error) {
    if (closing) throw error;
    if (!isCurrent() || !tabStillExists() || activeIdeViewTab() !== tab) return false;
    if (error.status === 409 && error.body?.error === "工程目录已变化，请刷新工程文件后重试") {
      ideSetOperationStatus(error.body.error, "error");
    } else if (error.status === 409) {
      ideSetOperationStatus(`保存冲突：${tab.path} 已被外部修改。`, "error");
      const reload = await confirmConsoleAction("保存冲突", "文件已被外部修改。重新加载将放弃当前编辑。", [tab.path],
        "放弃并重新加载", { destructive: true, cancelLabel: "保留编辑" });
      if (reload && isCurrent() && tabStillExists() && activeIdeViewTab() === tab && payload.content === submittedContent) {
        await openProjectFile(tab.path, { forceReload: true });
      }
    } else {
      ideSetOperationStatus(`保存失败：${error.message}`, "error");
    }
    return false;
  } finally {
    tab.saving = false;
    if (isCurrent()) {
      setBusy(button, false);
      updateIdeSaveButton();
    }
  }
}

function currentProjectParentPath() {
  if (!selectedProjectPath) return projectTreeRoot?.relative_path || "";
  return selectedProjectKind === "dir" ? selectedProjectPath : projectParentPath(selectedProjectPath);
}

function projectEntryNameError(name) {
  if (!name.trim()) return "请输入名称。";
  if (name !== name.trim() || name.endsWith(".")) return "首尾不能有空格，结尾不能是句点。";
  if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) return '名称不能包含 < > : " / \\ | ? * 或控制字符。';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return "这是系统保留名称，请换一个名称。";
  return "";
}

// 提交成功才关闭。冲突和网络错误留在原窗口，保留输入及待处理的草稿。
function reviewProjectFile({
  title, path, pathLabel, hint, accept, submit, name = "", parent = "", kind = "file",
  renaming = false, destructive = false, allowDiscard = false, affected = [],
}) {
  const dialog = document.getElementById("project-file-review").content.firstElementChild.cloneNode(true);
  const form = dialog.querySelector("form");
  const [source, destination] = form.querySelectorAll(".project-file-path");
  const field = form.querySelector(".project-file-name");
  const input = field.querySelector("input");
  const error = form.querySelector('[role="alert"]');
  const cancel = form.querySelector('[value="cancel"]');
  const discard = form.querySelector('[value="discard"]');
  const confirm = form.querySelector('[value="accept"]');
  const check = form.querySelector(".project-file-discard");
  const checkbox = check.querySelector("input");
  const dirtyCount = affected.filter(tab => tab.dirty).length;
  const menuId = name && !renaming ? "project-create-menu" : "project-entry-menu";
  const trigger = allowDiscard ? null : document.querySelector(`[popovertarget="${menuId}"]`);
  dialog.classList.toggle("is-destructive", destructive);
  form.querySelector("h2").textContent = title;
  source.querySelector("span").textContent = pathLabel;
  source.querySelector("bdi").textContent = path || "工作区根目录";
  form.querySelector("#project-file-hint").textContent = hint;
  discard.hidden = !allowDiscard;
  if (name) {
    field.hidden = destination.hidden = false;
    field.querySelector("span").textContent = renaming ? "新名称" : (kind === "dir" ? "目录名" : "文件名");
    input.value = name;
  }
  if (affected.length) {
    const details = form.querySelector("details");
    details.hidden = false;
    details.open = Boolean(dirtyCount);
    details.querySelector("summary").textContent = `将关闭 ${affected.length} 个标签`;
    const list = details.querySelector("ul");
    for (const tab of affected) {
      const entry = document.createElement("li");
      entry.textContent = tab.kind === "diff" ? `对比 · ${tab.path} ⇄ ${tab.right}`
        : (tab.dirty ? `未保存 · ${tab.path}` : tab.path);
      entry.classList.toggle("is-dirty", Boolean(tab.dirty));
      list.append(entry);
    }
  }
  if (dirtyCount) {
    check.hidden = false;
    check.querySelector("span").textContent = `同时放弃 ${dirtyCount} 个标签中未保存的更改`;
  }

  let busy = false;
  const update = () => {
    const problem = name ? projectEntryNameError(input.value) : "";
    if (name) {
      destination.querySelector("bdi").textContent = problem ? "—" : (parent ? parent + "/" : "") + input.value;
      input.setAttribute("aria-invalid", String(Boolean(problem)));
    }
    error.textContent = problem;
    confirm.disabled = busy || Boolean(problem) || (renaming && name === input.value) || (dirtyCount > 0 && !checkbox.checked);
    confirm.textContent = busy ? "处理中…" : accept;
    input.readOnly = checkbox.disabled = cancel.disabled = discard.disabled = busy;
  };
  input.addEventListener("input", update);
  checkbox.addEventListener("change", update);
  dialog.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault();
    if (event.key === "Enter" && (event.isComposing || event.repeat)) event.preventDefault();
    event.stopPropagation();
  });
  update();
  return new Promise(resolve => {
    const finish = result => {
      dialog.close();
      dialog.remove();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      resolve(result);
    };
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      if (!busy) finish(null);
    });
    cancel.addEventListener("click", () => finish(null));
    const run = async dropping => {
      if (busy || (!dropping && confirm.disabled)) return;
      busy = true;
      update();
      try {
        finish(await submit({ name: input.value, discard: dropping }));
      } catch (reason) {
        busy = false;
        update();
        error.textContent = reason.message || "操作失败，请重试。";
        if (name) input.focus();
        else cancel.focus();
        error.scrollIntoView({ block: "nearest" });
      }
    };
    discard.addEventListener("click", () => void run(true));
    form.addEventListener("submit", event => {
      event.preventDefault();
      void run(false);
    });
    document.body.append(dialog);
    dialog.showModal();
    if (name) {
      input.focus();
      const dot = name.lastIndexOf(".");
      input.setSelectionRange(0, kind === "file" && dot > 0 ? dot : name.length);
    }
  });
}

function projectPathIncludes(path, candidate) {
  return candidate === path || Boolean(candidate?.startsWith(path + "/"));
}

function selectedProjectTarget() {
  const scope = projectRequestScope();
  const path = selectedProjectPath;
  const kind = selectedProjectKind;
  const root = projectTreeRoot?.relative_path || "";
  const state = ideState;
  const matches = item => item.workspaceScope === scope.workspace
    && (projectPathIncludes(path, item.path) || projectPathIncludes(path, item.right));
  const affected = path ? state.tabs.filter(matches) : [];
  const entry = affected.find(item => item.kind === "view" && item.path === path);
  const drafts = affected.map(tab => ({ tab, content: tab.payload?.content, dirty: tab.dirty }));
  function check({ creating = false } = {}) {
    if (!projectRequestScopeCurrent(scope) || ideState !== state || selectedProjectPath !== path
      || selectedProjectKind !== kind || root !== (projectTreeRoot?.relative_path || "")) {
      throw new Error("工程或选中项已变化，请取消后重新选择。");
    }
    if (!creating && path && (state.tabs.filter(matches).length !== affected.length
      || drafts.some(({ tab, content, dirty }) => !state.tabs.includes(tab) || !matches(tab)
        || tab.payload?.content !== content || tab.dirty !== dirty || tab.saving))) {
      throw new Error("相关文件正在保存或已变化，请取消后重试。");
    }
  }
  return { scope, path, kind, root, state, matches, affected, revision: entry?.payload?.revision || null, check };
}

async function createProjectEntry(kind) {
  const { scope, root, check } = selectedProjectTarget();
  const parent = currentProjectParentPath();
  const label = kind === "dir" ? "目录" : "文件";
  const result = await reviewProjectFile({
    title: `新建${label}`, path: parent, pathLabel: "所在目录", kind, parent,
    name: kind === "dir" ? "新建文件夹" : "新建文件.txt",
    hint: "只需填写名称，路径相对于当前工程。", accept: `创建${label}`,
    submit: ({ name }) => {
      check({ creating: true });
      return requestJson("/api/project/entry", {
        method: "POST",
        body: JSON.stringify({ expected_workspace: scope.workspace, parent_path: parent, name, kind }),
      });
    },
  });
  if (!result || !projectRequestScopeCurrent(scope)) return;
  if (parent) expandedProjectPaths.add(parent);
  selectedProjectPath = result.path;
  selectedProjectKind = kind;
  await loadProjectTree(root, `已创建：${result.path}`);
  if (kind === "file" && projectRequestScopeCurrent(scope) && selectedProjectPath === result.path) {
    await openProjectFile(result.path);
  }
}

async function renameSelectedProjectEntry() {
  const { scope, path, kind, root, state, affected, revision, check } = selectedProjectTarget();
  if (!path) {
    ideSetOperationStatus("请先选择要重命名的文件或目录。", "error");
    return;
  }
  const result = await reviewProjectFile({
    title: kind === "dir" ? "重命名目录" : "重命名文件", path, pathLabel: "原路径",
    kind, parent: projectParentPath(path), name: ideBaseName(path), renaming: true, accept: "重命名",
    hint: affected.some(item => item.dirty) ? "保留未保存的编辑。改名后，按 Ctrl+S 保存到新路径。" : "只更改名称，所在目录不变。",
    submit: ({ name }) => {
      check();
      return requestJson("/api/project/entry", {
        method: "PATCH",
        body: JSON.stringify({ expected_workspace: scope.workspace, path, new_name: name, revision }),
      });
    },
  });
  if (!result) return;
  const renamed = value => projectPathIncludes(path, value) ? result.path + value.slice(path.length) : value;
  for (const item of state.tabs) {
    if (item.workspaceScope !== scope.workspace) continue;
    const original = item.path;
    const originalRight = item.right;
    if (item.path === path) item.path = result.path;
    else item.path = renamed(item.path);
    item.right = renamed(item.right);
    item.title = ideTabTitleOf(item);
    if (item.kind === "diff" && item.payload && (item.path !== original || item.right !== originalRight)) {
      const oldTitle = `对比：${original} ↔ ${originalRight}`;
      const suffix = item.payload.meta?.startsWith(oldTitle) ? item.payload.meta.slice(oldTitle.length) : "";
      item.payload.meta = `对比：${item.path} ↔ ${item.right}${suffix}`;
    }
    if (item.kind === "view" && item.payload && item.path !== original) {
      item.payload.lang = syntaxLangForPath(item.path);
      if (item.payload.meta?.startsWith(original + " · ")) {
        item.payload.meta = item.path + item.payload.meta.slice(original.length);
      }
    }
  }
  persistIdeTabsForScope(scope.workspace, state);
  if (!projectRequestScopeCurrent(scope)) return;
  for (const dir of [...expandedProjectPaths]) {
    if (!projectPathIncludes(path, dir)) continue;
    expandedProjectPaths.delete(dir);
    expandedProjectPaths.add(renamed(dir));
  }
  selectedProjectPath = result.path;
  ideDiffLeft = renamed(ideDiffLeft);
  ideDiffRight = renamed(ideDiffRight);
  syncIdeDiffPathsUI();
  renderIdeTabbar();
  // 编辑器的输入监听器绑定原路径，目录改名后也需要重新绑定。
  const active = affected.find(item => item.id === state.activeTabId);
  if (active) {
    renderIdeTabContent(active);
    if (active.kind === "view") void updateLspPreviewForFile(active.path);
  }
  await loadProjectTree(renamed(root), `已重命名：${result.path}`);
}

async function deleteSelectedProjectEntry() {
  const { scope, path, kind, root, state, matches, affected, revision, check } = selectedProjectTarget();
  if (!path) {
    ideSetOperationStatus("请先选择要删除的文件或目录。", "error");
    return;
  }
  const recursive = kind === "dir";
  const result = await reviewProjectFile({
    title: recursive ? "删除目录？" : "删除文件？", path, pathLabel: "将要删除", affected, destructive: true,
    hint: recursive ? "将永久删除此目录及其全部内容，无法撤销。" : "将永久删除此文件，无法撤销。",
    accept: recursive ? "删除整个目录" : "删除文件",
    submit: () => {
      check();
      return requestJson("/api/project/entry", {
        method: "DELETE",
        body: JSON.stringify({ expected_workspace: scope.workspace, path, revision, recursive, confirm: true }),
      });
    },
  });
  if (!result) return;
  const activeRemoved = state.tabs.some(item => item.id === state.activeTabId && matches(item));
  state.tabs = state.tabs.filter(item => !matches(item));
  if (activeRemoved) state.activeTabId = state.tabs[0]?.id || null;
  persistIdeTabsForScope(scope.workspace, state);
  if (!projectRequestScopeCurrent(scope)) return;
  for (const dir of expandedProjectPaths) {
    if (projectPathIncludes(path, dir)) expandedProjectPaths.delete(dir);
  }
  selectedProjectPath = "";
  selectedProjectKind = "";
  if (projectPathIncludes(path, ideDiffLeft)) ideDiffLeft = "";
  if (projectPathIncludes(path, ideDiffRight)) ideDiffRight = "";
  syncIdeDiffPathsUI();
  if (activeRemoved && state.activeTabId) {
    activateIdeTab(state.activeTabId);
  } else {
    renderIdeTabbar();
    if (!state.activeTabId) {
      ideViewDiffMode = "view";
      updateIdeModeToggleButton();
      updateIdeSaveButton();
      updateProjectPreview("从目录树选择文件进行查看或编辑。", "查看");
      void updateLspPreviewForFile("");
    }
  }
  await loadProjectTree(projectPathIncludes(path, root) ? projectParentPath(path) : root, `已删除：${path}`);
}

// === IDE 工程窗口 · 阶段D：View/Diff 合并按钮状态机（plan §4.6 / 规格5） ===
// view ⇄ diff 往复：进入 diff 以当前 view 文件为左、右默认同路径（self-diff 双栏同内容）；
// 右侧换文件两路：ide-diff-right 输入回车 / 从目录树拖文件到右半 dropzone。
function initProjectActionMenus() {
  for (const trigger of document.querySelectorAll(".ide-toolbar [popovertarget]")) {
    const menu = document.getElementById(trigger.getAttribute("popovertarget"));
    if (!menu) continue;
    const label = menu.querySelector('[data-role="project-entry-target"]');
    const entries = Array.from(menu.querySelectorAll("button"));
    const place = () => {
      const anchor = trigger.getBoundingClientRect();
      const left = menu.dataset?.x != null ? Number(menu.dataset.x) : label ? anchor.right - menu.offsetWidth : anchor.left;
      menu.style.left = `${Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8))}px`;
      const top = menu.dataset?.y != null ? Number(menu.dataset.y)
        : anchor.bottom + 5 + menu.offsetHeight > innerHeight ? anchor.top - menu.offsetHeight - 5 : anchor.bottom + 5;
      menu.style.top = `${Math.max(8, Math.min(top, innerHeight - menu.offsetHeight - 8))}px`;
    };
    let target;
    menu.addEventListener("beforetoggle", event => {
      menu.toggleAttribute("data-open", event.newState === "open");
      if (event.newState !== "open") {
        if (menu.dataset) {
          delete menu.dataset.x;
          delete menu.dataset.y;
        }
        return;
      }
      target = { path: selectedProjectPath, kind: selectedProjectKind, scope: projectRequestScope() };
      if (label) {
        label.textContent = target.path || "请先在目录中选择文件或目录";
        label.title = target.path;
        entries.forEach(button => { button.disabled = !target.path; });
      }
    });
    menu.addEventListener("toggle", event => {
      if (event.newState === "open") {
        place();
        entries.find(button => !button.disabled)?.focus({preventScroll:true});
      }
    });
    window.addEventListener("resize", () => { if (menu.matches(":popover-open")) place(); });
    menu.addEventListener("click", event => {
      if (!event.target.closest("button")) return;
      menu.hidePopover();
      if (!target || !projectRequestScopeCurrent(target.scope) || target.path !== selectedProjectPath || target.kind !== selectedProjectKind) {
        event.stopPropagation();
        ideSetOperationStatus("工程或选中项已变化，请重新选择。", "error");
      }
    }, true);
    menu.addEventListener("keydown", event => {
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const choices = entries.filter(item => !item.disabled);
      const index = choices.indexOf(document.activeElement);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
        : (index + delta + choices.length) % choices.length;
      choices[next]?.focus({preventScroll:true});
    });
  }
}

function toggleIdeViewDiffMode() {
  if (ideViewDiffMode === "view") {
    void enterIdeDiffMode();
  } else {
    void exitIdeDiffMode();
  }
}

function updateIdeModeToggleButton() {
  const button = actionButtons.get("project-mode-toggle");
  const paths = document.querySelector('[data-role="ide-diff-paths"]');
  const diff = ideViewDiffMode === "diff";
  if (button) {
    button.classList.toggle("is-active", diff);
    button.setAttribute("aria-pressed", String(diff));
    button.title = diff ? "结束对比，返回文件查看" : "切换到文件对比";
    button.querySelector('[data-role="ide-mode-toggle-label"]').textContent = diff ? "查看" : "对比";
    button.querySelector('[data-role="ide-mode-toggle-icon"]').src = `./assets/icons-wuxia/${diff ? "vision" : "diff"}.svg`;
  }
  if (paths) paths.hidden = !diff;
}

async function enterIdeDiffMode() {
  const left = selectedProjectPath || ideDiffLeft || "";
  if (!left || selectedProjectKind === "dir") {
    ideSetOperationStatus("请先在目录树选择要对比的文件。", "error");
    return;
  }
  projectFileOpenSerial += 1;
  projectLineWindowSerial += 1;
  ideDiffLeft = left;
  ideDiffRight = left; // 默认 self-diff：左右同路径 → 双栏同内容
  ideViewDiffMode = "diff";
  updateIdeModeToggleButton();
  syncIdeDiffPathsUI();
  await loadIdeDiffFiles(ideDiffLeft, ideDiffRight);
}

async function exitIdeDiffMode() {
  projectDiffRequestSerial += 1;
  window.dispatchEvent(new CustomEvent("coolzhu-project-scope-changed"));
  ideViewDiffMode = "view";
  updateIdeModeToggleButton();
  // 回 view：重新打开左侧文件的普通视图。
  if (ideDiffLeft) {
    await openProjectFile(ideDiffLeft);
  } else if (selectedProjectPath) {
    await openProjectFile(selectedProjectPath);
  } else {
    updateProjectPreview("请从项目目录树中选择要预览的文件。", "查看");
  }
}

function syncIdeDiffPathsUI() {
  const leftLabel = document.querySelector('[data-role="ide-diff-left-label"]');
  const rightInput = document.querySelector('[data-role="ide-diff-right"]');
  if (leftLabel) {
    leftLabel.textContent = ideDiffLeft || "—";
  }
  if (rightInput) {
    rightInput.value = ideDiffRight || "";
  }
}

async function submitIdeDiffRightFromInput() {
  if (ideViewDiffMode !== "diff") {
    return;
  }
  const input = document.querySelector('[data-role="ide-diff-right"]');
  const value = (input?.value || "").trim();
  if (!value) {
    updateProjectPreview("右侧路径为空，请输入要对比的文件路径。", "对比右侧为空");
    return;
  }
  await applyIdeDiffRight(value);
}

async function applyIdeDiffRight(path) {
  if (ideViewDiffMode !== "diff") {
    return;
  }
  ideDiffRight = path;
  syncIdeDiffPathsUI();
  await loadIdeDiffFiles(ideDiffLeft, ideDiffRight);
}

// 调 /api/project/diff-files?left=&right= 取统一 diff；同文件(self-diff)时 diff 为空，
// 回退到双文件抓取 + diffAlignLines 渲染双栏同内容（plan §4.6 规格5）。
// === IDE 工程窗口 · 阶段E：多文件标签页 tab 管理（plan §4.7 / 规格6） ===
// view tab 显示文件名，diff tab 显示 左名⇄右名（同文件 self-diff 显示 文件名⇄自身）；
// 点击激活（按 tab.kind 切 mode 并渲染对应视图）、中键/关闭按钮关闭、关闭激活 tab 后激活右邻；
// 默认保留 12 个标签，优先关闭已保存的后台标签，所有标签都有草稿时保留草稿。

function ideTabNewId() {
  return "ide-tab-" + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}

function ideBaseName(path) {
  if (!path) return "";
  const parts = String(path).replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(path);
}

function ideTabTitleOf(tab) {
  if (tab.kind === "diff") {
    const left = ideBaseName(tab.path);
    if (tab.right && tab.right !== tab.path) {
      return `${left} ⇄ ${ideBaseName(tab.right)}`;
    }
    return `${left} ⇄ 自身`;
  }
  return ideBaseName(tab.path);
}

function ideTabKey(tab) {
  return `${tab.kind}|${tab.path || ""}|${tab.right || ""}`;
}

function findIdeTabByKind(kind, path, right = "") {
  const key = `${kind}|${path || ""}|${right || ""}`;
  return ideState.tabs.find((tab) => tab.workspaceScope === projectWorkspaceScope && ideTabKey(tab) === key) || null;
}

function ideTabsStorageKey(workspaceScope = projectWorkspaceScope) {
  return `${IDE_TABS_STORAGE_KEY}.${encodeURIComponent(workspaceScope)}`;
}

function persistIdeTabsForScope(workspaceScope, state) {
  if (!workspaceScope) return;
  try {
    const data = state.tabs.filter((tab) => tab.workspaceScope === workspaceScope).map((tab) => ({
      id: tab.id,
      kind: tab.kind,
      title: tab.title,
      path: tab.path,
      right: tab.right || "",
      workspaceScope: tab.workspaceScope,
      active: tab.id === state.activeTabId,
    }));
    sessionStorage.setItem(
      ideTabsStorageKey(workspaceScope),
      JSON.stringify({ workspaceScope, tabs: data, activeTabId: state.activeTabId }),
    );
  } catch (_e) {
    /* sessionStorage 不可用时静默降级（刷新存活即可，不入后端） */
  }
}

function restoreIdeTabsFromStorage() {
  if (!projectWorkspaceScope) return;
  try {
    const raw = sessionStorage.getItem(ideTabsStorageKey());
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!data || data.workspaceScope !== projectWorkspaceScope || !Array.isArray(data.tabs)) return;
    ideState.tabs = data.tabs
      .filter((tab) => tab && tab.workspaceScope === projectWorkspaceScope
        && (tab.kind === "view" || tab.kind === "diff") && tab.path)
      .map((tab) => ({
        id: tab.id || ideTabNewId(),
        kind: tab.kind,
        title: tab.title || ideTabTitleOf(tab),
        path: tab.path,
        right: tab.right || "",
        workspaceScope: projectWorkspaceScope,
        active: false,
        payload: null,
      }));
    ideState.activeTabId =
      data.activeTabId && ideState.tabs.some((tab) => tab.id === data.activeTabId)
        ? data.activeTabId
        : (ideState.tabs[0] ? ideState.tabs[0].id : null);
  } catch (_e) {
    ideState.tabs = [];
    ideState.activeTabId = null;
  }
}

function showIdeTabEvictNotice() {
  // 上限超出关最旧未激活 tab，提示一次。
  const notice = document.createElement("div");
  notice.className = "ide-tab-evict-toast";
  notice.textContent = `标签已达 ${IDE_TAB_MAX} 个，已关闭最早打开且没有待保存更改的后台标签。`;
  document.body.append(notice);
  window.setTimeout(() => notice.remove(), 2600);
}

function evictOldestInactiveIdeTab() {
  if (ideState.tabs.length <= IDE_TAB_MAX) {
    return false;
  }
  // 最后一个是刚加入、尚未激活的标签，也不能在这里移除。
  const idx = ideState.tabs.findIndex((tab, index) => index < ideState.tabs.length - 1
    && tab.id !== ideState.activeTabId && !tab.dirty && !tab.saving);
  if (idx < 0) {
    return false;
  }
  ideState.tabs.splice(idx, 1);
  return true;
}

// 只滚动标签条。窄栏的「目录」键固定在左边，需要为它预留空间。
function revealIdeTab(bar, tab = bar.querySelector(".ide-tab.is-active")) {
  if (!tab || !bar.clientWidth) return;
  const left = (bar.querySelector(".project-directory-toggle")?.offsetWidth || 0) + 4;
  const offset = tab.getBoundingClientRect().left - bar.getBoundingClientRect().left;
  const limit = bar.clientWidth - tab.offsetWidth - 4;
  if (offset > limit) bar.scrollLeft += offset - limit;
  else if (offset < left) bar.scrollLeft += offset - left;
}

function renderIdeTabbar() {
  const bar = document.querySelector('[data-role="ide-tabbar"]');
  if (!bar) {
    return;
  }
  const focusInBar = bar.contains(document.activeElement);
  bar.replaceChildren();
  const layout = bar.closest(".project-layout");
  layout?.classList.toggle("has-open-file", ideState.tabs.length > 0);
  if (!ideState.tabs.length) {
    bar.classList.add("is-empty");
    layout?.classList.remove("show-directory");
    return;
  }
  bar.classList.remove("is-empty");
  const directoryToggle = document.createElement("button");
  directoryToggle.type = "button";
  directoryToggle.className = "project-directory-toggle";
  directoryToggle.textContent = "目录";
  directoryToggle.title = "展开或收起工程目录";
  directoryToggle.setAttribute("aria-expanded", String(layout?.classList.contains("show-directory")));
  directoryToggle.addEventListener("click", () => {
    const expanded = layout?.classList.toggle("show-directory") || false;
    directoryToggle.setAttribute("aria-expanded", String(expanded));
  });
  bar.append(directoryToggle);
  ideState.tabs.forEach((tab) => {
    const el = document.createElement("div");
    el.className = "ide-tab" + (tab.id === ideState.activeTabId ? " is-active" : "");
    el.dataset.tabId = tab.id;
    el.title = tab.kind === "diff" ? `对比：${tab.path} ⇄ ${tab.right || tab.path}` : tab.path;
    const label = document.createElement("button");
    label.type = "button";
    label.className = "ide-tab-label";
    label.textContent = tab.title;
    label.setAttribute("aria-pressed", String(tab.id === ideState.activeTabId));
    label.setAttribute("aria-label", el.title + (tab.dirty ? "，未保存" : ""));
    el.classList.toggle("is-dirty", Boolean(tab.dirty));
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ide-tab-close";
    // 图标库中的 stop.svg 是金色交叉线（×）。
    close.append(wuxiaIconElement("stop", "wuxia-icon-only"));
    close.title = `关闭 ${el.title}`;
    close.setAttribute("aria-label", close.title);
    el.append(label, close);
    label.addEventListener("click", () => activateIdeTab(tab.id));
    close.addEventListener("click", () => void closeIdeTab(tab.id));
    el.addEventListener("auxclick", (event) => {
      if (event.button === 1) {
        // 中键关闭
        event.preventDefault();
        closeIdeTab(tab.id);
      }
    });
    el.addEventListener("mousedown", (event) => {
      if (event.button === 1) {
        event.preventDefault();
      }
    });
    bar.append(el);
  });
  const active = bar.querySelector(".ide-tab.is-active");
  if (focusInBar) active?.querySelector(".ide-tab-label")?.focus({ preventScroll: true });
  revealIdeTab(bar, active);
}

function setIdeActiveTab(id, { skipRender = false } = {}) {
  ideState.tabs.forEach((tab) => {
    tab.active = tab.id === id;
  });
  ideState.activeTabId = id;
  document.querySelector('[data-role="ide-tabbar"]')?.closest(".project-layout")?.classList.remove("show-directory");
  const active = ideState.tabs.find((tab) => tab.id === id) || null;
  // 全局 mode 跟随激活 tab 的 kind（plan §4.7）。
  ideViewDiffMode = active ? active.kind : "view";
  updateIdeModeToggleButton();
  persistIdeTabs();
  if (!skipRender) {
    renderIdeTabbar();
  }
  updateIdeSaveButton();
}

function openIdeViewTab(path, { payload = null } = {}) {
  if (!path) {
    return null;
  }
  let tab = findIdeTabByKind("view", path, "");
  if (!tab) {
    tab = {
      id: ideTabNewId(),
      kind: "view",
      path,
      workspaceScope: projectWorkspaceScope,
      right: "",
      title: ideBaseName(path),
      active: false,
      payload: null,
    };
    ideState.tabs.push(tab);
    if (evictOldestInactiveIdeTab()) {
      showIdeTabEvictNotice();
    }
  }
  if (payload) {
    tab.payload = payload;
  }
  setIdeActiveTab(tab.id);
  return tab;
}

function openIdeDiffTab(left, right, { payload = null, updateInPlace = false } = {}) {
  const rightPath = right || left || "";
  const title = ideTabTitleOf({ kind: "diff", path: left, right: rightPath });
  let tab = null;
  if (updateInPlace && ideState.activeTabId) {
    const active = ideState.tabs.find((t) => t.id === ideState.activeTabId);
    if (active && active.kind === "diff" && active.workspaceScope === projectWorkspaceScope) {
      // 当前激活的就是 diff tab：原地更新右栏（plan §4.6 右输入换文件）。
      active.path = left;
      active.right = rightPath;
      active.title = title;
      tab = active;
    }
  }
  if (!tab) {
    tab = findIdeTabByKind("diff", left, rightPath);
    if (!tab) {
      tab = {
        id: ideTabNewId(),
        kind: "diff",
        path: left,
        workspaceScope: projectWorkspaceScope,
        right: rightPath,
        title,
        active: false,
        payload: null,
      };
      ideState.tabs.push(tab);
      if (evictOldestInactiveIdeTab()) {
        showIdeTabEvictNotice();
      }
    } else {
      tab.title = title;
    }
  }
  if (payload) {
    tab.payload = payload;
  }
  setIdeActiveTab(tab.id);
  return tab;
}

function renderIdeTabContent(tab) {
  if (!tab) {
    return;
  }
  if (tab.kind === "diff") {
    if (tab.payload && Array.isArray(tab.payload.rows)) {
      renderProjectDiffView(tab.payload.rows, tab.payload.meta || "");
    } else {
      void loadIdeDiffFiles(tab.path, tab.right || tab.path);
    }
  } else {
    if (tab.payload && tab.payload.content != null) {
      if (tab.payload.editable) {
        renderIdeEditableEditor(tab.payload.content, {
          path: tab.path,
          meta: tab.payload.meta || "",
          encoding: tab.payload.encoding || "utf-8",
          lineEnding: tab.payload.lineEnding || "lf",
        });
      } else {
        renderProjectContent(
          tab.payload.content,
          tab.payload.lang || syntaxLangForPath(tab.path),
          tab.payload.meta || "",
        );
      }
    } else {
      void openProjectFile(tab.path);
    }
  }
}

function activateIdeTab(id) {
  const tab = ideState.tabs.find((t) => t.id === id);
  if (!tab) {
    return;
  }
  projectFileOpenSerial += 1;
  projectLineWindowSerial += 1;
  projectDiffRequestSerial += 1;
  window.dispatchEvent(new CustomEvent("coolzhu-project-scope-changed"));
  setIdeActiveTab(id);
  // 按 tab.kind 切 mode 并同步关联状态，再渲染对应视图。
  selectedProjectPath = tab.path;
  selectedProjectKind = "file";
  syncProjectTreeSelection();
  if (tab.kind === "diff") {
    ideDiffLeft = tab.path;
    ideDiffRight = tab.right || tab.path;
    syncIdeDiffPathsUI();
  }
  renderIdeTabContent(tab);
  if (tab.payload) {
    const mode = tab.kind === "diff" ? "对比" : tab.dirty ? "未保存" : tab.payload.editable ? "可编辑" : "只读";
    ideSetOperationStatus(`${mode}：${tab.title}`);
  }
  if (tab.payload && tab.kind === "view") void updateLspPreviewForFile(tab.path);
  else if (tab.kind === "diff") void updateLspPreviewForFile("");
}

async function closeIdeTab(id) {
  const tab = ideState.tabs.find((item) => item.id === id);
  if (!tab) return;
  if (tab.saving) {
    ideSetOperationStatus("正在保存，请稍后再关闭。");
    return;
  }
  if (tab.dirty) {
    const scope = projectRequestScope();
    const { path, payload } = tab;
    const content = payload.content;
    const unchanged = () => projectRequestScopeCurrent(scope) && ideState.tabs.includes(tab)
      && tab.path === path && tab.payload === payload && payload.content === content && !tab.saving;
    const confirmed = await reviewProjectFile({
      title: "关闭前保存更改？", path, pathLabel: "文件", accept: "保存并关闭",
      hint: "放弃更改会丢失上次保存后的编辑。", allowDiscard: true,
      submit: async ({ discard }) => {
        if (!unchanged()) throw new Error("文件状态已变化，请取消后重新关闭。");
        if (!discard && (!await saveActiveIdeFile(tab, { closing: true }) || tab.dirty)) {
          throw new Error("文件仍有未保存的更改，已保留标签。");
        }
        return true;
      },
    });
    if (!confirmed || !unchanged()) return;
  }
  const idx = ideState.tabs.indexOf(tab);
  const wasActive = tab.id === ideState.activeTabId;
  ideState.tabs.splice(idx, 1);
  if (wasActive) {
    // 关闭激活 tab 后激活右邻（无右邻则左邻）。
    const next = ideState.tabs[idx] || ideState.tabs[idx - 1] || null;
    if (next) {
      activateIdeTab(next.id);
    } else {
      projectFileOpenSerial += 1;
      projectLineWindowSerial += 1;
      projectDiffRequestSerial += 1;
      ideState.activeTabId = null;
      ideViewDiffMode = "view";
      updateIdeModeToggleButton();
      persistIdeTabs();
      renderIdeTabbar();
      updateProjectPreview(
        "请从项目目录树中选择要预览的文件。",
        "查看",
      );
      updateIdeSaveButton();
      ideSetOperationStatus(`已关闭：${tab.title}`);
      void updateLspPreviewForFile("");
    }
  } else {
    persistIdeTabs();
    renderIdeTabbar();
  }
}

// 刷新还原：恢复 tabbar 并激活上次激活的 tab（无 payload，按需重新拉取内容）。
function restoreIdeTabsOnInit() {
  // 未确认当前工程前，旧版无作用域的标签记录不能归到任何工程。
  if (!projectWorkspaceScope) return;
  const inMemory = ideWorkspaceStates.get(projectWorkspaceScope);
  if (inMemory) {
    ideState = inMemory;
  } else {
    ideState = { tabs: [], activeTabId: null };
    restoreIdeTabsFromStorage();
  }
  renderIdeTabbar();
  updateIdeSaveButton();
  if (!ideState.activeTabId) {
    ideViewDiffMode = "view";
    ideDiffLeft = "";
    ideDiffRight = "";
    updateIdeModeToggleButton();
    syncIdeDiffPathsUI();
    return;
  }
  const tab = ideState.tabs.find((t) => t.id === ideState.activeTabId);
  if (!tab) {
    return;
  }
  selectedProjectPath = tab.path;
  selectedProjectKind = "file";
  syncProjectTreeSelection();
  if (tab.kind === "diff") {
    ideViewDiffMode = "diff";
    ideDiffLeft = tab.path;
    ideDiffRight = tab.right || tab.path;
  } else {
    ideViewDiffMode = "view";
    ideDiffLeft = "";
    ideDiffRight = "";
  }
  updateIdeModeToggleButton();
  syncIdeDiffPathsUI();
  renderIdeTabContent(tab);
}

async function loadIdeDiffFiles(left, right) {
  if (!left || !right) {
    updateProjectPreview("请输入两个要对比的文件路径。", "文件对比");
    return;
  }
  const scope = projectRequestScope();
  const requestSerial = ++projectDiffRequestSerial;
  const isCurrent = () => projectRequestScopeCurrent(scope) && requestSerial === projectDiffRequestSerial;
  try {
    const diffResp = await requestJson(
      `/api/project/diff-files?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`,
    );
    if (!isCurrent()) return;
    let rows = parseUnifiedDiffRows(diffResp.diff || "");
    let metaText = `对比：${diffResp.left || left} ↔ ${diffResp.right || right}`;
    if (diffResp.truncated) {
      metaText += " · 内容已截断";
    }
    if (!rows.length) {
      // 同文件 / 内容一致：双栏完整显示文件内容（而非“无差异”占位）。
      const readFile = path => requestJson(`/api/project/file?path=${encodeURIComponent(path)}&offset=0&limit=65536`);
      const leftRequest = readFile(left);
      const [leftFile, rightFile] = await Promise.all([leftRequest, left === right ? leftRequest : readFile(right)]);
      if (!isCurrent()) return;
      const leftLines = (leftFile.content || "").split("\n");
      rows = leftFile.content === rightFile.content
        ? leftLines.map(line => ({ type:"same", left:line, right:line }))
        : diffAlignLines(leftLines, (rightFile.content || "").split("\n"));
      const identical = rows.every((row) => row.type === "same");
      if (leftFile.next_offset || rightFile.next_offset) {
        metaText += identical ? " · 预览部分一致，内容已截断" : " · 仅预览文件开头";
      } else if (identical) {
        metaText += " · 内容一致";
      }
    }
    renderProjectDiffView(rows, metaText);
    // 阶段E：打开/激活 diff tab 并缓存 rows，切换回来时免重新拉取（右栏换文件时原地更新）。
    openIdeDiffTab(left, right, { payload: { rows, meta: metaText }, updateInPlace: true });
  } catch (error) {
    if (isCurrent()) updateProjectPreview(error.message, "文件对比失败");
  }
}

function persistIdeTabs() {
  persistIdeTabsForScope(projectWorkspaceScope, ideState);
}

function executionAvatar(spec) {
  return avatarUrl(avatarForSession({
    id: spec.session_id, avatar: sessionById(spec.session_id)?.avatar,
    provider: spec.provider, model: spec.model,
  }));
}

function initializeWorkbenchWindows() {
  window.CoolzhuNativeBrowserPanel?.init({
    scope: () => ({workspace:activeWorkspaceKey,workspace_path:projectWorkspaceScope,room:activeChatRoomId}),
    frame: () => browserWindowElements().frame,
    address: () => browserWindowElements().input,
    active: () => chatToolWindowId === "browser",
    status: browserWindowSetStatus,
    url: (url, {preserveDraft = false} = {}) => {
      const {input,frame} = browserWindowElements();
      if (input && !preserveDraft) input.value = url;
      if (frame) frame.dataset.currentUrl = url;
      browserWindowUpdateNavigationControls();
      window.CoolzhuWorkspacePanels?.browserLocation(url);
    },
  });
  window.CoolzhuWorkspacePanels?.init({
    scope: () => ({ workspace: activeWorkspaceKey, workspaceId: activeWorkspaceId, room: activeChatRoomId, session: activeSessionId }),
    defaultWidth: CHAT_LAYOUT_DEFAULT_WIDTHS.right,
    setWidth: width => setChatLayoutWidth("right", width, {tool:true,persist:false,preserveScroll:true}),
    active: () => chatToolWindowId,
    label: id => CHAT_TOOL_WINDOW_META[id]?.label,
    open: id => openChatToolWindow(id),
    close: options => closeChatToolWindow({ focusChat: true, restoreTab: false, restoreLayout: false, discardLayoutSnapshot: true, ...options }),
    collapse: (preserveScroll = true) => {
      chatLayoutState.right = chatLayoutState.membersCollapsed ? "closed" : "auto";
      chatLayoutState.narrowOpen = null;
      setChatRightRailTab("collaboration");
      applyChatLayoutState({persist:true,preserveScroll});
    },
    refreshSchedules: () => refreshTaskSchedules(),
    refreshGoals: () => refreshGoals(),
    executionScope: projectRequestScope,
    executionAvatar,
    refreshWechat: () => refreshClawbotWindow({silent:false}),
    resetBrowser: browserWindowResetContext,
    openBrowser: async url => { openChatToolWindow("browser"); const input = document.querySelector('[data-role="browser-window-input"]'); if (input) input.value = url; await browserWindowNavigate(); },
  });
  const workbench = document.querySelector('[data-role="workbench"]');
  if (!workbench) {
    return;
  }
  initProjectSplitter();
  initIdeOmniSearch();
  restoreIdeTabsOnInit();
  const shell = document.querySelector(".ui-redesign");
  const tabs = Array.from(document.querySelectorAll("[data-window-target]"));
  const windows = Array.from(document.querySelectorAll("[data-window-id]"));
  const chatQuickLayoutControls = workbench.querySelector('[data-role="chat-quick-layout-controls"]');
  const requestedWindow = new URLSearchParams(location.search).get("window");
  const requestedFocus = new URLSearchParams(location.search).get("focus");
  const validWindows = new Set(windows.map((windowNode) => windowNode.dataset.windowId).filter(Boolean));
  const requestedToolWindow = validWindows.has(requestedWindow) && requestedWindow !== "chat"
    ? requestedWindow
    : null;

  workbench.dataset.activeWindow = "chat";
  workbench.dataset.activeTool = "";
  workbench.classList.remove("is-folded");
  shell?.classList.remove("all-windows-folded");
  if (chatQuickLayoutControls) {
    chatQuickLayoutControls.hidden = false;
  }
  windows.forEach((windowNode) => {
    windowNode.classList.toggle("is-active", windowNode.dataset.windowId === "chat");
  });
  updateWorkbenchToolDock("chat");

  tabs.forEach(tab => tab.addEventListener("click", () => window.CoolzhuWorkspacePanels?.navigate(tab.dataset.windowTarget)));

  if (requestedToolWindow) {
    queueChatToolWindowRequest(requestedToolWindow);
  }
  if (requestedFocus) {
    window.setTimeout(() => {
      const focusRole = String(requestedFocus).replace(/["\\]/g, "");
      document.querySelector(`[data-role="${focusRole}"]`)?.scrollIntoView({ block: "center", inline: "nearest" });
    }, 250);
  }
}

function attachmentsFromText(text) {
  const forcedImageUrls = new Set(
    Array.from(String(text || "").matchAll(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/g))
      .map((match) => cleanupUrl(match[1])),
  );
  return extractUrls(text).flatMap((url) => {
    const parsed = safeUrl(url);
    const pathname = parsed?.pathname?.toLowerCase() ?? url.toLowerCase();
    const name = decodeURIComponent(pathname.split("/").filter(Boolean).pop() || parsed?.hostname || "链接");
    const kind = attachmentKindForUrl(url, { forceImage: forcedImageUrls.has(url) });
    if (!kind) {
      return [];
    }
    if (kind === "image") {
      return { kind: "image", name, url, mime_type: mimeForExtension(pathname) };
    }
    if (kind === "video") {
      return { kind: "video", name, url, mime_type: mimeForExtension(pathname) };
    }
    if (kind === "audio") {
      return { kind: "audio", name, url, mime_type: mimeForExtension(pathname) };
    }
    if (kind === "document") {
      return { kind: "document", name, url, mime_type: mimeForExtension(pathname) };
    }
    return [];
  });
}

function demoAttachmentsFromText(text) {
  return attachmentsFromText(text);
}

function extractUrls(text) {
  const matches = text.match(/https?:\/\/[^\s<>"'，。；、！？：（）【】《》「」『』]+/g) || [];
  return Array.from(new Set(matches.map(cleanupUrl)));
}

function cleanupUrl(url) {
  return String(url || "").replace(/[),.;，。；）]+$/u, "");
}

function safeUrl(value) {
  try {
    return new URL(value, location.origin);
  } catch {
    return null;
  }
}

function mimeForExtension(pathname) {
  const ext = pathname.split(".").pop()?.split("?")[0] ?? "";
  const map = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    svg: "image/svg+xml",
    mp4: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
    m4v: "video/x-m4v",
    ogv: "video/ogg",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    m4a: "audio/mp4",
    flac: "audio/flac",
    aac: "audio/aac",
    opus: "audio/opus",
    md: "text/markdown",
    markdown: "text/markdown",
    txt: "text/plain",
    log: "text/plain",
    json: "application/json",
  };
  return map[ext] || null;
}

function hasHeader(headers, name) {
  if (!headers) return false;
  const target = String(name).toLowerCase();
  if (headers instanceof Headers) {
    return headers.has(name);
  }
  if (Array.isArray(headers)) {
    return headers.some(([key]) => String(key).toLowerCase() === target);
  }
  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

function withDefaultJsonHeaders(init = {}) {
  const next = { ...init };
  const body = next.body;
  const shouldSetJson =
    body != null
    && typeof body === "string"
    && !hasHeader(next.headers, "content-type");
  if (!shouldSetJson) {
    return next;
  }
  next.headers = {
    ...(next.headers || {}),
    "Content-Type": "application/json",
  };
  return next;
}

function safeErrorBody(text) {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  return normalized.length > 240 ? `${normalized.slice(0, 240)}…` : normalized;
}

async function requestJson(url, init) {
  let response;
  try {
    response = await fetch(url, withDefaultJsonHeaders(init));
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("请求已取消或超时，请稍后重试。");
    throw new Error("无法连接本地服务，请确认控制台已启动后重试。");
  }
  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (error) {
      data = { error: safeErrorBody(text), parse_error: error.message };
    }
  }
  if (!response.ok) {
    // 界面显示服务端可读原因，技术状态保留在结构化字段，避免错误页/路径进入消息框。
    const detail = !data.parse_error && (typeof data.error === "string" ? data.error : data.message);
    const error = new Error(typeof detail === "string" && detail.trim()
      ? detail : "请求未完成，请稍后重试。");
    error.status = response.status;
    error.statusText = response.statusText;
    error.body = data;
    throw error;
  }
  return data;
}

function delay(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function setText(key, value) {
  const node = bindings.get(key);
  if (!node) {
    return;
  }
  if (key === "vision.path") {
    node.title = value;
  }
  node.textContent = key === "project.path" ? workspaceDisplayPath(value) : value;
}

function setVisionPreview(capture) {
  const node = bindings.get("vision.path");
  if (!node) {
    return;
  }
  const overlay = visionWindowEnsureRealtimeOverlay(node);
  const exists = Boolean(capture?.exists);
  const path = capture?.path || "";
  const url = capture?.preview_url || "/api/capture/latest/image";
  node.title = exists ? path : "等待采集";
  node.classList.toggle("is-empty", !exists);
  if (exists) {
    node.style.backgroundImage = `linear-gradient(180deg, rgba(7, 17, 25, 0.08), rgba(7, 17, 25, 0.18)), url("${url}?t=${capture.modified_at || Date.now()}")`;
    node.replaceChildren(overlay);
  } else {
    node.style.backgroundImage = "";
    overlay.replaceChildren();
    const empty = document.createElement("span");
    empty.textContent = "等待采集";
    node.replaceChildren(empty, overlay);
  }
}

const WORKBENCH_MOTION_STATES = Object.freeze({
  project: "mapping",
  settings: "engine-save",
  clawbot: "linked",
  chat: "transmitting",
  browser: "observing",
  tasks: "unlocked",
  memory: "crystal-rise",
  vision: "scanning",
});

const windowMotionTimers = new Map();

function setWorkbenchMotionState(windowId, state, active = true) {
  if (!windowId || !state) {
    return;
  }
  const windowNode = document.querySelector(`.workbench-window[data-window-id="${CSS.escape(windowId)}"]`);
  if (!windowNode) {
    return;
  }
  const timer = windowMotionTimers.get(windowId);
  if (timer) {
    window.clearTimeout(timer);
    windowMotionTimers.delete(windowId);
  }
  if (active) {
    windowNode.dataset.motionState = state;
  } else if (windowNode.dataset.motionState === state) {
    delete windowNode.dataset.motionState;
  }
}

function pulseWorkbenchMotionState(windowId, state, durationMs = 900) {
  setWorkbenchMotionState(windowId, state, true);
  const duration = Math.max(0, Number(durationMs) || 0);
  const timer = window.setTimeout(() => {
    const windowNode = document.querySelector(`.workbench-window[data-window-id="${CSS.escape(windowId)}"]`);
    if (windowNode?.dataset.motionState === state) {
      delete windowNode.dataset.motionState;
    }
    windowMotionTimers.delete(windowId);
  }, duration);
  windowMotionTimers.set(windowId, timer);
}

const busyButtonLabels = new WeakMap();

function setBusy(button, busy, label) {
  if (!button) return;
  if (!button.dataset.label) button.dataset.label = button.textContent.trim() || button.getAttribute("aria-label") || "操作";
  if (busy && !busyButtonLabels.has(button)) {
    busyButtonLabels.set(button, { name: button.getAttribute("aria-label"), title: button.title });
  }
  const original = busyButtonLabels.get(button);
  button.disabled = busy;
  button.classList.toggle("is-busy", busy);
  button.setAttribute("aria-busy", String(Boolean(busy)));
  const text = busy ? (label || "处理中") : button.dataset.label;
  if (busy) button.setAttribute("aria-label", text);
  else if (original) {
    if (original.name === null) button.removeAttribute("aria-label");
    else button.setAttribute("aria-label", original.name);
    busyButtonLabels.delete(button);
  }
  if (button.dataset.iconOnly === "true") {
    button.title = busy ? text : original?.title || text;
    return;
  }
  // 沿现有文字节点更新，保留图标和嵌套 span；不会重复追加文案。
  const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const hidden = node.parentElement?.closest("svg, [aria-hidden='true']");
    if (node.textContent.trim() && (!hidden || !button.contains(hidden))) nodes.push(node);
  }
  if (nodes.length) {
    nodes[0].textContent = text;
    nodes.slice(1).forEach(node => { node.textContent = ""; });
  } else {
    const span = document.createElement("span"); span.textContent = text; button.append(span);
  }
}

function setSendButtonRunning(running) {
  setWorkbenchMotionState("chat", WORKBENCH_MOTION_STATES.chat, running);
  const button = actionButtons.get("send-message");
  const stop = actionButtons.get("stop-reply");
  if (button) {
    button.disabled = running || !activeChatRoomId;
    button.setAttribute("aria-busy", String(running));
  }
  if (stop) {
    stop.hidden = !running;
    stop.disabled = false;
    stop.querySelector('[data-role="stop-reply-label"]').textContent = "停止回复";
  }
  reportConsoleActivity();
  updateAgentTriggerText();
}

// 视频状态与停止等待由独立模块管理，后端状态仍为唯一事实来源。
function scheduleVideoPolling(messageId) {
  window.CoolzhuVideoWait?.start(messageId, {
    scope: () => ({workspace:activeWorkspaceKey,room:activeChatRoomId}),
    matches: scope => scope.workspace === activeWorkspaceKey && scope.room === activeChatRoomId,
    article: id => chatMessageList()?.querySelector(`[data-message-id="${CSS.escape(id)}"]`),
    content: (id,text) => {
      const article = chatMessageList()?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
      const content = article?.querySelector('[data-role="message-content"]');
      if (content) renderRichText(content,text);
    },
    completed: applyVideoToMessage,
    task: (id,value) => { videoRuntimeTasks.set(id,value); refreshVideoTaskCard(); },
    clearTask: id => { videoRuntimeTasks.delete(id); refreshVideoTaskCard(); },
  });
}

function applyVideoToMessage(messageId, url) {
  const list = chatMessageList();
  const article = list?.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
  if (!article) return;
  const contentEl = article.querySelector('[data-role="message-content"]');
  if (contentEl) renderRichText(contentEl, "已根据提示生成视频。");
  renderAttachments(article.querySelector(".attachments"), [
    { kind: "video", name: "agnes-video.mp4", url, mime_type: "video/mp4" },
  ]);
  if (list) list.scrollTop = list.scrollHeight;
}

function upsertMessage(message, { streaming = false, sessionId = message.session_id } = {}) {
  if (window.CoolzhuChatExperience?.intercept(message, streaming)) return null;
  const list = chatMessageList();
  if (!list) {
    return null;
  }
  const messageId = message.id ?? `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  if (message.kind === "assistant-video-pending") {
    scheduleVideoPolling(messageId);
  }
  const existing = list.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
  if (existing) {
    const messageRole = message.role || existing.dataset.messageRole || "";
    const messageKind = message.kind || existing.dataset.messageKind || "";
    existing.className = `message ${kindForMessage(message)}`;
    existing.classList.toggle("is-streaming", streaming);
    existing.classList.toggle("is-selected", selectedMessageIds.has(messageId));
    existing.dataset.messageKind = messageKind;
    if (messageRole) {
      existing.dataset.messageRole = messageRole;
    }
    if (sessionId) existing.dataset.sessionId = sessionId;
    const portrait = existing.querySelector(".portrait");
    if (portrait) {
      const avatarPath = avatarForAuthor(message.author, message.session_id || existing.dataset.sessionId || sessionId, messageRole, messageKind);
      portrait.src = avatarPath ? avatarUrl(avatarPath) : defaultIconUrlForMessage(message);
      existing.classList.toggle("has-session-avatar", Boolean(avatarPath));
      if (avatarPath) {
        existing.style.setProperty("--message-theme", avatarThemeForPath(avatarPath));
      } else {
        existing.style.removeProperty("--message-theme");
      }
    }
    existing.querySelector("strong").textContent = message.author;
    existing.querySelector("[data-message-select]")?.setAttribute("aria-label", `选择${message.author || ""}的消息，${existing.querySelector("time").firstChild.textContent}`);
    updateMessageRecipient(existing);
    const content = existing.querySelector('[data-role="message-content"]') || existing.querySelector("p");
    if (content) {
      renderChatMessageText(content, message.content || "", {
        role: messageRole,
        kind: message.kind || messageKind,
        streaming,
      });
    }
    renderAttachments(existing.querySelector(".attachments"), message.attachments || []);
    attachMessageTraceLink(existing, messageRole, messageKind, streaming);
    list.scrollTop = list.scrollHeight;
    return existing;
  }
  return addMessage({
    id: messageId,
    author: message.author,
    text: message.content || "",
    kind: kindForMessage(message),
    icon: iconForMessage(message),
    attachments: message.attachments || [],
    sessionId,
    streaming,
    role: message.role,
    createdAt: message.created_at,
  });
}

function attachMessageTraceLink(article, role, kind, streaming) {
  const normalizedKind = String(kind || "").toLowerCase();
  const isReply = String(role || "").toLowerCase() === "assistant"
    && (normalizedKind === "assistant-reply" || normalizedKind === "bot");
  const existing = article.querySelector('[data-role="message-trace-link"]');
  if (!isReply || streaming) { existing?.remove(); return; }
  if (existing) return;
  const link = document.createElement("button");
  link.type = "button";
  link.className = "message-trace-link";
  link.dataset.role = "message-trace-link";
  link.textContent = "查看运行过程";
  link.addEventListener("click", () => window.CoolzhuWorkspacePanels?.openTraceArchive(article.dataset.messageId));
  article.querySelector(".attachments")?.after(link);
}

function appendMessageText(id, delta) {
  if (window.CoolzhuChatExperience?.prepareDelta(id, delta)) return;
  const list = chatMessageList();
  const article = list?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
  const content = article?.querySelector('[data-role="message-content"]') || article?.querySelector("p");
  if (!content) {
    return;
  }
  const nextText = `${content.dataset.rawText || content.textContent || ""}${delta}`;
  renderChatMessageText(content, nextText, {
    role: article.dataset.messageRole || "",
    kind: article.dataset.messageKind || "",
    streaming: true,
  });
  article.classList.add("is-streaming");
  list.scrollTop = list.scrollHeight;
}

function addMessage({ id, author, text, kind, icon, attachments = [], createdAt = null, prepend = false, sessionId = null, streaming = false, goalId = null, goalTransient = false, role = null }) {
  if (window.CoolzhuChatExperience?.intercept({ id, content: text, kind, role }, streaming)) return null;
  const list = chatMessageList();
  if (!list) {
    return;
  }
  const messageId = id ?? `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  if (list.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)) {
    return list.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
  }
  list.querySelector('[data-role="chat-message-empty-state"]')?.remove();
  const article = document.createElement("article");
  article.className = `message ${kind}`;
  article.dataset.messageId = messageId;
  article.dataset.createdAt = String(createdAt ?? Date.now());
  article.dataset.messageKind = kind;
  if (role) {
    article.dataset.messageRole = role;
  }
  article.classList.toggle("is-streaming", streaming);
  const avatarPath = avatarForAuthor(author, sessionId, role, kind);
  article.classList.toggle("has-session-avatar", Boolean(avatarPath));
  if (avatarPath) {
    article.style.setProperty("--message-theme", avatarThemeForPath(avatarPath));
  }
  if (sessionId) {
    article.dataset.sessionId = sessionId;
  }
  if (goalId) {
    article.dataset.goalId = goalId;
    article.dataset.goalTransient = goalTransient ? "true" : "false";
  }
  article.innerHTML = `
    <img class="portrait" src="${avatarPath ? avatarUrl(avatarPath) : defaultIconUrlForIcon(icon)}" alt="" />
    <div>
      <span class="message-heading">
        <strong></strong>
        <time>${new Date(createdAt || Date.now()).toLocaleTimeString("zh-CN", { hour12: false })}</time>
        <button type="button" class="message-select" data-message-select aria-pressed="false" title="选择消息，可引用或转交"><span aria-hidden="true">✓</span></button>
      </span>
      <div class="message-content" data-role="message-content"></div>
      <div class="attachments"></div>
    </div>
  `;
  article.querySelector("strong").textContent = author;
  article.querySelector("[data-message-select]").setAttribute("aria-label", `选择${author || ""}的消息，${article.querySelector("time").textContent}`);
  updateMessageRecipient(article);
  renderChatMessageText(article.querySelector('[data-role="message-content"]'), text, {
    role,
    kind,
    streaming,
  });
  renderAttachments(article.querySelector(".attachments"), attachments);
  attachMessageTraceLink(article, role, kind, streaming);
  if (prepend) {
    list.prepend(article);
  } else {
    list.append(article);
    list.scrollTop = list.scrollHeight;
  }
  return article;
}

function renderRichText(container, text = "") {
  if (!container) {
    return;
  }
  container.dataset.rawText = text;
  container.replaceChildren(...richTextNodes(text));
}

const CHAT_CONTEXT_USAGE_FOOTER_RE = /(?:^|\r?\n)\s*---\s*\r?\n\s*(?:Remote )?Context usage:[\s\S]*$/i;

function stripContextUsageFooter(text = "") {
  const source = String(text ?? "");
  const match = source.match(CHAT_CONTEXT_USAGE_FOOTER_RE);
  if (!match) {
    return source;
  }
  return source.slice(0, match.index).replace(/\s+$/, "");
}

function renderChatMessageText(container, text = "", { role = "", kind = "", streaming = false } = {}) {
  if (!container) {
    return;
  }
  const rawText = String(text ?? "");
  const normalizedRole = String(role || "").toLowerCase();
  const normalizedKind = String(kind || "").toLowerCase();
  const isStandardAssistant = normalizedRole === "assistant"
    || normalizedKind === "assistant-reply"
    || normalizedKind === "assistant-fallback"
    || normalizedKind === "assistant";
  const displayText = isStandardAssistant ? stripContextUsageFooter(rawText) : rawText;
  // 流式增量和历史/最终 upsert 都保留原文，只在标准聊天 DOM 显示层过滤尾注。
  void streaming;
  container.dataset.rawText = rawText;
  if (normalizedKind.split(/\s+/).includes("fusion-decision")) {
    renderFusionDecisionCard(container, rawText);
    return;
  }
  container.replaceChildren(...richTextNodes(displayText));
}

// ── Fusion 决策卡片：[fusion-decision]{json} 行携带机读数据，选项可点击回答 ──
const FUSION_DECISION_MARKER = /^\[fusion-decision\](\{.*\})\s*$/m;
const fusionDecisionCards = new Map();

function fusionDecisionParse(rawText) {
  const match = String(rawText || "").match(FUSION_DECISION_MARKER);
  if (!match) {
    return null;
  }
  try {
    const data = JSON.parse(match[1]);
    if (!data || typeof data.id !== "string") {
      return null;
    }
    return { data, visibleText: String(rawText).replace(match[0], "").trim() };
  } catch {
    return null;
  }
}

function renderFusionDecisionCard(container, rawText) {
  const parsed = fusionDecisionParse(rawText);
  if (!parsed) {
    container.replaceChildren(...richTextNodes(rawText));
    return;
  }
  const { data, visibleText } = parsed;
  if (data.answered) {
    // answered 回执卡片：标记同 id 的待答卡片，同时自身显示为只读摘要。
    fusionDecisionCards.set(data.id, { answered: true, answer: data.answer });
    document
      .querySelectorAll(`[data-fusion-decision="${CSS.escape(data.id)}"]`)
      .forEach((card) => markFusionDecisionAnswered(card, data.answer));
  }
  const prior = fusionDecisionCards.get(data.id);
  container.replaceChildren(...richTextNodes(visibleText));
  const card = document.createElement("div");
  card.className = "fusion-decision-card";
  card.dataset.fusionDecision = data.id;
  if (data.answered) {
    card.classList.add("is-answered");
    const note = document.createElement("div");
    note.className = "fusion-decision-answer";
    note.textContent = `已选择：${data.answer || "—"}`;
    card.append(note);
  } else {
    if (prior?.answered) {
      card.classList.add("is-answered");
    }
    const list = document.createElement("div");
    list.className = "fusion-decision-options";
    (Array.isArray(data.options) ? data.options : []).forEach((option, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "fusion-decision-option";
      // 后端按 id 或 label 匹配：主持没给 id 时传 label。
      button.dataset.optionId = option.id || option.label || `opt-${index}`;
      const title = document.createElement("span");
      title.textContent = option.label || String(option);
      button.append(title);
      if (option.detail) {
        const detail = document.createElement("small");
        detail.textContent = option.detail;
        button.append(detail);
      }
      button.addEventListener("click", () => answerFusionDecision(card, data.id, button.dataset.optionId, title.textContent));
      list.append(button);
    });
    if (list.childElementCount) {
      card.append(list);
    }
    if (data.allow_free_text !== false) {
      const row = document.createElement("div");
      row.className = "fusion-decision-freetext";
      const input = document.createElement("input");
      input.type = "text";
      input.placeholder = "或直接输入你的决定…";
      const submit = document.createElement("button");
      submit.type = "button";
      submit.className = "fusion-decision-submit";
      submit.textContent = "提交";
      const send = () => {
        const text = input.value.trim();
        if (text) {
          answerFusionDecision(card, data.id, null, text, text);
        }
      };
      submit.addEventListener("click", send);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          send();
        }
      });
      row.append(input, submit);
      card.append(row);
    }
    if (prior?.answered) {
      markFusionDecisionAnswered(card, prior.answer);
    }
  }
  container.append(card);
}

function markFusionDecisionAnswered(card, answer) {
  card.classList.add("is-answered");
  card.querySelectorAll("button, input").forEach((element) => {
    element.disabled = true;
  });
  if (!card.querySelector(".fusion-decision-answer")) {
    const note = document.createElement("div");
    note.className = "fusion-decision-answer";
    note.textContent = `已选择：${answer || "—"}`;
    card.append(note);
  }
}

async function answerFusionDecision(card, decisionId, optionId, label, freeText = null) {
  if (card.classList.contains("is-answered")) {
    return;
  }
  card.querySelectorAll("button, input").forEach((element) => {
    element.disabled = true;
  });
  try {
    await requestJson(`/api/fusion/decisions/${encodeURIComponent(decisionId)}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(optionId ? { option_id: optionId } : { free_text: freeText || label }),
    });
    fusionDecisionCards.set(decisionId, { answered: true, answer: label });
    markFusionDecisionAnswered(card, label);
  } catch (error) {
    card.querySelectorAll("button, input").forEach((element) => {
      element.disabled = false;
    });
    const note = document.createElement("div");
    note.className = "fusion-decision-error";
    note.textContent = `提交失败：${error.message || error}`;
    card.append(note);
  }
}

function richTextNodes(text) {
  const fragment = document.createDocumentFragment();
  const lines = String(text || "").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (index > 0) {
      fragment.append(document.createElement("br"));
    }
    appendInlineRichText(fragment, line);
  });
  return Array.from(fragment.childNodes);
}

function appendInlineRichText(parent, text) {
  // 裸网址遇中文句读即结束；明确 Markdown 链接仍保留原有目标解析。
  const pattern = /(!?\[([^\]]+)\]\((<[^>]+>|[^)\r\n]+)\))|(https?:\/\/[^\s<>"')，。；、！？：（）【】《》「」『』]+)|(`[^`]+`)|(\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > lastIndex) {
      parent.append(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    if (match[1]) {
      const isImage = match[1].startsWith("!");
      const label = match[2];
      const url = cleanupUrl(match[3].replace(/^<|>$/g, ""));
      const attachmentKind = attachmentKindForUrl(url, { forceImage: isImage });
      if (attachmentKind) {
        appendRichMedia(parent, url, label || url, attachmentKind);
      } else {
        parent.append(richLinkNode(url, label || url));
      }
    } else if (match[4]) {
      const url = cleanupUrl(match[4]);
      const attachmentKind = attachmentKindForUrl(url);
      if (attachmentKind) {
        appendRichMedia(parent, url, url, attachmentKind);
      } else {
        parent.append(richLinkNode(url, url));
      }
    } else if (match[5]) {
      const code = document.createElement("code");
      code.textContent = match[5].slice(1, -1);
      parent.append(code);
    } else if (match[6]) {
      const strong = document.createElement("strong");
      strong.textContent = match[6].slice(2, -2);
      parent.append(strong);
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parent.append(document.createTextNode(text.slice(lastIndex)));
  }
}

function appendRichMedia(parent, url, label, kind) {
  const ref = window.CoolzhuContentPreview?.reference(url, label, `${kind}/*`);
  if (!ref) { parent.append(document.createTextNode(label || url)); return; }
  if (kind === "audio") {
    parent.append(richAudioNode(url, label));
    return;
  }
  // 本地引用通过工程内容接口，不让浏览器把相对文件路径误当静态页面地址。
  if (kind === "image") {
    parent.append(richImageNode(url, label));
    return;
  }
  if (kind === "video") {
    parent.append(richVideoNode(url, label));
    return;
  }
  const link = richLinkNode(url, label || url);
  link.classList.add("rich-media-link", `is-${kind}`);
  parent.append(link);
}

function chatMediaSource(url, kind) {
  const ref = window.CoolzhuContentPreview?.reference(url, "", `${kind}/*`);
  return ref?.file ? `/api/project/file/content?path=${encodeURIComponent(ref.locator)}` : ref?.locator || "";
}

function chatMediaPreviewButton(url, label, kind) {
  const button = document.createElement("button");
  button.type = "button"; button.className = "chat-media-preview-button";
  button.dataset.contentRef = url; button.dataset.contentLabel = label;
  button.dataset.contentMime = `${kind}/*`;
  button.setAttribute("aria-label", `在侧栏查看${kind === "image" ? "图片" : "视频"}：${label}`);
  button.title = button.getAttribute("aria-label");
  return button;
}

function richAudioNode(url, label) {
  const frame = document.createElement("span");
  frame.className = "rich-media-frame is-audio";
  const audio = document.createElement("audio");
  audio.className = "rich-media-control";
  audio.src = chatMediaSource(url, "audio");
  audio.controls = true;
  audio.preload = "metadata";
  frame.append(audio, richLinkNode(url, label || "打开音频"));
  return frame;
}

function richImageNode(url, label) {
  const frame = document.createElement("span");
  frame.className = "rich-media-frame is-image";
  const image = document.createElement("img");
  image.className = "rich-media-control";
  image.src = chatMediaSource(url, "image");
  image.alt = label || "图片";
  image.loading = "lazy";
  const link = richLinkNode(url, label || "打开图片");
  const preview = chatMediaPreviewButton(url, label || "图片", "image");
  preview.append(image);
  // 图片加载失败时回退为纯链接，避免破图。
  image.addEventListener("error", () => {
    frame.classList.add("is-failed");
    preview.remove();
  });
  frame.append(preview, link);
  return frame;
}

function chatVideoReference(url, label) {
  const preview = chatMediaPreviewButton(url, label || "视频", "video");
  preview.classList.add("is-video-reference");
  const icon = document.createElement("span"); icon.className = "chat-video-reference-icon";
  icon.textContent = "▷"; icon.setAttribute("aria-hidden", "true");
  const name = document.createElement("span"); name.textContent = label || "视频";
  preview.append(icon, name); return preview;
}

function richVideoNode(url, label) {
  const frame = document.createElement("span");
  frame.className = "rich-media-frame is-video";
  frame.append(chatVideoReference(url, label || "视频"));
  return frame;
}

function richLinkNode(url, label) {
  const ref = window.CoolzhuContentPreview?.reference(url, label);
  const link = document.createElement(ref ? "a" : "span");
  if (ref) { link.href = ref.file ? "#" : ref.locator; link.dataset.contentRef = ref.locator; link.dataset.contentLabel = label; }
  link.target = "_blank";
  link.rel = "noreferrer noopener";
  link.textContent = label;
  return link;
}

function renderAttachments(container, attachments = []) {
  if (!container) {
    return;
  }
  container.replaceChildren();
  attachments.forEach((attachment) => {
    const url = attachment.url || "";
    const kind = attachmentKindForAttachment(attachment);
    const parsed = safeUrl(url);
    const canPreviewUrl = parsed && ["http:", "https:", "blob:", "file:", "data:"].includes(parsed.protocol);
    if (canPreviewUrl && kind === "audio") {
      const frame = document.createElement("span");
      frame.className = "attachment-media-frame";
      const audio = document.createElement("audio");
      audio.className = "attachment-preview";
      audio.src = chatMediaSource(url, "audio");
      audio.controls = true;
      audio.preload = "metadata";
      frame.append(audio, attachmentLink(attachment, "打开音频"));
      container.append(frame);
      return;
    }
    if (canPreviewUrl && kind === "image") {
      const frame = document.createElement("span");
      frame.className = "attachment-media-frame";
      const link = attachmentLink(attachment, "打开图片");
      const image = document.createElement("img");
      image.className = "attachment-preview";
      image.src = chatMediaSource(url, "image");
      image.alt = attachment.name || "图片附件";
      image.loading = "lazy";
      const preview = chatMediaPreviewButton(url, attachment.name || "图片附件", "image");
      preview.append(image);
      image.addEventListener("error", () => {
        frame.classList.add("is-failed");
        preview.remove();
      });
      frame.append(preview, link);
      container.append(frame);
      return;
    }
    if (canPreviewUrl && kind === "video") {
      container.append(chatVideoReference(url, attachment.name || "视频附件"));
      return;
    }
    container.append(attachmentLink(attachment, attachment.kind || "链接"));
  });
}

function attachmentKindForAttachment(attachment) {
  const mime = String(attachment?.mime_type || attachment?.mime || attachment?.content_type || "").toLowerCase();
  if (mime.startsWith("image/")) {
    return "image";
  }
  if (mime.startsWith("audio/")) {
    return "audio";
  }
  if (mime.startsWith("video/")) {
    return "video";
  }
  return attachment?.kind || attachmentKindForUrl(attachment?.url || "");
}

function attachmentIconForKind(kind) {
  if (kind === "audio") {
    return iconUrl("media-audio-wave");
  }
  if (kind === "video") {
    return iconUrl("media-video-film");
  }
  if (kind === "image") {
    return iconUrl("image-preview");
  }
  return iconUrl("file");
}

function isImageUrl(url) {
  const parsed = safeUrl(url || "");
  const path = parsed?.pathname?.toLowerCase() || String(url || "").toLowerCase();
  return /\.(png|jpe?g|gif|webp|bmp|svg)(?:[?#].*)?$/i.test(url || "")
    || /\/image\/(png|jpe?g|gif|webp|bmp|svg)$/i.test(path)
    || /[?&](format|type)=(png|jpe?g|gif|webp|bmp|svg)(?:&|$)/i.test(url || "");
}

function isVideoUrl(url) {
  const parsed = safeUrl(url || "");
  const path = parsed?.pathname?.toLowerCase() || String(url || "").toLowerCase();
  return /\.(mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i.test(url || "")
    || /\/video\/(mp4|webm|mov|m4v|ogv)$/i.test(path)
    || /[?&](format|type)=(mp4|mov|m4v|ogv)(?:&|$)/i.test(url || "");
}

function isAudioUrl(url) {
  const parsed = safeUrl(url || "");
  const path = parsed?.pathname?.toLowerCase() || String(url || "").toLowerCase();
  return /\.(mp3|wav|ogg|oga|webm|m4a|flac|aac|opus)(?:[?#].*)?$/i.test(url || "")
    || /\/audio\/(mpeg|mp3|wav|ogg|oga|webm|mp4|m4a|flac|aac|opus)$/i.test(path)
    || /[?&](format|type)=(mp3|wav|ogg|oga|webm|m4a|flac|aac|opus)(?:&|$)/i.test(url || "");
}

function isDocumentUrl(url) {
  return /\.(md|markdown|txt|log|json|pdf|docx?|xlsx?|pptx?)(?:[?#].*)?$/i.test(url || "");
}

function attachmentKindForUrl(url, { forceImage = false } = {}) {
  if (forceImage || isImageUrl(url)) {
    return "image";
  }
  if (isVideoUrl(url)) {
    return "video";
  }
  if (isAudioUrl(url)) {
    return "audio";
  }
  if (isDocumentUrl(url)) {
    return "document";
  }
  return null;
}

function mediaKindForUrl(url) {
  if (isImageUrl(url)) {
    return "image";
  }
  if (isVideoUrl(url)) {
    return "video";
  }
  if (isAudioUrl(url)) {
    return "audio";
  }
  return null;
}

function interactiveMessageSelector() {
  return [
    "a",
    "button",
    "input",
    "select",
    "textarea",
    "video",
    "audio",
    ".attachment-chip",
    ".attachment-preview",
    ".rich-media",
  ].join(",");
}

function attachmentLink(attachment, label) {
  const link = document.createElement("a");
  const parsed = safeUrl(attachment.url || "");
  if (parsed && ["http:", "https:", "blob:", "file:"].includes(parsed.protocol)) {
    link.href = attachment.url;
  } else {
    link.href = "#";
    link.style.textDecoration = "line-through";
  }
  link.className = "attachment-chip";
  link.dataset.contentRef = attachment.url || "";
  link.dataset.contentMime = attachment.mime_type || attachment.mime || "";
  link.dataset.contentLabel = attachment.name || label;
  link.target = "_blank";
  link.rel = "noreferrer noopener";
  link.textContent = `${label}: ${attachment.name || parsed?.hostname || "附件"}`;
  return link;
}

async function refreshRealtimeSessionStatus() {
  try {
    const backendStatus = await requestJson("/api/realtime/session/status");
    const status = backendStatus.running && realtimeVoiceCaptureDegradation
      ? {
        ...backendStatus,
        active_mode: "half_duplex_guarded",
        active_stt_transport: "segmented_mediarecorder",
        mode_downgrade_reason: realtimeVoiceCaptureDegradation,
      }
      : backendStatus;
    realtimeSessionStatus = status;
    realtimeSessionRunning = Boolean(status.running);
    syncRealtimeSessionEventStream();
    renderRealtimeSessionStatus(status);
    syncRealtimeSessionTask(status);
    setRealtimeSessionButtons(realtimeSessionRunning);
  } catch (error) {
    const node = document.querySelector('[data-role="realtime-session-status"]');
    if (node) {
      node.textContent = `实时交互状态不可用: ${error.message}`;
    }
    setRealtimeSessionButtons(false);
  }
}

function realtimeBargeInPolicyPayload() {
  return {
    enabled: true,
    browser_echo_cancellation: true,
    noise_suppression: true,
    auto_gain_control: true,
  };
}

async function realtimeSessionStart() {
  const button = actionButtons.get("realtime-session-start");
  setBusy(button, true, "启动中");
  audioRealtimeResumeAfterTts = false;
  realtimeVoiceCaptureDegradation = null;
  try {
    const status = await requestJson("/api/realtime/session/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        start_vision: true,
        start_audio: true,
        requested_mode: "full_streaming",
        auto_send_transcript: true,
        auto_tts_reply: true,
        barge_in_policy: realtimeBargeInPolicyPayload(),
      }),
    });
    realtimeSessionStatus = status;
    realtimeSessionRunning = true;
    syncRealtimeSessionEventStream();
    renderRealtimeSessionStatus(status);
    syncRealtimeSessionTask(status);
    await audioRealtimeStart({ backendStarted: true, status });
    await refreshRealtimeSessionStatus();
    await refreshAudioStatus();
  } catch (error) {
    const node = document.querySelector('[data-role="realtime-session-status"]');
    if (node) {
      node.textContent = `实时交互启动失败: ${error.message}`;
    }
  } finally {
    setBusy(button, false);
    setRealtimeSessionButtons(realtimeSessionRunning);
  }
}

async function realtimeSessionStop() {
  const button = actionButtons.get("realtime-session-stop");
  setBusy(button, true, "停止中");
  audioRealtimeResumeAfterTts = false;
  audioRealtimeAwaitingReplyTts = false;
  stopActiveTtsPlayback("realtime-session-stop");
  try {
    await stopRealtimeVoiceCapture();
    stopAudioRealtimePartialRecognition();
    await discardSttCaptureResources();
    await releaseRealtimeAudioOutputResources();
    const status = await requestJson("/api/realtime/session/stop", { method: "POST" });
    realtimeSessionStatus = status;
    renderRealtimeSessionStatus(status);
    syncRealtimeSessionTask(status);
    await refreshAudioStatus();
  } catch (error) {
    const node = document.querySelector('[data-role="realtime-session-status"]');
    if (node) {
      node.textContent = `实时交互停止失败: ${error.message}`;
    }
  } finally {
    realtimeSessionRunning = false;
    audioRealtimeRunning = false;
    syncRealtimeSessionEventStream();
    realtimeVoiceCaptureDegradation = null;
    audioRealtimeAutoTtsEnabled = false;
    isDictating = false;
    setBusy(button, false);
    setRealtimeSessionButtons(false);
    setAudioRealtimeButtons(false);
  }
}

async function realtimeModelStreamProbe() {
  const button = actionButtons.get("realtime-model-probe");
  setBusy(button, true, "探活中");
  const selectedAgentIds = getSelectedAgentIds();
  try {
    const response = await requestJson("/api/realtime/model/stream/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: selectedAgentIds[0] || null,
        prompt: "Reply with exactly: ok",
        max_events: 24,
        timeout_ms: 15000,
        stop_after_first_delta: false,
        record_runtime_evidence: false,
      }),
    });
    realtimeSessionStatus = {
      ...(realtimeSessionStatus || {}),
      last_model_stream_probe: response,
    };
    renderRealtimeSessionStatus(realtimeSessionStatus);
    syncRealtimeSessionTask(realtimeSessionStatus);
  } catch (error) {
    realtimeSessionStatus = {
      ...(realtimeSessionStatus || {}),
      last_model_stream_probe: {
        ok: false,
        delta_count: 0,
        runtime_evidence_recorded: false,
        error: error.message,
      },
    };
    renderRealtimeSessionStatus(realtimeSessionStatus);
    syncRealtimeSessionTask(realtimeSessionStatus);
  } finally {
    setBusy(button, false);
  }
}

async function realtimeTtsProbe() {
  const button = actionButtons.get("realtime-tts-probe");
  setBusy(button, true, "探活中");
  try {
    const response = await requestJson("/api/audio/tts/stream/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "frontend-realtime-tts-probe",
        backend: "http_streaming_tts",
        text: "streaming tts probe",
        mime_type: "audio/wav",
      }),
    });
    realtimeSessionStatus = {
      ...(realtimeSessionStatus || {}),
      last_streaming_tts_probe: response,
    };
    renderRealtimeSessionStatus(realtimeSessionStatus);
    syncRealtimeSessionTask(realtimeSessionStatus);
  } catch (error) {
    realtimeSessionStatus = {
      ...(realtimeSessionStatus || {}),
      last_streaming_tts_probe: {
        configured: false,
        reachable: false,
        chunk_received: false,
        error: error.message,
      },
    };
    renderRealtimeSessionStatus(realtimeSessionStatus);
    syncRealtimeSessionTask(realtimeSessionStatus);
  } finally {
    setBusy(button, false);
  }
}

function setRealtimeSessionButtons(running) {
  document.querySelectorAll('[data-action="realtime-session-start"]').forEach((button) => {
    button.disabled = running;
  });
  document.querySelectorAll('[data-action="realtime-session-stop"]').forEach((button) => {
    button.disabled = !running && !audioRealtimeRunning && !isDictating;
  });
}

function renderRealtimeSessionStatus(status = {}) {
  const node = document.querySelector('[data-role="realtime-session-status"]');
  setText("realtime.session", status.running ? "运行中" : "待启动");
  if (!node) return;
  const policy = status.barge_in_policy || {};
  node.textContent = JSON.stringify({
    running: Boolean(status.running),
    main_state: status.main_state || "idle",
    requested_mode: realtimeModeLabel(status.requested_mode || "half_duplex_guarded"),
    active_mode: realtimeModeLabel(status.active_mode || "half_duplex_guarded"),
    mode_downgrade_reason: status.mode_downgrade_reason || null,
    vision_state: status.vision_state || "off",
    audio_in_state: status.audio_in_state || "off",
    reasoning_state: status.reasoning_state || "idle",
    audio_out_state: status.audio_out_state || "idle",
    barge_in_state: status.barge_in_state || "quiet",
    frames: status.vision_frames_processed || 0,
    elements: status.vision_element_count || 0,
    audio_realtime_running: Boolean(status.audio_realtime_running),
    active_stt_transport: status.active_stt_transport || "turn_based_mediarecorder",
    audio_segments_received: status.audio_segments_received || 0,
    audio_bytes_received: status.audio_bytes_received || 0,
    audio_payload_chunks_received: status.audio_payload_chunks_received || 0,
    last_audio_payload_bytes: status.last_audio_payload_bytes || 0,
    last_audio_chunk_path: status.last_audio_chunk_path || null,
    partial_transcripts_received: status.partial_transcripts_received || 0,
    last_partial_text: status.last_partial_text || "",
    last_partial_confidence: status.last_partial_confidence ?? null,
    last_partial_is_final: Boolean(status.last_partial_is_final),
    partial_asr_provider: status.partial_asr_provider || "none",
    provider_native_stream_ready: Boolean(status.provider_native_stream_ready),
    pcm_frames_sent: status.pcm_frames_sent || 0,
    pcm_bytes_sent: status.pcm_bytes_sent || 0,
    pcm_partial_events: status.pcm_partial_events || 0,
    pcm_final_events: status.pcm_final_events || 0,
    pcm_reconnects: status.pcm_reconnects || 0,
    pcm_dropped_frames: status.pcm_dropped_frames || 0,
    pcm_max_frame_gap_ms: status.pcm_max_frame_gap_ms || 0,
    stt_available: Boolean(status.stt_available),
    tts_available: Boolean(status.tts_available),
    tts_backend: status.tts_backend || "unknown",
    index_tts_base_url: status.index_tts_base_url || null,
    index_tts_available: Boolean(status.index_tts_available),
    streaming_tts_url: status.streaming_tts_url || null,
    streaming_tts_url_configured: Boolean(status.streaming_tts_url_configured),
    streaming_tts_timeout_seconds: status.streaming_tts_timeout_seconds || 30,
    last_model_stream_probe: status.last_model_stream_probe || null,
    last_streaming_tts_probe: status.last_streaming_tts_probe || null,
    streaming_risk: status.streaming_risk || null,
    browser_aec: policy.browser_echo_cancellation !== false,
    noise_suppression: policy.noise_suppression !== false,
    auto_gain_control: policy.auto_gain_control !== false,
    sustained_speech_min_ms: policy.sustained_speech_min_ms || 1600,
    strong_interrupt_min_ms: policy.strong_interrupt_min_ms || 300,
    echo_correlation_threshold: policy.echo_correlation_threshold || 0.72,
    notes: status.notes || [],
  }, null, 2);
}

function buildRealtimeAudioConstraints({
  realtime = false,
  deviceId = selectedAudioInputDeviceId,
} = {}) {
  const deviceConstraint = deviceId && deviceId !== "default"
    ? { deviceId: { exact: deviceId } }
    : {};
  if (!realtime) {
    return Object.keys(deviceConstraint).length ? deviceConstraint : true;
  }
  const policy = realtimeSessionStatus?.barge_in_policy || {};
  return {
    ...deviceConstraint,
    echoCancellation: policy.browser_echo_cancellation !== false,
    noiseSuppression: policy.noise_suppression !== false,
    autoGainControl: policy.auto_gain_control !== false,
  };
}

function handleRealtimeBargeInDecision(response = {}) {
  if (!response.should_interrupt) {
    return false;
  }
  audioRealtimeResumeAfterTts = false;
  audioRealtimeAwaitingReplyTts = false;
  stopActiveTtsPlayback("barge-in");
  invalidateRealtimeGeneration("barge-in");
  audioRealtimeAutoTtsEnabled = realtimeSessionRunning || audioRealtimeRunning;
  void interruptActiveChatTurn({ reason: "barge-in", waitForDone: true });
  showSttStatus(response.reason || "实时打断已确认，正在停止当前输出。");
  return true;
}

function activeTtsPlaybackIsRunning() {
  return Boolean(activeTtsAudio && !activeTtsAudio.paused && !activeTtsAudio.ended);
}

let sttRecorder = null;
let sttChunks = [];
let sttTailCapture = null;
let sttSessionId = null;
let isDictating = false;
let dictationTarget = null;
let audioRealtimeRunning = false;
let audioRealtimeAutoTtsEnabled = false;
// 实时对话与手动朗读共享音色，普通听写只编辑草稿。
let selectedTtsVoice = (() => { try { return localStorage.getItem("ttsVoice") || ""; } catch { return ""; } })();
let selectedAudioInputDeviceId = (() => { try { return localStorage.getItem("audioInputDeviceId") || "default"; } catch { return "default"; } })();
let selectedAudioOutputDeviceId = (() => { try { return localStorage.getItem("audioOutputDeviceId") || "default"; } catch { return "default"; } })();
let stopAudioOutputDeviceWatcher = null;
let stopAudioDeviceListWatcher = null;
let audioRealtimeAwaitingReplyTts = false;
let audioRealtimeResumeAfterTts = false;
let activeTtsAudio = null;
let activeTtsPlaybackId = 0;
let realtimeTtsChunkQueue = [];
let realtimeTtsChunkPlaying = false;
let realtimeTtsChunkPlaybackId = 0;
let realtimeTtsActiveChunk = null;
let realtimeTtsDrainPromise = Promise.resolve();
let audioRealtimeLastSegmentReportAt = 0;
let audioRealtimeRecognition = null;
let audioRealtimePartialSpeechStartedAt = 0;
let audioRealtimeCaptureSession = null;
let audioRealtimeBargeInDetector = null;
const audioRealtimeSpokenMessageIds = new Set();

function createRealtimeTurnController() {
  return {
    turnId: null,
    generationId: 0,
    messageId: null,
    committedText: "",
    pendingText: "",
    nextSegmentIndex: 1,
    ttsTail: Promise.resolve(),
    streamedMessageIds: new Set(),
    streamingAttemptedMessageIds: new Set(),
    streamingFailedMessageIds: new Set(),
    streamingCancelledMessageIds: new Set(),
    streamingExpectedSegments: new Map(),
    streamingPlayedSegments: new Map(),
    diagnosticsSuppressed: false,
    finalTranscriptKeys: new Set(),
  };
}

const realtimeTurn = createRealtimeTurnController();

function realtimeFullStreamActive() {
  return realtimeSessionRunning
    && String(realtimeSessionStatus?.active_mode || "") === "full_streaming";
}

function realtimeFullStreamRequested() {
  return realtimeSessionRunning
    && String(realtimeSessionStatus?.requested_mode || "") === "full_streaming";
}

function realtimeProviderNativePcmEligible(status = {}) {
  const risk = status.streaming_risk || {};
  const sttTransport = String(risk.stt_transport || status.active_stt_transport || "");
  const sttGate = Array.isArray(risk.readiness_gates)
    ? risk.readiness_gates.find((gate) => gate?.id === "provider_native_partial_asr")
    : null;
  return Boolean(status.running ?? true)
    && (
      String(status.active_mode || "") === "full_streaming"
      || (
        sttTransport === "provider_native_streaming_asr"
        && sttGate?.ready === true
      )
    );
}

function realtimeFullStreamOperational() {
  if (!realtimeSessionRunning) return false;
  return realtimeFullStreamActive()
    || realtimeSessionStatus?.streaming_risk?.full_streaming_ready === true;
}

async function stopRealtimeVoiceCapture() {
  const capture = audioRealtimeCaptureSession;
  audioRealtimeCaptureSession = null;
  audioRealtimeBargeInDetector?.reset?.();
  audioRealtimeBargeInDetector = null;
  if (!capture) return;
  try {
    await capture.stop();
  } catch (error) {
    console.warn("实时 PCM 采集停止失败:", error);
  }
}

async function discardSttCaptureResources() {
  const tailCapture = sttTailCapture;
  sttTailCapture = null;
  if (tailCapture) {
    await tailCapture.stop().catch(() => {});
  }
  const recorder = sttRecorder;
  sttRecorder = null;
  if (recorder) {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    if (recorder.state !== "inactive") {
      await new Promise((resolve) => {
        const timeout = window.setTimeout(resolve, 1000);
        recorder.addEventListener("stop", () => {
          window.clearTimeout(timeout);
          resolve();
        }, { once: true });
        try {
          recorder.stop();
        } catch {
          window.clearTimeout(timeout);
          resolve();
        }
      });
    }
    recorder.stream?.getTracks?.().forEach((track) => track.stop());
  }
  sttChunks = [];
  sttSessionId = null;
  isDictating = false;
  dictationTarget = null;
  renderSttDictationButton("听写");
}

function releaseVoiceResourcesOnUnload() {
  stopAudioRealtimePartialRecognition();
  stopActiveTtsPlayback("page-unload");
  const capture = audioRealtimeCaptureSession;
  audioRealtimeCaptureSession = null;
  void capture?.stop?.();
  const recorder = sttRecorder;
  sttRecorder = null;
  if (recorder) {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    try { recorder.stop(); } catch (_) {}
    recorder.stream?.getTracks?.().forEach((track) => track.stop());
  }
  const tailCapture = sttTailCapture;
  sttTailCapture = null;
  void tailCapture?.stop?.();
  stopAudioDeviceListWatcher?.();
  stopAudioDeviceListWatcher = null;
  void releaseRealtimeAudioOutputResources();
}

function handleRealtimeVoiceStreamEvent(event = {}) {
  const type = String(event.type || "");
  if (type === "partial" || type === "final") {
    audioRealtimeBargeInDetector?.transcriptObserved?.();
    const text = String(event.text || "").trim();
    if (!text) return;
    // Provider WebSocket 已由后端记录 partial/final；这里仅同步前端状态，避免再次
    // POST /partial 导致同一条 transcript 被计数和调度两次。
    realtimeSessionStatus = {
      ...(realtimeSessionStatus || {}),
      last_partial_text: text,
      last_partial_confidence: event.confidence ?? null,
      last_partial_is_final: type === "final",
      partial_asr_provider: event.provider || "provider_native_streaming_asr",
      provider_native_stream_ready: true,
      updated_at_ms: Date.now(),
    };
    renderRealtimeSessionStatus(realtimeSessionStatus);
    syncRealtimeSessionTask(realtimeSessionStatus);
    if (type === "final") {
      void submitRealtimeFinalTranscript(text, {
        provider: event.provider || "provider_native_streaming_asr",
      });
    }
    return;
  }
  if (type === "error") {
    showSttStatus(`实时流式 STT 失败: ${event.code || "stream_error"} ${event.message || ""}`.trim());
  }
}

function handleRealtimeAudioLevel(level) {
  if (!activeTtsPlaybackIsRunning() || !audioRealtimeBargeInDetector) return;
  const decision = audioRealtimeBargeInDetector.push(level);
  if (decision.action === "duck" && activeTtsAudio) {
    activeTtsAudio.volume = 0.2;
    return;
  }
  if (decision.action === "cancel") {
    stopActiveTtsPlayback("local-two-stage-barge-in");
    invalidateRealtimeGeneration("local-two-stage-barge-in");
    void interruptActiveChatTurn({ reason: "barge-in", waitForDone: true });
    return;
  }
  if ((decision.action === "restore" || decision.action === "resume") && activeTtsAudio) {
    activeTtsAudio.volume = 1;
    if (decision.action === "resume" && activeTtsAudio.paused) {
      activeTtsAudio.play().catch(() => {});
    }
  }
}

function newRealtimeTurnId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `realtime-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function realtimeFinalTranscriptKey(text, now = Date.now()) {
  const normalized = String(text || "").trim().replace(/\s+/g, " ").toLowerCase();
  return `${normalized}|${Math.floor(now / 2000)}`;
}

async function submitRealtimeFinalTranscript(text, { provider = "unknown" } = {}) {
  const transcript = String(text || "").trim();
  if (!transcript || !realtimeSessionRunning || !audioRealtimeRunning) return false;
  const key = realtimeFinalTranscriptKey(transcript);
  if (realtimeTurn.finalTranscriptKeys.has(key)) return false;
  if (realtimeTurn.finalTranscriptKeys.size >= 64) {
    realtimeTurn.finalTranscriptKeys.clear();
  }
  realtimeTurn.finalTranscriptKeys.add(key);
  stopActiveTtsPlayback("new-realtime-turn");
  invalidateRealtimeGeneration("new-realtime-turn");
  realtimeTurn.turnId = newRealtimeTurnId();
  audioRealtimeAwaitingReplyTts = true;
  audioRealtimeAutoTtsEnabled = true;
  emitLocalRealtimeSessionEvent("full_stream_turn_started", {
    turn_id: realtimeTurn.turnId,
    generation_id: realtimeTurn.generationId,
    provider,
  });
  await sendMessage({ replaceActive: true, transcript });
  return true;
}

function invalidateRealtimeGeneration(reason = "cancelled") {
  realtimeTurn.generationId += 1;
  realtimeTurn.pendingText = "";
  realtimeTurn.committedText = "";
  realtimeTurn.messageId = null;
  realtimeTurn.nextSegmentIndex = 1;
  realtimeTurn.ttsTail = Promise.resolve();
  // 不在这里清除播放结果：barge-in/new-turn 先记录 cancelled，旧 message_done
  // 仍可能异步到达；保留取消标记可阻止旧回复回落到普通 TTS 后“复活”。
  realtimeTurn.diagnosticsSuppressed = false;
  emitLocalRealtimeSessionEvent("full_stream_generation_invalidated", {
    turn_id: realtimeTurn.turnId,
    generation_id: realtimeTurn.generationId,
    reason,
  });
}

function splitAssistantSpeechTextForTts(text) {
  const source = String(text || "").replace(/\r\n/g, "\n");
  const marker = /(?:^|\n)\s*(?:---\s*\n\s*)?(?:Remote\s+)?Context usage\s*:/i;
  const match = marker.exec(source);
  if (!match) {
    return { text: source, diagnosticsStarted: false };
  }
  return {
    text: source.slice(0, match.index).replace(/\n+\s*---\s*$/, ""),
    diagnosticsStarted: true,
  };
}

function takeRealtimeSpeechSegments(text, { flush = false } = {}) {
  let source = String(text || "");
  let heldDiagnosticsPrefix = "";
  if (!flush) {
    const possibleDiagnosticsPrefix = /(?:^|\n)\s*---\s*\n?$/.exec(source);
    if (possibleDiagnosticsPrefix) {
      heldDiagnosticsPrefix = source.slice(possibleDiagnosticsPrefix.index);
      source = source.slice(0, possibleDiagnosticsPrefix.index);
    }
  }
  const segments = [];
  let cursor = 0;
  const boundary = /[。！？!?；;\n]/g;
  for (let match = boundary.exec(source); match; match = boundary.exec(source)) {
    const end = match.index + match[0].length;
    const segment = source.slice(cursor, end).trim();
    if (segment) segments.push(segment);
    cursor = end;
  }
  let rest = source.slice(cursor);
  if (!flush && rest.length >= 48) {
    const punctuation = Math.max(rest.lastIndexOf("，", 48), rest.lastIndexOf(",", 48));
    const splitAt = punctuation >= 24 ? punctuation : 47;
    const segment = rest.slice(0, splitAt + 1).trim();
    if (segment) segments.push(segment);
    rest = rest.slice(splitAt + 1);
  }
  if (flush && rest.trim()) {
    segments.push(rest.trim());
    rest = "";
  }
  rest += heldDiagnosticsPrefix;
  return { segments, rest };
}

function queueRealtimeSpeechSegment(text, messageId) {
  const segment = sanitizeAssistantMessageTextForTts(text);
  if (!segment || !realtimeTurn.turnId) return;
  const turnId = realtimeTurn.turnId;
  const generationId = realtimeTurn.generationId;
  const segmentIndex = realtimeTurn.nextSegmentIndex++;
  realtimeTurn.committedText += segment;
  if (messageId) {
    realtimeTurn.streamingAttemptedMessageIds.add(messageId);
    realtimeTurn.streamingExpectedSegments.set(
      messageId,
      (realtimeTurn.streamingExpectedSegments.get(messageId) || 0) + 1,
    );
    realtimeTurn.streamedMessageIds.delete(messageId);
  }
  realtimeTurn.ttsTail = realtimeTurn.ttsTail
    .then(async () => {
      if (generationId !== realtimeTurn.generationId || turnId !== realtimeTurn.turnId) return null;
      return ttsStreamText(segment, {
        source: "realtime-delta",
        voice: selectedTtsVoice,
        turnId,
        generationId,
        segmentIndex,
      });
    })
    .catch((error) => {
      if (generationId === realtimeTurn.generationId) {
        if (messageId) realtimeTurn.streamingFailedMessageIds.add(messageId);
        showSttStatus("实时增量朗读失败: " + error.message);
      }
      return null;
    });
}

function commitRealtimeAssistantDelta(data = {}) {
  if (!realtimeFullStreamOperational() || !realtimeStreamingTtsEnabled() || !realtimeTurn.turnId) {
    return false;
  }
  if (realtimeTurn.diagnosticsSuppressed) return false;
  const messageId = data.id || realtimeTurn.messageId;
  if (realtimeTurn.messageId && messageId && realtimeTurn.messageId !== messageId) return false;
  realtimeTurn.messageId = messageId || realtimeTurn.messageId;
  const cleaned = splitAssistantSpeechTextForTts(
    realtimeTurn.pendingText + String(data.delta || ""),
  );
  realtimeTurn.pendingText = cleaned.text;
  realtimeTurn.diagnosticsSuppressed = cleaned.diagnosticsStarted;
  const extracted = takeRealtimeSpeechSegments(realtimeTurn.pendingText);
  realtimeTurn.pendingText = extracted.rest;
  extracted.segments.forEach((segment) => queueRealtimeSpeechSegment(segment, messageId));
  return extracted.segments.length > 0;
}

function flushRealtimeAssistantSpeech(data = {}) {
  if (!realtimeFullStreamOperational() || !realtimeStreamingTtsEnabled() || !realtimeTurn.turnId) {
    return false;
  }
  const messageId = data.id || realtimeTurn.messageId;
  const extracted = takeRealtimeSpeechSegments(realtimeTurn.pendingText, { flush: true });
  realtimeTurn.pendingText = extracted.rest;
  extracted.segments.forEach((segment) => queueRealtimeSpeechSegment(segment, messageId));
  return extracted.segments.length > 0;
}

async function refreshAudioStatus() {
  setText("audio.stt", "检测中");
  setText("audio.tts", "检测中");
  setText("audio.indexTts", "检测中");
  setText("audio.realtime", "检测中");
  try {
    const [statusResp, voicesResp, realtimeResp] = await Promise.all([
      fetch("/api/audio/status"),
      fetch("/api/audio/voices"),
      fetch("/api/audio/realtime/status"),
    ]);
    const status = await statusResp.json();
    const voices = await voicesResp.json();
    const realtime = await realtimeResp.json();
    const sttBtn = actionButtons.get("stt-dictate");
    const ttsBtn = actionButtons.get("tts-speak");
    setText("audio.stt", status.stt_available ? "可用" : "不可用");
    setText("audio.tts", status.tts_available ? "可用" : "不可用");
    setText(
      "audio.indexTts",
      voices.index_tts_available
        ? `可用 ${voices.backend}`
        : voices.index_tts_base_url
          ? "已配置，未连接"
          : "未配置",
    );
    setText("audio.realtime", realtime.running ? "运行中" : "待启动");
    audioRealtimeRunning = Boolean(realtime.running);
    syncRealtimeSessionEventStream();
    if (audioRealtimeRunning || !audioRealtimeAwaitingReplyTts) {
      audioRealtimeAutoTtsEnabled = Boolean(realtime.auto_tts_reply);
    }
    renderAudioRealtimeStatus(realtime, voices);
    setAudioRealtimeButtons(audioRealtimeRunning);
    if (sttBtn && !isDictating && !dictationTarget && !sttSessionId) {
      sttBtn.dataset.unavailable = status.stt_available ? "" : (status.error || "听写服务不可用");
      syncComposerRoomControls();
    }
    if (ttsBtn) {
      ttsBtn.disabled = !status.tts_available;
      ttsBtn.title = status.tts_available ? "朗读最后一条回复" : (status.error || "TTS 不可用");
    }
  } catch (e) {
    console.warn("音频状态检测失败:", e);
    setText("audio.stt", "状态不可用");
    setText("audio.tts", "状态不可用");
    setText("audio.indexTts", "状态不可用");
    setText("audio.realtime", "状态不可用");
  }
}

function renderAudioRealtimeStatus(status = {}, voices = {}) {
  const node = document.querySelector('[data-role="audio-realtime-status"]');
  if (!node) return;
  node.textContent = JSON.stringify({
    running: Boolean(status.running),
    mode: status.mode || "push_to_talk",
    auto_send_transcript: Boolean(status.auto_send_transcript),
    auto_tts_reply: Boolean(status.auto_tts_reply),
    awaiting_reply_tts: Boolean(audioRealtimeAwaitingReplyTts),
    resume_after_tts: Boolean(audioRealtimeResumeAfterTts),
    session_id: status.session_id || null,
    active_stt_transport: status.active_stt_transport || "turn_based_mediarecorder",
    audio_segments_received: status.audio_segments_received || 0,
    audio_bytes_received: status.audio_bytes_received || 0,
    audio_payload_chunks_received: status.audio_payload_chunks_received || 0,
    last_audio_payload_bytes: status.last_audio_payload_bytes || 0,
    last_audio_chunk_path: status.last_audio_chunk_path || null,
    last_segment_report_at: audioRealtimeLastSegmentReportAt || 0,
    partial_transcripts_received: status.partial_transcripts_received || 0,
    last_partial_text: status.last_partial_text || "",
    last_partial_confidence: status.last_partial_confidence ?? null,
    last_partial_is_final: Boolean(status.last_partial_is_final),
    partial_asr_provider: status.partial_asr_provider || "none",
    stt_available: Boolean(status.stt_available),
    tts_available: Boolean(status.tts_available),
    tts_backend: status.tts_backend || voices.backend || "piper",
    index_tts_base_url: status.index_tts_base_url || voices.index_tts_base_url || null,
    index_tts_available: Boolean(status.index_tts_available ?? voices.index_tts_available),
    voices: Array.isArray(voices.voices) ? voices.voices.length : 0,
    last_text: status.last_text || "",
    last_error: status.last_error || "",
  }, null, 2);
}

function setAudioRealtimeButtons(running) {
  document.querySelectorAll('[data-action="audio-realtime-start"]').forEach((button) => {
    button.disabled = running;
  });
  document.querySelectorAll('[data-action="audio-realtime-stop"]').forEach((button) => {
    button.disabled = !running && !isDictating;
  });
}

async function stopAudioRealtimeState({ keepAutoTtsPending = false } = {}) {
  await stopRealtimeVoiceCapture();
  stopAudioRealtimePartialRecognition();
  await releaseRealtimeAudioOutputResources();
  const status = await requestJson("/api/audio/realtime/stop", { method: "POST" });
  audioRealtimeRunning = false;
  syncRealtimeSessionEventStream();
  if (!keepAutoTtsPending) {
    audioRealtimeAutoTtsEnabled = false;
    audioRealtimeAwaitingReplyTts = false;
    audioRealtimeResumeAfterTts = false;
  }
  setText("audio.realtime", "待启动");
  renderAudioRealtimeStatus(status);
  return status;
}

function handleRealtimeVoiceCaptureDegraded(details = {}) {
  realtimeVoiceCaptureDegradation = details.message || details.code || details.reason
    || "provider-native PCM 流不可用";
  realtimeSessionStatus = {
    ...(realtimeSessionStatus || {}),
    active_mode: "half_duplex_guarded",
    active_stt_transport: "segmented_mediarecorder",
    mode_downgrade_reason: realtimeVoiceCaptureDegradation,
    last_error: details.message || details.code || null,
    updated_at_ms: Date.now(),
  };
  renderRealtimeSessionStatus(realtimeSessionStatus);
  syncRealtimeSessionTask(realtimeSessionStatus);
  startAudioRealtimePartialRecognition();
  showSttStatus(
    `实时 PCM 已熔断，已显式降级到 MediaRecorder: ${
      details.message || details.code || details.reason || "重试上限"
    }`,
  );
}

async function rollbackRealtimeAudioStart({ backendStarted = false } = {}) {
  stopAudioRealtimePartialRecognition();
  await stopRealtimeVoiceCapture();
  await discardSttCaptureResources();
  await releaseRealtimeAudioOutputResources();
  try {
    const endpoint = backendStarted
      ? "/api/realtime/session/stop"
      : "/api/audio/realtime/stop";
    const stoppedStatus = await requestJson(endpoint, { method: "POST" });
    if (backendStarted) {
      realtimeSessionStatus = stoppedStatus;
      renderRealtimeSessionStatus(stoppedStatus);
      syncRealtimeSessionTask(stoppedStatus);
    } else {
      renderAudioRealtimeStatus(stoppedStatus);
    }
  } catch (error) {
    console.warn("实时语音启动回滚后端状态失败:", error);
  } finally {
    if (backendStarted) realtimeSessionRunning = false;
    realtimeVoiceCaptureDegradation = null;
    audioRealtimeRunning = false;
    syncRealtimeSessionEventStream();
    audioRealtimeAutoTtsEnabled = false;
    audioRealtimeAwaitingReplyTts = false;
    audioRealtimeResumeAfterTts = false;
    isDictating = false;
    setText("audio.realtime", "待启动");
    setAudioRealtimeButtons(false);
    setRealtimeSessionButtons(false);
  }
}

async function audioRealtimeStart({ backendStarted = false, status = null } = {}) {
  try {
    let realtimeStatus = status;
    if (!backendStarted) {
      realtimeStatus = await requestJson("/api/audio/realtime/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auto_send_transcript: true, auto_tts_reply: true }),
      });
    } else if (!realtimeStatus) {
      realtimeStatus = await requestJson("/api/audio/realtime/status");
    }
    audioRealtimeRunning = Boolean(realtimeStatus?.audio_realtime_running ?? realtimeStatus?.running ?? true);
    syncRealtimeSessionEventStream();
    if (!audioRealtimeRunning) {
      throw new Error(realtimeStatus?.last_error || "后端实时语音会话未进入运行状态");
    }
    audioRealtimeAutoTtsEnabled = Boolean(realtimeStatus?.auto_tts_reply);
    audioRealtimeAwaitingReplyTts = false;
    audioRealtimeResumeAfterTts = false;
    setText("audio.realtime", audioRealtimeRunning ? "运行中" : "待启动");
    renderAudioRealtimeStatus(realtimeStatus || {});
    setAudioRealtimeButtons(audioRealtimeRunning);
    if (
      realtimeProviderNativePcmEligible(realtimeStatus || {})
      && globalThis.CoolzhuRealtimeVoiceCapture?.createSession
    ) {
      await stopRealtimeVoiceCapture();
      sttSessionId = realtimeStatus?.session_id || realtimeSessionStatus?.session_id || newRealtimeTurnId();
      audioRealtimeBargeInDetector = globalThis.CoolzhuRealtimeAudioOutput?.createBargeInDetector?.();
      audioRealtimeCaptureSession = await globalThis.CoolzhuRealtimeVoiceCapture.createSession({
        sessionId: sttSessionId,
        deviceId: selectedAudioInputDeviceId,
        frameMs: 20,
        reconnectBufferMs: 8000,
        maxReconnectAttempts: 5,
        requirePhysical: true,
        onEvent: handleRealtimeVoiceStreamEvent,
        onAudioLevel: handleRealtimeAudioLevel,
        onSegment: (blob, metadata) => reportAudioRealtimeSegment(blob, metadata),
        onDegraded: handleRealtimeVoiceCaptureDegraded,
        onFatal: (details) => {
          showSttStatus(`实时麦克风传输已停止: ${details?.message || details?.code || "不可恢复错误"}`);
          void rollbackRealtimeAudioStart({ backendStarted: realtimeSessionRunning });
        },
        onStats: (captureStats) => {
          realtimeSessionStatus = {
            ...realtimeSessionStatus,
            physical_microphone_label: captureStats.selectedInputLabel,
            pcm_frames_sent: captureStats.frames,
            pcm_bytes_sent: captureStats.bytes,
            pcm_dropped_frames: captureStats.droppedFrames,
            pcm_reconnects: captureStats.reconnects,
            pcm_max_frame_gap_ms: captureStats.maxFrameGapMs,
          };
          renderRealtimeSessionStatus(realtimeSessionStatus);
        },
      });
      isDictating = true;
      if (audioRealtimeCaptureSession.mode === "audio_worklet_pcm") {
        showSttStatus(`实时麦克风已连接: ${audioRealtimeCaptureSession.selectedDevice.label}`);
      } else {
        handleRealtimeVoiceCaptureDegraded({
          reason: "audio_worklet_unavailable",
          message: "AudioWorklet 不可用",
        });
      }
    } else {
      await sttStartDictation({ realtime: true, throwOnError: true });
      startAudioRealtimePartialRecognition();
      const reason = realtimeStatus?.mode_downgrade_reason
        || realtimeStatus?.streaming_risk?.readiness_gates
          ?.find((gate) => gate?.id === "provider_native_partial_asr" && !gate.ready)?.reason
        || "后端未声明 provider-native PCM 已就绪";
      if (realtimeSessionRunning) {
        realtimeVoiceCaptureDegradation = reason;
      }
      realtimeSessionStatus = {
        ...(realtimeSessionStatus || realtimeStatus || {}),
        active_mode: realtimeSessionRunning ? "half_duplex_guarded" : realtimeStatus?.active_mode,
        active_stt_transport: "segmented_mediarecorder",
        mode_downgrade_reason: reason,
      };
      renderRealtimeSessionStatus(realtimeSessionStatus);
      showSttStatus(`已使用受控半双工录音，未启用 PCM: ${reason}`);
    }
    await refreshAudioDeviceSelectors();
    return true;
  } catch (error) {
    await rollbackRealtimeAudioStart({ backendStarted });
    showSttStatus("实时语音启动失败: " + error.message);
    await refreshAudioStatus();
    audioRealtimeRunning = false;
    if (backendStarted) realtimeSessionRunning = false;
    syncRealtimeSessionEventStream();
    setText("audio.realtime", "待启动");
    setAudioRealtimeButtons(false);
    setRealtimeSessionButtons(false);
    throw error;
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error || new Error("Blob read failed"));
    reader.readAsDataURL(blob);
  });
}

async function reportAudioRealtimeSegment(blob, { finalSegment = false, durationMs = 250 } = {}) {
  if (!blob || !audioRealtimeRunning) {
    return null;
  }
  const requestSessionId = sttSessionId;
  const now = Date.now();
  audioRealtimeLastSegmentReportAt = now;
  let audioBase64 = "";
  try {
    audioBase64 = await blobToDataUrl(blob);
  } catch (error) {
    console.warn("实时语音分段读取失败，仅上报 metadata:", error);
  }
  if (!audioRealtimeRunning || sttSessionId !== requestSessionId) return null;
  try {
    const response = await fetch("/api/audio/realtime/segment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: requestSessionId,
        bytes: blob.size,
        duration_ms: Number.isFinite(Number(durationMs)) ? Math.max(0, Math.round(Number(durationMs))) : null,
        mime_type: blob.type || "audio/webm",
        final_segment: Boolean(finalSegment),
        audio_base64: audioBase64 || undefined,
      }),
    });
    const segment = response.ok ? await response.json() : null;
    if (!segment || !segment.running || !audioRealtimeRunning || sttSessionId !== requestSessionId || segment.session_id !== requestSessionId) return null;
    realtimeSessionStatus = {
      ...realtimeSessionStatus,
      audio_segments_received: segment.audio_segments_received,
      audio_bytes_received: segment.audio_bytes_received,
      audio_payload_chunks_received: segment.audio_payload_chunks_received,
      last_audio_payload_bytes: segment.audio_payload_bytes,
      last_audio_chunk_path: segment.last_audio_chunk_path || realtimeSessionStatus?.last_audio_chunk_path || null,
      active_stt_transport: segment.active_stt_transport || "segmented_mediarecorder",
      last_partial_text: segment.asr_transcript_received ? segment.asr_text || "" : realtimeSessionStatus?.last_partial_text || "",
      last_partial_confidence: segment.asr_transcript_received ? segment.asr_confidence ?? null : realtimeSessionStatus?.last_partial_confidence ?? null,
      last_partial_is_final: segment.asr_transcript_received ? true : Boolean(realtimeSessionStatus?.last_partial_is_final),
      partial_asr_provider: segment.asr_transcript_received ? segment.asr_provider || "local_stt_final" : realtimeSessionStatus?.partial_asr_provider || "none",
      updated_at_ms: segment.updated_at_ms || now,
    };
    renderRealtimeSessionStatus(realtimeSessionStatus);
    syncRealtimeSessionTask(realtimeSessionStatus);
    if (segment.asr_attempted) {
      await refreshRealtimeSessionStatus();
    }
    return segment;
  } catch (error) {
    console.warn("实时语音分段状态上报失败:", error);
    return null;
  }
}

function speechRecognitionConstructor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function startAudioRealtimePartialRecognition() {
  const SpeechRecognitionCtor = speechRecognitionConstructor();
  if (!SpeechRecognitionCtor || audioRealtimeRecognition) {
    return false;
  }
  try {
    const recognition = new SpeechRecognitionCtor();
    audioRealtimePartialSpeechStartedAt = 0;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || "zh-CN";
    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const alternative = result?.[0];
        const text = alternative?.transcript || "";
        if (!text.trim()) continue;
        const now = Date.now();
        if (!audioRealtimePartialSpeechStartedAt) {
          audioRealtimePartialSpeechStartedAt = now;
        }
        reportAudioRealtimePartial({
          text,
          confidence: alternative?.confidence,
          isFinal: Boolean(result.isFinal),
          speechMs: Math.max(0, now - audioRealtimePartialSpeechStartedAt),
          ttsPlaying: activeTtsPlaybackIsRunning(),
          provider: "browser_speech_recognition",
          language: recognition.lang,
        });
        if (result.isFinal) {
          if (realtimeSessionRunning && audioRealtimeRunning) {
            void submitRealtimeFinalTranscript(text, { provider: "browser_speech_recognition" });
          }
          audioRealtimePartialSpeechStartedAt = 0;
        }
      }
    };
    recognition.onerror = (event) => {
      console.warn("实时 partial ASR 事件失败:", event?.error || event);
    };
    recognition.onend = () => {
      audioRealtimeRecognition = null;
    };
    audioRealtimeRecognition = recognition;
    recognition.start();
    return true;
  } catch (error) {
    audioRealtimeRecognition = null;
    console.warn("实时 partial ASR 启动失败:", error);
    return false;
  }
}

function stopAudioRealtimePartialRecognition() {
  audioRealtimePartialSpeechStartedAt = 0;
  if (!audioRealtimeRecognition) {
    return;
  }
  const recognition = audioRealtimeRecognition;
  audioRealtimeRecognition = null;
  try {
    recognition.onend = null;
    recognition.stop();
  } catch (error) {
    console.warn("实时 partial ASR 停止失败:", error);
  }
}

function reportAudioRealtimePartial({
  text,
  confidence = null,
  isFinal = false,
  speechMs = null,
  ttsPlaying = activeTtsPlaybackIsRunning(),
  echoCorrelation = null,
  provider = "browser_speech_recognition",
  language = navigator.language || "zh-CN",
} = {}) {
  const transcript = String(text || "").trim();
  if (!transcript || !audioRealtimeRunning) {
    return;
  }
  const requestSessionId = sttSessionId;
  const numericConfidence = Number(confidence);
  fetch("/api/audio/realtime/partial", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      session_id: requestSessionId,
      text: transcript,
      confidence: Number.isFinite(numericConfidence) ? numericConfidence : null,
      is_final: Boolean(isFinal),
      speech_ms: Number.isFinite(Number(speechMs)) ? Math.max(0, Math.round(Number(speechMs))) : null,
      tts_playing: Boolean(ttsPlaying),
      echo_correlation: Number.isFinite(Number(echoCorrelation)) ? Number(echoCorrelation) : null,
      vad_active: true,
      provider,
      language,
    }),
  })
    .then((response) => (response.ok ? response.json() : null))
    .then((partial) => {
      if (!partial || !partial.running || !audioRealtimeRunning || sttSessionId !== requestSessionId || partial.session_id !== requestSessionId) return;
      realtimeSessionStatus = {
        ...realtimeSessionStatus,
        partial_transcripts_received: partial.partial_transcripts_received,
        last_partial_text: partial.last_partial_text || transcript,
        last_partial_confidence: partial.last_partial_confidence,
        last_partial_is_final: Boolean(partial.last_partial_is_final),
        partial_asr_provider: partial.partial_asr_provider || provider,
        barge_in_state: partial.barge_in_state || realtimeSessionStatus.barge_in_state || "quiet",
        audio_out_state: partial.should_interrupt ? "cancelled" : realtimeSessionStatus.audio_out_state,
        updated_at_ms: partial.updated_at_ms || Date.now(),
      };
      if (partial.barge_in_decision || partial.barge_in_state) {
        handleRealtimeBargeInDecision({
          decision: partial.barge_in_decision,
          barge_in_state: partial.barge_in_state,
          should_interrupt: Boolean(partial.should_interrupt),
          reason: partial.barge_in_reason,
          recommended_action: partial.barge_in_recommended_action,
        });
      }
      renderRealtimeSessionStatus(realtimeSessionStatus);
      syncRealtimeSessionTask(realtimeSessionStatus);
    })
    .catch((error) => {
      console.warn("实时 partial ASR 状态上报失败:", error);
    });
}

async function audioRealtimeStop() {
  audioRealtimeResumeAfterTts = false;
  audioRealtimeAwaitingReplyTts = false;
  stopAudioRealtimePartialRecognition();
  await stopRealtimeVoiceCapture();
  isDictating = false;
  stopActiveTtsPlayback("audio-realtime-stop");
  if (sttRecorder && sttRecorder.state !== "inactive") {
    await sttStopDictation();
    return;
  }
  try {
    await stopAudioRealtimeState();
  } catch (error) {
    showSttStatus("实时语音停止失败: " + error.message);
  } finally {
    setAudioRealtimeButtons(false);
  }
}

function renderAudioDeviceOptions(select, devices, selectedDeviceId, emptyLabel) {
  if (!select) return selectedDeviceId;
  const available = Array.isArray(devices) ? devices.slice() : [];
  if (!available.some((device) => device.deviceId === "default")) {
    available.unshift({ deviceId: "default", label: emptyLabel });
  }
  select.replaceChildren();
  for (const device of available) {
    const option = document.createElement("option");
    option.value = device.deviceId;
    option.textContent = device.label || emptyLabel;
    select.append(option);
  }
  const resolved = available.some((device) => device.deviceId === selectedDeviceId)
    ? selectedDeviceId
    : "default";
  select.value = resolved;
  select.disabled = available.length === 0;
  return resolved;
}

async function refreshAudioDeviceSelectors() {
  const inputSelect = document.querySelector('[data-role="audio-input-device"]');
  const outputSelect = document.querySelector('[data-role="audio-output-device"]');
  const [inputResult, outputResult] = await Promise.allSettled([
    globalThis.CoolzhuRealtimeVoiceCapture?.listMicrophones?.() || [],
    globalThis.CoolzhuRealtimeAudioOutput?.listPhysicalOutputs?.() || [],
  ]);
  const inputs = inputResult.status === "fulfilled" ? inputResult.value : [];
  const outputs = outputResult.status === "fulfilled" ? outputResult.value : [];
  const resolvedInput = renderAudioDeviceOptions(
    inputSelect,
    inputs,
    selectedAudioInputDeviceId,
    "系统默认麦克风",
  );
  const resolvedOutput = renderAudioDeviceOptions(
    outputSelect,
    outputs,
    selectedAudioOutputDeviceId,
    "系统默认扬声器",
  );
  if (resolvedInput !== selectedAudioInputDeviceId) {
    selectedAudioInputDeviceId = resolvedInput;
    try { localStorage.setItem("audioInputDeviceId", resolvedInput); } catch (_) {}
  }
  if (resolvedOutput !== selectedAudioOutputDeviceId) {
    selectedAudioOutputDeviceId = resolvedOutput;
    try { localStorage.setItem("audioOutputDeviceId", resolvedOutput); } catch (_) {}
    showSttStatus("所选扬声器不可用，已回退到系统默认输出。");
  }
}

function initAudioDeviceSelectors() {
  const inputSelect = document.querySelector('[data-role="audio-input-device"]');
  const outputSelect = document.querySelector('[data-role="audio-output-device"]');
  inputSelect?.addEventListener("change", () => {
    selectedAudioInputDeviceId = inputSelect.value || "default";
    try { localStorage.setItem("audioInputDeviceId", selectedAudioInputDeviceId); } catch (_) {}
    showSttStatus("麦克风选择已保存，将在下次开始语音时生效。");
  });
  outputSelect?.addEventListener("change", () => {
    selectedAudioOutputDeviceId = outputSelect.value || "default";
    try { localStorage.setItem("audioOutputDeviceId", selectedAudioOutputDeviceId); } catch (_) {}
    stopAudioOutputDeviceWatcher?.();
    stopAudioOutputDeviceWatcher = null;
    ensureAudioOutputDeviceWatcher();
    if (activeTtsAudio) {
      void globalThis.CoolzhuRealtimeAudioOutput?.applyOutputSink?.(
        activeTtsAudio,
        selectedAudioOutputDeviceId,
        { generationId: realtimeTurn.generationId, currentGeneration: () => realtimeTurn.generationId },
      );
    }
    if (aecReferenceCtx) {
      void globalThis.CoolzhuRealtimeAudioOutput?.applyContextSink?.(
        aecReferenceCtx,
        selectedAudioOutputDeviceId,
        { generationId: realtimeTurn.generationId, currentGeneration: () => realtimeTurn.generationId },
      );
    }
    showSttStatus("扬声器选择已保存并应用。");
  });
  if (!stopAudioDeviceListWatcher && navigator.mediaDevices?.addEventListener) {
    const listener = () => void refreshAudioDeviceSelectors();
    navigator.mediaDevices.addEventListener("devicechange", listener);
    stopAudioDeviceListWatcher = () =>
      navigator.mediaDevices.removeEventListener("devicechange", listener);
  }
  void refreshAudioDeviceSelectors();
}

async function initTtsVoiceSelector() {
  const select = document.querySelector('[data-role="tts-voice"]');
  if (!select) return;
  try {
    const data = await requestJson("/api/audio/voices");
    let voices = Array.isArray(data.voices) ? data.voices : [];
    // 只展示中文音色（名称含中文），不显示英文内置音色。
    voices = voices.filter((v) => /[一-龥]/.test(v.name || ""));
    select.innerHTML = "";
    for (const v of voices) {
      const opt = document.createElement("option");
      opt.value = v.name;
      opt.textContent = v.name;
      select.appendChild(opt);
    }
    // 默认音色用“成人男声”；历史选择若已不在列表（如旧的英文音色）也重置为默认。
    if (!selectedTtsVoice || !voices.some((v) => v.name === selectedTtsVoice)) {
      selectedTtsVoice = voices.some((v) => v.name === "成人男声") ? "成人男声" : (voices[0] ? voices[0].name : "");
      try { localStorage.setItem("ttsVoice", selectedTtsVoice); } catch (_) {}
    }
    if (selectedTtsVoice) {
      select.value = selectedTtsVoice;
    }
    select.addEventListener("change", () => {
      selectedTtsVoice = select.value;
      try { localStorage.setItem("ttsVoice", selectedTtsVoice); } catch (_) {}
    });
  } catch (error) {
    console.warn("加载音色列表失败:", error);
    select.replaceChildren();
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "音色加载失败";
    select.append(opt);
    select.disabled = true;
    select.title = error?.message || "加载音色列表失败";
    setText("audio.tts", `音色加载失败: ${error?.message || error}`);
  }
}

function realtimeStreamingTtsEnabled() {
  const status = realtimeSessionStatus || {};
  const transport = status.tts_transport || status.streaming_risk?.tts_transport || "";
  return realtimeSessionRunning
    && transport === "chunked_tts_stream"
    && Boolean(status.streaming_tts_url_configured || status.streaming_tts_url);
}

function sanitizeAssistantMessageTextForTts(text) {
  return splitAssistantSpeechTextForTts(text).text
    .replace(/(^|\n)\s*---\s*(?=\n|$)/g, "$1")
    .trim();
}

async function ttsSpeakLastMessage() {
  const btn = actionButtons.get("tts-speak");
  const origLabel = btn?.textContent || "朗读";
  if (btn) { btn.textContent = "..."; btn.disabled = true; }

  const lastText = lastAssistantMessageTextForTts();
  if (!lastText) {
    if (btn) { btn.textContent = origLabel; btn.disabled = false; }
    return alert("暂无机器人回复可朗读。");
  }

  try {
    await ttsSpeakText(lastText);
  } catch (e) {
    alert("朗读失败: " + e.message);
  } finally {
    if (btn) { btn.textContent = origLabel; btn.disabled = false; }
  }
}

function lastAssistantMessageTextForTts() {
  const messages = document.querySelectorAll('.message.bot [data-role="message-content"]');
  const message = messages.length > 0 ? messages[messages.length - 1] : null;
  return sanitizeAssistantMessageTextForTts(message?.dataset?.rawText || message?.textContent || "") || null;
}

async function ttsStreamText(text, {
  source = "realtime-auto",
  voice = undefined,
  turnId = null, generationId = null, segmentIndex = null,
} = {}) {
  const speechText = String(text || "").trim();
  if (!speechText) {
    return null;
  }
  const useVoice = voice !== undefined ? voice : selectedTtsVoice;
  const resp = await fetch("/api/audio/tts/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: speechText,
      source,
      ...(useVoice ? { voice: useVoice } : {}),
      session_id: realtimeSessionStatus?.session_id || null,
      turn_id: turnId,
      generation_id: generationId,
      segment_index: segmentIndex,
    }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || "流式 TTS 请求失败");
  }
  const result = await resp.json();
  return result;
}

async function ttsSpeakText(text, { source = "manual", voice = undefined, segmented = false, preferStreaming = false } = {}) {
  const speechText = String(text || "").trim();
  if (!speechText) {
    return null;
  }
  const useVoice = voice !== undefined ? voice : selectedTtsVoice;
  if (preferStreaming) {
    try {
      return await ttsStreamText(speechText, { source, voice: useVoice });
    } catch (error) {
      console.warn("流式 TTS 不可用，回落到分段 TTS:", error);
    }
  }
  const resp = await fetch("/api/audio/tts/speak", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: speechText,
      source,
      auto_play: false,
      segment: Boolean(segmented),
      ...(useVoice ? { voice: useVoice } : {}),
    }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || "TTS 请求失败");
  }
  const result = await resp.json();
  const audioUrls = Array.isArray(result.audio_urls) && result.audio_urls.length
    ? result.audio_urls
    : (result.audio_url ? [result.audio_url] : []);
  if (audioUrls.length > 0) {
    const playback = await playTtsAudioQueue(audioUrls, { source });
    if (playback?.status === "stopped") {
      throw new Error("TTS 音频播放已被中断");
    }
  } else if (!result.played) {
    throw new Error("TTS 已合成但没有可播放的 audio_url");
  }
  return result;
}

function stopActiveTtsPlayback(reason = "manual") {
  activeTtsPlaybackId += 1;
  if (reason !== "realtime-tts-chunk") {
    [realtimeTtsActiveChunk, ...realtimeTtsChunkQueue].forEach((chunk) => {
      if (chunk?.source === "realtime-delta" && chunk.message_id) {
        realtimeTurn.streamingCancelledMessageIds.add(chunk.message_id);
      }
    });
    realtimeTtsChunkQueue = [];
    realtimeTtsChunkPlaybackId = 0;
  }
  const audio = activeTtsAudio;
  activeTtsAudio = null;
  if (!audio) {
    return false;
  }
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  } catch (error) {
    console.warn("停止 TTS 播放失败:", reason, error);
  }
  return true;
}

function realtimeTtsChunkMatchesActiveGeneration(payload = {}) {
  const source = String(payload.source || "").trim();
  const payloadTurnId = String(payload.turn_id || "").trim();
  const payloadGenerationId = Number(payload.generation_id);
  const hasGenerationId = payload.generation_id !== null
    && payload.generation_id !== undefined
    && Number.isFinite(payloadGenerationId);
  if (!payloadTurnId || !hasGenerationId) {
    return source !== "realtime-delta";
  }
  return payloadTurnId === realtimeTurn.turnId
    && payloadGenerationId === realtimeTurn.generationId;
}

function enqueueRealtimeTtsChunk(payload = {}) {
  if (!realtimeTtsChunkMatchesActiveGeneration(payload)) {
    return null;
  }
  const audioUrl = String(payload.audio_url || "").trim();
  if (!audioUrl) {
    return null;
  }
  const chunk = {
    audio_url: audioUrl,
    source: payload.source || "streaming_tts",
    index: payload.index ?? payload.chunk_index ?? (realtimeTtsChunkQueue.length + 1),
    total: payload.total ?? payload.chunk_count ?? null,
    final_chunk: Boolean(payload.final_chunk),
    turn_id: payload.turn_id || null,
    generation_id: payload.generation_id ?? null,
    segment_index: payload.segment_index ?? null,
    message_id: payload.message_id
      || (String(payload.source || "") === "realtime-delta" ? realtimeTurn.messageId : null),
  };
  if (!realtimeTtsChunkPlaying && realtimeTtsChunkQueue.length === 0) {
    stopActiveTtsPlayback("realtime-tts-chunk");
    realtimeTtsChunkPlaybackId = activeTtsPlaybackId;
    emitLocalRealtimeSessionEvent("tts_playback_started", {
      source: chunk.source,
      backend: "browser-stream",
      total: chunk.total,
      segment_count: chunk.total,
    });
  }
  realtimeTtsChunkQueue.push(chunk);
  realtimeTtsDrainPromise = drainRealtimeTtsChunkQueue();
  void realtimeTtsDrainPromise;
  return chunk;
}

async function drainRealtimeTtsChunkQueue() {
  if (realtimeTtsChunkPlaying) {
    return realtimeTtsDrainPromise;
  }
  realtimeTtsChunkPlaying = true;
  const playbackId = realtimeTtsChunkPlaybackId || activeTtsPlaybackId;
  const run = (async () => {
    let played = 0;
    let lastSource = "streaming_tts";
    let sawFinal = false;
    try {
      while (realtimeTtsChunkQueue.length > 0) {
        if (activeTtsPlaybackId !== playbackId) {
          [realtimeTtsActiveChunk, ...realtimeTtsChunkQueue].forEach((chunk) => {
            if (chunk?.source === "realtime-delta" && chunk.message_id) {
              realtimeTurn.streamingCancelledMessageIds.add(chunk.message_id);
            }
          });
          realtimeTtsChunkQueue = [];
          emitLocalRealtimeSessionEvent("tts_playback_stopped", {
            source: lastSource,
            backend: "browser-stream",
            played,
          });
          return;
        }
        const next = realtimeTtsChunkQueue.shift();
        if (!next) {
          break;
        }
        realtimeTtsActiveChunk = next;
        lastSource = next.source || lastSource;
        emitLocalRealtimeSessionEvent("tts_playback_segment", {
          source: lastSource,
          backend: "browser-stream",
          index: next.index,
          total: next.total,
        });
        const result = await playTtsAudioUrl(next.audio_url, {
          source: lastSource,
          replace: false,
          playbackId,
        });
        played += 1;
        sawFinal = sawFinal || next.final_chunk;
        if (activeTtsPlaybackId !== playbackId || result?.status === "stopped") {
          [next, ...realtimeTtsChunkQueue].forEach((chunk) => {
            if (chunk?.source === "realtime-delta" && chunk.message_id) {
              realtimeTurn.streamingCancelledMessageIds.add(chunk.message_id);
            }
          });
          realtimeTtsChunkQueue = [];
          emitLocalRealtimeSessionEvent("tts_playback_stopped", {
            source: lastSource,
            backend: "browser-stream",
            played,
            total: next.total,
          });
          return;
        }
        if (
          next.source === "realtime-delta"
          && next.final_chunk
          && next.message_id
          && realtimeTtsChunkMatchesActiveGeneration(next)
        ) {
          // 只有浏览器实际播放到 ended 才算该消息的流式朗读成功。
          const playedSegments = realtimeTurn.streamingPlayedSegments.get(next.message_id)
            || new Set();
          playedSegments.add(next.segment_index ?? next.index);
          realtimeTurn.streamingPlayedSegments.set(next.message_id, playedSegments);
          const expectedSegments =
            realtimeTurn.streamingExpectedSegments.get(next.message_id) || 0;
          if (expectedSegments > 0 && playedSegments.size >= expectedSegments) {
            realtimeTurn.streamedMessageIds.add(next.message_id);
          }
        }
        realtimeTtsActiveChunk = null;
      }
      if (sawFinal) {
        emitLocalRealtimeSessionEvent("tts_playback_ended", {
          source: lastSource,
          backend: "browser-stream",
          played,
        });
        realtimeTtsChunkPlaybackId = 0;
      }
    } catch (error) {
      [realtimeTtsActiveChunk, ...realtimeTtsChunkQueue].forEach((chunk) => {
        if (chunk?.source === "realtime-delta" && chunk.message_id) {
          realtimeTurn.streamingFailedMessageIds.add(chunk.message_id);
        }
      });
      realtimeTtsChunkQueue = [];
      emitLocalRealtimeSessionEvent("tts_playback_stopped", {
        source: lastSource,
        backend: "browser-stream",
        played,
        error: error.message,
      });
    } finally {
      realtimeTtsActiveChunk = null;
      realtimeTtsChunkPlaying = false;
    }
  })();
  realtimeTtsDrainPromise = run;
  return run;
}

async function playTtsAudioQueue(audioUrls, { source = "manual" } = {}) {
  const urls = (Array.isArray(audioUrls) ? audioUrls : [audioUrls])
    .map((url) => String(url || "").trim())
    .filter(Boolean);
  if (urls.length === 0) {
    return null;
  }
  stopActiveTtsPlayback("replace");
  const playbackId = activeTtsPlaybackId;
  const results = [];
  emitLocalRealtimeSessionEvent("tts_playback_started", {
    source,
    backend: "browser",
    total: urls.length,
    segment_count: urls.length,
  });
  for (let index = 0; index < urls.length; index += 1) {
    if (activeTtsPlaybackId !== playbackId) {
      emitLocalRealtimeSessionEvent("tts_playback_stopped", {
        source,
        backend: "browser",
        played: results.length,
        total: urls.length,
      });
      return { source, status: "stopped", played: results.length, total: urls.length, results };
    }
    emitLocalRealtimeSessionEvent("tts_playback_segment", {
      source,
      backend: "browser",
      index: index + 1,
      total: urls.length,
    });
    let result;
    try {
      result = await playTtsAudioUrl(urls[index], {
        source,
        replace: false,
        playbackId,
      });
    } catch (error) {
      emitLocalRealtimeSessionEvent("tts_playback_stopped", {
        source,
        backend: "browser",
        played: results.length,
        total: urls.length,
        error: error.message,
      });
      throw error;
    }
    results.push(result);
    if (activeTtsPlaybackId !== playbackId || result?.status === "stopped") {
      emitLocalRealtimeSessionEvent("tts_playback_stopped", {
        source,
        backend: "browser",
        played: results.length,
        total: urls.length,
      });
      return { source, status: "stopped", played: results.length, total: urls.length, results };
    }
  }
  emitLocalRealtimeSessionEvent("tts_playback_ended", {
    source,
    backend: "browser",
    played: results.length,
    total: urls.length,
  });
  return { source, status: "ended", played: results.length, total: urls.length, results };
}

// P2 远端参考 AEC（far_end_reference gate）：TTS 播放时把播放音频接 WebAudio 参考 tap，
// 周期估计参考能量（0-1）并上报 /api/audio/realtime/aec-reference 作为运行时证据；
// 实时会话运行中才会置 gate ready（后端校验）。播放结束上报 reference_active=false。
let aecReferenceCtx = null;
let aecReferenceLastReportMs = 0;

async function releaseRealtimeAudioOutputResources() {
  stopAudioOutputDeviceWatcher?.();
  stopAudioOutputDeviceWatcher = null;
  const context = aecReferenceCtx;
  aecReferenceCtx = null;
  aecReferenceLastReportMs = 0;
  if (context && context.state !== "closed") {
    await context.close().catch(() => {});
  }
}

function attachAecFarEndReference(audio) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !audio) return;
    if (!aecReferenceCtx) aecReferenceCtx = new Ctx();
    globalThis.CoolzhuRealtimeAudioOutput?.applyContextSink?.(
      aecReferenceCtx,
      selectedAudioOutputDeviceId,
      { generationId: realtimeTurn.generationId, currentGeneration: () => realtimeTurn.generationId },
    ).catch(() => {});
    if (aecReferenceCtx.state === "suspended") {
      aecReferenceCtx.resume().catch(() => {});
    }
    const sourceNode = aecReferenceCtx.createMediaElementSource(audio);
    const analyser = aecReferenceCtx.createAnalyser();
    analyser.fftSize = 256;
    sourceNode.connect(analyser);
    analyser.connect(aecReferenceCtx.destination); // 保持正常出声
    const levels = new Uint8Array(analyser.frequencyBinCount);
    const timer = window.setInterval(() => {
      if (audio.paused || audio.ended || activeTtsAudio !== audio) {
        window.clearInterval(timer);
        reportAecReference(false, 0, 0);
        return;
      }
      analyser.getByteFrequencyData(levels);
      let sum = 0;
      for (let i = 0; i < levels.length; i += 1) sum += levels[i];
      const level = sum / (levels.length * 255);
      const now = Date.now();
      if (now - aecReferenceLastReportMs >= 1000) {
        aecReferenceLastReportMs = now;
        reportAecReference(true, Number(level.toFixed(3)), levels.length);
      }
    }, 250);
  } catch {
    // createMediaElementSource 对同一元素只能调用一次 / 自动播放策略拒绝时静默忽略，
    // 不影响 TTS 正常播放；gate 如实保持 not ready。
  }
}

function reportAecReference(active, correlation, sampleCount = 0) {
  fetch("/api/audio/realtime/aec-reference", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      session_id: realtimeSessionStatus?.session_id || null,
      reference_active: active,
      correlation,
      source: "webaudio_far_end_reference_pcm",
      generation_id: realtimeTurn.generationId,
      sample_count: sampleCount,
      browser_echo_cancellation: audioRealtimeCaptureSession?.stats?.echoCancellation === true,
    }),
  }).catch(() => {});
}

function ensureAudioOutputDeviceWatcher() {
  if (stopAudioOutputDeviceWatcher || !globalThis.CoolzhuRealtimeAudioOutput?.watchOutputDevice) return;
  stopAudioOutputDeviceWatcher = globalThis.CoolzhuRealtimeAudioOutput.watchOutputDevice(
    selectedAudioOutputDeviceId,
    (device, { fellBackToDefault } = {}) => {
      if (!fellBackToDefault || selectedAudioOutputDeviceId === "default") return;
      selectedAudioOutputDeviceId = device?.deviceId || "default";
      try { localStorage.setItem("audioOutputDeviceId", selectedAudioOutputDeviceId); } catch (_) {}
      stopAudioOutputDeviceWatcher?.();
      stopAudioOutputDeviceWatcher = null;
      ensureAudioOutputDeviceWatcher();
      void refreshAudioDeviceSelectors();
      showSttStatus("所选扬声器已断开，已回退到系统默认输出。");
    },
  );
}

function playTtsAudioUrl(audioUrl, { source = "manual", replace = true, playbackId = null } = {}) {
  const url = String(audioUrl || "").trim();
  if (!url) {
    return Promise.resolve(null);
  }
  if (replace) {
    stopActiveTtsPlayback("replace");
  }
  const activePlaybackId = playbackId ?? activeTtsPlaybackId;
  const generationId = realtimeTurn.generationId;
  const audio = new Audio(url);
  activeTtsAudio = audio;
  audio.preload = "auto";
  attachAecFarEndReference(audio); // P2: TTS 播放接远端参考 tap（far_end_reference AEC 证据）
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("pause", onPause);
      if (activeTtsAudio === audio) {
        activeTtsAudio = null;
      }
    };
    const onEnded = () => {
      cleanup();
      resolve({ source, status: "ended" });
    };
    const onError = () => {
      cleanup();
      reject(new Error("TTS 音频播放失败"));
    };
    const onPause = () => {
      if (activeTtsPlaybackId !== activePlaybackId || activeTtsAudio !== audio) {
        cleanup();
        resolve({ source, status: "stopped" });
      }
    };
    audio.addEventListener("ended", onEnded, { once: true });
    audio.addEventListener("error", onError, { once: true });
    audio.addEventListener("pause", onPause);
    ensureAudioOutputDeviceWatcher();
    Promise.resolve(globalThis.CoolzhuRealtimeAudioOutput?.applyOutputSink?.(
      audio,
      selectedAudioOutputDeviceId,
      { generationId, currentGeneration: () => realtimeTurn.generationId },
    ))
      .then(() => audio.play())
      .then(() => emitLocalRealtimeSessionEvent("tts_playing", {
        source,
        generation_id: generationId,
        output_device_id: selectedAudioOutputDeviceId,
      }))
      .catch((error) => {
        cleanup();
        reject(error);
      });
  });
}

async function sttDictateToggle() {
  if (isDictating) {
    await sttStopDictation();
  } else if (audioRealtimeRunning || realtimeSessionRunning) {
    composerNotice("请先结束实时语音对话，再开始普通听写。");
  } else {
    if (!activeComposerDraft?.roomId || dictationTarget) return;
    const input = document.querySelector('[data-role="message-input"]');
    const draft = activeComposerDraft;
    dictationTarget = { draft, position: input.selectionEnd, version: draft.version };
    renderSttDictationButton("启动中", { disabled: true });
    if (!await sttStartDictation()) {
      dictationTarget = null;
      renderSttDictationButton("听写");
    }
  }
}

function insertDictation(target, text) {
  const draft = target?.draft;
  if (!draft || composerDrafts.get(draft.key) !== draft) {
    composerNotice("原聊天室已关闭，听写内容未插入。", true);
    return;
  }
  const input = document.querySelector('[data-role="message-input"]');
  const current = draft === activeComposerDraft;
  const position = draft.version === target.version ? target.position : (current ? input.selectionEnd : draft.cursor);
  const at = Math.min(position ?? draft.text.length, draft.text.length);
  if (current) {
    input.setRangeText(text, at, at, "end");
    saveComposerDraft();
    input.focus();
    closeSlashPopover();
    composerNotice("听写已插入，检查后再发送。");
  } else {
    draft.text = draft.text.slice(0, at) + text + draft.text.slice(at);
    draft.version++;
    draft.cursor = at + text.length;
    persistComposerText(draft);
    composerNotice("听写已插入开始录音时的聊天室草稿。");
  }
}

async function sttStartDictation({ realtime = false, throwOnError = false } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    const error = new Error("浏览器不支持麦克风录音，请使用 Chrome/Edge 打开此页面");
    showSttStatus(error.message);
    if (throwOnError) throw error;
    return false;
  }

  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: buildRealtimeAudioConstraints({ realtime }),
    });
    sttChunks = [];
    if (realtime) {
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : (MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "");
      sttRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
      sttRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          sttChunks.push(e.data);
          reportAudioRealtimeSegment(e.data);
        }
      };
      sttRecorder.onstop = () => sttFinishDictation();
      sttRecorder.start(250);
    } else {
      if (!globalThis.CoolzhuSttTailCapture?.createSession) {
        stream.getTracks().forEach((track) => track.stop());
        throw new Error("最后 60 秒录音模块未加载，请刷新页面后重试");
      }
      sttRecorder = null;
      sttTailCapture = await globalThis.CoolzhuSttTailCapture.createSession({
        stream,
        maxDurationMs: 60000,
        targetSampleRate: 16000,
      });
    }
    isDictating = true;
    audioRealtimeRunning = realtime || audioRealtimeRunning;

    try {
      const resp = await fetch("/api/audio/stt/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ encoder: realtime ? "webm" : "wav", sample_rate: 16000 }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.session_id) {
        throw new Error(data.error || `STT 会话启动失败 (${resp.status})`);
      }
      sttSessionId = data.session_id;
    } catch (e) {
      if (sttTailCapture) {
        const capture = sttTailCapture;
        sttTailCapture = null;
        await capture.stop().catch(() => {});
      }
      if (sttRecorder && sttRecorder.state !== "inactive") {
        sttRecorder.onstop = null;
        sttRecorder.stop();
        sttRecorder.stream.getTracks().forEach((track) => track.stop());
      }
      throw e;
    }

    renderSttDictationButton(realtime ? "结束语音" : "结束听写", { recording: true });
    setAudioRealtimeButtons(audioRealtimeRunning);
    showSttStatus("");
    if (!realtime) composerNotice("听写中，点击「结束听写」插入文字。");
    await refreshAudioDeviceSelectors();
    return true;
  } catch (e) {
    const recorder = sttRecorder;
    sttRecorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        try { recorder.stop(); } catch (_) {}
      }
      recorder.stream?.getTracks?.().forEach((track) => track.stop());
    }
    stream?.getTracks?.().forEach((track) => track.stop());
    isDictating = false;
    sttTailCapture = null;
    sttChunks = [];
    sttSessionId = null;
    renderSttDictationButton("听写");
    if (e.name === "NotAllowedError") {
      showSttStatus("麦克风权限未授予，请点击浏览器地址栏左侧的锁图标，允许麦克风访问后刷新页面");
    } else if (e.name === "NotFoundError") {
      showSttStatus("未检测到麦克风设备，请插入麦克风后重试");
    } else if (e.message === "audio_worklet_unavailable") {
      showSttStatus("当前浏览器不支持可靠的最后 60 秒录音，请使用最新版 Chrome/Edge");
    } else {
      showSttStatus("麦克风启动失败: " + e.message);
    }
    if (throwOnError) throw e;
    return false;
  }
}

function renderSttDictationButton(label, { recording = false, disabled = false } = {}) {
  const btn = actionButtons.get("stt-dictate");
  if (!btn) return;
  const icon = document.createElement("img");
  icon.src = iconUrl("microphone");
  icon.alt = "";
  const text = document.createElement("span");
  text.textContent = label;
  btn.replaceChildren(icon, text);
  btn.setAttribute("aria-pressed", String(recording));
  btn.setAttribute("aria-label", label === "听写" ? "开始听写" : label);
  btn.title = recording ? "听写中，点击结束" : label === "听写" ? "开始听写，识别后插入光标处" : label;
  btn.classList.toggle("is-recording", recording);
  btn.disabled = disabled || (!recording && (!activeChatRoomId || Boolean(btn.dataset.unavailable)));
  if (!disabled && !recording && btn.disabled) btn.title = activeChatRoomId ? btn.dataset.unavailable : "请先新建或选择聊天室";
}

function showSttStatus(msg) {
  let el = document.querySelector(".stt-status");
  if (!el && msg) {
    el = document.createElement("div");
    el.className = "stt-status";
    const composer = document.querySelector(".composer");
    composer?.after(el);
  }
  if (el) {
    el.textContent = msg;
    el.style.display = msg ? "block" : "none";
    if (msg) {
      el.style.cssText = "text-align:center;padding:6px 12px;margin:4px 0;background:#2c1810;border:1px solid #c0392b;color:#ffc526;font-size:13px;border-radius:3px;";
    }
  }
}

async function sttStopDictation() {
  if (sttTailCapture) {
    const capture = sttTailCapture;
    sttTailCapture = null;
    isDictating = false;
    renderSttDictationButton("处理中", { disabled: true });
    try {
      const result = await capture.stop();
      await sttFinishDictation(result.blob, "wav");
    } catch (error) {
      showSttStatus("听写失败: " + error.message);
      dictationTarget = null;
      renderSttDictationButton("听写");
    }
    return;
  }

  if (!sttRecorder || sttRecorder.state === "inactive") return;
  sttRecorder.stop();
  sttRecorder.stream.getTracks().forEach((track) => track.stop());
  isDictating = false;
  renderSttDictationButton("处理中", { disabled: true });
  setAudioRealtimeButtons(audioRealtimeRunning);
}

async function sttFinishDictation(recordedBlob = null, extension = "webm") {
  const target = dictationTarget;
  if (!sttSessionId || (!recordedBlob && sttChunks.length === 0)) {
    if (audioRealtimeRunning) {
      try {
        await stopAudioRealtimeState();
      } catch (_) {
        audioRealtimeRunning = false;
        syncRealtimeSessionEventStream();
        setText("audio.realtime", "待启动");
      }
    }
    sttSessionId = null;
    sttChunks = [];
    dictationTarget = null;
    renderSttDictationButton("听写");
    setAudioRealtimeButtons(false);
    return;
  }

  renderSttDictationButton("处理中", { disabled: true });

  try {
    const blob = recordedBlob || new Blob(sttChunks, { type: "audio/webm" });
    if (!blob.size) {
      throw new Error("未检测到音频");
    }
    let transcriptText = "";
    if (audioRealtimeRunning || realtimeSessionRunning) {
      const finalSegment = await reportAudioRealtimeSegment(blob, { finalSegment: true, durationMs: null });
      const realtimeFinalText = String(finalSegment?.asr_text || "").trim();
      if (finalSegment?.asr_transcript_received && realtimeFinalText) {
        transcriptText = realtimeFinalText;
      }
    }

    if (!transcriptText) {
      const formData = new FormData();
      formData.append("audio", blob, extension === "wav"
        ? `stt_${sttSessionId}.wav`
        : `stt_${sttSessionId}.webm`);

      const uploadResp = await fetch("/api/audio/stt/data", {
        method: "POST",
        body: formData,
      });

      if (!uploadResp.ok) {
        const uploadError = await uploadResp.json().catch(() => ({}));
        throw new Error(uploadError.error || `音频上传失败 (${uploadResp.status})`);
      }

      const stopResp = await fetch("/api/audio/stt/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sttSessionId }),
      });

      if (!stopResp.ok) {
        const stopError = await stopResp.json().catch(() => ({}));
        throw new Error(stopError.error || `转写失败 (${stopResp.status})`);
      }

      const result = await stopResp.json();
      transcriptText = String(result.text || "").trim();
    }

    if (transcriptText) {
      showSttStatus("");
      if (target || recordedBlob) {
        insertDictation(target, transcriptText);
      } else if (realtimeFullStreamActive()) {
        await submitRealtimeFinalTranscript(transcriptText, { provider: "mediarecorder_final" });
      } else if (audioRealtimeRunning) {
        const keepAutoTtsPending = audioRealtimeAutoTtsEnabled;
        audioRealtimeAwaitingReplyTts = keepAutoTtsPending;
        audioRealtimeResumeAfterTts = keepAutoTtsPending && realtimeSessionRunning;
        const realtimeStop = await stopAudioRealtimeState({ keepAutoTtsPending });
        renderAudioRealtimeStatus(realtimeStop);
        await sendMessage({ transcript: transcriptText });
      }
    } else {
      if (audioRealtimeRunning) {
        await stopAudioRealtimeState();
      }
      showSttStatus("转写完成但未识别到文本，请重试");
    }
  } catch (e) {
    showSttStatus("听写失败: " + e.message);
  } finally {
    sttSessionId = null;
    sttChunks = [];
    dictationTarget = null;
    renderSttDictationButton("听写");
    setAudioRealtimeButtons(audioRealtimeRunning);
  }
}
