//! 命令行仅作聊天 HTTP/SSE 客户端；模型、权限、根预算、工具事实均由同一服务负责。
use std::future::Future;
use std::io::{self, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::{Client, Response, Url};
use serde_json::{json, Value};

const MAX_EVENT_BYTES: usize = 1024 * 1024;
const CONTROL_TIMEOUT: Duration = Duration::from_secs(15);
const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const CLEANUP_TIMEOUT: Duration = Duration::from_secs(30);
const HELP: &str = "共享聊天（需先启动此工程的桌面服务）\n\
  coolzhu-cli chat --session ID --room ID --prompt TEXT [--output-format text|json]\n\
  coolzhu-cli chat list           列出此工程真实模型会话与聊天室 ID\n\
  coolzhu-cli chat bind --session ID --room ID   绑定默认 prompt/REPL 目标\n\
  --server http://127.0.0.1:8765   仅接受本机回环 IP，不接受代理或重定向\n\
  --workspace PATH               必须与服务当前工程一致，默认当前目录\n\
  --output-format json           每行一个 SSE 事件，实时输出，不聚合事件历史\n\
会话与聊天室 ID 可在桌面设置/聊天信息中查看；不会猜选当前会话，不改权限。\n\
Ctrl+C 请求停止原轮次并等待确认；断流和提交结果不明时不会自动重试。\n\
默认 prompt/REPL 使用本地绑定；无绑定时拒绝猜选会话。\n\
--legacy-runtime 显式保留旧 .claw 引擎；其配置和权限不会自动导入桌面会话。";

#[derive(Debug)]
struct Options {
    base: Url,
    workspace: PathBuf,
    session: String,
    room: String,
    prompt: String,
    json: bool,
    expected_workspace_id: Option<String>,
}

fn problem(message: impl std::fmt::Display) -> io::Error {
    io::Error::other(message.to_string())
}

fn local_base(value: &str) -> io::Result<Url> {
    let url = Url::parse(value).map_err(|_| problem("服务地址无效"))?;
    let local = url.host_str().and_then(|host| host.trim_matches(['[', ']']).parse::<IpAddr>().ok())
        .is_some_and(|ip| ip.is_loopback());
    if !matches!(url.scheme(), "http" | "https") || !local
        || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some() || url.path() != "/"
    {
        return Err(problem("共享聊天服务必须是无凭据、无路径的本机回环 IP 地址"));
    }
    Ok(url)
}

fn parse(args: &[String]) -> io::Result<Options> {
    let mut base = local_base("http://127.0.0.1:8765")?;
    let mut workspace = std::env::current_dir()?;
    let (mut session, mut room, mut prompt) = (None, None, None);
    let mut json = false;
    let mut seen = std::collections::HashSet::new();
    let mut iter = args.iter();
    while let Some(flag) = iter.next() {
        if !seen.insert(flag) { return Err(problem(format!("参数重复：{flag}"))); }
        if !matches!(flag.as_str(), "--server" | "--workspace" | "--session" | "--room" | "--prompt" | "--output-format") {
            return Err(problem(format!("共享聊天不支持参数 {flag}；会话和权限由桌面服务配置")));
        }
        let value = iter.next().ok_or_else(|| problem(format!("{flag} 缺少值")))?;
        match flag.as_str() {
            "--server" => base = local_base(value)?,
            "--workspace" => workspace = PathBuf::from(value),
            "--session" => session = Some(value.trim().to_string()),
            "--room" => room = Some(value.trim().to_string()),
            "--prompt" => prompt = Some(value.clone()),
            "--output-format" => match value.as_str() {
                "text" => json = false, "json" => json = true,
                _ => return Err(problem("输出格式只能为 text 或 json")),
            },
            _ => unreachable!(),
        }
    }
    let required = |value: Option<String>, label: &str| {
        value.filter(|value| !value.trim().is_empty()).ok_or_else(|| problem(format!("必须显式提供 {label}")))
    };
    let session = required(session, "--session")?;
    let room = required(room, "--room")?;
    if session.len() > 512 || room.len() > 512 { return Err(problem("会话标识过长")); }
    let prompt = required(prompt, "--prompt")?;
    if prompt.len() > MAX_EVENT_BYTES { return Err(problem("输入超过 1 MiB，请改用附件")); }
    Ok(Options { base, workspace: workspace.canonicalize()?, session, room, prompt, json, expected_workspace_id:None })
}

pub(crate) fn run(args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    if args.iter().any(|arg| matches!(arg.as_str(), "--help" | "-h")) {
        println!("{HELP}"); return Ok(());
    }
    if args.first().is_some_and(|arg| arg == "bind") { return bind(&args[1..]); }
    if args.first().is_some_and(|arg| arg == "list") { return list(&args[1..]); }
    let options = parse(args)?;
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    runtime.block_on(run_async(options, tokio::signal::ctrl_c(), &mut io::stdout(), &mut io::stderr()))?;
    Ok(())
}

pub(crate) fn reject_local_overrides(args: &[String]) -> io::Result<()> {
    if args.iter().any(|arg| ["--model", "--permission-mode", "--allowed-tools", "--allowedTools"]
        .iter().any(|flag| arg == flag || arg.starts_with(&format!("{flag}=")))) {
        return Err(problem("共享聊天使用桌面会话的模型与权限，不能用本地 model/permission/allowed-tools 覆盖；请在设置中更改，或显式选择 --legacy-runtime"));
    }
    Ok(())
}

fn bound_options(prompt: &str, json: bool) -> io::Result<Options> {
    if prompt.trim().is_empty() || prompt.len() > MAX_EVENT_BYTES { return Err(problem("输入为空或超过 1 MiB")); }
    let workspace=std::env::current_dir()?.canonicalize()?;
    let binding=crate::shared_chat_binding::read(&workspace)?.ok_or_else(|| problem(
        "当前工程未绑定共享聊天目标。请先启动此工程桌面服务，运行 coolzhu-cli chat list，再执行 coolzhu-cli chat bind --session ID --room ID。旧脚本可显式加 --legacy-runtime，原 .claw 配置不会被修改。"))?;
    if !same_workspace(&binding.workspace.to_string_lossy(), &workspace)? { return Err(problem("CLI 绑定属于另一工程，请重新 chat bind")); }
    Ok(Options { base:local_base(&binding.server)?, workspace, session:binding.session_id,
        room:binding.room_id, prompt:prompt.to_string(), json, expected_workspace_id:Some(binding.workspace_id) })
}

pub(crate) fn run_bound_prompt(prompt: &str, json: bool) -> Result<(), Box<dyn std::error::Error>> {
    let options=bound_options(prompt,json)?;
    let runtime=tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    runtime.block_on(run_async(options,tokio::signal::ctrl_c(),&mut io::stdout(),&mut io::stderr()))?;
    Ok(())
}

pub(crate) fn run_bound_repl() -> Result<(), Box<dyn std::error::Error>> {
    // 进入交互前确认绑定，避免输入了一整轮才发现根本没有目标。
    let options=bound_options("绑定校验",false)?;
    let runtime=tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    runtime.block_on(validate_context(&local_client()?, &options))?;
    println!("共享聊天：模型会话 {} / 聊天室 {}。/exit 退出；/status 查看绑定；Ctrl+C 停止当前轮次。",options.session,options.room);
    let mut editor=rustyline::DefaultEditor::new()?;
    loop {
        let line=match editor.readline("coolzhu> ") {
            Ok(line)=>line,
            Err(rustyline::error::ReadlineError::Interrupted)=>continue,
            Err(rustyline::error::ReadlineError::Eof)=>break,
            Err(error)=>return Err(Box::new(error)),
        };
        let text=line.trim();
        if text.is_empty() {continue;}
        if matches!(text,"/exit"|"/quit") {break;}
        if matches!(text,"/help"|"/status") {
            let current=bound_options("绑定校验",false)?;
            runtime.block_on(validate_context(&local_client()?,&current))?;
            println!("工程：{}\n会话：{}\n聊天室：{}\n模型/权限由桌面设置管理，chat bind 可重新绑定。",current.workspace.display(),current.session,current.room);
            continue;
        }
        if text.starts_with('/') { eprintln!("共享模式仅支持 /help、/status、/exit；其他操作请在桌面设置完成。");continue; }
        let _=editor.add_history_entry(text);
        let options=bound_options(text,false)?;
        if let Err(error)=runtime.block_on(run_async(options,tokio::signal::ctrl_c(),&mut io::stdout(),&mut io::stderr())) {
            eprintln!("{error}");
        }
    }
    Ok(())
}

fn local_client() -> io::Result<Client> {
    Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONTROL_TIMEOUT).build().map_err(problem)
}

