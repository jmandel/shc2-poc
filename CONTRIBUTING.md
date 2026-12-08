# Contributing

Standing: Guide

How to build, test, regenerate derived artifacts, follow the documentation rules, and submit a codec to this repository.

## 1. Prerequisites

- **Bun** 1.4 or later (runs TypeScript directly, test runner, site builder, and doc generators).
- **`zbarimg`** (from `zbar-tools`) for `bun demo.ts` and QR scan integration tests.
- **Rust toolchain (`stable`) with `wasm32-unknown-unknown`** — only required when rebuilding WebAssembly codecs or the verifier. Built `.wasm` binaries are committed so JS/TS and site work requires only Bun.

## 2. Common commands

### Run tests and end-to-end checks

```sh
bun test                              # run all repository unit & integration tests
cd codecs/cycle-log && bun test       # run cycle-log model, profile, and codec tests
bun demo.ts                           # encode, draw QR, scan with zbarimg, decode, compare
bun run docs:check                    # verify registry pins, manifests, measurements, markers, terms, vectors
```

### Build the static site

```sh
bun run build                         # builds the complete static site into web/dist/
bun run dev                           # starts Bun HMR dev server for all 5 interactive apps
```

Deployment to `https://lab.smarthealth.cards/` is automated on pushes to `main` via [`.github/workflows/pages.yml`](.github/workflows/pages.yml) (runs `bun run build` and publishes `web/dist`).

## 3. Regenerating derived artifacts

Never edit generated outputs by hand. Regenerate them from source whenever their inputs change:

| Artifact | Generator command | Notes |
|---|---|---|
| `codecs/<name>/<name>.wasm` | `bash codecs/<name>/rust/build.sh` | Rebuilds one codec WASM module (every codec has its own `rust/build.sh`). Update `registry.json` `sha256` if a registered codec changes. |
| `verify/ml-dsa-65.wasm` | Build crate under `verify/rust/` | Update `ML_DSA_65_WASM_SHA256` in `verify/verifier.ts` only when deliberately rotating the pinned verifier. |
| `crates/shc2-codec-kit/src/strpool_tables.rs` | `bun tools/build-strpool-tables.ts` | Rebuilds `HUFF_LENGTHS` and the 8 KiB / 32 KiB held-out clinical preset DEFLATE dictionaries. |
| `crates/shc2-termpack/` binary pack | `bun tools/build-termpack.ts` | Rebuilds the `TPK1` clinical terminology pack. |
| `codecs/fhir-generic/` Zstd dictionary | `bun tools/train-fhir-dict.ts` | Re-trains the 112 KiB multi-version FHIR Zstd dictionary. |
| `codecs/<name>/codec.json`, `measurements/codecs.json`, and `<!-- gen:... -->` blocks | `bun run docs:gen` | Runs `tools/gen-docs.ts --write` to update manifests, live measurements, and generated Markdown tables. |

After any rebuild or doc edit, always run `bun run docs:gen` followed by `bun run docs:check`.

## 4. Documentation rules (enforced by `bun run docs:check`)

Every contribution to `spec/`, `docs/`, `README.md`, or `codecs/*/` MUST follow these seven rules:

1. **One home per fact.** Normative wire layouts and protocol rules live only in `spec/` (or a codec's `FORMAT.md` / `MAPPING.md`). Other pages link to them instead of copying them.
2. **Measured facts are generated.** Never hand-type WASM byte sizes, SHA-256 digests, memory maxima, card sizes, QR versions, or sample counts in prose. Use `<!-- gen:... -->` markers (`gen:registry`, `gen:all-codecs`, `gen:demo-cards`, `gen:codec-identity:<name>`, `gen:sizes:<name>`) and run `bun run docs:gen`.
3. **No history in normative text.** Write `spec/` and `FORMAT.md` as the current state only. Record all protocol, ABI, registry, and model changes in [`CHANGELOG.md`](CHANGELOG.md), and settled architectural rationale in [`docs/decisions.md`](docs/decisions.md).
4. **Spec examples are executable test vectors.** Every wire example belongs in [`spec/vectors/`](spec/vectors/) or `codecs/<name>/vectors/` as JSON verified automatically by `bun run docs:check`.
5. **One-line standing header.** Every document opens with its standing (`Standing: Normative · Version 0.2`, `Standing: Explanation`, `Standing: Guide`, `Standing: Evidence`, or `Standing: Reference`).
6. **One word per thing.** Follow the canonical terms in [`spec/overview.md`](spec/overview.md) and [`web/site/shared/terms.ts`](web/site/shared/terms.ts). `bun run docs:check` rejects retired terminology.
7. **Thin site pages.** Site landing pages introduce, embed generated data or live demos, and link to `spec/` and `docs/` rather than restating normative text.

## 5. Codec admission checklist

Before proposing a new codec (hash-addressed or registered in `registry.json`), read the three authoring guides ([`docs/making-a-codec.md`](docs/making-a-codec.md), [`docs/model-dts-guide.md`](docs/model-dts-guide.md), and [`docs/visualization-guide.md`](docs/visualization-guide.md)) and verify every applicable requirement from [`spec/codec-abi.md`](spec/codec-abi.md) and [`spec/registry.md`](spec/registry.md):

### Required for every codec (`canonical: false` or `canonical: true`)

- [ ] Single WebAssembly 1.0 module with **zero imports**, **no start section**, **no exception tags**, and **integer-only opcodes** (passing `auditWasm(bytes, { mode: "codec" })` with 0 violations).
- [ ] Single unshared 32-bit linear memory declaring a maximum `<= 1,024` pages (`64 MiB`) for default mobile web viewer compatibility.
- [ ] Exports `memory`, `shc_alloc`, `shc_decode`, and `shc_info` (plus optional `shc_encode`), with no unexpected exports.
- [ ] `shc_info()` returns valid JSON declaring `abi: "0.2"`, `name`, `version`, `fhirVersion`, `bundleType`, `canonical`, and (only for non-canonical baseline codecs that preserve original Bundle IDs) `preserveOriginalIds`.
- [ ] **Total and fuzz-tested:** returns status `0..3` without trapping on empty, truncated, boundary, and random inputs.
- [ ] **Bounded and deterministic:** documented worst-case memory/output bounds; byte-for-byte identical output across runs.
- [ ] Output satisfies the `CODEC-ABI v0.2` output contract (`resource:N` `fullUrl`s and resolved internal references unless `preserveOriginalIds: true`).
- [ ] Follows the fixed codec directory layout (`README.md`, `FORMAT.md`, `MAPPING.md`, `examples/`, `vectors/`, generated `codec.json`).
- [ ] If registered in `registry.json`, includes a valid 64-character lowercase hex `sha256` pin matching the committed `.wasm`.

### Additionally required for canonical codecs (`canonical: true`)

- [ ] Publishes a closed typed input model (`model.d.ts` and derived JSON Schema) and complete `FORMAT.md` + `MAPPING.md`.
- [ ] `shc_encode` refuses unrepresentable models with `MALFORMED` rather than dropping or approximating data.
- [ ] **Canonical round-trip verified:** every example and test vector encodes and decodes cleanly, and re-encoding decoded data reproduces identical bytes; non-canonical inputs are rejected with `MALFORMED`.
- [ ] `preserveOriginalIds` is NOT set to `true`.
