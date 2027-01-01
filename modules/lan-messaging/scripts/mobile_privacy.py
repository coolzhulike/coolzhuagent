"""前台提醒、静音、模拟深度休眠与撤权。只由 mobile_verify 的专用空白模拟器调用。"""
import re
import time
from mobile_verify import PACKAGE, until


def assert_revoked_screen(device):
    nodes = device.elements()
    content = "\n".join(node.get("text", "") for node in nodes)
    assert "本机授权已撤销" in content and "管理员" in content
    assert not any(hint in content for hint in (
        "等待管理端确认", "核对下方本机指纹", "配对码", "重新申请", "检查配对状态", "扫码"
    )), "撤权后仍显示配对指引或操作"
    assert not any(n.get("class") == "android.widget.EditText" for n in nodes)


def exercise(host, device, phone):
    def alerts():
        keys = device.run("shell", "cmd", "notification", "list").splitlines()
        return [key for key in keys if "|" + PACKAGE + "|" in key]

    def send(event):
        host.call("send", room="lab", epoch=1, event_id=event,
                  draft={"kind": "normal", "text": event})
        host.call("sync")
        return host.call("history", room="lab")["items"][-1]["position"]

    def saved(position):
        room = next(r for r in host.call("sync")["rooms"] if r["id"] == "lab")
        return next(m["durable"] for m in room["members"] if m["device"] == phone) >= position

    def toggle(title, on=True):
        label = "label:" + title
        for _ in range(3):
            if device.find(label):
                break
            device.scroll()
        old = until(lambda: device.find(label), title)
        if old["checked"] != str(on).lower():
            device.tap(label)
        until(lambda: (device.find(label) or {}).get("checked") == str(on).lower(), title)

    device.tap("完成")
    device.tap("我")
    assert not alerts()
    assert device.find("label:新消息通知")["checked"] == "false"
    toggle("新消息通知")
    # 只改变专用 AVD 的空闲状态。在退出、断言失败时也解除测试态。
    assert device.run("shell", "cmd", "deviceidle", "get", "deep") == "ACTIVE"
    device.run("shell", "input", "keyevent", "KEYCODE_HOME")
    time.sleep(3)
    try:
        device.run("shell", "cmd", "deviceidle", "force-idle", "deep")
        assert device.run("shell", "cmd", "deviceidle", "get", "deep") == "IDLE"
        position = send("private-doze-message")
        time.sleep(6)
        assert not saved(position) and not alerts()
    finally:
        device.run("shell", "cmd", "deviceidle", "unforce")
        device.run("shell", "input", "keyevent", "KEYCODE_WAKEUP")
    device.start()
    until(lambda: saved(position), "返回前台补齐休眠消息")
    notices = until(alerts, "仅前台补齐时合并提醒")
    assert len(notices) == 1
    key = notices[0]
    assert re.fullmatch(r"[0-9]+\|com\.coolzhu\.lan\|17\|null\|[0-9]+", key)
    row = device.run("shell", "cmd", "notification", "get", "'" + key + "'")
    assert "private-doze-message" not in row and "跨端验收群" not in row
    device.tap("消息")
    device.tap("跨端验收群")
    until(lambda: device.find("private-doze-message") and not alerts(), "打开应用后清除提醒")
    device.tap("成员")
    toggle("静音")
    device.run("shell", "input", "keyevent", "KEYCODE_BACK")
    device.tap("返回")
    position = send("private-muted-message")
    until(lambda: saved(position), "静音不影响入库")
    until(lambda: device.find("静音") and device.find("未读"), "静音仍显示未读")
    assert not alerts()
    print("深度休眠期间不伪报送达、恢复补齐、通知不含正文、静音不漏收通过", flush=True)
    host.local("revoke", device=phone)
    until(lambda: device.find("本机授权已撤销"), "移除设备并关闭活动权限")
    assert_revoked_screen(device)
    device.run("shell", "am", "force-stop", PACKAGE)
    device.start()
    until(lambda: device.find("本机授权已撤销"), "重启后仍处于撤权状态")
    assert_revoked_screen(device)
    assert not device.find("跨端验收群") and not alerts()
    device.capture("06-revoked")
    toggle("允许局域网连接", False)
    device.run("shell", "am", "force-stop", PACKAGE)
    device.start()
    until(lambda: device.find("本机授权已撤销"), "仅本机启动仍保留撤权状态")
    assert device.find("label:允许局域网连接")["checked"] == "false"
    assert_revoked_screen(device)
    print("撤权后重启、仅本机启动均隔离活动列表且不再提示申请配对", flush=True)
