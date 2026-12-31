"""#117 的离线实测。由 Rust 生成固定语料并预过滤，评分标签从不随查询发回检索器。"""
from __future__ import annotations

import argparse
import base64
import json
import os
import platform
import subprocess
import time
from collections import Counter
from pathlib import Path

import numpy as np
import onnxruntime as ort
import tokenizers
from tokenizers import Tokenizer

from review_resources import Resources, board_memory_mib, checked, distribution

MODEL = "Xenova/bge-small-zh-v1.5@75c43b069aac4d136ba6bc1122f995fedcfd2781/onnx/model_quantized.onnx"
TOKENIZER = "Qwen/Qwen2.5-0.5B-Instruct@7ae557604adf67be50417f59c2c2f167def9a775"
MODES = ("keyword", "semantic", "small", "adaptive", "full")
CLOCK = time.perf_counter_ns


class Models:
    def __init__(self, root):
        weights = checked(root / "bge/onnx/model_quantized.onnx",
                          "15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc")
        bge = checked(root / "bge/tokenizer.json",
                      "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26")
        qwen = checked(root / "tok/tokenizer.json",
                       "c0382117ea329cdf097041132f6d735924b697924d6f6fc3945713e96ce87539")
        self.qwen = Tokenizer.from_file(str(qwen))
        self.bge = Tokenizer.from_file(str(bge))
        self.bge.enable_truncation(max_length=512)
        self.bge.enable_padding(pad_id=0, pad_token="[PAD]")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.model = ort.InferenceSession(str(weights), sess_options=options, providers=["CPUExecutionProvider"])

    def tokens(self, text):
        return len(self.qwen.encode(text, add_special_tokens=False).ids)

    def vectors(self, texts):
        data = self.bge.encode_batch(texts)
        inputs = {name: np.array([getattr(t, field) for t in data], dtype=np.int64)
                  for name, field in (("input_ids", "ids"), ("token_type_ids", "type_ids"),
                                      ("attention_mask", "attention_mask"))}
        cls = self.model.run(["last_hidden_state"], inputs)[0][:, 0, :]
        vectors = cls / np.linalg.norm(cls, axis=1, keepdims=True)
        if not np.isfinite(vectors).all() or vectors.shape != (len(texts), 512):
            raise ValueError("本机嵌入输出异常")
        return [base64.b64encode(v.astype("<f4").tobytes()).decode("ascii") for v in vectors]

    def query(self, text):
        return self.vectors(["为这个句子生成表示以用于检索相关文章：" + text])[0]


