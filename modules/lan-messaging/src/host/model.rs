//! 唯一模型出口。只向本机固定路径发送用户明确选择的文本，不随请求携带工具和认证头。
use super::*;
use axum::body::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::{client::conn::http1, Request, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use tokio::{net::TcpStream, sync::watch};

#[derive(Debug)]
pub(super) enum End {
    Complete(String, Option<Usage>),
    Failed(Option<Usage>),
    Unknown,
}

pub(super) async fn infer(config: &Config, text: String, progress: watch::Sender<String>) -> End {
    let addr = (std::net::Ipv4Addr::LOCALHOST, config.port);
    let Ok(socket) = TcpStream::connect(addr).await else {
        return End::Failed(None);
    };
    let Ok((mut sender, conn)) = http1::handshake(TokioIo::new(socket)).await else {
        return End::Failed(None);
    };
    let io = tokio::spawn(conn);
    // 超时、断网或关闭宿主导致推理 future 被丢弃时，也关闭连接驱动。
    struct Driver(tokio::task::AbortHandle);
    impl Drop for Driver {
        fn drop(&mut self) {
            self.0.abort()
        }
    }
    let _driver = Driver(io.abort_handle());
    let body = json!({
        "model":config.model, "messages":[{"role":"user","content":text}],
        "max_tokens":512,"temperature":0,"stream":true,"stream_options":{"include_usage":true}
    });
    let request = Request::post("/v1/chat/completions")
        .header("host", format!("127.0.0.1:{}", config.port))
        .header("content-type", "application/json")
        .header("connection", "close")
        .body(Full::new(Bytes::from(body.to_string())))
        .expect("固定 HTTP 请求");
    let result = async {
        let res = sender.send_request(request).await.map_err(|_| ())?;
        if res.status() != StatusCode::OK {
            return Ok(End::Failed(None));
        }
        let mut body = res.into_body();
        let mut parser = StreamParser::default();
        while let Some(frame) = body.frame().await {
            let frame = frame.map_err(|_| ())?;
            if let Some(bytes) = frame.data_ref() {
                parser.add(bytes, &progress)?;
                if parser.done {
                    break;
                }
            }
        }
        parser.end()
    }
    .await;
    // 同步等待专用 HTTP 连接退出，不转发 Location 或 provider 的错误正文。
    io.abort();
    let _ = io.await;
    result.unwrap_or(End::Unknown)
}

enum Finish {
    Stop,
    Length,
}

#[derive(Default)]
struct StreamParser {
    received: usize,
    line: Vec<u8>,
    reply: String,
    finish: Option<Finish>,
    usage: Option<Usage>,
    done: bool,
}

impl StreamParser {
    fn add(
        &mut self,
        bytes: &[u8],
        progress: &watch::Sender<String>,
    ) -> std::result::Result<(), ()> {
        self.received = self.received.saturating_add(bytes.len());
        if self.received > 1024 * 1024 {
            return Err(());
        }
        for &byte in bytes {
            if byte != b'\n' {
                if self.line.len() >= 65536 {
                    return Err(());
                }
                self.line.push(byte);
                continue;
            }
            let raw = std::mem::take(&mut self.line);
            let line = std::str::from_utf8(&raw).map_err(|_| ())?.trim();
            if line.is_empty() || line.starts_with(':') {
                continue;
            }
            let data = line.strip_prefix("data:").ok_or(())?.trim();
            if self.done {
                return Err(());
            }
            if data == "[DONE]" {
                self.done = true;
                continue;
            }
            let value: Value = serde_json::from_str(data).map_err(|_| ())?;
            if !value["error"].is_null() {
                return Err(());
            }
            if !value["usage"].is_null() {
                let usage = &value["usage"];
                let input =
                    u32::try_from(usage["prompt_tokens"].as_u64().ok_or(())?).map_err(|_| ())?;
                let output = u32::try_from(usage["completion_tokens"].as_u64().ok_or(())?)
                    .map_err(|_| ())?;
                self.usage = Some(Usage { input, output });
            }
            let choices = value["choices"].as_array().ok_or(())?;
            if choices.is_empty() {
                continue;
            }
            if choices.len() != 1 || self.finish.is_some() {
                return Err(());
            }
            let choice = &choices[0];
            let delta = &choice["delta"];
            if !delta["tool_calls"].is_null() || !delta["function_call"].is_null() {
                return Err(());
            }
            if let Some(piece) = delta["content"].as_str() {
                if self.reply.len() + piece.len() > TEXT_LIMIT || piece.contains('\0') {
                    return Err(());
                }
                self.reply.push_str(piece);
                let lower = self.reply.to_ascii_lowercase();
                if [
                    "<think",
                    "</think",
                    "<analysis",
                    "<tool_call",
                    "<|channel|>analysis",
                ]
                .iter()
                .any(|marker| lower.contains(marker))
                {
                    return Err(());
                }
                if !piece.is_empty() {
                    progress.send_replace(self.reply.clone());
                }
            }
            if !choice["finish_reason"].is_null() {
                self.finish = Some(match choice["finish_reason"].as_str() {
                    Some("stop") => Finish::Stop,
                    Some("length") => Finish::Length,
                    _ => return Err(()),
                });
            }
        }
        Ok(())
    }
    fn end(self) -> std::result::Result<End, ()> {
        if !self.done {
            return Err(());
        }
        match self.finish {
            Some(Finish::Stop) if !self.reply.trim().is_empty() => {
                Ok(End::Complete(self.reply, self.usage))
            }
            // 限长终止后仍会收到用量帧。只有读到完整流尾才能确认已停止，截断的文字不能签发。
            Some(Finish::Length) => Ok(End::Failed(self.usage)),
            _ => Err(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_utf8_and_control_tokens_cannot_become_new_requests() {
        let (tx, rx) = watch::channel(String::new());
        let mut s = StreamParser::default();
        let data="data: {\"choices\":[{\"delta\":{\"content\":\"问好\",\"reasoning_content\":\"不应上传\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
        for part in data.as_bytes().chunks(3) {
            s.add(part, &tx).unwrap()
        }
        assert_eq!(rx.borrow().as_str(), "问好");
        assert!(matches!(s.end(),Ok(End::Complete(text,None)) if text=="问好"));
        for delta in [
            json!({"content":"<think>private"}),
            json!({"tool_calls":[{"name":"x"}]}),
            json!({"function_call":{"name":"x"}}),
            json!({"content":"x".repeat(TEXT_LIMIT+1)}),
        ] {
            let mut p = StreamParser::default();
            let frame = format!("data: {}\n", json!({"choices":[{"delta":delta}]}));
            assert!(p.add(frame.as_bytes(), &tx).is_err());
        }
        assert_eq!(rx.borrow().as_str(), "问好");
    }

    #[test]
    fn truncated_stream_missing_end_or_body_limits_never_succeed() {
        let (tx, _) = watch::channel(String::new());
        let mut p = StreamParser::default();
        assert!(p.add(&vec![b'a'; 65537], &tx).is_err());
        let mut p = StreamParser::default();
        p.add(
            b"data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n",
            &tx,
        )
        .unwrap();
        assert!(p.end().is_err());
        let mut p = StreamParser::default();
        p.add(b"data: [DONE]\n", &tx).unwrap();
        assert!(p.end().is_err());
    }
}
