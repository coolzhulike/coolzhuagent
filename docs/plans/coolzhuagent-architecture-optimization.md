# CoolzhuAgent 架构优化计划

这一轮先防止 Fusion 写错任务和聊天重复执行，再处理续跑、目标启动、切房与流式收尾。后续以这些回归为基础，评估执行验证、策略版本和记忆治理。

本计划合并了基于 `e6f78d08` 及当时未提交修改的架构审查，以及《CoolzhuAgent 架构改进待优化项.md》截至 2026-12-25 的 8 项候选。沿用清单编号与建议优先级。**8 项均已纳入计划，技术状态仍为待评审。** 原审查的 5 个场景只在内存 SQLite 或前端模拟环境复现，其他运行风险来自静态分析。候选设计的收益仍需本机验证。

## 本轮交付范围

本轮以既有 Fusion v34 数据结构为起点。变更按依赖排序，具体行为与测试入口见下表。原计划的阶段划分保留，表内只记录本次实现范围。

| 轮次 | 行为边界 | 验证入口 |
| --- | --- | --- |
| 1 · Fusion 工作项 | v35 将工作项主键改为任务 ID 与工作项 ID 的组合。派发、依赖和取消使用同一归属。旧库迁移保留当前仍在库的记录 | [工作项与升级](../../modules/gui-web/packages/web-console/src/fusion/work_item_tests.rs) |
| 2 · 一次发送 | v36 将作用域、提交 ID、内容摘要、轮次与运行写入持久收据。普通接纳与运行、Fusion 追问与用户消息分别同事务。浏览器断线只查询，刷新失败不重发。切房只接受当前请求的结果 | [收据事务](../../modules/gui-web/packages/web-console/src/chat_submissions/tests.rs)、[工具执行](../../modules/gui-web/packages/web-console/src/ha06_tests.rs)、[界面](../../modules/gui-web/packages/web-console/tests/chat-delivery.test.cjs) |
| 3 · 决策续跑 | 运行仍可接收时才将决策转为已投递。补偿核对决策和运行，旧运行退出不会认领未送达的答案，接纳前连接中断允许重试。迟到消息不能重建已删房间 | [投递和关闭竞争](../../modules/gui-web/packages/web-console/src/fusion/runtime.rs) |
| 4 · 目标调度 | 聊天成功结束后，只为本轮来源唯一且角色就绪的目标登记一次启动。缺失、歧义和失败保留手动处理 | [目标领取](../../modules/gui-web/packages/web-console/src/chat_goal_start/tests.rs) |
| 5 · 模型流 | 兼容混合换行，识别协议终帧并排空已解析事件。保留结束原因之后、终帧之前的用量，缺失结束证据时标记远端结果未知 | [本地 HTTP 流](../../modules/llm-adapter/packages/llm-adapter/tests/inflight_drain_integration.rs) |
| 6 · CLI 与工程 | 一次读取工程身份及可选目标。旧服务仅在上下文接口返回 404 时兼容。Git 以捕获的工程目录为准 | [CLI 网络测试](../../modules/cli/packages/command-line/src/shared_chat.rs)、[首字与请求数](../../tests/integration/chat_cli_latency.py)、[目标快照](../../modules/gui-web/packages/web-console/src/chat_context.rs) |
| 7 · 会话写入 | 无待写内容时，切房仅更新选择字段，检查写者版本、配置日志、旧选择和目标存在性。其余保存沿用完整事务 | [切房与回滚](../../modules/gui-web/packages/web-console/src/session_room_selection.rs) |
| 8 · 记忆与读缓存 | 记忆替代、巩固和正文同事务。改回旧规则时只恢复指定实体。向量整批提交，冷读遇到并发更新不回填旧快照 | [索引失败注入](../../modules/gui-web/packages/web-console/src/memory_index_store/tests.rs)、[普通进程验证](../../modules/gui-web/packages/web-console/examples/session_cache_baseline.rs) |
| 9 · 回放与 CI | HTTP、SSE 和查询接口共用一次工具执行。持续运行核心包、适配器、CLI、前端、Web 和 Tauri 测试 | [受控回放](../../tests/integration/s0_controlled_replay.py)、[工作流](../../.github/workflows/s0-baseline.yml) |
| 10 · 工程边界 | 删除房间和诊断共用一个事务。WebSearch 按请求捕获目标工程配置，执行与超时预算使用同一份配置，审批和 ACP 路径也复用该逻辑 | [工具配置与回环服务](../../modules/tooling/packages/tool-registry/src/lib.rs)、[运行预算](../../modules/gui-web/packages/web-console/src/runtime_tool_supervision.rs) |

