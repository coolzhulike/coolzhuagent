//! 配对前按来源限流，配对后按设备凭据限制同时拉取。记录短期失效且有总量上界。
use crate::{protocol::digest, transport::token};
use axum::{
    extract::{Request, State},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
    Extension,
};
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

#[derive(Default)]
pub(crate) struct Limits {
    ips: Mutex<HashMap<IpAddr, Window>>,
    reads: Mutex<HashMap<String, Weak<Semaphore>>>,
}

struct Window {
    start: Instant,
    connects: u32,
    pairs: u32,
}

impl Limits {
    pub(crate) fn admit(&self, ip: IpAddr, pair: bool) -> bool {
        let Ok(mut ips) = self.ips.lock() else {
            return false;
        };
        ips.retain(|_, w| w.start.elapsed() < Duration::from_secs(60));
        if ips.len() >= 256 && !ips.contains_key(&ip) {
            return false;
        }
        let row = ips.entry(ip).or_insert_with(|| Window {
            start: Instant::now(),
            connects: 0,
            pairs: 0,
        });
        let (counter, allowed) = if pair {
            (&mut row.pairs, 16)
        } else {
            (&mut row.connects, 240)
        };
        if *counter >= allowed {
            return false;
        }
        *counter += 1;
        true
    }
    fn reader(&self, key: &str) -> Option<tokio::sync::OwnedSemaphorePermit> {
        let mut entries = self.reads.lock().ok()?;
        entries.retain(|_, v| v.strong_count() > 0);
        let k = digest(key);
        let slots = entries
            .get(&k)
            .and_then(Weak::upgrade)
            .unwrap_or_else(|| Arc::new(Semaphore::new(4)));
        entries.insert(k, Arc::downgrade(&slots));
        slots.try_acquire_owned().ok()
    }
}

pub(crate) async fn admission(
    State(limits): State<Arc<Limits>>,
    Extension(peer): Extension<IpAddr>,
    request: Request,
    next: Next,
) -> Response {
    let Ok(key) = token(request.headers()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let _read = match request.uri().path() {
        "/lan/v1/pair" if !limits.admit(peer, true) => {
            return StatusCode::TOO_MANY_REQUESTS.into_response()
        }
        "/lan/v1/changes" => {
            let Some(guard) = limits.reader(&key) else {
                return StatusCode::TOO_MANY_REQUESTS.into_response();
            };
            Some(guard)
        }
        _ => None,
    };
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quotas_are_separate_and_drop_permits() {
        let gate = Limits::default();
        let ip = "127.0.0.1".parse().unwrap();
        for _ in 0..16 {
            assert!(gate.admit(ip, true));
        }
        assert!(!gate.admit(ip, true));
        assert!(gate.admit(ip, false));
        assert!(gate.admit("127.0.0.2".parse().unwrap(), true));
        gate.ips.lock().unwrap().get_mut(&ip).unwrap().start -= Duration::from_secs(61);
        assert!(gate.admit(ip, true));
        let readers: Vec<_> = (0..4).map(|_| gate.reader("one").unwrap()).collect();
        assert!(gate.reader("one").is_none());
        assert!(gate.reader("two").is_some());
        drop(readers);
        assert!(gate.reader("one").is_some());
    }
}
