# GUI Web Console 对外接口说明

## 模块职责

`gui-web` 是 COOLZHU AGENT 的 Web 控制台原型，负责主界面、模块状态展示、测试实验室和本地 HTTP API。长期目标是 UI 只做 API client，业务能力继续抽到 core、vision、computer-use、tooling。

## 对外 package 与命令

- `coolzhu-web-console`

## 当前 HTTP API

- `GET /api/state`
- `GET /api/web/cards`
- `GET /api/workspace`
- `POST /api/workspace`
- `GET /api/agents`
- `GET /api/sessions`
- `POST /api/sessions`
- `GET /api/sessions/{session_id}`
- `PUT /api/sessions/{session_id}`
- `DELETE /api/sessions/{session_id}`
- `POST /api/sessions/{session_id}/activate`
- `GET /api/sessions/{session_id}/messages`
- `GET /api/sessions/{session_id}/beads`
- `POST /api/sessions/{session_id}/beads`
- `GET /api/sessions/{session_id}/beads/query`
- `GET /api/sessions/{session_id}/beads/summary`
- `GET /api/sessions/{session_id}/beads/prompt`
- `PUT /api/sessions/{session_id}/beads/{bead_id}`
- `DELETE /api/sessions/{session_id}/beads/{bead_id}`
- `GET /api/chat/rooms`
- `POST /api/chat/rooms`
- `POST /api/chat/rooms/{room_id}/activate`
- `GET /api/chat/rooms/{room_id}/messages`
- `GET /api/chat/rooms/{room_id}/search?q=&offset=0&limit=50`：全历史正文/作者搜索与稳定消息序号，排除思考及内部工具事件；`around={message_id}` 返回定位点前后各 20 条可见消息。
- `GET /api/chat/rooms/{room_id}/insights`：当前工程聊天室的真实接口用量（按模型会话汇总）、消息索引和逐轮耗时。历史未记录用量不估算补齐；流式累计快照每次请求只计一次，缓存独立列出。
- `GET /api/chat/rooms/{room_id}/attachments`
- `GET /api/attachments/index`
- `POST /api/attachments/upload`
- `GET /api/attachments/files/{file_name}`
- `POST /api/chat/send`
- `POST /api/chat/send/stream`
- `GET /api/chat/context` 在同一工程和会话快照中返回应用名、工程路径和身份、会话的 ID/名称/模型、普通房间的 ID/名称。仅读取目标，不返回历史、凭据、工具配置或系统任务房间。发送时仍验证 `expected_workspace_id`。
- `GET /api/chat/submissions/{id}`
- `GET /api/agents/{agent_id}/diagnostics`
- `GET /api/diagnostics/health`
- `GET /api/audio/status`
- `POST /api/audio/stt/start`
- `POST /api/audio/stt/data`
- `POST /api/audio/stt/stop`
- `POST /api/audio/tts/speak`
- `GET /api/audio/voice-monitor/status`
- `POST /api/audio/voice-monitor/toggle`
- `GET /api/tools/catalog`
- `GET /api/tools/{tool_id}`
- `POST /api/tools/{tool_id}/dry-run`
- `POST /api/tools/dispatch`
- `POST /api/vision/describe-screen`
- `POST /api/vision/find-target`
- `POST /api/computer-use/action-plan`
- `GET /api/external-vision/capabilities`
- `POST /api/capture`
- `GET /api/capture/latest`
- `GET /api/capture/latest/image`
- `GET /api/stability/matrix`
- `POST /api/stability/run`
- `POST /api/computer-use/profile`
- `POST /api/computer-use/closed-loop`
- `POST /api/computer-use/safe-click-test`
- `POST /api/computer-use/safe-context-menu`
- `POST /api/computer-use/safe-drag-select`

## 聊天提交和重连

