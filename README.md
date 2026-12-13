# SMART Health Cards Lab

**What can someone carry to their next visit in a single QR code?** Try a week of home blood pressure readings, a six-lead ECG or a patient summary in the [card library](https://lab.smarthealth.cards/cards/). A card can also carry a SMART Health Link by itself, or a short summary and a link together.

[Open the hosted lab](https://lab.smarthealth.cards/) · [Follow one scan](docs/journey.md) · [Explore capacity](docs/explore.md) · [Review the evidence](docs/card-qr-results.md)

The hosted site may run a different revision. The format remains a proposal for technical review. Use fictional data. All demo signing keys are public.

## How it works

```text
                          Installed before scanning
                     decoder + Base + selected Packs
                                       │
                                       ▼
 Record, link   ──►   QR code   ──►   Reader
    or both           or file          ├─ check any authentication evidence
                                       ├─ recover inline data and inspect links
                                       └─ check clinical requirements locally
```

The issuer chooses what to include. A Pack helps a single FHIR codec predict recurring structures, codes and units. The reader installs the same data before scanning. The card carries the information needed to recover the selected content, including local additions and exact numeric spellings. Following a link or checking current issuer status may require a connection.

Issuers can also run [portable preparation steps](spec/preparation.md) to select a shorter record before encoding. The browser, CLI and Python example use the same optional WASM modules. Readers need only the codec and relevant Packs.

[Signing is optional](docs/security.md). Unsigned cards have a damage check only. For offline verification with a trusted key, a transitional ES384 signature fits many QR codes. ML-DSA-65 fits in a file or signs a shared list. [Scheduled binary snapshots and updates](spec/evidence.md) allow verification without contacting the issuer at scan time. A list request at scan time can identify the card.

A clinical definition answers a separate question. Does the record contain the facts required for this use? Both **open** and **strict** require the core. Strict adds reviewed limits. The reader [recognizes likely uses](docs/recognition.md) from the content and checks them locally, even without a profile declaration. A useful partial view can still fail the required core. A large record can pass every check and exceed one QR. Only an issuer can authorize a smaller selection before encoding. Try the [compact patient summary workflow](spec/compact-ips.md) to preview the changes and review a draft.

## Where to start

| I want to… | Try this |
|---|---|
| See what fits | Browse the nine clinical examples plus link-only and hybrid cards in the gallery. [Reproduce a QR boundary](docs/explore.md). |
| Inspect a record | Open a [patient summary](https://lab.smarthealth.cards/view/#ips-full). Expand **Profile** in the header for local results. Choose **FHIR** to inspect entries or **Protocol** for the bytes, Pack and **Run all profile checks**. See the [viewer plugin guide](docs/visualization-guide.md). |
| Issue or read a first card | [Run the CLI walkthrough](docs/quickstart.md) or [sign and scan two examples](docs/journey.md). |
| Define a new card | [Publish vaccination histories](tools/cards/example/README.md), with repeated doses, local codes and an independent test catalog. |
| Build an implementation | Start with the [protocol map](spec/overview.md), [FHIR encoding](spec/fhir-codec/SPEC.md), [Pack authoring](spec/fhir-codec/EXTENDING.md), [codec vectors](spec/fhir-codec/VECTORS.md) and [independent wire examples](spec/vectors/README.md). |
| Evaluate compression | Compare [unchanged records and prepared alternatives](docs/card-qr-results.md). Read the [publishing and installation guide](docs/card-ecosystem.md). |

Retired examples have an [exact card-body index](web/core/viewer/published-demos.json). The viewer offers the current example or the archived source for retired examples. It never applies the old card’s authentication to a replacement. This handoff covers the indexed demos only. For durable links to a current example, use a name such as [BP](https://lab.smarthealth.cards/view/#bp-smbp) or [the minimal cycle record](https://lab.smarthealth.cards/view/#cycle-log/minimal).

## Quick start

Use Bun 1.4+, Python 3, [Rust 1.99.1](rust-toolchain.toml) with the WebAssembly target, Binaryen 133 and the Brotli CLI. For a tooling-free first look use the hosted lab above. To try the lab locally, run these commands in the repository root.

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
bun install --frozen-lockfile
bun run wasm:build
bun run packs:build
bun run build
bun run serve 4173
```

Open [the gallery](http://localhost:4173/), [capacity lab](http://localhost:4173/explore/), [card workshop](http://localhost:4173/author/) or [reader](http://localhost:4173/view/). The catalog offers BP, IPS, insurance, dental, cycle tracking, ECG, glucose, growth and eye care. European IPS is an optional installation.

See [contributing](CONTRIBUTING.md) for checks and [offline builds](tools/repro/README.md) for the pinned toolchain. Keep temporary builds and measurements under the ignored disk-backed `.scratch/` directory.

## Repository layout

| Path | Purpose |
|---|---|
| `spec/fhir-codec/` | Normative Merkle v1 wire/object specification (`SPEC.md`), pack authoring guide (`EXTENDING.md`), test vectors (`VECTORS.md`), and standalone Python verifier (`check_vectors.py`) |
| `spec/`, `docs/` | Wire formats, reader behavior, security model, worked guides and measurements |
| `crates/shc2-merkle/` | Shared Rust FHIR encoder, decoder and Pack compiler |
| `crates/shc2-prepare/`, `preparation.json` | Optional issuer operations and their pinned WebAssembly modules |
| `src/` | TypeScript support for transport, authentication, Health Links, clinical checks, preparation, encoding and offline installation |
| `cards/`, `packs/` | Clinical requirements and separate declarative compression sources |
| `codecs/`, `registry.json` | FHIR profiles, examples and Compose helpers by card type. Registry pins for raw and FHIR |
| `verify/` | Policy-pinned FIPS 204 `ML-DSA-65` WASM verifier (`VERIFY-ABI v0.1`) and browser demo signer |
| `web/` | Unified React 19 + Zustand + Bun web app (`web/core/`, `web/stores/`, `web/components/`, `web/pages/{gallery,explore,author,compose,view,packs,import,static}/`, `web/site/`, built to `web/dist/` with `/packs/`, `/.well-known/shc2-packs/`, and `/wasm/`) |
| `scan-test/` | QR scan-density test harness |
| `tools/`, `measurements/` | Build scripts (`build-wasm.sh`), docs/schema/determinism checks, site data generators, and [current measurements](docs/card-qr-results.md). |
| `research/` | Scan-density and scanner evidence |

MIT license (adapted design assets under Apache 2.0; bundled fonts under SIL OFL — see [`LICENSE`](LICENSE)).
