# Hermetic Reproducible Builds (Nix-in-Docker)

This directory provides the **official offline release & audit build discipline** for SHC2 WASM codecs and generated binary assets, without slowing down fast native local development.

## Architecture

1. **Single cryptographic source of truth ([`flake.nix`](../../flake.nix) + [`flake.lock`](../../flake.lock)):**
   - Pins exact `rustc 1.99.1` + `wasm32-unknown-unknown` via `oxalica/rust-overlay` reading [`rust-toolchain.toml`](../../rust-toolchain.toml).
   - Pins exact Binaryen `wasm-opt version_133` by tarball SHA-256 (`2dc9c781…`).
   - Pins `bun`, `zstd`, `brotli`, and POSIX core tools by Nix derivation hash.
   - Pins all external build data inputs as Nix fixed-output derivations:
     - `hl7.fhir.r4.core#4.0.1` (`ebd7731d…`)
     - `hl7.terminology#7.5.0` (`c54ebe53…`)
     - `hl7.fhir.xver-extensions#0.1.0` (`f3bb9fa2…`)
     - `lookup-tables-v1.tar.gz` (`ee034e64…`, minimal canonical NDJSON lookup tables on GitHub Release `build-inputs-v1`)
2. **Nix-inside-Docker bridge ([`Dockerfile`](Dockerfile)):**
   - Starts from digest-pinned `nixos/nix@sha256:29fc5fe2…`.
   - Online prep stage materializes `/opt/shc2-env` (`flake.lock`), `/opt/build-inputs` (fixed-output derivations), and `/opt/cargo-cache` (`cargo fetch --locked` across all committed `Cargo.lock` files).
   - Build/verify runs in **`docker run --rm --network=none`** over a clean `git archive HEAD` snapshot.

## Commands

```bash
# Verify offline regeneration of pinned schema and terminology inputs + cross-directory bit-for-bit WASM builds
bun run wasm:repro:verify

# Rebuild both FHIR modules and verification modules offline into ./repro-out/
bash tools/repro/repro.sh --rebuild-all --out ./repro-out

# Or, if you already have Nix installed locally:
nix develop --command bun run determinism:check
```

## Reproduction boundary

The [input manifest](../assets-manifest.json) pins the exact bytes used by the Pack compiler. Offline verification rebuilds the catalog and both FHIR modules from these inputs and checks the release digests. The C4DIC vocabulary is a pinned binary. The original extraction procedure is unavailable.

The offline job separately regenerates the two public text dictionaries twice. The Docker package set produces repeatable files that differ from the committed dictionaries, including their decompressed contents. That check demonstrates repeatability within the container. It does not establish provenance of the committed dictionaries from those package tarballs. Regenerating or replacing either input requires reviewing the resulting catalog digests and repeating the measurements.
