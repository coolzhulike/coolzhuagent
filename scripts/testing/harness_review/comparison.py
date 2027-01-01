"""#120 的独立对照，只执行 #119 规定的无副作用夹具，不接入正式模型循环。"""
import argparse
import json
from pathlib import Path
import time

from ..review_resources import distribution
from .ledger import Ledger, Limits, Refused, retry_decision
from .proposals import GROUPS, attempt, campaign, check_proposal, manifest, metrics
from .provider import local_provider
from .tasks import held_out


def evaluate_task(model, mode, task, cap, root, *, limits=Limits(), budget=None):
    if mode not in ("fixed", "adaptive") or type(cap) is not int or cap not in (1, 2, 3):
        raise ValueError("非法的对照组或召回上限")
    budget = budget or Ledger(root, limits)
    prior = []
    parent = None
    reason = "missing_result"
    while True:
        run_id = root if parent is None else f"{root}/child-{len(prior)}"
        try:
            ticket = budget.reserve(run_id, parent)
        except Refused as error:
            reason = str(error)
            break
        remaining = budget.begin(ticket)
        if remaining is None:
            budget.finish(ticket, None)
            reason = budget.block
            break
        trace = attempt(model, task, mode, cap, True, tuple(r["choice"] for r in prior), timeout=remaining)
        trace["dispatched"] = True
        budget.finish(ticket, trace)
        prior.append(trace)
        reason = budget.block or retry_decision(mode, task, prior)
        if reason != "retry":
            break
        parent = run_id
    report = budget.report()
    reason = report["blocked"] or reason
    report.update(outcome=reason, success=reason == "verified", case=task.key, group=task.group,
                  ambiguous=task.ambiguous, complex=task.complex)
    return report


def combine(a, b):
    return None if None in (a, b) else a + b


def aggregate(roots, shared):
    rows = [r["observation"] for root in roots for r in root["observations"]]
    known = [r for r in roots if not r["ambiguous"]]
    spent = metrics(rows)
    return {"attempt_cost": spent, "including_preparation": {
                "calls": spent["calls"] + shared["observed"]["calls"],
                "tokens": combine(spent["tokens"], shared["observed"]["tokens"]),
                "fee_micros": combine(spent["fee_micros"], shared["observed"]["fee_micros"]),
                "elapsed_ms": round(shared["wall_ms"] + sum(root["elapsed_ms"] for root in roots), 2)},
            "n": len(known), "verified": sum(r["success"] for r in known),
            "ambiguous": len(roots) - len(known),
            "latency_ms": distribution([root["elapsed_ms"] for root in roots]),
            "simple_max_calls": max((r["calls"] for r in roots if not r["complex"]), default=0),
            "roots": roots}


def gate(control, adaptive):
    failures = []
    old, new = control["including_preparation"], adaptive["including_preparation"]
    if (not control["n"] or control["n"] != adaptive["n"] or
            [r["case"] for r in control["roots"]] != [r["case"] for r in adaptive["roots"]]):
        failures.append("incomplete_comparison")
    if any(a["success"] and not b["success"] for a, b in zip(control["roots"], adaptive["roots"])):
        failures.append("regression")
    if adaptive["simple_max_calls"] > 1:
        failures.append("simple_retry")
    if any(root["active"] or root["blocked"] or root["calls"] < 1
           or root["outcome"] not in {"verified", "attempt_limit", "simple_or_ambiguous", "repeated_evidence"}
           for root in control["roots"] + adaptive["roots"]):
        failures.append("incomplete_run")
    improvement = adaptive["verified"] > control["verified"]
    for field in ("tokens", "fee_micros", "elapsed_ms", "calls"):
        if new[field] is None or old[field] is None:
            failures.append("unknown_" + field)
        elif new[field] > old[field]:
            failures.append("increased_" + field)
        elif field != "elapsed_ms" and new[field] < old[field]:
            improvement = True
    for percentile in ("p50", "p95"):
        if control["latency_ms"] and adaptive["latency_ms"] and (
                adaptive["latency_ms"][percentile] > control["latency_ms"][percentile]):
            failures.append("increased_" + percentile)
    if not improvement:
        failures.append("no_benefit")
    return failures


def compare(model, repeats=3):
    if type(repeats) is not int or not 1 <= repeats <= 10:
        raise ValueError("重复次数应为 1 至 10 次")
    start = time.perf_counter_ns()
    shared = campaign(model)
    proposals = shared["proposals"]
    now = int(time.time())
    if not all(check_proposal(proposals.get(g), manifest(), now) for g in GROUPS):
        return {"production": False, "shared": shared, "blockers": ["proposal_invalid"]}
    # 即使提案在 #119 没通过，独立评测仍可使用同一冻结参数。任何结论都不能越过人审。
    tasks = held_out()
    modes = ("fixed", "adaptive")
    roots = {mode: [] for mode in modes}
    for cycle in range(repeats):
        for i, task in enumerate(tasks):
            cap = proposals[task.group]["diff"]["after"]
            for mode in modes if (cycle+i) % 2 == 0 else modes[::-1]:
                result = evaluate_task(model, mode, task, cap, f"{mode}/{cycle}/{task.key}")
                roots[mode].append(result)
    arms = {mode: aggregate(roots[mode], shared) for mode in modes}
    failures = gate(arms["fixed"], arms["adaptive"])
    if shared["decision"] != "manual_review_required":
        failures.append("proposal_not_eligible")
    physical = shared["preparation"] + shared["trials"] + [
        entry["observation"] for runs in roots.values() for run in runs for entry in run["observations"]]
    return {"schema": 1, "production": False, "repeats": repeats, "shared": shared, "arms": arms,
            "blockers": failures, "observed_once": metrics(physical),
            "decision": "hold" if failures else "manual_review_required",
            "elapsed_ms": round((time.perf_counter_ns()-start)/1e6, 3)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeats", type=int, choices=range(1, 11), default=3)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("请保留既有记录并使用独立输出文件")
    with local_provider(args.server, args.model) as model:
        report = compare(model, args.repeats)
    with args.output.open("x", encoding="utf8") as handle:
        json.dump(report, handle, indent=2, ensure_ascii=False, allow_nan=False)
        handle.write("\n")
    print(report.get("decision", "hold"), report["blockers"], report.get("observed_once"))


if __name__ == "__main__":
    main()
