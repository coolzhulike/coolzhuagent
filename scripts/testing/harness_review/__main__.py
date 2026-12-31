"""运行隔离的 #119 和 #120 评审。不加载工作区配置、不写发布策略。"""
import argparse
import json
from pathlib import Path

from .proposals import campaign
from .provider import local_provider


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True, type=Path)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("输出文件已经存在，请保留旧轮次并使用新文件名")
    with local_provider(args.server, args.model) as model:
        report = campaign(model)
    with args.output.open("x", encoding="utf8") as file:
        json.dump(report, file, ensure_ascii=False, indent=2, allow_nan=False)
        file.write("\n")
    print(report["decision"], report["observed"])


if __name__ == "__main__":
    main()
