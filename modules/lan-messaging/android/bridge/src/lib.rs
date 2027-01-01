//! Android 进程内桥接。所有调用由应用专用 IO 调度器串行提交。
use coolzhu_lan::{
    pairing::Invitation,
    protocol::Error,
    terminal::{Command, Profile, Terminal},
    transport::Failure,
};
use jni::{
    objects::{JByteArray, JObject, JString},
    sys::{jboolean, jbyteArray, jstring},
    JNIEnv,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    panic::{catch_unwind, AssertUnwindSafe},
    path::Path,
    sync::Mutex,
};
use tokio::runtime::Runtime;
use zeroize::Zeroizing;

struct Session {
    profile: Profile,
    terminal: Terminal,
    online: bool,
    runtime: Runtime,
}
static CURRENT: Mutex<Option<Session>> = Mutex::new(None);
#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "type", rename_all = "snake_case")]
enum Action {
    Pair {
        code: String,
        label: String,
        device: String,
        trust: bool,
    },
    Call {
        command: Command,
    },
}
fn prepare(code: &str) -> anyhow::Result<Zeroizing<Vec<u8>>> {
    let invite = Invitation::parse(code)?;
    let profile = Profile::generate(invite.target)?;
    Ok(Zeroizing::new(serde_json::to_vec(&profile)?))
}
fn describe(profile: &Profile) -> anyhow::Result<Value> {
    Ok(
        json!({"device":profile.device()?,"address":profile.endpoint.addr,"fingerprint":profile.endpoint.fingerprint()?}),
    )
}
impl Session {
    fn start(root: &Path, profile: Profile, online: bool) -> anyhow::Result<Self> {
        anyhow::ensure!(root.is_absolute() && root.is_dir(), "私有目录不可用");
        let terminal = Terminal::open(&root.join("messages.db"), &profile)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        Ok(Self {
            terminal,
            profile,
            online,
            runtime,
        })
    }
    fn call(&self, action: Action) -> anyhow::Result<Value> {
        match action {
            Action::Pair {
                code,
                label,
                device,
                trust,
            } => {
                if !(self.online && trust && device == self.profile.device()?) {
                    return Err(Error::Denied.into());
                }
                let invite = Invitation::parse(&code)?;
                self.runtime
                    .block_on(self.profile.request(&invite, &label))?;
                Ok(Value::Null)
            }
            Action::Call { command } => {
                if !self.online
                    && !matches!(
                        command,
                        Command::Overview {}
                            | Command::DismissTaskHint { .. }
                            | Command::History { .. }
                            | Command::Read { .. }
                            | Command::Preferences { .. }
                            | Command::SaveDraft { .. }
                            | Command::TargetDraft { .. }
                            | Command::Draft { .. }
                            | Command::Send { .. }
                    )
                {
                    return Err(Error::Denied.into());
                }
                self.runtime.block_on(self.terminal.invoke(command))
            }
        }
    }
}
fn read(env: &mut JNIEnv<'_>, data: &JByteArray<'_>) -> anyhow::Result<Profile> {
    anyhow::ensure!(env.get_array_length(data)? <= 8192, "身份文件超出上限");
    let raw = Zeroizing::new(env.convert_byte_array(data)?);
    Ok(serde_json::from_slice(&raw)?)
}

