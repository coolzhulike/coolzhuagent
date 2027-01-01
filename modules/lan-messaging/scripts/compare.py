"""只启动独立测试二进制。在全新目录保存每轮结果，保留所有失败。"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes as win
import hashlib
import json
import platform
import os
from pathlib import Path
import subprocess
import time


class Memory(ctypes.Structure):
    _fields_ = [("size", win.DWORD), ("faults", win.DWORD)] + [
        (key, ctypes.c_size_t) for key in (
            "peak", "rss", "peak_paged", "paged", "peak_nonpaged", "nonpaged",
            "peak_pagefile", "pagefile",
        )]


def resources(process):
    if os.name != "nt":
        return {"cpu_ms": None, "peak_rss_mib": None}
    dll = ctypes.WinDLL("kernel32", use_last_error=True)
    # 进程退出后，Popen 仍持有该子进程句柄。只统计被测节点，排除编译器及当前脚本。
    handle = win.HANDLE(int(process._handle))
    times = [ctypes.c_uint64() for _ in range(4)]
    mem = Memory()
    mem.size = ctypes.sizeof(mem)
    cpu = rss = None
    if dll.GetProcessTimes(handle, *(ctypes.byref(v) for v in times)):
        cpu = round((times[2].value + times[3].value) / 10000, 2)
    if dll.K32GetProcessMemoryInfo(handle, ctypes.byref(mem), mem.size):
        rss = round(mem.peak / 2**20, 2)
    return {"cpu_ms": cpu, "peak_rss_mib": rss}


def run(binary, output, mode, seed, batch=False):
    run_dir = output / f"{mode}-{seed}"
    start = time.monotonic()
    with (output / f"{mode}-{seed}.log").open("xb") as err, subprocess.Popen(
        [str(binary.resolve(strict=True)), str(run_dir.resolve()), str(seed)]
        + (["--batch"] if batch and mode == "panda" else []),
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ) as child:
        try:
            data = child.communicate(timeout=600)[0]
            state = "completed" if child.returncode == 0 else "failed"
        except subprocess.TimeoutExpired:
            child.kill()
            data = child.communicate()[0]
            state = "timeout"
        stats = resources(child)
    details = {"mode": mode, "seed": seed, "state": state, "exit": child.returncode,
               "elapsed_ms": round((time.monotonic() - start) * 1000, 2), **stats,
               "retained_bytes": sum(p.stat().st_size for p in run_dir.rglob("*") if p.is_file())}
    if state == "completed":
        try:
            result = json.loads(data)
            if (result["unique"] != 1000 or result["copies"] != 2000 or result["seed"] != seed
                    or len(result["phase_sync_ms"]) != 3
                    or (mode == "panda" and result.get("max_batch", 1) != (4 if batch else 1))
                    or result["transport"] != {"hub": "hub-tls13", "panda": "p2panda-space"}[mode]):
                raise ValueError
            details["measurement"] = result
        except (ValueError, KeyError, TypeError):
            details["state"] = "invalid"
    return details


def file_digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def manifest(args):
    root = Path(__file__).resolve().parents[1]
    return {
        "system": platform.system(),
        "release": platform.release(),
        "machine": platform.machine(),
        "logical_processors": os.cpu_count(),
        "sha256": {
            name: file_digest(path) for name, path in {
                "hub": args.hub, "panda": args.panda,
                "hub_lock": root / "Cargo.lock",
                "panda_lock": root / "probes/panda/Cargo.lock",
            }.items()
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hub", required=True, type=Path)
    parser.add_argument("--panda", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--batch", action="store_true", help="P2P 对照另测四条一批")
    args = parser.parse_args()
    args.out.mkdir(parents=True)
    environment = manifest(args)
    records = []
    for idx, seed in enumerate((13, 37, 71)):
        for mode in (("panda", "hub") if idx % 2 else ("hub", "panda")):
            result = run(getattr(args, mode), args.out, mode, seed, args.batch)
            print(mode, seed, result["state"], result["elapsed_ms"], flush=True)
            records.append(result)
            (args.out / f"{mode}-{seed}.json").write_text(
                json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf8")
    success = (all(row["state"] == "completed" for row in records)
               and len({row["measurement"]["digest"] for row in records}) == 1)
    (args.out / "results.json").write_text(json.dumps(
        {"schema": 1, "loopback": True, "all_converged": success, "panda_batch": args.batch,
         "environment": environment, "records": records},
        allow_nan=False, indent=2) + "\n", encoding="utf8")
    return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())
