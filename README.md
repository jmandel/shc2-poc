# shc2-poc

SMART Health Cards Lab (`lab.smarthealth.cards`): experimental workbench for universal multi-version FHIR Bundles, `1A` SMART Health Links, post-quantum `ML-DSA-65` auth, and ultra-dense clinical domain records in a single QR code.

A QR code carries a few dozen to a couple of thousand bytes in a compact encoding. A small zero-import WebAssembly module, the codec, turns those bytes into a standard FHIR Bundle (or a `CODEC-ABI v0.2` `1A` envelope with an optional embedded SHLink) on the receiving device:

- **Codec #1 (`0x01`, `fhir-generic`)** — Universal, FHIR-version-agnostic (R4/R4B/R5/R6) baseline codec using Zstd + a trained 112 KiB multi-version FHIR dictionary (`fhir112k.dict`), default deep `resource:#` reference rewriting (`preserveIds: true` opt-out), and native `1A` embedded SHLink support.
- **Codec #2 (`0x02`, `cycle-log`)** — Constrained canonical domain codec for menstrual-cycle and longitudinal personal health tracking spanning up to 10,000 days, bounded naturally by QR capacity, from a compact JSON input model of readable built-in keywords, uniform `{ date, ... }[]` arrays, standard FHIR R4 `CodeableConcept` escapes, and FHIR `dateTime`.
- **7 SHA-256 Extension Codecs (`0x00 || sha256(wasm)`)** — Content-addressed domain codecs (`ecg-strip`, `cgm-agp`, `ips-full`, `ips-summary`, `dental-chart`, `pgx-cpic`, `vision-rx`).

Live at https://lab.smarthealth.cards/

This is an experiment. Nothing here is a standard. Baseline cards are unsigned (optional outer `0x80 0x00` envelopes and `1A` SHLinks demonstrate live FIPS 204 `ML-DSA-65` verification with a demo-only keypair), and all sample data is synthetic.

## Start here

- `DESIGN.md` — the idea, the three layers, measurements, open questions
- `CODEC-ABI.md` — what a codec is and what a host does with it
- `SIGNING.md` — post-quantum `ML-DSA-65` signing (Modes D, E, F) and self-hosted `application/shc2` SMART Health Links (Direct `U`-flag + Manifest)
- `demo.ts` — end to end for each sample: encode, draw the QR, scan it with `zbarimg`, decode, compare (`bun demo.ts`)

## Layout

- `crates/` — shared `#![no_std]` Rust kits: `shc2-codec-kit` (bit I/O, JSON emitter, `1A` SHLink packing, unified `strpool` + deterministic preset-dict RFC 1951 DEFLATE/inflate) and `shc2-termpack` (`TPK1` 732k-concept terminology pack)
- `src/` — digits transport, card framing, composable post-quantum auth envelopes, codec host, registry loader, QR encoder, module scanner
- `registry.json` — the experimental codec registry (`0x01 = fhir-generic`, `0x02 = cycle-log`)
- `codecs/fhir-generic/` — Codec #1: multi-version FHIR Zstd + 112 KiB dictionary + `1A` SHLink codec, `prepare.ts`, `encode.ts`, showcase examples, Rust source, built WASM
- `codecs/cycle-log/` — Codec #2: input model, FHIR mapping, synthetic sample records, wire format, Rust source, built modules
- `verify/` — policy-pinned FIPS 204 `ML-DSA-65` verifier WASM (`VERIFY-ABI v0.1`) and browser demo signer WASM
- `viewer/` — renders a decoded Bundle for a clinician and opens scanned cards
- `compose/` — interactive Card Composer for Codec #1, deep `resource:#` toggling, `1A` SHLinks, and live browser `ML-DSA-65` signing
- `lab/` — change what a tracking record contains and see the card and QR change
- `explain/` — where every bit of one card goes
- `scan-test/` — QR codes of increasing size, for finding out what a phone can scan
- `site/` — builds the static site from the above
- `research/` — scanner behaviour and prior art

## Requirements

Bun 1.4 or later. `zbarimg` for the demo and some tests. A Rust toolchain with the `wasm32-unknown-unknown` target only to rebuild the codec; built modules are committed.

```sh
bun demo.ts                         # end-to-end check
bun site/build.ts                   # build the site into site/dist
cd codecs/cycle-log && bun test    # model, mapping and codec tests
```

MIT licence. The site's look is adapted from the SMART Health Check-in design system (smart-health-checkin.org), used under the Apache License 2.0; the fonts in `site/fonts/` are under the SIL Open Font License, with their licence texts beside them.
