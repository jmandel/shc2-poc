# Read one card without running the reference codec

These synthetic cards use the released Base. The [card vectors](card.json) give full bytes, expected contents and arithmetic checkpoints. The [transport vectors](transport.json) wrap those bytes for QR and link readers. The [authentication vectors](auth.json) give the exact signature input or salted digest. All keys here are disposable test keys. No issuer or clinical claim follows from a successful test.

## Start with 55 bytes

Find `unsigned-base-patient-observation` in [card.json](card.json). The same card appears as `qr-bare-base` in [transport.json](transport.json). Decode the seven-byte groups and the six-byte tail with [transport §1](../transport.md#1-qr-digit-coding-7-bytes--17-decimal-digits).

| Card offsets, inclusive | Hex | Meaning |
| --- | --- | --- |
| 0 | `02` | Registered FHIR codec |
| 1–3 | `53 48 32` | ASCII SH2 |
| 4–5 | `04 00` | Implicit Base from the pinned codec |
| 6–52 | `ad 1e 9a df … a9 6f 83 00` | One 47-byte range stream, including final flush |
| 53–54 | `77 9b` | First two SHA-256 bytes over offsets 0–52 |

Check the final two bytes **before** dispatch. Start the range reader at offset 6, with `code = 0xad1e9adf`. The first four bits mean envelope present, no link, no extra envelope members, no entry extras. The Bundle route follows. The two entries use `resource:0` and `resource:1`. Decode a Patient cohort and then an Observation cohort. The subject reference folds to entry zero. Both cohorts are singletons. Order 1 retains their positions.

After restoring entry order and addresses, derive the two top-level resource IDs `"0"` and `"1"` directly from the `fullUrl` suffixes. These IDs consume no stream bits. Reject a second encoded ID on a local entry, even if equal. A local address can survive thinning, so use its decimal suffix even when it differs from the entry position.

The vector's `trace.pass1.position` is 23, the number of range bytes the **decoder has read**, including lookahead. Compare the unsigned 32-bit interval registers `low` and `range` at that point. Continue on the same stream. The four text slots become “Méndez”, “Julian”, “Outdoor activity” and “Walking”. At `trace.flush`, position must be 47 and `code == low == 0xa96f8300`. There are no unread bytes. The [wire procedure](../fhir-codec/SPEC.md) defines these steps. Other conforming encoders may choose different routes.

| Additional Base fixture | Bytes including check | What changes |
| --- | ---: | --- |
| `unsigned-base-open-extension` | 71 | An extra URI and a decimal. Compare `expectedJson` as JSON with number tokens intact, including `1.2500`. |
| `unsigned-base-hybrid-loinc` | 125 | A Health Link and two resources. LOINC ordinal 71187 in this Base supplies the exact display for 72166-2. |
| `unsigned-base-link-only` | 156 | No Bundle. Pass 1 reserves one raw slot. Its pool is 183 CBOR bytes decoded with the warmed text model. |

## Check authentication separately

The 185-byte `signed-es384-inline-qr` puts 130 bytes in front of the original 53-byte body and recomputes the check. Verify the 96-byte signature over `expectedSigningInputHex` (95 bytes) with the supplied test key for `issuer.example.org`. The signature input excludes the outer sentinel, signature length, signature and card check. A second ES384 fixture uses a key hint and an opaque hash-addressed codec. The verifier can authenticate those bytes without running the unknown module.

For `signed-ml-dsa-65-bound-iss-kid`, compare `previewInnerBodyHex` to the unsigned link-only card without its check. Check the binding to that exact body as well as the signature. The 3,431-byte card models a linked response. The URL is never opened during the test. Both algorithms' signatures were generated independently with Python cryptography. The issuer, JWKS and preview are test inputs supplied out of band.

The 194-byte hash-listed case checks only the domain-separated hash. A reader without trusted signed list evidence cannot confirm membership. [Authentication policy](../auth.md) and [privacy trade-offs](../../docs/security.md) apply separately.

## Reproduce

After building the [pinned Packs](../../README.md), run from the repository root. The full Python replay was tested with Python 3.14.10, Brotli 1.2.1 and cryptography 50.0.2 with ML-DSA support. A `brotli` executable also works in place of the Python Brotli module.

```sh
python3 -B spec/fhir-codec/test_reader.py -v
bun run docs:check
python3 -B spec/fhir-codec/check_vectors.py --wasm
```

The first command reads local objects and runs **without Bun, Rust or WASM**. For the standard documentation gate, the Python test runs with `--without-crypto` and JavaScript and WASM verify the signatures. That gate also re-encodes the four traced Base examples byte for byte. Use the last command to replay the separate [miniature and production vectors](../fhir-codec/VECTORS.md).

Try a file directly with the [Python reader](../fhir-codec/reader.py). This command uses the repository pin for the local experiment. A deployed reader needs its own trusted installation.

```sh
mkdir -p .scratch
python3 -c 'import json,pathlib; v=next(x for x in json.load(open("spec/vectors/card.json"))["vectors"] if x["name"]=="unsigned-base-open-extension"); pathlib.Path(".scratch/extension.bin").write_bytes(bytes.fromhex(v["cardHex"]))'
base=$(python3 -c 'import json; print(json.load(open("registry.json"))["merkle"]["a0Baseline"])')
python3 -B spec/fhir-codec/reader.py .scratch/extension.bin --objects web/generated/packs/objects --base "$base"
```

## What the tests establish

Of 30 cases, 16 require refusal, 3 have opaque module bodies and 11 decode through Base or raw, counting the same inner bodies in different wrappers. The five malformed SH2 cases have **correct outer checks** so the decoder must inspect the payload. Two found a real discrepancy. Appending a zero or changing the last flush bit used to pass the reference decoder. Both readers now refuse both. Earlier vectors used four obsolete codec-2 payloads. Running the decoder for every declared FHIR example exposed that mismatch. The real text model also exposed an order-2 and order-3 delta-key bug in the Python reader that miniature models had missed.

[BaseReader](../fhir-codec/base_reader.py) is a second, partial implementation of the written wire procedure. It uses the independent Python range, CBOR, integer and PPM primitives, reads and digest-checks the Base object set and also decodes the published temperature fixture with `36.800` intact. The exercise covers distinct singleton schema types, selected scalar, date, reference, URI, vocabulary and literal paths, and a raw root. It does not establish independent decoding for repeated resource cohorts, arbitrary order restoration, all extensions or date forms, Pack views, tables, predictions or the nine specialty workloads. The Python tools are fixture readers with narrower limits. They omit production trust management, online evidence, Health Link retrieval and full resource-limit enforcement. Use them with local test material.
