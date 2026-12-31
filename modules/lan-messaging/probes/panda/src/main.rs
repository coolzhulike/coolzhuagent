//! 固定加密 Space 的回环验证程序。只接收输出目录、种子和可选的批量开关，不接受外部地址或真实身份。
use anyhow::{Context, Result, anyhow, ensure};
use futures_util::StreamExt;
use lan_protocol::{ChatTransport, Envelope, EventStore, Identity, Replica, fixture::*, nonce};
use p2panda::{
    AccessLevel, Credentials, EndpointAddr, Hash, Node, VerifyingKey,
    network::MdnsDiscoveryMode,
    spaces::{Space, SpaceSubscription},
    streams::StreamEvent,
};
use p2panda_net::{
    AddressBook,
    addrs::{NodeInfo, TrustedTransportInfo},
    utils::from_verifying_key,
};
use p2panda_store::sqlite::SqliteStoreBuilder;
use serde::{Deserialize, Serialize};
use std::{
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tokio::{sync::mpsc, time::timeout};

#[derive(Serialize, Deserialize, Debug)]
enum Wire {
    Data(Envelope),
    Batch(Vec<Envelope>),
    Durable { phase: u8, count: usize },
}

struct ProbeSpace(Space<Wire>);
impl ChatTransport for ProbeSpace {
    async fn send(&self, data: Envelope) -> std::result::Result<(), String> {
        self.0
            .publish(Wire::Data(data))
            .await
            .map_err(|e| e.to_string())?
            .await
            .map_err(|e| e.to_string())
    }
}

struct Pair {
    root: PathBuf,
    keys: [Identity; 2],
    creds: [Vec<u8>; 2],
    ports: [u16; 2],
    batch: bool,
    network: [u8; 32],
}

impl Pair {
    fn create(root: &Path, batch: bool) -> Result<Self> {
        let listeners = [
            UdpSocket::bind("127.0.0.1:0")?,
            UdpSocket::bind("127.0.0.1:0")?,
        ];
        let ports = [
            listeners[0].local_addr()?.port(),
            listeners[1].local_addr()?.port(),
        ];
        drop(listeners);
        let pair = Pair {
            root: root.to_owned(),
            keys: [
                Identity::open(&Identity::generate()?)?,
                Identity::open(&Identity::generate()?)?,
            ],
            creds: [
                serde_json::to_vec(&Credentials::generate())?,
                serde_json::to_vec(&Credentials::generate())?,
            ],
            ports,
            batch,
            network: Hash::digest(nonce()?).into(),
        };
        Ok(pair)
    }

    fn path(&self, i: usize) -> PathBuf {
        self.root.join(format!("view-{i}.sqlite"))
    }
    fn view(&self, i: usize) -> Result<Replica> {
        Ok(Replica::open(&self.path(i), &self.keys[i].device())?)
    }
    fn credentials(&self, i: usize) -> Result<Credentials> {
        Ok(serde_json::from_slice(&self.creds[i])?)
    }
    async fn node(&self, i: usize) -> Result<Node> {
        let path = self.root.join(format!("node-{i}.db"));
        let store = SqliteStoreBuilder::new()
            .database_url(&format!(
                "sqlite://{}",
                path.to_string_lossy().replace('\\', "/")
            ))
            .build()
            .await?;
        // 使用公开地址簿接口预置已核对的回环对端，不向发现服务发布地址。
        let book = AddressBook::builder().store(store.clone()).spawn().await?;
        let remote = self.credentials(1 - i)?.verifying_key();
        let addr = EndpointAddr::new(from_verifying_key(remote))
            .with_ip_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, self.ports[1 - i])));
        let mut peer = NodeInfo::new(remote).bootstrap();
        peer.update_transports(TrustedTransportInfo::from(addr).into())?;
        book.insert_node_info(peer).await?;
        let credentials = self.credentials(i)?;
        let expected = credentials.verifying_key();
        let node = p2panda::builder()
            .database_pool(store.pool().clone())
            .credentials(credentials)
            .network_id(self.network)
            .mdns_mode(MdnsDiscoveryMode::Disabled)
            .bind_ip_v4(Ipv4Addr::LOCALHOST)
            .bind_port_v4(self.ports[i])
            .bind_ip_v6(Ipv6Addr::LOCALHOST)
            .bind_port_v6(0)
            .spawn()
            .await?;
        ensure!(node.id() == expected, "节点身份发生变化");
        Ok(node)
    }
}

