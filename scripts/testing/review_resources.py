"""本地离线评测用的只读计数器。进程组同时采样，不把缓存大小当作进程开销。"""
from __future__ import annotations

import ctypes
from functools import cache
import hashlib
import math
import os
import shutil
import subprocess
from pathlib import Path


def checked(path: Path, expected: str) -> Path:
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected:
            raise ValueError(f"本地文件与固定版本不符 {path.name}")
    return path


def distribution(samples):
    values = sorted(samples)
    if not values:
        return None

    def quantile(p):
        return round(values[math.ceil(len(values) * p) - 1], 3)

    return {"n": len(values), "p50": quantile(0.50), "p95": quantile(0.95)}


def board_memory_mib():
    """仅报告整卡读数。不将 Windows 上其他应用的显存计入本地模型。"""
    if not shutil.which("nvidia-smi"):
        return None
    try:
        result = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            timeout=10, text=True, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return [int(v) for v in result.splitlines()]
    except (ValueError, OSError, subprocess.SubprocessError):
        return None


@cache
def _windows_api():
    from ctypes import wintypes as win

    class Memory(ctypes.Structure):
        _fields_ = [("size", win.DWORD), ("faults", win.DWORD)] + [
            (name, ctypes.c_size_t) for name in (
                "peak", "rss", "peak_paged", "paged", "peak_nonpaged",
                "nonpaged", "pagefile", "peak_pagefile",
            )
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = win.HANDLE
    kernel.OpenProcess.argtypes = [win.DWORD, win.BOOL, win.DWORD]
    kernel.GetProcessTimes.argtypes = [win.HANDLE] + [ctypes.POINTER(ctypes.c_uint64)] * 4
    kernel.K32GetProcessMemoryInfo.argtypes = [win.HANDLE, ctypes.POINTER(Memory), win.DWORD]
    kernel.CloseHandle.argtypes = [win.HANDLE]
    return kernel, Memory


def _windows_process(pid):
    kernel, Memory = _windows_api()
    handle = kernel.OpenProcess(0x0400 | 0x0010, False, pid)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        counters = Memory()
        counters.size = ctypes.sizeof(counters)
        times = [ctypes.c_uint64() for _ in range(4)]
        if not kernel.K32GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.size):
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel.GetProcessTimes(handle, *(ctypes.byref(t) for t in times)):
            raise ctypes.WinError(ctypes.get_last_error())
        return counters.rss, (times[2].value + times[3].value) / 10_000
    finally:
        kernel.CloseHandle(handle)


def _process(pid):
    if os.name == "nt":
        return _windows_process(pid)
    fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    return (int(fields[21]) * os.sysconf("SC_PAGE_SIZE"),
            (int(fields[11]) + int(fields[12])) * 1000 / os.sysconf("SC_CLK_TCK"))


class Resources:
    def __init__(self, *children):
        self.pids = (os.getpid(), *children)
        self.samples = []
        self.initial_cpu = self.sample()

    def sample(self):
        values = [_process(pid) for pid in self.pids]
        self.samples.append(sum(row[0] for row in values))
        return sum(row[1] for row in values)

    def report(self):
        cpu = self.sample() - self.initial_cpu
        return {
            "cpu_ms": round(cpu, 2),
            "rss_start_mib": round(self.samples[0] / 2**20, 2),
            "rss_end_mib": round(self.samples[-1] / 2**20, 2),
            "rss_sample_peak_mib": round(max(self.samples) / 2**20, 2),
            "rss_samples": len(self.samples),
        }
