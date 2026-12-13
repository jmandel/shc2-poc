"""Small independent reader for a documented subset of the released Base (SPEC §§3–6)."""

from itertools import islice
from datetime import date, timedelta
from pathlib import Path
from typing import NamedTuple
import re

from check_vectors import (
    BitModel,
    check_flush,
    concepts,
    decode_canonical_cbor,
    frame,
    resolve_manifest,
    restore_local_ids,
    verify_mkv1_object,
)
from reader import encode64, require
from sequence_models import IntModel, AdaptiveModel
from text_model import TextReader, EOS


class Parts(tuple):
    """URI assembled from delayed strings."""


class Slot(NamedTuple):
    pool: str
    index: int


def load_base(objects: Path, pin: str):
    """Read pinned local data only. No dependency on a WASM module or on a registry service."""

    def get(h):
        require(re.fullmatch("[0-9a-f]{64}", h), "malformed digest")
        return verify_mkv1_object(h, (objects / (h + ".bin")).read_bytes())

    store = {pin: get(pin)}
    kind, m = store[pin]
    require(kind == "manifest" and not m.get("view") and not m.get("table"), "expected Base")
    for h in [m["schema"], m["text_model"], *m["prior"], *m["vocab"]]:
        store[h] = get(h)
    resolve_manifest(store, pin)
    priors = [store[h][1] for h in m["prior"]]
    require(all(p.keys() <= {"id", "text_dict_chunks"} for p in priors), "unsupported prior")
    chunks = [chunk for p in priors for chunk in p.get("text_dict_chunks", [])]
    vocab = [store[h][1] for h in m["vocab"]]
    require(not any(v.get("hot_weights") for v in vocab), "unsupported hot weights")
    return pin, store[m["schema"]][1], store[m["text_model"]][1], chunks, vocab