### 分轮验证

测试分组有重叠，表内通过数按每次运行独立记录。Windows 本机使用锁文件和离线依赖，Web、核心运行时、适配器和 CLI 测试使用单线程。按仓库默认配置忽略的真实模型、外部资源与子进程探针不计入通过数。数据只覆盖隔离目录与回环服务，未使用真实模型和用户会话库。

| 轮次 | 本地验证结果 | 重点 |
| --- | --- | --- |
| 1 | Fusion 41 项、升级及线程预算 12 项通过 | 新增的 4 个隔离用例在修改前全部失败。验证升级重开、重复编号、任务间的派发、验收、取消与恢复 |
| 2 | Web 200 项、前端 74 项、核心运行时 394 项通过 | 四个并发写者共用一次执行。接纳失败同步撤销运行与收据。前端清理、断流和刷新都不会补发 |
| 3 | Fusion 47 项通过 | 在入队前关闭、等待时断线、绑定后启动失败、迟到消息与同一答案重试 |
| 4 | Web 215 项通过 | 用真实接纳与角色协商数据验证一次领取和一次启动登记。未运行目标的模型步骤 |
| 5 | 适配器 159 项通过 | 修改前 3 条回环用例失败。覆盖保持连接的终帧、混合换行、跨字节拆包、迟到用量和缺失结束标记 |
| 6 | CLI 121 项、Web 12 项通过 | 回环 HTTP 请求数、旧服务兼容、工程切换、断线核对、独立临时 Git 仓库 |
| 7 | Web 29 项通过，另单跑 1 项计时对照 | 数据库触发器拒绝完整保存或写入，验证回退、重开、写者失效和配置恢复中断 |
| 8 | Web 105 项通过，普通进程另测三组缓存 | 注入向量和替代写入故障。先复现规则从中文改为英语再改回中文仍命中英语，修复后验证两个实体的同文规则分别生效 |
| 9 | 6 个正例、3 个拒绝用例及根目录 10 项测试通过 | 实际重启 Web 服务后用原 ID 查询并跨通道重试，收据一致，模型调用、消息和运行均无新增 |
| 10 | Web 38 项、工具注册表全部 58 项通过 | 同名房间跨工程隔离，删除中途写入失败回滚。读取搜索配置后改写文件，原请求的端点和预算保持一致 |

完整 Web 测试中，1,728 项通过，9 项默认忽略。切房计时在独立进程单跑通过。前端 74 项和独立 Tauri 工程 78 项通过。工具注册表曾在 Windows 持续集成中遇到 Python 正常执行超过 500 毫秒的问题。现先设置 Python 环境，正常输出用例校验未中断、退出码和精确正文，超时用例继续使用 1 秒预算并检查进程回收。

### 本机对照

**CLI 首字**　同一回环 HTTP 桩在接纳后立即返回固定的中文正文。每版每组预热 10 次，正式运行 100 次，交替使用先旧后新和先新后旧的顺序。统计从启动进程到标准输出收到首个汉字的耗时。旧版每轮 3 个 GET，新版 1 个 GET，两者均只有 1 个 POST。耗时包括进程启动和本地网络，不包括真实模型推理。

| 组别 | 原 P50 / P95（毫秒） | 新 P50 / P95（毫秒） |
| --- | --- | --- |
| 1 | 20.34 / 40.62 | 18.12 / 32.47 |
| 2 | 25.40 / 39.15 | 21.80 / 28.03 |
| 3 | 21.95 / 32.18 | 19.06 / 25.45 |

