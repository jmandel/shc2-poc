#!/usr/bin/env python3
"""Read Rust-produced sequence fixtures independently, without native code or WASM."""

from datetime import date, timedelta
import json
from pathlib import Path

from check_vectors import BitModel, RangeDecoder, check_flush
from sequence_models import AdaptiveModel, IntModel, signed


def permutation(dec, n):
    random = n >= 16 and dec.dec_bit(56000)
    reverse = not random and dec.dec_bit(56000)
    classes = [AdaptiveModel(row, 24) for row in ([16, 4, 2, 1, 4], [4, 16, 2, 1, 4], [4, 4, 4, 2, 8])]
    continuation = AdaptiveModel([2, 1, 8])
    remaining = list(range(n))
    previous = cursor = 0
    out = []
    while remaining:
        left = len(remaining)
        if random or left == 1:
            rank = dec.dec_uniform(left)
        else:
            previous = classes[min(2, previous)].decode(dec)
            rank = previous
            if rank == 4:
                jump = continuation.decode(dec) if 4 <= cursor < left else 2
                rank = cursor + jump if jump < 2 else 4 + dec.dec_uniform(left - 4)
            cursor = rank if rank >= 4 else max(cursor - 1, 0)
        item = remaining.pop(rank)
        out.append(n - item - 1 if reverse else item)
    return out


def clip(x, limit=32767):
    return max(-limit, min(limit, x))


def trunc(x, divisor):
    return x // divisor if x >= 0 else -((-x) // divisor)


def series(dec, n, predictors=(), trace=None):
    """Optional Pack predictors are precomputed sequences in declaration order."""
    if not n:
        return []
    model = IntModel()
    mode = dec.dec_uniform(6)
    stride = model.decode(dec) if mode == 3 else 0
    linear = predictors[dec.dec_uniform(len(predictors))] if mode == 4 and predictors else [0] * n
    residual = model.decode(dec)
    interval = n > 1 and dec.dec_bit(24000)
    if interval:
        low = model.decode(dec)
        width = dec.dec_uniform(16)
        if width == 15:
            width = min(65535, max(0, model.decode(dec)))
        quantum = max(1, model.decode(dec)) if width and dec.dec_bit(60000) else 1
        shift = max(0, width.bit_length() - 4)
        group = AdaptiveModel(1 + (width >> shift), 2)
    else:
        magnitudes = [AdaptiveModel(16) for _ in range(7)]
        signs = [BitModel(4, 4) for _ in range(7)]
        lengths = AdaptiveModel(64)
    if trace is not None:
        trace["mode"] = mode
        if interval:
            trace["interval"] = [low, quantum, width]
    previous = energy = delta = 0
    d = [0] * 6
    banks = [[0] * 6, [0] * 6]
    values = [signed((linear[0] if mode == 4 else 0) + residual)]
    ema = signed(values[0] << 8)
    for i in range(1, n):
        last = values[-1]
        weights = banks[int(energy > 768)]
        correction = (2048 + sum(w * x for w, x in zip(weights, d))) >> 12
        predicted = signed((values[0], last, last + delta + correction, last + stride, linear[i], signed(ema + 128) >> 8)[mode])
        if interval:
            base = group.decode(dec) << shift
            offset = dec.dec_uniform(min(1 << shift, 1 + width - base))
            residual = signed(low + quantum * (base + offset))
        else:
            motion = signed(predicted - last)
            ctx = (1 + min(abs(motion), 63) + min(abs(previous), 63)).bit_length() - 1
            mag = magnitudes[ctx].decode(dec)
            if mag == 15:
                bits = lengths.decode(dec)
                mag = 1
                for _ in range(bits):
                    mag = mag * 2 + dec.dec_bit(32768)
                mag += 14
            negative = mag and signs[ctx].decode(dec) != (motion < 0)
            residual = signed(-mag if negative else mag)
        previous = residual
        value = signed(predicted + residual)
        values.append(value)
        if mode == 2:
            delta = signed(value - last)
            err = clip(residual)
            norm = 32 + sum(x * x for x in d)
            for j in range(6):
                weights[j] = clip(weights[j] + trunc(128 * err * d[j], norm), 8192)
            energy += (256 * abs(err) - energy) >> 2
            d = [clip(delta), *d[:5]]
        elif mode == 5:
            ema = signed(ema + (signed((value << 8) - ema) >> 2))
    if trace is not None and mode == 2:
        trace["banks"] = banks
        trace["energy"] = energy
    return values


