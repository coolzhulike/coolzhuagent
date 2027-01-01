"""#120 实验账本。资源、取消与截止都属于根，子执行只携带关联编号。"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import asdict, dataclass
from threading import Lock
import time

from .provider import CONFIG
from .tasks import LETTERS, fingerprint


@dataclass(frozen=True)
class Limits:
    calls: int = 3
    attempts: int = 3
    depth: int = 2
    concurrent: int = 1
    tokens: int = 6144
    timeout_ms: int = 60000
    fee_micros: int | None = None

    def __post_init__(self):
        for k, v in asdict(self).items():
            if k == "fee_micros" and v is None:
                continue
            if type(v) is not int or v < 0:
                raise ValueError("资源上限必须是非负整数")


class Refused(RuntimeError):
    """已拒绝，模型未调用。"""


@dataclass(frozen=True)
class Ticket:
    root: str
    run: str
    parent: str | None
    depth: int
    attempt: int
    reserved_tokens: int
    reserved_fee: int | None
    started_ns: int


def valid_number(n):
    return type(n) is int and n >= 0


class Ledger:
    def __init__(self, root, limits=Limits(), clock=time.monotonic_ns):
        self.root, self.limits, self.clock = root, limits, clock
        self.started = clock()
        self.deadline = self.started + limits.timeout_ms * 1_000_000
        self.lock = Lock()
        self.active = {}
        self.seen = {}
        self.dispatched = set()
        self.rows = []
        self.block = None
        self.cancelled = False
        self.peak = 0
        self.tokens = 0
        self.fees = 0
        self.unknown_usage = 0
        self.unknown_fees = 0

    def remaining(self):
        return max(0, (self.deadline - self.clock()) / 1e9)

    def cancel(self):
        with self.lock:
            self.cancelled = True
            self.block = "cancelled"

    def reserve(self, run, parent=None, fee_bound=None):
        with self.lock:
            if self.block:
                raise Refused(self.block)
            if not self.remaining():
                raise Refused("deadline")
            if not isinstance(run, str) or not run or run in self.seen:
                raise Refused("duplicate")
            if parent is None:
                if run != self.root or self.seen:
                    raise Refused("foreign_root")
                depth = 0
            else:
                if parent not in self.seen:
                    raise Refused("foreign_parent")
                depth = self.seen[parent].depth + 1
            if depth > self.limits.depth:
                raise Refused("depth")
            if len(self.active) >= self.limits.concurrent:
                raise Refused("concurrency")
            if len(self.seen) >= self.limits.calls:
                raise Refused("calls")
            if len(self.seen) >= self.limits.attempts:
                raise Refused("attempts")
            # 用上下文硬上限预留，不把预留数写成实际消耗。
            reserve = CONFIG["ctx"]
            if self.tokens + sum(t.reserved_tokens for t in self.active.values()) + reserve > self.limits.tokens:
                raise Refused("tokens")
            if fee_bound is not None and not valid_number(fee_bound):
                raise Refused("fee_bound")
            if self.limits.fee_micros is not None:
                if fee_bound is None:
                    raise Refused("fee_unknown")
                if self.fees + sum(t.reserved_fee for t in self.active.values()) + fee_bound > self.limits.fee_micros:
                    raise Refused("fee")
            ticket = Ticket(self.root, run, parent, depth, len(self.seen) + 1, reserve, fee_bound, self.clock())
            self.seen[run] = self.active[run] = ticket
            self.peak = max(self.peak, len(self.active))
            return ticket

    def begin(self, ticket):
        """与取消共用锁。越过投递点的调用必须结算，即使结果已经过期。"""
        with self.lock:
            if self.active.get(ticket.run) is not ticket or ticket.run in self.dispatched:
                raise Refused("duplicate_or_foreign_dispatch")
            remaining = self.remaining()
            if self.block or not remaining:
                self.block = self.block or "deadline"
                return None
            self.dispatched.add(ticket.run)
            return remaining

    def finish(self, ticket, outcome):
        with self.lock:
            if self.active.get(ticket.run) is not ticket:
                raise Refused("duplicate_or_foreign_settlement")
            sent = ticket.run in self.dispatched
            if not sent and not self.block:
                raise Refused("not_dispatched")
            # 未发请求的预留只释放，不生成一张伪造的零费用回执。
            outcome = deepcopy(outcome) if sent else {
                "status": self.block, "result": {"verdict": "unverified"}, "choice": None,
                "usage": None, "elapsed_ms": 0, "validation_ms": 0,
            }
            outcome["dispatched"] = sent
            usage = outcome["usage"] if sent else dict.fromkeys(
                ("tokens", "input_tokens", "output_tokens", "fee_micros"))
            tokens, fee = usage["tokens"], usage["fee_micros"]
            known = (valid_number(tokens) and valid_number(usage["input_tokens"])
                     and valid_number(usage["output_tokens"])
                     and tokens == usage["input_tokens"] + usage["output_tokens"])
            del self.active[ticket.run]
            if known:
                self.tokens += tokens
                if tokens > ticket.reserved_tokens:
                    self.block = self.block or "token_overrun"
            elif sent:
                self.unknown_usage += 1
                self.block = self.block or "usage_unknown"
            if valid_number(fee):
                self.fees += fee
                if ticket.reserved_fee is not None and fee > ticket.reserved_fee:
                    self.block = self.block or "fee_overrun"
            elif sent:
                self.unknown_fees += 1
                if self.limits.fee_micros is not None:
                    self.block = self.block or "fee_unknown"
            if not self.remaining():
                self.block = self.block or "deadline"
            if outcome["status"] != "completed":
                self.block = self.block or outcome["status"] or "delivery_unknown"
            self.rows.append({
                "root": self.root, "run": ticket.run, "parent": ticket.parent,
                "depth": ticket.depth, "attempt": ticket.attempt,
                "reserved_tokens": ticket.reserved_tokens, "reserved_fee_micros": ticket.reserved_fee,
                "started_ms": round((ticket.started_ns-self.started)/1e6, 3),
                "settled_ms": round((self.clock()-self.started)/1e6, 3),
                "late": self.cancelled or self.clock() >= self.deadline,
                "observation": outcome,
            })

    def report(self):
        with self.lock:
            return {"root": self.root, "limits": asdict(self.limits), "calls": len(self.dispatched),
                    "attempts": len(self.seen),
                    "settled": len(self.rows), "active": len(self.active), "peak_concurrent": self.peak,
                    "depth": max((t.depth for t in self.seen.values()), default=0),
                    "tokens": None if self.unknown_usage or self.active else self.tokens,
                    "known_tokens": self.tokens, "unknown_usage": self.unknown_usage,
                    "fee_micros": None if self.unknown_fees or self.active else self.fees,
                    "known_fee_micros": self.fees if any(
                        r["observation"]["dispatched"] and valid_number(r["observation"]["usage"]["fee_micros"])
                        for r in self.rows) else None,
                    "unknown_fees": self.unknown_fees, "cancelled": self.cancelled, "blocked": self.block,
                    "elapsed_ms": round((self.clock()-self.started)/1e6, 3),
                    "observations": deepcopy(self.rows)}


def retry_decision(mode, task, records, *, effect="pure", idempotent=False):
    if mode not in ("adaptive", "fixed"):
        return "invalid_mode"
    if effect != "pure" and not (effect == "idempotent" and idempotent is True):
        return "side_effect"
    if not records:
        return "missing_result"
    allowed = "goal_failed" if task.group == "code" else "wrong_target"
    previous = []
    for i, row in enumerate(records):
        if not isinstance(row, dict) or row.get("status") != "completed" or row.get("dispatched") is not True:
            return "delivery_unknown"
        choice, result, cap = row.get("choice"), row.get("result"), row.get("limit")
        if (choice not in tuple(LETTERS) or type(cap) is not int or cap not in (1, 2, 3)
                or cap != records[0]["limit"] or row.get("case") != task.key or row.get("group") != task.group
                or row.get("condition") != mode or row.get("contract") != task.contract()
                or row.get("prompt_digest") != fingerprint(task.message(cap, True, previous))
                or result != task.verify(choice)):
            return "unverified"
        if result["verdict"] == "verified":
            return "verified" if i == len(records)-1 else "unverified"
        if not task.complex or task.ambiguous:
            return "simple_or_ambiguous"
        if result["verdict"] != allowed or not result["artifact"] or not result["tests"]:
            return "unverified"
        if choice in previous:
            return "repeated_evidence"
        previous.append(choice)
    if len(records) >= (2 if mode == "fixed" else 3):
        return "attempt_limit"
    return "retry"
