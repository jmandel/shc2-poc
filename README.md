# SMART Health Cards vNext Lab (`shc2`)

Experimental workbench for **unified Merkle-object FHIR QR compression** (`merkle-v1`), embedded SMART Health Links, and composable post-quantum (`ML-DSA-65`) authentication.

Live demo: **https://lab.smarthealth.cards/**

A QR code carries compact bytes in decimal numeric mode (`shc2:/<digits>`). On the receiving device, SHC2 runs **one fixed `~226 KiB` (Brotli) open-spec single-coder Dremel + PPMD lossless decoder WASM** (`shc2-merkle-decode.wasm`, registered `id: 2`, zero Brotli on cards) paired with **permissionless, content-addressed pure-data `MKV1` knowledge packs** (`manifest`, `schema`, versioned atomic per-CodeSystem `vocab`s, `prior`, `table`, `view`, `text_model`) — **zero arbitrary WASM execution per card** — plus the built-in zero-WASM `raw` identity (`id: 1`) for arbitrary binary bytes or conventional UTF-8 FHIR JSON. Optional issuer-side `prepare()` and domain thinning operate cleanly upstream of lossless encoding, and optional post-quantum (`ML-DSA-65`) or transitional (`ES384`) authentication wrappers (`0x80 0x00`) are verified *before* any payload is decoded.

> **Status:** Experimental prototype — not a production standard. All sample records are synthetic and demo signing keys are public test keys.

## Card authoring experiment

[Start with a core shape and FHIR example](cards/README.md) to generate open and strict profiles, check issuer inputs and test optional Bundle thinning. The [QR report](docs/card-qr-results.md) compares all 14 specialty families, regional IPS and generic controls. It uses the current branch and full viewer framing. The historical Merkle v1 measurements below describe an earlier build.

## Unified Merkle v1 Architecture (`SH2` / `MKV1`)

- **One fixed, auditable single-coder decoder (`~226 KiB` Brotli, zero Brotli on cards):** `shc2-merkle-decode.wasm` (`767,512 B` raw / `231,302 B` Brotli-11; full `shc2-merkle-encode.wasm` is `940,423 B` raw / `281,620 B` Brotli-11) unifies Dremel columnar shredding, numeric/calendar/spatial predictors, and Pass-1-warmed Order-0..5 PPMD in ONE 32-bit range coder with **zero domain-specific branches, clinical constants, or IG URLs**. Every card carries a 32-byte SHA-256 manifest digest (or short alias) referencing immutable pure-data `MKV1` objects.
- **Permissionless pure-data knowledge packs:** Anyone can author and publish a domain or regional overlay pack (`vocab`, `prior`, `table`, `view`, `text_model`, `manifest`) as static SHA-256-verified blobs at `<iss>/.well-known/shc2-packs/<sha256>.bin` and `/packs/<sha256>.bin` (with `/packs/catalog.json`). Readers fetch missing objects by hash, verify `SHA-256(bytes) == hash`, and cache them permanently.
- **Shared atomic CodeSystems + public-lexicon `TextModelObj` + tiny overlays:** Across all 15 shipped manifests (14 specialty domains + `ips_eu` regional overlay), the content-addressed store contains **90 `MKV1` objects** totaling **`8,193.7 KiB`** = **`8,065.7 KiB` (~8.1 MB) shared atomic CodeSystems + `345.4 KiB` zero-leakage `TextModelObj`** (LOINC, SNOMED CT, RxNorm, CVX, ICD-10, UCUM, THO) + only **`128.0 KiB` combined domain overlays**.
- **100% lossless round-trip by construction:** Every projection, dictionary lookup, relational table rule, numeric predictor, and static declarative view is backed by a lossless residual or `structural_diff` / `apply_patch` fallback (`683/683` cold-disk SHA-256 lossless round-trips verified across 91 corpus bundles + 70 cross-domain checks).
- **Optional upstream `prepare()` & domain thinning:** Reference shortening (`resource:N`), metadata cleanup, and budget-aware clinical thinning (`src/prepare.ts`, `src/budget.ts`) run strictly on the issuer side before lossless Merkle encoding, keeping the decoder universal and lossless.

## Verified 14-Domain / 91-Bundle Benchmark (`measurements/merkle-v1.json`)

