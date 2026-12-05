# Design Rationale

Standing: Explanation

This document explains *why* SMART Health Cards vNext (`shc2`) is structured as portable zero-import WebAssembly codecs carried in decimal-digit QR codes with optional post-quantum authentication and embedded links. Normative byte layouts and rules live exclusively in [`spec/`](../spec/overview.md).

## 1. Goals and non-goals

**Goals:**

- **Offline-first clinical sharing in a single QR code.** A person showing a phone screen or printed card transfers a rich clinical dataset to a receiving device with zero server involvement.
- **FHIR out, never FHIR in the QR.** Receivers always get an ordinary FHIR `Bundle` (and/or a SMART Health Link) regardless of how tightly packed the wire encoding is.
- **Zero-trust portability.** Any reader can run an unfamiliar domain codec safely because the codec is a zero-import, integer-only WebAssembly module bounded by host policy.
- **Orthogonal post-quantum authentication and linking.** Unsigned cards remain zero-overhead for patient-reported sharing; issuer authentication (hash lists or inline `ML-DSA-65` signatures) and encrypted linked records wrap any card body without touching codec code.

**Non-goals:**

- **Not a production standard yet.** Everything in this repository is an experimental workbench; all sample records are synthetic and demo signing keys are public test keys.
- **Not a replacement for SMART Health Links on huge payloads.** Multi-megabyte attachments, imaging, and arbitrary unmodeled records belong behind an encrypted linked record (`application/shc2` or `application/fhir+json`), optionally paired with an offline QR summary.

## 2. Why decimal digits in QR codes

QR numeric mode encodes three decimal digits in 10 bits (`3.333` bits per digit against `log2(10) = 3.322`), wasting only ~0.3% of symbol capacity while staying pure ASCII text that every camera app, OS barcode API, and URI dispatcher passes through unmodified.

Raw binary byte mode is unreliable in practice: browser scanning APIs and phone cameras return decoded text rather than raw bytes, and scanning libraries guess character encodings (UTF-8 vs ISO-8859-1), silently corrupting arbitrary byte payloads.

Packing each 7-byte block into 17 decimal digits (`10^17 > 2^56`) fits inside 64-bit integer arithmetic, preserves leading zero bytes, and achieves 98.8% of raw byte capacity — substantially denser than SMART Health Cards 1.x's two-digits-per-base64url-character encoding (~90%) and denser than RFC 9285 base45 alphanumeric mode (~96.8%). A QR symbol switches modes mid-stream, so the short prefix (`shc2:/` or `https://lab.smarthealth.cards/#shc2:/`) uses byte mode and the payload digits use numeric mode.

For plain text that is copied, pasted, or messaged (never scanned as a QR symbol), `shc2:/b/<base64url>` avoids the 2.43× character expansion of decimal digits while keeping a clean first-character distinction after `shc2:/`.

## 3. Why zero-import WebAssembly codecs

General-purpose compression (DEFLATE or Zstd) of raw FHIR JSON hits a ceiling quickly because FHIR carries verbose scaffolding, repeated URIs, and structural boilerplate. Purpose-built clinical wire formats compress longitudinal and structured records by an order of magnitude more than raw DEFLATE — but historically, every new format required every reader app to ship new native parsing code.

WebAssembly solves the distribution bottleneck:

- **One host interface (`CODEC-ABI v0.2`), many domains.** A reader implements one small sandboxed host and gains the ability to decode any registered or hash-addressed codec.
- **Pure computation.** Because a codec declares zero imports and no start section, it cannot access the network, filesystem, clock, random number generator, or DOM.
- **Deterministic by construction.** Restricting modules to integer-only WebAssembly opcodes eliminates cross-CPU floating-point edge cases and makes byte-for-byte determinism statically auditable.

## 4. Why closed input models — and a universal baseline

Canonical domain codecs (`canonical: true`, such as `cycle-log`, `ips-full`, `ecg-strip`, `cgm-agp`, `dental-chart`, `pgx-cpic`, `bp-smbp`, `cied-implant`, `adi-polst`, `insurance-card`, `eye-exam`, `oncology-mcode`, `growth-chart`, and `genetic-pedigree`) follow five core principles:

1. **Developers target the model.** Each canonical codec publishes a small, typed input model (`model.d.ts` and JSON Schema). Sending apps fill in plain domain facts and never construct FHIR by hand.
2. **One encoding per dataset.** The same facts always encode to the exact same bytes, and the decoder rejects non-canonical encodings.
3. **Expected content is cheap; everything else is possible.** Built-in vocabulary tables and grids make common data tiny, while structured escapes (arbitrary `CodeableConcept` codings, text-only entries, or card-declared series) ensure the tables never become a clinical straitjacket.
4. **No artificial protocol ceilings.** A codec does not invent arbitrary item caps beyond what its model and QR physics dictate; hosts enforce configurable safety limits on memory, output, and execution time.
5. **Closed profiles and honest reductions.** Closed FHIR profiles state exactly what a card can hold. Whenever a sender exports a trimmed subset of a history to fit a QR budget, nothing is altered or rounded silently, and the card is explicitly marked (`SUBSETTED`).

Alongside those 14 hash-addressed canonical domain codecs (`0x00 || sha256(wasm)` — needing no central registry approval), `fhir-generic` (registry id `1`, `canonical: false`) is the sole registered baseline codec (15 codecs total): a universal FHIR-version-agnostic (R4/R4B/R5/R6) baseline using Zstd with a trained 112 KiB multi-version FHIR dictionary, default `resource:N` reference rewriting, and embedded link support. Separating universal codec rules from canonical codec rules (Decision D4) lets both classes coexist cleanly on the same platform.

## 5. What a receiver can rely on

- **Damage is refused early.** The trailing 2-byte SHA-256 check catches truncated or corrupted cards before any codec runs.
- **Absence stays interpretable.** Codecs keep "explicitly none" distinct from "not recorded", and reduced cards declare `SUBSETTED` so a reader knows an absence might mean "not carried".
- **A reader never says more than the card does.** Retracted, provisional, or negated facts are never promoted to positive assertions.
- **Derived clinical decision support carries explicit provenance.** Any score, phenotype classification, or dosing guidance computed from source facts is explicitly labelled as derived with codec/guideline provenance — never silently presented as an issuer-attested primary clinical record.
