# Hermetic Nix-inside-Docker reproducible build image for SHC2 WASM codecs & assets.
#
# Stage 1 (image build — online, hash-pinned via flake.lock + Cargo.lock):
#   - Evaluates flake.nix / flake.lock into /opt/shc2-env (rustc 1.99.1 + wasm32-unknown-unknown,
#     Binaryen wasm-opt 133, bun, zstd, brotli, coreutils, tar, gzip).
#   - Fetches & SHA-256-verifies all external data inputs via Nix fixed-output derivations into
#     /opt/build-inputs (hl7.fhir.r4.core#4.0.1, hl7.terminology#7.5.0,
#     hl7.fhir.xver-extensions#0.1.0, and lookup-tables-v1.tar.gz).
#   - Pre-fetches every crates.io dependency across all Cargo.lock files into /opt/cargo-cache.
#
# Stage 2 (runtime — executed with `docker run --rm --network=none`):
#   - Compiles assets and WASM binaries completely offline from a clean source snapshot.

FROM nixos/nix@sha256:29fc5fe207f159ceb0143c25c19c774062fee02ce5eda118f3067547b3054894

RUN mkdir -p /etc/nix /opt && \
    printf '%s\n' \
      'experimental-features = nix-command flakes' \
      'sandbox = false' \
      'filter-syscalls = false' \
      >> /etc/nix/nix.conf

WORKDIR /flake-src
COPY flake.nix flake.lock rust-toolchain.toml ./

# 1. Materialize the exact pinned toolchain & pinned external build inputs from flake.lock
RUN nix build --no-update-lock-file --out-link /opt/shc2-env path:/flake-src#repro-env && \
    nix build --no-update-lock-file --out-link /opt/build-inputs path:/flake-src#build-inputs

ENV PATH="/opt/shc2-env/bin:${PATH}" \
    CARGO_HOME="/opt/cargo-cache" \
    FHIR_PACKAGE_CACHE="/opt/build-inputs/fhir-packages" \
    SHC2_TERMPACK_JSON="/opt/build-inputs/tables.ndjson" \
    LC_ALL="C" \
    TZ="UTC" \
    SOURCE_DATE_EPOCH="0" \
    BINARYEN_CORES="1" \
    CARGO_INCREMENTAL="0"

# 2. Pre-fetch all locked crates.io dependencies for every Rust workspace in the repo
WORKDIR /cargo-prefetch
COPY crates ./crates
COPY codecs ./codecs
COPY verify ./verify

RUN set -euo pipefail; \
    mkdir -p /opt/cargo-cache; \
    for lock in $(find /cargo-prefetch -name Cargo.lock | LC_ALL=C sort); do \
      manifest="$(dirname "$lock")/Cargo.toml"; \
      echo "Fetching locked crates for $manifest"; \
      cargo fetch --locked --manifest-path "$manifest"; \
    done; \
    rm -rf /cargo-prefetch /flake-src

ENV CARGO_NET_OFFLINE="true"

WORKDIR /work
ENTRYPOINT ["/opt/shc2-env/bin/bash"]
