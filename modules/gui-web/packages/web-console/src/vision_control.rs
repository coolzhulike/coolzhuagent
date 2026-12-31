//! 视觉推理服务只走本地模型登记表。桌宠的进程、配置和退出监控与这里无关。
use super::*;
use std::process::Command;
use LocalServiceRole::{Chat, Showui, Uidetr};

pub(super) fn model(cfg: &ConfigVisionRouter) -> String {
    cfg.local_vlm
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(authoritative_local_vision_model)
}

fn loopback(url: &str, port: u16, paths: &[&str]) -> bool {
    reqwest::Url::parse(url.trim()).is_ok_and(|u| {
        u.scheme() == "http"
            && matches!(u.host_str(), Some("localhost" | "127.0.0.1"))
            && u.port() == Some(port)
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && paths.contains(&u.path().trim_end_matches('/'))
    })
}

fn check_config(role: LocalServiceRole, cfg: &ConfigVisionRouter) -> Result<(), String> {
    match role {
        Showui => {
            if !cfg.local_vlm.enabled {
                return Err("定位已在 vision.router.local_vlm 中禁用".into());
            }
            if !local_vlm_model_ids_match(&model(cfg), default_local_vision_model())
                || !loopback(
                    &configured_local_vlm_base_url(cfg),
                    LOCAL_SHOWUI_PORT,
                    &["/v1"],
                )
            {
                return Err("自定义定位服务请在外部管理。本机启动器使用 showui-2b 和 http://127.0.0.1:8000/v1".into());
            }
        }
        Uidetr => {
            let d = &cfg.detection;
            if !d.enabled {
                return Err("检测已在 vision.router.detection 中禁用".into());
            }
            if detection_launcher_hint(d).is_none()
                || !d.model.eq_ignore_ascii_case(&default_detection_model())
            {
                return Err("当前检测模型不适用内置 UI-DETR-1 启动器，请在外部管理".into());
            }
            if !loopback(
                d.base_url.as_deref().unwrap_or_default(),
                LOCAL_UIDETR_PORT,
                &["", "/detect"],
            ) {
                return Err("本机检测需要 vision.router.detection.base_url = http://127.0.0.1:7860/detect 和 model_path 权重路径。自定义地址请在外部管理".into());
            }
        }
        Chat => return Err("未选择视觉工具".into()),
    }
    if local_chat_runtime_config().port == role.observation_port() {
        return Err("视觉工具与聊天服务端口相同，请先更正配置".into());
    }
    Ok(())
}

fn nonempty(path: &Path) -> bool {
    std::fs::File::open(path)
        .and_then(|file| file.metadata())
        .is_ok_and(|m| m.is_file() && m.len() > 0)
}

fn require(path: &Path) -> Result<(), String> {
    if nonempty(path) {
        Ok(())
    } else {
        Err(format!("文件缺失、为空或不可读：{}", display_path(path)))
    }
}

fn check_weights(dir: &Path) -> Result<(), String> {
    let json = |name: &str| -> Result<JsonValue, String> {
        let path = dir.join(name);
        require(&path)?;
        std::fs::File::open(path)
            .ok()
            .and_then(|file| serde_json::from_reader(file).ok())
            .ok_or_else(|| format!("无法解析模型配置 {name}"))
    };
    if !json("config.json")?.is_object() {
        return Err("模型 config.json 格式不正确".into());
    }
    for name in ["model.safetensors", "pytorch_model.bin"] {
        let index = format!("{name}.index.json");
        if nonempty(&dir.join(name)) {
            return Ok(());
        }
        if dir.join(&index).is_file() {
            let doc = json(&index)?;
            let shards = doc["weight_map"]
                .as_object()
                .filter(|map| !map.is_empty())
                .ok_or("权重索引没有分片清单")?;
            let mut seen = std::collections::HashSet::new();
            for shard in shards.values() {
                let file = shard
                    .as_str()
                    .filter(|v| Path::new(v).file_name() == Some(std::ffi::OsStr::new(v)))
                    .ok_or("模型权重分片文件名不正确")?;
                if seen.insert(file) {
                    require(&dir.join(file))?;
                }
            }
            return Ok(());
        }
    }
    Err(format!(
        "未找到 ShowUI 权重或分片索引：{}",
        display_path(dir)
    ))
}