fn bind(args:&[String]) -> Result<(),Box<dyn std::error::Error>> {
    let mut parse_args=args.to_vec();
    parse_args.extend(["--prompt".into(),"只读绑定校验".into()]);
    let options=parse(&parse_args)?;
    let runtime=tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let workspace_id=runtime.block_on(validate_context(&local_client()?,&options))?;
    let binding=crate::shared_chat_binding::Binding {server:options.base.to_string(),workspace:options.workspace,
        workspace_id,session_id:options.session,room_id:options.room};
    let path=crate::shared_chat_binding::save(&binding)?;
    println!("已绑定默认聊天目标：{} / {}\n绑定文件：{}\n只保存目标引用；权限仍由桌面服务检查。",binding.session_id,binding.room_id,path.display());
    Ok(())
}

fn list(args:&[String]) -> Result<(),Box<dyn std::error::Error>> {
    let mut parse_args=args.to_vec();
    parse_args.extend(["--session".into(),"未投递".into(),"--room".into(),"未投递".into(),"--prompt".into(),"只读列表".into()]);
    let options=parse(&parse_args)?;
    let runtime=tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    runtime.block_on(async {
        let client=local_client()?;
        let data = chat_context(&client, &options).await?;
        for (key, label) in [("sessions", "模型会话"), ("rooms", "聊天室")] {
            let items=data[key].as_array().ok_or_else(|| problem("服务返回的列表无效"))?;
            for item in items {
                let brief=json!({"kind":key,"id":item["id"],"name":item["name"],"model":item["model"]});
                if options.json {println!("{brief}");}
                else {println!("{label}\t{}\t{}",plain(item["id"].as_str().unwrap_or("")),plain(item["name"].as_str().unwrap_or("")));}
            }
        }
        Ok::<(),io::Error>(())
    })?;
    Ok(())
}

