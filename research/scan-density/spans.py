"""Required symbol span (camera pixels across the symbol, quiet zone excluded) for >=95% (10/10)
and >=50% success, from the fixed-frame experiment. Span = fill * frame short side."""
import os, sys, json, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from analyze import idx, syms, rxf, NMOD
out = {}
for d in ['mlkit_gms', 'mlkit_bundled', 'zbar', 'zxing', 'zxing_tryharder']:
    for blur in (0.5, 1.0):
        for s in sorted([x for x in syms if x.startswith('shc2_')], key=lambda x: (syms[x]['ec'], syms[x]['version'])):
            pts = []
            for (s2, c, p, b), v in idx[d].items():
                m = rxf.match(c)
                if m and s2 == s and b == blur:
                    pts.append((int(m.group(1)) * int(m.group(2)) / 100, sum(v), len(v)))
            pts.sort()
            res = {}
            for frac, lab in ((0.95, '95'), (0.5, '50')):
                best = None
                for span, k, n in reversed(pts):
                    if k / n >= frac: best = span
                    else: break
                res[lab] = best
            out[f'{d}|{blur}|{s}'] = res
json.dump(out, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'spans.json'), 'w'), indent=1)
for d in ['mlkit_gms', 'mlkit_bundled', 'zbar', 'zxing']:
    for blur in (0.5, 1.0):
        print(d, blur, ' '.join(f"{s.split('_')[1]}:{out[f'{d}|{blur}|{s}']['95']}/{out[f'{d}|{blur}|{s}']['50']}" for s in sorted([x for x in syms if x.startswith('shc2_')], key=lambda x: (syms[x]['ec'], syms[x]['version']))))
