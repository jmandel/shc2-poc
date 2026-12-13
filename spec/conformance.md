# Which rules apply to my reader?

Standing: Guide

Implement the [card](card.md) and [transport](transport.md) rules first. Then select the interfaces you support. The tables below link to checks for this proposed revision. They are a test map, with no new wire requirements.

## What has to agree

**Wire rules.** The issuer and reader must agree on the exact bytes used for framing, checks, signatures and bindings. For the FHIR codec they also need the same Base and the exact selected manifest and children. The [FHIR specification](fhir-codec/SPEC.md) defines the decoding procedures. Some specialized branches still refer to named routines in the same revision of the Rust source. A reader written in another language can implement the wire procedure directly. The [WASM ABI](codec-abi.md) applies when running a WASM engine.

**Local choices.** A reader selects installed Packs, trusted keys, accepted algorithms, permitted network access and host limits. Record those choices with a test run. Missing evidence can leave authentication unresolved even when the record decodes. A [clinical definition](../cards/README.md) has a separate version and test set. Either open or strict conformance can be checked without a declared profile. When testing [recognition](../docs/recognition.md), record the content signals, clinical outcome and selected view separately. Exercise an unrelated declaration and a partial record. Check that switching views retains the same Bundle result and opening a linked Bundle runs its own checks.

**Guidance and experiments.** The [Pack authoring guide](fhir-codec/EXTENDING.md), [build instructions](codec-kit.md) and [measured capacity](../docs/card-qr-results.md) explain choices for this lab. QR targets, named preparation recipes, encoder search strategies and example catalog names impose no decoding requirements. A publisher can change a prediction by publishing a new Pack digest. Changing the interpretation of existing wire bytes is a protocol change.

## Trace a card through the tests

| Rule and point of failure | Executable evidence |
| --- | --- |
| Decode fixed-width decimal blocks or canonical link text. Refuse impossible lengths, out-of-range values and invalid trailing bits. | [Transport vectors](vectors/transport.json), [viewer input tests](../web/test/viewer/card.test.ts), [link tests](../src/shl.test.ts) |
| Check the two damage bytes and parse the optional wrapper and one codec reference. Refuse malformed lengths and reserved structural tags. | [Framing tests](../src/card.test.ts), [wire cases](vectors/card.json) |
| Verify only the evidence supplied. Check issuer keys, algorithm policy, time, list membership and revocation. For a bound record also compare the scanned body digest. | [Signature and list tests](../src/auth.test.ts), [snapshot and delta tests](../src/evidence.test.ts), [authentication vectors](vectors/auth.json), [browser network checks](../tools/site-qa/evidence.ts) |
| Resolve a Health Link separately. Check HTTPS, expiry, content type, decryption and inflate limits before interpreting a file. | [Resolution tests](../src/shl.test.ts), [linked records in Viewer](../web/test/viewer/renderers.test.ts) |
| Preserve arbitrary bytes for raw. Apply its JSON convention only when applicable. | [Raw vectors](../codecs/raw/vectors/passthrough.json), [built-in host tests](../src/host.test.ts) |
| Pin the release, decoder and Base. Reject an unknown frame or corrupt dependency. Keep earlier installations usable across an update failure. | [Offline transition tests](../src/pack-catalog.test.ts), [object and worker tests](../src/merkle-store.test.ts), [store audit](../tools/check-packs.ts) |
| Distinguish an authenticated body from a clinical match. Test strict, open, missing required facts, optional profile hints and a bare link. | [Shape tests](../src/card-shape.test.ts), [compact IPS review](../tools/cards/compact-ips.test.ts), [local checks](../src/clinical.test.ts), [author workflow](../tools/cards/example/README.md) |

## Isolate a codec disagreement

Start with [the 55-byte example](vectors/README.md). Compare the decoded transport bytes before inspecting any JSON. Then compare the manifest reference, first four range bytes, structural trace, literal pool and final registers in that order. A presentation difference alone cannot diagnose the wire error.

| SH2 rule | How to check |
| --- | --- |
| §§2–3. Verify the whole object envelope, decode canonical CBOR where specified and resolve the ordered pieces. Accumulate the order-2 and order-3 text model keys independently. | [Rust conformance tests](../crates/shc2-merkle/tests/conformance.rs) cover CBOR, vocabularies, manifest stacking and tampering. [Python text model](fhir-codec/text_model.py) reads the released prior. |
| §§4–5. Start fresh for each card. Use pre-symbol counts, update the interval, renormalize with 32-bit wrapping, then adapt. After the last symbol, consume exactly the stream with code equal to low. | Compare the [arithmetic checkpoints](vectors/card.json) with [the Python reader](fhir-codec/base_reader.py). The [range tests](../crates/shc2-merkle/src/range.rs) cover exact flush. Invalid final bytes are tested with a recomputed outer check. |
| §§3.8, 4, 5.4. Warm the model in order. Terminate each text string with EOS. Reject EOS inside counted raw data. | [PPM tests](../crates/shc2-merkle/src/text_ppm.rs) check truncation, context reset and static blending. The [link-only fixture](vectors/README.md) uses a raw root. |
| §§4.3–4.5, 6. Restore references, entry order and numeric spelling. Refuse excess expansion, invalid indices or counts and truncation. | [Engine tests](../crates/shc2-merkle/src/engine.rs) include expansion, depth, frame rejection and order. [Randomized cases](../crates/shc2-merkle/src/proptests.rs) cover exact values, Pack examples and malformed input. |
| Host isolation. Verify the module pin, audit the exact binary and discard a trapped instance. | [Audit tests](../src/wasm-audit.test.ts), [release check](../tools/docs-check.ts), [recovery tests](../src/merkle-wasm-recovery.test.ts). The [host limits](codec-abi.md#7-host-policy-resource-limits) include unresolved deployment work. |

## Reproduce and state coverage

Follow [the build and test sequence](../CONTRIBUTING.md) with generated Packs present. Run [the independent checks](vectors/README.md#reproduce) including the optional Python cryptography dependency for signature verification. Record module and catalog digests, the selected Packs and any unavailable checks. Re-encoding a known fixture with the pinned encoder checks for a regression. Other encoders may choose different signaled routes and still preserve the selected data.

The independently decoded examples cover Base, singleton resources, a hybrid and a link-only card. Specialist Pack views and repeated cohorts still need independent coverage. Matching reference round trips cannot settle those interoperability questions. A green result also leaves reader trust governance, real-device scan reliability and clinical fitness for a specific purpose to separate evaluation.
