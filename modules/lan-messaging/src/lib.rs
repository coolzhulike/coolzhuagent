//! 可信局域网 Hub 与终端适配。与主控制台不共享监听器或会话库。
pub mod api;
#[cfg(windows)]
pub mod desktop;
pub mod dispatch;
pub mod hub;
// 只引入现有的可移植核心判决，不把整套 Windows runtime 链接进手机。
#[cfg(not(target_os="android"))]
#[rustfmt::skip]
#[path = "../../core-runtime/packages/core-runtime/src/submission_dedup.rs"]
pub mod submission_dedup;
#[cfg(not(target_os = "android"))]
pub mod host;
mod limits;
pub mod pairing;
pub mod terminal;
pub mod transport;
pub use lan_protocol as protocol;
