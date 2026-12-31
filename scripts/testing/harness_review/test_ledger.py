"""根账本的并发预留、投递边界和独立验收的停止条件。"""
import copy
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace

from .comparison import compare, evaluate_task, gate
from .ledger import Ledger, Limits, Refused, retry_decision
from .provider import CONFIG, Reply
from .tasks import held_out
from .test_proposals import Fake, improving


def observation(tokens=10, fee=0):
    return {"status": "completed", "usage": {"input_tokens": tokens, "output_tokens": 0,
                                            "tokens": tokens, "fee_micros": fee}}


def started(ledger, *args, **kwargs):
    ticket = ledger.reserve(*args, **kwargs)
    if ledger.begin(ticket) is None:
        raise AssertionError("unexpected refusal")
    return ticket


class Sequence:
    def __init__(self, *replies, hook=None):
        self.items = iter(replies)
        self.hook = hook
        self.prompts = []

    def ask(self, prompt, timeout):
        self.prompts.append((prompt, timeout))
        if self.hook:
            self.hook()
        item = next(self.items)
        return Reply(item, "completed", 5, 1) if isinstance(item, str) else item


class TestLedger(unittest.TestCase):
    def test_atomic_reservations_limit_siblings_and_reject_double_settlement(self):
        cap = CONFIG["ctx"]
        for limit, reason in ((Limits(concurrent=2, tokens=cap+10), "tokens"),
                              (Limits(concurrent=2, fee_micros=9), "fee"),
                              (Limits(concurrent=1), "concurrency")):
            root = Ledger("root", limit)
            root.finish(started(root, "root", fee_bound=1), observation(10, 1))
            barrier = threading.Barrier(2)

            def work(i):
                barrier.wait(timeout=10)
                try:
                    return started(root, f"run-{i}", "root", fee_bound=8)
                except Refused as denied:
                    return str(denied)

            with ThreadPoolExecutor(max_workers=2) as executor:
                outcomes = list(executor.map(work, (1, 2)))
            self.assertIn(reason, outcomes)
            outcomes.remove(reason)
            child, = outcomes
            self.assertIsNone(root.report()["tokens"])
            self.assertIsNone(root.report()["fee_micros"])
            with self.assertRaisesRegex(Refused, "foreign_dispatch"):
                root.begin(child)
            with self.assertRaisesRegex(Refused, "foreign_settlement"):
                root.finish(replace(child), observation())
            root.finish(child, observation(5, 3))
            with self.assertRaisesRegex(Refused, "foreign_settlement"):
                root.finish(child, observation())
            report = root.report()
            self.assertEqual((report["calls"], report["tokens"], report["fee_micros"]), (2, 15, 4))
            self.assertEqual(report["peak_concurrent"], 1)
            report["observations"][0]["observation"]["usage"]["tokens"] = 1000
            self.assertEqual(root.report()["observations"][0]["observation"]["usage"]["tokens"], 10)

    def test_parent_does_not_reset_limits_and_remaining_time(self):
        for setting in ("depth", "calls", "attempts"):
            clock = [0]
            root = Ledger("r", Limits(**{setting: 1 if setting == "depth" else 2}), lambda: clock[0])
            with self.assertRaisesRegex(Refused, "foreign_root"):
                root.reserve("another")
            root.finish(started(root, "r"), observation())
            clock[0] += 20_000_000_000
            with self.assertRaisesRegex(Refused, "foreign_parent"):
                root.reserve("child", "unknown")
            self.assertEqual(root.remaining(), 40)
            root.finish(started(root, "child", "r"), observation())
            with self.assertRaisesRegex(Refused, setting):
                root.reserve("grandchild", "child")
            with self.assertRaisesRegex(Refused, "duplicate"):
                root.reserve("child", "r")
            clock[0] += 40_000_000_000
            with self.assertRaisesRegex(Refused, "deadline"):
                root.reserve("later", "r")

    def test_unknown_is_not_zero_and_overruns_stop_all_children(self):
        for tokens, fee, block in ((None, 1, "usage_unknown"), (True, 0, "usage_unknown"),
                                   (CONFIG["ctx"] + 1, 0, "token_overrun"),
                                   (2, None, "fee_unknown"), (4, 6, "fee_overrun")):
            ledger = Ledger("r", Limits(fee_micros=5))
            with self.assertRaisesRegex(Refused, "fee_unknown"):
                ledger.reserve("r")
            ledger.finish(started(ledger, "r", fee_bound=5), observation(tokens, fee))
            self.assertEqual(ledger.block, block)
            with self.assertRaisesRegex(Refused, block):
                ledger.reserve("child", "r")
        ledger = Ledger("r")
        ledger.finish(started(ledger, "r"), observation(0, 0))
        self.assertEqual(ledger.report()["fee_micros"], 0)
        ledger.finish(started(ledger, "child", "r"), observation(5, None))
        ledger.finish(started(ledger, "grandchild", "child"), observation(None, 3))
        report = ledger.report()
        self.assertIsNone(report["tokens"])
        self.assertIsNone(report["fee_micros"])
        self.assertEqual((report["known_tokens"], report["known_fee_micros"]), (5, 3))
        self.assertEqual((report["unknown_usage"], report["unknown_fees"]), (1, 1))

    def test_cancel_before_dispatch_releases_reservation_without_fabricating_usage(self):
        ledger = Ledger("r")
        ticket = ledger.reserve("r")
        ledger.cancel()
        self.assertIsNone(ledger.begin(ticket))
        ledger.finish(ticket, None)
        report = ledger.report()
        self.assertEqual((report["calls"], report["attempts"], report["active"]), (0, 1, 0))
        self.assertIsNone(report["observations"][0]["observation"]["usage"])
        self.assertIsNone(report["known_fee_micros"])
        self.assertEqual(report["blocked"], "cancelled")

    def test_parallel_late_results_are_counted_but_never_reopen_the_root(self):
        root = Ledger("r", Limits(concurrent=2))
        parent = started(root, "r")
        child = started(root, "c", "r")
        root.cancel()
        root.finish(child, observation(10, 5))
        root.finish(parent, observation(20, 0))
        report = root.report()
        self.assertTrue(all(r["late"] for r in report["observations"]))
        self.assertEqual((report["peak_concurrent"], report["tokens"], report["fee_micros"]), (2, 30, 5))
        with self.assertRaisesRegex(Refused, "cancelled"):
            root.reserve("another", "r")


