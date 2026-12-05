# `fhir-generic` (Codec #1, `0x01`) — Multi-Version FHIR Bundle + `1A` SHLink Codec

The universal, FHIR-version-agnostic (**R4 / R4B / R5 / R6**) generic FHIR Bundle + optional `1A` SMART Health Link (`shlink`) codec built on **Zstd + a trained 112 KiB multi-version FHIR dictionary** and a **deep `resource:#` reference rewrite engine** (default ON, `preserveIds: true` opt-out).

- **Module size:** `168,335` bytes (`164.4 KiB`) raw / `56,940` bytes (`55.6 KiB`) gzip / `46,670` bytes (`45.6 KiB`) brotli
- **Module SHA-256:** `1150e89060b372337d22e409850e9f869f7b64b6a8ceee419e434a17ac47d7f0`
- **Dictionary:** `fhir112k.dict` (`114,688` bytes, SHA-256 `568e77bbc0fd1f6178e01cd67433af40cac6be0ebcbcc313cfb323b49f2db449`)
- **CODEC-ABI v0.2 audit:** `0` violations, `0` imports, `0` floats, `0` SIMD/threads, `maxMemoryPages: 512` (32 MiB), `#![forbid(unsafe_code)]` in `fhir_generic_core`
- **Exports:** `memory`, `shc_alloc`, `shc_decode`, `shc_info` (`hasEncode: false`; TypeScript encoders in `encode.ts` and browser-safe `wire.ts`)
- **`shc_info()`:** `{"abi":"0.2","name":"fhir-generic","version":"1.0.0","fhirVersion":"any","maxMemoryPages":512,"hasEncode":false}`

## Wire Format

```text
byte 0: flags
  bit 0 (0x01): has_bundle
  bit 1 (0x02): has_shlink
  bit 2 (0x04): raw_uncompressed (0 = Zstd w/ embedded 112 KiB FHIR dict; 1 = uncompressed UTF-8 JSON)
  bits 3..7   : reserved (MUST be 0, else return UNSUPPORTED)

if has_shlink:
  shc2_codec_kit::shlink bit-packed SHLink (https:// elision + 32 B raw key + optional exp/flag/label),
  zero-padded to the next byte boundary

if has_bundle:
  remaining bytes ->
    if raw_uncompressed: UTF-8 minified FHIR Bundle JSON directly (zero-dependency browser encoding)
    else:                Zstd frame compressed with fhir112k.dict (dictIDFlag=0, checksumFlag=0, contentSizeFlag=0)
```

**Validation & `1A` output shapes:**
- At least one of `has_bundle` or `has_shlink` must be set (`flags & 0x03 != 0`), else `MALFORMED`.
- `raw_uncompressed` requires `has_bundle`, else `MALFORMED`.
- Decompressed bundle output is strictly bounded to `16 MiB` (max Zstd window `4 MiB`, max JSON nesting depth `128`), validated as strict UTF-8 RFC 8259 JSON with root `"resourceType": "Bundle"` and `"entry": [...]`.
- Emits bare minified Bundle JSON (`has_bundle && !has_shlink`), `{"shlink":{...}}` (`!has_bundle && has_shlink`), or `{"bundle":{...},"shlink":{...}}` (`has_bundle && has_shlink`).

## Deep `resource:#` Reference Rewrite Engine (`prepare.ts`)

Pure TypeScript (zero Node-only imports; runs identically in browsers and Bun across R4, R4B, R5, and R6):

- **Default (`preserveIds: false`):**
  - Indexes every `bundle.entry[i]` with a `resource` across all internal address forms: exact `fullUrl` (`urn:uuid:...` or `https://...`), `/_history/<ver>`-stripped URLs, relative `ResourceType/id` (from both `resource.resourceType + "/" + resource.id` and HTTP(S) `fullUrl` paths), and `<bundle-base> + ResourceType/id`.
  - Rewrites `entry[i].fullUrl` to `"resource:" + i`, strips top-level `entry[i].resource.id` (never touching `contained[].id`), and recursively rewrites every internal `Reference.reference` anywhere in the resource tree (including `Composition.section[].entry[]`, `Observation.hasMember[]`, `Provenance.target[]`, `extension[].valueReference`, and FHIR R5 `MedicationRequest.medication.reference.reference`).
  - Leaves `#contained` references, unmatched external URLs, `Bundle.link`, `Bundle.meta`, `Bundle.type`, and `Bundle.timestamp` untouched.
- **Opt-out (`preserveIds: true`):** Deep-clones the Bundle with zero `fullUrl`, `id`, or `reference` mutations.

## Multi-Version FHIR Dictionary (`tools/train-fhir-dict.ts`)

Trained strictly on held-out local FHIR packages (`hl7.fhir.r4.examples#4.0.1` clinical examples, `hl7.fhir.us.core#8.0.1`, `hl7.fhir.au.core#1.0.0`, `hl7.fhir.us.carin-bb#2.1.0`, and R5 clinical structures + up-converted instances from `hl7.fhir.r5.core#5.0.0`), strictly excluding `dense-qr/` and `hl7.fhir.uv.ips*` (0% benchmark leakage).

## Showcase Benchmarks

| Sample | Orig JSON B | Prepared JSON B (`resource:#`) | Zstd Payload (`resource:#`) | Zstd Payload (`preserveIds`) | Saved by `resource:#` | Raw DEFLATE (Orig) | Codec #1 Card B | QR Version-L | Decode Time |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|
| `immunization-4doses` | 2,508 | 1,781 | **293 B** | 403 B | **-110 B (-27.3%)** | 657 B | 296 B | **V11-L** | ~1.6 ms |
| `lab-bmp-cbc` | 6,016 | 5,037 | **407 B** | 499 B | **-92 B (-18.4%)** | 886 B | 410 B | **V13-L** | ~1.3 ms |
| `r5-medication-summary` | 2,445 | 1,895 | **238 B** | 330 B | **-92 B (-27.9%)** | 783 B | 241 B | **V10-L** | ~1.6 ms |
| `ips-with-urls` | 4,210 | 3,481 | **545 B** | 652 B | **-107 B (-16.4%)** | 1,217 B | 548 B | **V16-L** | ~1.5 ms |
| `shlink-only` | 174 | 174 | **95 B** | 95 B | — | 159 B | 98 B | **V6-L** | ~0.2 ms |

## Build & Test

```bash
# 1. (Optional) Retrain the 112 KiB multi-version FHIR Zstd dictionary
SHC2_FHIR_PACKAGES_DIR="$HOME/.fhir/packages" bun tools/train-fhir-dict.ts

# 2. Build fhir-generic.wasm (keeps target/ out of repo via CARGO_TARGET_DIR)
CARGO_TARGET_DIR=/tmp/shc2-fhir-generic-target bash codecs/fhir-generic/rust/build.sh
rm -rf /tmp/shc2-fhir-generic-target

# 3. Run ABI audit, shc_info, prepareBundle, 5-sample round-trip (runCodec + runCodecIsolated), and 240-case fuzz suite
bun test codecs/fhir-generic/fhir-generic.test.ts
```
