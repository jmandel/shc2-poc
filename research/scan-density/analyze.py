"""Join decoder outputs with expected text hashes; emit success tables.

usage: python3 -I analyze.py   (reads results/*.tsv, symbols.json; writes summary.json, tables.md)
A decode counts as a success only if the decoded text's SHA-256 equals that of the encoded text.
"""
import json, hashlib, os, glob, re
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
syms = {s["name"]: s for s in json.load(open(os.path.join(HERE, "symbols.json")))}
expect = {n: hashlib.sha256(s["text"].encode()).hexdigest() for n, s in syms.items()}
NMOD = {n: len(s["rows"]) for n, s in syms.items()}

rx = re.compile(r"(?P<sym>[^/]+?)__(?P<cond>[a-z0-9]+)__p(?P<ppm>[\d.]+)__b(?P<blur>[\d.]+)__s(?P<seed>\d+)\.png$")
rxf = re.compile(r"r(\d+)f(\d+)$")


def parse(name):
    d = rx.search(name).groupdict()
    return d["sym"], d["cond"], float(d["ppm"]), float(d["blur"]), int(d["seed"])


res = defaultdict(dict)  # decoder -> key -> ok
for f in glob.glob(os.path.join(HERE, "results", "mlkit-*.tsv")):
    dec = "mlkit_" + os.path.basename(f).split("-")[1].replace("_frames", "")
    for line in open(f):
        p = line.rstrip("\n").split("\t")
        if len(p) < 3: continue
        k = parse(p[0])
        res[dec][k] = expect[k[0]] in p[2].split(",")
for pat, cols in (("zbar*.tsv", ["zbar"]), ("zxing*.tsv", ["zxing", "zxing_tryharder"])):
    for f in glob.glob(os.path.join(HERE, "results", pat)):
        for line in open(f):
            p = line.rstrip("\n").split("\t")
            if len(p) < 1 + len(cols): continue
            k = parse(p[0])
            for i, c in enumerate(cols):
                res[c][k] = p[1 + i] == expect[k[0]]

# index: decoder -> (sym, cond, ppm, blur) -> [ok...]
idx = {d: defaultdict(list) for d in res}
for d, r in res.items():
    for (s, c, p, b, seed), ok in r.items():
        idx[d][(s, c, p, b)].append(ok)

DECS = [d for d in ["mlkit_gms", "mlkit_bundled", "zxing", "zxing_tryharder", "zbar"] if d in res]
SYMORDER = sorted(syms, key=lambda n: (n.startswith("view"), syms[n]["ec"], syms[n]["version"]))


def cell(d, s, c, p, b):
    v = idx[d].get((s, c, p, b), [])
    return sum(v), len(v)


def threshold(d, s, c, b, frac):
    """Smallest ppm tested such that success >= frac there and at every larger ppm tested."""
    ppms = sorted({p for (s2, c2, p, b2) in idx[d] if s2 == s and c2 == c and b2 == b})
    best = None
    for p in reversed(ppms):
        k, n = cell(d, s, c, p, b)
        if n and k / n >= frac: best = p
        else: break
    return best


def fmt(t):
    return "none" if t is None else f"{t:g}"


def thr_table(conds_blurs, decs, frac):
    lines = ["| symbol | data bytes | " + " | ".join(f"{d} {c} σ={b:g}" for d in decs for (c, b) in conds_blurs) + " |",
             "|---|---|" + "---|" * (len(decs) * len(conds_blurs))]
    for s in SYMORDER:
        lines.append(f"| {s} | {syms[s]['bytes']} | " + " | ".join(fmt(threshold(d, s, c, b, frac)) for d in decs for (c, b) in conds_blurs) + " |")
    return lines


def frames(d, blur):
    """(H, fill) -> sym -> (k, n)"""
    out = defaultdict(dict)
    for (s, c, p, b), v in idx[d].items():
        m = rxf.match(c)
        if m and b == blur:
            out[(int(m.group(1)), int(m.group(2)) / 100)][s] = (sum(v), len(v))
    return out


