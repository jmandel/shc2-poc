# Publish a card type independently

This fictional specialty society publishes a software example. It carries a placeholder activity and makes no treatment recommendation. The exercise leaves the shared registry and catalog untouched.

From the repository root, install the dependencies and build the WASMs as in the [quick start](../../../README.md#quick-start). Then run

```sh
work=$(mktemp -d)
bun run card:example "$work/demo"
pin=$(bun -e 'console.log(require(process.argv[1]).release)' "$work/demo/report.json")
bun run card:offline decode "$work/demo/publication" "$work/demo/open.bin" "$pin"
```

The [script](run.ts) drafts the closure from [plan.json](plan.json) and [core.json](core.json). It uses a public [CarePlan differential](CarePlan.json) and [expanded ValueSet](kinds.json) to propose the Pack. Review adds a patient reference and a category prediction. The example obtains the pin from the local build report. Distribute that pin through a trusted channel independently of the card and downloaded files.

Inspect `publication/` for the reviewed shape, open and strict StructureDefinitions, Pack source, release, selected dependencies, decoder and immutable objects. The release hash pins the decoding catalog. Manage the clinical artifact version and trust separately. The sibling files are test materials, including the original suggestions, input JSON, three unsigned cards and a size report.

To try a different authoring tool or review the suggestions by hand, run these stages independently.

```sh
ex=tools/cards/example
bun run card draft "$ex/core.json" "$ex/plan.json" > "$work/shape.json"
bun run card:suggest "$work/shape.json" "$ex/CarePlan.json" "$ex/kinds.json" > "$work/draft.json"
# Edit the draft, or use the reviewed example from the earlier run.
bun run card:publish "$work/shape.json" "$work/demo/publication/pack.json" "$work/reviewed"
```

The publisher uses the native compiler with the supplied source as its entire input catalog. It verifies the compiled Base against the pinned Base and exports only reachable objects. No registration, Rust changes or reader-specific aliases are involved.

## What this example proves

| Input | Independent Pack | Base | Result |
|---|---:|---:|---|
| Original | 94 B | 80 B | Strict issuance succeeds |
| Local coding first and an extension | 123 B | 106 B | Strict fails, open succeeds and preserves `1.2500` |
| Missing activity | Refused | 93 B | Open fails, generic issuance is an explicit separate operation |

These are unsigned card sizes. The script checks exact decoding, rejects a mismatched release pin and also reports QR versions with 40 bytes reserved. It compares Base only for publication research.

**Use Base for this example.** The new Pack saves payload bytes, but the full manifest digest costs more than those savings. A society can publish its clinical definition today and gain evidence from independent records before asking anyone to install another Pack.

## Cross-check the clinical claim

Use the unwrapped `bundle` from each output JSON file. Load both generated StructureDefinitions, `CarePlan.json` and `kinds.json` as the implementation guide. With HL7 validator 7.0.6, FHIR 4.0.1 and `-tx n/a -extension any`, the open profile accepts the original and enriched Bundles and rejects the missing activity. The strict profile rejects both changed Bundles. The validator also reports narrative and terminology warnings. This checks profile behavior without external terminology validation.

The validator's default extension policy can independently reject the fictional local extension. For interoperability testing, supply the extension definition or explicitly allow it. A reader still has to understand any modifier that affects clinical interpretation.