class BaseReader:
    def __init__(self, base, payload):
        pin, self.schema, self.prior, self.chunks, vocab = base
        h, self.dec = frame(payload, pin)
        require(h == pin, "uninstalled specialty Pack")
        self.bit = self.dec.dec_bit
        self.uniform = self.dec.dec_uniform
        self.types = {t["name"]: t for t in self.schema["types"]}
        self.resources = [t["name"] for t in self.schema["types"] if t["kind"] == 1]
        self.models = {}
        self.ints = IntModel()
        self.presence = [26, 6]
        self.visited = set()
        self.text_count = self.raw_count = 0
        self.entries = 0
        self.last_day = date(2024, 1, 1)
        self.trace = {}
        self.systems = {}
        prefixes = set(self.schema["url_prefixes"])
        for v in vocab:
            prefixes.update(v.get("url_prefixes", []))
            for sys in v.get("systems", []):
                self.systems.setdefault(sys["uri"], [])
                if sys["count"]:
                    self.systems[sys["uri"]].append(sys)
        self.prefixes = sorted(prefixes, key=lambda s: (-len(s.encode()), s.encode()))
        self.warmup = []
        self.display = False
        self.recent = []
        self.exact = {}
        for v in vocab:
            for s in v.get("exact_uris", []):
                self.exact.setdefault(s, [])
            for sys in v.get("systems", []):
                self.exact.setdefault(sys["uri"], []).extend(sys.get("aliases", []))

    def adaptive(self, key, p0, strength=32):
        if key not in self.models:
            c0 = max(1, min(strength - 1, (p0 * strength + 32768) >> 16))
            self.models[key] = BitModel(c0, strength - c0)
        return self.models[key].decode(self.dec)

    def symbol(self, key, weights, step=8):
        if key not in self.models:
            self.models[key] = AdaptiveModel(weights, step)
        return self.models[key].decode(self.dec)

    def count(self, context=0):
        n = self.ints.decode(self.dec, context)
        require(0 <= n <= 1024, "unsupported count")
        return n

    def raw(self):
        self.raw_count += 1
        return Slot("raw", self.raw_count - 1)

    def text(self):
        if self.recent and self.adaptive("literal", 48000):
            size = len(self.recent)
            i = 0
            if size > 1:
                cuts = [0, 1, 2, 3, 4, 8, 16, 32, 64, 256]
                k = self.symbol("text-index", [40, 24, 16, 12, 12, 8, 6, 4, 2], 4)
                require(cuts[k] < size, "bad recent index")
                i = cuts[k] + self.uniform(min(size, cuts[k + 1]) - cuts[k])
            self.recent.insert(0, self.recent.pop(i))
            return self.recent[0]
        if self.display:
            require(not self.adaptive("display", 60000), "unsupported display reuse")
        require(not self.bit(64000), "unsupported UUID")
        self.text_count += 1
        self.recent.insert(0, Slot("text", self.text_count - 1))
        del self.recent[256:]
        return self.recent[0]

    def uri(self):
        mode = self.symbol("uri", [200, 30, 120, 100, 80, 20])
        if mode == 0:
            require("exact" not in self.models, "unsupported repeated URI")
            uri = list(self.exact)[self.uniform(len(self.exact))]
            self.warmup.append(uri)
            self.models["exact"] = uri
            if self.exact[uri]:
                require(not self.adaptive("alias", 64000), "unsupported URI alias")
            return uri
        require(mode in (4, 5), "unsupported URI")
        parts = []
        if mode == 4:
            if self.bit(16000):
                prefix = self.prefixes[self.uniform(len(self.prefixes))]
                parts.append(prefix)
                self.warmup.append(prefix)
                if self.bit(32768):
                    parts.append(self.text())
            else:
                parts.append(self.text())
        return Parts((*parts, self.text()))

    def link(self):
        if not self.bit(4096):
            return self.raw()
        obj = {}
        if self.bit(32768):
            obj["url"] = self.uri()
        for name in ("flag", "label"):
            if self.bit(32768):
                obj[name] = self.text()
        if self.bit(16000):
            obj["key"] = (
                encode64(bytes(self.uniform(256) for _ in range(32))) if self.bit(16000) else self.text()
            )
        if self.bit(32768):
            obj["exp"] = self.ints.decode(self.dec, 2)
        require(not self.bit(63000), "unsupported link extras")
        return obj

    def coding(self):
        require(self.bit(16000), "unsupported vocabulary escape")
        uri = list(self.systems)[self.uniform(len(self.systems))]
        segments = self.systems[uri]
        require(segments, "empty terminology")
        if any(s.get("aliases") for s in segments):
            require(not self.adaptive("alias", 64000), "unsupported alias")
        system = segments[self.uniform(len(segments))]
        ordinal = self.uniform(system["count"])
        code, pt = next(islice(concepts(system), ordinal, None))
        obj = dict(system=uri, code=code)
        mode = self.symbol("display-mode", [200, 300, 20, 20, 10, 30, 10, 5, 25, 6])
        require(mode in (0, 1, 8), "unsupported display mode")
        if mode == 8:
            obj["display"] = self.text()
        else:
            self.warmup.append(pt)
            if mode == 1:
                obj["display"] = pt
                self.display = True
        version = self.symbol("version", [500, 16, 4])
        if version:
            obj["version"] = system["release_version"] if version == 1 else self.text()
        require(not self.adaptive("residual", 60000), "unsupported Coding residual")
        self.trace.update(vocabOrdinal=ordinal, displayMode=mode)
        return obj

    def day(self):
        if not self.bit(4096):
            return self.text()
        require(self.symbol("precision", [1, 1, 30]) == 2, "unsupported partial date")
        self.last_day += timedelta(days=self.ints.decode(self.dec, 2))
        day = self.last_day.isoformat()
        if not self.bit(32768):
            return day
        minute = self.uniform(1440)
        value = f"{day}T{minute//60:02d}:{minute%60:02d}"
        if self.bit(32768):
            second = 0 if self.bit(8000) else self.uniform(61)
            value += f":{second:02d}"
            require(not self.bit(60000), "unsupported fraction")
        require("offset" not in self.models, "unsupported repeated time")
        if self.adaptive("offset", 4000):
            return value
        offset = self.symbol("zone", [4, 8, 1, 4])
        require(offset < 3, "unsupported numeric offset")
        return value + ["", "Z", "-00:00"][offset]

    def scalar(self, path, ty, e, depth):
        if not self.bit(1024):
            return self.raw()
        if ty in self.types:
            return self.group(ty, depth + 1)
        if ty in ("uri", "url", "canonical", "oid", "uuid"):
            return self.uri()
        if ty == "decimal":
            scale = self.uniform(7)
            if scale == 6:
                scale += self.uniform(13)
            n = self.ints.decode(self.dec, 2)
            x = str(abs(n)).zfill(scale + 1)
            if scale:
                x = x[:-scale] + "." + x[-scale:]
            return ("number", ("-" if n < 0 else "") + x)
        if ty == "boolean":
            return bool(self.bit(32768))
        if ty in ("integer", "unsignedInt", "positiveInt"):
            return self.ints.decode(self.dec, 2)
        if ty in ("date", "dateTime", "instant"):
            return self.day()
        if ty == "code" and "vs_idx" in e:
            codes = self.schema["valuesets"][e["vs_idx"]]["codes"]
            index = self.symbol(("enum", path), len(codes) + 1)
            if index < len(codes):
                return codes[index]
        if path == "Reference.reference" and self.entries and self.bit(8000):
            require(self.bit(24000), "unsupported reference beyond first item")
            return "resource:0"
        require(ty in ("id", "string", "markdown", "code"), f"unsupported scalar {ty}")
        return self.text()

    def element(self, path, e, depth):
        name = e["name"]
        types = e["types"]
        ty = types[0]
        if e["flags"] & 2:
            ty = types[self.symbol(("choice", path), len(types), 16 if len(types) > 8 else 8)]
            name += ty[0].upper() + ty[1:]
        if not e["flags"] & 1:
            return name, self.scalar(path, ty, e, depth)
        if not self.bit(1024):
            return name, self.raw()
        length = 1 if self.adaptive(("single", path), 8000) else self.count(1)
        require(length <= 1 or ty not in self.types, "unsupported complex array")
        return name, [self.scalar(path, ty, e, depth) for _ in range(length)]

    def group(self, name, depth=0):
        # Distinct singleton types mean the local HierKt counts are always
        # unseeded and no mask can hit. The global counts still adapt.
        require(depth < 32 and name not in self.visited, "unsupported repeated type")
        self.visited.add(name)
        if name == "Coding":
            return self.coding()
        t = self.types[name]
        obj = {}
        if t["kind"] == 1:
            require(self.adaptive(("type", name), 2000, 16), "unsupported omitted resourceType")
            obj["resourceType"] = name
        boilerplate = any(e["flags"] & 8 for e in t["elements"]) and self.adaptive(("bp", name), 54000)
        for e in t["elements"]:
            if not boilerplate and e["flags"] & 8:
                continue
            bit = self.bit((self.presence[0] << 16) // sum(self.presence))
            self.presence[bit] += 2
            if bit:
                key, value = self.element(name + "." + e["name"], e, depth)
                obj[key] = value
        require(not self.bit(64000), "unsupported primitive extensions")
        require(not self.bit(63000), "unsupported extra members")
        return obj

    def resource(self):
        i = self.symbol("rt", len(self.resources) + 1)
        require(i < len(self.resources), "unknown resource")
        return self.resources[i]

    def bundle(self):
        require(self.bit(4096), "unsupported raw header")
        bundle = self.group("Bundle")
        n = self.entries = self.count()
        if n == 0:
            return dict(bundle, entry=[])
        mode = self.uniform(3)
        require(mode < 2, "unsupported explicit fullUrl")
        entries = [{"fullUrl": f"resource:{i}"} if mode else {} for i in range(n)]
        canonical = self.bit(2000)
        if canonical:
            require(self.count() == n, "unsupported non-singleton cohorts")
        names = []
        for _ in range(n):
            names.append(self.resource())
            if canonical:
                require(self.count() == 1, "expected singleton cohort")
        self.trace.update(urlMode=mode, canonical=bool(canonical), resourceTypes=names)
        for entry, name in zip(entries, names):
            entry["resource"] = self.group(name)
        if canonical:
            order = 1 + self.uniform(6)
            require(order in (1, 5, 6), "unsupported view order")
            require(self.adaptive("predicted", 40000), "unsupported permutation")
            self.trace.update(order=order)
        return dict(bundle, entry=entries)

    def decode(self):
        envelope = self.bit(16000)
        wrapper = {}
        if envelope:
            if self.bit(56000):
                wrapper["shlink"] = self.link()
            require(not self.bit(63000), "unsupported envelope members")
        require(not self.bit(60000), "unsupported entry extras")
        if self.bit(16000):
            doc = self.bundle()
        elif self.bit(16000):
            doc = self.group(self.resource())
        else:
            doc = self.raw()

        self.trace.update(
            envelope=bool(envelope),
            textSlots=self.text_count,
            rawSlots=self.raw_count,
            pass1=dict(position=self.dec.pos, low=self.dec.low, range=self.dec.range),
        )
        text = TextReader(self.prior, BitModel)
        for prefix in self.schema["url_prefixes"] + self.chunks:
            text.warm(prefix)
        if self.warmup:
            text.warm("".join(s + "\n" for s in self.warmup if s), 2)
        text.reset()
        pools = {"text": [], "raw": []}
        for _ in range(self.text_count):
            text.reset()
            literal = bytearray()
            while (s := text.symbol(self.dec)) != EOS:
                require(len(text.history) <= 65536, "text too long")
                literal.append(s)
            pools["text"].append(literal.decode())
        if self.raw_count:
            n = IntModel().decode(self.dec)
            require(0 < n <= 65536, "unsupported raw pool length")
            self.trace.update(rawCborBytes=n)
            raw = bytes(text.symbol(self.dec) for _ in range(n))
            pools["raw"] = decode_canonical_cbor(raw)
            require(isinstance(pools["raw"], list) and len(pools["raw"]) == self.raw_count, "raw pool arity")
        check_flush(self.dec)
        self.trace.update(flush=dict(position=self.dec.pos, low=self.dec.low, range=self.dec.range))

        def fill(v):
            if isinstance(v, Slot):
                return fill(pools[v.pool][v.index])
            if isinstance(v, Parts):
                return "".join(fill(x) for x in v)
            if isinstance(v, dict):
                return {k.replace("\x1f\0", "\x1f"): fill(x) for k, x in v.items()}
            if isinstance(v, list):
                return [fill(x) for x in v]
            if isinstance(v, str):
                s = v.replace("\x1f\0", "\x1f")
                require(not s.startswith("\x1f#"), "unsupported escaped number")
                return s[1:] if s.startswith("\x1f\x1f") else s
            return v

        result = fill(dict(wrapper, bundle=doc)) if envelope else fill(doc)
        restore_local_ids(result["bundle"] if envelope else result)
        return result
