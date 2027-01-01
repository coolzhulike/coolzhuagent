"""专用 Android 模拟器通过受限客户端与 Windows 两个独立 AI 身份交互。"""
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import time

from mobile_verify import Host, PACKAGE, until


def counter(requests):
    class Model(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            assert self.path == "/v1/chat/completions"
            assert not self.headers.get("authorization")
            data = json.loads(self.rfile.read(int(self.headers["content-length"])))
            assert "tools" not in data and data["model"] == "mobile-lab"
            assert len(data["messages"]) == 1 and data["messages"][0]["role"] == "user"
            requests.append(data["messages"][0]["content"])
            self.send_response(200)
            self.send_header("content-type", "text/event-stream")
            self.end_headers()
            def write(chunk):
                self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
                self.wfile.flush()
            write({"choices": [{"delta": {"content": "手机已核对", "reasoning_content": "内部字段"}}]})
            time.sleep(.15)
            write({"choices": [{"delta": {"content": "，完成。"}, "finish_reason": "stop"}],
                   "usage": {"prompt_tokens": 14, "completion_tokens": 7}})
            self.wfile.write(b"data: [DONE]\n\n")
    server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def pair(host, agent, label, port):
    preview = agent.local("preview", code=host.local("invite")["code"])
    assert preview["fingerprint"] == host.info["fingerprint"]
    pair_data = {k: preview[k] for k in ("ticket", "device")}
    agent.local("join", **pair_data, trust=True, label=label)
    host.local("pair_agent", **pair_data, config={"workspace": "android-lab", "tasks": True})
    agent.local("start_agent", confirmed=True, config={"port": port, "model": "mobile-lab",
                "workspace": "android-lab", "generation": 1, "accept_tasks": True})
    state = agent.call("sync")
    return preview["device"], state["actor"]


def exercise(host, phone, device, exe, root, receipt_fault=False, lifecycle=False):
    requests = []
    room = "mobile-ai"
    with ExitStack() as cleanup:
        provider = counter(requests)
        cleanup.callback(provider.server_close)
        cleanup.callback(provider.shutdown)
        agents = []
        ids = []
        for i, name in enumerate(["青竹", "远山"]):
            agent = Host(exe, root / ("model" + str(i)), create=False)
            cleanup.callback(agent.close)
            agents.append(agent)
            ids.append(pair(host, agent, name, provider.server_port))
        host.call("create", data={"room": room, "title": "手机协作组", "direct": False,
                                  "others": [phone] + [d for d, _ in ids]})
        host.call("policy", data={"room": room, "mode": "ask_group", "epoch": 1})
        for i, (_, actor) in enumerate(ids):
            host.call("permission", data={"room": room, "requester": phone, "agent": actor,
                                          "epoch": 2+i, "allow": True})
        device.tap("手机协作组")
        until(lambda: device.find("点名或询问"), "手机显示群询问")
        device.tap("class:EditText")
        device.type("android-normal")
        device.tap("发送")
        until(lambda: device.find("未点名"), "普通群聊保持静默")
        assert requests == []
        device.tap("class:EditText")
        device.type("android-mention")
        device.tap("点名或询问")
        device.tap("青竹 · AI · 可申请任务")
        device.tap("确定回答者")
        until(lambda: device.find("android-mention"), "普通草稿转点名")
        device.tap("发送")
        until(lambda: device.find("手机已核对，完成。"), "收到一次点名回答")
        assert requests == ["android-mention"]
        print("模拟器普通消息零调用、切换点名保留草稿、单次回复通过", flush=True)
        device.tap("点名或询问")
        device.tap("群询问并汇总")
        device.tap("远山 · AI · 可申请任务")
        device.tap("青竹 · AI · 可申请任务")
        device.tap("确定回答者")
        device.tap("class:EditText")
        device.type("android-group")
        device.tap("发送")
        until(lambda: device.find("远山 · 唯一汇总者"), "汇总顺序固定")
        assert len(requests) == 1
        device.tap("确认询问")
        until(lambda: device.find("群询问汇总 · 已收 2/2"), "独立回答和单一汇总")
        assert len(requests) == 4 and requests[1:3] == ["android-group"] * 2
        assert "第 2 位的回答" in requests[-1]
        host.call("sync")
        items = host.call("history", room=room)["items"]
        assert len(items) == 7 and "内部字段" not in str(items)
        assert items[-1]["event"]["author"] == ids[1][1]
        print("模拟器群询问确认和一次汇总通过，模型出口共 4 次", flush=True)
        device.capture("03-summary")
        device.tap("成员")
        for _ in range(3):
            if device.find("label:分享已读进度") and device.find("完成"):
                break
            device.scroll()
        share = until(lambda: device.find("label:分享已读进度"), "选择分享已读进度")
        if share["checked"] != "true":
            device.tap("label:分享已读进度")
        until(lambda: (device.find("label:分享已读进度") or {}).get("checked") == "true", "保存已读分享偏好")
        device.tap("完成")

        def receipt():
            group = next(r for r in host.call("sync")["rooms"] if r["id"] == room)
            return next(m for m in group["members"] if m["device"] == phone)

        until(lambda: receipt()["read"] >= items[-1]["position"], "当前可见消息已读")
        # 底部应跟随汇总。用户向上查看历史后，新消息不能抢走原来的位置。
        size = device.run("shell", "wm", "size").splitlines()[-1].split()[-1]
        width, height = map(int, size.split("x"))
        device.run("shell", "input", "swipe", str(width//2), str(height//4),
                   str(width//2), str(height*2//3), "450")
        until(lambda: device.find("回到最新消息"), "阅读历史时可以返回底部")
        host.call("send", room=room, epoch=4, event_id="check-scroll-anchor",
                  draft={"kind": "normal", "text": "历史翻阅期间的新消息"})
        host.call("sync")
        last = host.call("history", room=room)["items"][-1]["position"]
        until(lambda: receipt()["durable"] >= last, "阅读历史期间新消息已入库")
        assert receipt()["read"] < last
        assert device.find("回到最新消息") and not device.find("历史翻阅期间的新消息")
        device.tap("回到最新消息")
        until(lambda: device.find("历史翻阅期间的新消息"), "主动返回最新消息")
        assert len(requests) == 4
        until(lambda: receipt()["read"] == last, "返回底部才分享已读水位")
        print("底部跟随、翻阅历史不跳位且只报入库、返回后已读通过", flush=True)
        device.tap("回复")
        until(lambda: device.find("↳ 历史翻阅期间的新消息"), "建立指定引用")
        device.tap("点名或询问")
        device.tap("青竹 · AI · 可申请任务")
        device.tap("确定回答者")
        until(lambda: device.find("@青竹 · 全群可见") and device.find("↳ 历史翻阅期间的新消息"),
              "仅有引用时切换点名不丢失原文或目标")
        device.tap("class:EditText")
        device.type("android-followup")
        device.tap("发送")
        until(lambda: len(requests) == 5, "明确追问只调用一次")
        assert requests[-1].startswith("android-followup") and "引用片段" in requests[-1]
        assert "android-normal" not in requests[-1]
        print("引用后点名、保留上下文且不扩大收件人通过", flush=True)
        task_exercise(host, agents, requests, device, room, receipt_fault, lifecycle)


def task_exercise(host, agents, requests, device, room, receipt_fault, lifecycle):
    def lab_db(sql):
        # 仅允许 mobile_verify 在新装的调试应用中调用，测试数据完全合成。
        return device.run("shell", "run-as", PACKAGE, "sqlite3", "no_backup/messages.db",
                          script=".bail on\n.timeout 5000\n" + sql + "\n").strip()

    def submit(goal, interrupt=False):
        device.tap("委派任务")
        device.tap("青竹 · android-lab")
        device.tap("class:EditText")
        device.type(goal)
        device.tap("class:EditText", 1)
        device.type("short-answer")
        if lifecycle and goal == "mobile-approved":
            configs = [a.local("agent_state")["config"] for a in agents]
            for agent in agents:
                assert agent.local("stop_agent")["released"]
            until(lambda: device.find("目标或权限已变化"), "目标掉线后选择失效")
            assert device.find(goal) and device.find("short-answer")
            for agent, config in zip(agents, configs):
                agent.local("start_agent", confirmed=True, config=config)
            device.tap("青竹 · android-lab")
            print("目标离线保留任务及交付物，恢复后重新选择通过", flush=True)
        device.tap("核对委派")
        until(lambda: device.find("已确认本次范围"), "确认本次执行范围")
        assert not agents[0].local("agent_state")["reviews"]
        device.tap("已确认本次范围")
        if interrupt:
            lab_db("CREATE TRIGGER no_receipt BEFORE DELETE ON task_pending "
                   "BEGIN SELECT RAISE(ABORT,'test'); END;")
        device.tap("确认委派")
        if interrupt:
            until(lambda: device.find("任务接纳未确认"), "收据未确认不能自动重发")
            device.run("shell", "am", "force-stop", PACKAGE)
            assert lab_db("DROP TRIGGER no_receipt; SELECT count(*) FROM task_pending;") == "1"
            device.start()
            until(lambda: device.find("已连接"), "重新打开专用手机")
            device.tap("任务")
            device.tap("查证原号")
        review = until(lambda: agents[0].local("agent_state")["reviews"], "执行端等待审批")[0]
        until(lambda: device.find("任务 · 等待审批"), "手机不提前展示成功")
        assert not agents[1].local("agent_state")["reviews"]
        return review["challenge"]

    original = len(requests)
    challenge = submit("mobile-approved")
    assert len(requests) == original
    agents[0].local("decide_task", data={"challenge": challenge, "allow": True})
    until(lambda: device.find("任务 · 已完成"), "手机显示实际终态")
    until(lambda: device.find("手机已核对，完成。"), "查看文字交付物")
    assert len(requests) == original + 1 and "mobile-approved" in requests[-1]
    device.capture("04-task")
    device.tap("查看依据")
    if not device.find("输出 7 Token"):
        device.scroll()
    until(lambda: device.find("输出 7 Token"), "手机查看真实用量")
    device.tap("完成")
    device.tap("消息")
    device.tap("手机协作组")
    submit("mobile-cancel", receipt_fault)
    if receipt_fault:
        assert lab_db("SELECT count(*) FROM task_submissions; SELECT count(*) FROM task_pending;").split() == ["2", "0"]
        print("模拟提交成功后本机写入失败，强停再启动后原号查证，无第二次提交", flush=True)
    device.tap("请求取消")
    device.tap("确认取消")
    until(lambda: device.find("任务 · 已取消"), "执行端确认停止")
    device.capture("05-cancelled")
    until(lambda: not agents[0].local("agent_state")["reviews"], "撤销旧的待审请求")
    assert len(requests) == original + 1
    host.call("sync")
    assert host.call("activity") == []
    assert len(host.call("history", room=room)["items"]) == 10
    print("手机委派、Windows 审批和用量、取消零调用、群历史隔离通过", flush=True)
