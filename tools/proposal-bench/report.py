"""Regenerate the comparison from per-card measurements. Python >= 3.10."""

import json
import math
import statistics
from pathlib import Path

path = Path(__file__).resolve().parents[2] / "measurements/proposal-bench"
labels = ["main", "v2", "prototype", "candidate"]
lines = []


def get(label, suffix):
    return json.loads((path / f"{label}-{suffix}.json").read_text())


def group(rows, family):
    return [r for r in rows if r["family"] == family]


def total(rows):
    return sum(r["size"] for r in rows)


def fit(rows):
    return sum((r["qr40"] or 41) <= 25 for r in rows)


def pair(left, right):
    for a, b in zip(left, right, strict=True):
        assert a["family"] == b["family"] and a["name"] == b["name"]
        if "sha256" in b:
            assert a["sha256"] == b["sha256"]
        yield a, b


def table(head, rows):
    lines.extend(["", "| " + " | ".join(head) + " |", "|" + "---|" * len(head)])
    for row in rows:
        assert len(row) == len(head)
        lines.append("| " + " | ".join(map(str, row)) + " |")
    lines.append("")


def quantiles(ns):
    return f"{statistics.median(ns):.2f} / {sorted(ns)[math.ceil(0.9 * len(ns))-1]:.2f}"


def qr_changes(old, new, key):
    changes = [(b[key] or 41) - (a[key] or 41) for a, b in pair(old, new)]
    return f"{sum(x < 0 for x in changes)} / {sum(x == 0 for x in changes)} / {sum(x > 0 for x in changes)}"


data = {label: get(label, "samples") for label in labels}
samples = {label: d["rows"] for label, d in data.items()}
candidate = samples["candidate"]
families = list(dict.fromkeys(r["family"] for r in candidate))
assert len(families) == 11 and len(candidate) == 69
assert len(get("candidate", "independent")["rows"]) == 42
assert len(get("candidate", "mixed")["rows"]) == 10
for label, rows in samples.items():
    for r, _ in pair(rows, candidate):
        assert not r.get("mismatch")
    for mode in ["independent", "mixed"]:
        assert get(label, mode)["metadata"] == data[label]["metadata"]
base = get("candidate", "base")
base_total = sum(r["sizes"]["a0-baseline"] for _, r in pair(candidate, base))
v2 = samples["v2"]
lines.extend(
    [
        "# Compression comparison",
        "",
        "See [methods and reproduction](../../docs/proposal/bench-method.md). "
        "The same 69 original unthinned cases round-trip exactly in all four builds. "
        "The [perturbation study](../../docs/proposal/perturbations.md) measures variation within those cases.",
        "",
        f"Measured candidate modules begin `{data['candidate']['metadata']['encoder'][:8]}` (encoder) "
        f"and `{data['candidate']['metadata']['decoder'][:8]}` (decoder).",
        "",
        "## Original examples",
        "",
        f"The candidate uses {total(candidate):,} B, {total(candidate)-total(v2):+,} B "
        f"({total(candidate)/total(v2)-1:+.2%}) against codec-v2. Base alone uses {base_total:,} B. "
        f"Raw JSON with unsigned framing uses {sum(r['input'] + 3 for r in candidate):,} B. "
        "Size totals include unsigned card framing. V25-L counts reserve 40 B for the example issuer. "
        "QR changes count smaller / same / larger versions versus v2.",
    ]
)

summary = []
for label, rows in samples.items():
    m = data[label]["metadata"]
    t = get(label, "samples-ms")
    times = [b for _, b in pair(rows, t["timing"])]
    summary.append(
        [
            label,
            total(rows),
            fit(rows),
            qr_changes(v2, rows, "qr40"),
            quantiles([r["encCpu"] for r in times]),
            quantiles([r["decCpu"] for r in times]),
            m["decoderBr"],
            m["storeBytes"],
        ]
    )
table(
    [
        "Build",
        "Bytes",
        "V25-L",
        "QR changes",
        "Encode CPU ms p50 / p90",
        "Decode CPU ms p50 / p90",
        "Decoder .br B",
        "Unique Pack B",
    ],
    summary,
)

lines.extend(
    [
        "CPU times measure the thread making each warm WASM call, including the wrapper. "
        "The shared host was busy during these runs. The timing files retain wall-clock measurements, "
        "which include scheduling delays. Reader latency also depends on loading and initialization.",
        "",
        "## Decoder linear memory",
        "",
        "Each build preloads the whole catalog and then resolves each Pack once on a constant tiny Bundle. "
        "These are cumulative WASM linear memory sizes in bytes. They exclude host-side memory.",
    ]
)
memory = []
for label in labels:
    probe = get(label, "memory")
    assert all(probe[k] == data[label]["metadata"][k] for k in ("encoder", "decoder"))
    stages = {r["family"]: r["decoder"] for r in probe["rows"]}
    assert list(stages) == ["preload", *families]
    memory.append([label, stages["preload"], stages["a0-baseline"], stages["ips-full"], stages["cycle-log"]])