async fn json_response(mut response: Response) -> io::Result<Value> {
    if !response.status().is_success() {
        return Err(problem(format!("聊天服务返回 HTTP {}；未自动重试", response.status().as_u16())));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(problem)? {
        if bytes.len().saturating_add(chunk.len()) > MAX_EVENT_BYTES {
            return Err(problem("服务响应超过读取上限"));
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(problem)
}

async fn get_json(client: &Client, url: Url) -> io::Result<Value> {
    json_response(client.get(url).timeout(CONTROL_TIMEOUT).send().await.map_err(problem)?).await
}

fn required_string<'a>(value: &'a Value, key: &str) -> io::Result<&'a str> {
    value.get(key).and_then(Value::as_str).filter(|text| !text.is_empty() && text.len() <= 4096)
        .ok_or_else(|| problem(format!("服务响应缺少有效 {key}")))
}

fn same_workspace(server: &str, requested: &Path) -> io::Result<bool> {
    let server = Path::new(server).canonicalize()?;
    // Windows 的盘符和目录名不区分大小写；先 canonicalize 防止相对路径/连接误匹配。
    #[cfg(windows)]
    { Ok(server.to_string_lossy().eq_ignore_ascii_case(&requested.to_string_lossy())) }
    #[cfg(not(windows))]
    { Ok(server == requested) }
}

/// 仅 404 兼容尚未提供快照的旧服务。身份错误和服务异常不能降级为另一次请求。
async fn chat_context(client: &Client, options: &Options) -> io::Result<Value> {
    let response = client.get(options.base.join("api/chat/context").map_err(problem)?)
        .timeout(CONTROL_TIMEOUT).send().await.map_err(problem)?;
    let legacy = response.status() == reqwest::StatusCode::NOT_FOUND;
    let mut state = if legacy {
        get_json(client, options.base.join("api/state").map_err(problem)?).await?
    } else {
        json_response(response).await?
    };
    if state["app_name"] != "COOLZHU AGENT" || !same_workspace(required_string(&state, "workspace")?, &options.workspace)? {
        return Err(problem("服务当前工程与 --workspace/当前目录不一致，未提交聊天"));
    }
    let workspace_id = required_string(&state, "workspace_id")?;
    if options.expected_workspace_id.as_deref().is_some_and(|expected| workspace_id != expected) {
        return Err(problem("服务工程身份与本地绑定不一致，未提交聊天，请重新绑定"));
    }
    if legacy {
        for (path, key) in [("api/sessions", "sessions"), ("api/chat/rooms", "rooms")] {
            let mut list = get_json(client, options.base.join(path).map_err(problem)?).await?;
            state[key] = list[key].take();
        }
    }
    Ok(state)
}

async fn validate_context(client: &Client, options: &Options) -> io::Result<String> {
    let context = chat_context(client, options).await?;
    for (key, selected) in [("sessions", &options.session), ("rooms", &options.room)] {
        if !context[key].as_array().is_some_and(|items| items.iter().any(|item| item["id"].as_str() == Some(selected.as_str()))) {
            return Err(problem(format!("当前工程不存在明确选择的 {key} 标识，未提交聊天")));
        }
    }
    Ok(required_string(&context, "workspace_id")?.to_string())
}

fn new_submission_id() -> io::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(problem)?;
    Ok(format!("cli-{:032x}", u128::from_le_bytes(bytes)))
}

/// 字节流按 SSE 行组装后才解码 UTF-8，中文多字节拆包不会变成替换字符。
/// 单行/事件和累计注释均有界；只保留当前事件，不保存整个会话事件 Vec。
#[derive(Default)]
struct Decoder { line: Vec<u8>, event: String, data: String, event_bytes: usize }
impl Decoder {
    fn feed(&mut self, chunk: &[u8], mut emit: impl FnMut(&str, Value) -> io::Result<()>) -> io::Result<()> {
        for &byte in chunk {
            self.event_bytes += 1;
            if self.event_bytes > MAX_EVENT_BYTES { return Err(problem("SSE 单个事件超过 1 MiB")); }
            if byte != b'\n' { self.line.push(byte); continue; }
            if self.line.last() == Some(&b'\r') { self.line.pop(); }
            let line = std::str::from_utf8(&self.line).map_err(problem)?;
            if line.is_empty() {
                if !self.data.is_empty() {
                    self.data.pop(); // SSE 多行 data 的最后换行不属于数据。
                    let value = serde_json::from_str(&self.data).map_err(problem)?;
                    emit(if self.event.is_empty() { "message" } else { &self.event }, value)?;
                }
                self.data.clear(); self.event.clear(); self.event_bytes = 0;
            } else if let Some((field, value)) = line.split_once(':') {
                let value = value.strip_prefix(' ').unwrap_or(value);
                match field {
                    "event" => { self.event.clear(); self.event.push_str(value); }
                    "data" => { self.data.push_str(value); self.data.push('\n'); }
                    _ => {}, // 注释、id/retry 不触发重连或重发业务。
                }
            }
            self.line.clear();
        }
        Ok(())
    }
}

#[derive(Default)]
struct Receipt { turn: String, run: String, terminal: Option<String> }

