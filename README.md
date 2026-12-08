# SMART Health Cards vNext Lab (`shc2`)

Experimental workbench for portable, zero-import WebAssembly QR codecs, embedded SMART Health Links, and composable post-quantum (`ML-DSA-65`) authentication.

Live demo: **https://lab.smarthealth.cards/**

A QR code carries compact bytes in decimal numeric mode (`shc2:/<digits>`). On the receiving device, either the built-in zero-WASM `raw` identity (`id: 1`, arbitrary binary bytes or conventional UTF-8 FHIR JSON) or a sandboxed WebAssembly **codec** speaks `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` card contents across all 16 shipped codecs — 2 registered baselines (`raw` id `1` and `fhir-generic` id `2`) plus 14 hash-addressed domain codecs governed by closed FHIR R4 derivative profiles (mirrored in `model.d.ts` and `model.schema.json`), with zero server involvement for offline cards and optional post-quantum issuer authentication (`0x80 0x00` hash-listed or signed wrappers) checked *before* any codec runs.

> **Status:** Experimental prototype — not a production standard. All sample records are synthetic and demo signing keys are public test keys.

## Quick start

Requires **Bun 1.4+** (`zbarimg` optional for QR scan tests; Rust `wasm32-unknown-unknown` only to rebuild `.wasm` modules).

```sh
bun test                    # run test suite
bun run docs:check          # verify registry pins, manifests, measurements, markers, terms & vectors
bun run profiles:check      # validate closed FHIR R4 profiles, FSH StructureDefinitions & round-trip conformance
bun demo.ts                 # end-to-end encode -> QR -> zbarimg scan -> decode
bun run build               # build static site into web/dist/
bun run dev                 # HMR dev server for all 5 React+Zustand apps + web/dist/
```

## Documentation map

- **Normative specifications ([`spec/`](spec/overview.md)):**
  [`overview`](spec/overview.md) · [`transport`](spec/transport.md) · [`card`](spec/card.md) · [`codec-abi`](spec/codec-abi.md) · [`registry`](spec/registry.md) · [`codec-kit`](spec/codec-kit.md) · [`auth`](spec/auth.md) · [`linked-records`](spec/linked-records.md) · [`reader`](spec/reader.md) · [`vectors/`](spec/vectors/)
- **Explanations & authoring guides ([`docs/`](docs/)):**
  [`security.md`](docs/security.md) · [`decisions.md`](docs/decisions.md) · [`making-a-codec.md`](docs/making-a-codec.md) · [`model-dts-guide.md`](docs/model-dts-guide.md) · [`visualization-guide.md`](docs/visualization-guide.md)
- **Project guides:** [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CHANGELOG.md`](CHANGELOG.md)

## Repository layout

| Path | Purpose |
|---|---|
| `spec/`, `docs/` | Normative protocol specs, executable test vectors, security model, architecture decisions, and codec authoring guides |
| `src/` | Reference TypeScript library: transport, card framing, auth, SHL resolver, codec host, Worker sandbox, static WASM audit, registry |
| `crates/` | Shared `#![no_std]` Rust crates: `shc2-fhir-engine` (v3 Pure-Spec Tier-1 + 3-Hook Pocket Card engine), `shc2-codec-kit` (`strpool`, packed `shlink`, `fhir_bundle`, `wasm_abi`, bit I/O, DEFLATE), and `shc2-termpack` (`TPK1`) |
| `codecs/`, `registry.json` | 16 shipped codecs: 2 registered baselines (built-in `raw` id `1`, `fhir-generic` id `2`) and 14 hash-addressed domain codecs with pinned SHA-256 manifests (`codec.json`) |
| `verify/` | Policy-pinned FIPS 204 `ML-DSA-65` WASM verifier (`VERIFY-ABI v0.1`) and browser demo signer |
| `web/` | Unified React 19 + Zustand + Bun web app (`web/core/`, `web/stores/`, `web/components/`, `web/pages/{compose,view,explain,lab,import,static}/`, `web/site/`, `web/build.ts`, `web/dev.ts`, built to `web/dist/`) |
| `scan-test/` | QR scan-density test harness |
| `tools/`, `measurements/` | Generators (`docs:gen`, `docs:check`, `gen-site-data.ts`, dictionary & table builders) and live codec measurements |
| `research/` | Scan-density and scanner evidence |

MIT license (adapted design assets under Apache 2.0; bundled fonts under SIL OFL — see [`LICENSE`](LICENSE)).
