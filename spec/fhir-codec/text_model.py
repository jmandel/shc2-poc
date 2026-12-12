"""Independent §3.8 reader for conformance fixtures. Keeps the fixture's whole history."""
from collections import defaultdict
from itertools import accumulate

EOS = 256
MASK = 0xffffffff


def parse_prior(buf, read):
    if buf[:4] != b'TM01':
        raise ValueError("expected TM01")
    pos = 4

    def number():
        nonlocal pos
        x, pos = read(buf, pos)
        return x

    prior = {(): [number() for _ in range(256)] + [0]}
    for order in range(1, 4):
        keys = range(256) if order == 1 else list(accumulate(number() for _ in range(number())))
        lengths = [number() for _ in keys]
        for key, length in zip(keys, lengths):
            ctx = tuple(key.to_bytes(order, 'little'))
            prior[ctx] = [(buf[i], max(1, buf[i+1])) for i in range(pos, pos+2*length, 2)]
            pos += 2*length
    if pos != len(buf):
        raise ValueError("incorrect prior length")
    return prior


def choose(dec, weights):
    total = sum(weights.values())
    pick = dec.dec_freq(total)
    start = 0
    for symbol, weight in weights.items():
        if pick < start + weight:
            dec.consume_freq(start, weight, total)
            return symbol
        start += weight
    raise ValueError("frequency outside distribution")


class TextReader:
    def __init__(self, prior, bit_model):
        self.prior = prior
        self.zero = {}
        self.slots = {}
        self.count = 0
        self.escapes = defaultdict(bit_model)
        self.runs = defaultdict(lambda: bit_model(2, 12))
        self.prefixes = {}
        self.history = []
        self.source = self.hits = self.copied = 0
        self.reset()

    def reset(self):
        self.ctx = (EOS,) * 5

    def lookup(self, k, create=False):
        h = (k * 0x9e3779b1 & MASK) ^ 0x85ebca6b
        for s in self.ctx[:k]:
            h = (h ^ (s + 1)) * 0x27d4eb2d & MASK
            h ^= h >> 15
        h = h or 1
        for i in range(4):
            slot = (h+i) % 65536
            if slot not in self.slots:
                if not create:
                    break
                self.slots[slot] = (h, {})
            tag, model = self.slots[slot]
            if h == tag:
                return model

    def update(self, s, order, step):
        for k in range(order, 6):
            m = self.lookup(k, True) if k else self.zero
            if m is None:
                continue
            if s in m:
                m[s] += step
            elif not k or self.count < 131072:
                m[s] = 1
                self.count += int(k != 0)
            if sum(m.values()) >= (1024 if k else 4096):
                for x in m:
                    m[x] = (m[x]+1)//2
        self.ctx = (s,) + self.ctx[:4]

    def warm(self, text, step=1):
        self.reset()
        for x in text.encode():
            if x in (0, 10):
                self.update(EOS, 0, step)
                self.reset()
            else:
                self.update(x, 0, step)

    def predict(self):
        history = self.history
        i = len(history)
        if i < 20:
            return
        h = 0
        for s in history[-20:]:
            h = (317*h & MASK) ^ s
        key = (h*0x9e3779b1 & MASK) >> 16
        p = self.prefixes.get(key, 0)
        self.prefixes[key] = i
        if not self.hits:
            if p < 20 or i-p > 65516 or history[p-20:p] != history[-20:]:
                return
            self.source = p
        return history[self.source]

    def ppm(self, dec, excluded):
        prev = self.ctx[0]
        cls = 1 if 48 <= prev <= 57 else 2 if 65 <= prev <= 90 or 97 <= prev <= 122 else 0
        for k in range(5, 0, -1):
            dyn = self.lookup(k) or {}
            w = {x: dyn[x] for x in reversed(dyn) if x not in excluded}
            static = self.prior.get(self.ctx[:k])
            blend = bool(static) and sum(w.values()) < 16
            if blend:
                budget = 14 if w else 28
                w = {x: 6*v for x, v in w.items()}
                total = sum(v for x, v in static if x not in excluded)
                for x, v in static:
                    if x not in excluded:
                        w[x] = w.get(x, 0) + max(1, (v*budget+total//2)//total)
            if w:
                n = len(w)
                key = (cls, k, blend, min(8, n.bit_length()), min(8, (sum(w.values())//n).bit_length()))
                if not self.escapes[key].decode(dec):
                    return (next(iter(w)) if n == 1 else choose(dec, w)), k
                excluded.update(w)
        w = {}
        for x, v in enumerate(self.prior[()]):
            wt = min(16384, 2*self.zero.get(x, 0) + (v+3)//4)
            if x not in excluded and wt:
                w[x] = wt
        if w:
            w[None] = min(256, 4+4*len(self.zero.keys()-excluded))
            s = choose(dec, w)
            if s is not None:
                return s, 0
            excluded.update(w)
        remaining = [x for x in range(257) if x not in excluded]
        return remaining[dec.dec_uniform(len(remaining))], 0

    def symbol(self, dec):
        pred = self.predict()
        if pred is not None and self.runs[min(11, (1+self.hits).bit_length()-1)].decode(dec):
            s = pred
            self.hits += 1
            self.copied += 1
            self.source += 1
            self.ctx = (s,) + self.ctx[:4]
        else:
            self.hits = 0
            s, order = self.ppm(dec, {pred})
            self.update(s, order, 2)
        self.history.append(s)
        return s
