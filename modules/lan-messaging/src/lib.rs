//! 可信局域网 Hub 与终端适配。与主控制台不共享监听器或会话库。
pub mod api;
#[cfg(windows)]
pub mod desktop;
pub mod dispatch;
pub mod hub;
mod limits;
pub mod pairing;
pub mod terminal;
pub mod transport;
pub use lan_protocol as protocol;
