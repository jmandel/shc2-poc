# SMART Health Cards vNext Lab (`shc2`)

Experimental workbench for **unified Merkle-object FHIR QR compression** (`merkle-v1`), embedded SMART Health Links, and composable post-quantum (`ML-DSA-65`) authentication.

Live demo: **https://lab.smarthealth.cards/**

A QR code carries compact bytes in decimal numeric mode (`shc2:/<digits>`). On the receiving device, SHC2 runs **one fixed `~212 KiB` (Brotli) open-spec lossless decoder WASM** (`shc2-merkle-decode.wasm`, registered `id: 3`) paired with **permissionless, content-addressed pure-data `MKV1` knowledge packs** (`manifest`, `schema`, versioned atomic per-CodeSystem `vocab`s, `prior`, `table`, `view`, `dict`) — **zero arbitrary WASM execution per card** — plus the built-in zero-WASM `raw` identity (`id: 1`) for arbitrary binary bytes or conventional UTF-8 FHIR JSON. Optional issuer-side `prepare()` and domain thinning operate cleanly upstream of lossless encoding, and optional post-quantum (`ML-DSA-65`) or transitional (`ES384`) authentication wrappers (`0x80 0x00`) are verified *before* any payload is decoded.

> **Status:** Experimental prototype — not a production standard. All sample records are synthetic and demo signing keys are public test keys.

## Unified Merkle v1 Architecture (`SH2` / `MKV1`)

- **One fixed, auditable decoder (`~212 KiB` Brotli):** `shc2-merkle-decode.wasm` (`726,060 B` raw / `216,757 B` Brotli-11) contains **zero domain-specific branches, clinical constants, or IG URLs**. Every card carries a 32-byte SHA-256 manifest digest (or short alias) referencing immutable pure-data `MKV1` objects.
- **Permissionless pure-data knowledge packs:** Anyone can author and publish a domain or regional overlay pack (`vocab`, `prior`, `table`, `view`, `dict`, `manifest`) as static SHA-256-verified blobs at `<iss>/.well-known/shc2-packs/<sha256>.bin` and `/packs/<sha256>.bin` (with `/packs/catalog.json`). Readers fetch missing objects by hash, verify `SHA-256(bytes) == hash`, and cache them permanently.
- **Shared atomic CodeSystems + tiny overlays:** Across all 15 shipped manifests (14 specialty domains + `ips_eu` regional overlay), the content-addressed store contains **90 `MKV1` objects** totaling **`8,345.9 KiB`** = **`8,219.0 KiB` (~8.2 MB) shared atomic CodeSystems** (LOINC, SNOMED CT, RxNorm, CVX, ICD-10, UCUM, THO) + only **`126.9 KiB` (~127 KiB) combined domain overlays**.
- **100% lossless round-trip by construction:** Every projection, dictionary lookup, relational table rule, numeric predictor, and static declarative view is backed by a lossless residual or `structural_diff` / `apply_patch` fallback (`683/683` cold-disk SHA-256 lossless round-trips verified across 91 corpus bundles + 70 cross-domain checks).
- **Optional upstream `prepare()` & domain thinning:** Reference shortening (`resource:N`), metadata cleanup, and budget-aware clinical thinning (`src/prepare.ts`, `src/budget.ts`) run strictly on the issuer side before lossless Merkle encoding, keeping the decoder universal and lossless.

## Verified 14-Domain / 91-Bundle Benchmark (`measurements/merkle-v1.json`)

All **14/14 specialty domains** beat the legacy `fhir-generic` v3 baseline (`0.14×–0.92×` of `fg-v3`) with **683/683 lossless cold-disk round-trips** (91 corpus bundles + 70 cross-domain checks). Native release latency across all 91 bundles: encode median **19.70 ms** (p95 **171.03 ms**), decode median **1.94 ms** (p95 **32.97 ms**).

