# SMART Health Cards vNext, QR form: dense cards with codecs

Status: experiment, 2026-12-03. Unsigned only. Independent of the Health Cards vNext draft and of its open decisions. A working prototype is in this folder: `bun demo.ts`.

## The idea

A QR code carries a few dozen bytes in a compact, purpose-built encoding. A small WebAssembly module, the codec, turns those bytes into an ordinary FHIR Bundle. Whoever scans the code gets FHIR; whoever prints it needs very little space.

```
shc2:/00282727709820686...        text in the QR: a prefix and decimal digits
        │  digits → bytes (17 digits per 7 bytes)
        ▼
[ codec id ][ codec input ]       1 byte + 44 bytes for a year of menstrual history
        │  look the codec up; run it in a sandbox
        ▼
FHIR Bundle                       103 entries, 34 KB of JSON
```

There are three parts, and each is small.

## 1. Bytes in the QR: decimal digits

QR numeric mode stores three digits in ten bits, which wastes 0.3% of the symbol. A digit string is also plain text that every scanner, camera app and URI handler passes through unchanged. Raw binary is not: the web scanning API and camera apps never return bytes, and scanning libraries guess a character set.

Each 7 bytes become one 17-digit number (10^17 is just above 2^56). This needs only 64-bit arithmetic and keeps leading zero bytes.

