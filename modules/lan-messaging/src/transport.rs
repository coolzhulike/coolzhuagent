//! 可信 Hub 的 HTTPS/WSS 边界。使用证书固定与独立监听器，没有控制台透传。
use crate::{api::*, hub::Hub, protocol::*};
use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocketUpgrade},
        DefaultBodyLimit, State,
    },
    http::{header::AUTHORIZATION, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{client::conn::http1::SendRequest, Request};
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    service::TowerToHyperService,
};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName};
use serde::{de::DeserializeOwned, Serialize};
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{watch as shutdown, Mutex, Semaphore},
    task::{JoinHandle, JoinSet},
    time::timeout,
};
use tokio_rustls::{TlsAcceptor, TlsConnector};

const IO: Duration = Duration::from_secs(10);

pub fn private(ip: IpAddr) -> bool {
    ip.is_loopback() || matches!(ip,IpAddr::V4(v) if v.is_private() && v.octets()[3]!=255)
}

pub struct Certificate {
    pub der: Vec<u8>,
    pub key: Vec<u8>,
}
impl Certificate {
    pub fn generate(ip: IpAddr) -> anyhow::Result<Self> {
        anyhow::ensure!(private(ip), "仅接受本机或明确指定的私网地址");
        let created = rcgen::generate_simple_self_signed(vec![ip.to_string()])?;
        Ok(Self {
            der: created.cert.der().to_vec(),
            key: created.signing_key.serialize_der(),
        })
    }
    fn acceptor(&self) -> anyhow::Result<TlsAcceptor> {
        let cert = CertificateDer::from(self.der.clone());
        let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(self.key.clone()));
        let cfg = rustls::ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)?;
        Ok(TlsAcceptor::from(Arc::new(cfg)))
    }
}

fn status(err: Error) -> StatusCode {
    match err {
        Error::Identity => StatusCode::UNAUTHORIZED,
        Error::Denied => StatusCode::FORBIDDEN,
        Error::Stale => StatusCode::PRECONDITION_FAILED,
        Error::Conflict => StatusCode::CONFLICT,
        Error::Missing => StatusCode::FAILED_DEPENDENCY,
        Error::Invalid | Error::Format(_) => StatusCode::BAD_REQUEST,
        Error::Store(_) => StatusCode::SERVICE_UNAVAILABLE,
        Error::Rate => StatusCode::TOO_MANY_REQUESTS,
    }
}

pub(crate) fn token(headers: &HeaderMap) -> std::result::Result<String, StatusCode> {
    if headers.contains_key("origin")
        || headers.contains_key("cookie")
        || headers.get_all(AUTHORIZATION).iter().count() != 1
    {
        return Err(StatusCode::FORBIDDEN);
    }
    headers
        .get(AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|t| t.len() == 43 && id(t))
        .map(str::to_owned)
        .ok_or(StatusCode::UNAUTHORIZED)
}

