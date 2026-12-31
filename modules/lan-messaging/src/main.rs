#[cfg(windows)]
#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() -> anyhow::Result<()> {
    coolzhu_lan::desktop::run().await
}
#[cfg(not(windows))]
fn main() {
    eprintln!("本机面板需要 Windows，Android 请使用独立应用。");
    std::process::exit(2);
}