fn executable(name: &str) -> Result<PathBuf, String> {
    let path = env::var_os("PATH").unwrap_or_default();
    env::split_paths(&path)
        .filter(|d| d.is_absolute())
        .map(|d| d.join(format!("{name}{}", env::consts::EXE_SUFFIX)))
        .find(|p| {
            p.is_file()
                && !p
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .contains("\\windowsapps\\")
        })
        .ok_or_else(|| format!("找不到可执行的 {name}，请检查运行环境"))
}

#[derive(PartialEq, Debug)]
pub(super) enum Launch {
    Detection {
        python: PathBuf,
        script: PathBuf,
        checkpoint: PathBuf,
    },
    Grounding {
        shell: PathBuf,
        script: PathBuf,
        root: PathBuf,
        python: PathBuf,
    },
}

pub(super) fn plan(role: LocalServiceRole, cfg: &ConfigVisionRouter) -> Result<Launch, String> {
    check_config(role, cfg)?;
    let resource = |relative: &str| -> Result<PathBuf, String> {
        let script =
            repo_resource_path(relative).ok_or_else(|| format!("缺少启动脚本 {relative}"))?;
        require(&script)?;
        Ok(script)
    };
    if role == Uidetr {
        let raw = cfg
            .detection
            .model_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请先配置 vision.router.detection.model_path 指向 UI-DETR 权重文件")?;
        let checkpoint = active_workspace_path().join(raw);
        require(&checkpoint)?;
        return Ok(Launch::Detection {
            python: executable("python")?,
            script: resource("modules/vision/resources/uidetr/uidetr_service.py")?,
            checkpoint,
        });
    }
    let root = configured_local_vlm_install_root();
    require(&root.join("start-showui-server.ps1"))?;
    check_weights(&configured_local_vlm_model_path(&model(cfg)))?;
    let python = root.join(if cfg!(windows) {
        ".venv/Scripts/python.exe"
    } else {
        ".venv/bin/python"
    });
    require(&python)?;
    Ok(Launch::Grounding {
        shell: executable("powershell")?,
        script: resource("modules/vision/resources/local-vlm/start-local-vlm.ps1")?,
        root,
        python,
    })
}

// 运行检查不加载权重、不分配模型显存。只在用户实际点击启动时执行，轮询只检查文件。
async fn probe(cmd: &mut tokio::process::Command, hint: &str) -> Result<(), String> {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.kill_on_drop(true)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    match tokio::time::timeout(Duration::from_secs(30), cmd.status()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Err(_) => Err(format!("{hint}（检查超时）")),
        _ => Err(hint.to_owned()),
    }
}

impl Launch {
    pub(super) async fn preflight(&self) -> Result<(), String> {
        use tokio::process::Command as Check;
        match self {
            Self::Detection { python, script, .. } => {
                probe(Check::new(python).arg("-c")
                    .arg("import sys, numpy, fastapi, pydantic, PIL, uvicorn; from rfdetr.detr import RFDETRMedium; compile(open(sys.argv[1],'rb').read(),sys.argv[1],'exec')")
                    .arg(script), "UI-DETR 运行检查失败，请检查 Python、检测脚本、rfdetr、Pillow、FastAPI 和 uvicorn").await
            }
            Self::Grounding { shell, root, python, script } => {
                probe(Check::new(shell).env("CZ_VLM_WRAPPER",script).env("CZ_VLM_LAUNCHER", root.join("start-showui-server.ps1"))
                    .args(["-NoProfile","-NonInteractive","-Command", "$ErrorActionPreference='Stop'; foreach($p in @($env:CZ_VLM_WRAPPER,$env:CZ_VLM_LAUNCHER)){[void][ScriptBlock]::Create([IO.File]::ReadAllText($p))}"]),
                    "PowerShell 无法读取或解析 ShowUI 启动脚本").await?;
                probe(Check::new(python).args(["-c","import torch, transformers, PIL, fastapi, uvicorn"]),
                    "请检查 ShowUI 虚拟环境中的 Python、torch、transformers、Pillow、FastAPI 和 uvicorn").await
            }
        }
    }

    pub(super) fn start(self) -> bool {
        match self {
            Self::Detection {
                python,
                script,
                checkpoint,
            } => {
                let mut cmd = Command::new(python);
                cmd.arg(script)
                    .arg("--model")
                    .arg(checkpoint)
                    .args(["--host", "127.0.0.1", "--port"])
                    .arg(LOCAL_UIDETR_PORT.to_string());
                spawn_detached(cmd, Uidetr)
            }
            Self::Grounding {
                shell,
                script,
                root,
                ..
            } => {
                let mut cmd = Command::new(shell);
                cmd.args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                ])
                .arg(script)
                .args(["-Profile", "showui", "-InstallRoot"])
                .arg(root);
                spawn_detached(cmd, Showui)
            }
        }
    }
}

