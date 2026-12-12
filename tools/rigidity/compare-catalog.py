"""Compare verbatim rigidity runs for the current catalog and the historical codec-v2."""

import argparse
import csv
import hashlib
import io
import json
import pathlib
import shutil
import subprocess
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

ROOT = pathlib.Path(__file__).resolve().parents[2]
RESULTS = ROOT / "tools/rigidity/results"
BENCH = ROOT / "measurements/proposal-bench"
V2 = "08f6fa6fbc8a6ef6707320770dba810551ca45c8"


def output(*cmd):
    return subprocess.check_output(cmd, cwd=ROOT, text=True)


def historical(name):
    return output("git", "show", f"{V2}:tools/rigidity/results/c/{name}")


def check_inputs():
    # c/rows.csv predates per-input digests. Verify the mutation programs and
    # unmutated inputs, as well as every mutation's key and byte count below.
    names = {
        r["family"] for r in json.loads((BENCH / "v2-samples.json").read_text())["rows"]
    }
    sources = (names - {"cycle-log", "a0-baseline", "ips-eu"}) | {"fhir-generic"}
    subprocess.run(
        [
            "git",
            "diff",
            "--exit-code",
            "--quiet",
            V2,
            "--",
            "tools/rigidity/perturbations.ts",
            "tools/rigidity/fhir-walk.ts",
            "codecs/cycle-log/*.ts",
            # The new optional issuer sorting policy never runs on verbatim input.
            ":(exclude)codecs/cycle-log/order.ts",
            *(f"codecs/{source}/examples" for source in sorted(sources)),
        ],
        cwd=ROOT,
        check=True,
    )
    return json.loads(
        output(
            "bun",
            "-e",
            """
        import { corpus } from "./tools/proposal-bench/corpora.ts";
        import { warm } from "./tools/proposal-bench/runtime.ts";
        import { REPO_ROOT } from "./src/merkle-local.ts";
        import { isDeepStrictEqual } from "node:util";
        import { createHash } from "node:crypto";
        const { metadata } = await warm(REPO_ROOT);
        const cases = await corpus("samples");
        for (const label of ["candidate", "v2"]) {
          const doc = await Bun.file("measurements/proposal-bench/" + label + "-samples.json").json();
          if (label === "candidate" && !isDeepStrictEqual(doc.metadata, metadata))
            throw Error("Pack or WASM mismatch with the candidate benchmark");
          if (doc.rows.length !== cases.length) throw Error("Sample count mismatch");
          for (const { family, name, text } of cases) {
            const row = doc.rows.find(r => r.family === family && r.name === name);
            if (row?.sha256 !== createHash("sha256").update(text).digest("hex"))
              throw Error("Input mismatch for " + family + "/" + name);
          }
        }
        console.log(JSON.stringify(cases.map(c => [c.family,c.name,JSON.stringify(JSON.parse(c.text).bundle).length])
          .sort((a,b) => b[2] - a[2])));
    """,
        )
    )


def indexed(rows, packs):
    result = {}
    for r in rows:
        if r["mode"] != "verbatim" or r["pack"] not in packs:
            continue
        key = r["pack"], r["sample"], r["perturbation"], r["variant"]
        if key in result or r["status"] not in ("ok", "n/a"):
            raise ValueError(f"Duplicate or failed row {r}")
        result[key] = r
    return result