fn drain(mut stream: SpaceSubscription<Wire>, remote: VerifyingKey) -> mpsc::Receiver<Wire> {
    let (tx, rx) = mpsc::channel(1024);
    tokio::spawn(async move {
        while let Some(event) = stream.next().await {
            if let StreamEvent::Processed { operation, .. } = event {
                if operation.author() != remote {
                    continue;
                }
                let wire = match operation.message() {
                    Wire::Data(data) => Wire::Data(data.clone()),
                    Wire::Batch(items) => {
                        if !(1..=4).contains(&items.len()) {
                            break;
                        }
                        for data in items {
                            if tx.send(Wire::Data(data.clone())).await.is_err() {
                                return;
                            }
                        }
                        continue;
                    }
                    Wire::Durable { phase, count } => Wire::Durable {
                        phase: *phase,
                        count: *count,
                    },
                };
                if tx.send(wire).await.is_err() {
                    break;
                }
            }
        }
    });
    rx
}

async fn join(
    pair: &Pair,
    existing: Option<Hash>,
) -> Result<([Node; 2], Hash, [ProbeSpace; 2], [mpsc::Receiver<Wire>; 2])> {
    let (a, b) = tokio::try_join!(pair.node(0), pair.node(1))?;
    let (sa, rx_a) = if let Some(id) = existing {
        let (space, stream) = a.space::<Wire>(id).await?;
        (space.joined().await?, stream)
    } else {
        a.create_space::<Wire>().await?
    };
    let id = sa.id();
    let (pending, rx_b) = b.space::<Wire>(id).await?;
    let rx = [drain(rx_a, b.id()), drain(rx_b, a.id())];
    if existing.is_none() {
        let get_member = async {
            loop {
                if let Ok(me) = b.me().await {
                    return me;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        let member = timeout(Duration::from_secs(6), get_member)
            .await
            .context("无可用成员密钥包")?;
        a.register_member(member).await?;
        sa.add(b.id(), AccessLevel::Write).await?;
    }
    let sb = timeout(Duration::from_secs(30), pending.joined())
        .await
        .context("回环成员未加入加密空间")??;
    Ok(([a, b], id, [ProbeSpace(sa), ProbeSpace(sb)], rx))
}

#[derive(Default)]
struct Report {
    queue: Vec<u128>,
    publish: Vec<u128>,
    persist: Vec<u128>,
    sync: Vec<u128>,
    joins: Vec<u128>,
    acks: usize,
}

async fn phase(
    pair: &Pair,
    state: Option<Hash>,
    phase: usize,
    seed: u32,
    report: &mut Report,
) -> Result<Hash> {
    let started = Instant::now();
    let prior = if phase != 1 {
        Some(join(pair, state).await?)
    } else {
        None
    };
    let mut join_ms = started.elapsed().as_millis();
    let (from, to) = PHASES[phase];
    let frames = {
        let mut views = [pair.view(0)?, pair.view(1)?];
        let mut frames = Vec::new();
        for n in from..to {
            let t = Instant::now();
            let i = n % 2;
            frames.push(views[i].queue(&pair.keys[i], sample(&pair.keys[i].device(), n))?);
            report.queue.push(t.elapsed().as_micros());
        }
        frames
    };
    let (_nodes, id, spaces, mut streams) = match prior {
        Some(joined) => joined,
        None => {
            for i in 0..2 {
                ensure!(!pair.view(i)?.pending(ROOM)?.is_empty())
            }
            let start = Instant::now();
            let joined = join(pair, state).await?;
            join_ms = start.elapsed().as_millis();
            joined
        }
    };
    report.joins.push(join_ms);
    let mut views = [pair.view(0)?, pair.view(1)?];
    let start = Instant::now();
    // 固定合成夹具下单独测量积压补传。每份签名和每次持久化仍独立验证。
    let mut pending = [Vec::new(), Vec::new()];
    for n in schedule(phase, seed) {
        let i = n % 2;
        let message = frames[n - from].clone();
        let t = Instant::now();
        if pair.batch {
            pending[i].push(message);
            if pending[i].len() < 4 {
                continue;
            }
            let batch = std::mem::take(&mut pending[i]);
            spaces[i].0.publish(Wire::Batch(batch)).await?.await?;
        } else {
            spaces[i].send(message).await.map_err(anyhow::Error::msg)?;
        }
        report.publish.push(t.elapsed().as_micros());
    }
    for (i, remaining) in pending.into_iter().enumerate() {
        if !remaining.is_empty() {
            let t = Instant::now();
            spaces[i].0.publish(Wire::Batch(remaining)).await?.await?;
            report.publish.push(t.elapsed().as_micros());
        }
    }
    let mut count = [from + (to - from) / 2; 2];
    let mut received = [0; 2];
    for i in 0..2 {
        let local = pair.keys[i].device();
        let peer = pair.keys[1 - i].public();
        while count[i] < to {
            let wire = timeout(Duration::from_secs(30), streams[i].recv())
                .await
                .with_context(|| format!("未收齐，设备 {i} 已入库 {}/{}", count[i], to))?
                .ok_or_else(|| anyhow!("对端流提前关闭"))?;
            if let Wire::Data(frame) = wire {
                let t = Instant::now();
                if views[i].persist(&local, 0, &frame, &peer)? {
                    count[i] += 1;
                }
                report.persist.push(t.elapsed().as_micros());
            }
        }
        // 先提交并从独立连接读回，再发送应用层确认。库的自动确认不代表应用持久化。
        let rows = pair.view(i)?.history(ROOM, COUNT + 1)?;
        ensure!(rows.len() == to);
        for event in rows {
            let n = event.event_id.trim_start_matches("m-").parse::<usize>()?;
            ensure!(n < to && event == sample(&pair.keys[n % 2].device(), n));
        }
        spaces[i]
            .0
            .publish(Wire::Durable {
                phase: phase as u8,
                count: to,
            })
            .await?
            .await?;
    }
    for i in 0..2 {
        while received[i] == 0 {
            match timeout(Duration::from_secs(30), streams[i].recv())
                .await
                .context("未获得持久化确认")?
            {
                Some(Wire::Durable { phase: p, count: c }) if phase as u8 == p && c == to => {
                    received[i] = c;
                    report.acks += 1;
                    for n in (from + i..to).step_by(2) {
                        views[i].settle(
                            ROOM,
                            &format!("m-{n:04}"),
                            &frames[n - from].body,
                            "accepted",
                        )?;
                    }
                    ensure!(views[i].pending(ROOM)?.is_empty())
                }
                Some(_) => continue,
                None => return Err(anyhow!("确认流关闭")),
            }
        }
    }
    report.sync.push(start.elapsed().as_millis());
    if phase == 2 {
        spaces[0].0.remove(_nodes[1].id()).await?;
        ensure!(
            spaces[0].0.members().await?.len() == 1,
            "移除后仍有其他成员"
        );
        // 在被移除节点的本地授权视图生效前不将移除当作已确认。
        timeout(Duration::from_secs(20), async {
            loop {
                let gone = spaces[1]
                    .0
                    .members()
                    .await
                    .map(|ms| !ms.iter().any(|(m, _)| *m == _nodes[1].id()))
                    .unwrap_or(false);
                if gone {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .context("对端未确认移除")?;
        ensure!(
            spaces[1]
                .0
                .publish(Wire::Durable {
                    phase: 3,
                    count: to
                })
                .await
                .is_err(),
            "已撤销节点仍可发布"
        );
    }
    for space in spaces {
        space.0.close().await?;
    }
    Ok(id)
}

fn run(root: &Path, seed: u32, batch: bool) -> Result<serde_json::Value> {
    std::fs::create_dir(root)?;
    let pair = Pair::create(root, batch)?;
    let mut report = Report::default();
    let mut existing = None;
    let start = Instant::now();
    for index in 0..3 {
        // 每个阶段销毁整个运行时，避免旧连接或后台同步掩盖重启后的缺口。
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .worker_threads(4)
            .thread_stack_size(16 * 1024 * 1024)
            .build()?;
        let result = runtime.block_on(async {
            timeout(
                Duration::from_secs(180),
                phase(&pair, existing, index, seed, &mut report),
            )
            .await
        });
        runtime.shutdown_timeout(Duration::from_secs(5));
        existing = Some(
            result
                .context("本轮超时")?
                .with_context(|| format!("第 {} 阶段", index + 1))?,
        );
        eprintln!(
            "完成阶段 {}，已收到 {} 份持久化确认",
            index + 1,
            report.acks
        );
    }
    let re = Instant::now();
    let ids = [pair.keys[0].device(), pair.keys[1].device()];
    let views = [pair.view(0)?, pair.view(1)?];
    let first = verify_history(&views[0], [&ids[0], &ids[1]])?;
    let second = verify_history(&views[1], [&ids[0], &ids[1]])?;
    ensure!(first == second && report.acks == 6);
    Ok(
        serde_json::json!({"transport":"p2panda-space","max_batch":if batch{4}else{1},"seed":seed,"unique":COUNT,"copies":COUNT*2,
        "digest":first,"queue":timings(&mut report.queue),"publish":timings(&mut report.publish),
        "persist":timings(&mut report.persist),"phase_sync_ms":report.sync,"join_ms":report.joins,
        "acks":report.acks,"restart_verify_ms":re.elapsed().as_millis(),"total_ms":start.elapsed().as_millis()}),
    )
}

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let path = args.next().context("需要新的实验目录")?;
    let seed = args.next().unwrap_or("37".into()).parse()?;
    let batch = match args.next().as_deref() {
        None => false,
        Some("--batch") => true,
        _ => return Err(anyhow!("未知选项")),
    };
    ensure!(args.next().is_none());
    // MSVC 调试构建时编译器会为嵌套的加密 Space Future 保留较大的栈帧。
    let measured = std::thread::Builder::new()
        .stack_size(32 * 1024 * 1024)
        .spawn(move || run(Path::new(&path), seed, batch))?
        .join()
        .map_err(|_| anyhow!("探针运行异常"))??;
    println!("{measured}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // 小负载也要实际加入一次加密空间，避免仅通过编译就把节点互通视为成功。
    #[test]
    fn encrypted_round_trip_from_bound_peer() -> Result<()> {
        std::thread::Builder::new()
            .stack_size(32 * 1024 * 1024)
            .spawn(|| -> Result<()> {
                let dir = tempfile::tempdir()?;
                let pair = Pair::create(dir.path(), false)?;
                let runtime = tokio::runtime::Builder::new_multi_thread()
                    .enable_all()
                    .worker_threads(4)
                    .thread_stack_size(16 * 1024 * 1024)
                    .build()?;
                let result = runtime.block_on(timeout_join(&pair));
                runtime.shutdown_timeout(Duration::from_secs(5));
                result
            })?
            .join()
            .map_err(|_| anyhow!("启动回环测试失败"))?
    }

    async fn timeout_join(pair: &Pair) -> Result<()> {
        timeout(Duration::from_secs(60), async {
            let (_nodes, _id, spaces, mut streams) = join(pair, None).await?;
            for i in 0..2 {
                let event = sample(&pair.keys[i].device(), i);
                let signed = pair.keys[i].seal(&event)?;
                spaces[i].send(signed).await.map_err(anyhow::Error::msg)?;
                let Some(Wire::Data(received)) = streams[1 - i].recv().await else {
                    return Err(anyhow!("缺少对端消息"));
                };
                ensure!(received.open(&pair.keys[i].public())? == event);
                ensure!(received.open(&pair.keys[1 - i].public()).is_err());
            }
            for space in spaces {
                space.0.close().await?;
            }
            Ok(())
        })
        .await
        .context("双向传输超时")?
    }
}