All **14/14 specialty domains** beat the legacy `fhir-generic` v3 baseline (`0.13×–0.91×` of `fg-v3`) with **683/683 lossless cold-disk round-trips** (91 corpus bundles + 70 cross-domain checks, grand sum **`74,322 B`** across 91 cards). Native release latency across all 91 bundles: encode median **4.07 ms** (p95 **195.08 ms**), decode median **1.84 ms** (p95 **38.28 ms**).

| Domain | Alias | N | Overlay `.br` | `fg-v3` (B) | Legacy Bespoke (B) | **A0 (B)** | **A4 32B (B)** | A4 1B (B) | A4(32)/`fg-v3` | A4(32)/Besp | Enc ms | Dec ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `ips-full` | 1 | 6 | 25.43 KB | 1,669.5 | 764.5 | 1,729.0 | **673.0** | 642.0 | **0.40×** | 0.88× | 4.82 | 2.61 |
| `dental-chart` | 3 | 4 | 8.04 KB | 1,557.5 | 314.0 | 1,922.5 | **390.0** | 359.0 | **0.25×** | 1.24× | 7.81 | 7.62 |
| `cycle-log` | 4 | 20 | 9.21 KB | 1,920.0 | 744.5 | 1,568.0 | **811.0** | 780.0 | **0.42×** | 1.09× | 95.02 | 22.14 |
| `ecg-strip` | 5 | 9 | 3.92 KB | 2,025.0 | 1,835.0 | 2,011.0 | **1,840.0** | 1,809.0 | **0.91×** | 1.00× | 2.61 | 0.73 |
| `cgm-agp` | 6 | 5 | 3.70 KB | 2,014.0 | 1,449.0 | 2,085.0 | **1,616.0** | 1,585.0 | **0.80×** | 1.12× | 98.48 | 32.39 |
| `pgx-cpic` | 7 | 5 | 20.79 KB | 1,861.0 | 119.0 | 2,043.0 | **249.0** | 218.0 | **0.13×** | 2.09× | 4.06 | 1.11 |
| `bp-smbp` | 8 | 4 | 5.62 KB | 1,244.5 | 451.0 | 1,156.0 | **653.5** | 622.5 | **0.53×** | 1.45× | 12.17 | 4.48 |
| `cied-implant` | 9 | 4 | 6.68 KB | 1,450.0 | 417.0 | 1,468.0 | **639.0** | 608.0 | **0.44×** | 1.53× | 3.27 | 1.77 |
| `adi-polst` | 10 | 5 | 6.44 KB | 1,042.0 | 466.0 | 1,024.0 | **654.0** | 623.0 | **0.63×** | 1.40× | 2.30 | 1.80 |
| `insurance-card` | 11 | 5 | 6.82 KB | 971.0 | 386.0 | 920.0 | **464.0** | 433.0 | **0.48×** | 1.20× | 1.74 | 0.96 |
| `eye-exam` | 12 | 6 | 7.66 KB | 909.5 | 379.0 | 895.0 | **436.0** | 405.0 | **0.48×** | 1.15× | 4.19 | 1.84 |
| `oncology-mcode` | 13 | 5 | 9.33 KB | 1,404.0 | 526.0 | 1,363.0 | **667.0** | 636.0 | **0.48×** | 1.27× | 2.06 | 1.35 |
| `growth-chart` | 14 | 4 | 4.12 KB | 726.5 | 295.0 | 651.0 | **399.5** | 368.5 | **0.55×** | 1.35× | 3.49 | 1.70 |
| `genetic-pedigree` | 15 | 4 | 7.42 KB | 1,300.0 | 528.0 | 1,116.0 | **749.5** | 718.5 | **0.58×** | 1.42× | 4.58 | 2.23 |
| `fhir-generic` (open-world) | — | 5 | — | 286.0 | — | **261.0** | 292.0 (base) | — | — | — | 0.73 | 0.72 |

- **Regional EU IPS overlay (`ips_eu`, alias `2`, `2.87 KiB` delta):** `mikko-virtanen-eu-ips` compresses from `1,348 B` (`ips`) to `1,345 B` (`-3 B`) with zero code changes.

## Quick start

Requires **Bun 1.4+** (`python3` for normative Merkle v1 vector checks; Rust `wasm32-unknown-unknown` + `wasm-opt` to rebuild `shc2-merkle-{decode,encode}.wasm` and `MKV1` packs).

