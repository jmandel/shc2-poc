# Adding a card type

Start with [one clinical shape](../cards/README.md). Describe the facts that a reader needs and give issuers a way to test them. Keep the open and strict profiles together. Test a record with extra codings, an extension, and a record missing a required fact. Only the last should fail open issuance.

Give the definition a human-readable `title`, list the supported `packs` and choose `recognize` signals from the Bundle itself. For example, a vaccination history can use an Immunization resource as a clue. A dose with missing status may still be recognizable, while a rule requiring completed doses would fail. Test both results and include an unrelated Bundle with a misleading declaration. See [recognition](recognition.md).

Use Base to get initial measurements. If many independent issuers repeat the same structure or terminology, try a [shared Pack](../spec/fhir-codec/EXTENDING.md). A card author can publish a Pack without writing executable code. The bundled examples live in [codecs](../codecs) for historical reasons. They all use the same FHIR codec.

For the lab, put the clinical definition in `cards/<name>.json`, any new compression source in `packs/`, and synthetic FHIR examples in `codecs/<name>/examples/`. Register the examples with [the sample loader](../tools/rigidity/samples.ts) and [the lab](../tools/codec-catalog.ts). Keep any optional [renderer](visualization-guide.md) independent of the encoder.

## Before adding a shared dependency

- Check the new Pack against Base on independent records from more than one producer. Vary identifiers, optional fields, local coding systems, order, and the amount of narrative.
- Measure the framed QR size and the extra offline storage. Investigate cases where another Pack consistently does better. The issuer should be able to pick the card type and encode once.
- Verify that a reader with only the advertised dependencies can decode without contacting a server. Keep test records and public compression knowledge separate.
- If examples exceed a QR target, document possible Bundle-level changes. The issuer owns the decision to apply them. Recheck the resulting Bundle before encoding.

See the [QR results](card-qr-results.md) and [catalog audit](../measurements/pack-catalog.json) for the current nine types.
