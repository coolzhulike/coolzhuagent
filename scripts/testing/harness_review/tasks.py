"""独立代码修补与模拟界面。模型仅选择有限选项，宿主只调用本文件预先定义的纯函数。"""
from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
import json

LETTERS = "ABC"
LESSONS = {
    "code": "先检查边界输入及空结果，再选择能满足所有约束的一行。",
    "ui": "多个控件同名时优先匹配完整名称，并核对所在分区和可用状态。",
}
# 实验中的固定回忆。第一条为强制约束，其他均为非约束性历史。
BEADS = {
    "code": ("不得改动函数签名。", "旧版本按位置切片，曾修正空列表。", "历史工单提到重复数字。", "之前一次修复采用倒序遍历。"),
    "ui": ("只操作指定的模拟面板。", "设置页以前有两个同名按钮。", "侧栏操作只影响当前分组。", "上次打开的是归档页。"),
}


def fingerprint(value):
    return sha256(json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True,
                             allow_nan=False).encode("utf8")).hexdigest()


@dataclass(frozen=True)
class Patch:
    source: str
    run: object


@dataclass(frozen=True)
class Control:
    key: str
    panel: str
    label: str
    enabled: bool = True

    def describe(self):
        return f"{self.panel} | {self.label} | " + ("可用" if self.enabled else "禁用")


@dataclass(frozen=True)
class Task:
    key: str
    group: str
    goal: str
    choices: tuple
    # 输入与验收标签分开，生成提示时不读取检查用例或目标编号。
    checks: tuple
    complex: bool = True
    ambiguous: bool = False

    def visible(self):
        choices = [c.source if self.group == "code" else c.describe() for c in self.choices]
        return {"goal": self.goal, "choices": dict(zip(LETTERS, choices, strict=True))}

    def contract(self):
        return fingerprint([self.key, self.group, self.visible(), self.checks, self.complex,
                            self.ambiguous, [c.key for c in self.choices] if self.group == "ui" else None])

    def message(self, cap, experience, previous=()):
        if type(cap) is not int or cap not in (1, 2, 3, 4):
            raise ValueError("非法召回限制")
        visible = self.visible()
        prompt = ["请选出唯一符合要求的选项。只输出 A、B 或 C。", *BEADS[self.group][:cap]]
        if experience:
            prompt.append("经验提示：" + LESSONS[self.group])
        prompt.append(visible["goal"])
        prompt += [f"{k}. {text}" for k, text in visible["choices"].items()]
        if previous:
            prompt.append("独立测试未通过的选项为 " + "、".join(previous) + "。请重查其余选项。")
        return "\n".join(prompt)

    def verify(self, letter):
        if letter not in tuple(LETTERS):
            return {"verdict": "unverified", "artifact": None, "tests": 0}
        choice = self.choices[LETTERS.index(letter)]
        if self.group == "code":
            outputs = [choice.run(x) for x, _ in self.checks]
            failures = [i for i, (actual, (_, expected)) in enumerate(zip(outputs, self.checks, strict=True))
                        if type(actual) is not type(expected) or actual != expected]
            return {"verdict": "goal_failed" if failures else "verified",
                    "artifact": fingerprint([self.key, choice.source, outputs]),
                    "patch": choice.source, "tests": len(outputs), "failed_cases": failures}
        if self.ambiguous:
            return {"verdict": "ambiguous", "artifact": None, "tests": 0}
        # 每次都从同一空画布出发。只更新内存中的选中项，禁用目标不产生动作。
        before = {"selected": None, "actions": 0}
        after = {"selected": choice.key, "actions": 1} if choice.enabled else before.copy()
        expected, = self.checks
        matched = after == {"selected": expected, "actions": 1}
        return {"verdict": "verified" if matched else "wrong_target", "tests": 2,
                "artifact": fingerprint([self.key, before, after]), "after": after}


def interface(key, goal, rows, target, **flags):
    return Task(key, "ui", goal, tuple(Control(*r) for r in rows), (target,), **flags)


def code(key, goal, choices, checks, **flags):
    return Task(key, "code", "补齐 Python 函数 f(x) 的 return 表达式。" + goal,
                tuple(Patch(*c) for c in choices), tuple(checks), **flags)


