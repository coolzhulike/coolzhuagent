//! 断开监听 → 两端分别在本地事务排队 → 恢复 HTTPS → 补缺、回读、确认。
use anyhow::{ensure, Result};
use coolzhu_lan::{
    api::*,
    hub::Hub,
    protocol::{fixture::*, nonce, ChatTransport, EventStore, Identity, Replica},
    transport::{serve, Certificate, Client},
};
use std::{path::PathBuf, time::Instant};

#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let root = PathBuf::from(args.next().expect("需要一个新的实验目录"));
    let seed = args.next().unwrap_or("37".into()).parse()?;
    std::fs::create_dir(&root)?;
    let server = root.join("server.sqlite");
    let paths = [root.join("a.sqlite"), root.join("b.sqlite")];
    let keys = [
        Identity::open(&Identity::generate()?)?,
        Identity::open(&Identity::generate()?)?,
    ];
    let ids = [keys[0].device(), keys[1].device()];
    let tokens = [nonce()?, nonce()?];
    let hub = Hub::probe(&server)?;
    for i in 0..2 {
        let name = ["alice", "bob"][i];
        hub.enroll_local(&keys[i], name, name, &tokens[i])?;
    }
    hub.create_room(
        &tokens[0],
        ROOM,
        "LAN 对照",
        std::slice::from_ref(&ids[1]),
        false,
    )?;
    let address = "127.0.0.1:0".parse::<std::net::SocketAddr>()?;
    let cert = Certificate::generate(address.ip())?;
    let mut calls = Vec::new();
    let mut commits = Vec::new();
    let mut pages = Vec::new();
    let mut sync = Vec::new();
    let mut persisted = 0;
    let total = Instant::now();
    for (phase, (from, to)) in PHASES.iter().copied().enumerate() {
        let mut listener = None;
        if phase != 1 {
            listener = Some(serve(hub.clone(), address, &cert).await?)
        }
        let open = |i: usize| Replica::open(&paths[i], &ids[i]);
        let mut views = [open(0)?, open(1)?];
        let mut frames = Vec::new();
        for i in from..to {
            let t = Instant::now();
            frames.push(views[i % 2].queue(&keys[i % 2], sample(&ids[i % 2], i))?);
            commits.push(t.elapsed().as_micros());
        }
        if phase == 1 {
            drop(views);
            views = [open(0)?, open(1)?];
            for view in &views {
                ensure!(!view.pending(ROOM)?.is_empty());
            }
            listener = Some(serve(hub.clone(), address, &cert).await?);
        }
        let listener = listener.unwrap();
        let clients = [
            Client::new(listener.addr, &cert.der, tokens[0].clone())?,
            Client::new(listener.addr, &cert.der, tokens[1].clone())?,
        ];
        let t = Instant::now();
        for i in schedule(phase, seed) {
            let start = Instant::now();
            clients[i % 2]
                .send(frames[i - from].clone())
                .await
                .map_err(anyhow::Error::msg)?;
            calls.push(start.elapsed().as_micros());
        }
        for i in 0..2 {
            let mut after = views[i].cursor(ROOM)?;
            loop {
                let start = Instant::now();
                let page: Page = clients[i]
                    .call(
                        "changes",
                        &Pull {
                            room: ROOM.into(),
                            after,
                        },
                    )
                    .await?;
                after = views[i].apply_page(ROOM, after, &page.items)?;
                clients[i]
                    .call::<_, ()>(
                        "acks",
                        &Ack {
                            room: ROOM.into(),
                            position: after,
                            read: false,
                        },
                    )
                    .await?;
                persisted += page.items.len();
                pages.push(start.elapsed().as_micros());
                if !page.more {
                    break;
                }
            }
            ensure!(views[i].pending(ROOM)?.is_empty());
        }
        sync.push(t.elapsed().as_millis());
        let observed: Snapshot = clients[0].call("state", &()).await?;
        ensure!(observed.rooms[0]
            .members
            .iter()
            .all(|m| m.durable == to as i64 && m.read == 0));
        drop(clients);
        listener.close().await;
    }
    drop(hub);
    let reopened = Hub::open(&server)?;
    let re = Instant::now();
    let host = reopened.snapshot(&tokens[0])?;
    ensure!(host.rooms[0]
        .members
        .iter()
        .all(|m| m.durable == COUNT as i64 && m.read == 0));
    let mut digests = Vec::new();
    for i in 0..2 {
        digests.push(verify_history(
            &Replica::open(&paths[i], &ids[i])?,
            [&ids[0], &ids[1]],
        )?);
    }
    ensure!(digests[0] == digests[1] && persisted == COUNT * 2);
    println!(
        "{}",
        serde_json::json!({"transport":"hub-tls13","seed":seed,"unique":COUNT,"copies":persisted,
        "digest":digests[0],"queue":timings(&mut commits),"submit":timings(&mut calls),"page_ack":timings(&mut pages),
        "phase_sync_ms":sync,"restart_verify_ms":re.elapsed().as_millis(),"total_ms":total.elapsed().as_millis()})
    );
    Ok(())
}
