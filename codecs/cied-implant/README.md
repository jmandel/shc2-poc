# `cied-implant` — Cardiac Implantable Electronic Device (CIED) Wallet Card Codec

> Standing: Explanation · Codec overview

`cied-implant` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It packs life-critical Cardiac Implantable Electronic Device wallet cards (`CiedImplant`) — covering pacemakers, ICDs, CRT-D, CRT-P, leadless pacemakers, S-ICDs, and implantable loop recorders (ILRs), together with UDI identity, implanted and abandoned leads, MRI safety conditions, programmed pacing and tachycardia zones, latest interrogation telemetry, and an optional embedded SMART Health Link (`shlink`) — into a compact QR code and decodes them deterministically into a FHIR R4 `collection` `Bundle` aligned with CardX CIED STU1, US Core Implantable Device, and ISO/IEEE 11073-10101 (`MDC_IDC_*`).

- **Input model:** [`model.d.ts`](./model.d.ts)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:cied-implant -->
| Field | Value |
|---|---|
| Name | `cied-implant` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/cied-implant/cied-implant.wasm` |
| SHA-256 | `5b92d2f97a00cdd8a8e0e8073806974cfec5396633c7e16be398db1f1a0679e4` |
| Module size | `100,701` B (`39,990` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`cied_implant_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Scope & Design Notes

- **Emergency MRI & arrhythmia safety first:** Dedicated 3-state encoding distinguishes omitted safety flags from explicit `false` for `wholeBodyAllowed`, `mriModeRequired`, `abandonedLeadsPresent`, and `pacemakerDependent`. Abandoned or capped leads decode as `status: "inactive"` without a `Device.parent` link so downstream viewers and MRI screening workflows immediately surface MR Unsafe hazards.
- **Exact integer & fixed-tenth telemetry:** Magnetic field strength (`0.1` T), whole-body SAR (`0.1` W/kg), battery longevity (`0.1` yr), pacing capture thresholds (`0.1` V), and intrinsic sensing amplitudes (`0.1` mV) are bit-packed and formatted with pure integer arithmetic (zero floats).
- **Manufacturer table + clinical string pool:** The five major CIED manufacturers (`Medtronic`, `Abbott`, `Boston Scientific`, `Biotronik`, `MicroPort`) pack into 3 bits with a lossless string-pool escape for any other manufacturer; free-text names, models, serials, UDI strings, clinic details, and MRI notes are compressed through `shc2-codec-kit::strpool` (`Deflate8k`).
- **Optional embedded SMART Health Link (`shlink`):** Cards can carry a compact embedded link (via `shc2_codec_kit::shlink`) pointing to the full clinic interrogation PDF, intracardiac electrograms, or longitudinal cardiology EHR record.

## Showcase Samples & Measurements

Four showcase CIED wallet cards live in [`examples/`](./examples/):

- `dual-chamber-pacemaker`: MR Conditional (1.5 T / 3.0 T) dual-chamber DDD pacemaker with two active transvenous leads, UDI, clinic contact, and full interrogation telemetry.
- `crt-d-heart-failure`: Flagship biventricular CRT-D defibrillator with three active leads (RA, RV defibrillation, LV coronary sinus), UDI DI/HRF, VT/VF shock zones, pacemaker dependence, 1.5 T MR Conditional limits, full interrogation, and an embedded SMART Health Link (`shlink`).
- `icd-abandoned-lead-mri-unsafe`: Single-chamber ICD with an abandoned legacy defibrillation lead triggering an MR Unsafe red-alert classification (`C106047`) and inactive unparented lead resource.
- `leadless-micra`: Minimal intracardiac leadless pacemaker (`VVIR`, 0 transvenous leads, 3.0 T MR Conditional).

<!-- gen:sizes:cied-implant -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `crt-d-heart-failure` | 14 | 15,342 | 2,672 | Version 39-L | 439 | 474 | 32.4× | Version 15-L / Version 18-M |
| `dual-chamber-pacemaker` | 12 | 11,383 | 2,145 | Version 35-L | 255 | 290 | 39.3× | Version 12-L / Version 14-M |
| `icd-abandoned-lead-mri-unsafe` | 11 | 10,017 | 2,141 | Version 35-L | 257 | 292 | 34.3× | Version 12-L / Version 14-M |
| `leadless-micra` | 5 | 4,267 | 1,191 | Version 25-L | 51 | 86 | 49.6× | Version 6-L / Version 8-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild cied-implant.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/cied-implant/rust/build.sh

# Run full audit, round-trip, canonicality, fuzz, vector, and benchmark suite
bun test codecs/cied-implant/cied-implant.test.ts

# Strict TypeScript check on model.d.ts
bunx tsc --noEmit --skipLibCheck --strict codecs/cied-implant/model.d.ts
```
