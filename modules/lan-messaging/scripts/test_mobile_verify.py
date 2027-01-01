"""验证模拟器脚本本身，使用合成的界面树，不连接 ADB。"""
import unittest
from unittest.mock import Mock, patch
from xml.etree import ElementTree

from mobile_privacy import assert_revoked_screen
from mobile_verify import Device


class MobileVerificationTests(unittest.TestCase):
    def test_message_button_requires_enabled_parent_and_exact_label(self):
        device = Mock(spec=Device)
        device.app_nodes.return_value = ElementTree.fromstring("""
            <root>
                <node clickable="true" enabled="false"><node text="发送" enabled="true"/></node>
                <node clickable="true" enabled="true"><node text="仅发送，不会补执行"/></node>
                <node clickable="true" enabled="true" bounds="[0,0][40,50]"><node text="保存"/></node>
            </root>""")
        self.assertIsNone(Device.message_button(device, "发送"))
        self.assertEqual(Device.message_button(device, "保存")["bounds"], "[0,0][40,50]")

    def test_tap_waits_for_two_stable_frames_then_submits_once(self):
        device = Mock(spec=Device)
        moving = {"bounds": "[60,80][90,90]"}
        final = {"bounds": "[60,100][90,140]"}
        device.message_button.side_effect = [moving, final, None, final, final]
        with patch("mobile_verify.time.sleep"):
            Device.tap(device, "发送")
        self.assertEqual(device.message_button.call_count, 5)
        device.run.assert_called_once_with("shell", "input", "tap", "75", "120")

    def test_waits_for_final_position_of_responder_confirmation(self):
        device = Mock(spec=Device)
        before = {"bounds": "[591,1602][948,1746]"}
        after = {"bounds": "[591,1640][948,1784]"}
        device.message_button.side_effect = [None, before, after, after]
        with patch("mobile_verify.time.sleep"):
            Device.tap(device, "确定回答者")
        device.run.assert_called_once_with("shell", "input", "tap", "769", "1712")

    def test_partial_long_input_is_never_retyped_or_logged(self):
        device = Mock(spec=Device)
        value = "synthetic-abcdef" * 4
        device.elements.return_value = [{"class": "android.widget.EditText", "text": value[:-1]}]
        with patch("mobile_verify.time.monotonic", side_effect=[0, 9]):
            with self.assertRaisesRegex(RuntimeError, "未完整输入") as error:
                Device.type(device, value)
        self.assertNotIn("synthetic", str(error.exception))
        self.assertEqual(device.run.call_count, 4)
        for call in device.run.call_args_list:
            self.assertEqual(call.args, ("shell",))
            self.assertEqual(call.kwargs["script"], "input text 'synthetic-abcdef'\n")

    def test_revocation_excludes_pending_guidance_and_form(self):
        device = Mock(spec=Device)
        revoked = [{"text": "本机授权已撤销"}, {"text": "请联系管理员"}]
        device.elements.return_value = revoked
        assert_revoked_screen(device)
        for extra in ({"text": "等待管理端确认"}, {"text": "使用新配对码"},
                      {"class": "android.widget.EditText"}):
            with self.subTest(extra=extra), self.assertRaises(AssertionError):
                device.elements.return_value = revoked + [extra]
                assert_revoked_screen(device)
