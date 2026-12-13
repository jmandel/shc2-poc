# Publish a vaccination history

A fictional society wants to carry repeated doses, dates and mixed terminology. It starts with a [core definition](core.json) and [four doses](doses.json) adapted from the lab’s generic example. Two records share a CVX code and one has an additional local code. The society can publish the definition without changing the nine shared defaults.

## Draft the clinical contract

From the repository root after the [local build](../../../README.md#quick-start), run the following. These commands write only into a fresh work directory.

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
work=$(mktemp -d)
ex=tools/cards/example
bun run card draft "$ex/core.json" "$ex/doses.json" > "$work/shape.json"
bun run card check "$work/shape.json" strict "$ex/doses.json"
bun run card publish "$work/shape.json" "$work/profiles"
bun run card encode "$work/shape.json" strict "$ex/doses.json" "$work/doses.bin" base
```

Each item in `requires` has a stable `key`, a reader-facing `human` message and a FHIRPath `expression`. Try editing the message for `recorded-dose`. Its generated constraint key remains `card-vaccination-history-recorded-dose`. Use the [same structure](../../../cards/README.md#rule-format) for strict-only rules in `closure.rules`.

Inspect `recognize` in the draft. The tool derives `[{"resource":"Immunization"}]` from the unconditional dose requirement. One Immunization makes this definition worth checking. It cannot establish completion, identity or dates. A reader can install `shape.json` and run [recognition](../../../docs/recognition.md) without installing a renderer, declaring a Bundle profile or obtaining the society’s optional Pack. In the browser workshop the signal is shown alongside the result for the definition being edited. The public viewer has nine installed definitions and does not install the exercise automatically.

Read the two generated StructureDefinitions. The open definition requires one named patient and at least one completed dose. Each dose must reference that patient and have a date and a vaccine identified by a system and code. A local coding can come first. No particular CVX concept is required. Strict mode adds the reviewed field, extension and coding-system constraints. It still allows several codings from the permitted systems. The draft permits Bundle metadata so declaring a profile remains optional. Review the generated restrictions before publishing, especially when an example contains unusual fields.

## Test a proposed Pack independently

Use the [Immunization differential](Immunization.json) and the [small example expansion](kinds.json) to suggest predictions. The [publisher](run.ts) loads the published definition into a local reader and verifies that all four fixtures are recognized, including the record whose dose date is missing. Its report records evidence and conformance separately. The publisher reviews those suggestions and adds the patient relationship. It builds a test catalog, then compares the proposed Pack with Base. The second input is the separate [42-dose history](../../../codecs/fhir-generic/examples/childhood-immunizations-2020.json). Neither its fields nor its strings were used to draft the definition. Both inputs are lab examples. This exercise tests independence from the central build, with no claim of independent clinical evaluation.

```sh
bun run card:suggest "$work/shape.json" "$ex/Immunization.json" "$ex/kinds.json" > "$work/draft.json"
bun run card:example "$work/demo"
cmp "$work/draft.json" "$work/demo/suggested.json"
bun run card:publish "$work/shape.json" "$work/demo/publication/pack.json" "$work/replica"
pin=$(bun -e 'console.log(require(process.argv[1]).release)' "$work/demo/report.json")
bun run card encode "$work/shape.json" open "$work/demo/open.json" "$work/trial.bin" --publication "$work/replica" "$pin"
cmp "$work/trial.bin" "$work/demo/open.bin"
bun run card:offline decode "$work/replica" "$work/trial.bin" "$pin"
bun run card:offline install "$work/base"
bun run card:offline decode "$work/base" "$work/doses.bin"
```

The final positional Pack name in `card encode` normally selects a shared build. Use `--publication` with a pinned directory when testing a proposed Pack on your own inputs. A successful test gives no assurance of support by ordinary readers.

Inspect `demo/publication/` for the reviewed shape, both profiles, Pack source, release, decoder and reachable objects. The pin identifies the exact decoding release. Distribute it independently of the files and the card. The script checks exact decoding, a wrong pin, both issuance modes and separate generic issuance. The compiler receives only this society's Pack source. No central registry, shared Pack or reader code changes are needed.

| Test input | Test Pack | Base | Outcome |
|---|---:|---:|---|
| Four doses | 244 B | 185 B | Strict and open |
| Separate childhood history | 875 B | 711 B | Open, additional patient fields |
| Local code first and decimal extension | 273 B | 209 B | Open, preserves `1.2500` |
| One date replaced by “Date unknown” | Refused | 217 B | Neither mode, generic operation only |

**Publish the shape and use Base.** The proposed Pack loses on all three eligible inputs. The full digest adds 31 bytes relative to Base, and this small Pack also lacks some shared knowledge. Asking readers to install it would increase both card and installation size. Collect more independent evidence before proposing a shared Pack.

## Check the profiles separately

Set `FHIR_VALIDATOR_JAR` to an installed HL7 validator and run `python3 tools/cards/example/validate.py "$work/demo"`. Version 7.0.6 agreed with all eight expected profile outcomes on R4 4.0.1 with terminology service disabled and extension policy set to allow the example URL. The validator adds profile declarations to temporary copies only. Its default extension policy can reject an unregistered local URL independently. Resolve the extension definition before exchanging real records.