struct Output<'a> {
    json: bool, stdout: &'a mut dyn Write, stderr: &'a mut dyn Write,
    receipt: Receipt, message_id: String, displayed: String,
}
fn plain(value: &str) -> String {
    value.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect()
}
impl Output<'_> {
    fn event(&mut self, event: &str, value: Value, room: &str) -> io::Result<()> {
        if self.receipt.terminal.is_some() { return Err(problem("终态之后收到额外事件")); }
        match event {
            "started" => {
                if !self.receipt.run.is_empty() || value["chat_room_id"] != room { return Err(problem("服务返回了重复或不匹配的轮次")); }
                let run = required_string(&value, "run_id")?.to_string();
                let turn = required_string(&value, "turn_id")?.to_string();
                self.receipt.run = run;
                self.receipt.turn = turn;
            },
            "done" => {
                if self.receipt.run.is_empty() || value["run_id"] != self.receipt.run || value["turn_id"] != self.receipt.turn {
                    return Err(problem("终态缺少原轮次的身份，结果待确认"));
                }
                let status = required_string(&value, "status")?;
                if !matches!(status, "completed" | "failed" | "interrupted" | "commit_pending") { return Err(problem("服务返回了未知终态")); }
                self.receipt.terminal = Some(status.to_string());
            },
            _ => {},
        }
        if self.json {
            serde_json::to_writer(&mut self.stdout, &json!({ "event": event, "data": value })).map_err(problem)?;
            writeln!(self.stdout)?; self.stdout.flush()?;
            return Ok(());
        }
        match event {
            "started" => writeln!(self.stderr, "已接纳轮次 {}", plain(&self.receipt.run))?,
            "error" => writeln!(self.stderr, "{}", plain(value["message"].as_str().unwrap_or("聊天服务发生错误")))?,
            "done" => writeln!(self.stderr, "\n轮次状态：{}", self.receipt.terminal.as_deref().unwrap_or("待确认"))?,
            "message" | "message_start" | "message_delta" | "message_replace" => {
                let kind = value["kind"].as_str().unwrap_or("");
                if !kind.starts_with("assistant-") { return Ok(()); }
                let id = required_string(&value, "id")?;
                if self.message_id != id {
                    if !self.message_id.is_empty() { writeln!(self.stdout)?; }
                    self.message_id = id.to_string(); self.displayed.clear();
                }
                let content = plain(value[if event == "message_delta" { "delta" } else { "content" }].as_str().unwrap_or(""));
                if event == "message_delta" {
                    write!(self.stdout, "{content}")?;
                    if self.displayed.len().saturating_add(content.len()) <= MAX_EVENT_BYTES { self.displayed.push_str(&content); }
                    else { return Err(problem("单条回复超过 CLI 显示上限，完整记录请在聊天室查看")); }
                } else if let Some(suffix) = content.strip_prefix(&self.displayed) {
                    write!(self.stdout, "{suffix}")?; self.displayed = content;
                } else if content != self.displayed {
                    writeln!(self.stdout, "\n{content}")?; self.displayed = content;
                }
                self.stdout.flush()?;
            },
            _ => {},
        }
        self.stderr.flush()
    }
}

async fn interrupt(client: &Client, options: &Options, receipt: &Receipt) -> io::Result<Value> {
    if receipt.run.trim().is_empty() || receipt.turn.trim().is_empty()
        || options.session.trim().is_empty() || options.room.trim().is_empty() {
        return Err(problem("原轮次身份不完整，未发送停止请求；提交结果待确认"));
    }
    let confirmation = json_response(client.post(options.base.join("api/chat/turn/interrupt").map_err(problem)?)
        .timeout(CONTROL_TIMEOUT).json(&json!({"session_id":options.session,"chat_room_id":options.room,"turn_id":receipt.turn}))
        .send().await.map_err(problem)?).await?;
    if receipt.turn.is_empty() || confirmation["turn_id"] != receipt.turn {
        return Err(problem("停止响应不属于原轮次，停止结果待确认"));
    }
    Ok(confirmation)
}

