# oncology-mcode: Oncology & Biomarker Passport (mCODE)

For a cancer patient's treatment summary: the primary cancer and its staging, metastases, disease status, performance status, biomarkers and genomic variants, systemic therapy, radiotherapy and surgery. A card can carry the Bundle, a SMART Health Link to the full record, or both.

## Profiles

Cards made with this Pack use closed profiles derived from HL7 mCODE STU4 (`hl7.fhir.us.mcode#4.0.0`). The Bundle profile is `https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle` (a `collection` Bundle). The main resource profiles are `shc2-oncology-mcode-`:

- `patient`, `practitioner`, `organization`;
- `primary-cancer-condition`, `secondary-cancer-condition`;
- `tnm-stage-group`, `tnm-primary-tumor`, `tnm-regional-nodes`, `tnm-distant-metastases`, `cancer-stage`;
- `cancer-disease-status`, `ecog-performance-status`, `karnofsky-performance-status`;
- `genomic-variant`, `tumor-marker-test`;
- `medication-statement`, `immunotherapy-flag`;
- `radiotherapy-volume`, `radiotherapy-course-summary`, `surgical-procedure`.

The FSH sources, compiled StructureDefinitions and test fixtures are in [`profiles/`](profiles/).

## Pieces

The Pack uses the shared FHIR schema, text model, LOINC, SNOMED CT, ICD-10-CM, RxNorm, UCUM and HL7 terminology pieces. It has four pieces of its own:

