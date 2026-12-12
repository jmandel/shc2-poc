"""Summarize paired model controls. All suites keep their own denominator."""

from pathlib import Path
import json
import csv
import argparse
from math import ceil

GRID = [
    "reference",
    "minimal",
    "core",
    "all-systems",
    "base-cvx",
    "base-cvx+ucum",
    "base-loinc+ucum+cvx",
    "base-loinc+ucum+cvx+snomed-ct-int",
    "base-all",
    "no-model",
    "small",
    "broad",
    "terms-1",
    "terms-2",
    "terms0",
    "terms128",
    "terms2048",
    "flat",
    "strong",
    "common0,base-cvx",
    "common0,base-loinc+ucum+cvx",
]


def report(a, b):
    by = {}
    for x, y in zip(a["rows"], b["rows"], strict=True):
        if any(x[k] != y[k] for k in ("sha", "mode", "id")):
            raise ValueError("Unpaired control")
        by.setdefault(x["mode"], []).append((x["size"], y["size"]))
    for mode, rows in by.items():
        delta = sorted(y - x for x, y in rows)
        n = len(rows)
        g = l = 0
        for x, y in rows:
            for limit in (769, 1179, 1633, 2197, 2839):
                g += y <= limit < x
                l += x <= limit < y

        def cost(m):
            return m["storeBytes"], m["packBytes"]["a0_baseline"]

        full, base = (new - old for old, new in zip(cost(a["metadata"]), cost(b["metadata"])))

        def per_mb(d):
            # Compare larger to smaller in either direction.
            return "" if d == 0 else round(-sum(delta) * 1e6 / d, 2)

        yield [
            mode,
            n,
            sum(y for _, y in rows),
            sum(delta),
            delta[ceil(n * 0.5) - 1],
            delta[ceil(n * 0.9) - 1],
            g,
            l,
            full,
            base,
            per_mb(full),
            per_mb(base) if full * base > 0 else "",
        ]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    with args.out.open("w") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(
            [
                "variant",
                "suite",
                "n",
                "bytes",
                "delta",
                "p50Delta",
                "p90Delta",
                "gained",
                "lost",
                "allStoreDelta",
                "baseStoreDelta",
                "savedPerMBAll",
                "savedPerMBBase",
            ]
        )
        for folder, names in [
            ("grid", GRID),
            ("check", ["reference", "common-2,base-loinc+ucum+cvx", "common0,base-loinc+ucum+cvx"]),
        ]:
            path = args.root / folder
            for name in names:
                for row in report(
                    json.loads((path / "reference.json").read_text()),
                    json.loads((path / (name + ".json")).read_text()),
                ):
                    writer.writerow([name, *row])
