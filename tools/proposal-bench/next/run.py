"""Exact measurements for one asset root. The score script compares any two outputs."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import gzip
import json
import math
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def history(name):
    return json.loads(
        subprocess.check_output(["git", "show", f"835ef8f:measurements/proposal-bench/{name}.json"], cwd=ROOT)
    )


SUITES = [
    "samples",
    "independent",
    "mixed",
    "combinations",
    "boundary",
    "coding",
    "withheld",
    "traces",
    "mutations",
]


def run(args, suite):
    # Split by original example to bound peak WASM and JS memory in long histories.
    jobs = [[]]
    if suite == "mutations":
        originals = history("candidate-samples")["rows"]
        jobs = [[r["family"], r["name"]] for r in sorted(originals, key=lambda r: -r["input"])]

    def measure(task):
        index, job = task
        out = Path(tmp) / str(index)
        subprocess.run(["bun", HERE / "measure.ts", args.assets, suite, out, *job], check=True, cwd=ROOT)
        return json.loads(out.read_text())

    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(args.workers) as pool:
        results = list(pool.map(measure, enumerate(jobs)))
        data = results[0]["metadata"]
        meta = args.out / "assets.json"
        if any(r["metadata"] != data for r in results) or (
            meta.exists() and json.loads(meta.read_text()) != data
        ):
            raise ValueError("Asset mismatch. Use a separate destination per build.")
        if args.baseline and data != history("candidate-samples")["metadata"]:
            raise ValueError("Wrong assets for baseline 835ef8f")
        meta.write_text(json.dumps(data, indent=2) + "\n")
        rows = [row for r in results for row in r["rows"]]
        if len(set(r["id"] for r in rows)) != len(rows):
            raise ValueError("Duplicate input keys")
        if args.baseline and suite in ("samples", "independent", "mixed"):
            old = history(f"candidate-{suite}")["rows"]
            for a, b in zip(old, rows, strict=True):
                if (a["family"] + "/" + a["name"], a["sha256"], a["size"]) != (b["id"], b["sha"], b["size"]):
                    raise ValueError("Historical mismatch " + b["id"])
        if args.baseline and suite == "mutations":
            ref = history("perturbations")["tests"]
            if len(rows) != ref["n"] or sum(r["size"] for r in rows) != ref["candidate"]:
                raise ValueError("Historical mutation mismatch")
        with (args.out / (suite + ".csv")).open("w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator="\n")
            w.writeheader()
            w.writerows(sorted(rows, key=lambda r: r["id"]))
        if suite == "samples":
            times = results[0]["timing"]
            perf = {
                k: round(sorted(t[k] for t in times)[math.ceil(0.9 * len(times)) - 1], 3)
                for k in ("enc", "dec")
            }
            perf["peakDecoderBytes"] = results[0]["peak"]
            (args.out / "performance.json").write_text(json.dumps(perf, indent=2) + "\n")
        if (Path(tmp) / "0.costs").exists():
            with (args.out / (suite + ".costs.jsonl.gz")).open("wb") as stream:
                with gzip.GzipFile(filename="", mode="wb", fileobj=stream, mtime=0) as log:
                    for i, result in enumerate(results):
                        for row, costs in zip(
                            result["rows"], json.loads((Path(tmp) / f"{i}.costs").read_text()), strict=True
                        ):
                            line = json.dumps([row["id"], costs], separators=(",", ":"))
                            log.write((line + "\n").encode())
        print(suite, len(rows), "exact", sum(r["size"] for r in rows), "B", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path, help="asset root containing web/generated")
    parser.add_argument("out", type=Path)
    parser.add_argument("suites", nargs="*", help="default: " + ", ".join(SUITES))
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument(
        "--baseline", action="store_true", help="require 835ef8f assets and validate frozen results"
    )
    args = parser.parse_args()
    args.assets = args.assets.resolve()
    args.out.mkdir(exist_ok=True, parents=True)
    for name in args.suites or SUITES:
        run(args, name)