| Domain | Alias | N | Overlay `.br` | `fg-v3` (B) | Legacy Bespoke (B) | **A0 (B)** | **A4 32B (B)** | A4 1B (B) | A4(32)/`fg-v3` | A4(32)/Besp | Enc ms | Dec ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `ips-full` | 1 | 6 | 25.42 KB | 1,669.5 | 764.5 | 1,788.5 | **765.5** | 734.5 | **0.46×** | 1.00× | 18.97 | 2.46 |
| `dental-chart` | 3 | 4 | 8.04 KB | 1,557.5 | 314.0 | 3,317.0 | **429.5** | 398.5 | **0.28×** | 1.37× | 21.83 | 7.02 |
| `cycle-log` | 4 | 20 | 9.20 KB | 1,920.0 | 744.5 | 1,697.5 | **876.0** | 845.0 | **0.46×** | 1.18× | 93.78 | 16.51 |
| `ecg-strip` | 5 | 9 | 3.91 KB | 2,025.0 | 1,835.0 | 2,044.0 | **1,868.0** | 1,837.0 | **0.92×** | 1.02× | 17.80 | 1.12 |
| `cgm-agp` | 6 | 5 | 3.62 KB | 2,014.0 | 1,449.0 | 2,204.0 | **1,692.0** | 1,661.0 | **0.84×** | 1.17× | 96.91 | 24.21 |
| `pgx-cpic` | 7 | 5 | 20.78 KB | 1,861.0 | 119.0 | 2,076.0 | **261.0** | 230.0 | **0.14×** | 2.19× | 18.01 | 1.58 |
| `bp-smbp` | 8 | 4 | 5.47 KB | 1,244.5 | 451.0 | 1,234.0 | **718.0** | 687.0 | **0.58×** | 1.59× | 27.69 | 4.63 |
| `cied-implant` | 9 | 4 | 6.61 KB | 1,450.0 | 417.0 | 1,603.0 | **737.0** | 706.0 | **0.51×** | 1.77× | 18.41 | 1.83 |
| `adi-polst` | 10 | 5 | 6.38 KB | 1,042.0 | 466.0 | 1,043.0 | **690.0** | 659.0 | **0.66×** | 1.48× | 18.38 | 1.51 |
| `insurance-card` | 11 | 5 | 6.59 KB | 971.0 | 386.0 | 1,081.0 | **589.0** | 558.0 | **0.61×** | 1.53× | 19.50 | 1.48 |
| `eye-exam` | 12 | 6 | 7.52 KB | 909.5 | 379.0 | 1,005.0 | **527.0** | 496.0 | **0.58×** | 1.39× | 18.39 | 1.94 |
| `oncology-mcode` | 13 | 5 | 9.03 KB | 1,404.0 | 526.0 | 1,500.0 | **782.0** | 751.0 | **0.56×** | 1.49× | 20.59 | 1.56 |
| `growth-chart` | 14 | 4 | 4.11 KB | 726.5 | 295.0 | 706.0 | **435.0** | 404.0 | **0.60×** | 1.47× | 17.88 | 2.23 |
| `genetic-pedigree` | 15 | 4 | 7.36 KB | 1,300.0 | 528.0 | 1,476.0 | **1,152.5** | 1,121.5 | **0.89×** | 2.18× | 39.66 | 2.38 |
| `fhir-generic` (open-world) | — | 5 | — | 286.0 | — | **309.0** | 340.0 (base) | — | — | — | 16.29 | 1.18 |

- **Regional EU IPS overlay (`ips_eu`, alias `2`, `2.86 KiB` delta):** `mikko-virtanen-eu-ips` compresses from `1,485 B` (`ips`) to `1,480 B` (`-5 B`) with zero code changes.

## Quick start

Requires **Bun 1.4+** (`python3` for normative Merkle v1 vector checks; Rust `wasm32-unknown-unknown` + `wasm-opt` to rebuild `shc2-merkle-{decode,encode}.wasm` and `MKV1` packs).

