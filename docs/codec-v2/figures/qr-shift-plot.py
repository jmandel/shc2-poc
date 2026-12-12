import json, collections
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

R = json.load(open("/home/jmandel/hobby/.agent-scratch/qr-shift.json"))
okAll = [r for r in R if r["oldOk"]]
wrong = len(R) - len(okAll)
# Version shifts only where both cards fit a QR code; "did not fit" is counted on its own.
ok = [r for r in okAll if r["ov"] <= 40 and r["nv"] <= 40]
nowFits = [r for r in okAll if r["ov"] > 40 and r["nv"] <= 40]
noLonger = [r for r in okAll if r["nv"] > 40 and r["ov"] <= 40]
neither = [r for r in okAll if r["ov"] > 40 and r["nv"] > 40]
SMALL, SAME, BIG = "#2a78d6", "#bdbbb5", "#e34948"
INK, MUTED, GRID, SURF = "#1f1f1e", "#6b6a66", "#e6e5e1", "#fcfcfb"
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "text.color": INK, "axes.labelcolor": MUTED,
                     "xtick.color": MUTED, "ytick.color": MUTED, "axes.edgecolor": GRID, "figure.facecolor": SURF, "axes.facecolor": SURF})

fig = plt.figure(figsize=(11, 10.5))
gs = fig.add_gridspec(2, 2, height_ratios=[1, 1.55], hspace=0.42, wspace=0.18)

def hist(ax, rs, title):
    d = collections.Counter(r["nv"] - r["ov"] for r in rs)
    n = len(rs)
    lo = min(d); xs = list(range(min(lo, -8), 2))
    for x in xs:
        c = d.get(x, 0)
        if not c: continue
        share = c / n * 100
        col = SMALL if x < 0 else BIG if x > 0 else SAME
        ax.bar(x, share, width=0.82, color=col, edgecolor=SURF, linewidth=1)
        if share >= 0.5 or x > 0:
            ax.text(x, share + 1.2, f"{share:.0f}%" if share >= 1 else f"{share:.1f}%", ha="center", va="bottom", fontsize=8, color=INK)
    tail = sum(c for x, c in d.items() if x < -8)
    if tail:
        ax.annotate(f"+{tail} cards at −9 to {lo}", xy=(-8, 0.4), xytext=(-7.6, 12), fontsize=7.5, color=MUTED, arrowprops=dict(arrowstyle="-", color=MUTED, lw=0.6))
    ax.set_xlim(-8.7, 1.7); ax.set_ylim(0, 75)
    ax.set_xticks(range(-8, 2)); ax.set_xticklabels([f"{x:+d}" if x else "0" for x in range(-8, 2)])
    ax.set_xlabel("QR version change, new − old  (negative = smaller symbol)")
    ax.set_ylabel("share of cards (%)")
    ax.grid(axis="y", color=GRID, linewidth=0.8); ax.set_axisbelow(True)
    for s in ("top", "right", "left"): ax.spines[s].set_visible(False)
    sm = sum(v for k, v in d.items() if k < 0); bg = sum(v for k, v in d.items() if k > 0)
    ax.set_title(f"{title}\n{n:,} cards · smaller {sm/n*100:.0f}% · same {(n-sm-bg)/n*100:.0f}% · bigger {bg/n*100:.1f}%", loc="left", fontsize=10.5, color=INK)

hist(fig.add_subplot(gs[0, 0]), [r for r in ok if r["variant"] == "base"], "Sample records as written")
hist(fig.add_subplot(gs[0, 1]), [r for r in ok if r["variant"] != "base"], "Same records with real-world variations")

# Per Pack: share of cards whose QR got smaller / stayed / got bigger, all cards.
ax = fig.add_subplot(gs[1, :])
packs = sorted({r["pack"] for r in ok}, key=lambda p: -sum(1 for r in ok if r["pack"] == p and r["nv"] < r["ov"]) / sum(1 for r in ok if r["pack"] == p))
names = {"a0-baseline": "Base Pack (generic records)"}
for i, p in enumerate(packs):
    rs = [r for r in ok if r["pack"] == p]; n = len(rs)
    d = [r["nv"] - r["ov"] for r in rs]
    sm = sum(x < 0 for x in d) / n * 100; same = sum(x == 0 for x in d) / n * 100; bg = sum(x > 0 for x in d) / n * 100
    y = len(packs) - 1 - i
    ax.barh(y, sm, color=SMALL, height=0.62, edgecolor=SURF, linewidth=1.5)
    ax.barh(y, same, left=sm, color=SAME, height=0.62, edgecolor=SURF, linewidth=1.5)
    ax.barh(y, bg, left=sm + same, color=BIG, height=0.62, edgecolor=SURF, linewidth=1.5)
    if sm >= 6: ax.text(sm / 2, y, f"{sm:.0f}%", ha="center", va="center", color="white", fontsize=8.5, fontweight="bold")
    worst = min(d)
    nf = sum(1 for r in nowFits if r["pack"] == p)
    ax.text(101.5, y, f"n={n:,}  ·  largest drop {worst:+d}" + (f"  ·  bigger {bg:.1f}%" if bg else "") + (f"  ·  {nf} now fit" if nf else ""), va="center", fontsize=8.5, color=MUTED)
ax.set_yticks(range(len(packs))); ax.set_yticklabels([names.get(p, p) for p in reversed(packs)], fontsize=9.5, color=INK)
ax.set_xlim(0, 100); ax.set_xlabel("share of the Pack's cards (%)")
for s in ("top", "right", "left", "bottom"): ax.spines[s].set_visible(False)
ax.tick_params(axis="y", length=0)
ax.set_title("By Pack: share of cards whose QR symbol got smaller (blue), stayed the same (gray) or got bigger (red)", loc="left", fontsize=10.5)
ax.legend(handles=[plt.Rectangle((0, 0), 1, 1, color=c) for c in (SMALL, SAME, BIG)], labels=["smaller", "same", "bigger"],
          loc="lower center", bbox_to_anchor=(0.45, -0.22), ncol=3, frameon=False, fontsize=9)

import sys
NEWLABEL = sys.argv[1] if len(sys.argv) > 1 else "codec-v2"
fig.suptitle(f"QR symbol size: old codec + Packs (main 77781f1) vs new ({NEWLABEL})", x=0.065, ha="left", fontsize=13, fontweight="bold", y=0.985)
fig.text(0.065, 0.93, f"Each card encoded both ways from the same input; QR version at error correction L, viewer link form, unsigned. Shifts are counted where both cards fit a QR code (V40 at most).\n"
         f"Not in the shifts: {len(nowFits)} cards that did not fit any QR code before and fit now; {len(noLonger)} that fit before and no longer do"
         + ("".join(f" ({r['pack']} {r['sample']}, {r['pert']}: {r['ob']:,} → {r['nb']:,} B)" for r in noLonger[:2]))
         + f"; {len(neither)} too big either way; {wrong} cards the old codec decoded wrongly.",
         fontsize=8.5, color=MUTED)
fig.savefig("/home/jmandel/hobby/.agent-scratch/qr-shift.png", dpi=170, bbox_inches="tight")
print("ok")