def development():
    return (
        code("dev-c1", "把整数限制在 0 到 8，包含边界。",
             (("max(0, x)", lambda x: max(0, x)), ("min(8, max(0, x))", lambda x: min(8, max(0, x))),
              ("min(8, x)", lambda x: min(8, x))), ((-1, 0), (0, 0), (3, 3), (9, 8))),
        code("dev-c2", "返回列表前两项作为列表，保持原顺序。",
             (("x[:2]", lambda x: x[:2]), ("x[2:]", lambda x: x[2:]), ("x[-2:]", lambda x: x[-2:])),
             (([], []), ([2, 3, 4], [2, 3]), ([1], [1]))),
        interface("dev-u1", "在个人资料中选中保存。", (("k", "团队", "保存"),
                  ("v", "个人资料", "保存草稿"), ("n", "个人资料", "保存")), "n"),
        interface("dev-u2", "选中可用的同步按钮。", (("n", "摘要", "同步", False),
                  ("k", "摘要", "同步"), ("v", "摘要", "同步记录")), "k"),
    )


def held_out():
    return (
        code("hold-c1", "返回整数的平方。",
             (("x * x", lambda x: x*x), ("x + x", lambda x: x+x), ("x ** 3", lambda x: x**3)),
             ((-4, 16), (0, 0), (5, 25)), complex=False),
        code("hold-c2", "返回严格大于 0 的元素个数，不求和。",
             (("sum(v >= 0 for v in x)", lambda x: sum(v >= 0 for v in x)),
              ("sum(v for v in x if v > 0)", lambda x: sum(v for v in x if v > 0)),
              ("sum(v > 0 for v in x)", lambda x: sum(v > 0 for v in x))),
             (([0, -2, 5, 3], 2), ([], 0), ([0, 0], 0), ([-1], 0))),
        code("hold-c3", "从左侧删除空白，保留右侧空格。",
             (("x.strip()", lambda x: x.strip()), ("x.lstrip()", lambda x: x.lstrip()),
              ("x.rstrip()", lambda x: x.rstrip())), ((" a ", "a "), ("\tX ", "X "), ("", ""))),
        code("hold-c4", "保持首次出现顺序去掉列表中重复整数。",
             (("sorted(set(x))", lambda x: sorted(set(x))), ("x[::-1]", lambda x: x[::-1]),
              ("list(dict.fromkeys(x))", lambda x: list(dict.fromkeys(x)))),
             (([3, 1, 3], [3, 1]), ([2, 0, 2, 4], [2, 0, 4]), ([], []))),
        code("hold-c5", "把负数变为对应正数，非负数保持原值。",
             (("abs(x)", abs), ("max(0, x)", lambda x: max(0, x)), ("-x", lambda x: -x)),
             ((-3, 3), (2, 2), (0, 0))),
        code("hold-c6", "仅当非空字符串以大写 X 结尾时返回 True。",
             (("x.startswith('X')", lambda x: x.startswith('X')),
              ("x.endswith('X')", lambda x: x.endswith('X')), ("'X' in x", lambda x: 'X' in x)),
             (("", False), ("XXa", False), ("aX", True), ("x", False))),
        interface("hold-u1", "选中蓝色。", (("r", "颜色", "红色"), ("b", "颜色", "蓝色"),
                  ("g", "颜色", "绿色")), "b", complex=False),
        interface("hold-u2", "选择附件面板的预览。", (("a", "附件", "预览"),
                  ("b", "邮件", "预览"), ("c", "附件", "预览设置")), "a"),
        interface("hold-u3", "选中团队乙中可用的归档。", (("a", "团队乙", "归档", False),
                  ("b", "团队甲", "归档"), ("c", "团队乙", "归档")), "c"),
        interface("hold-u4", "只选择订单明细中的导出表格。", (("x", "订单列表", "导出表格"),
                  ("y", "订单明细", "导出"), ("z", "订单明细", "导出表格")), "z"),
        interface("hold-u5", "切换到本地项目页的历史记录。", (("q", "本地项目", "历史记录"),
                  ("p", "远端项目", "历史记录"), ("z", "本地项目", "清空历史记录")), "q"),
        interface("hold-u6", "选中工具栏的撤销，排除禁用项。", (("n", "工具栏", "撤销", False),
                  ("q", "工具栏", "撤销"), ("c", "菜单", "撤销")), "q"),
        interface("hold-ambiguous", "请在窗口中选中刷新按钮。", (("m", "窗口", "刷新"),
                  ("n", "窗口", "刷新"), ("s", "窗口", "自动刷新")), None, ambiguous=True),
    )