table(["Build", "Preloaded", "After Base", "After Base and IPS", "After all 11"], memory)
lines.append("## Original examples by family")
rows = []
for f in families:
    old, new = group(v2, f), group(candidate, f)
    rows.append(
        [
            f,
            len(new),
            sum(r["input"] + 3 for r in new),
            sum(r["sizes"]["a0-baseline"] for r in group(base, f)),
            *(total(group(samples[label], f)) for label in labels),
            f"{total(new)/total(old)-1:+.1%}",
            fit(new),
            qr_changes(old, new, "qr40"),
        ]
    )
table(["Pack", "n", "Raw B", "Base B", *labels, "Δ vs v2", "V25-L", "QR changes"], rows)
lines.append(
    f"Unsigned QR changes versus v2 are {qr_changes(v2,candidate,'qr')}. "
    "The following cases increase in either framing. Versions include the full viewer prefix."
)
table(
    ["Pack", "Example", "Unsigned v2 → candidate", "+40 B v2 → candidate"],
    [
        [a["family"], a["name"], f"{a['qr']} → {b['qr']}", f"{a['qr40']} → {b['qr40']}"]
        for a, b in pair(v2, candidate)
        if a["qr"] < b["qr"] or a["qr40"] < b["qr40"]
    ],
)

lines.append("## Pack choice")
for mode, feature in [("samples", "rank"), ("independent", "rank-independent")]:
    rank = get("candidate", feature)
    lines.extend(
        [
            "",
            f"### {mode.capitalize()}",
            "",
            "Each designated Pack competes against all 11 choices in this experiment. "
            "A tie counts as a win. Excess bytes sum the difference from the smallest encoding.",
        ]
    )
    for a, b in pair(get("candidate", mode)["rows"], rank):
        assert a["size"] == b["sizes"][a["family"]] and set(b["sizes"]) == set(families)
    specialty = [r for r in rank if r["family"] != "a0-baseline"]
    loss = [r["sizes"][r["family"]] - min(r["sizes"].values()) for r in specialty]
    lines.extend(
        [
            "",
            f"Across specialty choices the designated Pack wins or ties on {loss.count(0)} "
            f"of {len(loss)} cases. Testing every option would save {sum(loss)} B in total.",
        ]
    )
    ordinary = [r for r in specialty if r["family"] != "ips-eu"]
    no_regional = [
        r["sizes"][r["family"]] - min(size for pack, size in r["sizes"].items() if pack != "ips-eu")
        for r in ordinary
    ]
    lines.extend(
        [
            "",
            "With the optional regional IPS Pack and its dedicated case excluded, "
            f"the designated Pack wins or ties on {no_regional.count(0)} of {len(ordinary)} specialty cases. "
            f"Excess size totals {sum(no_regional)} B.",
        ]
    )
    if mode == "samples":
        (regional,) = group(rank, "ips-eu")
        sizes = regional["sizes"]
        lines.extend([
            "",
            f"The same regional document uses {sizes['ips-full']:,} B with IPS and "
            f"{sizes['ips-eu']:,} B with IPS-EU. The optional Pack saves "
            f"{sizes['ips-full'] - sizes['ips-eu']} B on that example.",
        ])
    wins = []
    for f in families:
        ranks = group(rank, f)
        if not ranks:
            continue
        losses = [r["sizes"][f] - min(r["sizes"].values()) for r in ranks]
        others = sorted(
            {
                other
                for r, loss in zip(ranks, losses)
                if loss
                for other, size in r["sizes"].items()
                if size == min(r["sizes"].values())
            }
        )
        wins.append([f, len(ranks), losses.count(0), sum(losses), max(losses), ", ".join(others)])
    table(["Designated Pack", "n", "Wins", "Excess B", "Max excess B", "Other winners"], wins)
    if mode == "independent":
        bp = group(rank, "bp-smbp")[0]["sizes"]
        lines.extend(
            [
                f"The independent CardX protocol uses {bp['bp-smbp']:,} B with BP and "
                f"{bp['ips-full']:,} B with IPS. The two dental documents carry referral and consult "
                "narratives. Their results favor patient-summary knowledge over the dental chart Pack. "
                "A topic alone does not determine which structure is present.",
                "",
            ]
        )


lines.extend(
    [
        "## Independent Bundles",
        "",
        "Five packages contribute every Bundle file up to 128 KiB. Two collections wrap individually published resources. Main lost fields or number spelling "
        "on four inputs. The package table uses only inputs that round-trip exactly in all four builds.",
        "",
    ]
)
ext = {label: get(label, "independent")["rows"] for label in labels}
for rows in ext.values():
    list(pair(ext["candidate"], rows))