**切房**　同一进程内用两个临时房间交替切换，按完整保存、仅更新选择、仅更新选择、完整保存的顺序循环。每条路径预热 10 次，正式计时 100 次。锁持有时间 P50 从 13.10 降至 7.35 毫秒，P95 从 32.44 降至 15.76 毫秒。两种路径的锁等待时间 P50 均为 1.1 微秒，P95 均为 1.3 微秒。这是单写者的测量，不能推断高并发下的排队时间。

HTTP 对照使用同一受控模型、两个临时房间和同一脚本，每次预热 10 次后交替切房 100 次。第 1 轮和第 7 轮构建的首次测量 P95 分别为 32.46 和 25.18 毫秒。完成第 10 轮后，用保留的第 1 轮二进制和新构建按新、旧、旧、新的顺序再次对照，各次切房均未增加模型调用。

| 顺序 | 第 1 轮 P50 / P95（毫秒） | 第 10 轮 P50 / P95（毫秒） |
| --- | --- | --- |
| 先新后旧 | 14.81 / 27.07 | 13.89 / 25.64 |
| 先旧后新 | 6.19 / 26.52 | 3.31 / 23.99 |

两组端到端 P95 均下降，幅度小于最初单次测量。不同批次的延迟波动较大，配对结果只描述本机条件。两次构建之间还包含其他变更，比较锁内两条路径更适合判断缩小事务本身的影响。

**房间历史缓存**　在普通进程中读取 SQLite 合成记录，每种规模冷、热各 100 次。每组冷读查询 100 次，热读查询 0 次。重启子进程后均从磁盘读回了更新后的消息、向量与替代状态。堆容量估算只包含一份返回向量和其中字符串的预留空间，未计入分配器、索引或进程其他内存。

| 消息数 | 冷读 P50 / P95（微秒） | 热读 P50 / P95（微秒） | 单份返回值堆容量（字节） |
| --- | --- | --- | --- |
| 100 | 1,016 / 1,303 | 15 / 17 | 18,469 |
| 1,000 | 3,399 / 3,802 | 148 / 164 | 186,769 |
| 5,000 | 13,708 / 16,228 | 649 / 824 | 938,769 |

**桌面行为基线**　已有的 [CU03 语料检查](../../modules/gui-web/packages/web-console/src/computer_use_eval_corpus.rs)与[评分器反例](../../modules/gui-web/packages/web-console/src/computer_use_eval_scorer.rs)共 19 项通过，覆盖选错控件、未知结果下的危险重放、重复安全退出和证据不足。这里记录的是离线规则测试，不能推导出实际桌面任务的成功率。

### 复测入口

在仓库根目录运行。下面使用 Cargo 默认输出目录，设置 `CARGO_TARGET_DIR` 时替换相应的路径。计时不设固定性能阈值，持续集成检查请求数、状态和读写一致性。

```powershell
cargo test --locked -p coolzhu-web-console --bin coolzhu-web-console -- --test-threads=1
cargo test --locked -p coolzhu-web-console --bin coolzhu-web-console compare_room_switch_lock_time -- --ignored --nocapture --test-threads=1
cargo run --locked -p coolzhu-web-console --example session_cache_baseline
cargo build --locked -p coolzhu-web-console -p coolzhu-command-line
python -X utf8 tests/integration/s0_controlled_replay.py --web-binary target/debug/coolzhu-web-console.exe --output-dir tmp/architecture-replay --all
python -X utf8 tests/integration/s0_controlled_replay.py --web-binary target/debug/coolzhu-web-console.exe --output-dir tmp/architecture-switch --case BASE-STREAM-TOOL-PAIR --measure-room-switches
python -X utf8 tests/integration/chat_cli_latency.py --after target/debug/coolzhu-cli.exe --warmup 10 --samples 100
```

复现 CLI 双版本对照时，将第 6 轮之前单独编译的 CLI 保存为 `tmp/cli-before.exe`，在最后一条命令加上 `--before tmp/cli-before.exe`。其余包、前端和桌面壳的命令见 [CI 工作流](../../.github/workflows/s0-baseline.yml)。

### 升级和回退

