"""用同一回环服务测量 CLI 进程启动到正文首字的耗时，同时核对每轮请求数。"""
import argparse
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time


class ChatStub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, mime, data):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.server.requests.append(self.path)
        state = dict(app_name="COOLZHU AGENT", workspace=self.server.workspace, workspace_id="ws")
        sessions, rooms = [{"id": "s"}], [{"id": "r"}]
        response = {
            "/api/chat/context": dict(state, sessions=sessions, rooms=rooms),
            "/api/state": state,
            "/api/sessions": dict(sessions=sessions),
            "/api/chat/rooms": dict(rooms=rooms),
        }.get(self.path)
        if response is None:
            return self.send_error(404)
        self.reply("application/json", json.dumps(response).encode())

    def do_POST(self):
        self.server.requests.append(self.path)
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path != "/api/chat/send/stream" or payload.get("expected_workspace_id") != "ws":
            return self.send_error(409)
        self.reply("text/event-stream", (
            'event: started\ndata: {"run_id":"run","turn_id":"turn","chat_room_id":"r"}\n\n'
            'event: message_delta\ndata: {"id":"a","kind":"assistant-reply","delta":"好"}\n\n'
            'event: done\ndata: {"run_id":"run","turn_id":"turn","status":"completed"}\n\n'
        ).encode())


def measure(binary, server, expected):
    server.requests.clear()
    command = [str(binary), "chat", "--server", f"http://127.0.0.1:{server.server_port}",
               "--workspace", server.workspace, "--session", "s", "--room", "r", "--prompt", "test"]
    env = dict(os.environ, COOLZHU_RUNTIME_DIR=server.workspace, NO_PROXY="127.0.0.1")
    start = time.perf_counter_ns()
    with subprocess.Popen(command, cwd=server.workspace, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        timeout = threading.Timer(20, process.kill)
        timeout.start()
        try:
            first = process.stdout.read(len("好".encode()))
            elapsed_us = (time.perf_counter_ns() - start) // 1000
            if process.wait() or first != "好".encode() or server.requests != expected:
                raise RuntimeError(f"正文、退出码或请求顺序不符 {process.returncode} {server.requests}")
        finally:
            timeout.cancel()
            timeout.join()
    return elapsed_us


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, help="使用三个查询的旧 CLI")
    parser.add_argument("--after", type=Path, required=True, help="使用上下文快照的新 CLI")
    parser.add_argument("--samples", type=int, default=50)
    parser.add_argument("--warmup", type=int, default=5)
    args = parser.parse_args()
    if args.samples < 1 or args.warmup < 0:
        parser.error("样本数应为正数，预热次数不能为负数")
    send = "/api/chat/send/stream"
    cases = [("after", args.after.resolve(strict=True), ["/api/chat/context", send])]
    if args.before:
        cases.insert(0, ("before", args.before.resolve(strict=True),
                         ["/api/state", "/api/sessions", "/api/chat/rooms", send]))
    samples = {label: [] for label, _, _ in cases}
    with tempfile.TemporaryDirectory() as tmp, HTTPServer(("127.0.0.1", 0), ChatStub) as server:
        server.workspace, server.requests = tmp, []
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            # 每组交替执行 AB 和 BA，降低进程启动、缓存和机器负载波动的影响。
            for i in range(-args.warmup, args.samples):
                for label, binary, expected in (reversed(cases) if i % 2 else cases):
                    value = measure(binary, server, expected)
                    if i >= 0:
                        samples[label].append(value)
        finally:
            server.shutdown()
            worker.join()
    for label, _, expected in cases:
        times = sorted(samples[label])
        print(json.dumps(dict(version=label, samples=len(times), warmup=args.warmup,
                              get_requests=len(expected) - 1, post_requests=1,
                              p50_us=times[math.ceil(len(times) * .50) - 1],
                              p95_us=times[math.ceil(len(times) * .95) - 1])))


if __name__ == "__main__":
    main()
