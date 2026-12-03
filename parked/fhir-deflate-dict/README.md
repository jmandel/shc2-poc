# fhir-deflate-dict

`fhir-deflate` with a preset dictionary: the DEFLATE window starts pre-filled with `dict.bin`
(2,754 bytes), as zlib's `inflateSetDictionary` does for raw streams, so the stream can refer back
to boilerplate it never transmitted.

```
payload = 0x01 || DEFLATE(minified Bundle JSON, preset dictionary = dict.bin)
```

Same decoder rules, limits and canonical-encoding answer as `../fhir-deflate/README.md`, with
distances allowed to reach back through the dictionary (up to output-so-far + 2,754). A plain
`fhir-deflate` payload also decodes here, to the same Bundle; the reverse is not true.

Encoders: `../fhir-deflate/deflate.ts` with `{ dict }`, or zlib
`compressobj(level=9, wbits=-15, zdict=dict.bin)`. The platform `CompressionStream` cannot take a
dictionary.

## How dict.bin was built

`bun build-dict.ts 4096` (method in the file header), from the training files only:
`example-00-a-fhirBundle.json` (COVID immunization card) and `IPS_IG-bundle-01.json` (IPS document).
Held out: `example-03-a`, `example-vnext-a` (= reference-implementation `examples/bundle.json`),
`example-02-a`, `CARIN_INS_CD-bundle-01`. The builder splits each Bundle into samples (its head
plus one per entry), takes runs of 1–32 JSON tokens as candidates, drops runs containing
instance-shaped strings (UUIDs, dates, long non-URL strings) and strings that do not recur in at
least two samples, scores by per-document-normalised sample frequency × (bytes − 3), selects
greedily on marginal gain over 8-byte substrings already covered, and puts the highest-gain
fragments last. Under a 4,096-byte budget the candidate pool ran out at 2,754 bytes.

Independence caveat: example-03-a and example-vnext-a come from the same template as example-00-a,
and example-02-a is the Health Cards rendering of an IPS example related to IPS_IG-bundle-01, so
only the CARIN insurance card is out of distribution — and it gains least (−9%).

## Files

- `dict.bin` — the dictionary; `dict.h` — generated from it by `build.sh`.
- `build.sh` — builds `fhir-deflate-dict.wasm` from `../fhir-deflate/codec.c`, plus the test-only
  `inflate-raw-dict.wasm`.
- `build-dict.ts` — the dictionary builder; `report.ts` — size and QR-version table.
- `codec.test.ts` — `bun test`.