if __name__ == "__main__":
    out = []
    out.append("## A. Minimum pixels per module (refined grid, 10 seeds per point except ppm 1.5 with 3)\n")
    for frac, lab in ((0.95, "≥95%"), (0.5, "≥50%")):
        out.append(f"\n### A{'1' if frac > .9 else '2'}. Minimum ppm for {lab} success\n")
        out += thr_table([("base", 0.5), ("base", 1.0), ("combo", 1.0)], DECS, frac)
    out.append("\n## B. Stress conditions at σ=1.0 (3 seeds per point; ≥95% = 3/3, ≥50% = 2/3)\n")
    for frac, lab in ((0.95, "3/3"), (0.5, "≥2/3")):
        out.append(f"\n### B{'1' if frac > .9 else '2'}. Minimum ppm for {lab}, mlkit_gms and zbar\n")
        out += thr_table([("base", 1.0), ("noise", 1.0), ("tilt7", 1.0), ("tilt15", 1.0), ("moire", 1.0), ("banding", 1.0), ("glare", 1.0)], ["mlkit_gms", "zbar"], frac)
    out.append("\n### B3. Base condition, all four blur levels, coarse grid (3 seeds), minimum ppm for 3/3\n")
    out += thr_table([("base", 0.0), ("base", 0.5), ("base", 1.0), ("base", 1.5)], ["mlkit_gms", "mlkit_bundled", "zbar"], 0.95)

    out.append("\n## C. Fixed analysis frames: success k/n per symbol (10 seeds)\n")
    summary = {}
    for d in [x for x in ["mlkit_gms", "mlkit_bundled", "zbar", "zxing"] if x in idx]:
        for blur in (0.5, 1.0):
            fr = frames(d, blur)
            if not fr: continue
            keys = sorted(fr)
            out.append(f"\n### C: {d}, σ={blur:g}\n")
            out.append("| symbol | " + " | ".join(f"{h}p fill {f:g} (ppm)" for h, f in keys) + " |")
            out.append("|---|" + "---|" * len(keys))
            for s in [x for x in SYMORDER if x.startswith("shc2_")]:
                row = []
                for h, f in keys:
                    k, n = fr[(h, f)].get(s, (0, 0))
                    row.append(f"{k}/{n} ({f * h / NMOD[s]:.1f})" if n else "")
                out.append(f"| {s} | " + " | ".join(row) + " |")
            for ec in "LM":
                for h, f in keys:
                    best = None
                    for s in sorted([x for x in fr[(h, f)] if syms[x]["ec"] == ec and x.startswith("shc2_")], key=lambda x: syms[x]["version"]):
                        k, n = fr[(h, f)][s]
                        if n and k / n >= 0.95: best = syms[s]["version"]
                    # largest version such that it and all smaller tested versions pass
                    mono = None
                    for s in sorted([x for x in fr[(h, f)] if syms[x]["ec"] == ec and x.startswith("shc2_")], key=lambda x: syms[x]["version"]):
                        k, n = fr[(h, f)][s]
                        if n and k / n >= 0.95: mono = syms[s]["version"]
                        else: break
                    summary[f"{d}|{blur}|{ec}|{h}|{f}"] = {"largest_passing": best, "largest_contiguous": mono}
    json.dump(summary, open(os.path.join(HERE, "frames-summary.json"), "w"), indent=1)

    out.append("\n## D. Same ppm, different frame size (fill test, σ=0.5, 10 seeds): k/n\n")
    for d in [x for x in ["mlkit_gms", "mlkit_bundled", "zbar"] if x in idx]:
        out.append(f"\n### D: {d}\n")
        out.append("| symbol | ppm | fill 0.30 (big frame) | fill 0.55 (base) | fill 0.85 (small frame) |")
        out.append("|---|---|---|---|---|")
        for s in ("shc2_v22L", "shc2_v30L", "shc2_v40L"):
            for p in (3.0, 4.0, 5.0):
                r = []
                for c in ("fill30", "base", "fill85"):
                    k, n = cell(d, s, c, p, 0.5)
                    r.append(f"{k}/{n}")
                out.append(f"| {s} | {p:g} | " + " | ".join(r) + " |")
    open(os.path.join(HERE, "tables.md"), "w").write("\n".join(out) + "\n")
    print(f"decoders: {DECS}; images per decoder: " + ", ".join(f"{d}={len(res[d])}" for d in DECS))
