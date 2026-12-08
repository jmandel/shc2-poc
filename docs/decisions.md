# Design Decisions & Open Questions

Standing: Explanation

**Goals & non-goals:** SMART Health Cards Lab explores offline-first sharing of structured clinical records in a single phone-scannable QR code — closed FHIR `Bundle`s in and identical closed FHIR `Bundle`s out, decoded locally by zero-import, statically audited WebAssembly codecs, with optional post-quantum authentication (`ML-DSA-65`) and card-bound encrypted SMART Health Links composed orthogonally on top. It is an experimental R&D workbench using synthetic sample data and public demo signing keys — not a published SMART specification, and not a replacement for SMART Health Links on multi-megabyte attachments or imaging.

Below are the settled architectural trade-offs across transport, sandboxing, closed FHIR contracts, and authentication, followed by the open questions still under investigation.

---

## 1. Wire & Transport

### Decimal-digit QR payloads with a separate base64url link form
QR codes pack every 7 bytes into 17 decimal digits (`shc2:/…` or `https://…/#shc2:/…`) so the symbol uses QR Numeric Mode (98.8% of raw binary capacity) while remaining pure ASCII text that every camera app and OS URI dispatcher passes unmodified. Copy-pasted links (email, SMS, chat) use `shc2:/b/<base64url>` instead, avoiding the 2.43× text length expansion of decimal digits while staying unambiguously distinguishable by the leading `b/`.
*Alternative rejected:* QR byte mode (silently corrupted by charset-guessing barcode libraries) and base45/base64url inside QR (lower density than 7-byte numeric packing).
*Normative home:* [`spec/transport.md`](../spec/transport.md).

### Trailing 2-byte integrity check on every card
Every card ends with the first 2 bytes of `SHA-256` over the preceding card bytes. This catches accidental truncation, camera misreads, and copy-paste damage (`65,535` of `65,536` random corruptions) before any codec or cryptographic verifier runs, while adding only 2 bytes to unsigned cards. It is strictly an integrity check, never authentication.
*Normative home:* [`spec/card.md`](../spec/card.md).

---

## 2. Codec Sandbox & Distribution

### Zero-import, statically audited WebAssembly codecs
Every codec is a self-contained WebAssembly module with zero imports, no start section, no exception tags, bounded linear memory, and a restricted WebAssembly 1.0 numeric opcode subset (no SIMD, no threads/atomics, no reference types or table bulk-memory ops). Standard `f32`/`f64` instructions and saturating float truncations are permitted where helpful for compression or encoding, while removing imports guarantees a codec cannot touch the network, clock, storage, or DOM.
*Alternative rejected:* Native reader plugins per clinical domain (recreates the schema-distribution bottleneck) or general-purpose WASM/WASI (breaks static determinism and widens the attack surface).
*Normative home:* [`spec/codec-abi.md`](../spec/codec-abi.md).

### Open registry (`canonical` attribute) + hash-addressed domain codecs
Any codec that satisfies universal safety, determinism, and output rules may be registered with a short integer ID in `registry.json`. Whether a codec is canonical (one exact wire encoding per dataset, closed profile, refuse rather than approximate) is an explicit metadata attribute (`canonical: true | false`), not an admission barrier — allowing built-in raw-bytes pass-through (`raw`, id `1`, `canonical: false`, zero WASM) and universal baseline (`fhir-generic`, id `2`, `canonical: false`) codecs to coexist with canonical clinical codecs.

Domain codecs require **no central registry approval to deploy**: all 14 clinical domain codecs in this workbench deploy via hash-addressed framing (`0x00 || sha256(wasm)`), paying 33 header bytes in exchange for zero governance bottleneck and cryptographic code pinning.
*Normative home:* [`spec/registry.md`](../spec/registry.md), [`spec/codec-abi.md`](../spec/codec-abi.md).

### Host-policy resource limits, not fixed protocol ceilings
Module size, card input size, linked-record input size, linear memory, decoded output size, execution timeout, and JWE inflate caps are **host policy decisions**, not hardcoded protocol limits. Hosts must enforce bounded execution across every dimension (including Worker termination in browsers) and should allow deployments to configure higher or lower caps for their environment (for example, constrained embedded scanners vs. server ingestion pipelines).
*Normative home:* [`spec/codec-abi.md`](../spec/codec-abi.md), [`spec/linked-records.md`](../spec/linked-records.md).

---

## 3. FHIR & Data Contract

### One universal card-contents envelope across every codec
Every codec — `fhir-generic` and all 14 domain codecs, zero exceptions — speaks one identical JSON envelope on both `shc_encode` and `shc_decode`:

```json
{ "bundle"?: FhirBundle, "shlink"?: EmbeddedLink }
```

