import sys, os, subprocess, hashlib
from concurrent.futures import ThreadPoolExecutor
files = [l.strip() for l in open(sys.argv[1]) if l.strip()]
def one(f):
    try:
        r = subprocess.run(["zbarimg", "-q", "--raw", "-Sdisable", "-Sqrcode.enable", f], capture_output=True, timeout=120)
        out = r.stdout.decode("utf-8", "replace")
        if out.endswith("\n"): out = out[:-1]
        return f + "\t" + (hashlib.sha256(out.encode()).hexdigest() if r.returncode == 0 and out else "-")
    except Exception as e:
        return f + "\tERR"
with ThreadPoolExecutor(int(os.environ.get("THREADS", "6"))) as ex, open(sys.argv[2], "w") as o:
    for line in ex.map(one, files): o.write(line + "\n")
