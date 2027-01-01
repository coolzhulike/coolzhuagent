# 局域网消息与文字任务

关联 [#114](https://github.com/coolzhulike/coolzhuagent/issues/114)、[#121](https://github.com/coolzhulike/coolzhuagent/issues/121)、[#122](https://github.com/coolzhulike/coolzhuagent/issues/122)。界面、网络与存储的边界见 [INTERFACE.md](INTERFACE.md)。本模块使用独立工作区和锁文件。根项目的 `cargo build` 不会构建或启动 LAN 服务。

当前提供 Windows 与 Android 的文字私聊、群聊、显式 AI 回复和受限委派。先阅读[传输对照结果](../../docs/work-logs/2026-12-31-lan-messaging.md)和[断公网真机验收表](DEVICE-CHECKLIST.md)。本机和模拟器已跑通的路径使用**主动信任的 Hub**。Hub 可读取消息和任务，客户端与 Hub 使用固定证书的 TLS。聊天库含明文。请使用独立测试身份和受保护的本地目录。

p2panda 只作为隔离对照，不接管聊天。附件、加密离线信箱、备份迁移和自动语义主答未启用。本模块没有微信切换、工具调用或远程控制入口。

使用客户端可直接跳到 [Windows 使用](#windows-使用) 和 [Android 客户端](#android-客户端)。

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

第一行只构建两种 ABI。第二行选择专用模拟器 `emulator-5572`，可用 `--serial` 指定其他模拟器，在其测试目录中分别运行 Hub、短消息批量和逐条 P2P 探针。三轮均使用种子 37，核对原事件数与两份副本摘要。这里的客户端与服务端都在模拟器内，跨端测试另行执行。

## Windows 使用

```powershell
$lan = 'modules/lan-messaging'
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'target/lan-review'
cargo +1.96.0 build --release --locked --manifest-path "$lan/Cargo.toml" --bin coolzhu-lan
$exe = "$env:CARGO_TARGET_DIR/release/coolzhu-lan.exe"
& $exe
```

1. 首台 Windows 选择“创建 Hub”。默认 `127.0.0.1:0` 只在本机试用。跨设备时填本机已经分配的私网 IPv4 和空闲端口，例如 `192.168.1.20:7348`。应用不会修改防火墙、开放旧管理界面或停用微信。使用者须主动信任该 Hub，它可以读取聊天内容。仅使用可信私网和受保护的本机磁盘。
2. 管理端在“设备”页发出一次性配对码。另一台设备选择“加入已有 Hub”，手工粘贴或通过手机扫码，核对地址和证书指纹后申请。管理员在“设备”页核对申请方的完整设备指纹后批准。配对码限用一次，5 分钟有效，重新申请时使用同一 Hub 的新邀请。
3. 在“联系人”发起私聊，或在“消息”创建群聊。点击成员核对设备指纹。搜索只查本机已同步内容，编辑和撤回以新事件记录。默认不分享已读，开启分享后会同步本机已读进度。
4. 主机不在线时可读本地历史，普通消息留在发件箱。重新连接后自动补传，成员变化导致的拒绝需要人工核对，旧内容不会自动改投。退出窗口后若进程仍在运行，可从“设备”选择“退出本机服务”或在启动终端按 Ctrl+C。下次启动使用同一目录。

默认目录为 `%LOCALAPPDATA%\CoolzhuAgent\LAN`。可传 `--data` 指定其他本机目录，例如第二个测试端用 `--data .\tmp\lan-second`。不同设备不能共用数据库。DPAPI 封存私钥、设备凭据和证书私钥。消息、搜索和草稿保存在本机 SQLite 明文库中。请勿将设备目录同步到共享盘。丢失设备时在管理端撤销，不能保证远端已有副本被清除。

面板是独立的回环页面。内置浏览器端不加载外部资源。自动化测试才使用 `--print-url` 取得一次性的本机入口，该链接包含本进程访问凭据，不能分享。回归脚本使用 Node 24、`playwright-core@1.57.0` 和 Chromium。见下方[自动化验证](#自动化验证)。

## Android 客户端

使用 JDK 17、Gradle 8.14.5、Android SDK 36、Build Tools 36.0.0、NDK r28c 及前述两个 Rust 目标。APK 包含 x86_64 和 arm64-v8a 两种原生库。最低 API 26，当前以 API 36 为目标。切换架构或执行 Gradle `clean` 后先重建两个原生库。

```powershell
$lan = 'modules/lan-messaging'
python "$lan/scripts/android_build.py" --app
gradle -p "$lan/android" testDebugUnitTest lintDebug assembleDebug
$apk = "$lan/android/build/outputs/apk/debug/CoolzhuLan-debug.apk"
& "$env:ANDROID_HOME/build-tools/36.0.0/apksigner.bat" verify $apk
& "$env:ANDROID_HOME/build-tools/36.0.0/zipalign.exe" -c -P 16 4 $apk
```

1. 在 Windows 管理端生成邀请，手机打开「允许局域网连接」。扫码或手工输入一次性配对码。相机授权被拒后可继续手工输入。
2. 对照服务器和手机显示的完整证书指纹，确认信任后发送申请。管理端核对手机设备指纹并批准，然后选择房间和成员。若邀请已过期，用同一主机重新发码。不要把配对码发到工单或截图。
3. 在「消息」查看本机副本，从「联系人」发起私聊或建群。在「我」关闭局域网访问可暂停同步。应用退到后台不保持监听，回到前台后补传。设备身份由 Android Keystore 保护。应用私有目录含明文历史、草稿和待发消息。卸载或清除数据可能永久丢失未发内容与设备身份。
4. 在「我」主动开启新消息通知。仅在前台同步到新增未读时合并提醒。提醒不含发件人、房间或正文，不能从通知批准任务。静音房间仍然收取和显示未读。进入后台不保持连接，不使用云推送。设备换机需重新配对。
5. 如果连不上，请先核对地址、权限、证书和同网段可达性。路由器的访客 Wi-Fi 隔离、跨 VLAN 和主机防火墙都可能阻断连接。不会自动穿透公网或回退到微信。

## 从普通聊天到 AI 委派

1. 在另一台 Windows 或独立的 `--data` 目录启动第二个进程，按配对流程申请一个全新的专用身份。管理员核对设备指纹时选择「登记为专用 AI」，设置工作区代号。需要文字委派时另外勾选允许申请。普通真人身份不能直接切换为 AI。
2. 先在执行机准备可信的本机文本模型服务，再在专用身份的「任务」页选择「启动本机 AI」。核对工作区和世代，填写本机端口与模型 ID。仅支持 `127.0.0.1` 的 `/v1/chat/completions` 流式文本接口，不附带认证头。服务本身怎样保存或转发文字由操作者核实。应用不提供模型权重。
3. 真人会话可从「联系人」发起 AI 私聊。群聊里选择「指定回答」和具体成员。普通讨论、正文里的 @、公告、历史补传及 AI 回复不会触发模型。引用追问只允许带一条同版本、未改动且双方可见的原文片段。群主在「设置回复策略」开放群询问后，最多选择三名回答者。选择汇总时首位还可追加一次汇总。
4. 需要委派时，专用执行端须开启接受文字任务，房主在 AI 成员详情中选择「管理委派权限」，按申请人授予权限。Windows 和手机都可以选择「委派任务」，填写目标、交付物，复核工作区、接收者和预算。仅任务相关方与可信 Hub 可见，群历史不显示任务正文。
5. 每台执行机分别在本机核对并审批。协作者也会收到目标和交付要求。委派只生成文字，不授予文件、命令、凭据、外发或桌面权限。根任务和子任务合计最多 8 次调用、32,768 Token、10 分钟，每次先预留 8,192 Token。没有可靠用量时保留预留。
6. 断线后到「任务」按原号查证。未确认接纳或清理时，不再提交同样请求，也不据此推断已停止。执行端关掉浏览器后进程仍可能接单，须在面板选择「停止接单」或「退出本机服务」。重新启动进程后必须再次手动开启。

## 自动化验证

先按前文完成 Windows 构建，以下示例沿用 `$lan`、`$exe`。在仓库根目录运行。浏览器测试仅使用临时目录下的合成身份、回环服务和计数模型。浏览器和依赖需提前安装，使用已有 Chromium 时设置 `LAN_TEST_CHROMIUM` 并略过安装浏览器的命令。

```powershell
New-Item -ItemType Directory -Path tmp -Force | Out-Null
npm install --no-save --ignore-scripts --prefix tmp/lan-browser playwright-core@1.57.0
$env:NODE_PATH = (Resolve-Path tmp/lan-browser/node_modules).Path
node "$env:NODE_PATH/playwright-core/cli.js" install chromium --only-shell
node "$lan/scripts/windows_verify.cjs" $exe
node "$lan/scripts/agent_verify.cjs" $exe
```

`windows_verify.cjs` 核对双实例配对、收发、已读、搜索、窄屏和冷启动。`agent_verify.cjs` 核对两台专用宿主、多人询问、审批、取消、收据写入故障和重新查证。界面快照与合成库只存放于本机 `tmp`，不要发布。

### 可选的本机模型测试

默认的 Rust 测试不连接真实模型。要单独复现，请先启动隔离的本机 OpenAI 兼容流式服务，模型别名为 `lab`。将端口改成自己的测试端口。两条测试使用合成算术题，包括单人点名和三份独立审批，检查签名回复、状态、重复接纳与根用量。真实费用取决于本机服务配置。

```powershell
$env:LAN_TEST_MODEL_PORT = '8080'
cargo +1.96.0 test --locked --manifest-path "$lan/Cargo.toml" --test dispatch -- --ignored real_model_via_pinned_hub --nocapture --test-threads=1
```

### Windows 与 Android 隔离联调

在仓库根目录可先运行 `python -B -m unittest discover -s modules/lan-messaging/scripts -p "test_mobile_verify.py"`。这组测试只用合成界面树，核对输入完整性、按钮状态和撤权页断言，不启动 ADB。下面的联调才会安装并操作 Android 应用。

另建空白的 `CoolzhuLanLab` 模拟器，启动端口 5572，完整流程使用 API 31 x86_64、带 `sqlite3` 的开发镜像和默认中文显示所需的系统字体。准备上述 APK、Windows 可执行文件、ADB 和仓库根目录下的 `tmp`。脚本仅接受指定名称的模拟器，发现同包名应用会停止。用 `--serial` 指定其他模拟器端口。测试结束保留合成数据以便复查，重复运行建议使用新建的空白模拟器。

```powershell
python "$lan/scripts/mobile_verify.py" --exe $exe --apk $apk --agents --receipt-fault --lifecycle
```

去掉三个可选参数只跑配对与双向收发。`--agents` 增加两台独立 Windows 文字宿主与模拟模型。`--receipt-fault` 在专用调试应用中模拟接纳后本地写入失败。`--lifecycle` 还会让该模拟器进入深度休眠，解除测试态后检查补齐、通知、静音和设备撤权。这两项均依赖 `--agents`。

脚本使用本机合成身份和专用端口映射，实际走证书固定的 TLS、独立数据库、Android Keystore 和 Compose 页面。可附加 `--screenshots <本机输出目录>` 留存配对完成后的合成聊天、离线排队和任务画面。它能验证跨进程收发、编辑版本独立送达、关闭 Hub 和强停测试应用后的恢复，无法验证实际无线网络、相机成像或真机能耗。调试 APK 仅用于测试。
