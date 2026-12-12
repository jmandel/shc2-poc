# adi-polst: Advance Directives & POLST (ADI)

For a person's advance care planning: portable medical orders (POLST), healthcare agents, care preferences and goals, and the signatures and witnesses that make the document valid. A card can carry the Bundle, a SMART Health Link to the full signed document, or both.

## Profiles

Cards made with this Pack use closed profiles derived from HL7 PACIO Advance Directive Interoperability 2.0.0-ballot (`hl7.fhir.us.pacio-adi#2.0.0-ballot`), with US Core for the Patient. The Bundle profile is `https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle` (a `document` Bundle). The resource profiles are `shc2-adi-polst-composition`, `-patient`, `-proxy` (RelatedPerson), `-consent`, `-order` (ServiceRequest), `-preference-observation`, `-goal`, `-practitioner` and `-provenance`. The FSH sources, compiled StructureDefinitions and test fixtures are in [`profiles/`](profiles/).

## Pieces

The Pack uses the shared FHIR schema, text model, LOINC, SNOMED CT and HL7 terminology pieces. It has four pieces of its own:

- [`adi-polst-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#adi-polst/adi-polst-vocab-v1): the codes ADI cards use, each weighted as likely:
  - 24 LOINC codes (document types, POLST order categories and answers, preference and section codes);
  - 10 SNOMED CT codes (resuscitation, interventions, organ donation);
  - v3 RoleCode relationships, `v2-0360` clinician degrees, Provenance participant types and ASTM signature types.

  It also lists the PACIO extension and `shc2-adi-polst-*` profile URLs and the NPI system.
- [`adi-polst-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#adi-polst/adi-polst-prior-v1): usual values for this record type:
  - how likely each element is to be present;
  - usual statuses and intents (for example, ServiceRequest `order` or `directive`);
  - the Pack's codes as a short list that costs fewer bits;
  - a dictionary of recurring text (profile URLs, section titles, "Unspecified jurisdiction", narrative markup).
- [`adi-polst-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#adi-polst/adi-polst-tables-v1): 46 whole CodeableConcepts a card can name by row number. These cover document types, order categories and choices, preference categories and answers, proxy roles, clinician degrees and Provenance roles. It also holds the two ASTM signature-type codings.
- [`adi-polst-view-v1`](https://lab.smarthealth.cards/packs/inspector/#adi-polst/adi-polst-view-v1): profile rules in two sets:
  - Bundles that declare `shc2-adi-polst-bundle`: `type` is `document`, and `timestamp` is copied from `Composition.date`. Each resource has its profile, and usual values are filled in: `subject`/`patient` pointing at the Patient, statuses, the Composition `42348-3` category, Consent `adr` scope and "Unspecified jurisdiction", order `requester` pointing at the Practitioner and `authoredOn` copied from `Consent.dateTime`, preference categories, Goal category and `expressedBy`, and Provenance target and `CREATE` activity. Titles and displays for the four sections are restored.
  - Any other Bundle: the same patient references, statuses and section titles, with no profile URLs.

The full list, including shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/adi-polst/#contents).

## FHIR mapping

The sample cards in [`examples/`](examples/) use `fullUrl` `resource:N` in this order:

| Entries | Resource | Notes |
|---|---|---|
| `resource:0` | Composition | type `100821-8` (POLST), `42348-3` (advance directive) or both; category `42348-3` |
| `resource:1` | Patient | |
| next, up to 4 | RelatedPerson | healthcare agents: `v3-RoleCode#HPOWATT` plus the family relationship (`SPS`, `CHILD`, `SIB`, `SONC`, …) |
| next, 1 | Consent | scope `adr`; the agents are listed as provision actors |
| next, up to 7 | ServiceRequest | orders, all with category `93037-0` |
| next | Observation, Goal | preferences and "what matters most" |
| next, optional | Practitioner, Provenance | signing clinician; signatures and witnesses |

Composition sections: Portable Medical Orders (`93037-0`), Healthcare Agents (`81335-2`), Care Experience Preferences and Goals (`81337-8`), and Advance Directive Consent and Authority (`42348-3`).

The seven order slots are:

- CPR: category `100822-6`; `304252001` attempt, or `304253006` DNR with `doNotPerform: true`.
- Medical interventions: category `100823-4`; `LA33473-2` full, `LA33474-0` selective, or `LA33475-7` comfort-focused with `133918004`.
- Intubation: `112798008`.
- Artificial nutrition: category `100825-9`, code `229912004`.
- IV fluids: `281800008`.
- Antibiotics: `281789004`.
- Transfer: `19712007`.

Preference Observations use `75781-5` (organ donation), `75782-3` (autopsy), `75780-7` (place of care) and `81364-2` (beliefs). Each has the categories `care-experience-preference` and `81337-8`; the Goal has category `87528-6`. Provenance activity is `v3-DocumentCompletion#LA` when notarized and `v3-DataOperation#CREATE` otherwise. Signatures use ASTM types `1.2.840.10065.1.12.1.1` (patient) and `.5` (clinician). No resource is derived by the Pack.

## Compose: fitting and trimming

Compose offers this Pack when a pasted single-patient Bundle has ADI signals:

- an advance directive Composition (for example `42348-3`, `100821-8` or `93037-0`);
- an `adr` Consent;
- POLST orders;
- PACIO preference Observations;
- a personal Goal;
- an `HPOWATT` RelatedPerson.

[`from-bundle.ts`](from-bundle.ts) rebuilds the Bundle as a closed `shc2-adi-polst-bundle` document:

- It builds a new Composition with the four sections and generated narratives.
- It always emits a Consent.
- It maps orders into the seven slots and keeps up to 4 agents (each needs a phone or email).
- It builds a Provenance from the attestation details.
- It renumbers entries `resource:0..N` and stamps every profile.
- It needs a Patient with a name and birth date, and at least one order, agent, preference or goal.
- Text is capped, for example 240 bytes for preferences and 96 bytes for names.

Patient telecom, extra Consents, duplicate or unrecognised orders, non-generated narratives, truncated text and leftover resources (such as DocumentReference, where it suggests a SMART Health Link instead) are listed as unmapped. `meta` bookkeeping and generated narratives are listed as ignored. Unsupported `modifierExtension`s and misplaced PACIO revoke or precondition extensions stop the conversion. A Bundle that declares `shc2-adi-polst-bundle` is checked strictly and fails if anything would be unmapped.

There is no `budget.ts`, so Compose has no trimming steps for this Pack.

## Files

- [`examples/`](examples/): sample card contents, including a PACIO sample with a link to the full signed document.
- [`profiles/`](profiles/): FSH profiles, compiled StructureDefinitions and validation fixtures.
- [`from-bundle.ts`](from-bundle.ts), [`from-bundle.test.ts`](from-bundle.test.ts): projection of pasted ADI Bundles for Compose, and its tests.