- 发送、流式发送和接力发送可传 `client_message_id` 和 `expected_workspace_id`。工程 ID 取自 `GET /api/state` 或 `GET /api/chat/context`。页面在上传附件前固定工程、会话、房间、目标及引用。每次主动发送生成新编号，重试保留原编号。标识接受 1 至 128 个 ASCII 字母、数字、点、下划线或短横线，不能是单独的 `.` 或 `..`。
- 同一工程、会话、房间和有序目标列表下，编号和请求内容相同时返回原 `run_id`、`turn_id` 和运行状态。正文、引用、附件、原生面板偏好或接力模式变化会返回 HTTP 409。未传编号的旧客户端仍按配置的时间窗去重。
- 新运行与收据在同一事务登记。加入既有 Fusion 运行时，追问与收据在同一事务登记。普通 JSON 重试在响应顶层返回 `run_id`、`turn_id` 和 `status`，消息、任务和接纳目标列表为空。流式重试仅发一条带 `replayed: true` 的 `done` 事件，不重新派发。实际完成状态看 `status`。
- 连接中断后用 `GET /api/chat/submissions/{id}` 查询，传 `expected_workspace_id`、`session_id`、`chat_room_id` 和 URL 编码的 `target_agent_ids` JSON 数组。查无记录返回 404，不能据此推断之前的请求一定未送达。历史运行已清理时仍保留收据，状态返回 `commit_pending`。工程不匹配返回 409。
- 浏览器在写入前选择流式或普通传输，不因断流、面板刷新失败或切换房间而重新发送。成员、交接和任务只接受当前工程和房间的最后一次刷新结果。

## Harness 验收、策略与经验

以下接口作用于当前工程。工程 ID 来自 `GET /api/state` 或 `GET /api/chat/context`。写入必须带 `workspace_id` 和读取时的版本，首次写入传 0。写入时工程或版本已变化返回 HTTP 409。时间均为 Unix 毫秒。请求中的标识以实际返回值为准。

### 工具验收

`GET /api/chat/rooms/{room_id}/trace?run_id=...` 在运行上返回 `harness_policy`，在 `runs[].calls[]` 中保留宿主 `call_id`、工具名和状态。新增的 `verification` 包含预期验收类型、成功条件数、顶层输入字段数、工具结果正文的 UTF-8 字节数、耗时及每步的前后证据是否存在、观察代次和投递状态。缺少读数时返回空值。该投影不返回参数、页面正文、截图路径或原始错误。

- 工具返回 `completed` 只说明执行收尾。普通工具没有独立验收时返回 `unverified`。
- Computer Use 需要唯一对应的工作区、会话、栏目、轮次及宿主调用。请求与成功条件合法，投递已确认，末步有前后证据且验收通过，终态目标也成功，才返回 `verified`。证据引用的内容仍需审阅。
- 失败分类有 `wrong_target`、`stale_observation`、`goal_failed`、`execution_failed`，投递不确定为 `delivery_unknown`。任何分类都不授权重试。

运行轨迹同时显示执行状态和目标验收结论，展开后可查看当时的策略版本、末步证据完整度和输入输出计数。只有明确投递且符合条件的失败才提供“查阅经验”按钮。点击后按本轮的工程、运行和调用标识读取建议。页面不自动尝试建议中的步骤。

#### 普通工具和委派的独立证据

同一轨迹的 `verification.host` 为可选对象。仅对能绑定工程、房间、会话、轮次和宿主调用的记录返回。旧数据、归属不符或损坏时省略。房间和运行沿用外层标识，`workspace_id`、`agent_id` 来自冻结上下文。`executor` 取 `registry`、`dsh`、`child` 或 `other`。审批交接时的 `approval_id` 为 DSH 宿主调用编号，表示需要按此编号领取，不能证明已批准。委派的 `child_id` 只取自唯一匹配的执行索引。`child_state` 为受限的执行状态，取消等待、断连、未确认终止及未确认资源清理保留 `unknown`，不授予重放权。

- `check` 只验单次动作。`file_content` 比较有界的工作区文件与请求字节，`artifact_version` 按原版本与替换规则独立核对编辑产物，`process_exit`、`test_exit` 仅核对受监督前台进程的结束和退出码。测试命令退出成功不证明覆盖率、用例数或用户目标达成。缺少合格宿主回执时不推测。
- `passed`、`exit_code`、`interrupted` 只来自上述检查。中断不能通过验收。执行成功但独立检查不符为 `goal_failed`。如有 `saved_artifact`，只说明宿主另存的工具结果与原始字节是否一致，不能提升主验收结论。审批、取消或超时优先于此记录。
- 禁止回传文件名、参数、命令、进程输出、模型正文和审批内容。轨迹只读，不新增外部证据写入、取消或自动执行入口。

### 运行组件清单

聊天接纳时只记录当时已解析的组件来源。轨迹的 `runs[].harness_components` 返回 `version`、`digest`、`policy` 和按实际目标会话 ID 分组的 `targets`。未接入的历史、重复事件、缺组件、摘要不符或运行归属不符时为 `null`。每个目标固定八项，均提供组件名、变更边界、状态以及可用时的 SHA-256。只记录来源摘要，不复制私有提示、命令、密钥或文件路径。接纳记录不表示后续一定使用，不替代执行时的撤权与时效检查。