def compare(scratch, targets):
    packs = {p for p, _, _ in targets}
    baseline = json.loads(historical("run.json"))
    old = indexed(csv.DictReader(io.StringIO(historical("rows.csv"))), packs)
    rows = []
    for i, (pack, sample, _) in enumerate(targets):
        directory = scratch / str(i)
        meta = json.loads((directory / "run.json").read_text())
        if (
            meta["seed"] != baseline["seed"]
            or meta["perturbations"] != baseline["perturbations"]
            or meta["packs"] != [pack]
            or meta["samples"] != [sample]
            or meta["modes"] != ["verbatim"]
        ):
            raise ValueError(f"Run configuration mismatch at {directory}")
        with (directory / "rows.csv").open() as f:
            rows.extend(csv.DictReader(f))
    new = indexed(rows, packs)
    if new.keys() != old.keys():
        raise ValueError(f"Unpaired cases {new.keys() ^ old.keys()}")
    for label, data in (("v2", old), ("candidate", new)):
        for r in json.loads((BENCH / f"{label}-samples.json").read_text())["rows"]:
            if (
                int(data[r["family"], r["name"], "(none)", "base"]["card_bytes"])
                != r["size"]
            ):
                raise ValueError(f"Base size mismatch for {label} {r['name']}")
    cases = []
    for key in sorted(old):
        a, b = old[key], new[key]
        if any(a[k] != b[k] for k in ("json_bytes", "status", "group")):
            raise ValueError(f"Unmatched mutation {a} {b}")
        if a["status"] == "ok":
            cases.append((*key, int(a["card_bytes"]), int(b["card_bytes"])))
    # Delegate QR bit budgets to the product transport implementation.
    sizes = sorted(
        {n + offset for row in cases for n in row[-2:] for offset in (0, 40)}
    )
    versions = json.loads(
        subprocess.check_output(
            [
                "bun",
                "-e",
                """
          import { qrVersionForBytes } from "./src/transport.ts";
          console.log(JSON.stringify((await Bun.stdin.json()).map(n => qrVersionForBytes(n) ?? 41)));
        """,
            ],
            cwd=ROOT,
            text=True,
            input=json.dumps(sizes),
        )
    )
    qr = dict(zip(sizes, versions))

    def summary(records):
        sizes = [(r[-2], r[-1]) for r in records]
        return dict(
            n=len(sizes),
            v2=sum(a for a, b in sizes),
            candidate=sum(b for a, b in sizes),
            smaller=sum(a > b for a, b in sizes),
            larger=sum(a < b for a, b in sizes),
        )

    def qr_stats(records, offset):
        pairs = [(qr[a + offset], qr[b + offset]) for *_, a, b in records]
        return {
            "smaller": sum(a > b for a, b in pairs),
            "larger": sum(a < b for a, b in pairs),
            "bothOversize": sum(a == b == 41 for a, b in pairs),
            "thresholds": {
                limit: dict(
                    v2=sum(a <= limit for a, b in pairs),
                    candidate=sum(b <= limit for a, b in pairs),
                    lost=sum(a <= limit < b for a, b in pairs),
                    gained=sum(b <= limit < a for a, b in pairs),
                    largerWithinV2Cohort=sum(a <= limit and b > a for a, b in pairs),
                )
                for limit in (25, 35, 40)
            },
        }

    def detail(row):
        p, s, t, _, a, b = row
        return dict(
            pack=p, sample=s, test=t, v2=a, candidate=b, qr40=[qr[a + 40], qr[b + 40]]
        )

    tests = [r for r in cases if r[3] == "test"]
    by_delta = sorted(tests, key=lambda r: r[-1] - r[-2])
    controls = {(p, s, t): (a, b) for p, s, t, v, a, b in cases if v == "control"}
    paired = [
        (a - controls[p, s, t][0], b - controls[p, s, t][1])
        for p, s, t, _, a, b in tests
        if (p, s, t) in controls
    ]
    digest = hashlib.sha256(
        json.dumps(cases, separators=(",", ":")).encode()
    ).hexdigest()
    report = {
        "historical": V2,
        "seed": baseline["seed"],
        "mutations": len(baseline["perturbations"]),
        "pairedSizeSha256": digest,
        "slots": len(new),
        "exact": len(cases),
        "inapplicable": dict(
            Counter(k[3] for k, r in old.items() if r["status"] == "n/a")
        ),
        "all": summary(cases),
        "allUnsigned": qr_stats(cases, 0),
        "tests": summary(tests),
        "unsigned": qr_stats(tests, 0),
        "plus40": qr_stats(tests, 40),
        "testMinusControl": summary(paired),
        "exceptIdsUuid": summary([r for r in tests if r[2] != "ids-uuid"]),
        "v2FitsPlus40": summary([r for r in tests if qr[r[-2] + 40] <= 40]),
        "v2FitsPlus40LargestIncreases": [
            detail(r) for r in reversed(by_delta) if qr[r[-2] + 40] <= 40
        ][:5],
        "selectedTests": {
            t: summary([r for r in tests if r[2] == t])
            for t in (
                "ids-uuid",
                "element-ids",
                "entries-shuffled",
                "refs-relative",
                "refs-urn-uuid",
            )
        },
        "packs": {p: summary([r for r in tests if r[0] == p]) for p in sorted(packs)},
        "groups": {
            g: summary([r for r in tests if old[r[:4]]["group"] == g])
            for g in sorted({old[r[:4]]["group"] for r in tests})
        },
        "numbers": {
            t: summary([r for r in tests if r[2] == t])
            for t in baseline["perturbations"]
            if t.startswith("decimal-")
        },
        "largestSavings": list(map(detail, by_delta[:5])),
        "largestIncreases": list(map(detail, by_delta[-5:][::-1])),
        "lostFit": [detail(r) for r in tests if qr[r[-2] + 40] <= 40 < qr[r[-1] + 40]],
        "gainedFit": [
            detail(r) for r in tests if qr[r[-1] + 40] <= 40 < qr[r[-2] + 40]
        ],
    }
    (BENCH / "perturbations.json").write_text(json.dumps(report, indent=2) + "\n")


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--workers", type=int, default=5)
    opts = args.parse_args()
    targets = check_inputs()
    RESULTS.mkdir(exist_ok=True)
    scratch = pathlib.Path(tempfile.mkdtemp(prefix="catalog-", dir=RESULTS))
    print("Working directory", scratch, flush=True)

    def run(job):
        index, (pack, name, _) = job
        label = f"{scratch.name}/{index}"
        subprocess.run(
            [
                "bun",
                "tools/rigidity/run.ts",
                "--label",
                label,
                "--packs",
                pack,
                "--samples",
                name,
                "--modes",
                "verbatim",
            ],
            cwd=ROOT,
            check=True,
        )

    with ThreadPoolExecutor(opts.workers) as executor:
        list(executor.map(run, enumerate(targets)))
    compare(scratch, targets)
    shutil.rmtree(scratch)


if __name__ == "__main__":
    main()
