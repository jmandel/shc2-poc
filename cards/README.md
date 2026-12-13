# Author a card from one FHIR shape

This is an experimental issuer workflow. The [nine lab shapes](.) are small R4 Bundle contracts over the existing synthetic examples. Each JSON file is the single editable source for a card type. Two derived FHIR StructureDefinitions describe the open and strict modes. Both use the ordinary FHIR codec. The [QR report](../docs/card-qr-results.md) shows the effect of the existing Packs and optional content selection.

Each published shape includes a title, its associated Pack names and [recognition signals](../docs/recognition.md). Test the signals against independent inputs, including those without Bundle profile declarations. The reader uses them to select checks. The generated StructureDefinitions contain the clinical constraints. For instance, both IPS Packs use the same clinical definition. Base needs no separate definition.

An optional issuer ordering convention can accompany a shape. [Cycle log order v1](order/README.md) includes the rule, addresses, tie handling, refusal conditions and test vector. Publishing that individual shape copies the convention beside its profiles. The decoder never uses these files.

## Give entries local addresses

When you control the Bundle, put it in final order first. Assign each entry a zero-based decimal address, give its resource the matching string ID, and use the full address in references such as `{"reference":"resource:0"}`.

```json
{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}}
```

This Patient gives a self-recorded cycle log a subject without asserting a name, birth date or external identifier. Each clinical definition can require additional information.