| 组件 | 摘要取材 | 变更边界 |
| --- | --- | --- |
| `system_prompt`、`tool_guidance` | 系统提示模板与身份输入、宿主工具指导和实际工具定义 | `read_only` |
| `rules`、`skills` | 生效规则版本及来源、已启用技能的模型目录 | `review_required` |
| `memory_policy` | 记忆模式、历史及召回预算、接纳策略 | `bounded_policy`，沿用下方三项参数 |
| `subagent`、`scripts`、`plugins` | 冻结的模型与子任务能力、启动时工具钩子、已接纳插件工具接口 | `review_required` |

`active` 为有来源依据，`inactive` 为该项未启用，`unavailable` 表示宿主缺少证据。状态不作为权限依据。技能记录目录元数据，插件记录已暴露接口，均不承诺整个目录的文件完整性。

`GET /api/harness/components/diff` 接收 `workspace_id`、`room_id`、`agent_id`、`from_run_id`、`to_run_id`。只比较当前工程同房间、同主会话的同一执行目标，返回八项的前后摘要及 `same`、`changed`、`unknown`。归属不符或清单无法验证返回 409。只读查询不构建新快照。

### 策略版本

在预览、发布或回滚原有策略时，可选的 `source` 对象包含 `room_id`、`run_id`、`agent_id`、`digest` 和 `component`。只能引用同一工程、当前策略下完整可核对的 `memory_policy` 来源，缺失、未知、篡改、回退或版本不符返回 409。旧客户端不传该对象时保持原有语义。该关联只复核历史来源，不能授权更改其他组件。


`GET /api/harness/policy` 返回当前工程的快照，可加 `workspace_id` 校验工程，或加 `revision` 读取历史。0 为内建基线。聊天接纳时固定策略并在同一事务登记版本和来源。`GET /api/sessions/{session_id}/context-preview` 可查看当前 `runtime_snapshot.harness_policy`。历史运行按轨迹中的版本核对。

`POST /api/harness/policy/preview` 只预览。`POST /api/harness/policy` 以相同请求体发布。两者均返回 `changes`、`candidate_digest`、`active`、`published`。例如将召回数上限设为 4 并收紧两项预算。

```json
{"workspace_id":"ws","expected_revision":0,"change":{"replace":{"recall":{"max_beads":4,"token_cap":512},"history":{"token_cap":2048}}}}
```

`replace` 全量替换，省略的限制回到宿主默认。范围依次为 1–128、1–65,536、256–1,000,000，实际值取宿主和策略两者中较小者。禁止扩展权限、审批、取消、工具、插件或执行资源字段。回滚把 `change` 改为 `{"rollback":0}` 或指定历史版本。有效差异产生新版本，旧版本保留。最新版本校验失败时 `fallback=true` 并使用内建值，损坏的历史记录不能作为回滚来源。

### 经验审阅

`POST /api/harness/experiences` 只登记人工整理的原因和建议。用两次相互独立的实际运行分别证明失败和随后通过。成功必须晚于失败，两个引用的 Computer Use 请求、工具、界面、动作、会话、栏目及当前策略版本均须一致。原因与每步限 240 个可见字符，步骤为 1–8 条，必须指定未来的失效时间。以下为请求格式示例。

```json
{"workspace_id":"ws","key":"target-label","expected_version":0,"change":{"register":{"failed":{"run_id":"run-a","call_id":"host-a"},"verified":{"run_id":"run-b","call_id":"host-b"},"cause":"按钮标签相近","steps":["复核当前控件的完整标签"],"expires_at":1893456000000}}}
```

- `GET /api/harness/experiences?workspace_id=ws&key=target-label` 返回版本与审阅历史。可传 `before` 版本号向前翻页，每次至多 64 条。以 `"change":"retire"` 和当前版本追加撤销记录。
- `GET /api/harness/experiences?workspace_id=ws&run_id=...&call_id=...` 只给匹配相同失败类型的新任务建议。再查原证明、有效期与当前策略。冲突、损坏或匹配候选超过 32 条时 `suggestions` 为空，根据 `reviews` 中的版本回查。对原任务不自荐，不注入用户记忆，不自动修改配置或调用工具。

## 带来源的记忆