async fn confirm_after_disconnect(client: &Client, options: &Options, workspace_id: &str, output: &mut Output<'_>) -> io::Result<()> {
    if output.receipt.run.is_empty() || output.receipt.turn.is_empty() { return Err(problem("连接结束且未收到完整接纳标识，提交结果未知；请查看聊天室，勿自动重试")); }
    let deadline = tokio::time::Instant::now() + CLEANUP_TIMEOUT;
    let mut url = options.base.clone();
    url.path_segments_mut().map_err(|()| problem("服务路径不可用"))?.extend(["api", "runs", &output.receipt.run]);
    loop {
        let status = tokio::time::timeout_at(deadline, get_json(client, url.clone())).await
            .map_err(|_| problem("原轮次仍未收尾，结果待确认；不要自动重试"))??;
        if status["run_id"] != output.receipt.run || status["turn_id"] != output.receipt.turn
            || status["session_id"] != options.session || status["chat_room_id"] != options.room
            || status["workspace_id"] != workspace_id
        { return Err(problem("查询返回的运行身份不匹配，结果待确认")); }
        if let Some(state) = status["state"].as_str().filter(|state| matches!(*state, "completed" | "failed" | "interrupted" | "orphaned")) {
            let displayed_state = if state == "orphaned" { "failed" } else { state };
            output.event("done", json!({"run_id":output.receipt.run,"turn_id":output.receipt.turn,"status":displayed_state,"runtime_state":state,"source":"run_status_after_disconnect"}), &options.room)?;
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline { return Err(problem("原轮次仍未收尾，结果待确认；不要自动重试")); }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

/// 在 started 之前断线时，仅凭作用域和本次提交编号查询。恢复的身份只读，不据此发送停止请求。
async fn recover_submission(
    client: &Client,
    options: &Options,
    workspace_id: &str,
    submission_id: &str,
    output: &mut Output<'_>,
) -> io::Result<()> {
    let mut url = options.base.join("api/chat/submissions/").map_err(problem)?;
    url.path_segments_mut().map_err(|()| problem("服务路径不可用"))?
        .pop_if_empty().push(submission_id);
    url.query_pairs_mut()
        .append_pair("expected_workspace_id", workspace_id)
        .append_pair("session_id", &options.session)
        .append_pair("chat_room_id", &options.room)
        .append_pair("target_agent_ids", &json!([options.session]).to_string());
    let receipt = get_json(client, url).await
        .map_err(|_| problem("未收到接纳标识且收据暂不可查，提交结果未知，请查看聊天室，勿重发"))?;
    let run = required_string(&receipt, "run_id")?.to_owned();
    let turn = required_string(&receipt, "turn_id")?.to_owned();
    output.receipt = Receipt { run, turn, terminal: None };
    confirm_after_disconnect(client, options, workspace_id, output).await
}

async fn run_async(options: Options, signal: impl Future<Output = io::Result<()>>, stdout: &mut dyn Write, stderr: &mut dyn Write) -> io::Result<()> {
    // 与本地 GUI HTTP API 相同的认证边界：现有服务无另一个客户端 token。
    // 不接受远程地址、不继承系统代理、不跟随重定向，也不发送模型密钥。
    let client = local_client()?;
    tokio::pin!(signal);
    let workspace_id = tokio::select! {
        biased;
        result = &mut signal => {
            result?;
            return Err(problem("工作区校验期间已取消，聊天请求尚未提交"));
        }
        result = validate_context(&client, &options) => result?,
    };
    let mut output = Output { json: options.json, stdout, stderr, receipt: Receipt::default(), message_id: String::new(), displayed: String::new() };
    let mut cancel_requested = false;
    let submission_id = new_submission_id()?;
    let send = client.post(options.base.join("api/chat/send/stream").map_err(problem)?)
        .header("Accept", "text/event-stream")
        .json(&json!({"client_message_id":submission_id,"expected_workspace_id":workspace_id,"session_id":options.session,"chat_room_id":options.room,"target_agent_ids":[options.session],"text":options.prompt}))
        .send();
    let send = tokio::time::timeout(IDLE_TIMEOUT, send);
    tokio::pin!(send);
    let response = loop {
        tokio::select! {
            result = &mut signal, if !cancel_requested => { result?; cancel_requested = true; },
            result = &mut send => match result {
                Ok(Ok(response)) => break response,
                _ => {
                    recover_submission(&client, &options, &workspace_id, &submission_id, &mut output).await?;
                    return finish_output(&mut output);
                }
            },
        }
    };
    if !response.status().is_success() { json_response(response).await?; unreachable!(); }
    if !response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).is_some_and(|value| value.starts_with("text/event-stream")) {
        return Err(problem("服务未返回 SSE；提交结果未知，未自动重试"));
    }
    let mut response = response;
    let mut decoder = Decoder::default();
    let mut cancel_sent = false;
    let mut stop_deadline = None;
    loop {
        if output.receipt.terminal.is_some() { break; }
        if cancel_requested && !cancel_sent && !output.receipt.run.is_empty() {
            // 原会话+聊天室+turn 做停止 CAS；不能仅凭客户端拼一个 run_id 请求停止。
            let confirmation = interrupt(&client, &options, &output.receipt).await?;
            cancel_sent = true; stop_deadline = Some(tokio::time::Instant::now() + CLEANUP_TIMEOUT);
            if options.json {
                serde_json::to_writer(&mut output.stdout, &json!({"event":"interrupt_requested","data":confirmation})).map_err(problem)?;
                writeln!(output.stdout)?; output.stdout.flush()?;
            } else { writeln!(output.stderr, "已请求停止原轮次，等待服务确认收尾…")?; }
        }
        let deadline = stop_deadline.unwrap_or_else(|| tokio::time::Instant::now() + IDLE_TIMEOUT);
        tokio::select! {
            result = &mut signal, if !cancel_requested => { result?; cancel_requested = true; },
            chunk = tokio::time::timeout_at(deadline, response.chunk()) => match chunk {
                Ok(Ok(Some(bytes))) => {
                    if let Err(error) = decoder.feed(&bytes, |event, value| output.event(event, value, &options.room)) {
                        // 协议/输出错误不重放业务；已知原身份时尽力停止，保留原错误归因。
                        if !output.receipt.run.is_empty() { let _ = interrupt(&client, &options, &output.receipt).await; }
                        return Err(error);
                    }
                },
                _ => {
                    if output.receipt.run.is_empty() {
                        recover_submission(&client, &options, &workspace_id, &submission_id, &mut output).await?;
                    } else {
                        if !cancel_sent { interrupt(&client, &options, &output.receipt).await?; }
                        confirm_after_disconnect(&client, &options, &workspace_id, &mut output).await?;
                    }
                    break;
                },
            }
        }
    }
    finish_output(&mut output)
}

fn finish_output(output: &mut Output<'_>) -> io::Result<()> {
    if !output.json { writeln!(output.stdout)?; }
    match output.receipt.terminal.as_deref() {
        Some("completed") => Ok(()),
        Some("commit_pending") => Err(problem("原轮次终态提交待确认；不能宣布完成，未自动重试")),
        Some(state) => Err(problem(format!("原轮次终态：{state}；未自动重试"))),
        None => Err(problem("未收到确认终态；未自动重试")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    #[test]
    fn decoder_handles_split_utf8_and_rejects_oversize_and_wrong_terminal_identity() {
        let data = "event: message_delta\r\ndata: {\"delta\":\"鹈鹕骑车\"}\r\n\r\n";
        let mut decoder = Decoder::default();
        let mut received = None;
        for byte in data.as_bytes() {
            decoder.feed(&[*byte], |event, value| { assert_eq!(event, "message_delta"); received = Some(value); Ok(()) }).unwrap();
        }
        assert_eq!(received.unwrap()["delta"], "鹈鹕骑车");
        assert!(decoder.feed(&vec![b'x'; MAX_EVENT_BYTES + 1], |_, _| Ok(())).is_err());
        assert!(local_base("https://example.org").is_err());
        assert!(local_base("http://127.0.0.1@evil.example").is_err());
        assert!(local_base("http://127.0.0.1/path").is_err());
        assert!(local_base("http://[::1]:8765").is_ok());
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let mut output = Output {json:true,stdout:&mut out,stderr:&mut err,receipt:Receipt::default(),message_id:String::new(),displayed:String::new()};
        output.event("started", json!({"run_id":"run-one","turn_id":"turn-one","chat_room_id":"room"}), "room").unwrap();
        assert!(output.event("done", json!({"run_id":"other-run","turn_id":"turn-one","status":"completed"}), "room").is_err());
        assert!(output.receipt.terminal.is_none());
    }

    async fn read_request(socket: &mut TcpStream) -> (String, Value) {
        let mut bytes = Vec::new();
        let header_end = loop {
            let mut byte = [0;1]; socket.read_exact(&mut byte).await.unwrap(); bytes.push(byte[0]);
            if bytes.ends_with(b"\r\n\r\n") { break bytes.len(); }
            assert!(bytes.len() < 64 * 1024);
        };
        let header = String::from_utf8(bytes).unwrap();
        let length = header.lines().find_map(|line| line.to_lowercase().strip_prefix("content-length:").map(|value| value.trim().parse::<usize>().unwrap())).unwrap_or(0);
        assert!(length < MAX_EVENT_BYTES && header_end < MAX_EVENT_BYTES);
        let mut body = vec![0; length]; socket.read_exact(&mut body).await.unwrap();
        (header.lines().next().unwrap().to_string(), if body.is_empty() { Value::Null } else { serde_json::from_slice(&body).unwrap() })
    }
    async fn send_json(socket: &mut TcpStream, value: Value) {
        let body = serde_json::to_vec(&value).unwrap();
        socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes()).await.unwrap();
        socket.write_all(&body).await.unwrap();
    }
    async fn chunk(socket: &mut TcpStream, bytes: &[u8]) {
        socket.write_all(format!("{:x}\r\n",bytes.len()).as_bytes()).await.unwrap();
        socket.write_all(bytes).await.unwrap(); socket.write_all(b"\r\n").await.unwrap();
    }

    /// 使用真实本机 HTTP 连接核验 adapter 发的接口/身份和终态；不运行模型或工具。
    #[test]
    fn incomplete_admission_does_not_partially_update_receipt() {
        for value in [json!({"run_id":"run","chat_room_id":"room"}),
            json!({"run_id":"run","turn_id":"","chat_room_id":"room"}),
            json!({"turn_id":"turn","chat_room_id":"room"})] {
            let (mut out, mut err) = (Vec::new(), Vec::new());
            let mut output = Output { json:true, stdout:&mut out, stderr:&mut err,
                receipt:Receipt::default(), message_id:String::new(), displayed:String::new() };
            assert!(output.event("started", value, "room").is_err());
            assert!(output.receipt.run.is_empty());
            assert!(output.receipt.turn.is_empty());
            assert!(out.is_empty());
        }
    }

    #[tokio::test]
    async fn disconnected_confirmation_rejects_foreign_scope_and_preserves_runtime_state() {
        for (changed, state) in [(None, "completed"), (None, "orphaned"),
            (Some("run_id"), "completed"), (Some("turn_id"), "completed"),
            (Some("session_id"), "completed"), (Some("chat_room_id"), "completed"),
            (Some("workspace_id"), "completed")] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = local_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let (request, _) = read_request(&mut socket).await;
                assert_eq!(request, "GET /api/runs/run HTTP/1.1");
                let mut value = json!({"run_id":"run","turn_id":"turn","session_id":"session",
                    "chat_room_id":"room","workspace_id":"workspace","state":state});
                if let Some(field) = changed { value[field] = json!("foreign"); }
                send_json(&mut socket, value).await;
            });
            let options = Options { base, workspace:std::env::current_dir().unwrap(), session:"session".into(),
                room:"room".into(), prompt:"unused".into(), json:true, expected_workspace_id:None };
            let (mut out, mut err) = (Vec::new(), Vec::new());
            let mut output = Output { json:true, stdout:&mut out, stderr:&mut err,
                receipt:Receipt { run:"run".into(), turn:"turn".into(), terminal:None },
                message_id:String::new(), displayed:String::new() };
            let result = confirm_after_disconnect(&local_client().unwrap(), &options, "workspace", &mut output).await;
            assert_eq!(result.is_ok(), changed.is_none());
            if changed.is_some() {
                assert!(output.receipt.terminal.is_none());
                assert!(out.is_empty(), "外来身份不得产生完成事件");
            } else {
                let event:Value = serde_json::from_slice(&out).unwrap();
                assert_eq!(event["data"]["runtime_state"], state);
                assert_eq!(event["data"]["status"], if state == "orphaned" { "failed" } else { state });
            }
            server.await.unwrap();
        }
    }

    #[tokio::test]
    async fn incomplete_receipt_never_sends_interrupt() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = local_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let options = Options { base, workspace:std::env::current_dir().unwrap(), session:"session".into(),
            room:"room".into(), prompt:"unused".into(), json:true, expected_workspace_id:None };
        let receipt = Receipt { run:"run".into(), ..Receipt::default() };
        let error = interrupt(&local_client().unwrap(), &options, &receipt).await.unwrap_err();
        assert!(error.to_string().contains("未发送"));
        assert!(tokio::time::timeout(Duration::from_millis(100), listener.accept()).await.is_err());
    }

    /// 使用真实本机 HTTP 连接核验 adapter 发的接口/身份和终态；不运行模型或工具。
    #[tokio::test]
    async fn interrupt_checks_original_turn_for_every_caller() {
        for returned_turn in [Some("original-turn"), Some("foreign-turn"), None] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = local_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let (request, body) = read_request(&mut socket).await;
                assert_eq!(request, "POST /api/chat/turn/interrupt HTTP/1.1");
                assert_eq!(body, json!({"session_id":"session","chat_room_id":"room","turn_id":"original-turn"}));
                let response = match returned_turn {
                    Some(turn) => json!({"turn_id":turn,"status":"interrupt_requested"}),
                    None => json!({"status":"interrupt_requested"}),
                };
                send_json(&mut socket, response).await;
            });
            let options = Options { base, workspace: std::env::current_dir().unwrap(),
                session:"session".into(), room:"room".into(), prompt:"unused".into(),
                json:true, expected_workspace_id:None };
            let receipt = Receipt { run:"original-run".into(), turn:"original-turn".into(), ..Receipt::default() };
            let result = interrupt(&local_client().unwrap(), &options, &receipt).await;
            assert_eq!(result.is_ok(), returned_turn == Some("original-turn"));
            if let Err(error) = result { assert!(error.to_string().contains("待确认")); }
            server.await.unwrap();
        }
    }

    /// 使用真实本机 HTTP 连接核验 adapter 发的接口/身份和终态；不运行模型或工具。
    #[tokio::test]
    async fn cancellation_during_context_validation_never_submits_chat() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = local_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (notify, notified) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (request, _) = read_request(&mut socket).await;
            assert_eq!(request, "GET /api/chat/context HTTP/1.1");
            notify.send(()).unwrap();
            // 持有未响应的校验连接；取消必须结束等待且不产生后续请求。
            assert!(tokio::time::timeout(Duration::from_millis(200), listener.accept()).await.is_err());
        });
        let signal = async move { notified.await.map_err(problem)?; Ok(()) };
        let options = Options { base, workspace: std::env::current_dir().unwrap(),
            session: "session".into(), room: "room".into(), prompt: "不得提交".into(),
            json: true, expected_workspace_id: None };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let error = tokio::time::timeout(Duration::from_secs(3), run_async(options, signal, &mut out, &mut err))
            .await.unwrap().unwrap_err();
        assert!(error.to_string().contains("尚未提交"));
        assert!(out.is_empty());
        server.await.unwrap();
    }

    /// 使用真实本机 HTTP 连接核验 adapter 发的接口/身份和终态；不运行模型或工具。
    #[tokio::test]
    async fn shared_http_stream_and_cancel_use_one_real_admission_and_original_turn() {
        for (cancel, terminal, disconnected) in [(false, "completed", false), (true, "interrupted", false),
            (false, "commit_pending", false), (false, "completed", true), (false, "interrupted", true)] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = local_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
            let workspace = std::env::current_dir().unwrap().canonicalize().unwrap();
            let server_workspace = workspace.clone();
            let (notify, notified) = tokio::sync::oneshot::channel();
            let server = tokio::spawn(async move {
                let mut held_stream = None;
                let mut notify = Some(notify);
                let mut submissions = 0;
                let mut stops = 0;
                let mut queries = 0;
                for _ in 0..if disconnected {4} else if cancel {3} else {2} {
                    let (mut socket,_) = listener.accept().await.unwrap();
                    let (request, body) = read_request(&mut socket).await;
                    match request.as_str() {
                        "GET /api/chat/context HTTP/1.1" => send_json(&mut socket,json!({
                            "app_name":"COOLZHU AGENT","workspace":server_workspace,"workspace_id":"workspace",
                            "sessions":[{"id":"session"}],"rooms":[{"id":"room"}]
                        })).await,
                        "POST /api/chat/send/stream HTTP/1.1" => {
                            submissions += 1;
                            assert_eq!(body["session_id"],"session"); assert_eq!(body["chat_room_id"],"room");
                            assert_eq!(body["target_agent_ids"],json!(["session"]));
                            assert_eq!(body["expected_workspace_id"],"workspace");
                            let id = body["client_message_id"].as_str().unwrap();
                            assert!(id.starts_with("cli-") && id.len() == 36);
                            assert!(body.get("permission_mode").is_none());
                            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n").await.unwrap();
                            chunk(&mut socket,b"event: started\ndata: {\"run_id\":\"run\",\"turn_id\":\"turn\",\"chat_room_id\":\"room\"}\n\n").await;
                            if disconnected {
                                // 已接纳但未发送 done；真实关闭 SSE 触发客户端恢复。
                                socket.write_all(b"0\r\n\r\n").await.unwrap();
                            } else if cancel {
                                notify.take().unwrap().send(()).unwrap(); held_stream = Some(socket);
                            } else {
                                let events = format!("event: message_delta\ndata: {}\n\nevent: done\ndata: {}\n\n",
                                    json!({"id":"answer","kind":"assistant-reply","delta":"鹈鹕骑车"}),
                                    json!({"run_id":"run","turn_id":"turn","status":terminal}));
                                for bytes in events.as_bytes().chunks(2) { chunk(&mut socket,bytes).await; }
                                socket.write_all(b"0\r\n\r\n").await.unwrap();
                            }
                        },
                        "POST /api/chat/turn/interrupt HTTP/1.1" => {
                            stops += 1;
                            assert_eq!(body,json!({"session_id":"session","chat_room_id":"room","turn_id":"turn"}));
                            send_json(&mut socket,json!({"turn_id":"turn","status":"interrupt_requested","outcome":"stop_requested"})).await;
                            if !disconnected {
                                let mut stream = held_stream.take().unwrap();
                                chunk(&mut stream,b"event: done\ndata: {\"run_id\":\"run\",\"turn_id\":\"turn\",\"status\":\"interrupted\"}\n\n").await;
                                stream.write_all(b"0\r\n\r\n").await.unwrap();
                            }
                        },
                        "GET /api/runs/run HTTP/1.1" => {
                            assert!(disconnected);
                            queries += 1;
                            send_json(&mut socket,json!({"run_id":"run","turn_id":"turn","session_id":"session",
                                "chat_room_id":"room","workspace_id":"workspace","state":terminal})).await;
                        },
                        _ => panic!("意外或重复请求：{request}"),
                    }
                }
                assert_eq!(submissions,1);
                assert_eq!(stops, usize::from(cancel || disconnected));
                assert_eq!(queries, usize::from(disconnected));
            });
            let signal = async move {
                if cancel { notified.await.map_err(problem)?; } else { std::future::pending::<()>().await; }
                Ok(())
            };
            let options = Options {base,workspace,session:"session".into(),room:"room".into(),prompt:"测试".into(),json:true,expected_workspace_id:None};
            let (mut out,mut err)=(Vec::new(),Vec::new());
            let result = tokio::time::timeout(Duration::from_secs(10),run_async(options,signal,&mut out,&mut err)).await.unwrap();
            assert_eq!(result.is_err(), terminal != "completed");
            if terminal == "commit_pending" {
                assert!(result.as_ref().unwrap_err().to_string().contains("提交待确认"));
            }
            server.await.unwrap();
            let events = String::from_utf8(out).unwrap();
            let last:Value=serde_json::from_str(events.lines().last().unwrap()).unwrap();
            assert_eq!(last["event"],"done"); assert_eq!(last["data"]["status"],terminal);
            if disconnected {
                assert_eq!(last["data"]["source"], "run_status_after_disconnect");
                assert_eq!(last["data"]["runtime_state"], terminal);
            } else if !cancel { assert!(events.contains("鹈鹕骑车")); }
        }
    }

    fn test_bound_options(listener: &TcpListener) -> Options {
        Options {
            base: local_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap(),
            workspace: std::env::current_dir().unwrap().canonicalize().unwrap(),
            session: "session".into(),
            room: "room".into(),
            prompt: "测试".into(),
            json: true,
            expected_workspace_id: Some("workspace".into()),
        }
    }

    fn local_context() -> Value {
        json!({
            "app_name": "COOLZHU AGENT", "workspace": std::env::current_dir().unwrap(),
            "workspace_id": "workspace", "sessions": [{"id": "session"}], "rooms": [{"id": "room"}]
        })
    }

    #[tokio::test]
    async fn context_mismatch_and_errors_never_fall_back_or_submit() {
        for invalid in ["workspace_id", "sessions", "rooms", "app_name", "unavailable"] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let options = test_bound_options(&listener);
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                assert_eq!(read_request(&mut socket).await.0, "GET /api/chat/context HTTP/1.1");
                if invalid == "unavailable" {
                    socket.write_all(b"HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
                } else {
                    let mut data = local_context();
                    data[invalid] = json!("foreign");
                    send_json(&mut socket, data).await;
                }
                drop(socket);
                assert!(tokio::time::timeout(Duration::from_millis(100), listener.accept()).await.is_err());
            });
            let (mut out, mut err) = (Vec::new(), Vec::new());
            assert!(run_async(options, std::future::pending(), &mut out, &mut err).await.is_err());
            assert!(out.is_empty());
            server.await.unwrap();
        }
    }

    #[tokio::test]
    async fn old_server_404_preserves_workspace_and_target_checks() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let options = test_bound_options(&listener);
        let server = tokio::spawn(async move {
            for path in ["chat/context", "state", "sessions", "chat/rooms"] {
                let (mut socket, _) = listener.accept().await.unwrap();
                assert_eq!(read_request(&mut socket).await.0, format!("GET /api/{path} HTTP/1.1"));
                match path {
                    "chat/context" => socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap(),
                    "state" => {
                        let mut state = local_context();
                        state.as_object_mut().unwrap().remove("sessions");
                        state.as_object_mut().unwrap().remove("rooms");
                        send_json(&mut socket, state).await;
                    }
                    "sessions" => send_json(&mut socket, json!({"sessions": [{"id": "session"}]})).await,
                    _ => send_json(&mut socket, json!({"rooms": [{"id": "room"}]})).await,
                }
            }
        });
        assert_eq!(validate_context(&local_client().unwrap(), &options).await.unwrap(), "workspace");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn disconnect_before_started_queries_receipt_once_without_interrupt_or_resend() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let options = test_bound_options(&listener);
        let base = options.base.clone();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            assert_eq!(read_request(&mut socket).await.0, "GET /api/chat/context HTTP/1.1");
            send_json(&mut socket, local_context()).await;
            let (mut socket, _) = listener.accept().await.unwrap();
            let (request, body) = read_request(&mut socket).await;
            assert_eq!(request, "POST /api/chat/send/stream HTTP/1.1");
            let id = body["client_message_id"].as_str().unwrap();
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
            let (mut socket, _) = listener.accept().await.unwrap();
            let (request, _) = read_request(&mut socket).await;
            assert!(request.starts_with("GET "));
            let url = base.join(request.split_whitespace().nth(1).unwrap()).unwrap();
            assert_eq!(url.path(), format!("/api/chat/submissions/{id}"));
            let params = url.query_pairs().collect::<std::collections::HashMap<_, _>>();
            assert_eq!(params["session_id"], "session");
            assert_eq!(params["chat_room_id"], "room");
            assert_eq!(params["target_agent_ids"], "[\"session\"]");
            assert_eq!(params["expected_workspace_id"], "workspace");
            send_json(&mut socket, json!({"run_id":"run","turn_id":"turn","status":"completed"})).await;
            let (mut socket, _) = listener.accept().await.unwrap();
            assert_eq!(read_request(&mut socket).await.0, "GET /api/runs/run HTTP/1.1");
            send_json(&mut socket, json!({"run_id":"run","turn_id":"turn","session_id":"session",
                "chat_room_id":"room","workspace_id":"workspace","state":"completed"})).await;
        });
        let (mut out, mut err) = (Vec::new(), Vec::new());
        tokio::time::timeout(Duration::from_secs(5),
            run_async(options, std::future::pending(), &mut out, &mut err)).await.unwrap().unwrap();
        server.await.unwrap();
        let event: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(event["data"]["status"], "completed");
        assert_eq!(event["data"]["source"], "run_status_after_disconnect");
    }
}
