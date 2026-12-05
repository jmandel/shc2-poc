# Changelog

Standing: Reference (History)

All notable changes to the card protocol, `CODEC-ABI`, `VERIFY-ABI`, codec registry, input models, and reference reader are recorded here. Normative specifications under [`spec/`](spec/) describe only the current state.

## 2026-12-05 — 15-Codec Expansion, Domain Codec Consolidation, and Authoring Guides

- **Expanded to 15 codecs (1 registered baseline + 14 hash-addressed domain codecs):** Added 8 new `#![no_std]` canonical hash-addressed domain codecs (`bp-smbp`, `cied-implant`, `adi-polst`, `insurance-card`, `eye-exam`, `oncology-mcode`, `growth-chart`, and `genetic-pedigree`), each with closed TypeScript models (`model.d.ts`), `FORMAT.md`, `MAPPING.md`, checked test vectors, and embedded SMART Health Link support.
- **Retired redundant early prototypes:** Removed `ips-summary` (superseded by `ips-full` with the 732k Big-4 terminology pack) and standalone `vision-rx` (folded into the unified Eyes on FHIR `eye-exam` codec covering longitudinal ophthalmic exams plus eyeglasses and contact lens prescriptions).
- **Live `fhir-generic` baseline measurements:** Extended `measurements/codecs.json` (`tools/gen-docs.ts`) to measure `fhirGenericBytes` and `fhirGenericQrL` (`fhir-generic` id `1` + Zstd-19 + `fhir112k.dict` + `resource:N`) for every domain codec sample alongside raw DEFLATE.
- **Codec authoring guides:** Added [`docs/making-a-codec.md`](docs/making-a-codec.md), [`docs/model-dts-guide.md`](docs/model-dts-guide.md), and [`docs/visualization-guide.md`](docs/visualization-guide.md) published under `/build/codec/`.

## 2026-12-05 — Protocol v0.2 Hardening, Descriptive Naming, and Spec Split

### Protocol, ABI, and Registry (`spec/`, `src/`, `verify/`, `registry.json`)
- **Hash-addressed domain codecs (`cycle-log` moved off registry id `2`):** Removed `cycle-log` from `registry.json` and moved it to hash-addressed framing (`0x00 || sha256(cycle-log.wasm)`, served at `codecs/sha256/<hex>.wasm`). `fhir-generic` (id `1`) became the sole registered baseline codec, with canonical domain codecs deployed uniformly via SHA-256 hash addressing without central registration.
- **Decisions D1–D3 (Reader check-then-show, loud failures, outright refusals):** Codified exact pre-decode check order, all 11 reader trust states and required label wording, four mandatory loud untrusted rules (non-dismissible alert banner, untrusted styling, zero positive trust wording, explicit warned click on embedded links), and outright refusal conditions in [`spec/reader.md`](spec/reader.md) and [`viewer/src/load.ts`](viewer/src/load.ts).
- **Decision D4 (Open registry + `canonical` attribute):** Separated universal codec ABI rules from canonical codec rules; made `canonical` an explicit attribute in `registry.json` and `shc_info()`.
- **Decision D5 (`resource:N` references without positional Patient rule):** Added host-side `validateBundle` enforcement requiring unique `resource:N` `fullUrl`s and resolved internal references with no relative `Type/id` references; added `preserveOriginalIds: true` baseline exception on `fhir-generic`; rebuilt IPS codecs to emit `resource:N`.
- **Decision D6 (Descriptive naming):** Replaced earlier letter/number labels across code constants (`ENVELOPE_HASH_LISTED`, `ENVELOPE_SIGNED`, `BIND_TO_CARD`, `EmbeddedLink`), UI strings, tests, and documentation.
- **Configurable host-policy resource limits:** Made module size, QR/link input size, linked-record input size, linear memory pages/bytes, output size, Worker timeout, and SHL inflate cap configurable host policies with recommended mobile web viewer defaults (`16 MiB` module, `4,096 B` QR input, `16 MiB` linked-record input, `64 MiB` / `1,024` pages memory, `32 MiB` output, `2,000 ms` timeout, `32 MiB` inflate cap). Routed all browser codec runs through `worker-host` and mapped traps to `MALFORMED` everywhere.
- **Tightened static WASM audit:** Disallowed table bulk-memory instructions (`0xFC 12..14`: `table.init`, `elem.drop`, `table.copy`) so only bulk-memory `memory.*` instructions (`0xFC 8..11`) are permitted; enforced declared memory maximum against host `maxMemoryPages`. Rebuilt domain codecs with declared memory maxima `<= 1,024` pages (`64 MiB`).
- **Mandatory `shc_info()` & registry `sha256` pins:** Exported `shc_info()` from every shipped codec; added mandatory 64-hex `sha256` pins to `registry.json` enforced by `src/registry.ts`.
- **Stricter authentication & linked-record checks:** Defaulted hash-list prefix to 4 hex characters (`DEFAULT_HASH_BUCKET_PREFIX_LEN = 4`); required `typ: "shc2-hash-bucket+jwt"`, `iss`, `prefix`, `iat`, and `hashes` claims; enforced strict `key_ref` kind matching (`iss-kid` vs `key-hint`) and `jwksIssuer` checks; rejected `zip: "DEF"` on `application/shc2`; added bounded streaming inflate (`maxInflateBytes`), manifest `contentType` precedence, and multi-file manifest decoding.
- **Bound Compose linked records:** Updated Compose to sign real card-bound `application/shc2` linked records live in the browser using `ml-dsa-65-demo-signer.wasm`.
- **Documentation architecture & CI gate:** Split protocol specifications into [`spec/`](spec/) (9 normative files + executable [`spec/vectors/`](spec/vectors/)) and [`docs/`](docs/) (3 explanation files); added `tools/gen-docs.ts` (`codec.json`, `measurements/codecs.json`, `<!-- gen:... -->` markers) and `tools/docs-check.ts`.