`POST /api/sessions/{session_id}/memory/facts` 登记一段原文。该会话必须是已完成聊天的实际目标，`quote` 必须是原消息中的连续文本，限 1–240 个可见字符。服务端按宿主接纳和输出记录验证来源，区分用户规则、单目标工具观察和助手推断。旧记录没有可信摘要时拒绝登记。示例中的 `entity_key` 由调用方指定，同一会话内保持稳定。

```json
{"workspace_id":"ws","entity_key":"app.locale","expected_version":0,"run_id":"run-a","message_id":"m-a","quote":"简体中文","scope":"project"}
```

- 作用域从窄到宽为 `submission`、`room`、`project`。工程规则只跨同一会话的栏目。栏目取原消息所在房间。单次规则还需提供未来提交的 `client_message_id` 和 `expires_at`。发送时明确指定相同会话、房间与唯一目标，收据匹配才会生效。
- 可选的 `effective_at` 不得早于原消息，`received_at` 由宿主记录。临时规则到期后让位给长期规则。用新用户消息和 `revoke:true` 撤销，撤销记录不设过期时间。来源删除、内容变化或撤销不会自动复活同范围的历史值。清空会话时同步清理事实。
- `GET /api/sessions/{session_id}/memory/facts?workspace_id=ws&entity_key=app.locale` 返回 `version`、用户期望 `desired`、各来源的 `evidence` 和最近 64 条历史元数据。默认查询工程规则，传 `room_id` 后历史还包含栏目内各次提交的元数据。要查看单次生效的值，须同时传入 `room_id` 和已接纳的 `run_id`。版本用于同一对象的下一次写入。
- 上下文预览的 `memory_selection.rule_sources` 按已选记忆 ID 索引，列出服务端核实的 `entity_key`、`version`、`scope`、`room_id`、`run_id` 和 `message_id`。未选中或被预算裁掉的规则没有来源项。预览界面最多列出 5 条。
- `comparison` 逐字比较用户期望和生效后可核查的工具摘录，取 `matches`、`differs` 或 `unknown`。只描述这次观测，无法推断后续的实时状态。工具和推断正文不随结果返回。仅有效用户规则可在记忆开启且预算允许时进入上下文。

## 数据库和调度

- 会话库 v35 将 Fusion 工作项改为 `(task_id, id)` 联合主键。消费者应使用任务与工作项的组合来回查记录。恢复通知保留旧的 `work_items` 列表，并在新通知中附带 `work_item_refs`。
- v36 在会话库中持久化聊天提交收据。v37 为工具回执添加输入字段数和输出字节数，旧数据保持空值。v38、v39、v40 分别新增策略、记忆事实和经验记录。升级、备份和回退见[架构优化计划](../../docs/plans/coolzhuagent-architecture-optimization.md)。
- 服务端只对本轮成功完成的聊天启动来源唯一、角色就绪的目标。目标的领取事件为 `goal-chat-start-claimed`。收到该事件表示服务端已登记启动权，后台循环实际启动另记 `goal-loop-started`。房间切换、列表刷新和重连均不启动目标。

## 新增接口契约

- `GET /api/web/cards` 返回 Web-GUI 主卡片的 API 接入审计结果，包含每张卡片的 endpoint 清单、loading/error/empty 状态覆盖位、`ready/gap` 状态和缺口说明。该接口只读，不触发真实输入。
- `GET /api/state` 和 `GET /api/workspace` 均返回 `workspace_id`，格式为 `ws-<16位hex>`。该 ID 由 canonical workspace 路径归一化后生成，用作后续会话、记忆、附件和工具权限隔离的稳定边界键。
- `GET /api/agents` 返回会话即 Agent 的注册表。自定义会话 Agent 会出现在发送下拉框；系统工具执行 Agent 和系统视觉 Agent 只作为内部执行者返回，`selectable=false`。
- `POST /api/chat/send` 接收 `target_agent_ids`、`text`、`selected_message_ids`、`attachments`，返回聊天室消息、任务队列和系统 Agent 调用状态。当前是最小闭环，真实模型回复后续由 `llm-adapter` 接管。
- `POST /api/attachments/upload` 接收 multipart 表单：`file` 为二进制文件，`name`、`kind`、`mime_type`、`source`、`room_id` 为可选元数据。文件保存到 `.coolzhu/attachments`，单文件上限 32 MiB，返回 `attachment` DTO、`preview`、持久化 `file_name` 和字节数。
- `GET /api/attachments/files/{file_name}` 仅服务上传接口生成的安全文件名，返回持久化附件内容与按扩展名推断的 Content-Type；消息发送时前端使用该稳定 URL 写入附件索引。
- `GET /api/diagnostics/health` 返回健康摘要、检查项、路径、Agent provider 诊断和修复建议。`suggestions` 会覆盖 LLM API key/provider/base_url、Web bind 地址备用端口、WebView2 Runtime、桌宠可执行文件等可操作提示，前端总览卡片只展示紧凑摘要。
- `GET /api/external-vision/capabilities` 仅返回摄像头视觉识别与投屏视觉识别的预留能力，不打开设备。
- `POST /api/computer-use/profile` 执行视觉键鼠链路耗时分析，默认 `execute=false`，返回截图、锚点映射、输入注入、后置截图、画面 diff 的分阶段毫秒耗时。