def seeded(p0):
    zero = max(1, min(31, (p0 * 32 + 32768) // 65536))
    return BitModel(zero, 32 - zero)


class Calendar:
    def __init__(self):
        self.axis = []
        self.offsets = []
        self.last = ("", 0)
        self.same = seeded(4000)
        self.recent = seeded(16000)
        self.fine = seeded(60000)
        self.kind = AdaptiveModel([4, 8, 1, 4])
        self.width = AdaptiveModel([2, 2, 8, 2, 2, 4, 1, 1, 2, 1, 1, 1, 1, 1, 1, 1])
        self.excess = IntModel()
        self.zero = seeded(32768)

    def offset(self, dec):
        if self.same.decode(dec):
            return self.last
        if len(self.offsets) > 1 and self.recent.decode(dec):
            self.last = self.offsets.pop(1 + dec.dec_uniform(len(self.offsets) - 1))
        else:
            kind = self.kind.decode(dec)
            if kind < 3:
                self.last = (["", "Z", "-00:00"][kind], 0)
            else:
                m = dec.dec_uniform(2879) - 1439 if self.fine.decode(dec) else 15 * (dec.dec_uniform(193) - 96)
                sign = "-" if m < 0 else "+"
                self.last = (f"{sign}{abs(m) // 60:02}:{abs(m) % 60:02}", m)
        self.offsets = [self.last] + self.offsets[:15]
        return self.last

    def fraction(self, dec):
        width = 1 + self.width.decode(dec)
        if width == 16:
            width += self.excess.decode(dec)
        if self.zero.decode(dec):
            return "." + "0" * width
        result = "."
        while width:
            size = min(width, 9)
            result += f"{dec.dec_uniform(10 ** size):0{size}d}"
            width -= size
        return result

    def timestamps(self, dec, n):
        secs = dec.dec_bit(16000)
        minutes = not secs or dec.dec_bit(8000)
        unit = 60 if minutes else 1
        offsets = [self.offset(dec)] * n if dec.dec_bit(8000) else [self.offset(dec) for _ in range(n)]
        if self.axis and dec.dec_bit(56000):
            ranks = range(n) if len(self.axis) == n and dec.dec_bit(32768) else series(dec, n)
            instants = [self.axis[i] for i in ranks]
        else:
            instants = [v * unit for v in series(dec, n)]
            axis = set(self.axis)
            for t in instants:
                if len(axis) == 4096:
                    break
                axis.add(t)
            self.axis = sorted(axis)
        fractions = [""] * n
        if not minutes and dec.dec_bit(32768):
            if dec.dec_bit(16000):
                width = 1 + dec.dec_uniform(9)
                repeated = dec.dec_bit(32768)
                for i in range(n):
                    fractions[i] = fractions[0] if repeated and i else f".{dec.dec_uniform(10 ** width):0{width}d}"
            else:
                present = BitModel()
                fractions = [self.fraction(dec) if present.decode(dec) else "" for _ in range(n)]
        out = []
        for t, (tz, offset), frac in zip(instants, offsets, fractions):
            day, local = divmod(t + offset * 60, 86400)
            s = f"{date(1970, 1, 1) + timedelta(days=day)}T{local // 3600:02}:{local // 60 % 60:02}"
            if secs:
                s += f":{local % 60:02}" + frac
            out.append(s + tz)
        return out


def main():
    rows = json.loads(Path(__file__).with_name("sequence-vectors.json").read_text())
    for row in rows:
        dec = RangeDecoder(bytes.fromhex(row["hex"]))
        expected = row["values"]
        if row["kind"] == "series":
            predictors = [[2 * x for x in row["sibling"]]] if "sibling" in row else []
            state = {}
            actual = series(dec, len(expected), predictors, state)
            if state != row["state"]:
                raise ValueError(f"state mismatch {row['name']}: {state}")
        elif row["kind"] == "order":
            actual = permutation(dec, len(expected))
        elif row["kind"] == "timestamps":
            calendar = Calendar()
            actual = [calendar.timestamps(dec, len(column)) for column in expected]
        else:
            raise ValueError(row["kind"])
        if actual != expected:
            raise ValueError(f"failed {row['name']}: {actual}")
        check_flush(dec)
    print(f"{len(rows)} sequence fixtures passed")


if __name__ == "__main__":
    main()
