"""Largest version (tested grid 10,15,20,22,25,27,30,32,35,40) such that it and every smaller tested
version reach the success fraction, per analysis-frame short side and fill.
480/720/1080 rows: measured directly in the fixed-frame experiment.
960 row and fill 0.30: derived from the measured spans (spans.json): a version passes if its
required span (smallest tested span from which every larger tested span passed) <= fill*H."""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from analyze import idx, syms
V = [10, 15, 20, 22, 25, 27, 30, 32, 35, 40]
spans = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'spans.json')))

def measured(d, blur, ec, H, fill, frac):
    best = None
    for v in V:
        k = idx[d].get((f'shc2_v{v}{ec}', f'r{H}f{int(fill*100)}', 0.0, blur), [])
        if k and sum(k) / len(k) >= frac: best = v
        else: break
    return best

def derived(d, blur, ec, span, frac):
    best = None
    for v in V:
        need = spans[f'{d}|{blur}|shc2_v{v}{ec}']['95' if frac > 0.9 else '50']
        if need is not None and need <= span + 1e-9: best = v
        else: break
    return best

for d in ['mlkit_gms', 'mlkit_bundled', 'zbar']:
    for frac in (0.95, 0.5):
        for blur in (1.0, 0.5):
            for ec in 'LM':
                print(f'\n{d} success>={frac} σ={blur} level {ec}')
                print('| analysis frame | fill 0.30 | fill 0.40 | fill 0.55 | fill 0.70 | fill 0.85 |')
                print('|---|---|---|---|---|---|')
                for W, H in ((640, 480), (1280, 720), (1280, 960), (1920, 1080)):
                    row = []
                    for fill in (0.3, 0.4, 0.55, 0.7, 0.85):
                        if H != 960 and fill != 0.3:
                            r = measured(d, blur, ec, H, fill, frac); tag = ''
                        else:
                            r = derived(d, blur, ec, fill * H, frac); tag = '*'
                        row.append(('<10' if r is None else f'V{r}') + tag)
                    print(f'| {W}×{H} | ' + ' | '.join(row) + ' |')