fn result(
    env: &mut JNIEnv<'_>,
    f: impl FnOnce(&mut JNIEnv<'_>) -> anyhow::Result<Value>,
) -> jstring {
    // Java 边界只返回固定错误说明，不把数据库、地址、令牌或异常上下文带入界面。
    let reply = catch_unwind(AssertUnwindSafe(|| f(env)));
    let value = match reply {
        Ok(Ok(data)) => json!({"ok":true,"data":data}),
        Ok(Err(err)) => {
            let reason = if let Some(e) = err.downcast_ref::<Error>() {
                e.to_string()
            } else if let Some(e) = err.downcast_ref::<Failure>() {
                e.to_string()
            } else {
                "操作未完成，请检查设备身份、权限与配对信息".to_string()
            };
            json!({"ok":false,"error":reason})
        }
        Err(_) => json!({"ok":false,"error":"本机服务异常，请重启应用"}),
    };
    env.new_string(value.to_string())
        .map(JString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "system" fn Java_com_coolzhu_lan_Native_prepare(
    mut env: JNIEnv,
    _obj: JObject,
    code: JString,
) -> jbyteArray {
    catch_unwind(AssertUnwindSafe(|| {
        let input: String = env.get_string(&code).ok()?.into();
        let bytes = prepare(&input).ok()?;
        env.byte_array_from_slice(&bytes)
            .ok()
            .map(JByteArray::into_raw)
    }))
    .ok()
    .flatten()
    .unwrap_or(std::ptr::null_mut())
}
#[no_mangle]
pub extern "system" fn Java_com_coolzhu_lan_Native_describe(
    mut env: JNIEnv,
    _obj: JObject,
    data: JByteArray,
) -> jstring {
    result(&mut env, |env| describe(&read(env, &data)?))
}
#[no_mangle]
pub extern "system" fn Java_com_coolzhu_lan_Native_open(
    mut env: JNIEnv,
    _obj: JObject,
    root: JString,
    data: JByteArray,
    online: jboolean,
) -> jstring {
    result(&mut env, |env| {
        let path: String = env.get_string(&root)?.into();
        let profile = read(env, &data)?;
        let info = describe(&profile)?;
        let mut state = CURRENT.lock().map_err(|_| Error::Missing)?;
        *state = None;
        *state = Some(Session::start(Path::new(&path), profile, online != 0)?);
        Ok(info)
    })
}
#[no_mangle]
pub extern "system" fn Java_com_coolzhu_lan_Native_request(
    mut env: JNIEnv,
    _obj: JObject,
    input: JString,
) -> jstring {
    result(&mut env, |env| {
        let data: String = env.get_string(&input)?.into();
        if data.len() > 128 * 1024 {
            return Err(Error::Invalid.into());
        }
        let action: Action = serde_json::from_str(&data)?;
        CURRENT
            .lock()
            .map_err(|_| Error::Missing)?
            .as_ref()
            .ok_or(Error::Missing)?
            .call(action)
    })
}
#[no_mangle]
pub extern "system" fn Java_com_coolzhu_lan_Native_release(_env: JNIEnv, _obj: JObject) {
    let _ = catch_unwind(|| {
        if let Ok(mut current) = CURRENT.lock() {
            *current = None
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offline_session_recovers_identity_but_cannot_connect_or_pair() {
        use coolzhu_lan::{pairing::Endpoint, transport::Certificate};
        let root = tempfile::tempdir().unwrap();
        let addr = "127.0.0.1:9998".parse::<std::net::SocketAddr>().unwrap();
        let cert = Certificate::generate(addr.ip()).unwrap();
        let endpoint = Endpoint::new(addr, &cert.der).unwrap();
        let profile = Profile::generate(endpoint.clone()).unwrap();
        let sealed_input = Zeroizing::new(serde_json::to_vec(&profile).unwrap());
        let device = profile.device().unwrap();
        for _ in 0..2 {
            let restored = serde_json::from_slice(&sealed_input).unwrap();
            let session = Session::start(root.path(), restored, false).unwrap();
            let local = session
                .call(Action::Call {
                    command: Command::Overview {},
                })
                .unwrap();
            assert_eq!(local["device"], device);
            assert_eq!(local["status"], "waiting");
            for action in [
                Action::Call {
                    command: Command::Sync {},
                },
                Action::Pair {
                    code: "".into(),
                    label: "phone".into(),
                    device: device.clone(),
                    trust: true,
                },
            ] {
                let error = session.call(action).unwrap_err();
                assert!(matches!(error.downcast_ref::<Error>(), Some(Error::Denied)));
            }
        }
        let different = Profile::generate(endpoint).unwrap();
        assert!(Session::start(root.path(), different, true).is_err());
    }

    #[test]
    fn bridge_rejects_external_actions_and_private_fields() {
        for input in [
            json!({"type":"call","command":{"op":"revoke","device":"admin"}}),
            json!({"type":"call","command":{"op":"overview","sql":"example"}}),
            json!({"type":"pair","code":"","label":"A","device":"id","trust":false,"workdir":"/"}),
        ] {
            assert!(serde_json::from_value::<Action>(input).is_err());
        }
        assert!(prepare("https://invalid.example/").is_err());
    }
}
