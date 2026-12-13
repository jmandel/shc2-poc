# Portable Bundle preparation

An issuer wants a shorter cycle log. It chooses the last 90 calendar days, reviews which observations and medication statements would be omitted, then decides whether to issue the shorter record. A reader sees the resulting FHIR Bundle. It needs no preparation code or knowledge of the issuer's policy.

```text
Unsigned source → issuer-selected operation → draft Bundle + private receipt
                                                 ↓
                                    review, check shape and references
                                                 ↓
                                    encode with one Pack → optional signature
```

This optional interface publishes reusable operations for issuer software. A society can supply a module alongside its [card definition](../cards/README.md). Issuers can also prepare their own FHIR directly. Nothing in the card identifies a preparation module. A Pack can remain unchanged when a society releases new operations.

## Try it

The [module index](https://lab.smarthealth.cards/wasm/prepare/index.json) lists available files, lengths and SHA-256 digests. The [repository copy](../preparation.json) pins the same builds. Select a module by card use. Download its file relative to the index once and install it locally. No network access is needed to run it.

| Card use | Module | Examples |
|---|---|---|
| cycle-log | [cycle.wasm](https://lab.smarthealth.cards/wasm/prepare/cycle.wasm) | Calendar window and [explicit collection ordering](../cards/order/README.md) |
| cgm-agp | [cgm.wasm](https://lab.smarthealth.cards/wasm/prepare/cgm.wasm) | Time windows, cadence and summary |
| ecg-strip | [ecg.wasm](https://lab.smarthealth.cards/wasm/prepare/ecg.wasm) | Strip notes, quantization and filtered downsampling |
| ips-full | [ips.wasm](https://lab.smarthealth.cards/wasm/prepare/ips.wasm) | Lab days, dose selection and [compact IPS drafts](compact-ips.md) |
| bp-smbp | [bp.wasm](https://lab.smarthealth.cards/wasm/prepare/bp.wasm) | Recent readings and AM/PM selection |
| growth-chart | [growth.wasm](https://lab.smarthealth.cards/wasm/prepare/growth.wasm) | Age checkpoints and related BMI observations |
| eye-exam | [eye.wasm](https://lab.smarthealth.cards/wasm/prepare/eye.wasm) | Recent visits and prescriptions |
| fhir-generic | [generic.wasm](https://lab.smarthealth.cards/wasm/prepare/generic.wasm) | Explicit metadata and narrative edits |

Insurance and dental have no published operations. The optional European IPS Pack uses the same IPS workflow. The generic CLI encoding path preserves its input. The generic module is a separate authoring tool.

After [building the lab](../README.md), try the independent [Python host](../tools/cards/prepare.py) or the [TypeScript host](../src/preparation.ts).

```sh
uv run --with wasmtime python tools/cards/prepare.py
bun -e 'import {describePreparation} from "./src/preparation.ts"; console.log(describePreparation("cycle-log"))'
```

## One call

Pass exactly one unsigned, bare Bundle. Keep the envelope and any companion link outside the module. A link-only card skips preparation entirely.

```json
{
  "operation": "retain-last-days",
  "parameters": {"days": 1},
  "bundle": {
    "resourceType": "Bundle",
    "type": "collection",
    "entry": [
      {"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},
      {"fullUrl":"resource:3","resource":{"resourceType":"Observation","id":"3","status":"final","code":{"text":"Flow"},"effectiveDateTime":"2026-01-01"}},
      {"fullUrl":"resource:7","resource":{"resourceType":"Observation","id":"7","status":"final","code":{"text":"Flow"},"effectiveDateTime":"2026-01-02","valueQuantity":{"value":1.50}}}
    ]
  }
}
```

This interface example exercises the window calculation independently of the clinical definition. It retains entries 0 and 7, including the exact number `1.50`, tags the Bundle `SUBSETTED` and reports the omitted event. The window ends on the latest written day in a dated Observation or MedicationStatement. It retains partial dates and undated entries. The host must still check the intended card definition.

## Preparation ABI 1

Use a core wasm32 module with no imports and one exported, unshared linear memory named `memory`. All functions below use i32 byte lengths and offsets interpreted as unsigned. Strings use UTF-8 without a terminator. The host MUST use trusted module pins, verify module length and SHA-256 before execution, reject imports, and isolate each call from other requests. The reference host uses a fresh instance per call.

| Export | Action |
|---|---|
| `describe() → length` | Produce the module definition as JSON |
| `input(length) → offset` | Reserve an input buffer. Zero means refusal. Write exactly length bytes at this offset. |
| `apply() → length` | Consume the prepared request and produce a JSON response |
| `output_ptr() → offset` | Locate the most recent output |

After `describe` or `apply`, call `output_ptr`, check the complete range and copy the bytes before another call. Refresh memory views after operations that may grow memory. Discard the instance after copying. Lab modules allow requests of 1 through 16,777,216 bytes and cap linear memory at 256 MiB. Hosts should also bound execution time and output size. A trap, timeout, invalid range, invalid JSON, incompatible ABI or error response ends the operation. Keep the original unchanged.

The definition contains `abi` (1), `cardUse` and an array of `operations`. Each operation declares an `id`, `label`, `description`, `lossKind`, `clinicalRisk` and `setsSubsetted`. Risk labels are author assessments for experimental examples. They do not authorize a transformation. Optional `parameters` maps each required parameter name to its constraints. The supported constraints are `type`, `minimum`, `const` and `enum`. See the [published definitions](../crates/shc2-prepare/definitions).

The request contains `bundle`, `operation` and optional `parameters` (default `{}`). Reject duplicate JSON keys at the host boundary. Preserve numeric tokens through every step. The module rejects unsupported operations, unexpected parameters, signed Bundles and invalid local ID pairs. It does not validate a full FHIR profile.

A successful response contains the following fields.

| Field | Meaning |
|---|---|
| `bundle` | Complete selected Bundle |
| `changed` | Boolean indicating whether the operation edited content |
| `receipt` | A summary string for thinning, an [ordering receipt](../cards/order/README.md) for `cycle-log/v1`, or an array of path and operation objects for `compact-ips` |
| `warnings` | Review messages for the issuer |

A refusal returns only `{"error":"…"}`. Neither errors nor receipts belong in the card. Treat them as potentially sensitive.

## Issuer responsibilities

1. Confirm that the operation is appropriate for the source and intended use. Keep the unmodified source available. Issuer policy governs authorization, including batch use. The demo offers a reviewed subset of operations on strict inputs.
2. Apply only the chosen operations in the specified order. After each, check references, required content, the selected conformance mode and the implications of any changed precision or coverage. A successful transform alone makes no conformance claim.
3. Review the receipt and draft together. Preserve explicit IDs through filtering. Review retained summaries that describe a longer period. Omitted records cannot establish that a condition or medication is absent. Review source profiles, narratives and provenance. When `setsSubsetted` is false the operation leaves subset marking to issuer policy. Several closed example profiles forbid Bundle tags.
4. Encode the reviewed Bundle, preserve any companion link, then apply the issuer's authentication policy. Report QR fit separately. Size alone never authorizes another operation.

For deployment, pin approved modules before processing records. Fetching a particular family on demand can disclose the use case to a hosting service. The lab Compose worker loads a pinned module when an issuer chooses a step. Production deployments can provision all approved files offline.
