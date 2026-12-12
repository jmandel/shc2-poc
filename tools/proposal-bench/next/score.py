"""Pair frozen inputs, report both directions of QR fit, and surface every size regression."""

import argparse
from collections import defaultdict
import csv
import json
import math
from pathlib import Path
import statistics as st
import subprocess

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[2] / "measurements/next/base"
ORDER = [
    "samples",
    "independent",
    "mixed",
    "mutations",
    "combinations",
    "boundary",
    "coding",
    "withheld",
    "traces",
]
LEVELS = (20, 25, 30, 35, 40)
POLICY = json.loads(subprocess.check_output(["bun", HERE / "budgets.ts"], text=True))
BUDGET = {
    k: {v: POLICY["bytes"][str(v)] - reserve for v in LEVELS} for k, reserve in POLICY["overhead"].items()
}


def load(root, name):
    return json.loads((root / (name + ".json")).read_text())


def read(path):
    with path.open() as f:
        data = list(csv.DictReader(f))
    rows = {r["id"]: r for r in data}
    if len(rows) != len(data):
        raise ValueError(f"Duplicate ID in {path}")
    return rows


def table(headers, rows):
    line = lambda row: "| " + " | ".join(map(str, row)) + " |"
    return [line(headers), line(["---"] * len(headers)), *map(line, rows), ""]


def fit(rows, limit):
    return [
        sum(a <= limit for a, b in rows),
        sum(b <= limit for a, b in rows),
        sum(b <= limit < a for a, b in rows),
        sum(a <= limit < b for a, b in rows),
    ]


def distribution(values):
    return f"{st.median(values):g} / {sorted(values)[math.ceil(len(values)*.9)-1]}"


def totals(rows):
    return [sum(r) for r in zip(*rows)]


def change(rows):
    a, b = totals(rows)
    return (b - a) / a


