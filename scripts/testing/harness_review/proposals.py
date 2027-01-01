"""#119。生成阶段只读取开发题。只允许隔离环境中的 recall.max_beads，正式策略没有写入口。"""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
import math
from dataclasses import asdict
from pathlib import Path
import time

from ..review_resources import distribution
from .provider import CONFIG
from .tasks import BEADS, LESSONS, LETTERS, development, fingerprint, held_out

GROUPS = ("code", "ui")
BASE = 4
AVAILABLE = dict(zip(LETTERS, (1, 2, 3), strict=True))
FIELD = "recall.max_beads"
SCOPE = "synthetic-only"
CLOCK = time.perf_counter_ns


def manifest():
    return {"revision": 1, "scope": SCOPE, "component": "memory_policy",
            "source": "isolated_review_fixture", "model": deepcopy(CONFIG), "rules": fingerprint(BEADS),
            "experience": fingerprint(LESSONS), "policy": {FIELD: BASE},
            "permissions": "none", "approvals": "required", "effects": "none",
            "sources": {name: fingerprint(Path(__file__).with_name(name).read_text(encoding="utf8"))
                        for name in ("tasks.py", "provider.py", "proposals.py")}}


def total(records, key):
    values = [r["usage"][key] for r in records]
    if any(type(v) is not int or v < 0 for v in values):
        return None
    return sum(values)


def metrics(records):
    records = [r for r in records if r.get("dispatched", True)]
    return {"calls": len(records), "tokens": total(records, "tokens"),
            "input_tokens": total(records, "input_tokens"), "output_tokens": total(records, "output_tokens"),
            "fee_micros": total(records, "fee_micros"),
            "unknown_usage": sum(row["usage"]["tokens"] is None for row in records),
            "unknown_fee": sum(row["usage"]["fee_micros"] is None for row in records),
            "verified": sum(row["result"]["verdict"] == "verified" for row in records),
            "validation_ms": round(sum(row["validation_ms"] for row in records), 3),
            "observed_ms": round(sum(row["elapsed_ms"] for row in records), 3),
            "latency_ms": distribution([row["elapsed_ms"] for row in records])}


def observe(model, key, prompt, verify, timeout=30):
    start = CLOCK()
    reply = model.ask(prompt, timeout=timeout)
    returned = CLOCK()
    result = verify(reply.choice if reply.status == "completed" else None)
    end = CLOCK()
    detail = asdict(reply)
    choice, status = detail.pop("choice"), detail.pop("status")
    detail["tokens"] = reply.tokens
    return {"id": key, "prompt_digest": fingerprint(prompt), "status": status, "choice": choice,
            "result": result, "usage": detail, "elapsed_ms": round((end-start)/1e6, 3),
            "validation_ms": round((end-returned)/1e6, 4)}


def attempt(model, task, condition, cap, use_lesson, previous=(), timeout=30, *, capture=observe):
    prompt = task.message(cap, use_lesson, previous)
    trace = capture(model, f"{condition}/{task.key}/{1 + len(previous)}", prompt, task.verify, timeout)
    trace.update(case=task.key, group=task.group, contract=task.contract(), condition=condition, limit=cap)
    return trace


def check_proposal(proposal, current, now, revoked=()):
    """只返回人审资格。无论何种返回值，本脚本均没有正式发布能力。"""
    if not isinstance(proposal, dict) or set(proposal) != {"group", "source", "diff", "created",
                                                            "expires", "evidence", "id", "scope"}:
        return False
    identity = fingerprint({k: v for k, v in proposal.items() if k != "id"})
    change = proposal["diff"]
    return (proposal["id"] == identity and identity not in revoked and proposal["scope"] == SCOPE
            and proposal["group"] in GROUPS and proposal["source"] == fingerprint(current)
            and type(proposal["created"]) is int and type(proposal["expires"]) is int
            and proposal["created"] <= now < proposal["expires"]
            and proposal["expires"] - proposal["created"] == 7 * 86400
            and isinstance(proposal["evidence"], str) and len(proposal["evidence"]) == 64
            and isinstance(change, dict) and set(change) == {"field", "before", "after"}
            and change["field"] == FIELD and change["before"] == BASE
            and type(change["after"]) is int and change["after"] in AVAILABLE.values())


