# International Patient Summary

## Issuer checks

The [card shape](../../cards/ips-full.json) expects an R4 `document` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Start with a Composition whose type includes LOINC `60591-5`. It must have a subject and at least one section. Include an Organization.

These checks cover a small document core. Validate against the applicable IPS implementation guide separately.

## Compression

The default Pack predicts repeated section structures, patient links and status fields. An optional [regional Pack](../../packs/ips_eu.json) extends the default. Installing `ips-eu` also installs `ips-full`. A reader with only `ips-full` needs the extra Pack to decode a card issued with `ips-eu`.

## Optional thinning

Keep the latest calendar day of lab results, or first keep only the latest dose per vaccine and then apply that lab window. Review what the resulting summary omits.

The [demo recipes](../../tools/cards/recipes.ts) require strict input. Review the resulting Bundle before issuing it.

## FHIR mapping in the examples

The [examples](examples/) with inline content include an IPS document. The link-only example has no inline Bundle. Each one uses `fullUrl` `resource:N` and has a `urn:uuid` identifier. The order is:

| Entries | Resource | Notes |
|---|---|---|
| `resource:0` | Composition | LOINC `60591-5`, title "International Patient Summary", status `final` |
| `resource:1` | Patient | |
| `resource:2` (and `3` if different) | Organization | author; separate custodian |
| then, by section | AllergyIntolerance, MedicationStatement / MedicationRequest (+ Medication), Condition, Immunization, Procedure, Observation, Device + DeviceUseStatement, Consent, Flag | Medication and Device are top-level entries, never `contained` |

The reference sections are Allergies (`48765-2`), Medications (`10160-0`), Problems (`11450-4`), Immunizations (`11369-6`), Procedures (`47519-4`), Results (`30954-2`), Vital Signs (`8716-3`), Devices (`46264-8`), Social History (`29762-2`), Pregnancy (`10162-6`), Advance Directives (`42348-3`) and Alerts (`104605-1`). The first three are always present. When one of them is empty it has an `emptyReason` (`nilknown`, `unavailable`, `notasked` or `closed`) and a narrative such as "No known allergies". Section narratives are generated `<ul>` lists of entry labels.

The reference fixtures use `data-absent-reason` = `unknown`. It appears on missing medication, procedure and device dates and on `performer` of lab and imaging results. A Bundle trimmed to fit a QR code carries the `SUBSETTED` tag in `meta.tag`. No resource is derived by the Pack; every entry is an encoded record.
