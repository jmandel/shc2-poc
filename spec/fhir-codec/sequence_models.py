"""Integer and adaptive symbol readers for the independent SH2 checks, SPEC §5.3."""

from __future__ import annotations


def signed(value: int) -> int:
    """Reduce a Python integer to signed i64 using two's complement."""
    return ((value + (1 << 63)) % (1 << 64)) - (1 << 63)


class AdaptiveModel:
    def __init__(self, weights: list[int] | int, step: int = 8):
        size = weights if isinstance(weights, int) else len(weights)
        self.size = max(size, 1)
        self.step = step
        if self.size > 32768:
            return
        self.freqs = [1] * self.size if isinstance(weights, int) else [max(1, x) for x in weights] or [1]
        while sum(self.freqs) > 32768:
            self._rescale()

    def _rescale(self):
        self.freqs = [(x + 1) // 2 for x in self.freqs]

    def decode(self, dec) -> int:
        if self.size == 1:
            return 0
        if self.size > 32768:
            return dec.dec_uniform(self.size)
        total = sum(self.freqs)
        target = dec.dec_freq(total)
        base = 0
        for i, count in enumerate(self.freqs):
            if base + count > target:
                dec.consume_freq(base, count, total)
                self.freqs[i] += self.step
                if total + self.step >= 65000:
                    self._rescale()
                return i
            base += count
        raise ValueError("invalid adaptive symbol")


class IntModel:
    def __init__(self):
        from check_vectors import BitModel

        self.nonzero = [BitModel() for _ in range(4)]
        self.negative = [BitModel() for _ in range(4)]
        self.length = AdaptiveModel(65)
        self.first = [BitModel() for _ in range(64)]
        self.second = [BitModel() for _ in range(128)]

    def decode(self, dec, context: int = 0) -> int:
        ctx = context & 3
        if not self.nonzero[ctx].decode(dec):
            return 0
        negative = self.negative[ctx].decode(dec)
        n = self.length.decode(dec)
        magnitude = int(n > 0)
        if n >= 2:
            first = self.first[min(n, 63)].decode(dec)
            magnitude = 2 * magnitude + first
            if n >= 3:
                magnitude = 2 * magnitude + self.second[2 * min(n, 63) + first].decode(dec)
                for _ in range(n - 3):
                    magnitude = 2 * magnitude + dec.dec_bit(32768)
        value = magnitude + 1
        return signed(-value if negative else value)