```sh
bash tools/build-wasm.sh                                                       # build shc2-merkle-{decode,encode}.wasm + .br
cargo test --manifest-path crates/shc2-merkle/Cargo.toml --features pack-builder  # run Rust engine, pack-builder & zero-leakage audits
python3 -B spec/merkle-v1/check_vectors.py                                     # verify normative Merkle v1 test vectors from SPEC.md
bun test                                                                       # run TypeScript unit & integration test suite
bun run typecheck                                                              # verify TypeScript types across src/, tools/, web/
bun run docs:check                                                             # verify registry pins, manifests, measurements, markers, terms & vectors
bun run build                                                                  # build static site + /packs/ + /.well-known/shc2-packs/ into web/dist/
bun run dev                                                                    # HMR dev server for all web apps + web/dist/
```

## Documentation map

- **Merkle v1 specification ([`spec/merkle-v1/`](spec/merkle-v1/SPEC.md)):**
  [`SPEC.md`](spec/merkle-v1/SPEC.md) · [`EXTENDING.md`](spec/merkle-v1/EXTENDING.md) · [`VECTORS.md`](spec/merkle-v1/VECTORS.md) · [`check_vectors.py`](spec/merkle-v1/check_vectors.py)
- **Core protocol specifications ([`spec/`](spec/overview.md)):**
  [`overview`](spec/overview.md) · [`transport`](spec/transport.md) · [`card`](spec/card.md) · [`auth`](spec/auth.md) · [`linked-records`](spec/linked-records.md) · [`reader`](spec/reader.md) · [`registry`](spec/registry.md) · [`codec-abi`](spec/codec-abi.md) · [`vectors/`](spec/vectors/)
- **Explanations & authoring guides ([`docs/`](docs/)):**
  [`security.md`](docs/security.md) · [`decisions.md`](docs/decisions.md) · [`making-a-codec.md`](docs/making-a-codec.md) · [`model-dts-guide.md`](docs/model-dts-guide.md) · [`visualization-guide.md`](docs/visualization-guide.md)
- **Project guides:** [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CHANGELOG.md`](CHANGELOG.md)

## Repository layout

| Path | Purpose |
|---|---|
| `spec/merkle-v1/` | Normative Merkle v1 wire/object specification (`SPEC.md`), pack authoring guide (`EXTENDING.md`), test vectors (`VECTORS.md`), and standalone Python verifier (`check_vectors.py`) |
| `spec/`, `docs/` | Core SHC2 transport, card framing, auth, linked-records, reader, registry specifications, security model, and architecture decisions |
| `crates/shc2-merkle/` | Unified Rust Merkle v1 engine (`shc2-merkle-decode.wasm` & `shc2-merkle-encode.wasm`), `MKV1` pack compiler (`build_packs`), benchmark harness (`bench_merkle`), and zero-leakage / zero-domain-branch audits |
| `src/` | Reference TypeScript library: transport, card framing, auth, SHL resolver, Merkle WASM host (`merkle-wasm.ts`), content-addressed pack store (`merkle-store.ts`), issuer-side `prepare.ts` & `budget.ts`, static WASM audit, registry |
| `codecs/`, `registry.json` | Domain schemas (`model.d.ts`, `model.schema.json`), closed FHIR R4 profiles (`profiles/`), sample bundles (`examples/`), format/mapping docs, and `registry.json` pinning built-in `raw` (`id: 1`) and unified `shc2-merkle` (`id: 3`) |
| `verify/` | Policy-pinned FIPS 204 `ML-DSA-65` WASM verifier (`VERIFY-ABI v0.1`) and browser demo signer |
| `web/` | Unified React 19 + Zustand + Bun web app (`web/core/`, `web/stores/`, `web/components/`, `web/pages/{compose,view,explain,lab,import,static}/`, `web/site/`, built to `web/dist/` with `/packs/`, `/.well-known/shc2-packs/`, and `/wasm/`) |
| `scan-test/` | QR scan-density test harness |
| `tools/`, `measurements/` | Build scripts (`build-wasm.sh`), docs/schema/determinism checks, site data generators, and verified Merkle v1 measurements (`measurements/merkle-v1.json`) |
| `research/` | Scan-density and scanner evidence |

MIT license (adapted design assets under Apache 2.0; bundled fonts under SIL OFL — see [`LICENSE`](LICENSE)).
