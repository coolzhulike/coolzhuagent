use super::*;
use crate::{protocol::Error, transport::Failure};
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use tokio::net::TcpListener;
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

#[derive(Clone)]
struct Gate {
    host: String,
    origin: String,
    credential: String,
}
fn equals(headers: &HeaderMap, name: &str, expected: &str) -> bool {
    headers.get_all(name).iter().count() == 1
        && headers
            .get(name)
            .is_some_and(|v| v.as_bytes() == expected.as_bytes())
}
impl Gate {
    fn check(&self, h: &HeaderMap, local: bool) -> bool {
        equals(h, "host", &self.host)
            && !h.contains_key(header::COOKIE)
            && (!local
                || (equals(h, "origin", &self.origin)
                    && equals(h, "authorization", &self.credential)))
    }
}
async fn protect(State(gate): State<Gate>, req: Request, next: Next) -> Response {
    if !gate.check(req.headers(), req.uri().path() == "/local") || req.uri().query().is_some() {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = next.run(req).await;
    let h = response.headers_mut();
    h.insert(header::CONTENT_SECURITY_POLICY,header::HeaderValue::from_static(
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"));
    h.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    h.insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    response
}
async fn local(State(app): State<Arc<App>>, Json(action): Json<Action>) -> Response {
    match app.handle(action).await {
        Ok(data) => Json(data).into_response(),
        Err(error) => {
            let msg = if let Some(e) = error.downcast_ref::<Error>() {
                e.to_string()
            } else if let Some(e) = error.downcast_ref::<Failure>() {
                e.to_string()
            } else if error.is::<std::io::Error>() {
                "请检查选定的本机地址、端口占用和可用磁盘空间".to_string()
            } else {
                "操作未完成，请检查身份、授权、设备名和配对信息".to_string()
            };
            (StatusCode::BAD_REQUEST, Json(json!({"error":msg}))).into_response()
        }
    }
}
fn open(url: &str) -> anyhow::Result<()> {
    let text: Vec<u16> = url.encode_utf16().chain([0]).collect();
    // URL 仅由本进程绑定的回环地址和随机令牌组成，不执行用户输入或调用命令解释器。
    let status = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::core::w!("open"),
            text.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    anyhow::ensure!(status as usize > 32, "无法启动本机浏览器");
    Ok(())
}

pub(super) async fn serve_panel(app: Arc<App>, print: bool) -> anyhow::Result<()> {
    let socket = TcpListener::bind("127.0.0.1:0").await?;
    let host = socket.local_addr()?.to_string();
    let key = nonce()?;
    let origin = format!("http://{host}");
    let url = format!("{origin}/#{key}");
    let gate = Gate {
        host,
        origin,
        credential: format!("Bearer {key}"),
    };
    let routes = Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../../web/index.html")) }),
        )
        .route(
            "/lan.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../../web/lan.css"),
                )
            }),
        )
        .route(
            "/host.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/host.js"),
                )
            }),
        )
        .route(
            "/agents.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/agents.js"),
                )
            }),
        )
        .route(
            "/tasks.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/tasks.js"),
                )
            }),
        )
        .route(
            "/lan.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/lan.js"),
                )
            }),
        )
        .route("/local", post(local))
        .layer(DefaultBodyLimit::max(128 * 1024))
        .layer(middleware::from_fn_with_state(gate, protect))
        .with_state(app.clone());
    if print {
        println!("{url}");
    } else {
        open(&url)?;
    }
    let stop = async move {
        tokio::select! {_=app.stop.notified()=>{},_=tokio::signal::ctrl_c()=>{}}
        app.stop_agent().await;
    };
    axum::serve(socket, routes)
        .with_graceful_shutdown(stop)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn origin_token_and_host_are_all_required() {
        let gate = Gate {
            host: "127.0.0.1:4510".into(),
            origin: "http://127.0.0.1:4510".into(),
            credential: "Bearer session".into(),
        };
        let mut h = HeaderMap::new();
        h.insert("host", gate.host.parse().unwrap());
        assert!(gate.check(&h, false));
        assert!(!gate.check(&h, true));
        h.insert("authorization", gate.credential.parse().unwrap());
        h.insert("origin", gate.origin.parse().unwrap());
        assert!(gate.check(&h, true));
        for (name, value) in [
            ("cookie", "x=y"),
            ("origin", "null"),
            ("host", "local.invalid"),
            ("authorization", "Bearer other"),
        ] {
            let mut wrong = h.clone();
            wrong.insert(name, value.parse().unwrap());
            assert!(!gate.check(&wrong, true));
        }
        h.append("authorization", gate.credential.parse().unwrap());
        assert!(!gate.check(&h, true));
    }
}