### Earlier on 2026-12-05 — Protocol v0.2, `fhir-generic`, Post-Quantum Auth, and Linked Records
- Introduced `CODEC-ABI v0.2` (`{ bundle?, shlink? }` card contents and `shc_info()`), non-colliding `0x80 0x00` authentication wrapper sentinel, hash-listed cards (`0x80 0x00 0x01`), signed cards (`0x80 0x00 0x02`) with FIPS 204 `ML-DSA-65` and card binding (`bind_kind = 0x01`), RFC 9964 `AKP` JWKS, policy-pinned `VERIFY-ABI v0.1` (`verify/ml-dsa-65.wasm`), and self-hosted `application/shc2` SMART Health Links (direct `U`-flag `GET` and manifest `POST`).
- Registered `fhir-generic` at registry id `1` (multi-version FHIR R4/R4B/R5/R6 Zstd + 112 KiB trained dictionary + embedded link support) and moved `cycle-log` to registry id `2`.
- Introduced `crates/shc2-codec-kit` (unified `\0`-delimited `strpool` with raw / static canonical Huffman / deterministic preset-dictionary RFC 1951 raw DEFLATE, and pooled embedded links) and `crates/shc2-termpack` (`TPK1` block-compressed terminology pack).
- Added the interactive Card Composer (`compose/`).

## 2026-12-04 — Multi-Codec Architecture and `cycle-log` Model Evolution
- Added hash-addressed domain codecs (`ecg-strip`, `cgm-agp`, `ips-full`, `ips-summary`, `dental-chart`, `pgx-cpic`, `vision-rx`) with FHIR-native viewer plugins and per-codec hubs.
- Evolved `cycle-log` from fixed-window arrays to uniform date-aligned entry arrays spanning up to 10,000 days, standard FHIR `dateTime`, readable built-in enum keywords, FHIR R4 `CodeableConcept` escapes, and optional `exportedAt`.
- Generated closed FHIR R4 profiles (`StructureDefinition`, `ValueSet`, `CodeSystem/cycle-log`) for `cycle-log`.

## 2026-12-03 — Initial Prototype (`v0.1`)
- Established the 7-byte → 17-digit QR transport (`shc2:/`), `shc2:/b/` base64url link text, unsigned card framing (`codec_ref || codec_input || check(2 B)`), `CODEC-ABI v0.1`, zero-import static WASM audit, initial `cycle-log` codec, calendar importer (`import/`), squeeze lab (`lab/`), bit-level explainer (`explain/`), QR scan test (`scan-test/`), and static site build (`site/`).