pub(crate) async fn offload<T: Serialize + Send + 'static>(
    job: impl FnOnce() -> Result<T> + Send + 'static,
) -> Response {
    match tokio::task::spawn_blocking(job).await {
        Ok(Ok(value)) => Json(value).into_response(),
        Ok(Err(err)) => status(err).into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

async fn watch(
    State((hub, slots, mut stop)): State<(Hub, Arc<Semaphore>, shutdown::Receiver<()>)>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let Ok(credential) = token(&headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Ok(permit) = slots.try_acquire_owned() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    if hub.snapshot(&credential).is_err() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let mut changes = hub.changes.subscribe();
    ws.max_message_size(1024).max_frame_size(1024).on_upgrade(move|mut socket|async move{
        let _permit=permit;
        let expires=tokio::time::sleep(Duration::from_secs(300));
        tokio::pin!(expires);
        loop{
            tokio::select!{
                _=&mut expires=>break,
                _=stop.changed()=>break,
                item=socket.recv()=>if !matches!(item,Some(Ok(Message::Ping(_)|Message::Pong(_)))){break},
                change=changes.recv()=>{
                    let Ok(n)=change else{break};
                    if !hub.authorized(&credential,&n.room){continue}
                    let Ok(payload)=serde_json::to_string(&n) else{break};
                    if !matches!(timeout(IO,socket.send(Message::Text(payload.into()))).await,Ok(Ok(()))){break}
                }
            }
        }
    }).into_response()
}

fn action<I: DeserializeOwned + Send + 'static, O: Serialize + Send + 'static>(
    call: fn(&Hub, &str, &I) -> Result<O>,
) -> axum::routing::MethodRouter<Hub> {
    post(
        move |State(h): State<Hub>, headers: HeaderMap, Json(input): Json<I>| async move {
            let Ok(t) = token(&headers) else {
                return StatusCode::UNAUTHORIZED.into_response();
            };
            offload(move || call(&h, &t, &input)).await
        },
    )
}

fn router(hub: Hub, stop: shutdown::Receiver<()>, limits: Arc<crate::limits::Limits>) -> Router {
    let notifications = Router::new()
        .route("/lan/v1/watch", get(watch))
        .with_state((hub.clone(), Arc::new(Semaphore::new(64)), stop));
    Router::new()
        .route("/lan/v1/pair", action(Hub::request_pairing))
        .route("/lan/v1/contacts", action(|h, t, _: &()| h.contacts(t)))
        .route(
            "/lan/v1/rooms",
            action(|h, t, b: &NewRoom| h.create_room(t, &b.room, &b.title, &b.others, b.direct)),
        )
        .route(
            "/lan/v1/membership",
            action(|h, t, b: &Change| h.change_member(t, &b.room, &b.device, b.epoch, b.add)),
        )
        .route("/lan/v1/leave", action(Hub::leave))
        .route("/lan/v1/intent", action(Hub::intent))
        .route("/lan/v1/heartbeat", action(Hub::heartbeat))
        .route("/lan/v1/work", action(Hub::work))
        .route("/lan/v1/runs", action(Hub::report))
        .route("/lan/v1/status", action(Hub::status))
        .route("/lan/v1/activity", action(|h, t, _: &()| h.activity(t)))
        .route("/lan/v1/permission", action(Hub::permission))
        .route("/lan/v1/tasks", action(Hub::task))
        .route("/lan/v1/child", action(Hub::child))
        .route("/lan/v1/approval", action(Hub::approve))
        .route("/lan/v1/cancel", action(Hub::cancel))
        .route("/lan/v1/policy", action(Hub::set_policy))
        .route("/lan/v1/events", action(Hub::submit))
        .route("/lan/v1/changes", action(Hub::pull))
        .route("/lan/v1/acks", action(Hub::ack))
        .route("/lan/v1/state", action(|h, t, _: &()| h.snapshot(t)))
        .merge(notifications)
        .layer(DefaultBodyLimit::max(FRAME_MAX))
        .layer(axum::middleware::from_fn_with_state(
            limits,
            crate::limits::admission,
        ))
        .with_state(hub)
}

pub struct Listener {
    pub addr: SocketAddr,
    worker: JoinHandle<()>,
}
impl Listener {
    pub async fn close(mut self) {
        self.worker.abort();
        let _ = (&mut self.worker).await;
    }
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

pub async fn serve(hub: Hub, addr: SocketAddr, cert: &Certificate) -> anyhow::Result<Listener> {
    anyhow::ensure!(private(addr.ip()), "必须选择明确的本机或私网地址");
    serve_bound(hub, TcpListener::bind(addr).await?, cert).await
}
pub(crate) async fn serve_bound(
    hub: Hub,
    listener: TcpListener,
    cert: &Certificate,
) -> anyhow::Result<Listener> {
    let addr = listener.local_addr()?;
    anyhow::ensure!(private(addr.ip()), "请选择本机或私网地址");
    let tls = cert.acceptor()?;
    let (lifetime, stop) = shutdown::channel(());
    let limits = Arc::new(crate::limits::Limits::default());
    let routes = router(hub, stop, limits.clone());
    let worker = tokio::spawn(async move {
        // Hyper 升级后的连接已脱离 JoinSet，监听器关闭时也要让 WSS 退出。
        let _lifetime = lifetime;
        let mut clients = JoinSet::new();
        loop {
            tokio::select! {
                Some(_)=clients.join_next(),if !clients.is_empty()=>{},
                incoming=listener.accept()=>{
                    let Ok((tcp,peer))=incoming else{break};
                    if clients.len()>=96||!private(peer.ip())||!limits.admit(peer.ip(),false){continue}
                    let _=tcp.set_nodelay(true);
                    let service=TowerToHyperService::new(routes.clone().layer(axum::Extension(peer.ip())));
                    let tls=tls.clone();
                    clients.spawn(async move{
                        let Ok(Ok(conn))=timeout(IO,tls.accept(tcp)).await else{return};
                        let mut http=hyper::server::conn::http1::Builder::new();
                        http.timer(TokioTimer::new()).header_read_timeout(IO).max_headers(32);
                        let result=http.serve_connection(TokioIo::new(conn),service).with_upgrades();
                        let _=timeout(Duration::from_secs(120),result).await;
                    });
                }
            }
        }
    });
    Ok(Listener { addr, worker })
}

#[derive(Clone)]
pub struct Client {
    addr: SocketAddr,
    tls: TlsConnector,
    pinned: Arc<[u8]>,
    token: String,
    conn: Arc<Mutex<Option<SendRequest<Full<Bytes>>>>>,
}

#[derive(Debug)]
pub enum Failure {
    Refused(u16),
    Unknown,
}
impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(code) => write!(f, "对端拒绝 {code}"),
            Self::Unknown => write!(f, "投递状态未知，请查原记录"),
        }
    }
}
impl std::error::Error for Failure {}
impl Client {
    pub fn new(addr: SocketAddr, cert: &[u8], token: String) -> anyhow::Result<Self> {
        anyhow::ensure!(private(addr.ip()) && cert.len() <= 8192, "无效的本地目标");
        let mut roots = rustls::RootCertStore::empty();
        roots.add(CertificateDer::from(cert.to_vec()))?;
        let cfg = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_root_certificates(roots)
        .with_no_client_auth();
        Ok(Self {
            addr,
            tls: TlsConnector::from(Arc::new(cfg)),
            pinned: Arc::from(cert),
            token,
            conn: Default::default(),
        })
    }

    pub async fn connect(&self) -> anyhow::Result<tokio_rustls::client::TlsStream<TcpStream>> {
        let tcp = TcpStream::connect(self.addr).await?;
        tcp.set_nodelay(true)?;
        let name = ServerName::IpAddress(self.addr.ip().into());
        let stream = self.tls.connect(name, tcp).await?;
        let server = stream
            .get_ref()
            .1
            .peer_certificates()
            .and_then(|certs| certs.first());
        anyhow::ensure!(
            server.is_some_and(|c| c.as_ref() == self.pinned.as_ref()),
            "Hub 证书已改变"
        );
        Ok(stream)
    }

    pub async fn call<T: Serialize + Sync, R: DeserializeOwned>(
        &self,
        path: &str,
        request: &T,
    ) -> std::result::Result<R, Failure> {
        let data = serde_json::to_vec(request).map_err(|_| Failure::Refused(400))?;
        if data.len() > FRAME_MAX {
            return Err(Failure::Refused(413));
        }
        let request = Request::post(format!("/lan/v1/{path}"))
            .header("host", self.addr.to_string())
            .header("content-type", "application/json")
            .header(AUTHORIZATION, format!("Bearer {}", self.token))
            .body(Full::from(Bytes::from(data)))
            .map_err(|_| Failure::Refused(400))?;
        timeout(IO, async {
            let mut slot = self.conn.lock().await;
            let mut sender = match slot.take() {
                Some(sender) if !sender.is_closed() => sender,
                _ => {
                    let tls = self.connect().await.map_err(|_| Failure::Unknown)?;
                    let (sender, io) = hyper::client::conn::http1::handshake(TokioIo::new(tls))
                        .await
                        .map_err(|_| Failure::Unknown)?;
                    tokio::spawn(async move {
                        let _ = io.await;
                    });
                    sender
                }
            };
            // 读完上一个响应时驱动线程可能仍在回收连接。先等背压解除，禁止盲重发。
            sender.ready().await.map_err(|_| Failure::Unknown)?;
            let res = sender
                .send_request(request)
                .await
                .map_err(|_| Failure::Unknown)?;
            let code = res.status();
            let bytes = Limited::new(
                res.into_body(),
                if path == "state" {
                    PAGE_MAX * 8
                } else {
                    PAGE_MAX * 4
                },
            )
            .collect()
            .await
            .map_err(|_| Failure::Unknown)?
            .to_bytes();
            *slot = Some(sender);
            if code.is_client_error() {
                return Err(Failure::Refused(code.as_u16()));
            }
            if !code.is_success() {
                return Err(Failure::Unknown);
            }
            serde_json::from_slice(&bytes).map_err(|_| Failure::Unknown)
        })
        .await
        .map_err(|_| Failure::Unknown)?
    }
}
impl ChatTransport for Client {
    async fn send(&self, data: Envelope) -> std::result::Result<(), String> {
        self.call::<_, Received>(
            "events",
            &Submission {
                envelope: data,
                live: None,
            },
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
    }
}
