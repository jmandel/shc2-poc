"""Build ephemeral research variants from verified MKV1 objects, without changing the catalog."""

import base64
import hashlib
import json
import sys
from pathlib import Path

import brotli
import cbor2

packs = Path(sys.argv[1]) / "web/generated/packs"
feature = sys.argv[2]
scratch = {}


def load(h):
    raw = (packs / "objects" / (h + ".bin")).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == h
    assert raw.startswith(b"MKV1\x01")
    return cbor2.loads(brotli.decompress(raw[7:]) if raw[6] else raw[7:])


def put(kind, obj):
    raw = b"MKV1\x01" + bytes([kind, 0]) + cbor2.dumps(obj, canonical=True)
    h = hashlib.sha256(raw).hexdigest()
    scratch[h] = base64.b64encode(raw).decode()
    return h


def dynamic(value):
    if isinstance(value, dict):
        return any(key.startswith("$") or dynamic(v) for key, v in value.items())
    return isinstance(value, list) and any(map(dynamic, value))


def alter(h):
    omitted = {
        "text": ["text_dict_chunks"],
        "numeric": ["numeric_hints", "series_predictors", "neighbor_predictors", "calendar_grid"],
        "phrases": ["text_dict_chunks"],
        "presence": ["presence_p0", "enum_weights"],
        "markov": ["markov_2level"],
        "local": ["hot_ordinals"],
        "hot": ["hot_ordinals"],
    }
    m = load(h)
    if feature in ("schema", "vocab", "table", "view"):
        m.pop(feature, None)
    elif feature in ("weights", "tiers"):
        for i, ref in enumerate(m.get("vocab", [])):
            if ref in local:
                v = load(ref)
                v.pop("hot_weights", None)
                m["vocab"][i] = put(3, v)
        if feature == "tiers":
            for i, ref in enumerate(m.get("prior", [])):
                p = load(ref)
                p.pop("hot_ordinals", None)
                m["prior"][i] = put(4, p)
    elif feature == "shared-text":
        m.pop("text_model", None)
    elif feature in omitted:
        if feature == "text":
            m.pop("text_model", None)
        if feature == "local":
            m["vocab"] = [x for x in m.get("vocab", []) if x not in local]
        omit = omitted[feature]
        for i, ref in enumerate(m.get("prior", [])):
            p = load(ref)
            for field in omit:
                p.pop(field, None)
            m["prior"][i] = put(4, p)
    elif feature in ("literal", "relational", "structural", "dynamic"):
        for i, ref in enumerate(m.get("view", [])):
            v = load(ref)
            if feature != "structural":
                v["predictions"] = [
                    p for p in v.get("predictions", []) if dynamic(p["value"]) == (feature == "literal")
                ]
            if feature in ("relational", "structural"):
                for field in ("entrySort", "indexedTables", "companionViews", "sectionTemplates"):
                    v.pop(field, None)
            m["view"][i] = put(6, v)
    else:
        raise ValueError(feature)
    return put(1, m)


index = json.loads((packs / "manifests.json").read_text())
roots = {key: index["manifests"][key] for key in sys.argv[3:]}
local = {
    o["hash"] for key in roots for o in index["overlays"].get(key, {}).get("objects", []) if o["label"] == "vocab"
}
print(json.dumps({"roots": {h: alter(h) for h in sorted(set(roots.values()))}, "objects": scratch}))