class Review:
    """只运行显式指定的本地 memory_review 二进制，使用匿名管道，退出时关闭临时库。"""
    def __init__(self, binary, dataset):
        self.child = subprocess.Popen(
            [str(binary.resolve()), "--local-review", dataset], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, text=True, encoding="utf8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

    def __enter__(self):
        return self

    def __exit__(self, kind, value, traceback):
        try:
            self.child.stdin.close()
            code = self.child.wait(timeout=15)
        except (BrokenPipeError, subprocess.TimeoutExpired):
            self.child.kill()
            self.child.wait()
            raise
        finally:
            self.child.stdout.close()
        if code and kind is None:
            raise RuntimeError(f"Rust 评测进程退出 {code}")

    def receive(self):
        line = self.child.stdout.readline()
        if not line:
            raise RuntimeError("Rust 评测进程未交回结果")
        return json.loads(line)

    def call(self, value):
        self.child.stdin.write(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")
        self.child.stdin.flush()
        return self.receive()

    def prepare(self, models):
        resource = Resources(self.child.pid)
        start = CLOCK()
        self.data = self.receive()
        self.available = {r["id"] for r in self.data["eligible"]}
        self.rules = {r["id"] for r in self.data["eligible"] if r["rule"]}
        self.history = [r["text"] for r in self.data["eligible"] if r["id"].startswith("history-")]
        rows = self.data["eligible"]
        embeddings = []
        for i in range(0, len(rows), 16):
            batch = rows[i:i+16]
            vectors = models.vectors([r["text"] for r in batch])
            embeddings.extend({"id": row["id"], "vector": v, "tokens": models.tokens(row["text"])}
                              for row, v in zip(batch, vectors, strict=True))
            resource.sample()
        if not self.call(embeddings).get("indexed"):
            raise RuntimeError("索引未完整提交")
        return {"raw_rows": self.data["rows"], "visible": len(rows), "rules": sorted(self.rules),
                "index_ms": round((CLOCK() - start) / 1e6, 2), **resource.report()}


def summary(history):
    """长历史的确定性抽取摘要。仅取可见的无答案干扰记录，按主题保留最近三项。"""
    latest = {}
    for text in reversed(history):
        _, _, content = text.partition("，")
        subject, _, _ = content.partition("。")
        latest.setdefault(subject, content)
    return "\n".join(list(latest.values())[:3])


def measure(review, models, mode, repeats, **extra):
    scores = Counter()
    evidence, latency, retrieval, embedding, context, summary_time = [], [], [], [], [], []
    resource = Resources(review.child.pid)
    pass_rss = []
    cases = review.data["cases"]
    for cycle in range(repeats):
        for i, case in enumerate(cases):
            started = CLOCK()
            query = case["query"]
            compact = summary(review.history)
            summarized = CLOCK()
            vector = models.query(query) if mode != "keyword" else None
            embedded = CLOCK()
            response = review.call({"mode": mode, "query": query, "vector": vector, **extra})
            item = response["result"]
            prompt = "\n".join(filter(None, (compact, item["prompt"], query)))
            count = models.tokens(prompt)
            ended = CLOCK()
            latency.append((ended - started) / 1e6)
            embedding.append((embedded - summarized) / 1e6)
            summary_time.append((summarized - started) / 1e6)
            retrieval.append(response["retrieve_us"] / 1000)
            context.append(count)
            resource.sample()
            if i == len(cases) - 1:
                pass_rss.append(round(resource.samples[-1] / 2**20, 2))
            ids = item["ids"]
            selected = set(ids)
            if (not review.rules <= selected <= review.available or len(ids) != len(selected)
                    or len(ids) > review.data["limit"] or item["body_tokens"] > review.data["budget"]):
                raise AssertionError("越界、漏规则、重复或超预算")
            if cycle:
                if ids != evidence[i]["ids"] or count != evidence[i]["tokens"]:
                    raise AssertionError("同一输入的排序或上下文发生漂移")
                continue
            chosen = selected - review.rules
            expected = set(case["expected"])
            wrong = chosen - expected
            missing = expected - selected
            scores.update(expected=len(expected), found=len(expected) - len(missing),
                          non_rule=len(chosen), wrong=len(wrong), abstain=int(not expected),
                          correct_abstain=int(not expected and not chosen),
                          probes=item["reranked"], fallback=int(item["fallback"]))
            evidence.append({"case": i, "group": case["group"], "ids": ids,
                             "missed": sorted(missing), "wrong": sorted(wrong),
                             "tokens": count, "reranked": item["reranked"], "cache": response.get("cache")})
    return {"scores": dict(scores), "query_to_context_ms": distribution(latency),
            "rust_retrieve_and_render_ms": distribution(retrieval), "query_embedding_ms": distribution(embedding),
            "summary_ms": distribution(summary_time), "context_tokens": distribution(context),
            "tokens_one_pass": sum(x["tokens"] for x in evidence), "cases": evidence,
            "rss_after_passes_mib": pass_rss, **resource.report()}


def run(binary, models, repeats):
    result = {}
    for dataset in ("fixed", "extended"):
        with Review(binary, dataset) as review:
            setup = review.prepare(models)
            setup["methods"] = {method: measure(review, models, method, repeats) for method in MODES}
            result[dataset] = setup
    return result


def pressure(binary, models, repeats):
    result = {}
    for dataset in ("pressure", "shifted"):
        with Review(binary, dataset) as review:
            setup = review.prepare(models)
            reference = measure(review, models, "adaptive", repeats)
            methods = {"unlimited": reference}
            for kib in (128, 512, 2048):
                for policy in ("fifo", "value", "protected"):
                    current = measure(review, models, "adaptive", repeats, cache={"kib": kib, "policy": policy})
                    methods[f"{policy}_{kib}"] = current
                    stats = [c["cache"] for c in current["cases"]]
                    if any(r["resident"] > kib * 1024 or r["cold_rows"] > 1024 for r in stats):
                        raise AssertionError("缓存或单次回源超限")
                    missing = []
                    recovered = []
                    for i, (case, baseline) in enumerate(zip(current["cases"], reference["cases"], strict=True)):
                        if case["ids"] != baseline["ids"]:
                            missing.append(i)
                        probe = stats[i]
                        if (set(probe["first_ids"]) - review.rules and
                                set(baseline["ids"]) - set(probe["first_ids"]) and case["ids"] == baseline["ids"]):
                            recovered.append(i)
                    current["cache_summary"] = {
                        "hot_bytes": max(r["resident"] for r in stats),
                        "max_decode_bytes": max(r["decoded"] for r in stats),
                        "rebuild_ms": sum(r["rebuild_us"] for r in stats) / 1000,
                        "changed_cases": missing, "partial_recoveries": recovered,
                        "fallback_reasons": dict(Counter(r["reason"] for r in stats if r["reason"])),
                    }
                    if policy == "protected" and missing:
                        raise AssertionError(f"保护档偏离持久层选择 {missing}")
            setup["methods"] = methods
            result[dataset] = setup
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pressure", action="store_true")
    parser.add_argument("--models", type=Path, required=True)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeats", type=int, default=6, choices=range(1, 101))
    args = parser.parse_args()
    os.environ["TOKENIZERS_PARALLELISM"] = "false"
    initial = board_memory_mib()
    setup = Resources()
    start = CLOCK()
    models = Models(args.models)
    report = {"model": MODEL, "tokenizer": TOKENIZER, "providers": models.model.get_providers(),
              "os": platform.platform(), "repeats": args.repeats,
              "python": platform.python_version(), "ort": ort.__version__, "numpy": np.__version__,
              "tokenizers": tokenizers.__version__, "load_ms": round((CLOCK() - start) / 1e6, 2),
              "load_resources": setup.report(), "gpu_board_start_mib": initial, "production": False}
    experiment = pressure if args.pressure else run
    report["datasets"] = experiment(args.binary, models, args.repeats)
    report["gpu_board_end_mib"] = board_memory_mib()
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
