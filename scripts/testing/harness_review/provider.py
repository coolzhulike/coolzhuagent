"""本机固定 GGUF 的一次性实验服务。禁用 UI 和工具，不读取用户会话或提供商配置。"""
from __future__ import annotations

from http.client import HTTPException
import json
import os
import secrets
import socket
import subprocess
import tempfile
import time
import urllib.request
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from ..review_resources import checked

MODEL = "Qwen/Qwen2.5-0.5B-Instruct-GGUF@9217f5db79a29953eb74d5343926648285ec7e67"
DIGEST = "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db"
CONFIG = {"model": MODEL, "sha256": DIGEST, "quant": "Q4_K_M", "server": "llama.cpp-b9637",
          "ctx": 2048, "seed": 37, "temperature": 0, "max_tokens": 4, "threads": 4, "gpu_layers": 0,
          "parallel": 1, "tools": [], "cache_prompt": False}


def token_count(value):
    return value if type(value) is int and value >= 0 else None


@dataclass(frozen=True)
class Reply:
    choice: str | None
    status: str
    input_tokens: int | None
    output_tokens: int | None
    # 本机服务没有金额收据。0 仅用于实际明确返回零的测试账目。
    fee_micros: int | None = None

    @property
    def tokens(self):
        if None in (self.input_tokens, self.output_tokens):
            return None
        return self.input_tokens + self.output_tokens


def parse(response):
    if not isinstance(response, dict):
        return Reply(None, "delivery_unknown", None, None)
    usage = response.get("usage")
    usage = usage if isinstance(usage, dict) else {}
    sent = token_count(usage.get("prompt_tokens"))
    generated = token_count(usage.get("completion_tokens"))
    if "total_tokens" in usage and sent is not None and generated is not None:
        if token_count(usage["total_tokens"]) != sent + generated:
            return Reply(None, "inconsistent_usage", None, None)
    choices = response.get("choices")
    if not isinstance(choices, list) or len(choices) != 1 or not isinstance(choices[0], dict):
        return Reply(None, "delivery_unknown", sent, generated)
    message = choices[0].get("message")
    text = message.get("content") if isinstance(message, dict) else None
    answer = text.strip() if isinstance(text, str) else ""
    if choices[0].get("finish_reason") != "stop" or answer not in ("A", "B", "C"):
        return Reply(None, "invalid_answer", sent, generated)
    return Reply(answer, "completed", sent, generated)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Provider:
    def __init__(self, port, key, process):
        self.url = f"http://127.0.0.1:{port}"
        self.key = key
        self.process = process
        self.client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def _request(self, path, payload=None, timeout=2):
        if self.process.poll() is not None:
            raise RuntimeError("隔离模型进程已经退出")
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf8")
        req = urllib.request.Request(self.url + path, data=body, headers={
            "Content-Type": "application/json", "Authorization": "Bearer " + self.key,
        })
        with self.client.open(req, timeout=timeout) as response:
            return json.loads(response.read(65536))

    def ask(self, prompt, timeout=30):
        payload = {
            "model": "isolated-qwen", "messages": [{"role": "user", "content": prompt}],
            "seed": CONFIG["seed"], "temperature": CONFIG["temperature"], "max_tokens": CONFIG["max_tokens"],
            "cache_prompt": False, "stream": False, "grammar": "root ::= [ABC]",
        }
        try:
            return parse(self._request("/v1/chat/completions", payload, timeout))
        except (OSError, ValueError, RuntimeError, HTTPException):
            # 请求可能已经投递，绝不由 HTTP 客户端补发。
            return Reply(None, "delivery_unknown", None, None)


@contextmanager
def local_provider(binary: Path, weights: Path):
    checked(weights, DIGEST)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("LLAMA_ARG_", "HF_", "OPENAI_"))}
    env["HF_HUB_OFFLINE"] = "1"
    version = subprocess.check_output([str(binary.resolve()), "--version"], timeout=10,
                                      stderr=subprocess.STDOUT, env=env, creationflags=flags)
    if b" 9637 (aedb2a5e9)" not in version:
        raise RuntimeError("需要已验证的 llama.cpp b9637 构建")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix="local-review-") as root:
        key = secrets.token_urlsafe(36)
        key_file = Path(root) / "bearer"
        key_file.write_text(key + "\n", encoding="ascii")
        args = [str(binary.resolve()), "--model", str(weights.resolve()), "--alias", "isolated-qwen",
                "--host", "127.0.0.1", "--port", str(port), "--api-key-file", str(key_file),
                "--no-ui", "--no-slots", "--log-disable", "-ngl", "0", "-np", "1", "-c", str(CONFIG["ctx"]),
                "-t", str(CONFIG["threads"]), "-tb", str(CONFIG["threads"])]
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, cwd=root, env=env, creationflags=flags)
        try:
            provider = Provider(port, key, process)
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline:
                try:
                    if provider._request("/health").get("status") == "ok":
                        break
                except (OSError, HTTPException):
                    time.sleep(0.2)
            else:
                raise TimeoutError("隔离模型服务未就绪")
            yield provider
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