valid = {r["name"] for r in ext["candidate"]}
for label, rows in ext.items():
    for r in rows:
        if r.get("mismatch"):
            valid.discard(r["name"])
            lines.append(
                f"- {label} on {r['name']} disagreed at `{r['mismatch'][0]}`"
                f" ({len(r['mismatch'])} differences)."
            )
table(
    ["Build", "Exact / all", "Bytes for exact cases", "V25-L for exact cases"],
    [
        [label, f"{len(ok)} / {len(rows)}", total(ok), fit(ok)]
        for label, rows in ext.items()
        for ok in [[r for r in rows if not r.get("mismatch")]]
    ],
)
delta = total(ext["candidate"]) - total(ext["v2"])
lines.append(
    f"Across the 42 external inputs, the candidate differs from v2 by {delta:+,} B "
    f"({delta/total(ext['v2']):+.2%}). The two IPS packages account for "
    f"{total(group(ext['candidate'],'ips-full'))-total(group(ext['v2'],'ips-full')):+,} B."
)
external = []
for pkg in dict.fromkeys(r["name"].split("/")[0] for r in ext["candidate"]):
    cases = [r for r in ext["candidate"] if r["name"].startswith(pkg + "/")]
    names = {r["name"] for r in cases} & valid
    external.append(
        [
            pkg,
            cases[0]["family"],
            f"{len(names)} / {len(cases)}",
            *(total(r for r in rows if r["name"] in names) if names else "—" for rows in ext.values()),
        ]
    )
external.append(
    ["All comparable", "", len(valid), *(total(r for r in rows if r["name"] in valid) for rows in ext.values())]
)
table(["Package", "Pack", "Comparable / total", *labels], external)
lines.extend(
    [
        "## Mixed collections",
        "",
        "Each row measures a whole synthetic multi-patient collection with one Pack. "
        "Different rows for the same collection are alternatives.",
    ]
)
mixed = [get(label, "mixed")["rows"] for label in labels]
for rows in mixed:
    for r, _ in pair(rows, mixed[-1]):
        assert not r.get("mismatch")
table(
    ["Sources", "Pack", *labels],
    [[r["name"], r["family"], *(rows[i]["size"] for rows in mixed)] for i, r in enumerate(mixed[-1])],
)

lines.extend(
    [
        "## Removing Pack knowledge",
        "",
        "Each experiment removes one group from a complete build. Positive deltas measure bytes saved "
        "by retaining that group. Effects overlap. A blank indicates an unrun experiment.",
    ]
)
features = {
    "vocab": "All vocabularies",
    "table": "All tables",
    "view": "All views",
    "literal": "Literal predictions",
    "dynamic": "Computed predictions",
    "structural": "Structural steps",
    "relational": "Computed predictions and structural steps",
    "numeric": "Numeric and calendar priors",
    "text": "Text model and Pack phrases",
    "shared-text": "Shared text model",
    "phrases": "Pack phrases",
    "presence": "Presence and enum priors",
    "local": "Local vocabulary and hot ordinals",
    "weights": "Local vocabulary weights",
    "hot": "Second-tier ordinals",
    "tiers": "Both preference tiers",
    "markov": "Markov prior",
}
ablation = []
for feature, title in features.items():
    row = [title]
    for label in ["prototype", "candidate"]:
        if not (path / f"{label}-{feature}.json").exists():
            row.append("")
            continue
        delta = sum(b["sizes"][a["family"]] - a["size"] for a, b in pair(samples[label], get(label, feature)))
        row.append(f"{delta:+,}")
    ablation.append(row)
table(["Removed knowledge", "Prototype Δ B", "Candidate Δ B"], ablation)
lines.extend(
    [
        "## Candidate byte accounting",
        "",
        "Headers include the 3 B outer unsigned framing. Prediction and escape costs are idealized "
        "model estimates already included in the arithmetic stream.",
    ]
)
accounting = []
for f in families:
    stats = [r["breakdown"] for r in group(candidate, f)]
    sums = {k: sum(r[k] for r in stats) for k in stats[0]}
    accounting.append(
        [
            f,
            sums["headerBytes"] + 3 * len(stats),
            sums["arithBytes"],
            sums["textBytes"],
            sums["rawBytes"],
            sums["predictionHits"],
            sums["predictionMisses"],
            round(sums["predictionBits"]),
            round(sums["escapeBits"]),
        ]
    )
table(
    [
        "Pack",
        "Header B",
        "Arithmetic B",
        "Text B",
        "Raw CBOR B",
        "Hits",
        "Misses",
        "Prediction bits",
        "Escape bits",
    ],
    accounting,
)
(path / "report.md").write_text("\n".join(lines))
