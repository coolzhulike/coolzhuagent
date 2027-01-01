"""用 NDK 的 clang 与独立 Rust 工具链构建。同一对照程序可在模拟器内运行。"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import uuid


ROOT = Path(__file__).resolve().parents[1]
TARGETS = {"arm64-v8a": "aarch64-linux-android", "x86_64": "x86_64-linux-android"}
OUTPUT = Path(os.getenv("CARGO_TARGET_DIR", ROOT / "target")).resolve()
NDK_REV = "28.2.13676358"


def compiler(ndk, target):
    host = {"Windows": "windows-x86_64", "Linux": "linux-x86_64", "Darwin": "darwin-x86_64"}[platform.system()]
    suffix = ".exe" if os.name == "nt" else ""
    tools = Path(ndk).resolve() / "toolchains" / "llvm" / "prebuilt" / host / "bin"
    cc = str((tools / ("clang" + suffix)).resolve(strict=True))
    arch = target.replace("-", "_")
    flags = "--target=" + target + "26"
    return {
        **os.environ, "CARGO_TARGET_DIR": str(OUTPUT),
        "CC_" + arch: cc, "AR_" + arch: str((tools / ("llvm-ar" + suffix)).resolve(strict=True)),
        "CXX_" + arch: str((tools / ("clang++" + suffix)).absolute()),
        "CFLAGS_" + arch: flags, "CXXFLAGS_" + arch: flags,
        f"CARGO_TARGET_{arch.upper()}_LINKER": cc,
        f"CARGO_TARGET_{arch.upper()}_RUSTFLAGS": "-C link-arg=" + flags + " -C link-arg=-Wl,-z,max-page-size=16384",
    }


def build(args, target, manifest, *extra):
    cmd = ["cargo", "+1.96.0", "build", "--locked", "--target", target,
           "--manifest-path", str(ROOT / manifest), *extra]
    if args.offline:
        cmd.append("--offline")
    if not args.debug:
        cmd.append("--release")
    subprocess.run(cmd, check=True, env=compiler(args.ndk, target))
    return OUTPUT / target / ("debug" if args.debug else "release")


def emulator(abi, hub, panda, serial):
    if not re.fullmatch(r"emulator-\d+", serial):
        raise SystemExit("只允许指定 Android 模拟器")

    def adb(*args):
        return subprocess.run(["adb", "-s", serial, *args], check=True, stdout=subprocess.PIPE,
                              encoding="utf8", timeout=650).stdout.strip()

    if adb("shell", "getprop", "ro.kernel.qemu") != "1":
        raise SystemExit("拒绝在物理设备上运行基准测试")
    if adb("shell", "getprop", "ro.product.cpu.abi") != abi:
        raise SystemExit("所选 ABI 与模拟器不符。请只指定当前模拟器原生 ABI。")
    # 只处理本次随机测试目录。失败保留现场供本地核查。
    folder = "/data/local/tmp/coolzhu-probe-" + uuid.uuid4().hex
    adb("shell", "mkdir", folder)
    rows = []
    for exe, options in [(hub, []), (panda, ["--batch"]), (panda, [])]:
        run = str(len(rows))
        remote = folder + "/probe-" + run
        adb("push", str(exe), remote)
        adb("shell", "chmod", "700", remote)
        result = adb("shell", remote, folder + "/run-" + run, "37", *options)
        record = json.loads(result.splitlines()[-1])
        rows.append(record)
        print(json.dumps(record), flush=True)
    if any(r["copies"] != 2000 or r["unique"] != 1000 for r in rows) or len({r["digest"] for r in rows}) != 1:
        raise SystemExit("模拟器对照未收敛")
    adb("shell", "rm", "-r", folder)


def main():
    sdk = os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT") or "."
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--ndk", default=os.getenv("ANDROID_NDK_HOME") or Path(sdk) / "ndk" / NDK_REV)
    p.add_argument("--abi", choices=TARGETS, action="append")
    p.add_argument("--emulator", action="store_true", help="在指定模拟器执行，不访问物理设备")
    p.add_argument("--serial", default="emulator-5572")
    p.add_argument("--app", action="store_true", help="生成供 Android 应用加载的 JNI 库")
    p.add_argument("--debug", action="store_true")
    p.add_argument("--offline", action="store_true")
    args = p.parse_args()
    if args.emulator and args.app:
        p.error("应用与探针需要分开构建")
    if args.emulator and len(args.abi or []) != 1:
        p.error("模拟器验证需要指定一个 ABI")
    for abi in args.abi or TARGETS:
        target = TARGETS[abi]
        if args.app:
            base = build(args, target, "Cargo.toml", "-p", "coolzhu-lan-android")
            libs = ROOT / "android/build/lan/jniLibs" / abi
            libs.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(base / "libcoolzhu_lan_android.so", libs / "libcoolzhu_lan_android.so")
            continue
        base = build(args, target, "Cargo.toml", "--example", "hub_review")
        probe = build(args, target, "probes/panda/Cargo.toml")
        if args.emulator:
            emulator(abi, base / "examples/hub_review", probe / "coolzhu-lan-panda-probe", args.serial)


if __name__ == "__main__":
    main()
