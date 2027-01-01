"""在专用空白模拟器上测试本机 Windows 客户端和 Android APK，不连接物理设备。"""
from __future__ import annotations

import argparse
import http.client
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.parse
import uuid
from xml.etree import ElementTree


PACKAGE = "com.coolzhu.lan"


class Host:
    def __init__(self, exe: Path, folder: Path, create=True):
        self.process = subprocess.Popen([str(exe), "--data", str(folder), "--print-url"],
                                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            self.initialize(create)
        except BaseException:
            if self.process.poll() is None:
                self.process.kill()
                self.process.wait()
            raise

    def initialize(self, create):
        url = urllib.parse.urlsplit(self.process.stdout.readline().decode("ascii").strip())
        if url.hostname != "127.0.0.1" or not url.port or not re.fullmatch(r"[\w-]{43}", url.fragment):
            raise RuntimeError("无法启动独立测试端")
        self.port = url.port
        self.headers = {"Origin": "http://" + url.netloc, "Authorization": "Bearer " + url.fragment,
                        "Content-Type": "application/json"}
        self.info = self.local("info")
        if not self.info["ready"] and create:
            self.info = self.local("start", address="127.0.0.1:0", trust=True, label="Windows 测试端")

    def local(self, op, **data):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            conn.request("POST", "/local", json.dumps({"op": op, **data}), self.headers)
            response = conn.getresponse()
            body = json.loads(response.read())
            if response.status != 200:
                raise RuntimeError(f"{op} 失败，状态 {response.status}")
            return body
        finally:
            conn.close()

    def call(self, op, **data):
        return self.local("terminal", command={"op": op, **data})

    def close(self):
        if self.process.poll() is None:
            try:
                self.local("stop")
                self.process.wait(timeout=8)
            finally:
                if self.process.poll() is None:
                    self.process.kill()
                    self.process.wait()


def until(fn, description, seconds=35):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        result = fn()
        if result:
            return result
        time.sleep(.45)
    raise RuntimeError("超时，未观察到" + description)


class Device:
    def __init__(self, serial, screenshots=None):
        self.screenshots = screenshots
        if not re.fullmatch(r"emulator-\d+", serial):
            raise RuntimeError("请仅使用专用模拟器")
        self.serial = serial
        if (self.run("shell", "getprop", "ro.kernel.qemu") != "1"
                or self.run("emu", "avd", "name").splitlines()[0] != "CoolzhuLanLab"):
            raise RuntimeError("只允许测试 AVD CoolzhuLanLab")

    def run(self, *cmd, script=None):
        result = subprocess.run(["adb", "-s", self.serial, *cmd],
                                input=script.encode() if script else None, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=100)
        if result.returncode:
            raise RuntimeError("模拟器操作失败 " + cmd[0])
        return result.stdout.decode("utf8", errors="replace").strip()

    def capture(self, stage):
        # 仅在合成身份完成配对后留存测试画面，不采集邀请或指纹确认页。
        if self.screenshots is None:
            return
        data = subprocess.check_output(
            ["adb", "-s", self.serial, "exec-out", "screencap", "-p"], timeout=30)
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise RuntimeError("模拟器截图失败")
        self.screenshots.mkdir(parents=True, exist_ok=True)
        (self.screenshots / (stage + ".png")).write_bytes(data)

    def start(self):
        self.run("shell", "am", "start", "-W", "-n", PACKAGE + "/.MainActivity")

    def app_nodes(self):
        data = self.run("exec-out", "uiautomator", "dump", "/dev/tty")
        start, end = data.find("<?xml"), data.find("</hierarchy>")
        if start < 0 or end < start:
            return []
        root = ElementTree.fromstring(data[start:end + len("</hierarchy>")])
        return [n for n in root.iter("node") if n.get("package") == PACKAGE]

    def elements(self):
        return [n.attrib for n in self.app_nodes()]

    def message_button(self, text):
        # Compose 的文字子节点即使在按钮不可用时也可能标记为 enabled。
        for node in self.app_nodes():
            if (node.get("clickable") == "true" and node.get("enabled") == "true"
                    and any(child.get("text") == text for child in node)):
                return node.attrib
        return None

    def find(self, text, index=0):
        nodes = self.elements()
        if text.startswith("label:"):
            found = [n for n in nodes if n.get("content-desc") == text[6:]]
        elif text.startswith("class:"):
            found = [n for n in nodes if n.get("class") == "android.widget." + text[6:]]
        else:
            exact = [n for n in nodes if n.get("text") == text]
            found = exact or [n for n in nodes if text in n.get("text", "")]
        return found[index] if len(found) > index else None

    def tap(self, text, index=0):
        if text in ("发送", "保存", "排队", "确定回答者"):
            # 输入法收起或选人提示出现时布局会移动。等位置稳定后只点击一次。
            previous = None

            def stable_button():
                nonlocal previous
                button = self.message_button(text)
                bounds = button.get("bounds") if button else None
                stable = bounds and bounds == previous
                previous = bounds
                return button if stable else None

            node = until(stable_button, "可点击的" + text + "按钮")
        else:
            node = until(lambda: self.find(text, index), text)
        x, y, ex, ey = map(int, re.findall(r"\d+", node["bounds"]))
        self.run("shell", "input", "tap", str((x + ex) // 2), str((y + ey) // 2))

    def type(self, value, prefix=""):
        if not re.fullmatch(r"[\w.-]+", value, re.ASCII):
            raise ValueError("验证只接受合成测试内容")
        # 邀请只走子进程标准输入，不出现在命令行或测试报告。
        # 长配对码分小段注入，给低速模拟器留出处理按键的时间。确认前仍逐字核对。
        chunk = 16 if len(value) > 48 else 48
        for offset in range(0, len(value), chunk):
            self.run("shell", script="input text '" + value[offset:offset+chunk] + "'\n")
        # 键盘切换时无障碍树可能短时不可用。只读回，不补按键，避免重复写入邀请或草稿。
        deadline = time.monotonic() + 8
        while True:
            typed = [n["text"] for n in self.elements() if n["class"].endswith("EditText")]
            if prefix + value in typed:
                break
            if time.monotonic() >= deadline:
                raise RuntimeError(f"未完整输入测试数据，期望长度 {len(prefix + value)}，实际长度 {list(map(len, typed))}")
        if re.search(r"(?:mInputShown|isInputViewShown)=true", self.run("shell", "dumpsys", "input_method")):
            self.run("shell", "input", "keyevent", "KEYCODE_BACK")

    def scroll(self):
        size = self.run("shell", "wm", "size").splitlines()[-1]
        w, h = map(int, re.search(r"(\d+)x(\d+)", size).groups())
        self.run("shell", "input", "swipe", str(w//2), str(h*3//4), str(w//2), str(h//3), "350")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--exe", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", default="emulator-5572")
    parser.add_argument("--screenshots", type=Path, help="可选，保存专用模拟器配对后的合成验收画面")
    parser.add_argument("--agents", action="store_true", help="另启两个隔离的 Windows 文字宿主和计数模型")
    parser.add_argument("--receipt-fault", action="store_true",
                        help="用专用模拟器自带的 sqlite3 模拟本机收据写入故障，需调试 APK")
    parser.add_argument("--lifecycle", action="store_true",
                        help="在 API 31 专用模拟器验证休眠、提醒、执行端离线和撤权")
    args = parser.parse_args()
    if args.receipt_fault and not args.agents:
        parser.error("--receipt-fault 需配合 --agents")
    device = Device(args.serial, args.screenshots)
    if args.lifecycle and (not args.agents or device.run("shell", "getprop", "ro.build.version.sdk") != "31"):
        parser.error("--lifecycle 需要 API 31 专用模拟器和 --agents")
    if "package:" + PACKAGE in device.run("shell", "pm", "list", "packages", PACKAGE):
        raise RuntimeError("此模拟器中已安装同名应用，请选择空白专用测试环境")
    if "Success" not in device.run("install", str(args.apk.resolve(strict=True))):
        raise RuntimeError("测试 APK 安装失败")
    device.start()
    root = Path(tempfile.mkdtemp(dir="tmp", prefix="android-lan-"))
    print("合成测试目录", root.name, flush=True)
    exe = args.exe.resolve(strict=True)
    host = Host(exe, root)
    forward = None
    try:
        port = host.info["address"].split(":")[-1]
        device.run("reverse", "--no-rebind", "tcp:" + port, "tcp:" + port)
        forward = "tcp:" + port
        invitation = host.local("invite")
        device.tap("class:EditText", 1)
        device.type(invitation["code"])
        print("手输配对码内容核对通过", flush=True)
        device.tap("检查指纹")
        device.scroll()
        expected = host.info["fingerprint"]
        proof = until(lambda: device.find(expected[:8]), "服务端指纹")
        assert "".join(proof["text"].split()) == expected
        device.tap("label:核对并信任此 Hub")
        device.tap("发送配对申请")
        candidate = until(lambda: next((r for r in host.local("candidates") if r["device"]), None), "签名申请")
        fingerprint = until(lambda: device.find(candidate["device"][:8]), "客户端指纹")
        assert "".join(fingerprint["text"].split()) == candidate["device"]
        host.local("decide", ticket=candidate["ticket"], approve=candidate["device"])
        print("设备双向指纹匹配，已核对一次性配对", flush=True)
        room = "lab"
        host.call("create", data={"room": room, "title": "跨端验收群", "direct": False,
                                  "others": [candidate["device"]]})
        host.call("send", room=room, epoch=1, event_id=uuid.uuid4().hex,
                  draft={"kind": "normal", "text": "桌面发往手机"})
        host.call("sync")
        device.tap("跨端验收群")
        until(lambda: device.find("桌面发往手机"), "Android 收到桌面消息")
        device.tap("class:EditText")
        device.type("android-reply")
        device.tap("发送")

        def converged(total):
            cards = host.call("sync")["rooms"]
            page = host.call("history", room=room)
            if len(page["items"]) != total or cards[0]["receipts"][0]["saved"] != 1:
                return None
            return [row["event"]["text"] for row in page["items"]]

        assert until(lambda: converged(2), "双向收发和入库回执") == ["桌面发往手机", "android-reply"]
        until(lambda: device.find("已送达 1/1"), "手机收到桌面入库回执")
        device.capture("01-chat")
        print("双向消息、设备入库确认通过", flush=True)
        # 桌面暂不拉取。编辑版不能沿用旧消息已送达的回执。
        device.tap("编辑")
        until(lambda: device.find("编辑消息"), "进入编辑模式")
        device.tap("class:EditText")
        device.run("shell", "input", "keyevent", "KEYCODE_MOVE_END")
        device.type("-edited", prefix="android-reply")
        device.tap("保存")
        until(lambda: device.find("已送达 0/1"), "等待编辑版独立送达")
        until(lambda: converged(2) == ["桌面发往手机", "android-reply-edited"], "桌面取得编辑版")
        until(lambda: device.find("已送达 1/1"), "编辑版已在桌面入库")
        print("编辑后按新版本确认送达通过", flush=True)
        host.close()
        until(lambda: device.find("连接未知"), "主机离线")
        device.tap("class:EditText")
        device.type("android-offline")
        device.tap("排队")
        until(lambda: device.find("仅本机"), "离线发件箱")
        device.capture("02-offline")
        device.run("shell", "input", "keyevent", "KEYCODE_HOME")
        device.run("shell", "am", "force-stop", PACKAGE)
        host = Host(exe, root)
        device.start()
        assert until(lambda: converged(3), "冷启动补传") == ["桌面发往手机", "android-reply-edited", "android-offline"]
        device.tap("跨端验收群")
        until(lambda: device.find("android-offline"), "冷启动后恢复本地副本")
        device.tap("搜索")
        device.tap("class:EditText")
        device.type("offline")
        until(lambda: device.find("android-offline") and not device.find("android-reply"), "离线消息搜索")
        device.tap("完成")
        device.tap("返回")
        device.tap("我")
        device.tap("label:允许局域网连接")
        until(lambda: device.find("仅本机"), "关闭网络访问")
        device.tap("消息")
        device.tap("跨端验收群")
        until(lambda: device.find("android-offline"), "离线历史")
        print("冷启动恢复、补传、搜索、仅本机历史通过", flush=True)
        if args.agents:
            from mobile_agents import exercise
            device.tap("返回")
            device.tap("我")
            device.tap("label:允许局域网连接")
            until(lambda: device.find("已连接"), "恢复连接")
            device.tap("消息")
            exercise(host, candidate["device"], device, exe, root, args.receipt_fault, args.lifecycle)
            if args.lifecycle:
                from mobile_privacy import exercise as check_privacy
                check_privacy(host, device, candidate["device"])
    finally:
        try:
            host.close()
        finally:
            if forward:
                device.run("reverse", "--remove", forward)


if __name__ == "__main__":
    main()
