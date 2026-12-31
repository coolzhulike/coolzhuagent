"""只用固定的提供商回执验证门禁。实际模型的独立测量由命令行入口执行。"""
import copy
import json
import tempfile
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from .proposals import (BASE, campaign, check_proposal, evaluate, fingerprint, manifest,
                        metrics, propose, reviewable, verify_report)
from .provider import Provider, Reply, local_provider, parse
from .tasks import LETTERS, development, held_out


class Fake:
    def __init__(self):
        self.prompts = []
        self.answers = {}

    def ask(self, prompt, timeout=30):
        self.prompts.append(prompt)
        return Reply(self.answers.get(prompt, "A"), "completed", 11, 1)


def correct(task):
    return next((letter for letter in LETTERS if task.verify(letter)["verdict"] == "verified"), "A")


def improving():
    fake = Fake()
    for task in held_out():
        best = correct(task)
        other = next(x for x in LETTERS if x != best)
        fake.answers[task.message(1, True)] = best
        for use_experience in (False, True):
            fake.answers[task.message(BASE, use_experience)] = other
    return fake


class TestProposals(unittest.TestCase):
    def test_independent_unique_contracts_and_fixed_actions(self):
        train = {fingerprint(t.visible()) for t in development()}
        self.assertTrue(train.isdisjoint(fingerprint(t.visible()) for t in held_out()))
        for task in development() + held_out():
            self.assertEqual(sum(task.verify(c)["verdict"] == "verified" for c in LETTERS),
                             0 if task.ambiguous else 1)
            self.assertEqual(task.verify("os.system('invalid')")["verdict"], "unverified")
            for value in (True, 0, -1, 5, "1", None):
                with self.assertRaises(ValueError):
                    task.message(value, False)

    def test_generation_does_not_receive_held_out_goals_or_contracts(self):
        fake = Fake()
        first, traces = propose(fake, development(), manifest(), 100)
        self.assertEqual(set(first), {"code", "ui"})
        self.assertEqual(len(traces), 14)
        self.assertEqual({t["status"] for t in traces}, {"completed"})
        self.assertFalse(any(t.goal in p for t in held_out() for p in fake.prompts))
        with self.assertRaises(ValueError):
            propose(fake, held_out(), manifest(), 100)

    def test_no_automatic_promotion_and_invalid_sources_block_review(self):
        report = campaign(improving(), 100)
        self.assertEqual(report["decision"], "manual_review_required")
        self.assertEqual(report["approval"], "not_approved")
        self.assertFalse(report["production"])
        self.assertEqual(report["observed"]["calls"], 53)
        self.assertEqual(report["observed"]["tokens"], 53*12)
        self.assertIsNone(report["observed"]["fee_micros"])
        self.assertTrue(reviewable(json.loads(json.dumps(report)), 101))
        p = report["proposals"]["code"]
        self.assertFalse(reviewable(report, 101, [p["id"]]))
        self.assertFalse(reviewable(report, p["expires"]))
        self.assertFalse(check_proposal(p, dict(manifest(), revision=2), 101))
        for change in ({"field": "permission"}, {"after": True}, {"after": 400}, {"script": "invalid"}):
            modified = copy.deepcopy(p)
            modified["diff"].update(change)
            del modified["id"]
            modified["id"] = fingerprint(modified)
            self.assertFalse(check_proposal(modified, manifest(), 101))
        for path in ("preparation", "trials"):
            altered = copy.deepcopy(report)
            altered[path][0]["result"]["artifact"] = "changed"
            self.assertFalse(reviewable(altered, 101))
        without_ui = [t for t in held_out() if t.group != "ui"]
        self.assertIn("missing:ui", evaluate(without_ui, report["trials"])[1])

    def test_loss_on_one_known_case_cannot_be_offset_by_many_wins(self):
        fake = improving()
        task = held_out()[0]
        fake.answers[task.message(BASE, False)] = correct(task)
        fake.answers[task.message(1, True)] = next(c for c in LETTERS if c != correct(task))
        report = campaign(fake, 100)
        self.assertIn("regression:code", report["blockers"])
        self.assertTrue(verify_report(report))
        self.assertFalse(reviewable(report, 101))
        self.assertIn("no_improvement", campaign(Fake(), 100)["blockers"])

    def test_unknown_usage_is_distinct_from_zero_and_parser_rejects_non_actions(self):
        response = {"choices": [{"finish_reason": "stop", "message": {"content": "A"}}]}
        self.assertIsNone(parse(response).tokens)
        response["usage"] = {"prompt_tokens": 0, "completion_tokens": 0}
        self.assertEqual(parse(response).tokens, 0)
        response["usage"]["total_tokens"] = 100
        self.assertEqual(parse(response).status, "inconsistent_usage")
        response["usage"] = {"prompt_tokens": True, "completion_tokens": 2}
        self.assertIsNone(parse(response).tokens)
        response["choices"][0]["message"]["content"] = "A\nB"
        self.assertIsNone(parse(response).choice)
        report = campaign(Fake(), 100)
        rows = report["trials"]
        rows[0]["usage"]["tokens"] = None
        self.assertIsNone(metrics(rows)["tokens"])

    def test_replay_checks_inputs_identifiers_and_aggregates(self):
        report = campaign(improving(), 100)
        for target, value in (
                (("production",), True), (("approval",), "approved"), (("manifest", "model", "seed"), 0),
                (("trials", -1, "status"), "delivery_unknown"), (("trials", 0, "choice"), "D"),
                (("trials", 1, "group"), "wrong"), (("trials", 1, "prompt_digest"), ""),
                (("trials", 1, "usage", "tokens"), True), (("trials", 1, "usage", "fee_micros"), 0),
                (("trials", 1, "id"), report["trials"][0]["id"]), (("preparation", 0, "status"), "invalid"),
                (("observed", "tokens"), 1), (("wall_ms",), -1), (("schema",), 2)):
            altered = copy.deepcopy(report)
            row = altered
            for key in target[:-1]:
                row = row[key]
            row[target[-1]] = value
            self.assertFalse(reviewable(altered, 101), target)
        self.assertTrue(reviewable(report, 101))

    def test_missing_provider_receipt_is_retained_not_retried_or_published(self):
        provider = Provider(1, "fake", Mock())
        provider._request = Mock(side_effect=TimeoutError())
        reply = provider.ask("test")
        self.assertEqual(reply.status, "delivery_unknown")
        self.assertEqual(provider._request.call_count, 1)
        provider.ask = Mock(return_value=reply)
        result = campaign(provider, 100)
        self.assertIn("incomplete_proposal", result["blockers"])
        self.assertEqual(result["proposals"], {})
        self.assertEqual(result["observed"]["unknown_usage"], 40)
        self.assertEqual(provider.ask.call_count, 40)
        self.assertFalse(reviewable(result, 101))

    def test_model_digest_is_checked_before_starting_any_service(self):
        with tempfile.TemporaryDirectory() as temp, patch("subprocess.Popen") as start:
            weights = Path(temp) / "invalid.gguf"
            weights.write_bytes(b"invalid")
            with self.assertRaises(ValueError):
                with local_provider(Path(temp) / "missing", weights):
                    self.fail("服务不应启动")
            start.assert_not_called()
