# `cied-implant` — Cardiac Implantable Electronic Device (CIED) Wallet Card Codec

> Standing: Explanation · Codec overview

`cied-implant` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It accepts and emits a closed FHIR R4 `collection` `Bundle` under `{ "bundle": Shc2CiedImplantBundle, "shlink"?: ShlInput }` derived from HL7 US Core STU7 (`hl7.fhir.us.core#7.0.0`: `us-core-implantable-device`, `us-core-patient`, `us-core-organization`) and aligned with ISO/IEEE 11073-10101 (`MDC_IDC_*`) and SNOMED CT (`http://hl7.org/fhir/ValueSet/device-kind`), packing life-critical pacemaker, ICD, CRT-D, CRT-P, leadless pacemaker, S-ICD, and ILR wallet cards into a dense QR code with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).

- **Card-contents contract & JSON Schema:** [`model.d.ts`](./model.d.ts) · [`model.schema.json`](./model.schema.json)
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/)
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
| SHA-256 | `59f0890fc3a18e005c70fcb18e8c826c4584336ce2909fa21accdf39ce3eb757` |
| Module size | `2,401,726` B (`1,727,263` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`cied_implant_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Scope & Design Notes

- **Closed US Core + MDC IDC FHIR contract:** `shc_encode` directly parses closed FHIR R4 `Bundle` card contents (`{ "bundle": Shc2CiedImplantBundle, "shlink"?: ShlInput }`) and strictly rejects bare `Bundle`s, unknown keys, `contained`, extensions, primitive extensions (`_*`), `entered-in-error` statuses, and dangling references.
- **Emergency MRI & arrhythmia safety first:** Dedicated 3-state encoding distinguishes omitted safety flags from explicit `false` for whole-body MRI eligibility, MRI mode requirement, abandoned leads present, and pacemaker dependence. Abandoned or capped leads decode as `status: "inactive"` without a `Device.parent` link so downstream viewers and MRI screening workflows immediately surface MR Unsafe hazards.
- **Exact decimal & integer telemetry:** Magnetic field strength (`T`), whole-body SAR (`W/kg`), battery longevity (`a`), pacing capture thresholds (`V`), and intrinsic sensing amplitudes (`mV`) parse and format exact JSON decimals (`0.1` resolution) with pure integer arithmetic (zero floats).
- **Manufacturer table + clinical string pool:** The five major CIED manufacturers (`Medtronic`, `Abbott`, `Boston Scientific`, `Biotronik`, `MicroPort`) pack into 3 bits with a lossless string-pool escape for any other manufacturer; free-text names, models, serials, UDI strings, clinic details, and MRI notes compress through `shc2-codec-kit::strpool` (`Deflate8k`).
- **Optional embedded SMART Health Link (`shlink`):** Cards can carry a compact embedded link (via `shc2_codec_kit::shlink`) pointing to the full clinic interrogation PDF, intracardiac electrograms, or longitudinal cardiology EHR record.

## Showcase Samples & Measurements

Four showcase CIED wallet cards live in [`examples/`](./examples/):

- `dual-chamber-pacemaker`: MR Conditional (1.5 T / 3.0 T) dual-chamber DDD pacemaker with two active transvenous leads, UDI, clinic contact, and full interrogation telemetry.
- `crt-d-heart-failure`: Flagship biventricular CRT-D defibrillator with three active leads (RA, RV defibrillation, LV coronary sinus), UDI DI/HRF, VT/VF shock zones, pacemaker dependence, 1.5 T MR Conditional limits, full interrogation, and an embedded SMART Health Link (`shlink`).
- `icd-abandoned-lead-mri-unsafe`: Single-chamber ICD with an abandoned prior defibrillation lead triggering an MR Unsafe red-alert classification (`cied-implant#mr-unsafe`) and inactive unparented lead resource.
- `leadless-micra`: Minimal intracardiac leadless pacemaker (`VVIR`, 0 transvenous leads, 3.0 T MR Conditional).

<!-- gen:sizes:cied-implant -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `crt-d-heart-failure` | 14 | 21,008 | 3,117 | > Version 40 | 615 | 650 | 32.3× | Version 18-L / Version 21-M |
| `dual-chamber-pacemaker` | 12 | 15,822 | 2,534 | Version 38-L | 373 | 408 | 38.8× | Version 14-L / Version 17-M |
| `icd-abandoned-lead-mri-unsafe` | 11 | 13,345 | 2,455 | Version 37-L | 391 | 426 | 31.3× | Version 15-L / Version 17-M |
| `leadless-micra` | 5 | 6,194 | 1,384 | Version 27-L | 147 | 182 | 34.0× | Version 9-L / Version 11-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild cied-implant.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/cied-implant/rust/build.sh

# Run full audit, round-trip, canonicality, fuzz, vector, and profile suite
bun test codecs/cied-implant/

# Strict TypeScript check on model.d.ts
bunx tsc --noEmit --skipLibCheck --strict codecs/cied-implant/model.d.ts
```
