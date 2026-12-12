# SMART Health Cards vNext Lab (`shc2`)

Experimental workbench for **unified Merkle-object FHIR QR compression** (`merkle-v1`), embedded SMART Health Links, and composable post-quantum (`ML-DSA-65`) authentication.

The [hosted lab](https://lab.smarthealth.cards/) may run a different revision. Build this proposal locally to inspect its results.

Start with [what fits and why](docs/proposal/results.md), the [design](docs/proposal/design.md) and [release decisions](docs/decisions.md). Explore the [comparison against main and v2](measurements/proposal-bench/report.md), [variation study](docs/proposal/perturbations.md) and [reproduction method](docs/proposal/bench-method.md). To add a card type, try the [independent authoring example](tools/cards/example/README.md).

This experimental catalog supports **blood pressure, patient summaries (IPS), insurance, dental charts, cycle tracking, ECG, continuous glucose monitoring, growth charts and eye exams**. Demo signing keys are public test keys.

Choose a card type. The issuer checks the Bundle against that type’s [clinical requirements](cards/README.md) and uses its [Pack](packs/catalog.json) to compress the record. One FHIR decoder handles every type. Readers install the data they need before scanning. Generic FHIR uses Base.

Both strict and open issuance require the same core facts. Open issuance also accepts additional information. Encoding preserves those additions. If a card is too large, an issuer can explicitly select a smaller Bundle and check it again. See the [QR measurements](docs/card-qr-results.md).

## Quick start

Requires **Bun 1.4+** (`python3` for normative Merkle v1 vector checks; Rust `wasm32-unknown-unknown` + `wasm-opt` to rebuild `shc2-merkle-{decode,encode}.wasm` and `MKV1` packs).

```sh
bun install --frozen-lockfile
bash tools/build-wasm.sh                                                       # build shc2-merkle-{decode,encode}.wasm + .br
bun run packs:build
cargo test --manifest-path crates/shc2-merkle/Cargo.toml --features pack-builder  # run Rust engine, pack-builder & zero-leakage audits
python3 -B spec/fhir-codec/check_vectors.py                                     # verify normative Merkle v1 test vectors from SPEC.md
bun run build                                                                  # build static site + /packs/ + /.well-known/shc2-packs/ into web/dist/
bun test                                                                       # run TypeScript unit & integration test suite
bun run typecheck                                                              # verify TypeScript types across src/, tools/, web/
bun run docs:check                                                             # verify registry pins, manifests, measurements, markers, terms & vectors
bun run dev                                                                    # HMR dev server for all web apps + web/dist/
```

Complete the site build before testing. The viewer and issuer import generated module digests. The persistent WASM build cache and sample measurement cache live under the ignored `.scratch/` directory. To keep temporary test and benchmark output off a RAM-backed `/tmp`, run `mkdir -p .scratch/tmp` and `export TMPDIR="$PWD/.scratch/tmp"` in the project root.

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
| `crates/shc2-merkle/` | Unified Rust Merkle v1 engine (`shc2-merkle-decode.wasm` & `shc2-merkle-encode.wasm`), `MKV1` pack compiler (`build_packs`), and zero-leakage / zero-domain-branch audits |
| `src/` | Reference TypeScript library: transport, card framing, auth, SHL resolver, Merkle WASM host (`merkle-wasm.ts`), content-addressed pack store (`merkle-store.ts`), issuer-side `prepare.ts` & `budget.ts`, static WASM audit, registry |
| `cards/`, `packs/` | Clinical requirements and issuer operations, plus separate declarative compression sources |
| `codecs/`, `registry.json` | FHIR profiles, examples and Compose helpers by card type. Registry pins for raw (id 1) and FHIR (id 2) |
| `verify/` | Policy-pinned FIPS 204 `ML-DSA-65` WASM verifier (`VERIFY-ABI v0.1`) and browser demo signer |
| `web/` | Unified React 19 + Zustand + Bun web app (`web/core/`, `web/stores/`, `web/components/`, `web/pages/{compose,view,explain,lab,import,static}/`, `web/site/`, built to `web/dist/` with `/packs/`, `/.well-known/shc2-packs/`, and `/wasm/`) |
| `scan-test/` | QR scan-density test harness |
| `tools/`, `measurements/` | Build scripts (`build-wasm.sh`), docs/schema/determinism checks, site data generators, and [compression comparisons](measurements/proposal-bench/report.md) |
| `research/` | Scan-density and scanner evidence |

MIT license (adapted design assets under Apache 2.0; bundled fonts under SIL OFL — see [`LICENSE`](LICENSE)).