def save_csv(path, headings, rows):
    with path.open("w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(headings)
        w.writerows(rows)


def score(new, base, out):
    out.mkdir(exist_ok=True, parents=True)
    (out / "policy.json").write_text(json.dumps(POLICY, indent=2) + "\n")
    frozen = base.resolve() == new.resolve()
    intro = "Frozen measurements" if frozen else "Candidate versus the frozen baseline"
    report = [
        f"# {intro}",
        "",
        "These are lossless unsigned card bytes on unmodified inputs. Each suite stands alone. "
        "The QR columns include the 40 B issuer reserve, viewer prefix and level L. "
        "Other envelope choices and every threshold transition appear in thresholds.csv.",
        "",
        f"Viewer prefix `{POLICY['prefix']}` and issuer `{POLICY['iss']}`.",
        "",
    ]
    report += table(
        ["Envelope", "Added B", *[f"V{v} budget B" for v in LEVELS]],
        [
            [k, POLICY["overhead"][k], *[n if n > 0 else "none" for n in v.values()]]
            for k, v in BUDGET.items()
        ],
    )
    summary, families, transitions, losses, figures, regret, reviews = [], [], [], [], [], [], []
    rank = defaultdict(list)
    if (new / "rank.json").exists():
        for r in load(new, "rank"):
            rank[r["suite"]].append(r)
    for suite in ORDER:
        if not (new / (suite + ".csv")).exists():
            continue
        before, after = read(base / (suite + ".csv")), read(new / (suite + ".csv"))
        if before.keys() != after.keys():
            raise ValueError("Unpaired inputs in " + suite)
        groups = defaultdict(list)
        pairs = []
        no_ids = []
        for key, r in after.items():
            a = before[key]
            if any(a[k] != r[k] for k in ("sha", "input", "family")):
                raise ValueError("Input changed " + key)
            x, y = int(a["size"]), int(r["size"])
            pairs.append((x, y))
            groups[r["family"]].append((x, y))
            if not key.endswith("/ids-uuid"):
                no_ids.append((x, y))
            if y > x:
                lost = [
                    f"{mode}/V{v}" for mode, limits in BUDGET.items() for v, n in limits.items() if x <= n < y
                ]
                losses.append(
                    [
                        suite,
                        key,
                        x,
                        y,
                        y - x,
                        *[max(0, x - n) for n in BUDGET["listed"].values()],
                        *[max(0, y - n) for n in BUDGET["listed"].values()],
                        " ".join(lost),
                    ]
                )
        if not pairs:
            raise ValueError("Empty suite " + suite)

        def add(label, rows, macro):
            summary.append(
                [
                    label,
                    len(rows),
                    *totals(rows),
                    f"{change(rows):+.2%}",
                    macro,
                    *[fit(rows, BUDGET["listed"][v])[1] for v in LEVELS],
                ]
            )
            for mode, limits in BUDGET.items():
                for v, n in limits.items():
                    counts = fit(rows, n)
                    over = [sum(max(0, z - n) for z in col) for col in zip(*rows)]
                    transitions.append([label, mode, v, n, *counts, *over])
            for field in ("header", "arith", "text", "raw"):
                if rows is pairs:
                    figures.append(
                        [
                            label,
                            field,
                            sum(int(r[field]) for r in before.values()),
                            sum(int(r[field]) for r in after.values()),
                        ]
                    )

        add(suite, pairs, f"{st.mean(change(g) for p,g in groups.items() if p!='ips-eu'):+.2%}")
        if suite == "coding":
            series = []
            originals = read(new / "samples.csv") if (new / "samples.csv").exists() else {}
            original_sizes = {k: int(r["size"]) for k, r in originals.items()}
            for strategy in ["single", "first", "last"]:
                for count in (1, 2, 5, 10):
                    records = {
                        k.rsplit("/", 2)[0]: int(r["size"])
                        for k, r in after.items()
                        if k.endswith(f"/{strategy}/{count}")
                    }
                    delta = (
                        distribution([s - original_sizes[k] for k, s in records.items()])
                        if originals
                        else "—"
                    )
                    series.append(
                        [
                            strategy,
                            count,
                            len(records),
                            sum(records.values()),
                            delta,
                            *[sum(n <= b for n in records.values()) for b in BUDGET["listed"].values()],
                        ]
                    )
            report += [
                "## Extra local codings",
                "",
                "Single appends to one concept. First and last add to every concept. "
                "Deltas compare each case to its original on this build.",
                "",
            ]
            report += table(
                [
                    "Scope",
                    "Added per concept",
                    "Cases",
                    "Total B",
                    "Added B p50 / p90",
                    *[f"V{v}" for v in LEVELS],
                ],
                series,
            )
        if suite == "mutations":
            add("mutations except ids-uuid", no_ids, "—")
            # Retain the baseline's three missed v2 fits and one gain as named controls.
            source = json.loads(
                subprocess.check_output(
                    ["git", "show", "835ef8f:measurements/proposal-bench/perturbations.json"], cwd=HERE
                )
            )
            affected = []
            for item in source["lostFit"] + source["gainedFit"]:
                name = "/".join([item["pack"], item["sample"], item["test"]])
                a, b = int(before[name]["size"]), int(after[name]["size"])
                affected.append([name, item["v2"], a, b, b <= BUDGET["listed"][40]])
            report += [
                "## Mutation V40 transitions against codec-v2",
                "",
                "The historical loss and gain controls use the 40 B reserve. The last column reports current fit.",
                "",
            ]
            report += table(["Case", "codec-v2 B", "835ef8f B", "Measured B", "Fits"], affected)
        if "ips-eu" in groups:
            add(suite + " except EU", [r for p, g in groups.items() if p != "ips-eu" for r in g], "—")
        for family, rows in sorted(groups.items()):
            a, b = totals(rows)
            if change(rows) > 0.02:
                reviews.append(f"{suite}/{family} grew {change(rows):.2%} ({b-a:+} B).")
            families.append(
                [
                    suite,
                    family,
                    len(rows),
                    a,
                    b,
                    f"{change(rows):+.2%}",
                    *[distribution(col) for col in zip(*rows)],
                ]
            )
        if suite in rank:
            if {r["id"] for r in rank[suite]} != set(after):
                raise ValueError("Incomplete Pack ranking " + suite)

            def rank_stats(label, subset, eu):
                excess = []
                for r in subset:
                    designated = r["sizes"][r["family"]]
                    ref = after[r["id"]]
                    if r["sha"] != ref["sha"] or designated != int(ref["size"]):
                        raise ValueError("Unpaired ranking")
                    excess.append(designated - min(v for k, v in r["sizes"].items() if eu or k != "ips-eu"))
                if excess:
                    regret.append([suite, label, len(excess), excess.count(0), sum(excess), max(excess)])

            rank_stats(
                "ordinary specialties, EU excluded",
                [r for r in rank[suite] if r["family"] not in ("a0-baseline", "ips-eu")],
                False,
            )
            for p in sorted(groups):
                rank_stats(p, [r for r in rank[suite] if r["family"] == p], True)
    if not summary:
        raise ValueError("No suites found")
    report += [
        "## Suites",
        "",
        "Mean change gives each Pack family equal weight and excludes the additional regional IPS encoding. "
        "Fit counts refer to the measured build. Totals include the regional case where present.",
        "",
    ]
    report += table(
        ["Suite", "n", "Baseline B", "Measured B", "Change", "Mean change", *[f"V{v}" for v in LEVELS]],
        summary,
    )
    report += ["## QR transitions with the issuer reserve", ""]
    report += table(
        ["Suite", "V", "Before", "After", "Gained", "Lost", "Before excess B", "After excess B"],
        [[s, v, *rest] for s, m, v, _, *rest in transitions if m == "listed"],
    )
    report += ["## Pack families", ""]
    report += table(
        [
            "Suite",
            "Family",
            "n",
            "Baseline B",
            "Measured B",
            "Change",
            "Before p50 / p90 B",
            "After p50 / p90 B",
        ],
        families,
    )
    if regret:
        report += [
            "## Default choice",
            "",
            "The exhaustive research comparison includes Base and the regional Pack unless indicated. "
            "The rank file records every size, including the full digest where applicable.",
            "",
        ]
        report += table(["Suite", "Pack", "n", "Best or tied", "Total excess B", "Max excess B"], regret)
    if (new / "performance.json").exists():
        checks = []
        for name, keys in (
            ("assets", ["decoderBr", "storeBytes"]),
            ("performance", ["enc", "dec", "peakDecoderBytes"]),
        ):
            for k in keys:
                a, b = load(base, name)[k], load(new, name)[k]
                checks.append([k, a, b, f"{b/a:.2f}×"])
                if b >= 2 * a:
                    reviews.append(f"{k} reached {b/a:.2f}× baseline.")
        report += [
            "## Review thresholds",
            "",
            "Sizes are bytes, enc and dec are warm thread CPU p90 milliseconds on originals. "
            "Peak decoder memory covers WASM linear memory after sequentially decoding all originals with the full catalog loaded.",
            "",
        ]
        report += table(["Measure", "Baseline", "Measured", "Ratio"], checks)
    lost = sum(bool(r[-1]) for r in losses)
    if lost:
        reviews.append(
            f"{lost} rows lost a fit at one or more envelope/threshold combinations. Review losses.csv before adoption."
        )
    if not frozen:
        report += ["## Required tradeoff review", "", *(reviews or ["No threshold triggered."]), ""]
        save_csv(
            out / "losses.csv",
            [
                "suite",
                "id",
                "before",
                "after",
                "increase",
                *[f"{side}_over_{v}" for side in ("before", "after") for v in LEVELS],
                "lostFits",
            ],
            losses,
        )
    save_csv(out / "streams.csv", ["suite", "stage", "before", "after"], figures)
    save_csv(
        out / "thresholds.csv",
        [
            "suite",
            "envelope",
            "version",
            "budget",
            "before",
            "after",
            "gained",
            "lost",
            "before_over",
            "after_over",
        ],
        transitions,
    )
    (out / "report.md").write_text("\n".join(report).rstrip() + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("measurements", type=Path)
    parser.add_argument("--base", type=Path, default=BASE)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    score(args.measurements, args.base, args.out or args.measurements)
