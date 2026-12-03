import sys; sys.argv=sys.argv
from analyze import res, rate
dec, cond = sys.argv[1], sys.argv[2]
syms = sys.argv[3].split(",")
ppms=[1.5,2,2.5,3,4,5,6]
for s in syms:
    for b in ([0.0,0.5,1.0,1.5] if cond=="base" else [1.0]):
        print(f"{s:12} σ={b}: " + " ".join(f"{p}:{'%d/%d'%rate(dec,s,cond,p,b)}" for p in ppms))
