# International Patient Summary

## Issuer checks

The [card shape](../../cards/ips-full.json) expects an R4 `document` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Start with a Composition whose type includes LOINC `60591-5`. It must have a subject and at least one section. Include an Organization.

These checks cover a small document core. Validate against the applicable IPS implementation guide separately.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#ips-full) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=ips-full) selects [`ips-full`](../../packs/ips.json) for this card type. The default Pack predicts repeated section structures, patient links and status fields. An optional [regional Pack](../../packs/ips_eu.json) extends the default. Installing `ips-eu` also installs `ips-full`. A reader with only `ips-full` needs the extra Pack to decode a card issued with `ips-eu`.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#ips-full) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## Optional thinning

Keep the latest calendar day of lab results, or first keep only the latest dose per vaccine and then apply that lab window. Review what the resulting summary omits.

The [demo recipes](../../tools/cards/recipes.ts) accept strict input. The issuer chooses a recipe, reviews its receipt and checks the resulting Bundle before encoding. Changing the QR target alone leaves the source intact.

## FHIR mapping in the examples

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

The sample cards in [`examples/`](examples/) are closed `shc2-ips-bundle` documents. Each one uses `fullUrl` `resource:N` and has a `urn:uuid` identifier. The order is:

| Entries | Resource | Notes |
|---|---|---|
| `resource:0` | Composition | LOINC `60591-5`, title "International Patient Summary", status `final` |
| `resource:1` | Patient | |
| `resource:2` (and `3` if different) | Organization | author; separate custodian |
| then, by section | AllergyIntolerance, MedicationStatement / MedicationRequest (+ Medication), Condition, Immunization, Procedure, Observation, Device + DeviceUseStatement, Consent, Flag | Medication and Device are top-level entries, never `contained` |

The reference sections are Allergies (`48765-2`), Medications (`10160-0`), Problems (`11450-4`), Immunizations (`11369-6`), Procedures (`47519-4`), Results (`30954-2`), Vital Signs (`8716-3`), Devices (`46264-8`), Social History (`29762-2`), Pregnancy (`10162-6`), Advance Directives (`42348-3`) and Alerts (`104605-1`). The first three are always present. When one of them is empty it has an `emptyReason` (`nilknown`, `unavailable`, `notasked` or `closed`) and a narrative such as "No known allergies". Section narratives are generated `<ul>` lists of entry labels.

The reference fixtures use `data-absent-reason` = `unknown`. It appears on missing medication, procedure and device dates and on `performer` of lab and imaging results. A Bundle trimmed to fit a QR code carries the `SUBSETTED` tag in `meta.tag`. No resource is derived by the Pack; every entry is an encoded record.