- [`oncology-mcode-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#oncology-mcode/oncology-mcode-vocab-v1): the codes oncology cards use, each weighted as likely:
  - 119 SNOMED CT codes (staging values, histology, sites, intents, outcomes);
  - 19 LOINC codes (tumor markers, variant and performance-status codes and answers);
  - 14 HGNC genes;
  - 8 ICD-10-CM cancer codes;
  - `condition-clinical` statuses.

  It also lists the mCODE extension and `shc2-oncology-mcode-*` profile URLs and other systems the Pack uses (ICD-O-3, NCI Thesaurus, GTR, `codec-provenance`).
- [`oncology-mcode-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#oncology-mcode/oncology-mcode-prior-v1): usual values for this record type:
  - how likely each element is to be present;
  - usual statuses and intents;
  - the Pack's codes as a short list that costs fewer bits;
  - a dictionary of recurring text (mCODE extension names, "Malignant neoplasm of ", "Cycles completed: ", the AJCC 8th edition method display).
- [`oncology-mcode-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#oncology-mcode/oncology-mcode-tables-v1): 62 whole CodeableConcepts a card can name by row number. They cover clinical statuses, disease-status values, treatment intents, laterality, surgical margins, radiotherapy modalities, observation categories, and the AJCC method. It also has the ECOG 0–4 interpretations and the `codec-derived` tag coding.
- [`oncology-mcode-view-v1`](https://lab.smarthealth.cards/packs/inspector/#oncology-mcode/oncology-mcode-view-v1): profile rules in two sets:
  - Bundles that declare `shc2-oncology-mcode-bundle`: `type` is `collection` and the profile is filled in. Resources get their profile by type and code; for example, `128462008` marks a secondary cancer, the TNM SNOMED codes mark staging, and `1217123003` marks a radiotherapy course. Usual values are filled in: `subject` pointing at the Patient, `focus`/`reasonReference` pointing at the primary cancer, the AJCC 8th edition `method` on TNM Observations, and confirmed/active Condition statuses. Observation and Procedure categories are filled in too, and the ECOG interpretation is looked up from the score. On an immunotherapy Flag, the view fills in its profile, the `codec-derived` tag, the `drug` category and the author.
  - Any other Bundle: patient references and usual statuses only.

The full list, including shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/oncology-mcode/#contents).

## FHIR mapping

The sample cards in [`examples/`](examples/) are closed `collection` Bundles that use `fullUrl` `resource:N`, in this order:

| Order | Resource | Notes |
|---|---|---|
| `resource:0` | Patient | |
| optional | Practitioner, Organization | |
| next | Condition (primary cancer) | |
| optional | Observation: TNM stage group, then T, N and M | stage group code `399537006` (clinical) or `399588009` (pathologic); `hasMember` points to T/N/M; method `897275008` |
| up to 8 | Condition (secondary) | `128462008` |
| optional | Observation: disease status `97509-4`, ECOG `89247-1`, Karnofsky `89243-0` | ECOG interpretation `LA9622-7`…`LA9626-8` |
| up to 24 | Observation: genomic variant `69548-6`, tumor markers | markers such as ER `85337-4`, PR `85339-0`, HER2 `48676-1`, PD-L1 `85147-7`, MSI `81695-9`, TMB `94076-7` |
| up to 12 | MedicationStatement, each optionally followed by an immunotherapy Flag | `reasonReference` points to the primary cancer |
| up to 6 pairs | BodyStructure + Procedure (radiotherapy course `1217123003`) | category `108290001` |
| up to 6 | Procedure (surgery) | category `387713003` |

- **Radiotherapy courses** carry the mCODE sessions, dose-delivered-to-volume and modality-and-technique extensions, plus a note such as "Total dose: 50 Gy (5000 cGy) in 25 fractions".
- **Immunotherapy Flags** (code `76334006`, an "IMMUNOTHERAPY ALERT (irAE risk)" text naming the regimen, period from the regimen) are the only resources tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`. Two samples contain one. The Pack carries them like any other entry; the tag says they were derived from the regimen when the card's Bundle was made.

## Compose: fitting and trimming

Compose offers this Pack when a pasted single-patient Bundle has a named Patient with a birth date and a primary cancer Condition. The Condition is recognised by mCODE profile, cancer SNOMED CT or ICD-10-CM code, or wording. Staging, marker, variant, radiotherapy or surgery resources raise the match.

[`from-bundle.ts`](from-bundle.ts) rebuilds the Bundle as a closed `shc2-oncology-mcode-bundle` collection:

- It picks one primary cancer and classifies Observations by profile or code.
- It renumbers entries `resource:N` in the order above and stamps every profile.
- It writes radiotherapy course text and dose notes.
- Outside strict mode, it folds cancer-related MedicationRequest and MedicationAdministration into MedicationStatements.
- It keeps an immunotherapy Flag only when it matches a kept regimen.
- Concepts keep up to 4 codings, and text is capped (for example, 256 bytes for concept text).

Unsupported fields and resources, an unconfirmed primary cancer, substituted onset dates, truncated times, items over the limits, and Flags with no matching regimen are listed as unmapped. Ids, `meta`, narratives and the Bundle type are listed as ignored. A `modifierExtension` or negation stops the conversion. A Bundle that declares `shc2-oncology-mcode-bundle` is checked strictly and fails if anything would be unmapped.

[`budget.ts`](budget.ts) has two steps. Compose applies them in this order and stops once the card fits the chosen QR size. You can also tick them by hand.

1. Drop the regimen cycle-count notes ("Cycles: X/Y", "Cycles completed: N", "Cycles planned: N"). Drug names, dates, statuses, Flags and cardiotoxic-dose notes stay.
2. If there are more than 3 regimens, keep the active, on-hold and intended ones plus the most recent completed or stopped one, and drop the rest and their Flags.

Both steps count as a subset: once either one is applied, Compose recommends attaching a SMART Health Link to the full record. They add no tag to the Bundle.

## Files

- [`examples/`](examples/): sample card contents, including an mCODE sample with a link to the full record.
- [`profiles/`](profiles/): FSH profiles, compiled StructureDefinitions and validation fixtures.
- [`from-bundle.ts`](from-bundle.ts), [`from-bundle.test.ts`](from-bundle.test.ts): projection of pasted mCODE Bundles for Compose, and its tests.
- [`budget.ts`](budget.ts): trimming steps for Compose.
