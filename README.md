# shc2-poc

Proof of concept for the QR form of SMART Health Cards vNext: dense, self-contained health data in a single QR code.

A QR code carries a few dozen to a few hundred bytes in a compact, purpose-built encoding. A small WebAssembly module, the codec, turns those bytes into an ordinary FHIR Bundle on the receiving device. The first target is a year of menstrual-cycle tracking.

This is an experiment. Nothing here is a standard, and identifiers under `shc2-poc.smarthealth.cards` and the `shc2:/` prefix are provisional.

## Start here

- `DESIGN.md` — the idea, the measurements so far, and the open choices
- `CODEC-ABI.md` — what a codec is and what a host does with it
- `demo.ts` — end to end: encode, draw the QR, scan it with `zbarimg`, decode (`bun demo.ts`)

## Layout

- `src/` — digits transport (`transport.ts`), card framing (`card.ts`), codec host (`host.ts`), registry loader, QR encoder
- `registry.json` — the experimental codec registry
- `codecs/menstrual-history/` — the first codec (C), a simpler model
- `codecs/cycle-year/` — the main codec: input model, FHIR mapping, synthetic personas, Rust source
- `viewer/` — renders a decoded Bundle for a clinician
- `research/` — scanner behaviour and prior art
- `parked/` — sketches set aside: verification of dense cards, general-purpose compression codecs

## Requirements

Bun 1.4 or later. `zbarimg` for the demo and some tests. A Rust toolchain with the `wasm32-unknown-unknown` target, or clang with `wasm-ld`, only to rebuild codec modules; built modules are committed.

All sample data is synthetic.
