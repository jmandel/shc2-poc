# ips-full: International Patient Summary (IPS)

For cross-border and emergency patient summaries: one patient's allergies, medications, problems, immunizations, procedures, results, vital signs, devices, social history, pregnancy, advance directives and alerts, as an HL7 IPS document Bundle. A card can carry the Bundle, a SMART Health Link, or both.

## Profiles

Cards made with this Pack use closed profiles derived from HL7 IPS 2.0.1 (`hl7.fhir.uv.ips#2.0.1`). The Bundle profile is `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle` (base: `Bundle-uv-ips`). Each resource has its own `shc2-ips-*` profile: composition, patient, organization, allergy-intolerance, condition, medication, medication-statement, medication-request, immunization, procedure, device, device-use-statement, consent, flag, and eight Observation profiles (lab, radiology, vital sign, tobacco use, alcohol use, pregnancy status, EDD and outcome). The FSH sources, compiled StructureDefinitions and test fixtures are in [`profiles/`](profiles/).

## Pieces

The Pack uses the shared FHIR schema, text model, LOINC, SNOMED CT, RxNorm, ICD-10-CM, CVX, UCUM, WHO ATC, EDQM, HCPCS and HL7 terminology pieces. It has four pieces of its own:

- [`ips-local-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#ips-full/ips-local-vocab-v1): the IPS `absent-unknown-uv-ips` codes (`no-known-allergies` and the other 14). It also lists the IPS, EU and `shc2-ips-` profile URLs and other fixed URIs. It weights the codes IPS cards use most: section and document LOINCs, vital signs, common labs, and frequent SNOMED CT, CVX and UCUM codes.
- [`ips-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#ips-full/ips-prior-v1): usual values for this record type:
  - how likely common elements are to be present (for example, `Patient.birthDate` usually is, and `Immunization.manufacturer` usually isn't);
  - usual status, intent, gender and criticality values;
  - a list of SNOMED CT and LOINC codes, taken from the HL7 terminology package, that cost fewer bits;
  - a dictionary of recurring text (section titles and displays, narrative markup, profile URL prefixes).
- [`ips-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#ips-full/ips-tables-v1): whole CodeableConcepts a card can name by row number. These are the 16 IPS section codes with titles and displays; 33 standard concepts (observation categories, clinical and verification statuses, severities, interpretations, empty reasons, `consentscope#adr`, the document type); and the 15 absent/unknown concepts. It also holds the `SUBSETTED` tag coding.
- [`ips-view-v1`](https://lab.smarthealth.cards/packs/inspector/#ips-full/ips-view-v1): profile rules in two sets:
  - Bundles that declare `shc2-ips-bundle`: the Bundle's `type` is `document`, its `meta.profile` is `shc2-ips-bundle`, and its `timestamp` is copied from `Composition.date`. Each resource type has its `shc2-ips-*` profile; Observations are matched by category or LOINC code. Usual values are filled in: `subject`/`patient` pointing at the Patient, Composition title/type/author/custodian, default statuses, Condition `problem-list-item` category, Consent `adr` scope, `medicationReference`/`device` pointing at the next entry, and the unknown-performer extension on lab and imaging results. Section titles, displays and narratives are rebuilt from the section's entries, or from its empty reason ("No known allergies").
  - Any other Bundle with an IPS Composition (LOINC `60591-5`): the same section rebuilding and default references, with no profile URLs.

The full list, including shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/ips-full/#contents).

The [`ips-eu`](https://lab.smarthealth.cards/packs/inspector/#ips-eu) manifest reuses all of these pieces. It adds four small overlay pieces for European Patient Summary Bundles (`http://hl7.eu/fhir/eps/StructureDefinition/bundle-eu-eps`):

- [`eu-nordic-ips-overlay-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#ips-eu/eu-nordic-ips-overlay-vocab-v1): EU EPS profile URLs, Nordic national identifier OIDs, and weights for ATC and EDQM codes.
- [`eu-nordic-ips-overlay-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#ips-eu/eu-nordic-ips-overlay-prior-v1): recurring text for EU summaries.
- [`eu-nordic-ips-overlay-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#ips-eu/eu-nordic-ips-overlay-tables-v1): EU profile URLs by resource type.
- [`eu-nordic-ips-overlay-view-v1`](https://lab.smarthealth.cards/packs/inspector/#ips-eu/eu-nordic-ips-overlay-view-v1): the matching `*-eu-eps` profile rules.

## FHIR mapping

The sample cards in [`examples/`](examples/) are closed `shc2-ips-bundle` documents. Each one uses `fullUrl` `resource:N` and has a `urn:uuid` identifier. The order is:

| Entries | Resource | Notes |
|---|---|---|
| `resource:0` | Composition | LOINC `60591-5`, title "International Patient Summary", status `final` |
| `resource:1` | Patient | |
| `resource:2` (and `3` if different) | Organization | author; separate custodian |
| then, by section | AllergyIntolerance, MedicationStatement / MedicationRequest (+ Medication), Condition, Immunization, Procedure, Observation, Device + DeviceUseStatement, Consent, Flag | Medication and Device are top-level entries, never `contained` |

The supported sections are Allergies (`48765-2`), Medications (`10160-0`), Problems (`11450-4`), Immunizations (`11369-6`), Procedures (`47519-4`), Results (`30954-2`), Vital Signs (`8716-3`), Devices (`46264-8`), Social History (`29762-2`), Pregnancy (`10162-6`), Advance Directives (`42348-3`) and Alerts (`104605-1`). The first three are always present. When one of them is empty it has an `emptyReason` (`nilknown`, `unavailable`, `notasked` or `closed`) and a narrative such as "No known allergies". Section narratives are generated `<ul>` lists of entry labels.

The only extension allowed is `data-absent-reason` = `unknown`. It appears on missing medication, procedure and device dates and on `performer` of lab and imaging results. A Bundle trimmed to fit a QR code carries the `SUBSETTED` tag in `meta.tag`. No resource is derived by the Pack; every entry is an encoded record.

## Compose: fitting and trimming

Compose offers this Pack when a pasted Bundle looks like an R4 IPS. The strongest signals are an IPS Composition (LOINC `60591-5`) or an IPS profile; a Composition with IPS clinical resources also counts. The Bundle must be about one patient. [`from-bundle.ts`](from-bundle.ts) rebuilds it as a closed `shc2-ips-bundle` document:

- Entries are renumbered `resource:0..N`, with Composition, Patient and author first, then each section's resources.
- Every resource gets its `shc2-ips-*` profile.
- Contained Medications and Devices become top-level entries.
- Section narratives are regenerated, and missing mandatory sections are added with `nilknown`.
- `data-absent-reason` fills the required unknown dates and performers.
- Strings are cut at 512 bytes, notes at 1,024 bytes, and each concept keeps at most 8 codings.
- Every `coding.display` and `text` is kept as given.

Anything dropped or changed clinically is listed as unmapped: unsupported resources, extra fields, non-generated narratives, truncations, and entries over a section's limit. Bookkeeping such as `meta.versionId`/`lastUpdated` and generated narratives is listed as ignored. An unsupported `modifierExtension` stops the conversion. A Bundle that declares `shc2-ips-bundle` is checked strictly and fails if anything would be unmapped.

[`budget.ts`](budget.ts) has these steps. Compose applies them in this order and stops once the card fits the chosen QR size. You can also tick steps by hand.

1. Drop concept text that repeats a coding's display, and medication notes that repeat the dosage text.
2. Keep one coding per concept (SNOMED CT first; LOINC first for Observation codes).
3. Drop concept text when a standard code is present.
4. Drop reference-range text when a low or high value is given.
5. Drop free-text notes on clinical resources.
6. Drop lab reference ranges.
7. Shorten result and Consent dates to the day, drop vaccine lot numbers, and replace Consent policy URIs with a default policy rule.
8. Keep only the latest dose of each vaccine.
9. Keep lab results from the 12 months before the latest one (imaging is kept).
10. Keep only active problems.
11. Keep only active, intended or on-hold medications.

From step 5 on, each step that changes the Bundle adds the `SUBSETTED` tag. Steps 1–4 drop only text and extra codings; every concept keeps a code and every result keeps its value. No step is lossless: the shared codec does not restore removed text or codings, so a reader of a card trimmed by step 3 sees the coding's display, or the bare code if the coding has none.

## Files

- [`examples/`](examples/): sample card contents, including a summary with a link and a link-only card.
- [`profiles/`](profiles/): FSH profiles, compiled StructureDefinitions and validation fixtures.
- [`from-bundle.ts`](from-bundle.ts): projection of pasted IPS Bundles for Compose.
- [`budget.ts`](budget.ts): trimming steps for Compose.
