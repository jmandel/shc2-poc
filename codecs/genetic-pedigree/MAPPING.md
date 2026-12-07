# `genetic-pedigree` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the closed FHIR R4 `collection` `Bundle` and canonical card-contents contract accepted by `shc_encode` and emitted by `shc_decode` in `genetic-pedigree` (source: `rust/core/src/bundle.rs`, `json.rs`, `tables.rs`, and `profiles/input/fsh/*.fsh`).

## 1. Envelope Contract

`genetic-pedigree` accepts and emits closed FHIR R4 card contents (`{ bundle, shlink? }`):

- **Input (`shc_encode`):** accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope `{"bundle":<Shc2GeneticPedigreeBundle>}` or `{"bundle":<Shc2GeneticPedigreeBundle>,"shlink":<ShlInput>}`. Bare `Bundle` objects, empty `{}`, link-only `{"shlink":...}`, unknown keys, and duplicate keys are strictly rejected.
- **Output (`shc_decode`):** ALWAYS emits minified UTF-8 JSON with fixed key order and zero floating-point formatting:
  - Without `shlink`: `{"bundle":<Bundle>}`
  - With `shlink`: `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`
- **Bit-for-bit idempotence:** for every valid wire payload `w`, `shc_encode(shc_decode(w)) === w`.

Every decoded entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), every internal reference uses `"resource:N"`, and the Bundle and every resource declare their closed profile URL in `meta.profile`. On input, `shc_encode` resolves `resource:N`, `urn:uuid:...`, absolute URLs, and relative `ResourceType/id` references strictly within `Bundle.entry[]`.

## 2. Bundle Entries

Let `hasPrac` = `1` if `Practitioner` is present else `0`, `hasOrg` = `1` if `Organization` is present else `0`, `groupIdx = 1 + hasPrac + hasOrg`, `C` = proband condition count (`0..=8`), `V` = proband variant count (`0..=4`), `condBase = groupIdx + 1`, `varBase = condBase + C`, and `fmhBase = varBase + V`.

| Entry `fullUrl` | Resource | Profile ID | `id` | Notes |
|---|---|---|---|---|
| `resource:0` | `Patient` | `shc2-genetic-pedigree-patient` | `"0"` | Proband (member index `0`) |
| `resource:1` *(optional)* | `Practitioner` | `shc2-genetic-pedigree-practitioner` | `"counselor"` | Genetic counselor (`0..1`) |
| `resource:<1+hasPrac>` *(optional)* | `Organization` | `shc2-genetic-pedigree-organization` | `"clinic"` | Genetics clinic (`0..1`) |
| `resource:<groupIdx>` | `Group` | `shc2-genetic-pedigree-group` | `"pedigree"` | Pedigree metadata & proband member (`1..1`) |
| `resource:<condBase + c>` | `Condition` | `shc2-genetic-pedigree-condition` | `"proband-cond-<c+1>"` | Proband conditions (`0..8`) |
| `resource:<varBase + v>` | `Observation` | `shc2-genetic-pedigree-variant` | `"proband-var-<v+1>"` | Proband genetic variants (`0..4`, LOINC `69548-6`) |
| `resource:<fmhBase + i - 1>` | `FamilyMemberHistory` | `shc2-genetic-pedigree-family-member-history` | `"member-<i>"` | Non-proband relatives (`i = 1..N-1`, `0..47`) |

### 2.1 Proband `Patient` (`resource:0`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-patient"]`
- `extension[]`: required `pedigree-member-index` (`0`), optional graph extensions (`pedigree-mother-index`, `pedigree-father-index`, `pedigree-adopted`, `pedigree-twin-group`, `pedigree-monozygotic`, `pedigree-consanguineous-partner-index`), optional `pedigree-member-id`, `pedigree-display-label`, and `pedigree-age-years` (`valueQuantity`, `1..=120`, UCUM `"a"` / `"yr"`).
- `name`: optional `[{ family?, given? }]`.
- `gender`: `"female"` | `"male"` | `"other"` | `"unknown"`.
- `birthDate`: optional `"YYYY"` (`1850..=2100`).
- Vital status: `deceasedBoolean: false` (living), `deceasedDateTime: "YYYY"` (deceased with year), `deceasedBoolean: true` (deceased without year), or omitted (unknown).

### 2.2 Optional `Practitioner` and `Organization`