## 接口变更审查点

### 会话图片输入策略（2026-09-19）

- `GET/POST /api/sessions/{session_id}/model-settings` 的 `parameters.supports_multimodal` 是可空布尔值：`true` 按所选协议原生传图，`false` 先交系统明确选定的默认视觉会话转述，再将文字交给目标会话；省略或 `null` 沿用原有模型类型/能力判定，不改写 `model_type`。
- 返回 `effective_supports_multimodal` 和 `image_input_strategy`（`native` / `vision-description`），便于前端显示实际策略。默认视觉身份仅取 `active_vision_session_id`，不按名称猜测；视觉调用复用该会话现有协议、Endpoint、采样与凭证解析，且不暴露工具。
- 普通、流式、接力聊天逐个目标会话应用该策略。视觉 Agent 和目标会话的真实接口用量分别计入当前聊天室；未发生的调用不计数。
- 图片缺失、默认视觉未配置/设为纯文本、视觉空答或工具调用答、图片/视觉描述被上下文预算裁掉，都明确失败，不以模拟图片结论补齐，也不自动转去桌面操作。视觉描述是附件资料，不参与用户工具意图授权。
- 输入图片必须引用上传接口的受控本地地址，当前接受 PNG/JPEG/GIF/WebP 文件签名；每轮最多 8 张，单张最多 20 MiB、总计最多 32 MiB。目录外文件、不可读附件与不支持格式在派发前返回请求错误。

### 会话工具策略与恢复（2026-09-19）

- `tool.dev_open_permissions` 只决定执行授权。调试构建缺省为完全访问，发布构建缺省关闭；配置中的显式值优先。它不会覆盖模型工具开关或工具暴露范围。
- 会话模型参数支持 `enable_llm_tools`、`llm_tool_exposure`（`all` / `whitelist` / `dispatch-only`）、`computer_use_enabled`、`tool_allowlist` 覆盖。聊天室关闭能力仍有优先权，执行入口也核对同一策略。
- `dispatch-only` 只暴露语义调度；白名单统一过滤 Computer Use，普通文件或纯内容生成任务不获得 UI 工具。小上下文会话保留文件、搜索和命令工具，不能只留下 Computer Use。
- UI 工具失败后的再次 UI 请求、正文伪工具调用、工具关闭后的调用请求和工具轮数上限，触发至多一次无工具回答恢复。原始请求及已执行结果保留，未执行调用不会重放；恢复仍失败时明确说明原任务未完成。
- 真实模型回复不再触发旧的会话外 UI/语义补执行旁路。正文中的 `<tool_call>` 不作为授权或可执行协议。

- API 字段变化必须更新前端 `src/app.js` 和根目录集成测试。
- 真实输入 API 必须保持 `execute=false` 默认值。
- 视觉确认类测试必须进入 `tests/manual-visual-confirmation.md`。
- 会话/Agent 接口不得向前端返回明文 API Key，只返回配置状态或 Key 引用名。
- 系统工具执行 Agent 和系统视觉 Agent 不进入普通用户可选 Agent 下拉框，避免误删或误配置。

## 独立验证

```powershell
cargo check -p coolzhu-web-console --offline
cargo test -p coolzhu-web-console --offline
cargo run -p coolzhu-web-console -- --open
```

### 工程大文本只读预览（2026-10-10候选）

工程`/api/project/file-meta`及`/api/project/file`复用`project_file_snapshot`的同句柄有界读取，最多64MiB UTF-8文本可预览；单字节页和编辑仍各限256KiB。`:行号`模式最多801行，累计正文超过256KiB返回413，不截断一行后伪称完整。超限不生成完整revision或已知编码声明；允许预览不等于允许写入。原路径权限、只读及旧版本409保持。原子锁住所有外部改写、超长单行GUI字节翻页不在本次范围；候选实操证据见`docs/testing/2026-10-09-large-text-preview/`。