At least one of `"bundle"` or `"shlink"` must be present; bare top-level `Bundle` objects and unknown top-level keys are rejected by both codec encoders and the host. One contract means readers, composers, tests, and tooling never branch on codec-specific wrapper conventions.
*Normative home:* [`spec/codec-abi.md`](../spec/codec-abi.md).

### Closed FHIR R4 Bundles in and out
Every canonical domain codec takes and emits **pure, closed FHIR R4 `Bundle`s** matching its published FSH `StructureDefinition` suite 1:1, with bit-for-bit idempotent round-trip (`shc_encode(shc_decode(wire)) === wire`) and zero extra QR wire bytes.
*Why:* Bespoke non-FHIR encoder schemas create a second ad-hoc clinical data model per domain that silently drifts from FHIR semantics, required ValueSets, and upstream HL7 Implementation Guides. Validating closed FHIR `Bundle`s directly inside WASM means one canonical representation, machine-checkable IG conformance (verified offline and against live `tx.fhir.org` via HL7 FHIR Validator 7.0+), and direct WASM refusal of every unrepresentable field, extension, or modifier status.
*Trade-off:* Domain codecs carry a tiny `#![no_std]` arena FHIR JSON parser (`shc2_codec_kit::fhir_bundle`, streaming in O(1) memory per entry for multi-thousand-reading CGM and cycle-log Bundles) and add a few kilobytes to the `.wasm` module while keeping QR payloads unchanged.
*Normative home:* [`spec/codec-abi.md`](../spec/codec-abi.md), [`/profiles/`](../../profiles/).

### Closed derivative profiles on upstream HL7 IGs, with hybrid `fromBundle` opt-in
Where a mature HL7 FHIR Implementation Guide exists (IPS 2.0.1, CardX HTN 1.0.0, HL7 CGM 1.0.0, mCODE 4.0.0, C4DIC 1.1.0, US Core 7.0.0, PACIO ADI 1.0.0, Genomics Reporting 3.0.0), each codec's FSH profiles derive directly from the upstream IG (`Parent: <UpstreamProfile>`), close open slices, lock unsupported elements to `0..0`, and seal primitive `_*` extensions with a root Bundle FHIRPath invariant. Any Bundle valid against the closed profile is automatically valid against the upstream HL7 IG.

For open EHR Bundles that carry extra resources or elements, optional `from-bundle.ts` projectors (`ips-full`, `bp-smbp`, `cgm-agp`) project best-effort into `{ bundle: ClosedFhirBundle }` alongside explicit `clinicalUnmapped[]` and `structuralIgnored[]` receipts — and switch to strict zero-loss enforcement automatically when the input declares the closed Bundle profile in `Bundle.meta.profile` (or passes `{ strict: true }`).

### Absolute `resource:N` references without a positional Patient rule
Decoded FHIR Bundles use unique `resource:N` `fullUrl` values and resolve every internal reference against them (never relative `Type/id`). No rule forces `Patient` to entry index `0`, so FHIR `document` Bundles (such as IPS and PACIO ADI) keep `Composition` first per FHIR rules. Readers locate the subject `Patient` by following references, and a host that already knows the patient's identity may replace the subject entry. Non-canonical pass-through codecs (`fhir-generic`) may opt out via `preserveOriginalIds: true` when preserving original server IDs verbatim.
*Normative home:* [`spec/codec-abi.md`](../spec/codec-abi.md).

### Lossless codecs vs. explicit sender-side budgeting (`fitToBudget`)
Canonical codecs are **strictly lossless serializers**: they refuse any input they cannot represent verbatim rather than rounding, truncating, or dropping clinical facts. When a longitudinal record (such as a 14-day CGM trace or 10-second ECG strip) exceeds a QR scan target, reduction happens explicitly on the sender via ordered, auditable `BUDGET_STEPS` (`fitToBudget`). Any step that omits or coarsens clinical data marks the Bundle with FHIR `SUBSETTED` (`v3-ObservationValue#SUBSETTED`) and reserves bytes for an embedded SMART Health Link to the full record.
*Normative home:* [`spec/codec-abi.md`](../spec/codec-abi.md).

### Optional, mathematically verified `codec-derived` summaries
Clinical summaries computed deterministically from raw measurements (BP averages and AHA category, CGM AGP metrics, CPIC pharmacogenomic implications, Snellen visual acuity equivalents, pediatric BMI, periodontal summaries, Einthoven/Goldberger ECG limb leads) are tagged `codec-derived` (`https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`) so receivers never confuse codec-derived calculations with issuer-attested clinical observations. On `shc_encode`, derived entries are optional — and whenever supplied, the WASM encoder mathematically verifies them against the raw source entries and rejects tampered summaries with `MALFORMED`.

