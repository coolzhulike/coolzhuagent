# Fusion 状态正确性（F01／F02／F03）实施与验收记录

- 基线：`main@10cd64f6e89693767246853fc831d6801f98d922`（2026-12-01 核对）
- 实施分支：当前工作树（`devin/latency-quick-wins-20261102` 之上，未提交）
- 实施日期：2026-12-02
- 会话库 schema：v32 → **v33**（新增恢复通知表与决策续跑表）

## 1. 结论

| 编号 | 内容 | 实现 | 自动化验证 | 结论 |
| - | - | - | - | - |
| F01 | 同一房间连续消息只由一个 Fusion 编排器接管 | 已完成 | 注册表并发/取消/迟到收尾 3 个用例 | 通过（HTTP 全链路验收待补） |
| F02 | 恢复只处理失去所有者的工作 | 已完成 | 失效 run vs 活动 run、两次重启、通知只投一次 | 通过（真实进程崩溃待补） |
| F03 | 回答决策后可以可靠续跑 | 已完成 | 同事务写入、同答案去重、异答案冲突、停用团队、取消竞争、续跑领取/重试 | 通过（HTTP 双击/并发待补） |
| F06 | 主持收到用户提交的附件 | 部分完成 | — | 仅"冻结输入进入首轮/追问"子项完成 |
| F04、F05、F07、F08 | Goal 核验/状态统一、角色历史隔离、源码包 | 未实施 | — | 待执行 |
| C02 | 移除空脚本并归档临时跑分脚本 | 部分完成 | 引用检索 | `run-b07.ps1` 已删除；`run-case.ps1`／`run-pairs.ps1` 待归档 |
| P01–P05、D01–D04、C01、C03、C04、CI01–CI03 | 性能、文档、清理、CI | 未实施 | — | 待执行 |

## 2. 实现要点

### F01 单一编排器归属（`fusion/runtime.rs`）

- 新增**运行槽**（`FusionRunSlot`）：归属键 = `工作区 | 房间 | 团队`，槽内持有事件队列与取消句柄，
  状态机 `Reserved → Live → Closing → Closed`。
- `acquire_run_slot` 在**创建 run 记录与安装取消句柄之前**完成"接管／加入"的原子判定：
  - 可加入（`Live`，或 `Reserved` 且未超 120s 预留时限、未取消）→ 只入队一次，返回其真实 run／turn；
  - 否则移除旧槽并登记新所有权，绝不把消息投进已收尾的槽。
- 追问路径不再创建 run 记录：`FusionAdmission::Joined` 直接回执活动运行的 `run_id`／`turn_id`，
  用户消息仍只落库一次；请求去重指纹在加入时立即释放。
- 所有清理都校验所有者：`owns_run_slot` 在轮次边界检查归属，`release_run_slot` 仅在登记表仍指向自己时移除。
- 编排器退出改为 `begin_close()`（拒绝新加入并取走迟到事件）→ 非空则 `reopen()` 继续 → `finish_close()`；
  退出时只取消**本 run** 拥有的交接（`fusion_briefs_cancel(..., Some(run_id))`）。
- 取消接口按活动运行的真实 `run_id` 收敛，不再按房间全量取消。
- 接纳失败（建 run 失败、归属丢失等）会把已创建的 run/回合按失败收尾并释放所有权，
  不留 "accepted 但永不启动" 的记录。

### F02 按失效 run 收敛（`fusion/store.rs`、`fusion/runtime.rs`）

- 删除每轮编排开头的**全库清扫**（原 `fusion_briefs_sweep_interrupted` / `fusion_work_items_sweep_running`）。
- 新增 `fusion_recovery_sweep(active_run_ids)`：单个 `Immediate` 事务内
  1. 只把 `status='running'` 且 `run_id` 不属于活动 run 的 brief 标为 `interrupted`；
  2. 其关联工作项 `running → pending`（同样只处理失效 run）；
  3. 按 `(房间, 团队, 失效 run)` 写入一条 `fusion_recovery_notices` 记录（`INSERT OR IGNORE`，可追溯 `failed_run_id`）。
- 编排开始时读取本房间本团队的 `pending` 通知，作为主持事件投递一次；主持轮次成功后 `CAS pending → delivered`，
  重复启动不会重复通知。
- 正常退出按 run 身份收尾，活动运行拥有的同房间工作不受影响。

### F03 决策续跑（`fusion/store.rs`、`fusion/runtime.rs`）

- 新增 `fusion_decision_submit_answer`：在**一个事务内**校验任务状态、团队启用、答案后写入
  `fusion_decisions(status='answered')` 与 `fusion_decision_resumes(state='pending')`。
  - 已答且答案相同 → `AlreadyAnswered{same:true, retryable}`；
  - 已答但答案不同 → 冲突（409）；
  - 任务已取消/失败/完成 → `TaskNotResumable`，**答案不落库**；
  - 团队停用/删除 → `TeamUnavailable`，**答案不落库**，启用后可重试。
- 提交前另校验工作区：任务 `workspace_id` 与当前工程不一致时拒绝。
- 提交后宿主 `claim`（`pending|failed → claimed`）再走 `admit → start → spawn`；
  成功绑定真实 run 后才 `awaiting_user|planning|executing → executing`（条件转移）。
