# Publishing compression knowledge

Standing: Guide

The [card definition](../../cards/README.md) describes clinical requirements. A Pack predicts common representations to save bytes. A prediction that misses still has to preserve the issuer’s value. A prediction that hits establishes no clinical assertion.

## Source

A minimal source file named `plan.json` could contain

```json
{
  "id": "plan",
  "roles": { "patient": "Patient" },
  "predict": {
    "Bundle.type": ["collection"],
    "CarePlan.intent": ["plan"],
    "CarePlan.subject": [{"$ref": "patient"}]
  }
}
```

Each path maps to an ordered array of candidate **values**. A candidate for an array-valued field is itself an array. For example, see the profile URL predictions in [blood pressure](../../packs/bp-smbp.json). Use a role for a reference whose actual identifier varies between records.

The [compiler](../../crates/shc2-merkle/src/pack_builder.rs) accepts JSON and rejects unknown source fields. `systems` selects shared terminology. `concepts`, `urls`, `prefixes`, and `phrases` provide additional public terms. Use `weights` for expected frequencies and `tables` for repeated relationships. [Dental](../../packs/dental-chart.json) illustrates indexed data. Avoid patient names, sample identifiers, and complete sample narratives. Treat all published objects as public.

## Compile and distribute

Save the example in a directory with a `catalog.json` containing `["plan"]`. Run from the repository root, substituting that directory for `$sources`.

```sh
output=$(mktemp -d)
cargo run --release --locked --manifest-path crates/shc2-merkle/Cargo.toml \
  --features pack-builder --bin build_packs -- "$output" . "$sources"
```

The compiler writes a manifest index and content-addressed objects. The source list determines build order. A source may use `extends` to name an earlier Pack, as [European IPS](../../packs/ips_eu.json) does with [IPS](../../packs/ips.json). The card identifies the compiled result with a full SHA-256 digest. Base is implicit in the pinned codec.

Distribute the pinned decoder, Base and reachable objects for each supported Pack before scanning. [The installer](../../src/pack-catalog.ts) verifies dependencies and isolates offline reads. For the lab release, run `bun run packs:build`, then `bun run packs:pin` with the matching WASM modules, and review the new hashes. Use `bun run cards:audit-catalog` to check offline decoding.

Every lab card type has one default Pack. Installing `ips-full` supports standard IPS. Installing `ips-eu` additionally supports the optional regional encoding. Only choose that encoding when readers have opted in. Both encode the same European example. [Measurements](../../measurements/pack-catalog.json) include both so the cost of this option stays visible.