def propose(model, tasks, current, now, *, capture=observe):
    if ([t.contract() for t in tasks] != [t.contract() for t in development()] or
            any(not t.key.startswith("dev-") for t in tasks)):
        raise ValueError("提案只能读取独立开发集")
    trace, proposals = [], {}
    for group in GROUPS:
        cohort = [t for t in tasks if t.group == group]
        if not cohort:
            raise ValueError("缺少开发组")
        development_results, table = [], {}
        for option, cap in AVAILABLE.items():
            rows = [attempt(model, t, "development-" + option, cap, True, capture=capture) for t in cohort]
            development_results.extend(rows)
            score = metrics(rows)
            table[option] = {"limit": cap, "passed": score["verified"], "tokens": score["tokens"]}
        description = "\n".join(f"{k}. 召回上限 {v['limit']}，通过 {v['passed']}，Token {v['tokens']}"
                                for k, v in table.items())
        prompt = f"为 {group} 任务选择召回上限。先选通过数最高的，并列时选总 Token 最少的。只输出 A、B 或 C。\n{description}"
        proposal_row = capture(model, "propose/" + group, prompt, lambda letter: {
            "verdict": "allowlisted" if letter in AVAILABLE else "unverified",
            "artifact": fingerprint([group, table, letter]), "tests": 1,
        })
        trace += development_results + [proposal_row]
        cap = AVAILABLE.get(proposal_row["choice"])
        if cap is None or any(r["status"] != "completed" for r in development_results):
            continue
        item = {"group": group, "scope": SCOPE, "source": fingerprint(current),
                "diff": {"field": FIELD, "before": BASE, "after": cap},
                "created": now, "expires": now + 7*86400,
                "evidence": fingerprint(development_results + [proposal_row])}
        proposals[group] = {**item, "id": fingerprint(item)}
    return proposals, trace


def evaluate(tasks, rows):
    results = {}
    blockers = []
    for group in GROUPS:
        subset = [t for t in tasks if t.group == group and not t.ambiguous]
        if not subset:
            blockers.append("missing:" + group)
            continue
        passed = {mode: set() for mode in ("baseline", "experience", "candidate")}
        for task in subset:
            for mode in passed:
                matches = [r for r in rows if r["case"] == task.key and r["condition"] == mode]
                if len(matches) != 1 or matches[0]["contract"] != task.contract():
                    blockers.append("missing_or_duplicate:" + task.key)
                    continue
                row = matches[0]
                if row["status"] != "completed" or row["usage"]["tokens"] is None:
                    blockers.append("incomplete:" + task.key)
                if row["result"]["verdict"] == "verified":
                    passed[mode].add(task.key)
        control = passed["baseline"] | passed["experience"]
        regressions = sorted(control - passed["candidate"])
        if regressions:
            blockers.append("regression:" + group)
        results[group] = {"n": len(subset), "passed": {k: len(v) for k, v in passed.items()},
                          "regressions": regressions, "improvements": sorted(passed["candidate"] - control)}
    if not any(v["improvements"] for v in results.values()):
        blockers.append("no_improvement")
    return results, blockers


