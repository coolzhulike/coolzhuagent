# 12 月 31 日 GitHub 优化项验证记录

[实施顺序](2026-12-31-github-issues-114-122.md)按依赖排定。以下从主线 `c0783be5` 开始，在独立工作树和临时数据库上验证。宿主为 Windows 11、i9-12900H、32 GB 内存、RTX 3070 Ti 8 GiB。Rust 1.94.1，Cargo 离线、锁定依赖，dev 和 test 配置关闭调试符号，并发构建 4 任务。仅使用合成数据。原始会话、授权内容、原始日志和模型文件均不提交。

## 1 · [#115](https://github.com/coolzhulike/coolzhuagent/issues/115) 普通动作与委派

工程门禁、[Goal 命令回执](../../modules/gui-web/packages/web-console/src/goal_verification.rs)、[DSH 审批领取](../../modules/gui-web/packages/web-console/src/dsh_web.rs)、[执行索引和取消](../../modules/gui-web/packages/web-console/src/execution_service.rs)、Fusion 协作账本和请求用量各自保留所有权。新增[宿主回执](../../modules/gui-web/packages/web-console/src/harness_trace/host.rs)在原有条件更新内随调用收尾，不增加执行、重试或授权入口。执行者和审批关联使用宿主标识，上游模型编号可复用。单条持久化附加证据上限 1 KiB，回读复核作用域、接纳目标及摘要。摘要用于发现错配和损坏，不能防御拥有数据库写权限的攻击者。

- [独立检查](../../modules/gui-web/packages/web-console/src/harness_trace/verifier.rs)只处理内建分支。写入回读字节，编辑核对原始版本再重算内容，普通文件核对上限 1 MiB。缺上下文、越界、链接或超限时不升级验收。长结果另存原文的校验不能证明原任务成功。
- PowerShell 仅使用受监督前台进程的结构化结束回执，核对命令、工作目录、时间和退出码。仅简单测试命令显示为测试命令退出码。Bash、插件或后台执行缺少该证据时保留未验证。不能由退出码推断测试数量、覆盖率或业务正确性。
- 子 Agent 按工作区、房间、目标、父运行和调用核对原执行索引。取消意图、等待中断、切换至无法核对的执行人或迟到成功均不推断已清理。已有 ACP 的进程排空与输入释放检查继续有效。没有为外部 DSH、Fusion 或远端提供商伪造终止证明。
- Rust 定向 38 通过，1 项仓库原标记忽略的官方 DSH 固定源码探针需要专用来源回执及配套运行资源。覆盖两个并发子执行、同上游编号、错归属、审批交接、重放、真实文件替换、真实 PowerShell 退出 0 和 4，以及启动后中断。界面 14 项通过。Windows 存储路径规范化差异在新增测试中复现并修复。

## 2 · [#116](https://github.com/coolzhulike/coolzhuagent/issues/116) 组件快照

[八类清单](../../modules/gui-web/packages/web-console/src/harness_components.rs)在新运行取得宿主模型快照后、第一条模型调用前记录。策略仍在原接纳事务冻结。组件清单按原领取令牌单独追加，未完成该步的运行无清单。只读比较必须同工程、房间、主会话和目标。超过 64 个目标或 256 KiB 时不发布部分清单。校验失败、旧运行、重复记录不读当前值补齐。

