# Reference implementation

Standing: Guide

The [wire specification](fhir-codec/SPEC.md) defines decoding. The [authoring guide](fhir-codec/EXTENDING.md) explains how to write compression data. This page maps those operations to the lab.

## One engine

The Rust crate [shc2-merkle](../crates/shc2-merkle/src/) builds three programs from the same format definitions.

| Program | Inputs and output |
|---|---|
| Native `build_packs` | Reads [catalog sources](../packs/catalog.json) and [pinned binary inputs](../tools/assets-manifest.json). Writes immutable objects and an index. |
| Decoder WASM | Takes the SH2 payload and verified local objects. Returns the card contents as UTF-8 JSON. |
| Encoder WASM | Exposes the decoder operations plus `shc2_encode` and `shc2_last_breakdown`. Takes the final JSON text and one manifest choice. |

The compiler imports the R4 schema, standard vocabularies, public text and the insurance terminology input in `assets.rs`. It resolves author JSON in `pack_builder.rs` and checks the result in `pack_check.rs`. Each manifest contains the complete ordered list of object references. Readers share an object when the hashes match.

The [ABI](codec-abi.md) lives in `lib.rs`. The engine shares column and coding decisions between reading and writing. See `engine.rs`, `dremel.rs`, `numeric.rs`, `range.rs` and `text_ppm.rs`. The division between `predict.rs` and `view.rs` separates predictions of present members from reversible changes to entry layout. Neither validates a card type.

## Build and verify

Run from the repository root after installing the [prerequisites](../CONTRIBUTING.md).

```sh
bun run wasm:build
bun run packs:build
bun tools/check-packs.ts
bun run cards:audit-catalog
bun run docs:check
```

The check installs every declared Pack into an offline reader. It verifies the decoder digest and compares the set of objects reachable from the pinned manifests with files in the generated store. After a site build, `bun tools/check-packs.ts --site` checks both public mirrors and the release file.

When deliberately revising a release, use `bun run packs:pin` after building, then regenerate the [measurements](../CONTRIBUTING.md#revise-the-codec-or-catalog), vectors and documentation. Verify the result in a clean build. Never change a pin to make a failed verification disappear.

## Issuer and reader

Publish [recognition signals](../docs/recognition.md) and Pack preferences with a lab definition. A reader can identify a likely use from resource types and coded content. Test the same Bundle with Base and a specialty Pack. Local clinical requirements should agree even if a tie between eligible views is resolved differently.

Use [the issuer](../src/card-issuer.ts) to check a selected Bundle against its [shape](../src/card-shape.ts). Named operations on a copy of the Bundle are explicit. An [ordering recipe](../cards/order/README.md) requires issuer authorization. Encoding a supplied Bundle does not run a projection or a budget loop.

[Offline provisioning](../src/pack-catalog.ts) takes a release and a list of supported types. It returns a decoder isolated from the installation source. The [worked example](../tools/cards/example/README.md) publishes a separate release using the same functions and verifies it with a fresh reader.