- `Practitioner` (`id: "counselor"`, `shc2-genetic-pedigree-practitioner`): `name: [{"text": counselorName}]`.
- `Organization` (`id: "clinic"`, `shc2-genetic-pedigree-organization`): `name: clinicName`.

### 2.3 Family Pedigree `Group` (`id: "pedigree"`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-group"]`
- `type`: `"person"`, `actual`: `true`, `name`: `"Family Pedigree"`, `quantity`: `N` (`1..=48`).
- `managingEntity`: references `Organization` if present, else `Practitioner` if present, else omitted.
- `extension[]`:
  - Optional `pedigree-recorded-date` (`valueDate`: `YYYY-MM-DD`; omitted cleanly when no pedigree date exists — never synthesized)
  - `pedigree-proband` (`valueReference`: `{"reference":"resource:0"}`)
  - Optional `pedigree-counselor` (`valueReference` to `Practitioner`)
  - Optional `pedigree-indication` (`valueString`)
  - Optional `pedigree-ancestry-notes` (`valueString`)
- `member`: `[{"entity":{"reference":"resource:0"}}]` — references ONLY the proband `Patient` (strictly conforming to FHIR R4 `Group.member.entity`). All pedigree adjacency graph links live on `Patient` and each `FamilyMemberHistory`.

### 2.4 Proband `Condition` Resources (`id: "proband-cond-<1..C>"`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-condition"]`
- `clinicalStatus`: FHIR R4 `http://terminology.hl7.org/CodeSystem/condition-clinical` (`active`, `recurrence`, `relapse`, `inactive`, `remission`, or `resolved`)
- `verificationStatus`: `confirmed` (`http://terminology.hl7.org/CodeSystem/condition-ver-status`)
- `code`: SNOMED CT coding (`http://snomed.info/sct`) + optional `text` subtype for built-in conditions, `{"text": label}` for short text-only conditions, or a lossless custom `CodeableConcept` (`{ coding?, text? }`) escape.
- `subject`: `{"reference":"resource:0"}`
- `onsetAge`: optional UCUM `Age` (`1..=120`, `unit: "yr"`, `code: "a"`)
- `recordedDate`: optional, present iff Group carries `pedigree-recorded-date` (and matching its value)
- Optional `extension[pedigree-contributed-to-death]`: `true` (only when proband is deceased).

### 2.5 Proband Genetic Variant `Observation` Resources (`id: "proband-var-<1..V>"`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-variant"]` (derived from `hl7.fhir.uv.genomics-reporting#3.0.0` `Variant`)
- `status`: `"final"`
- `category`: `[laboratory (observation-category), GE (v2-0074)]`
- `code`: LOINC `69548-6` (*Genetic variant assessment*)
- `subject`: `{"reference":"resource:0"}`, `effectiveDateTime`: optional (present iff Group carries `pedigree-recorded-date`), optional `performer`: `[{"reference":"resource:<pracIdx>"}]`
- `valueCodeableConcept`: for built-in statuses, LOINC `LA9634-2` (*Absent*) for `"negative-tested"` and LOINC `LA9633-4` (*Present*) for all other built-ins; omitted when clinical significance uses a custom `CodeableConcept` escape.
- `component[]`:
  - LOINC `48018-6` (*Gene studied [ID]*): HGNC coding (`http://www.genenames.org/geneId`) + `text` for the 31 built-in ACMG genes OR for any custom gene carrying a custom HGNC identifier (e.g., `HGNC:882` / `ATR`), or `text` only for symbol-only custom genes.
  - LOINC `53037-8` (*Genetic variation clinical significance [Imp]*): LOINC Answer code (`LA6668-3`, `LA26332-9`, `LA26333-7`, `LA6675-8`, `LA26334-5`) or `pedigree-variant-status` code (`obligate-carrier`, `negative-tested`, `carrier`) + `text: slug`, or a lossless custom `CodeableConcept` escape.
  - Optional LOINC `81252-9` (*Discrete genetic variant*): `valueCodeableConcept.text = variant`.

