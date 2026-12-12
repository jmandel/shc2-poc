"""Generate unpublished object variants for paired compression research."""

from pathlib import Path
from results import GRID
import hashlib
import json
import os
import subprocess
import tempfile

import brotli
import cbor2

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CACHE = Path(os.environ.get("FHIR_PACKAGES", Path.home() / ".fhir/packages"))
R4 = CACHE / "hl7.fhir.r4.core#4.0.1/package"


def read_obj(objects, h):
    raw = (objects / (h + ".bin")).read_bytes()
    if hashlib.sha256(raw).hexdigest() != h or raw[:5] != b"MKV1\x01":
        raise ValueError(h)
    payload = brotli.decompress(raw[7:]) if raw[6] else raw[7:]
    return payload if raw[5] == 8 else cbor2.loads(payload)


def put(objects, kind, value):
    payload = cbor2.dumps(value, canonical=True)
    compressed = brotli.compress(payload, quality=9 if len(payload) <= 256 * 1024 else 5)
    use = len(compressed) < len(payload)
    raw = b"MKV1\x01" + bytes([kind, use]) + (compressed if use else payload)
    h = hashlib.sha256(raw).hexdigest()
    if not (objects / (h + ".bin")).exists():
        (objects / (h + ".bin")).write_bytes(raw)
    return h


def scratch(root, dest, change):
    # Leave installed files and manifests untouched. Only reachable hashes contribute to installed size.
    source = root / "web/generated"
    packs = dest / "web/generated/packs"
    objects = packs / "objects"
    objects.mkdir(parents=True)
    (packs.parent / "wasm").symlink_to(source / "wasm")
    for f in (source / "packs/objects").glob("*.bin"):
        (objects / f.name).symlink_to(f)
    index = json.loads((source / "packs/manifests.json").read_text())
    for name, h in index["manifests"].items():
        manifest = read_obj(objects, h)
        original = json.dumps(manifest)
        change(name, manifest, objects)
        if json.dumps(manifest) != original:
            index["manifests"][name] = put(objects, 1, manifest)
    (packs / "manifests.json").write_text(json.dumps(index))


def measure(root, dest, name, modes, change=None):
    out = dest / (name + ".json")
    with tempfile.TemporaryDirectory() as tmp:
        if change:
            scratch(root, Path(tmp), change)
            root = Path(tmp)
        subprocess.run(["bun", HERE / "probe.ts", root, out, *modes], check=True, cwd=ROOT)
    return json.loads(out.read_text())


def phrases(n):
    # Only reviewed vocabulary terms, language designations and XHTML markup.
    standard = [
        "mg",
        "kg",
        "mmHg",
        "mm[Hg]",
        "beats/min",
        "mL",
        "mmol/L",
        "mg/dL",
        "cm",
        "°C",
        "/min",
        '<div xmlns="http://www.w3.org/1999/xhtml">',
        "</div>",
        '<table class="grid">',
        "<thead><tr><th>",
        "</th><th>",
        "</td><td>",
        "</td></tr>",
        "</tbody></table>",
    ]
    if n < 0:
        return "\n".join(standard[:11] if n == -1 else standard[11:])
    words = set()
    for f in sorted(R4.glob("CodeSystem-*.json")):
        doc = json.loads(f.read_text())
        if doc.get("status") != "active" or doc.get("content") != "complete":
            continue
        for item in doc.get("concept", []):
            for d in item.get("designation", []):
                if d.get("language") and 1 < len(d.get("value", "")) <= 60:
                    words.add(d["value"])
    for w in sorted(words, key=lambda s: (hashlib.sha256(s.encode()).digest(), s))[:n]:
        standard.append(w)
    return "\n".join(standard)


def variant(root, models, name):
    if "," in name:
        changes = [variant(root, models, n) for n in name.split(",")]

        def combined(domain, m, o):
            for apply in changes:
                apply(domain, m, o)

        return combined
    source = root / "web/generated/packs"
    idx = json.loads((source / "manifests.json").read_text())["manifests"]
    central = read_obj(source / "objects", idx["ips"])["vocab"]
    # Only official atomic system pieces. Domain-local terms stay with their Pack.
    systems = {h: read_obj(source / "objects", h)["id"] for h in central}
    common = [h for h, k in systems.items() if k.startswith("cs-")]
    if name.startswith("terms"):
        public = phrases(int(name[5:]))
    if name.startswith("common"):
        public = phrases(int(name[6:]))

    def change(domain, m, o):
        if name in ("small", "broad"):
            store = models / name
            model = read_obj(
                store / "objects",
                json.loads((store / "manifests.json").read_text())["manifests"]["a0_baseline"],
            )["text_model"]
            if not (o / (model + ".bin")).exists():
                (o / (model + ".bin")).symlink_to((store / "objects" / (model + ".bin")).resolve())
            m["text_model"] = model
        elif name == "no-model":
            m.pop("text_model", None)
        elif name.startswith(("terms", "common")):
            prior = put(o, 4, dict(id="public-fragments", text_dict_chunks=[public]))
            prior_list = m.setdefault("prior", [])
            prior_list.insert(0 if name.startswith("common") else len(prior_list), prior)
        elif name.startswith("base-"):
            if domain != "a0_baseline":
                return
            want = name[5:].split("+")
            selected = [h for h in common if "all" in want or systems[h][3:-3] in want]
            if not selected or ("all" not in want and len(selected) != len(want)):
                raise ValueError(name)
            m["vocab"] += selected
        elif name == "all-systems":
            m["vocab"] += [h for h in common if h not in m["vocab"]]
        elif name in ("minimal", "core"):
            keep = ("cs-loinc-v1", "cs-ucum-v1") if name == "core" else ()
            m["vocab"] = [h for h in m["vocab"] if h not in common or systems[h] in keep]
        elif name in ("flat", "strong"):
            for i, h in enumerate(m.get("prior", [])):
                p = read_obj(o, h)
                if "enum_weights" not in p and "presence_p0" not in p:
                    continue
                if name == "flat":
                    p.pop("presence_p0", None)
                    p.pop("enum_weights", None)
                else:
                    for k, x in p.get("presence_p0", {}).items():
                        p["presence_p0"][k] = max(1, round(65535 * x * x / (x * x + (65535 - x) ** 2)))
                    for codes in p.get("enum_weights", {}).values():
                        for k, x in codes.items():
                            codes[k] = min(2048, x * 4)
                m["prior"][i] = put(o, 4, p)
        else:
            raise ValueError(name)

    return change


if __name__ == "__main__":
    import argparse
    from concurrent.futures import ThreadPoolExecutor

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("models", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("names", nargs="*")
    ap.add_argument("--suites", default="samples,independent,boundary")
    args = ap.parse_args()
    root = args.root.resolve()
    dest = args.out.resolve()
    dest.mkdir(parents=True, exist_ok=True)

    def probe(name):
        measure(
            root,
            dest,
            name,
            args.suites.split(","),
            None if name == "reference" else variant(root, args.models, name),
        )

    with ThreadPoolExecutor(3) as pool:
        list(pool.map(probe, args.names or GRID))