class TestComparison(unittest.TestCase):
    task = held_out()[1]  # 只有 C 能正确处理输入中包含零的情况

    def test_extra_attempt_needs_fresh_failed_evidence_and_exact_scope(self):
        fixed = evaluate_task(Sequence("A", "B"), "fixed", self.task, 1, "r")
        model = Sequence("A", "B", "C")
        trial = evaluate_task(model, "adaptive", self.task, 1, "r")
        self.assertEqual((fixed["calls"], fixed["outcome"]), (2, "attempt_limit"))
        self.assertEqual((trial["calls"], trial["success"], trial["tokens"]), (3, True, 18))
        self.assertEqual(trial["depth"], 2)
        self.assertIn("A、B", model.prompts[-1][0])
        self.assertEqual(trial["observations"][-1]["parent"], "r/child-1")
        rows = [r["observation"] for r in trial["observations"]]
        self.assertEqual(retry_decision("adaptive", self.task, rows[:2]), "retry")
        for effect, flag in (("idempotent", False), ("unknown", True), ("write", False)):
            self.assertEqual(retry_decision("adaptive", self.task, rows[:1], effect=effect, idempotent=flag),
                             "side_effect")
        self.assertEqual(retry_decision("adaptive", self.task, rows[:1], effect="idempotent", idempotent=True),
                         "retry")
        for field, bad in (("choice", "Z"), ("contract", "other"), ("group", "ui"),
                           ("prompt_digest", ""), ("case", "different"), ("result", {"verdict": "verified"})):
            changed = copy.deepcopy(rows)
            changed[0][field] = bad
            self.assertEqual(retry_decision("adaptive", self.task, changed[:2]), "unverified")
        rows[0]["result"].pop("artifact")
        self.assertEqual(retry_decision("adaptive", self.task, rows[:1]), "unverified")
        self.assertEqual(retry_decision("adaptive", self.task, []), "missing_result")

    def test_no_retry_for_simple_ambiguous_repeated_delivery_or_token_unknown(self):
        for task, replies, expected in (
                (held_out()[0], ("B",), "simple_or_ambiguous"),
                (held_out()[-1], ("C",), "simple_or_ambiguous"),
                (self.task, ("A", "A"), "repeated_evidence"),
                (self.task, (Reply(None, "delivery_unknown", 2, 1),), "delivery_unknown"),
                (self.task, (Reply("A", "completed", None, 1),), "usage_unknown"),
                (self.task, (Reply(None, "invalid_answer", 5, 1),), "invalid_answer")):
            report = evaluate_task(Sequence(*replies), "adaptive", task, 1, "r")
            self.assertEqual((report["calls"], report["outcome"]), (len(replies), expected))
            self.assertFalse(report["success"])
        for limits, reason in ((Limits(fee_micros=0), "fee_unknown"), (Limits(tokens=100), "tokens"),
                               (Limits(calls=0), "calls"), (Limits(timeout_ms=0), "deadline")):
            trial = evaluate_task(Sequence(), "adaptive", self.task, 1, "r", limits=limits)
            self.assertEqual((trial["calls"], trial["outcome"]), (0, reason))

    def test_cancellation_and_deadline_win_even_over_verified_results(self):
        for termination in ("cancelled", "deadline"):
            ticks = [0]
            budget = Ledger("r", clock=lambda: ticks[0])

            def terminate():
                if termination == "cancelled":
                    budget.cancel()
                else:
                    ticks[0] = budget.deadline + 1

            trial = evaluate_task(Sequence("C", hook=terminate), "adaptive", self.task, 1, "r", budget=budget)
            self.assertEqual((trial["calls"], trial["outcome"], trial["tokens"]), (1, termination, 6))
            self.assertTrue(trial["observations"][0]["late"])
            self.assertFalse(trial["success"])

    def test_shared_preparation_counts_once_physically_and_once_in_each_arm(self):
        model = improving()
        report = compare(model, 2)
        self.assertFalse(report["production"])
        self.assertEqual(report["observed_once"]["calls"], 53 + 2*2*13)
        self.assertEqual(report["observed_once"]["tokens"], len(model.prompts)*12)
        self.assertIn("unknown_fee_micros", report["blockers"])
        self.assertIn("no_benefit", report["blockers"])
        self.assertEqual(report["decision"], "hold")
        for arm in report["arms"].values():
            self.assertEqual((arm["verified"], arm["ambiguous"]), (24, 2))
            self.assertEqual(arm["latency_ms"]["n"], 26)
            self.assertEqual(arm["including_preparation"]["calls"], 53 + 2*13)
            self.assertIsNone(arm["including_preparation"]["fee_micros"])
            self.assertEqual(arm["simple_max_calls"], 1)
        before, after = report["arms"]["fixed"], report["arms"]["adaptive"]
        after["roots"][0]["success"] = False
        self.assertIn("regression", gate(before, after))
        after["roots"].pop()
        self.assertIn("incomplete_comparison", gate(before, after))
        self.assertIn("proposal_not_eligible", compare(Fake(), 1)["blockers"])