| Way of writing bytes into a QR | Payload at Version 22-L | At 22-M |
|---|---|---|
| Health Cards 1.x: base64url, two digits per character | 895 bytes | 693 |
| base45, alphanumeric mode (EU COVID certificate) | 965 | 748 |
| **7 bytes → 17 digits (this design)** | **983** | **762** |
| one big decimal integer (India's Aadhaar QR) | 991 | 768 |
| raw bytes in byte mode | 997 | 773 |

## 2. The card: a codec reference, then the codec's input

Nothing else: no version byte, no envelope.

- A registered codec is named by its id, written as a variable-length integer: ids 1 to 127 take one byte, ids up to 16,383 take two, and so on without limit. The registry is not capped at 256 entries; only the first 127 get the one-byte form.
- An unregistered codec is named by a zero byte and the 32-byte SHA-256 of its module. Anyone can do this without asking.
- A registry id always names the same module bytes. A changed codec gets a new id.

## 3. The codec: bytes in, Bundle out

A codec is a WebAssembly module with no imports. It cannot reach the network, the clock, storage or the host; it can only compute.

The registry holds only constrained codecs. Each publishes a small input model that developers write against, has exactly one encoding per dataset, and defines the Bundle it emits. General-purpose compression of arbitrary Bundles was built and measured, then set aside; data with no codec goes in a SMART Health Link.

- Three exports: its memory, an allocator, and `decode`, which returns a status (OK, MALFORMED, UNSUPPORTED, LIMIT) and either the Bundle or a short message.
- Fixed budgets: module up to 256 KiB, input up to 4,096 bytes, output up to 4 MiB, memory up to 16 MiB, 100 million instructions.
- No floating point, so the same bytes give the same Bundle on every engine.
- One encoding per dataset, so equal data means equal QR codes.
- Output is a minified Bundle whose first entry is the subject, an empty Patient unless the format carries identity. A receiving app that knows whose card it is can fill that in.

The full interface is in `CODEC-ABI.md`.

## What the prototype shows

One synthetic year of menstrual history: bleeding days with flow, spotting, eight symptoms with severity, and spans where nothing was logged.

| Sample year | As a FHIR Bundle | Dense card | QR at level L / M / Q | Same Bundle with DEFLATE | QR at level L / M / Q |
|---|---|---|---|---|---|
| regular cycles | 103 entries, 34,373 bytes | 45 bytes | 4 / 4 / 5 | 1,360 bytes | 27 / 31 / 37 |
| irregular, with spotting | 105 entries, 35,342 | 57 | 4 / 5 / 6 | 1,383 | 27 / 31 / 37 |
| long gap in tracking | 69 entries, 22,787 | 45 | 4 / 4 / 5 | 1,083 | 24 / 27 / 32 |
| every symptom tracked | 292 entries, 95,942 | 135 | 7 / 8 / 10 | 2,977 | fits no QR |

Numbers under "QR" are QR versions; Version 4 is 33 modules a side, and Health Cards 1.x treats Version 22 as the practical ceiling. Each row was encoded, drawn, scanned back with `zbarimg`, and decoded by the WebAssembly module, and the result matched a Bundle built independently, byte for byte. The codec is about 6 KB and decodes in under a millisecond. It was fuzzed with 32,000 inputs without a trap.

The custom format is 22 to 35 times smaller than DEFLATE on the same Bundle. It gets there by predicting each period from the previous cycle and each day's flow from the same day of the previous period, and coding only the differences.

## The cycle-year codec, measured

The second codec is purpose-built for the richer model in `codecs/cycle-year/`: bleeding and flow, pain, symptoms, basal temperature, fertility signs, wellbeing series, pill log, medications, context, custom series, and an optional name and birth date. It is written in Rust with no dependencies, uses an adaptive range coder whose predictions depend on position in the cycle, and ships its encoder and decoder in one 224 KB module.

| Synthetic persona | FHIR Bundle | DEFLATE of the Bundle | Card | QR version at L / M |
|---|---|---|---|---|
| bleeding only | 18,785 bytes | 786 | 32 bytes | 3 / 3 |
| combined pill with pill log | 212 KB | 6,459 | 232 | 10 / 11 |
| irregular, PCOS-like | 162 KB | 5,518 | 271 | 11 / 12 |
| copper IUD, named patient | 248 KB | 7,366 | 289 | 11 / 13 |
| perimenopause | 487 KB | 14,433 | 687 | 18 / 21 |
| power tracker, everything daily | 1.06 MB | 31,128 | 1,127 | 24 / 28 |
| app with its own vocabulary | 850 KB | 26,557 | 1,624 | 30 / 34 |
| wellness diary, mostly custom series | 763 KB | 27,506 | 1,870 | 32 / 36 |

- The first three constants were tuned on three personas; the other five were held out. Held-out cards came to 82% of an independent per-category entropy estimate, tuned ones to 91%. One held-out persona (perimenopause) is 2% over its estimate.
- Removing the cycle-phase modelling costs about 7%. Most of a heavy tracker's bytes are day-to-day variation in numeric series, which no model removes.
- A card is never larger than a plain fixed-width coding of the same model. On random models with no cycle structure the median card is 67% of that plain coding.
- To keep every decode within the instruction budget, the format caps the coding work per card. All personas are far inside it; 36 of 3,000 random test models, and deliberately maximal ones, are refused by the encoder.
- 141 tests pass, including 35,000 fuzzed decoder inputs with no trap, agreement between Bun's and Node's engines, and byte-exact agreement with the reference Bundles.

Not yet done: a physical-phone scan, real tracking data, and a clinical review of the model.

## Signatures: out of scope, on purpose

- The experiment stays unsigned. That fits its best use, data the patient reports, and keeps it free of the algorithm decisions still open in the vNext draft.
- **Should a signed dense QR use ES256 as a transition step? I recommend not.** A new format would be tied to an algorithm on its way out, and anyone who needs a signed QR today already has one in Health Cards 1.x. The dense format's gain is that 64 signature bytes become a large share of a 45-byte card, which is an argument for waiting.
- When a post-quantum algorithm with signatures of 100 to 200 bytes is standardized, signing can be added in line with whatever the vNext draft adopts for that algorithm. A year of menstrual history plus such a signature would still be around Version 11.
- Two sketches that ran end to end are parked in `parked/`: a signed form that is a second serialization of an ordinary Health Card JWS, and verification against a list of hashes the issuer publishes, which needs no signature in the QR and is post-quantum today.

## Android scanning, tested on an emulator (API 37, Google Play image)

These tests were run with the earlier placeholder prefix `shcd:/`, which is the same length as `shc2:/`.

- The system "Scan QR code" scanner decoded a Version 22 code holding `shcd:/` and 2,389 digits, and delivered all 2,395 characters to the registered app in a VIEW intent; the SHA-256 matched. Version 30 (4,144 characters) also worked live. Version 40 worked from a photo but not from the emulated camera.
- ML Kit and ZXing inside an app returned exact text for every size up to Version 40. ML Kit's raw bytes are the decoded text; ZXing's are the codewords with segment headers.
- Intent delivery had no length problem up to 7,074 characters.
- Google Lens does not hand custom-scheme codes to the registered app. It rewrote `shcd:/…` to `http://shcd/…` and opened Chrome, and did the same to `shc:/`. An `https://` viewer prefix avoids this.
- `shc:/` codes are claimed by Google Wallet through Play services. A new scheme is not, so it reaches the app that registers it.
- Not checked on a physical phone.

## Naming

This is the QR form of SMART Health Cards vNext, not a separately named format. The WebAssembly modules are codecs, listed in a codec registry. The experiment stays unsigned, so vNext would need to say that a card presented this way may be unverified patient-reported data until a signature small enough for a QR is available.

## One home: shc2-poc.smarthealth.cards

Planned layout, agreed 2026-12-03. Nothing is published yet.

| URL | What is there |
|---|---|
| `https://shc2-poc.smarthealth.cards/` | The default viewer. With `#shc2:/digits` it decodes and renders locally; with nothing it explains what this is. |
| `/registry.json` | The codec registry: id, name, SHA-256, summary, links to the model and format. |
| `/codecs/<id>.wasm` | A registered module by id. |
| `/codecs/sha256/<hex>.wasm` | A module by hash, for any codec published here, registered or not. |
| `/codecs/<name>/` | That codec's input model (JSON Schema), wire format and FHIR mapping. |
| `/CodeSystem/cycle-year` | The proposed concepts used by the cycle-year codec. |
| `/lab/`, `/explain/` | The squeeze lab and the bit-level explainer. |

A viewer-prefixed code is `https://shc2-poc.smarthealth.cards/#shc2:/digits`: 42 characters of prefix in byte mode before the digits. The viewer ships the registered codecs with the page, so opening a card fetches nothing that reveals what kind of data it holds.

## Open choices

1. **Scan target.** Level L is what Health Cards 1.x assumes; the EU certificate recommends Q and the Swiss QR-bill requires M. Small cards make this cheap: the regular year is Version 4 at L and M and Version 5 at Q.
2. **Prefix.** `shc2:/` is the working choice: it reads as the second generation of `shc:/`, and a new scheme avoids handing these codes to wallets registered for `shc:/` (on Android, Google Wallet claims `shc:`).
3. **Finding an unregistered codec.** A hash names a module but does not say where to get it. Modules published at `shc2-poc.smarthealth.cards/codecs/sha256/` are found there; others are not yet addressed.
4. **Registry admission.** Who reviews a codec, and what is checked: the budgets, no floating point, canonical encoding, and whether the FHIR it emits is good.
5. **`encode` in the module.** Optional export so that a host can check canonical form or an issuer needs no other tooling.

## Not yet known

- What iOS does with a long digit URI. Nothing has been tried on iOS.
- Whether the FHIR the menstrual codec emits passes the HL7 validator, and whether a clinician finds the dataset right. Two of its code systems are placeholders, because no standard code exists for per-day flow amount or for "not tracked".
- Compression on real tracking data. All samples are synthetic.

## Files

- `demo.ts` — the end-to-end run above
- `src/transport.ts` (digits), `src/card.ts` (codec reference), `src/host.ts` (runs a codec), `src/registry.ts`, `registry.json`, `src/density.ts` (capacity table)
- `CODEC-ABI.md` — the codec interface
- `codecs/menstrual-history/` — `FORMAT.md`, `decoder.c`, the module, encoder, tests
- `research/qr-interop-and-prior-art.md` — scanner behaviour and prior art, each fact marked verified or not
- `parked/` — the two verification sketches