pub(super) fn release_for(role: LocalServiceRole, concurrent: bool) -> &'static [LocalServiceRole] {
    match role {
        Chat => &[Uidetr, Showui],
        _ if concurrent => &[Chat],
        Showui => &[Chat, Uidetr],
        Uidetr => &[Chat, Showui],
    }
}

pub(super) fn status(role: LocalServiceRole, cfg: &ConfigVisionRouter) -> LocalServiceStatus {
    let managed = managed_local_service_registered(role);
    let listening = role.is_listening();
    let (key, name) = if role == Uidetr {
        ("uidetr", cfg.detection.model.clone())
    } else {
        ("showui", model(cfg))
    };
    let issue = check_config(role, cfg).err().or_else(|| {
        if listening || managed {
            None
        } else {
            plan(role, cfg).err()
        }
    });
    LocalServiceStatus {
        name: role.label().into(),
        role: key.into(),
        model: Some(name),
        port: role.observation_port(),
        running: false,
        managed,
        listening,
        issue,
    }
}

pub(super) fn standard_grounding(cfg: &ConfigVisionRouter) -> bool {
    check_config(Showui, cfg).is_ok()
}

pub(super) async fn grounding_ready(cfg: &ConfigVisionRouter) -> bool {
    if !standard_grounding(cfg) || !Showui.is_listening() {
        return false;
    }
    let base = configured_local_vlm_base_url(cfg);
    let model = model(cfg);
    probe_local_vlm_readiness(
        true,
        &local_vlm_health_url(&base),
        &local_vlm_models_url(&base),
        &model,
        &configured_local_vlm_model_path(&model),
        authoritative_local_vision_api_key().as_deref(),
    )
    .await
    .ready
}

pub(super) async fn verified(mut data: LocalModelsStatusResponse) -> LocalModelsStatusResponse {
    let cfg = active_vision_router_config();
    for service in &mut data.services {
        if !service.listening || service.issue.is_some() {
            continue;
        }
        match service.role.as_str() {
            "showui" => service.running = grounding_ready(&cfg).await,
            "uidetr" => {
                service.running = probe_detection_service(cfg.detection.base_url.as_deref()).await
            }
            _ => continue,
        }
        if !service.running {
            service.issue = Some(if service.managed {
                "已启动进程，等待健康检查和模型验证".into()
            } else {
                "端口已被占用，未通过健康检查或模型验证".into()
            });
        }
    }
    let ready = |is_chat| {
        data.services
            .iter()
            .any(|s| (s.role == "chat") == is_chat && s.running)
    };
    data.active_mode = local_active_mode(ready(true), ready(false)).into();
    data
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_vision_config_never_replaces_custom_or_disabled_routes() {
        assert!(loopback("http://localhost:7860/detect", 7860, &["/detect"]));
        for url in [
            "https://localhost:7860/detect",
            "http://example.org:7860/detect",
            "http://localhost:8060/detect",
            "http://localhost:7860/detect?x",
        ] {
            assert!(!loopback(url, 7860, &["/detect"]));
        }
        let mut cfg = ConfigVisionRouter::default();
        cfg.local_vlm.model = Some("qwen2.5-vl-3b".into());
        assert!(check_config(Showui, &cfg).is_err());
        cfg.detection.enabled = false;
        assert!(plan(Uidetr, &cfg).is_err());
        assert_eq!(release_for(Showui, false), &[Chat, Uidetr]);
        assert_eq!(release_for(Uidetr, true), &[Chat]);
        assert_eq!(local_stop_roles("stop-showui"), &[Showui]);
        assert_eq!(local_stop_roles("stop-uidetr"), &[Uidetr]);
    }
    #[test]
    fn every_indexed_weight_must_exist_before_switch() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("config.json"), "{}").unwrap();
        assert!(check_weights(root).is_err());
        std::fs::write(
            root.join("model.safetensors.index.json"),
            r#"{"weight_map":{"a":"first","b":"second"}}"#,
        )
        .unwrap();
        std::fs::write(root.join("first"), "1").unwrap();
        assert!(check_weights(root).is_err());
        std::fs::write(root.join("second"), "2").unwrap();
        assert!(check_weights(root).is_ok());
    }
}
