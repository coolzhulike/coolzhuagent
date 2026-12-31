# 局域网消息实验

关联 [#114](https://github.com/coolzhulike/coolzhuagent/issues/114)、[#121](https://github.com/coolzhulike/coolzhuagent/issues/121)、[#122](https://github.com/coolzhulike/coolzhuagent/issues/122)。界面、网络与存储的边界见 [INTERFACE.md](INTERFACE.md)。实验代码使用独立工作区和锁文件，根项目的 `cargo build` 不会隐式构建或启动 LAN 服务。

## 复现实验

从仓库根目录启动 PowerShell，准备 Python 3.11 或更高版本、Rust 1.96.0 和 Windows MSVC 构建工具。先下载公开依赖，后续可离线构建。输出目录必须不存在。不要指向个人聊天库。

```powershell
$lan = 'modules/lan-messaging'
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'target/lan-review'
cargo +1.96.0 build --release --locked --manifest-path "$lan/probes/panda/Cargo.toml"
cargo +1.96.0 build --release --locked --manifest-path "$lan/Cargo.toml" --example hub_review
cargo +1.96.0 test --locked --manifest-path "$lan/Cargo.toml" --workspace --all-targets
python "$lan/scripts/compare.py" --hub "$env:CARGO_TARGET_DIR/release/examples/hub_review.exe" --panda "$env:CARGO_TARGET_DIR/release/coolzhu-lan-panda-probe.exe" --out "tmp/lan-$([guid]::NewGuid())"
```

- `protocol` 提供同一组身份、签名、发件箱、合成负载与跨重启检查。每次创建两套新身份，不写入真实凭据。
- `probes/panda` 固定 p2panda 0.8.3。每端独立 SQLite，使用加密 Space 写入。地址簿只预置对端回环地址，禁用 mDNS，不配置公共中继。三阶段之间销毁运行时，用相同凭据重建节点。应用将收件写入本地副本并从独立连接读回完整性后，才经加密空间回传阶段确认。最后撤销 B，验证 B 不能再发布。
- `examples/hub_review.rs` 使用真实 TLS 1.3 回环连接。每端独立本地库，Hub 使用第三个库。离线阶段停监听，重开发件箱后逐页取回完整事件。收到设备持久化回执后再开库校验。仅新建的实验库对合成负载放宽频率。
- 两条路径各跑种子 13、37、71。每端在线生成 200 条，断开后各写 200 条，恢复后各再写 100 条。应用层重排 1,000 个有签名的事件，20% 重发，10% 延迟至阶段末重传。检查两端各 1,000 条原始事件、字段、作者、公钥、签名和唯一 ID 集合。应用层故障注入不模拟 IP 丢包。回环测试不证明已通过断公网或跨设备验证。
- 需要测积压补发时，在新的输出目录追加 `--batch`。P2P 每端按本机发布顺序合并至多四条本夹具消息，批内仍逐条验证、去重、落库。这个实验只适用于已经积压的短消息，实时输入不等待凑批。
- 对照脚本保留各轮失败并返回非零退出码。`results.json` 保存二进制和锁文件摘要、耗时、分位数、磁盘文件总量，以及 Windows 进程的 CPU 与峰值工作集。分阶段的传输发送、Hub 提交和应用落库含义各异，优先对比从补传开始到双方确认的总耗时。

## Android 传输对照

准备 r28c NDK，在 Rust 1.96.0 工具链中安装 `aarch64-linux-android` 与 `x86_64-linux-android` 两个目标。指定 `ANDROID_NDK_HOME` 或使用 `ANDROID_HOME/ndk/28.2.13676358`。

```powershell
python modules/lan-messaging/scripts/android_build.py
python modules/lan-messaging/scripts/android_build.py --abi x86_64 --emulator
```

第一行只构建两种 ABI。第二行只选择一个已连接的模拟器，在其测试目录中分别运行 Hub、短消息批量和逐条 P2P 探针。三轮均使用种子 37，核对原事件数与两份副本摘要。这里的客户端与服务端都在模拟器内，跨端测试另行执行。
