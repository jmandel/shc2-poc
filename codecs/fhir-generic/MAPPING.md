# `fhir-generic` FHIR Mapping

> Standing: Normative · FHIR mapping

This document specifies how `fhir-generic` maps its wire payload to CODEC-ABI v0.2 card contents JSON and how the reference encoder normalizes FHIR Bundle identifiers and internal references.

## 1. Codec Metadata (`shc_info`)

`fhir-generic.wasm` exports static `shc_info()` metadata with the following normative contract:

- `abi`: `"0.2"`
- `name`: `"fhir-generic"`
- `fhirVersion`: `"any"` — pass-through across FHIR R4, R4B, R5, and R6.
- `bundleType`: `"any"` — preserves whatever `Bundle.type` the encoded Bundle carries (e.g. `"collection"`, `"document"`, `"searchset"`, `"transaction"`).
- `canonical`: `false` — non-canonical general-purpose baseline codec.
- `preserveOriginalIds`: `true` — declares the baseline opt-out exception permitting original `fullUrl` / `id` / `Reference.reference` values when encoded with `preserveIds: true`.
- `hasEncode`: `true` — exports both `shc_encode` (live Zstd-19 + embedded `fhir112k.dict`) and `shc_decode`.

## 2. Card Contents Shapes (`shc_encode` & `shc_decode`)

Both `shc_encode` and `shc_decode` use the single universal CODEC-ABI v0.2 card-contents JSON envelope `{ "bundle"?: <Bundle>, "shlink"?: {...} }` (at least one key required, no unknown or duplicate keys; bare top-level FHIR `Bundle` objects are rejected by `shc_encode` with `MALFORMED`).

`shc_decode` emits minified UTF-8 JSON based on the header flags (`has_bundle`, `has_shlink`):

| `has_bundle` | `has_shlink` | Emitted JSON |
|---|---|---|
| `1` | `0` | `{"bundle":<Bundle>}` (inner Bundle trimmed of outer whitespace, otherwise byte-identical to the encoded Bundle JSON). |
| `0` | `1` | `{"shlink":{...}}` |
| `1` | `1` | `{"bundle":<Bundle>,"shlink":{...}}` |

### Embedded Link JSON (`shlink`)

When `has_shlink == 1`, `shc2_codec_kit::shlink::emit_shlink_json` emits minified JSON with fixed key order:

```json
{"url":"https://...","key":"<43-char-unpadded-base64url>","exp":1775000000,"flag":"L","label":"..."}
```

- `url` and `key` are always present (`key` is the canonical 43-character unpadded base64url encoding of the 32 raw bytes).
- `exp` (unsigned integer), `flag` (string), and `label` (string) are emitted only when their respective presence bits are set.

## 3. Bundle Pass-Through Semantics

Unlike closed-model codecs, `fhir-generic` performs no clinical field mapping or terminology hydration on decode:

- Every JSON property, extension, narrative, contained resource, `Bundle.type`, `Bundle.meta`, `Bundle.identifier`, `Bundle.timestamp`, `Bundle.link`, and `Bundle.signature` encoded into the Bundle payload is emitted unchanged on decode.
- The decoder enforces only UTF-8 validity, RFC 8259 syntax, `MAX_JSON_DEPTH = 128`, `MAX_OUTPUT_BYTES = 16 MiB`, and the presence of root `"resourceType": "Bundle"` and `"entry": [...]`.

## 4. Reference Normalization (`prepareBundle`) & Baseline Exception

Per [`spec/codec-abi.md`](../../spec/codec-abi.md), standard SHC2 cards use absolute `resource:N` entry `fullUrl` values and `resource:N` internal references, with no positional requirement on `Patient` (document Bundles place their `Composition` at `entry[0]`).

### 4.1 Default Mode (`preserveIds: false`)

The reference encoder ([`prepare.ts`](prepare.ts)) rewrites any R4, R4B, R5, or R6 Bundle in two passes without mutating the caller's object:

1. **Pass 1 — Index internal targets:** For every `entry[i]` that has an object `resource`:
   - Records exact `entry[i].fullUrl` and its `/_history/<vid>`-stripped form.
   - If `fullUrl` is an HTTP(S) URL ending in `.../<ResourceType>/<id>` (with optional `/_history/<vid>`), extracts the server base prefix (`https://.../`) and relative key `<ResourceType>/<id>`.
   - If `fullUrl` has no `:` scheme (already relative), records its `/_history`-stripped, leading-`./`-stripped form.
   - If `resource.resourceType` and non-empty `resource.id` are strings, records `<resourceType>/<id>`.
   - Composes `<known-base-prefix><ResourceType>/<id>` for all collected base prefixes in the Bundle so full URLs sharing a server base resolve even when an entry used `urn:uuid:` or omitted `fullUrl`.
   - Any lookup key that maps to more than one entry index is marked ambiguous (`-1`) and never rewritten.
2. **Pass 2 — Rewrite entries and references:**
   - Sets `entry[i].fullUrl = "resource:" + i` for every entry with a `resource`.
   - Deletes top-level `entry[i].resource.id` (never modifying `contained[].id`).
   - Recursively walks every object and array inside each `entry[i].resource` and inside `Bundle.signature` (if present). Whenever an object has a string `reference` property that is not empty, does not start with `#` (contained reference), and does not already start with `resource:`, resolves it against the Pass 1 index (trying exact/relative match, `./`-stripped, `/_history/<vid>`-stripped, and known HTTP(S) base prefix stripping) and rewrites `reference` to `"resource:" + targetIndex`.
   - Leaves `#contained` references, unmatched external URLs, `Bundle.link`, `Bundle.meta`, `Bundle.type`, and `Bundle.timestamp` untouched.

### 4.2 Opt-Out Exception (`preserveIds: true`)

When an issuer must preserve original `fullUrl` values, resource `id` values, or relative/server-scoped `Reference.reference` strings (for example, to preserve existing FHIR digital signatures or server-assigned identifiers), it MAY pass `preserveIds: true` to `prepareBundle` (or pass `{ "bundle": <unmodified Bundle> }` directly to `fhir-generic.wasm` `shc_encode` via `encodeCodec` in [`src/host.ts`](../../src/host.ts)).

Because `fhir-generic` declares `"preserveOriginalIds": true` in `shc_info()`, hosts executing `validateBundle` allow non-`resource:N` `fullUrl` and relative internal references for `fhir-generic` outputs while enforcing strict `resource:N` conformance on all other codecs.