The [FHIR codec](../spec/fhir-codec/SPEC.md#4-card-format) requires the pair for every outer Bundle entry using the `resource` scheme, including generic FHIR, strict and open issuance. Use lowercase `resource:` and 1–64 decimal digits without leading zeros. The codec validates the ID, omits it on the wire, and restores it from the URL. Missing or mismatched IDs fail issuance. This is a codec rule specific to these addresses, independent of profile matching.

Filtering can leave gaps. Keep `resource:7` paired with `"7"` wherever the entry lands. To renumber a set, update IDs, URLs and references together during explicit [Bundle preparation](order/README.md). Existing UUID and HTTP addresses can stay as supplied.

## Try a card outside the catalog

For the complete independent publication and offline reader demonstration, follow the [worked example](../tools/cards/example/README.md).

Use Bun with the dependencies installed. Encoding needs the generated WASM and Pack files from the [repository setup](../README.md#quick-start). Drafting and validation work without building the codec. Run from the repository root.

```sh
work=$(mktemp -d)
sample=tools/cards/example/doses.json
bun run card draft tools/cards/example/core.json "$sample" > "$work/shape.json"
bun run card check "$work/shape.json" strict "$sample"
bun run card publish "$work/shape.json" "$work/profiles"
bun run card encode "$work/shape.json" strict "$sample" "$work/doses.bin"
```

The fictional society in this example supplied a [minimal definition](../tools/cards/example/core.json) and an [illustrative Bundle](../tools/cards/example/doses.json). It uses repeated vaccine doses with both CVX and local codes. The result is useful as a software test only. No registration or specialty Pack is needed. The publish command writes files locally. The encode command writes an unsigned binary card, verifies the round trip, and reports viewer QR size at level L. A null size means it exceeds V40.

## Author and review

1. Give the card an id, canonical URL base, version, and Bundle type. List each essential fact in the nonempty `requires` array. An empty result fails. Select required codings by system and code anywhere in the array.
2. Pass one or more synthetic strict examples to `draft`. It proposes a closure from their union. Review the list before adopting it. Remove incidental features and add legitimate optional fields absent from the samples. Treat the resulting shape as the maintained source. New issuer inputs cannot expand it.
3. Review the generated open profile and the strict profile that inherits it. Automatic closure covers the Bundle and entry resource types, their direct fields and choice types, ordinary extension URLs and CodeableConcept coding systems. Add `closure.rules` for stricter FHIRPath checks such as a specific nested cardinality. For instance, `entry.resource.ofType(Immunization).all(vaccineCode.coding.count() <= 2)` allows up to two codings per dose. Additional codings using an already allowed system otherwise remain possible.
4. Test strict examples, open examples with additions, and examples missing each required fact. Include a dense case and records from independent producers when possible. Review raw and framed sizes. Publish both profiles and examples together with any useful measurements, reusable thinning recipes and optional Pack references.

Authors can generate the same JSON from other modeling tools. This prototype includes an example-driven draft path and direct shape editing. It does not convert arbitrary implementation guides or infer clinical requirements. Use trusted author input. The local checker assumes base-valid R4 and executes the generated Bundle invariants. Run a FHIR validator and any required terminology or IG checks separately. The new profiles have distinct canonicals from the lab's older FSH profiles. Matching a shape does not establish conformance to those other profiles. No profile claim is added to the payload automatically.

### Rule format

Use the same object structure in `requires` and the optional `closure.rules` array. For example, this rule from the [vaccination definition](../tools/cards/example/core.json) requires a recorded dose.

```json
{
  "key": "recorded-dose",
  "human": "At least one recorded dose",
  "expression": "entry.resource.ofType(Immunization).exists()"
}
```

- `key` is a stable identifier unique across both arrays. Start with a lowercase letter and use lowercase letters, digits and single hyphens between words. The compiler reserves `auto-` for generated constraints.
- `human` is the message shown to a reader or issuer. Labels can repeat or change without changing rule identity.
- `expression` is a FHIRPath expression evaluated on the Bundle. A single Boolean true passes.

Publishing prefixes the rule key with `card-{id}-`. For example, the rule above becomes `card-vaccination-history-recorded-dose` in the open StructureDefinition. Reordering rules leaves their keys unchanged. The strict profile inherits open constraints and adds its own.

## Issuer control

`strict` requires all checks. `open` accepts additional information while requiring the same core. Failure stops issuance. To send unrelated data, use the existing generic FHIR encoder separately. A Pack affects the size of a record independently of either mode. For a cataloged use, `encode` looks up one recommended Pack from the [shared catalog](../src/pack-catalog.ts). Other uses default to Base. Supply `base` or a local Pack name as the last argument for an explicit override. A null `offlineRelease` means the override falls outside the shared support promise for this use.

## Prepare offline support

Each card type has one default Pack. The release pins the decoder, Base and the full digest of each Pack. For IPS, choose `ips-full` for standard support or `ips-eu` to include both standard and European encodings. An issuer can assume only standard IPS support unless a reader opts into the European Pack. Independent Packs can be distributed separately.

The site build emits the release document at `packs/releases/<sha256>.json`. The CLI pins one release through its software distribution. Install into a new directory, keep that directory with the matching reader version, and use a separate directory when changing releases. This prototype has no automatic release migration. The browser viewer still supports its existing on-demand behavior.

```sh
work=$(mktemp -d)
bun run card:offline install "$work/reader" bp-smbp
bun run card encode cards/bp-smbp.json strict codecs/bp-smbp/examples/minimal-7d.json "$work/bp.bin"
bun run card:offline decode "$work/reader" "$work/bp.bin" > "$work/decoded.json"
```

Use no use names to install just Base or use `all` to include every shared Pack. The installer takes the generated local assets as its source. The reader verifies them and disconnects before reading a card. The offline CLI accepts unsigned cards only. Offline payload decoding makes no promise about authentication or resolving linked records.

Run `bun run cards:audit-catalog` to measure the preloaded object sets and check offline decoding against the original samples. The [catalog measurements](../measurements/pack-catalog.json) compare each Pack to Base. With the current assets, Base takes 2.21 MB, BP including Base takes 7.57 MB, and the full catalog takes 8.34 MB. Add 884,478 bytes for the raw decoder. These are stored file sizes, excluding filesystem overhead and runtime memory.

Thinning is a separate, explicit step. For example, this synthetic CGM experiment changes the sampling cadence. Inspect the receipt and the resulting FHIR before choosing whether to encode it.

```sh
work=$(mktemp -d)
input=codecs/cgm-agp/examples/libre-14d.json
bun run card thin cards/cgm-agp.json "$input" "$work/selected.json" thin-15m-uniform
bun run card check cards/cgm-agp.json strict "$work/selected.json"
bun run card encode cards/cgm-agp.json strict "$work/selected.json" "$work/cgm.bin" cgm-agp
```

The [demo recipes](../tools/cards/recipes.ts) use strict lab input. Compose and the CLI run the same [optional WASM operations](../spec/preparation.md). Each receives unsigned Bundle text and returns a draft, a receipt and review warnings. Untouched numbers retain their spelling. The CLI keeps the envelope and link outside the module. Issuers can supply [their own steps](../src/card-issuer.ts). The CLI refuses object-only steps when a JSON round trip would change numeric precision. An oversized card never triggers automatic edits.

The preview checks local entry identity collisions, missing resource-index references and loss of previously resolved full URLs, including relative references with a REST base. It cannot establish general FHIR graph equivalence, evaluate clinical implications or validate every prior profile claim. Review any identifiers, attestations, narratives, summaries, time ranges and metadata affected by editing. Authorizing changes, tagging subsets where applicable and signing the final result belong to the issuer.

## Reproduce the catalog

```sh
bun run cards:profiles
bun test src/card-shape.test.ts
bun run cards:bench
```

The first command emits 18 files in `web/generated/card-profiles/`. To validate those artifacts with an installed HL7 Validator, run the following with its path in `FHIR_VALIDATOR_JAR`.

```sh
java -Xmx3g -jar "$FHIR_VALIDATOR_JAR" web/generated/card-profiles \
  -ig web/generated/card-profiles -version 4.0.1 -tx n/a
```

The benchmark compares the Base Pack, specialty Packs, richer inputs, and authorized demonstration alternatives. See the [results](../docs/card-qr-results.md) and [individual measurements](../measurements/card-shapes.json). The example set informed the draft closures, so these numbers demonstrate representation on this corpus. Independent held-out data would be needed to estimate generalization.

## Check issuer, reader and profile behavior

After building the site, run these independent integration checks. Install Chromium, ZBar (`zbarimg`) and the HL7 Validator first. The Validator reads its local R4 package cache and `FHIR_VALIDATOR_JAR`. Set `KEEP_VALIDATOR_FILES=1` to retain the large OperationOutcome reports. The display comparison reads the local baseline commit.

```sh
bun tools/cards/validate-pairs.ts
bun tools/site-qa/compare-display.ts
bun tools/site-qa/check-issuer.ts
bun tools/site-qa/scan-signed.ts
```

The generated constraints and complete FHIR conformance have separate outcomes. The profile check selects the smallest example in each family, a second insurance example and a synthetic control. Temporary copies declare the profile under test in Bundle.meta.profile. The script tests the original, a local Patient extension and a second Patient under both modes. The local checks and HL7 Validator 7.0.6 agreed on the named profile constraints in all 66 cases using FHIR 4.0.1 with `-tx n/a -extension any`. The extension passed open mode and failed strict mode. The second patient failed both. A separate run without the extension override rejected the unregistered local extension in all 11 open-profile examples. An issuer can publish the extension definition or configure an appropriate validation policy. Permitting all extensions was an experimental control.

Two insurance records also triggered errors outside those constraints. With C4DIC 2.0.0-ballot installed, the minimal pharmacy example claims a Patient profile requiring gender and omits it. A synthetic copy with gender set to unknown passed. The HDHP example had unresolved C4DIC code-system URLs and organization profile errors. The benchmark records remain unchanged. Inspect the full validator result before claiming conformance to other profiles. An offline run without a terminology server cannot establish full terminology conformance.

The BP and IPS projection pilot retained all 9,935 previous output values across ten example Bundles. The views now expose source entry indices. Unsupported modifiers and ambiguous patient scopes direct readers to inspect the source.

The [current assessment](../docs/review/assessment.md) records the release used for the latest checks. The timing measurements below are historical and used the earlier catalog at `5b46ee537bc98fbb303683b8e199caec710fa44c22dfec0a35c05b85aa6facee`. The Chromium check uses a 375 px viewport. It forces a validation timeout and retry, checks author guidance and explicit order and thinning review, and rejects corrupt Pack objects and a mismatched decoder. With networking disabled, an IPS-only reader reported the unavailable European Pack. With 4× CPU throttling and a cleared HTTP cache, a reader configured for European IPS decoded the same card three times with zero requests. In one run the install click to ready took 749 ms, the first offline result took 2,263 ms and subsequent results took 560 and 627 ms. These wall times include DOM polling and host scheduling. The tab retains verified objects in memory. Closing it requires a new installation.

The signed scan check rasterizes the actual level-L matrix with a four-module quiet zone at six pixels per module. ZBar 0.23.95 recovered the exact viewer text, including prefix, for all 69 original suite cases and all 16 Compose presets. Each scan reproduced the signed bytes, verified the demo ES384 signature using the locally published key and decoded back to the selected data including JSON number spellings. The two sets overlap. These are ideal digital images. Camera performance, printed cards, low-memory phone behavior and real issuer trust still require independent testing.