- 在停止写入后备份旧库。首次打开按 v34、v35、v36 顺序升级。历史版本已经覆盖丢失的工作项只能从旧备份找回。回退到旧二进制时应恢复相匹配的数据库备份，保留新库以便核对升级后的增量。
- 客户端每次独立发送创建新 ID，查询原请求时保持工程、会话、房间和目标顺序。相同 ID 与不同内容返回 409。原运行清理后收据仍阻止重放，返回 `commit_pending`。没有提交 ID 的旧客户端沿用原有时间窗。跨外部服务的副作用仍需各工具提供自己的幂等保障。
- 自动启动的领取记录先于后台循环持久化。领取后进程异常退出时，先核查运行与目标状态，再从目标页手动处理。刷新和重连不启动任务。
- 缓存基线使用本机临时 SQLite 库和合成记录。冷读指应用缓存未命中，操作系统文件缓存可能仍热。耗时包含连接建立、SQL 读取和数据复制，不能替代真实工作集的切房、检索质量、Token 或模型资源测量。

## 一、六阶段交付顺序

| 阶段 | 既有改造与新增候选 | 进入下一步的依据 |
| --- | --- | --- |
| 1 · 正确性与基线 | 优先隔离 Fusion 工作项、停止完成后的聊天重发。再修复续跑投递失败、跨房间 Goal 启动和迟到响应覆盖。冻结评测任务、输入、模型、工具配置、存储介质与统计方法 | 下节 5 条行为断言进入回归。保存模拟桌面操作、可重复代码任务和长会话更新的基线结果 |
| 2 · 统一执行与事实来源 | 统一提交收据、工作区上下文、运行归属、取消与恢复。并行评审 CZ-A01 轨迹验证、CZ-A02 策略版本、CZ-M01 记忆来源 | 能按同一运行 ID 找到请求、证据、结果和配置版本。可恢复上一版策略，可解释当前生效的规则 |
| 3 · 后端拆分 | 从 `main.rs` 拆出聊天服务、Fusion 与 Goal 状态转换、SQLite 存储接口。以 CZ-A01、CZ-A02 为基础评审 CZ-A03 经验库 | 业务测试可替换时钟、模型和存储。一次任务使用的事实与跨任务策略经验分开查询、分别失效 |
| 4 · 前端拆分 | 从 `app.js` 分离网络请求、按工程和房间管理的状态、渲染。由服务端决定自动调度。前端展示验证结果、版本和记忆来源 | 重连、刷新、切房没有隐式写入。视图能区分运行成功、结果未验证和证据不足 |
| 5 · 性能与记忆试验 | 缩小会话锁内的同步事务，修正模型流收尾，减少 CLI 串行查询。先测现有缓存，再分别评估 CZ-M02 检索与 CZ-M03 热记忆 | 交付同条件质量、耗时、Token 与资源对照。仅在有独立收益且无正确性退化时采纳各项优化 |
| 6 · 回归与隔离试验 | 从阶段 1 起持续加入行为测试。本阶段扩展 CI 到受影响的核心包、适配器、CLI 与 Tauri。评审 CZ-A04 隔离候选试验，随后评审 CZ-A05 自适应预算 | 用独立任务复核增益与总成本，记录失败和回滚。未通过评审的候选保持关闭，其他修复可独立交付 |

## 二、先固定五条回归断言