### 2.6 Relative `FamilyMemberHistory` Resources (`id: "member-<1..N-1>"`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-family-member-history"]`
- `status`: `"completed"`, `"partial"`, or `"health-unknown"` (`http://hl7.org/fhir/history-status`, excluding `entered-in-error`), `patient`: `{"reference":"resource:0"}`, `date`: optional (present iff Group carries `pedigree-recorded-date`)
- `name`: `pedigree-display-label` if present, else formatted `given + " " + family` if structured name extensions are present
- `relationship`: HL7 `v3-RoleCode` coding (`http://terminology.hl7.org/CodeSystem/v3-RoleCode`, excluding `ONESELF`) or a lossless custom `CodeableConcept` escape
- `sex`: `http://hl7.org/fhir/administrative-gender` coding
- `bornString`: optional `"YYYY"` (`1850..=2100`)
- **Vital status & age (strictly obeying FHIR R4 `fhs-1` `age.empty() or born.empty()` and `age-1` `value > 0`):**
  - Living: `deceasedBoolean: false`; if `ageYears` is recorded and `bornString` is absent -> `ageAge` (`1..=120` yr); if `ageYears` is recorded alongside `bornString` -> `extension[pedigree-age-years]` (`valueQuantity`, `1..=120` yr) with NO `ageAge`
  - Deceased: `deceasedAge` when `ageYears` is recorded (plus `extension[pedigree-deceased-year]` if `deceasedYear` is also recorded), else `deceasedDate: "YYYY"` when `deceasedYear` is recorded, else `deceasedBoolean: true`
  - Unknown vital status: omits `deceased[x]`; emits `ageAge` when `bornString` is absent or `extension[pedigree-age-years]` when `bornString` is present
- `condition[]`: SNOMED CT coding + optional `text`, short text-only `{"text": label}`, or lossless custom `CodeableConcept` escape; optional `contributedToDeath: true` (deceased only), optional `onsetAge` (`1..=120` yr)
- `note[]`: deterministic genetic finding annotations (`"Genetic finding: <gene> [(<HGNC>)] [<variant>] - <status>"`) corresponding 1-to-1 with `pedigree-genetic-variant` extensions
- `extension[]`: graph edges (`pedigree-member-index`, `pedigree-mother-index`, `pedigree-father-index`, `pedigree-adopted`, `pedigree-twin-group`, `pedigree-monozygotic`, `pedigree-consanguineous-partner-index`), optional identity extensions (`pedigree-member-id`, `pedigree-display-label`, `pedigree-person-family`, `pedigree-person-given`), optional `pedigree-age-years` (paired with `bornString`), optional `pedigree-deceased-year` (paired with `deceasedAge`), and `0..=4` `pedigree-genetic-variant` extensions (`gene`, optional `hgnc`, optional `variant`, `status` as `valueCode` or `valueCodeableConcept`).

## 3. Terminology & Extension Bindings

| System | URI | Usage |
|---|---|---|
| HL7 v3-RoleCode | `http://terminology.hl7.org/CodeSystem/v3-RoleCode` | `FamilyMemberHistory.relationship` (23 role codes) |
| FHIR Administrative Gender | `http://hl7.org/fhir/administrative-gender` | `Patient.gender`, `FamilyMemberHistory.sex` |
| FHIR History Status | `http://hl7.org/fhir/history-status` | `FamilyMemberHistory.status` (`completed`, `partial`, `health-unknown`) |
| SNOMED CT | `http://snomed.info/sct` | 27 built-in hereditary & chronic conditions |
| HGNC | `http://www.genenames.org/geneId` | 31 built-in ACMG gene identifiers + lossless custom `HGNC:*` escape |
| LOINC | `http://loinc.org` | Variant assessment `69548-6`, gene `48018-6`, clinical significance `53037-8`, discrete variant `81252-9`, Answer codes `LA*` |
| UCUM | `http://unitsofmeasure.org` | Whole-year age quantities (`a` / `"yr"`) |
| Pedigree Variant Status | `https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status` | `obligate-carrier`, `negative-tested`, `carrier` |
| Pedigree Extensions | `https://lab.smarthealth.cards/StructureDefinition/pedigree-*` | 20 FSH-defined extensions for graph edges, age/death, identity, and familial variants |
| Closed Profiles | `https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-*` | Closed Bundle & resource profiles compiled in `profiles/` |

## 4. Derived-Artifact Provenance

`genetic-pedigree` emits **primary proband and pedigree entries only** — it computes no derived hereditary risk scores, carrier probabilities, or summary observations. Each relative's `FamilyMemberHistory.note[]` strings are deterministic human-readable renderings mirroring that member's recorded `pedigree-genetic-variant` extensions.
