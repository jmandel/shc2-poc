"""Independent reader for the indexed residual fixture, including both passes."""
from pathlib import Path

from check_vectors import BitModel, RangeDecoder, check_flush, decode_canonical_cbor
from sequence_models import IntModel
from text_model import EOS, TextReader


def read_columns(dec, count, slots):
    assert dec.dec_bit(48000)
    dense = dec.dec_bit(32768)
    indices = list(range(count)) if dense else [dec.dec_uniform(slots) for _ in range(count)]
    im = IntModel()
    repeats = BitModel(23, 9)
    strings, raw = [], []

    def literal():
        if strings:
            assert repeats.decode(dec) == 0
        assert dec.dec_bit(64000) == 0
        i = len(strings)
        strings.append(None)
        return lambda: strings[i]

    def item():
        i = len(raw)
        raw.append(None)
        return lambda: raw[i]

    # Deferred cells keep Pass 1 independent of literal values and key spelling.
    def column(depth=0):
        mode = dec.dec_uniform(5)
        if mode == 0:
            assert dec.dec_uniform(5) == 4
            return [item()] * count
        if mode in (1, 2):
            width = im.decode(dec)
            assert 0 <= width <= 256 and depth < 16
            if mode == 1:
                fields = [(literal(), column(depth+1)) for _ in range(width)]
                return [lambda i=i: {k(): col[i]() for k, col in fields} for i in range(count)]
            cells = [column(depth+1) for _ in range(width)]
            return [lambda i=i: [c[i]() for c in cells] for i in range(count)]
        if mode == 3:
            assert dec.dec_bit(32768) == dec.dec_bit(48000) == 0
            return [literal() for _ in indices]
        return [item() for _ in indices]

    rows = column()
    reader = TextReader({(): [0]*257}, BitModel)
    reader.warm("http://hl7.org/fhir/")
    for i in range(len(strings)):
        reader.reset()
        value = bytearray()
        while (symbol := reader.symbol(dec)) != EOS:
            value.append(symbol)
            assert len(value) <= 256
        strings[i] = value.decode()
    n = IntModel().decode(dec)
    assert 0 < n < 4096
    reader.reset()
    values = decode_canonical_cbor(bytes(reader.symbol(dec) for _ in range(n)))
    assert len(values) == len(raw)
    raw[:] = values
    check_flush(dec)
    return [(i, row()) for i, row in zip(indices, rows)]


def main():
    wire = bytes.fromhex(Path(__file__).with_name("columns.hex").read_text())
    assert read_columns(RangeDecoder(wire), 8, 16) == [
        (2*i, {"new": [{"code": "local-"+chr(97+i),
                        "common": {"reference": "resource:18446744073709551615"},
                        "measure": ("number", f"0.{i}00")}]})
        for i in range(8)
    ]
    print("Nested residuals, sparse indices and exact decimals verified.")


if __name__ == "__main__":
    main()