[接口契约](../../modules/gui-web/INTERFACE.md#运行组件清单)说明来源范围。只有记忆和历史的三个收紧参数可发布，可选择通过 `source` 把策略预览、发布和回滚绑定到已核实清单。缺证或修订过期即拒绝。未传来源的原有客户端保持兼容。脚本仅记录已加载钩子配置摘要，插件只记录已暴露工具接口，技能仅记录已启用目录元数据。清单不能授予执行权限，也不代表模型实际消耗了所有组件。

Rust 定向 68 项和界面 15 项通过，包括并发发布单一胜者、清单损坏或重复、缺技能、跨域比较、旧会话回放及回滚后保留旧清单。两轮 Web 控制台均通过离线构建。各轮用例存在交集，数字不可直接相加。

## 3 · [#117](https://github.com/coolzhulike/coolzhuagent/issues/117) 本机检索

原始 400 条合成集保持不变，原哈希基准复跑得到现有回退 7/10、向量 8/10、三种混合均 9/10，混合误选 0/9，正确放弃 3/3。新增[长会话集](../../modules/gui-web/packages/web-console/examples/memory_review/local/collection.rs)共 505 条，包括 480 条历史干扰记录和 22 个验收问题。先按工程、会话、房间、任务、来源、版本和时间过滤，再嵌入可见条目，期望编号只用于独立评分。

- 本地使用 [BGE 中文模型](https://huggingface.co/BAAI/bge-small-zh-v1.5) 的 [Xenova 量化 ONNX 文件](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/75c43b069aac4d136ba6bc1122f995fedcfd2781/onnx)，CLS 归一化 512 维，中文检索前缀只加在查询上。使用 [Qwen2.5 分词器](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/tree/7ae557604adf67be50417f59c2c2f167def9a775)计数。Python 3.14、ONNX Runtime 1.25.1 CPU 两线程、NumPy 2.4.4、tokenizers 0.22.2。工具按 SHA-256 固定文件，不下载、不加载远程代码。
- [Rust 检索器](../../modules/gui-web/packages/web-console/examples/memory_review/local.rs)复用宿主余弦索引、Top 8 和 0.25 阈值、关键词及提示回退、时间衰减、预算选择和渲染。无关联边。混合使用已有 4 条、按歧义 4/24 条、固定 24 条重排器。每题最多 4 条、正文 56 Token，关键规则优先。问题缺少证据时只返回必要规则算正确放弃。误选分母排除常驻规则，召回包含问题明确需要的规则。
- [计量脚本](../../scripts/testing/memory_local_review.py)测每题到上下文形成的时间，包括抽取式历史摘要、查询嵌入、进程通信、SQLite 可见行读取、候选、排序、预算、提示渲染和最终分词。摘要取长会话中三个最近主题，不调生成模型。Token 含摘要、记忆渲染和问题，未计模型服务商消息封装、回答生成或网络。建库和加载单列，不能把热查询延时当成首次启动时间。

两次各 12 遍，逐题选中编号、顺序与 Token 完全一致。下表为第二次实测，固定集每方案 144 次查询，长会话每方案 264 次。前三列比例、重排数和 Token 取一遍。CPU 为 Python 和 Rust 两进程全部重复累计 CPU 毫秒，RSS 是两进程工作集之和的采样峰值，可能重复计入共享页。P50 和 P95 取最近秩，单位毫秒。使用 CPU 推理，未分配 CUDA 会话。整卡起止读数 1997 / 1992 MiB，无法据此估算单进程显存。复核和加载模型 418 ms，两组分别嵌入 389、424 条可见文档及建索引 933、936 ms。

| 集合与方案 | 召回 | 误选 | 正确放弃 | 重排 | Token | P50 | P95 | CPU ms | RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 固定 · 关键词 | 7/10 | 15/22 | 0/3 | 0 | 1486 | 10.60 | 14.46 | 1688 | 157.61 |
| 固定 · 语义优先 | 8/10 | 28/36 | 0/3 | 0 | 1808 | 17.16 | 20.66 | 4891 | 157.95 |
| 固定 · 4 | 9/10 | 0/9 | 3/3 | 48 | 1121 | 16.87 | 18.73 | 4844 | 158.94 |
| 固定 · 按需 | 9/10 | 0/9 | 3/3 | 128 | 1121 | 19.10 | 25.77 | 5719 | 158.99 |
| 固定 · 24 | 9/10 | 0/9 | 3/3 | 288 | 1121 | 17.77 | 20.68 | 5016 | 159.01 |
| 长会话 · 关键词 | 10/13 | 41/50 | 0/10 | 0 | 4244 | 13.58 | 15.92 | 3953 | 159.39 |
| 长会话 · 语义优先 | 8/13 | 42/49 | 0/10 | 0 | 4540 | 20.14 | 27.92 | 10797 | 161.38 |
| 长会话 · 4 | 11/13 | 0/10 | 10/10 | 88 | 3166 | 22.04 | 29.60 | 11953 | 160.55 |
| 长会话 · 按需 | 11/13 | 0/10 | 10/10 | 328 | 3166 | 21.42 | 25.27 | 11359 | 160.68 |
| 长会话 · 24 | 11/13 | 0/10 | 10/10 | 528 | 3166 | 20.24 | 23.23 | 10500 | 160.70 |

**结论为暂缓灰度。** 关键规则均保留，无越界。固定集仍漏 Luna 的字型问题，长会话漏正文字型和快递收货地点。三种混合质量相同，重排数差异未稳定转化为端到端收益，按需与固定 24 的长会话 P95 在两次测量间交换次序。单机、合成集、非优化构建的结果不足以批准生产切换。下一次用独立同义改写集评估，保留这三个失败问题作回归。

### 检索复现

在仓库根目录放置已校验模型数据于忽略目录 `tmp/models`。按脚本中的相对路径放置 BGE 的 `onnx/model_quantized.onnx` 与 `tokenizer.json`、Qwen 的 `tokenizer.json`。普通 Rust 测试不依赖本地模型或 Python 包。

```powershell
cargo test --offline --locked -p coolzhu-web-console --example memory_review -- --test-threads=1
cargo build --offline --locked -p coolzhu-web-console --example memory_review
target/debug/examples/memory_review.exe
python -B -X utf8 scripts/testing/memory_local_review.py --models tmp/models --binary target/debug/examples/memory_review.exe --output tmp/retrieval.json --repeats 12
```