### Complete required FHIR ValueSets + `CodeableConcept` escape hatches
Codecs never truncate FHIR `required`-bound ValueSets (such as `MedicationStatement.status` or `Patient.gender`), and never trap `extensible`/`preferred`/`example` clinical concepts inside closed keyword lists without a structured `CodeableConcept` escape hatch. Built-in tables make common concepts compact on the wire; escapes guarantee novel clinical concepts still encode losslessly.

---

## 4. Trust, Authentication & Linked Records

### Check-then-show verification order
Readers execute every framing, integrity, and authentication check (2-byte check, wrapper parse, signature verification, hash-list lookup, linked-record binding) *before* running any codec, and then decode and display the record labelled strictly with what the checks proved. Because the zero-import WASM sandbox — not the signature — is the defense against hostile bytes, unsigned and failed cards can still be inspected safely without risking parser compromise.
*Normative home:* [`spec/reader.md`](../spec/reader.md).

### Loud untrusted treatment for authentication failures
Authentication and binding failures (revoked card, card not on issuer hash list, invalid bucket signature, invalid inline signature, unbound linked record) are never hidden or softly dimmed. Readers display them with all four safeguards: a non-dismissible failure banner above the record, untrusted visual styling, zero positive trust wording anywhere on the page, and no automatic fetch of embedded links (explicit warned click required). The word "verified" appears only when every applicable check passes.
*Normative home:* [`spec/reader.md`](../spec/reader.md).

### Outright refusals for structural damage and sandbox violations
A reader refuses to decode anything when a card is structurally damaged, uses unrecognized reserved framing, or violates sandbox policy: failed 2-byte check, malformed wrapper, reserved envelope / `key_ref` / `bind_kind` tag, failed WASM SHA-256 pin check, failed static WASM audit, exceeded host policy limits, or failed/oversized linked JWE decryption.
*Normative home:* [`spec/reader.md`](../spec/reader.md).

### Post-quantum `ML-DSA-65` default + classical transitional `ES384` inline QR
FIPS 204 `ML-DSA-65` (`alg_id = 1`) is the post-quantum default for signed cards over link text (`shc2:/b/`), signed `application/shc2` linked records, and all hash-list buckets (which are always server-hosted and remain strictly `ML-DSA-65` only). Because a 3,309-byte `ML-DSA-65` signature does not fit in a single QR symbol, `ES384` (`alg_id = 4`, ECDSA P-384 / SHA-384, 96-byte raw `r || s` signature, ~134 B wrapper overhead) provides an explicitly labelled **classical transitional** option for offline inline-QR signatures. Readers distinguish transitional classical signatures from post-quantum signatures in trust labels (`postQuantum: false`), and strict post-quantum readers can restrict `allowedAlgs` to `[1]`.
*Normative home:* [`spec/auth.md`](../spec/auth.md), [`spec/reader.md`](../spec/reader.md).

### Self-hosted `application/shc2` bound linked records
Embedded SMART Health Links can point to `application/shc2` payloads carrying full binary cards signed with `bind_kind = 0x01`, cryptographically committing the remote full record to `SHA-256(scanned_card_body)` so a remote server cannot silently swap the linked payload for an unrelated record. Because `application/shc2` cards are already compressed, `zip: "DEF"` is forbidden on them; sibling `application/fhir+json` manifest entries remain supported for standard SHL readers.
*Normative home:* [`spec/linked-records.md`](../spec/linked-records.md).

---

## 5. Open Questions

1. **Physical phone scan limits.** Simulation evidence (`research/scan-density.md`) places comfortable single-frame scanning around QR Version 20-L to Version 22-L and stretch capacity near Version 27-L to Version 30-L; empirical testing across real camera stacks, screen brightness levels, and matte print is needed to finalize recommended version targets.
2. **Discovering hash-addressed codecs.** A 32-byte SHA-256 identifies a codec unambiguously without central registration, but does not tell an unconfigured reader *where* to fetch the `.wasm` bytes. Mirror discovery, well-known fetch paths, and package distribution conventions remain open.
3. **Registry governance and lifecycle.** Who operates a production baseline registry, how conformance audits (fuzzing, closed-profile validation, resource bounds, clinical mapping review) are attested, and how deprecated codecs are retired without breaking archived cards.
4. **Clinical validation on real-world datasets.** Every sample record and compression benchmark in this workbench is synthetic; closed profiles, reduction budgets, and viewer renderings need formal clinical review and evaluation against real EHR exports under appropriate governance.
5. **Standardizing experimental concepts.** Domain concepts without an existing SNOMED CT or LOINC code (such as custom menstrual-tracking concepts in `CodeSystem/cycle-log`) need terminology community review and harmonization into standard code systems.
6. **Compact post-quantum inline QR signatures.** Once NIST standardizes compact post-quantum signature schemes under ~700 B (such as FN-DSA-512 / FIPS 206 or Round-3 additional signature schemes), assigning `alg_id 5+` will enable offline post-quantum signatures inside a single QR code without altering card framing.
