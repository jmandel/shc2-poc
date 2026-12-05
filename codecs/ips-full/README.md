# `ips-full` — 732,411-Concept Big-4 Clinical + HL7 FHIR R4 IPS 2.0.1 + `1A` SHLink Codec

A standalone, zero-import, `#![no_std]` WebAssembly codec (`CODEC-ABI v0.2`) for the complete **HL7 FHIR R4 International Patient Summary (`hl7.fhir.uv.ips#2.0.1`)** and **SMART Health Link (`1A` optional `{ bundle, shlink }`)**, embedding **732,411 active clinical concepts** directly inside `ips-full.wasm` via the `TPK1` block-compressed terminology pack.

- **Module size:** `6,971,348` bytes (`6.65 MiB`) raw / `6,782,331` bytes (`6.47 MiB`) gzip
- **Module SHA-256:** `a3676796fc666db39c4e6d8326a206bf26abc79ac167d142218e6231cb0aa1ab`
- **CODEC-ABI v0.2 audit:** `0` violations, `0` imports, `0` floats, `0` SIMD/threads, `maxMemoryPages: 512` (32 MiB), link-time zero-panic proof (`#![forbid(unsafe_code)]` across `ips_full_core`, `shc2-termpack`, and `shc2-codec-kit` clinical modules)
- **Exports:** `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`

## Embedded `TPK1` Terminology Pack (`732,411` Active Concepts)

Compiled reproducibly from local terminology distributions via [`tools/build-termpack.ts`](../../tools/build-termpack.ts) into `6.53 MiB` (`9.35 B/concept`) using 384-entry raw DEFLATE blocks with per-table 32 KiB clinical dictionaries, deterministic check-digit reconstruction, and delta/front-coded keys:

| Table ID | Terminology | Active Concepts | Code Compression | Wire Size / Concept |
|---:|---|---:|---|---:|
| `0` | **SNOMED CT US Edition** (`20260901`) | 390,812 | Namespace/partition + Verhoeff $D_5$ stripped + ULEB128 delta | **3.00 B** (24 bits) |
| `1` | **LOINC 2.83** (Active numeric) | 99,737 | Mod-10 Luhn check digit stripped + ULEB128 delta | **2.75 B** (22 bits) |
| `2` | **RxNorm 2026** (Active unsuppressed RXCUIs) | 124,919 | ULEB128 delta | **2.75 B** (22 bits) |
| `3` | **ICD-10-CM 2026** | 98,505 | Front-coded UTF-8 | **2.75 B** (22 bits) |
| `4` | **WHO ATC 2025** | 6,897 | Front-coded UTF-8 | **2.25 B** (18 bits) |
| `5` | **EDQM 2025** (Dose Forms & Routes) | 1,203 | Front-coded UTF-8 | **2.00 B** (16 bits) |
| `6` | **UCUM Common** | 1,394 | Front-coded UTF-8 | **1.50–2.00 B** |
| `7` | **CVX** (Vaccines) | 287 | Front-coded UTF-8 | **1.75 B** (14 bits) |
| `8` | **HCPCS 2025** | 8,642 | Front-coded UTF-8 | **2.38 B** (19 bits) |
| `9` | **HL7 IPS Absent/Unknown** | 15 | Front-coded UTF-8 | **1.13 B** (9 bits) |
| **Total** | **10 Clinical CodeSystems** | **732,411** | **`TPK1` (`6,845,857 B`)** | **1.1–3.0 B** |

Every in-pack concept encodes with zero display bytes on the wire and hydrates its exact official display string on decode. Dual-coded concepts (e.g., SNOMED CT US + ICD-10-CM, or RxNorm + WHO ATC) pack both ordinals in ~5–6 bytes. Any out-of-pack coding, custom display override, or free-text `CodeableConcept` escapes losslessly.

## Supported IPS 2.0.1 Sections & `1A` Target Output Shape

All `hl7.fhir.uv.ips#2.0.1` clinical sections are supported:
- **Mandatory:** Allergies & Intolerances (`48765-2`), Medications (`10160-0`), Problems/Conditions (`11450-4`) — automatically emit standard `"No known ..."` narrative + `nilknown` `emptyReason` when empty.
- **Optional:** Immunizations (`11369-6`), Procedures (`47519-4`), Diagnostic Results — Laboratory & Radiology (`30954-2`), Vital Signs (`8716-3`), Medical Devices (`46264-8`), Social History (`29762-2`), History of Pregnancy (`10162-6`), Advance Directives (`42348-3` → `Consent`), and Alerts (`104605-1` → `Flag`).

**`1A` Target Output Shape** (at least one of clinical IPS or `shlink` must be present):
- **Clinical IPS only** → bare FHIR R4 IPS `Bundle` (`{"resourceType":"Bundle","type":"document",...}`)
- **Clinical IPS + `shlink`** → `{"bundle":{...},"shlink":{"url":"...","key":"...",...}}` (offline clinical preview + remote EHR link)
- **`shlink` only** → `{"shlink":{"url":"...","key":"...",...}}` (`https://` elided + raw 32-byte key)

## Showcase Benchmarks

| Sample | Payload B | SHA-256 Card B | QR Version-L | Hydrated JSON B | Raw DEFLATE B | Ratio vs JSON | Decode Time |
|---|---:|---:|---|---:|---:|---:|---:|
| `us-polypharmacy-ips` | 441 | 476 | V15-L | 27,409 | 3,670 | **62.2×** | ~42.8 ms |
| `ed-trauma-transfer` | 360 | 395 | V13-L | 21,307 | 3,039 | **59.2×** | ~26.3 ms |
| `oncology-traveler` | 294 | 329 | V12-L | 15,661 | 2,456 | **53.3×** | ~25.1 ms |
| `hybrid-ips-with-shlink` | 256 | 291 | V11-L | 8,749 | 1,934 | **34.2×** | ~14.2 ms |
| `shlink-only-compact` | 95 | 130 | V7-L | 175 | 159 | **1.8×** | ~0.08 ms |

## Build & Test

```bash
# 1. Recompile the TPK1 terminology pack from local terminology distributions
bun tools/build-termpack.ts \
  --tx-dir "$SHC2_TX_DIR" \
  --editions-dir "$SHC2_EDITIONS_DIR" \
  --support-dir "$SHC2_SUPPORT_DIR" \
  --state-dir "$SHC2_STATE_DIR"

# 2. Build ips-full.wasm (keeps target/ out of repo via CARGO_TARGET_DIR)
CARGO_TARGET_DIR=/tmp/shc2-ips-full-target bash codecs/ips-full/rust/build.sh

# 3. Run ABI audit, shc_info, 5-sample round-trip, 10-terminology spot checks, and fuzz suite
bun test codecs/ips-full/ips-full.test.ts
```