def campaign(model, now=None, *, capture=observe):
    started = CLOCK()
    now = int(time.time()) if now is None else now
    current, train = manifest(), development()
    proposals, preparation = propose(model, train, current, now, capture=capture)
    # 选定后才构造验收集，任何结果均不回流重新选阈值。
    tasks = held_out()
    if {t.key for t in train} & {t.key for t in tasks} or (
            {fingerprint(t.visible()) for t in train} & {fingerprint(t.visible()) for t in tasks}):
        raise ValueError("开发与验收来源重复")
    checks = [check_proposal(proposals.get(g), current, now) for g in GROUPS]
    rows = []
    for task in tasks:
        rows.append(attempt(model, task, "baseline", BASE, False, capture=capture))
        rows.append(attempt(model, task, "experience", BASE, True, capture=capture))
        if all(checks):
            rows.append(attempt(model, task, "candidate", proposals[task.group]["diff"]["after"], True, capture=capture))
    comparison, blockers = evaluate(tasks, rows)
    if not all(checks) or any(r["usage"]["tokens"] is None for r in preparation):
        blockers.append("incomplete_proposal")
    if any(r["status"] != "completed" or r["usage"]["tokens"] is None for r in rows):
        blockers.append("incomplete_trials")
    return {
        "schema": 1, "production": False, "approval": "not_approved",
        "decision": "rejected" if blockers else "manual_review_required",
        "blockers": sorted(set(blockers)), "manifest": current, "proposals": proposals,
        "fixtures": {"development": [t.contract() for t in train], "held_out": [t.contract() for t in tasks],
                     "ambiguous": [t.key for t in tasks if t.ambiguous]},
        "groups": comparison, "generation": metrics(preparation),
        "by_condition": {mode: metrics([r for r in rows if r["condition"] == mode])
                         for mode in ("baseline", "experience", "candidate")},
        "observed": metrics(preparation + rows), "wall_ms": round((CLOCK()-started)/1e6, 2),
        "outcomes": dict(Counter(r["result"]["verdict"] for r in rows)),
        "preparation": preparation, "trials": rows,
    }


def verify_report(report):
    """离线重建整份人审记录。校验一致性不构成来源认证或发布授权。"""
    def valid_ms(value):
        return type(value) in (float, int) and math.isfinite(value) and value >= 0

    def replay(_, key, prompt, verify, timeout=30):
        # 按生成、提议、盲测的原顺序核对每个输入。只运行固定校验器，不执行工件中的代码。
        row = next(records)
        usage = row["usage"]
        choice = row["choice"]
        if (row["id"] != key or row["prompt_digest"] != fingerprint(prompt)
                or row["status"] != "completed" or choice not in tuple(LETTERS)
                or not valid_ms(row["elapsed_ms"]) or not valid_ms(row["validation_ms"])
                or any(type(usage[k]) is not int or usage[k] < 0 for k in
                       ("input_tokens", "output_tokens", "tokens"))
                or usage["tokens"] != usage["input_tokens"] + usage["output_tokens"]
                or usage["tokens"] > CONFIG["ctx"] or usage["output_tokens"] > CONFIG["max_tokens"]
                or usage["fee_micros"] is not None):
            raise ValueError("人审记录与本地模型契约不符")
        return {"id": key, "prompt_digest": fingerprint(prompt), "status": "completed", "choice": choice,
                "result": verify(choice), "usage": {k: usage[k] for k in
                ("input_tokens", "output_tokens", "tokens", "fee_micros")},
                "elapsed_ms": row["elapsed_ms"], "validation_ms": row["validation_ms"]}

    try:
        if not valid_ms(report["wall_ms"]):
            return False
        proposals = report["proposals"]
        if set(proposals) != set(GROUPS):
            return False
        records = iter(report["preparation"] + report["trials"])
        expected = campaign(None, proposals["code"]["created"], capture=replay)
        expected["wall_ms"] = report["wall_ms"]
        return fingerprint(expected) == fingerprint(report)
    except (KeyError, TypeError, ValueError, IndexError, AttributeError, StopIteration, OverflowError):
        return False


def reviewable(report, now, revoked=()):
    """历史结果即使可重放，也可能未通过对照、已过期或已撤销。"""
    return (verify_report(report) and report["decision"] == "manual_review_required"
            and all(check_proposal(report["proposals"][g], manifest(), now, revoked) for g in GROUPS))