- 接纳或启动失败时把续跑记录置 `failed` 并写入原因、在房间发一条可操作的状态消息；
  用户用同一答案重试即可重新领取（不重复写"已收到你的决定"卡片，避免重复可见消息）。

## 3. 验证证据

执行环境：Windows，`cargo 1.94.1`，`rustc 1.94.1`，workspace 根 `D:\coolzhuagent`。

```powershell
cargo check -p coolzhu-web-console
# Finished `dev` profile ... ；0 error（fusion/* 无新增 warning）

cargo build -p coolzhu-web-console
# Finished `dev` profile [unoptimized + debuginfo] target(s) in 16m 46s；exit 0

cargo test -p coolzhu-web-console --bin coolzhu-web-console -- --test-threads=1 fusion
# test result: ok. 21 passed; 0 failed; 0 ignored（含新增 8 个用例）

cargo test -p coolzhu-web-console --bin coolzhu-web-console -- --test-threads=1 schema
# test result: ok. 21 passed; 0 failed（含 schema_upgrade 与 session_schema 阶梯用例）

cargo test --test module_linkage_smoke --test s0_fixture_contract
# module_linkage_smoke: ok. 8 passed; s0_fixture_contract: ok. 2 passed
```

新增/改写的自动化用例：

| 用例 | 覆盖 |
| - | - |
| `fusion::runtime::slot_tests::concurrent_first_send_elects_single_owner` | 8 线程同键首发只产生 1 个所有者，其余各入队 1 次；收尾后可接管 |
| `fusion::runtime::slot_tests::join_after_cancel_creates_new_owner` | 活动运行接管追问；取消后不再加入，新请求接管 |
| `fusion::runtime::slot_tests::stale_release_does_not_drop_new_owner` | 旧 run 迟到收尾不移除新 run 的所有权 |
| `fusion::store::tests::fusion_recovery_sweep_leaves_active_run_work_untouched` | A 房间失效 run 收敛、B 房间活动 run 不变；通知可追溯且只投递一次 |
| `fusion::store::tests::fusion_brief_lifecycle_and_qa_path` | 两次启动只处理一次、只产生一条通知 |
| `fusion::store::tests::fusion_briefs_cancel_is_scoped_to_owner_run` | 旧 run 退出不取消新 run 排队中的交接 |
| `fusion::store::tests::fusion_decision_submit_writes_answer_and_resume_atomically` | 答案+续跑同事务；同答案回执；异答案冲突；取消任务不落库 |
| `fusion::store::tests::fusion_decision_submit_rejects_disabled_team_without_writing` | 停用团队拒绝且答案/续跑都不落库 |
| `fusion::store::tests::fusion_decision_resume_has_single_claimer_and_retry_path` | 单领取者、绑定 run 前后序、失败可重试 |

## 4. 未完成与待实测

- **F01 全链路验收**：需在可暂停的模型替身上混合普通/流式接口发 10 条追问，核对数据库只有 1 个活动编排 run、
  每条追问落库一次、主持按接受顺序各消费一次。当前仅有注册表级与 store 级证据。
- **F02 进程崩溃演练**：需要真实重启两次并核对恢复通知数量；当前用 store 级"两次清扫"等价覆盖。
- **F03 HTTP 并发**：双击、两个不同答案并发、进程在提交后/领取后中断，需在带真实路由的进程内验证。
- **F04／F05**：Goal 完成核验与统一状态转换尚未实施（`main.rs` 中 Goal 机制体量大，需独立 PR）。
- **F06 余项**：角色模型请求的图片输入、非支持模态的接纳前说明未做；本次只让首轮与追问使用**已冻结**的
  本轮输入（附件正文随之到达主持）。
- **F07、F08、P01–P05、D01–D04、C01、C03、C04、CI01–CI03**：未开始（各自独立 PR；CI 项还需仓库管理员配置必需检查）。
- **C02 余项**：`run-case.ps1`／`run-pairs.ps1` 仍留在仓库根；引用检索只命中 `tmp/`、`docs/plans/harness-alignment/evidence/HA-11/`
  下的历史副本，无活动调用，但"参数化后放入基准目录"与归档记录未做。

## 5. 风险与回退

- Schema 升到 v33：升级路径由既有 `schema_upgrade::run` 负责（写锁内备份 → 阶梯 → 完整性检查）；
  v33 只新增两张表，不改既有列。回退到 v32 二进制前须使用升级前数据库副本（旧版本遇到超前 schema 会拒开）。
- 归属登记表是进程内状态：多实例共用同一 SQLite 时，跨进程仍以 `runtime_runs` + brief `run_id` 为准；
  本次未引入跨进程锁。
- 回退方式：单文件回退 `fusion/runtime.rs`、`fusion/store.rs`、`fusion/mod.rs`、`fusion/team_tools.rs`
  与 `main.rs`（schema 常量与阶梯调用）；同时把 `SESSION_SCHEMA_VERSION` 降回 32 需保留 v33 表以免再次升级丢失。