| 顺序 | 入口与改动 | 最小验收场景 |
| --- | --- | --- |
| P0 · 工作项 | [Fusion 存储](../../modules/gui-web/packages/web-console/src/fusion/store.rs)按任务限定编号。派发、依赖、交接、验收与迁移沿用相同标识 | 两个任务分别使用 `wi-1` 或相同显式 ID，重开数据库后各自的标题、验收条件、状态完整 |
| P0 · 消息 | [发送与刷新](../../modules/gui-web/packages/web-console/src/chat_delivery.js)分开处理。接入[提交去重契约](../../modules/core-runtime/packages/core-runtime/src/submission_dedup.rs)，原收据与运行记录同事务登记 | SSE 完成后记忆刷新失败只发一次消息。跨 30 秒或重启后重试同一提交仍返回原收据，工具执行一次 |
| P1 · 决策 | [Fusion 投递](../../modules/gui-web/packages/web-console/src/fusion/decision_delivery.rs)区分绑定待投递与运行中。按决策和运行核对补偿结果 | 绑定后关闭旧运行，投递失败可用原答案重试。旧运行收尾不能把未送达的决策标成完成 |
| P1 · 目标 | [服务端启动登记](../../modules/gui-web/packages/web-console/src/chat_goal_start.rs)同时核对工程、房间、消息、原运行与角色协商结果 | B 房间普通聊天不启动 A 的目标。刷新、重连、双页面只执行一次已登记的启动 |
| P2 · 视图 | [成员与交接](../../modules/gui-web/packages/web-console/src/app.js)、[任务列表](../../modules/gui-web/packages/web-console/src/app.js)统一校验工程版本、房间 ID 和请求序号 | 覆盖 A→B 和 A→B→A，旧请求无论成功或失败都不会覆盖新视图 |

同一轮回归还应核查迟到的 Fusion 回复不会重建已删房间。切换工程时，数据库、Git 目录、工具配置与超时预算均取自同一上下文。性能基线分别记录会话锁等待与持有时间、切房 P95、CLI 每轮请求数和首字延迟。模型流覆盖最终帧后连接仍开、用量迟到、缺少终帧断流三种情况。

## 三、八项候选及依赖

P0 表示候选中的优先基础能力，P1 表示依赖基础能力的试验。研究项的 P0 不改变第一阶段两个缺陷的修复顺序。既有 [Harness 对齐计划](harness-alignment/PLAN.md) 继续使用原工作包和验收记录。下表只列需要评审的增量。

### T01 · Harness²

| ID | 优先级 | 状态 | 依赖与拟补能力 | 验收重点 |
| --- | --- | --- | --- | --- |
| CZ-A01 | P0 | 待评审 | 依赖阶段 1 的固定案例。复用[操作证据](../../modules/core-runtime/packages/core-runtime/src/action_evidence.rs)与[评分器](../../modules/gui-web/packages/web-console/src/computer_use_eval_scorer.rs)，关联实际工具调用、脱敏输入输出摘要、前后状态、耗时、失败类型和预期结果 | [受控回放](../../tests/integration/s0_controlled_replay.py)能区分误点、页面过期、未验证。只有工具回执时，任务结果保持未验证 |
| CZ-A02 | P0 | 待评审 | 依赖阶段 1 的固定配置。复用[原子发布](../../modules/gui-web/packages/web-console/src/config_publication.rs)和[恢复日志](../../modules/gui-web/packages/web-console/src/session_config_journal.rs)，为可变策略建立组件清单、版本快照、差异、校验和回滚 | 注入加载失败、校验失败与重启，均可恢复基线。宿主独立控制权限、审批、取消和资源上限，候选无权修改 |
| CZ-A03 | P0 | 待评审 | 依赖 CZ-A01、CZ-A02。按问题、原因、改进步骤、证据引用、适用范围、版本、失效条件登记经验。与用户事实分开存储 | 未见任务只召回相关经验。旧版或冲突经验可追踪且不会静默生效。每条建议可回看原始验证结果 |
| CZ-A04 | P1 | 待评审 | 依赖 CZ-A01 至 CZ-A03、隔离回放和独立评测集。固定模型与起始配置，比较基线、仅复用经验、单轮改进，分别试验通用与领域候选 | 比较多组未参与生成的任务、轨迹、产物和回归结果。真实外部副作用只用模拟替身。保留失败样本，经人工审核再发布，可回滚 |
| CZ-A05 | P1 | 待评审 | 依赖 CZ-A01 的失败证据与 CZ-A04 的成本基线。复用[根执行预算](../../modules/gui-web/packages/web-console/src/root_execution_budget.rs)，按难度和失败类型决定是否增加尝试，限制深度、次数、时间、Token 与费用 | 对照固定预算统计成功率、总 Token、总耗时和成本，计入生成、编辑、验证与失败尝试。简单任务不额外递归，重试不重置根预算，取消立即停止新尝试 |

