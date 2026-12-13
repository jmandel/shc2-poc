"""Download the two public PhysioNet trace subsets to an untracked cache."""

import hashlib
import json
from pathlib import Path
from urllib.request import urlopen

here = Path(__file__).resolve().parent
for name, digest in json.loads((here / "traces.json").read_text()).items():
    dest = here.parents[2] / ".scratch/traces" / name
    if dest.exists() and hashlib.sha256(dest.read_bytes()).hexdigest() == digest:
        continue
    with urlopen("https://physionet.org/files/" + name, timeout=30) as response:
        data = response.read(200000)
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Unexpected source bytes for " + name)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
