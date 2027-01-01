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

第一行只构建两种 ABI。第二行选择专用模拟器 `emulator-5572`，可用 `--serial` 指定其他模拟器，在其测试目录中分别运行 Hub、短消息批量和逐条 P2P 探针。三轮均使用种子 37，核对原事件数与两份副本摘要。这里的客户端与服务端都在模拟器内，跨端测试另行执行。

## Windows 使用

```powershell
cargo build --locked --manifest-path modules/lan-messaging/Cargo.toml
& .\modules\lan-messaging\target\debug\coolzhu-lan.exe
```

1. 首台 Windows 选择“创建 Hub”。默认 `127.0.0.1:0` 只在本机试用。跨设备时填本机已经分配的私网 IPv4 和空闲端口，例如 `192.168.1.20:7348`。应用不会修改防火墙、开放旧管理界面或停用微信。使用者须主动信任该 Hub，它可以读取聊天内容。仅使用可信私网和受保护的本机磁盘。
2. 管理端在“设备”页发出一次性配对码。另一台设备选择“加入已有 Hub”，手工粘贴或通过手机扫码，核对地址和证书指纹后申请。管理员在“设备”页核对申请方的完整设备指纹后批准。配对码限用一次，5 分钟有效，重新申请时使用同一 Hub 的新邀请。
3. 在“联系人”发起私聊，或在“消息”创建群聊。点击成员核对设备指纹。搜索只查本机已同步内容，编辑和撤回以新事件记录。默认不分享已读，开启分享后会同步本机已读进度。
4. 主机不在线时可读本地历史，普通消息留在发件箱。重新连接后自动补传，成员变化导致的拒绝需要人工核对，旧内容不会自动改投。退出窗口后若进程仍在运行，可从“设备”选择“退出本机服务”或在启动终端按 Ctrl+C。下次启动使用同一目录。

默认目录为 `%LOCALAPPDATA%\CoolzhuAgent\LAN`。可传 `--data` 指定其他本机目录，例如第二个测试端用 `--data .\tmp\lan-second`。不同设备不能共用数据库。DPAPI 封存私钥、设备凭据和证书私钥。消息、搜索和草稿保存在本机 SQLite 明文库中。请勿将设备目录同步到共享盘。丢失设备时在管理端撤销，不能保证远端已有副本被清除。

面板是独立的回环页面。内置浏览器端不加载外部资源。自动化测试才使用 `--print-url` 取得一次性的本机入口，该链接包含本进程访问凭据，不能分享。用 Node 22、`playwright-core@1.57.0` 和 Chromium 运行 `node modules/lan-messaging/scripts/windows_verify.cjs <exe>`，测试脚本在 `tmp` 下生成合成数据和布局快照。自选可执行文件时设置 `LAN_TEST_CHROMIUM`。

## Android 客户端

使用 JDK 17、Gradle 8.14.5、Android SDK 36、Build Tools 36.0.0、NDK r28c 及前述两个 Rust 目标。APK 包含 x86_64 和 arm64-v8a 两种原生库。最低 API 26，当前以 API 36 为目标。切换架构或执行 Gradle `clean` 后先重建两个原生库。

```powershell
$lan = 'modules/lan-messaging'
python "$lan/scripts/android_build.py" --app
gradle -p "$lan/android" testDebugUnitTest assembleDebug
$apk = "$lan/android/build/outputs/apk/debug/CoolzhuLan-debug.apk"
& "$env:ANDROID_HOME/build-tools/36.0.0/apksigner.bat" verify $apk
& "$env:ANDROID_HOME/build-tools/36.0.0/zipalign.exe" -c -P 16 4 $apk
```

1. 在 Windows 管理端生成邀请，手机打开「允许局域网连接」。扫码或手工输入一次性配对码。相机授权被拒后可继续手工输入。
2. 对照服务器和手机显示的完整证书指纹，确认信任后发送申请。管理端核对手机设备指纹并批准，然后选择房间和成员。若邀请已过期，用同一主机重新发码。不要把配对码发到工单或截图。
3. 在「消息」查看本机副本，从「联系人」发起私聊或建群。在「我」关闭局域网访问可暂停同步。应用退到后台不保持监听，回到前台后补传。设备身份由 Android Keystore 保护。应用私有目录含明文历史、草稿和待发消息。卸载或清除数据可能永久丢失未发内容与设备身份。
4. 如果连不上，请先核对地址、权限、证书和同网段可达性。路由器的访客 Wi-Fi 隔离、跨 VLAN 和主机防火墙都可能阻断连接。不会自动穿透公网或回退到微信。

### Windows 与 Android 隔离联调

另建空白的 `CoolzhuLanLab` 模拟器，启动端口 5572，系统镜像可选 API 31 x86_64。准备上述 APK、Windows 可执行文件、ADB 和仓库根目录下的 `tmp`。脚本仅接受指定名称的模拟器，发现同包名应用会停止。用 `--serial` 指定其他模拟器端口。测试结束保留合成数据以便复查，重复运行建议使用新建的空白模拟器。

```powershell
python "$lan/scripts/mobile_verify.py" --exe target/debug/coolzhu-lan.exe --apk $apk
```

脚本使用本机合成身份和专用端口映射，实际走证书固定的 TLS、独立数据库、Android Keystore 和 Compose 页面。它能验证跨进程收发、关闭 Hub 和强停测试应用后的恢复，无法验证实际无线网络、相机成像或真机能耗。调试 APK 仅用于测试。
