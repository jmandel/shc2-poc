# shc2-poc

Proof of concept for the QR form of SMART Health Cards vNext: menstrual-cycle and personal health tracking (days, months, or years) in a single QR code.

A QR code carries a few dozen to a couple of thousand bytes in a compact, purpose-built encoding. A small WebAssembly module, the codec, turns those bytes into an ordinary FHIR Bundle on the receiving device. The first codec (`cycle-log`) carries menstrual-cycle and health tracking spanning up to 10,000 days, bounded naturally by QR capacity, from a compact JSON input model of readable built-in keywords, uniform `{ date, ... }[]` arrays, standard FHIR R4 `CodeableConcept` escapes, and FHIR `dateTime`.

Live at https://joshuamandel.com/shc2-poc/

This is an experiment. Nothing here is a standard. Cards are unsigned, and all sample data is synthetic.

## Start here

- `DESIGN.md` — the idea, the three layers, measurements, open questions
- `CODEC-ABI.md` — what a codec is and what a host does with it
- `demo.ts` — end to end for each sample: encode, draw the QR, scan it with `zbarimg`, decode, compare (`bun demo.ts`)

## Layout

- `src/` — digits transport, card framing, codec host, registry loader, QR encoder, module scanner
- `registry.json` — the experimental codec registry
- `codecs/cycle-log/` — the codec: input model, FHIR mapping, synthetic sample records, wire format, Rust source, built modules
- `viewer/` — renders a decoded Bundle for a clinician and opens scanned cards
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