CZ-A02 的候选范围包括系统提示、行为规则、记忆策略、工具指导、Skills、子 Agent、脚本和插件。每次试验记录实际变更的组件，独立从共同基线开始，禁止自动继承上一任务的全部修改。

### T02 · MemKernel

| ID | 优先级 | 状态 | 依赖与拟补能力 | 验收重点 |
| --- | --- | --- | --- | --- |
| CZ-M01 | P0 | 待评审 | 依赖长会话基线。复用 [MemoryBeadView](../../modules/core-runtime/packages/core-runtime/src/memory.rs) 和[替代记录](../../modules/gui-web/packages/web-console/src/memory_index_store.rs)。区分用户规则、工具证据和助手推断，记录来源、对象、版本、冲突、撤销、生效时间、接收时间、作用域 | 旧消息重放不覆盖新规则。单次例外到期恢复长期规则，未来变更按时生效，撤销后不复活旧版本。按工程、栏目和单次或长期范围解析，关键字面值可溯源。工具输出不能提升权限。证据不足返回未知，用户期望与实际状态不符时报告差异 |
| CZ-M02 | P1 | 待评审 | 依赖 CZ-M01 和现有检索基线。以[上下文记忆选择](../../modules/gui-web/packages/web-console/src/main.rs)为对照，试验关键词、向量、实体混合召回及按需重排，按相关性、多样性和 Token 预算选择 | 覆盖事实更新、跨会话问答、项目规则和代码历史。低置信度允许不注入。比较召回率、错误记忆率、输入 Token、检索与端到端 P50/P95 |
| CZ-M03 | P1 | 待评审 | 依赖 CZ-M01、现有缓存验证和 CZ-M02 的统一评测集。保留长期原文与关键规则，试验定长工作缓存。比较单位字节信息价值、唯一性、新鲜度及来源可信度对淘汰的影响 | 对比 128 KB 和更大容量。占用有界，低频关键规则仍可用，淘汰记录可审计，重启可从持久层恢复。分别报告缓存、进程内存和模型资源 |

## 四、实验设计与采纳依据

1. **先确认现有缓存。** [session_snapshots.rs](../../modules/gui-web/packages/web-console/src/session_snapshots.rs) 中的房间历史、向量、已替代标记三类缓存，在 `cfg(test)` 下读取均返回未命中。用非测试构建的本地进程、隔离临时 SQLite 库和合成数据观察真实命中。核对冷读、热读、提交后的更新或失效、跨库、房间、会话与嵌入模型隔离、重启回源。在同一介质下比较结果一致性、延迟和堆内存随规模的变化。
2. **分开比较召回与缓存。** 在同一语料、任务和模型下比较无记忆、现有 SQLite 方案、普通 RAG、候选检索。固定检索方案后单独改变缓存容量和淘汰策略。总成本计入摘要写入、重排、后台整理和持久化，保留可关闭试验并回到现有方案的路径。
3. **记录目标硬件开销。** 按清单的 8 GB 显存、32 GB 内存目标，优先测 CPU AVX2 或轻量检索。固定嵌入与重排模型版本和量化，比较少量候选、按需重排、完整 24 候选。记录与主模型并行时的内存、显存峰值和端到端延迟。完整重排先留在对照实验中。
4. **按证据决定采纳。** 每次记录提交版本、配置快照、用例集、实际运行次数、失败案例、指标差异、回退结果与审核结论。预先约定质量和延迟要求。出现跨作用域污染、重复外部副作用或权限扩张时停止候选并回退。只有实际验证过的条目才更新为已验证。

**资料出处**　沿用用户清单 T01 的 [Harness² 项目](https://github.com/google-research/harness2) 与[论文](https://arxiv.org/html/2610.14224)，以及 T02 的 [MemKernel](https://github.com/flufy3d/MemKernel)、[v1.2.1 版本材料](https://github.com/flufy3d/MemKernel/releases/tag/v1.2.1) 和 [LongMemEval](https://arxiv.org/html/2410.10813)。外部结果只用于提出假设。本次未引入外部模型、自动策略发布或热记忆替换。
