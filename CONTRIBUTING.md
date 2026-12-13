# Contributing

Install Bun 1.4 or later, the [pinned Rust toolchain](rust-toolchain.toml) with its WebAssembly target, Binaryen 133 (`wasm-opt`), Python 3 and the Brotli CLI. The optional scan tests use `zbarimg`. Build the generated modules and Pack store before running integration tests.

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
bun install --frozen-lockfile
bun run wasm:build
bun run prepare:test
bun run packs:build
bun run build
bun run typecheck
cargo test --release --locked --manifest-path crates/shc2-merkle/Cargo.toml --features pack-builder
bun test --timeout 600000
bun tools/check-packs.ts --site
bun run docs:check
bun tools/site-qa/check-site.ts
```

Use `bun run dev` for the interactive lab. Keep synthetic example data separate from public compression sources. Never include patient data in a Pack, fixture or benchmark.

## Reproduce the public journeys

After the build, install Chromium at `/usr/bin/chromium` and put `zbarimg` on the path. Use a short checkout path for Chromium’s Unix sockets. The [browser exercises](docs/review/compose.md) run against a local server on a free port.

```sh
for check in explore author clinical evidence check-issuer access scan-signed
do
  bun "tools/site-qa/$check.ts" || exit 1
done
```

The [vector walkthrough](spec/vectors/README.md) covers the separate Python reader and its optional cryptography dependencies. [Replaying the baselines](docs/review/baseline.md) requires the Git history and two older builds.

## Propose a card type

Follow the [author workflow](docs/making-a-codec.md). Start with requirements and examples. A new card type can use Base immediately. Publishing specialty compression data requires evidence across independent inputs and an explicit offline installation plan. Run `bun run card:example "$(mktemp -d)/demo"` to try independent publication.

## Revise the codec or catalog

1. Edit [Pack JSON](packs/) for compression knowledge. Edit the [shared engine](crates/shc2-merkle/) only for general mechanisms. Include escape cases, numeric spelling tests and evidence that a new mechanism improves a representative corpus.
2. Rebuild the modules and Packs. For a deliberate release change, refresh `registry.json` with `bun run packs:pin` and review the digest changes. Refresh the [measurements](docs/proposal/bench-method.md) with `bun tools/proposal-bench/run.ts current`, run `bun run cards:audit-catalog` and `bun run cards:bench`, and review the QR regressions.
3. Keep the [wire specification](spec/fhir-codec/SPEC.md) and [conformance vectors](spec/fhir-codec/VECTORS.md) synchronized. Update the [decisions](docs/decisions.md) for changes in policy. Use `bun run docs:gen` to regenerate marked tables.
4. Run the checks above and `bun run determinism:check`. See [offline reproduction](tools/repro/README.md) for the isolated build.

The example-specific FSH projects under `codecs/` have their own design-time tests. Use `bun run profiles:check` with the HL7 validator for those projects. Their profiles are separate from the two generated Bundle profiles for each card type.

## Updating issuer preparation

Edit the [operation definitions](crates/shc2-prepare/definitions) and [Rust code](crates/shc2-prepare/src) together. Run `bun run prepare:build` to rebuild only those modules. Review the behaviors and update `preparation.json` using `bun run prepare:pin` for deliberate changes. Run `bun run prepare:test`, `bun run cards:bench` and the [Python example](spec/preparation.md). Preparation pins are independent of the codec and Pack registry.