```sh
bash tools/build-wasm.sh                                                       # build shc2-merkle-{decode,encode}.wasm + .br
cargo test --manifest-path crates/shc2-merkle/Cargo.toml --features pack-builder  # run Rust engine, pack-builder & zero-leakage audits
python3 -B spec/fhir-codec/check_vectors.py                                     # verify normative Merkle v1 test vectors from SPEC.md
bun test                                                                       # run TypeScript unit & integration test suite
bun run typecheck                                                              # verify TypeScript types across src/, tools/, web/
bun run docs:check                                                             # verify registry pins, manifests, measurements, markers, terms & vectors
bun run build                                                                  # build static site + /packs/ + /.well-known/shc2-packs/ into web/dist/
bun run dev                                                                    # HMR dev server for all web apps + web/dist/
```

## Documentation map

- **Merkle v1 specification ([`spec/fhir-codec/`](spec/fhir-codec/SPEC.md)):**
  [`SPEC.md`](spec/fhir-codec/SPEC.md) · [`EXTENDING.md`](spec/fhir-codec/EXTENDING.md) · [`VECTORS.md`](spec/fhir-codec/VECTORS.md) · [`check_vectors.py`](spec/fhir-codec/check_vectors.py)
- **Core protocol specifications ([`spec/`](spec/overview.md)):**
  [`overview`](spec/overview.md) · [`transport`](spec/transport.md) · [`card`](spec/card.md) · [`auth`](spec/auth.md) · [`linked-records`](spec/linked-records.md) · [`reader`](spec/reader.md) · [`registry`](spec/registry.md) · [`codec-abi`](spec/codec-abi.md) · [`vectors/`](spec/vectors/)
- **Explanations & authoring guides ([`docs/`](docs/)):**
  [`security.md`](docs/security.md) · [`decisions.md`](docs/decisions.md) · [`making-a-codec.md`](docs/making-a-codec.md) · [`visualization-guide.md`](docs/visualization-guide.md)
- **Project guides:** [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CHANGELOG.md`](CHANGELOG.md)

## Repository layout

| Path | Purpose |
|---|---|
| `spec/fhir-codec/` | Normative Merkle v1 wire/object specification (`SPEC.md`), pack authoring guide (`EXTENDING.md`), test vectors (`VECTORS.md`), and standalone Python verifier (`check_vectors.py`) |
| `spec/`, `docs/` | Core SHC2 transport, card framing, auth, linked-records, reader, registry specifications, security model, and architecture decisions |
| `crates/shc2-merkle/` | Unified Rust Merkle v1 engine (`shc2-merkle-decode.wasm` & `shc2-merkle-encode.wasm`), `MKV1` pack compiler (`build_packs`), benchmark harness (`bench_merkle`), and zero-leakage / zero-domain-branch audits |
| `src/` | Reference TypeScript library: transport, card framing, auth, SHL resolver, Merkle WASM host (`merkle-wasm.ts`), content-addressed pack store (`merkle-store.ts`), issuer-side `prepare.ts` & `budget.ts`, static WASM audit, registry |
| `codecs/`, `registry.json` | One folder per Pack: an About-this-Pack `README.md`, closed FHIR R4 profiles (`profiles/`), sample cards (`examples/`) and Compose helpers (`from-bundle.ts`, `budget.ts`); the built-in `raw` codec's `FORMAT.md`; and `registry.json` pinning built-in `raw` (`id: 1`) and unified `fhir` (`id: 2`) |
| `verify/` | Policy-pinned FIPS 204 `ML-DSA-65` WASM verifier (`VERIFY-ABI v0.1`) and browser demo signer |
| `web/` | Unified React 19 + Zustand + Bun web app (`web/core/`, `web/stores/`, `web/components/`, `web/pages/{compose,view,explain,lab,import,static}/`, `web/site/`, built to `web/dist/` with `/packs/`, `/.well-known/shc2-packs/`, and `/wasm/`) |
| `scan-test/` | QR scan-density test harness |
| `tools/`, `measurements/` | Build scripts (`build-wasm.sh`), docs/schema/determinism checks, site data generators, and verified Merkle v1 measurements (`measurements/merkle-v1.json`) |
| `research/` | Scan-density and scanner evidence |

MIT license (adapted design assets under Apache 2.0; bundled fonts under SIL OFL — see [`LICENSE`](LICENSE)).
