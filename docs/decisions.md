# Design Decisions and Open Questions

Standing: Explanation

This document records settled architectural decisions — so they are not accidentally reopened — alongside open questions that remain under investigation.

## 1. Settled decisions (2026-12-05)

### D1. Reader check-then-show principle
A reader runs every byte-level and authentication check *before* running any codec (2-byte check, wrapper parse, signature verification, hash-list lookup, and linked-record binding), and then decodes and displays the content labelled strictly with what the checks found. The security boundary against hostile bytes is the zero-import codec sandbox (which unsigned cards already rely on), not the signature. Normative home: [`spec/reader.md`](../spec/reader.md#1-fixed-check-order-d1).

### D2. Loud untrusted treatment for failed checks
Failed or untrustworthy checks are never hidden, and their display matches the severity of the failure. All 11 reader trust states have fixed wording. "Loud" failures (revoked card, card not on issuer list, invalid bucket signature, invalid inline signature, unbound linked record) require all four of: a non-dismissible failure banner above the record, untrusted record styling, zero positive trust wording anywhere on the page, and no automatic fetch of embedded links (explicit warned click required). The word "verified" appears only when every applicable check passed. Normative home: [`spec/reader.md`](../spec/reader.md#2-trust-states-and-label-wording-d2).

### D3. Outright refusals (nothing decoded)
A reader refuses a card outright — decoding nothing — only when it is structurally damaged, uses reserved framing, or violates sandbox/host safety: failed 2-byte check, malformed wrapper, reserved envelope / `key_ref` / `bind_kind` tag, failed SHA-256 pin check, failed static WASM audit, exceeded host policy limits, or failed/oversized linked JWE decryption. Normative home: [`spec/reader.md`](../spec/reader.md#4-outright-refusals-d3).

### D4. Open registry with a `canonical` attribute (and hash-addressed domain codecs)
Any codec meeting the universal ABI safety, determinism, and output rules may be registered in `registry.json`. `canonical` is a declared attribute in both `registry.json` and `shc_info()`, rather than an admission barrier that excludes general-purpose baseline codecs like `fhir-generic`. Codecs declared `canonical: true` additionally obey the closed-model, one-encoding-per-dataset, and refuse-rather-than-approximate rules. In this lab, `fhir-generic` (id `1`) is the sole registered baseline codec; all 14 domain codecs (`cycle-log`, `ips-full`, `ecg-strip`, `cgm-agp`, `dental-chart`, `pgx-cpic`, `bp-smbp`, `cied-implant`, `adi-polst`, `insurance-card`, `eye-exam`, `oncology-mcode`, `growth-chart`, and `genetic-pedigree`, for 15 codecs total) are hash-addressed (`0x00 || sha256(wasm)`), demonstrating that domain codecs need no central registry to deploy. Normative home: [`spec/codec-abi.md`](../spec/codec-abi.md#6-codec-conformance-classes-d4), [`spec/registry.md`](../spec/registry.md#4-admission-criteria-d4).

### D5. Absolute `resource:N` references without a positional Patient rule
Every Bundle entry's `fullUrl` MUST match `resource:N` with no duplicates, internal references MUST use those `resource:N` values (never relative `Type/id`), and every `resource:N` reference MUST resolve. There is no positional rule forcing `Patient` to index `0` (so `document` Bundles like IPS keep `Composition` first per FHIR); hosts locate the subject by following references and MAY replace the subject `Patient`. Non-canonical baseline codecs MAY declare `"preserveOriginalIds": true` in `shc_info()` as an explicit opt-out exception (used by `fhir-generic` when `preserveIds: true`). Normative home: [`spec/codec-abi.md`](../spec/codec-abi.md#5-bundle-references--subject-rules-d5).

### D6. Descriptive names replace letter and number labels
Descriptive names (`unsigned card`, `hash-listed card`, `signed card`, `linked record`, `bound linked record`, `card contents`, `embedded link`, `QR text`, `link text`, `card body`, `check`, `authentication wrapper`, `registered codec`, `hash-addressed codec`, and codec names rather than numeric labels in prose) replace earlier letter/number labels everywhere across code, UI, and documentation, enforced automatically by `bun run docs:check`. Wire values did not change. Normative home: [`spec/overview.md`](../spec/overview.md#3-canonical-structure-names).

### Configurable host-policy resource limits
Module size, QR/link input size, linked-record input size, linear memory, decoded output size, execution timeout, and SHL inflate caps are **host/implementer policy decisions**, not hardcoded protocol ceilings. Hosts MUST enforce bounded execution and SHOULD expose configurable overrides; the spec provides recommended default profiles (including mobile web viewer defaults: 16 MiB module, 4,096 B QR/link input, 16 MiB linked-record input, 64 MiB / 1,024 pages linear memory, 32 MiB output, 2,000 ms Worker timeout, 32 MiB inflate cap). Normative home: [`spec/codec-abi.md`](../spec/codec-abi.md#7-host-policy-resource-limits), [`spec/linked-records.md`](../spec/linked-records.md#5-bounded-inflate--host-policy-limits).

### Self-hosted `application/shc2` linked records
Linked records use the provisional media type `application/shc2` carrying raw binary SHC2 cards (typically signed with `bind_kind = 0x01` committing to `SHA-256(scanned_card_body)`). Because SHC2 cards are already compressed, `zip: "DEF"` is forbidden on `application/shc2`. Manifest `entry.contentType` takes precedence over JWE `cty`, multi-file manifests expose every `application/shc2` file, and sibling `application/fhir+json` entries provide legacy fallback. Normative home: [`spec/linked-records.md`](../spec/linked-records.md).

### Unified `strpool` across domain codecs
All 14 hash-addressed domain codecs (`cycle-log`, `ips-full`, `ecg-strip`, `cgm-agp`, `dental-chart`, `pgx-cpic`, `bp-smbp`, `cied-implant`, `adi-polst`, `insurance-card`, `eye-exam`, `oncology-mcode`, `growth-chart`, and `genetic-pedigree`) share `shc2-codec-kit::strpool` (`00` raw, `01` static canonical Huffman, `10` deterministic preset-dictionary RFC 1951 raw DEFLATE with 8 KiB / 32 KiB held-out clinical dictionaries) while keeping random 32-byte `shlink.key` values outside the string pool. Normative home: [`spec/codec-kit.md`](../spec/codec-kit.md).

### Single source of truth and generated measurements
Every protocol fact has one normative home in `spec/` or a codec's `FORMAT.md` / `MAPPING.md`. Measured quantities (WASM sizes, SHA-256 digests, memory maxima, card byte counts, QR versions, and sample counts) are generated into `codecs/<name>/codec.json` and `measurements/codecs.json` and embedded via `<!-- gen:... -->` markers verified in CI by `bun run docs:check`.

### `ES384` (`alg_id = 4`) as a classical transitional inline-QR algorithm
`ML-DSA-65` (`alg_id = 1`) remains the post-quantum default for signed cards (over link text and `application/shc2` linked records) and the sole algorithm allowed for hash-listed buckets. Because `ML-DSA-65` signatures (3,309 B) do not fit inside a single QR symbol, Protocol v0.2 activates `ES384` (`alg_id = 4`, ECDSA P-384 / SHA-384, 96-byte raw `r || s` signature, ~134 B wrapper overhead) as an explicitly labelled **classical transitional** inline-QR option. Issuers may publish mixed JWKS (`kty: "AKP"` for `ML-DSA-65` alongside `kty: "EC"`, `crv: "P-384"` for `ES384`), readers distinguish classical transitional from post-quantum signatures in trust labels (`postQuantum: false`), and strict post-quantum readers can restrict `allowedAlgs` to `[1]`. Normative home: [`spec/auth.md`](../spec/auth.md#32-algorithm-agility-alg_id), [`spec/reader.md`](../spec/reader.md#2-trust-states-and-label-wording-d2).

## 2. Open questions

1. **Real-world phone scan limits.** Simulation evidence (`research/scan-density.md`) places comfortable single-frame scanning near Version 20-L to Version 22-L and stretch capacity near Version 27-L to Version 30-L; empirical multi-frame testing across real phone cameras and screen types is still needed to finalize recommended version lines.
2. **Discovering hash-addressed codecs.** A 32-byte SHA-256 names a codec unambiguously without central registration, but does not tell an offline or unconfigured reader *where* to download the `.wasm` bytes. Mirror discovery, well-known paths, and package distribution conventions remain open.
3. **Registry governance and admission review.** Who operates a production registry, how conformance audits (fuzzing, canonical round-trip, worst-case resource bounds, clinical FHIR mapping review) are attested, and how deprecated codecs are retired without breaking old cards.
4. **Clinical review of codec input models and derived views.** The `cycle-log` model, extension codec input models, and viewer-computed summaries need formal clinical review before any production use.
5. **Real clinical data.** All sample records and benchmarks in this repository are synthetic; compression ratios and reduction plans should be evaluated on real-world clinical datasets under appropriate governance.
6. **Proposed `cycle-log` concepts.** Forty-seven concepts in `cycle-log` currently lack standard SNOMED CT / LOINC codes and live in an experimental `CodeSystem/cycle-log`.
7. **Compact post-quantum inline QR signatures.** `ES384` (`alg_id = 4`) serves as an explicitly labelled classical transitional inline-QR option today, demonstrating live `alg_id` agility. Once NIST standardizes compact post-quantum signature schemes (e.g., FN-DSA-512 / FIPS 206 or Round-3 additional signature schemes under ~700 B), assigning `alg_id 5+` will replace `ES384` with offline post-quantum signed cards inside a single QR code without changing card framing.
