#!/usr/bin/env bash
# Host entrypoint for the hermetic Nix-in-Docker reproducible WASM & asset build.
#
# Usage:
#   bash tools/repro/repro.sh [--verify | --rebuild-all] [--dirty] [--no-build-image]
#
# By default, exports a clean `git archive HEAD` snapshot (pass --dirty to test uncommitted
# local edits) and executes tools/repro/offline-verify.sh inside `docker run --network=none`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
IMAGE_TAG="${SHC2_REPRO_IMAGE:-shc2-repro:latest}"

MODE="--verify"
DIRTY=0
BUILD_IMAGE=1
OUT_HOST=""

while [ $# -gt 0 ]; do
  case "$1" in
    --verify) MODE="--verify"; shift ;;
    --rebuild-all) MODE="--rebuild-all"; shift ;;
    --dirty) DIRTY=1; shift ;;
    --no-build-image) BUILD_IMAGE=0; shift ;;
    --out) OUT_HOST="$2"; shift 2 ;;
    *) echo "error: unknown option $1" >&2; exit 2 ;;
  esac
done

cd "$REPO_ROOT"

if [ "$BUILD_IMAGE" -eq 1 ]; then
  echo "Building/caching hermetic Nix-in-Docker image ($IMAGE_TAG)..."
  docker build --platform linux/amd64 -f tools/repro/Dockerfile -t "$IMAGE_TAG" .
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/shc2-repro-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

if [ "$DIRTY" -eq 1 ]; then
  echo "Creating snapshot of current working tree (--dirty)..."
  tar --exclude='.git' --exclude='node_modules' --exclude='web/dist' --exclude='web/generated' --exclude='.claude' --exclude='.scratch' --exclude='target' -cf "$TMP_DIR/src.tar" .
else
  echo "Creating clean git archive HEAD snapshot..."
  git archive --format=tar HEAD > "$TMP_DIR/src.tar"
fi

DOCKER_ARGS=(
  run --rm
  --platform linux/amd64
  --network=none
  -v "$TMP_DIR/src.tar:/src.tar:ro"
)

if [ -n "$OUT_HOST" ]; then
  mkdir -p "$OUT_HOST"
  DOCKER_ARGS+=(-v "$(cd "$OUT_HOST" && pwd):/out")
fi

echo "Running offline verification inside --network=none container..."
docker "${DOCKER_ARGS[@]}" "$IMAGE_TAG" -c "mkdir -p /work/repo && tar -xf /src.tar -C /work/repo && bash /work/repo/tools/repro/offline-verify.sh $MODE"
