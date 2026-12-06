# `genetic-pedigree` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `collection` `Bundle` and optional embedded-link card contents emitted by `genetic-pedigree`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `tables.rs`).

## 1. Output Contract

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point formatting:

- **Without `shlink`:** a bare FHIR R4 `Bundle` (`{"resourceType":"Bundle","type":"collection","entry":[...]}`).
- **With `shlink`:** a card contents object `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`.

Every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"` (zero relative `Type/id` references).

## 2. Bundle Entries

Let `hasPrac` = `1` if `counselorName` is present else `0`, `hasOrg` = `1` if `clinicName` is present else `0`, `groupIdx = 1 + hasPrac + hasOrg`, `C = members[0].conditions.length`, `V = members[0].variants.length`, `condBase = groupIdx + 1`, `varBase = condBase + C`, and `fmhBase = varBase + V`.

| Entry `fullUrl` | Resource | `id` | Notes |
|---|---|---|---|
| `resource:0` | `Patient` | `"0"` | Proband (`members[0]`) |
| `resource:1` *(optional)* | `Practitioner` | `"counselor"` | Present when `counselorName` is recorded |
| `resource:<1+hasPrac>` *(optional)* | `Organization` | `"clinic"` | Present when `clinicName` is recorded |
| `resource:<groupIdx>` | `Group` | `"pedigree"` | Family Pedigree cohort & full parent/twin/consanguineous graph |
| `resource:<condBase + c>` | `Condition` | `"proband-cond-<c+1>"` | One per proband condition (`0..C-1`) |
| `resource:<varBase + v>` | `Observation` | `"proband-var-<v+1>"` | One per proband genetic variant (`0..V-1`, LOINC `69548-6`) |
| `resource:<fmhBase + i - 1>` | `FamilyMemberHistory` | `"member-<i>"` | One per non-proband relative (`i = 1..N-1`) |

### 2.1 Proband `Patient` (`resource:0`)

- `id`: `"0"`
- `extension[]`: `pedigree-member-index` (`0`), optional graph extensions (`pedigree-mother-index`, `pedigree-father-index`, `pedigree-adopted`, `pedigree-twin-group`, `pedigree-monozygotic`, `pedigree-consanguineous-partner-index`), optional `pedigree-member-id`, `pedigree-display-label`, and `pedigree-age-years` (`valueQuantity`, UCUM `"a"`).
- `name`: `[{ family?, given? }]` when `members[0].name` is recorded.
- `gender`: `members[0].sex` (`"female"` | `"male"` | `"other"` | `"unknown"`).
- `birthDate`: `"YYYY"` when `birthYear` is recorded.
- Vital status: `deceasedBoolean: false` (`living`), `deceasedDateTime: "YYYY"` (`deceased` with `deceasedYear`), `deceasedBoolean: true` (`deceased` without `deceasedYear`), or omitted (`unknown`).

### 2.2 Optional `Practitioner` and `Organization`

- `Practitioner` (`id: "counselor"`): `name: [{"text": counselorName}]`.
- `Organization` (`id: "clinic"`): `name: clinicName`.

### 2.3 Family Pedigree `Group` (`id: "pedigree"`)

- `type`: `"person"`, `actual`: `true`, `name`: `"Family Pedigree"`, `quantity`: `members.length`.
- `managingEntity`: references `Organization` if present, else `Practitioner` if present, else omitted.
- `extension[]`:
  - `pedigree-recorded-date` (`valueDate`: `recordedDate`)
  - `pedigree-proband` (`valueReference`: `{"reference":"resource:0"}`)
  - Optional `pedigree-counselor` (`valueReference` to `Practitioner`)
  - Optional `pedigree-indication` (`valueString`)
  - Optional `pedigree-ancestry-notes` (`valueString`)
- `member[]`: one entry for every member `i = 0..N-1`, referencing `resource:0` for `i == 0` and `resource:<fmhBase + i - 1>` for `i >= 1`, with each `Group.member.extension[]` carrying `pedigree-member-index` plus any `pedigree-mother-index`, `pedigree-father-index`, `pedigree-adopted`, `pedigree-twin-group`, `pedigree-monozygotic`, and `pedigree-consanguineous-partner-index` edges so any pedigree renderer can reconstruct the complete graph directly from `Group`.

### 2.4 Proband `Condition` Resources (`id: "proband-cond-<1..C>"`)

- `clinicalStatus`: `active` (`http://terminology.hl7.org/CodeSystem/condition-clinical`)
- `verificationStatus`: `confirmed` (`http://terminology.hl7.org/CodeSystem/condition-ver-status`)
- `code`: SNOMED CT coding (`http://snomed.info/sct`) + optional `text` (`customLabel`) for built-in conditions, `{"text": customLabel}` for `"other"`, or the lossless custom `CodeableConcept` (`{ coding?, text? }`) when escaped (supporting SNOMED, ICD-10, MONDO, OMIM, or free-text).
- `subject`: `{"reference":"resource:0"}`
- `onsetAge`: optional UCUM `Age` (`unit: "yr"`, `code: "a"`)
- `recordedDate`: `recordedDate`
- Optional `extension[pedigree-contributed-to-death]`: `true` when `contributedToDeath` is `true`.

### 2.5 Proband Genetic Variant `Observation` Resources (`id: "proband-var-<1..V>"`)

- `status`: `"final"`
- `category`: `[laboratory (observation-category), GE (v2-0074)]`
- `code`: LOINC `69548-6` (*Genetic variant assessment*)
- `subject`: `{"reference":"resource:0"}`, `effectiveDateTime`: `recordedDate`, optional `performer`: `[{"reference":"resource:<pracIdx>"}]`
- `valueCodeableConcept`: for built-in statuses, LOINC `LA9634-2` (*Absent*) for `"negative-tested"` and LOINC `LA9633-4` (*Present*) for all other built-ins (`pathogenic`, `likely-pathogenic`, `vus`, `obligate-carrier`, `benign`, `likely-benign`, `carrier`); omitted when `status` is a custom `CodeableConcept` escape.
- `component[]`:
  - LOINC `48018-6` (*Gene studied [ID]*): HGNC coding (`http://www.genenames.org/geneId`) + `text` for the 31 built-in genes, or `text` only for custom genes.
  - LOINC `53037-8` (*Genetic variation clinical significance [Imp]*): LOINC Answer code (`LA6668-3`, `LA26332-9`, `LA26333-7`, `LA6675-8`, `LA26334-5`) or `pedigree-variant-status` code (`obligate-carrier`, `negative-tested`, `carrier`) + `text: status`, or the lossless custom `CodeableConcept` when escaped.
  - Optional LOINC `81252-9` (*Discrete genetic variant*): `valueCodeableConcept.text = variant` when `variant` is recorded.

### 2.6 Relative `FamilyMemberHistory` Resources (`id: "member-<1..N-1>"`)

- `status`: `member.status` (`"completed"` default when omitted, `"partial"`, `"entered-in-error"`, or `"health-unknown"`, `http://hl7.org/fhir/history-status`), `patient`: `{"reference":"resource:0"}`, `date`: `recordedDate`
- `name`: `displayLabel` if present, else formatted `given + " " + family` if `name` is present
- `relationship`: HL7 `v3-RoleCode` coding (`http://terminology.hl7.org/CodeSystem/v3-RoleCode`) for built-in relations, or the lossless custom `CodeableConcept` when escaped (e.g., `GRNDDAU`, `GRNDSON`, `STPMTH`, or `{ text }`)
- `sex`: `http://hl7.org/fhir/administrative-gender` coding
- `bornString`: `"YYYY"` when `birthYear` is recorded
- Vital status & age:
  - `living`: `deceasedBoolean: false` + optional `ageAge` (`yr` / `a`)
  - `deceased`: `deceasedAge` when `ageYears` is recorded (plus `extension[pedigree-deceased-year]` if `deceasedYear` is also recorded), else `deceasedDate: "YYYY"` when `deceasedYear` is recorded, else `deceasedBoolean: true`
  - `unknown`: omits `deceased[x]`, emits optional `ageAge`
- `condition[]`: SNOMED CT coding + optional `text` (`customLabel`), `{"text": customLabel}` for `"other"`, or the lossless custom `CodeableConcept` when escaped; optional `contributedToDeath: true`, optional `onsetAge` (`yr` / `a`)
- `note[]`: human-readable genetic finding annotation (`"Genetic finding: <gene> [(<HGNC>)] [<variant>] - <status>"`) for each recorded variant
- `extension[]`: graph edges (`pedigree-member-index`, `pedigree-mother-index`, `pedigree-father-index`, `pedigree-adopted`, `pedigree-twin-group`, `pedigree-monozygotic`, `pedigree-consanguineous-partner-index`), optional identity extensions (`pedigree-member-id`, `pedigree-display-label`, `pedigree-person-family`, `pedigree-person-given`), optional `pedigree-deceased-year`, and structured `pedigree-genetic-variant` extensions (`gene`, optional `hgnc`, optional `variant`, `status` as `valueCode` for built-ins or `valueCodeableConcept` for escapes) enabling 100% lossless round-trip extraction.

## 3. Terminology & Extension Bindings

| System | URI | Usage |
|---|---|---|
| HL7 v3-RoleCode | `http://terminology.hl7.org/CodeSystem/v3-RoleCode` | `FamilyMemberHistory.relationship` (23 role codes) |
| FHIR Administrative Gender | `http://hl7.org/fhir/administrative-gender` | `Patient.gender`, `FamilyMemberHistory.sex` |
| SNOMED CT | `http://snomed.info/sct` | 27 built-in hereditary & chronic conditions |
| HGNC | `http://www.genenames.org/geneId` | 31 built-in hereditary gene identifiers (`HGNC:*`) |
| LOINC | `http://loinc.org` | Variant assessment `69548-6`, gene `48018-6`, clinical significance `53037-8`, discrete variant `81252-9`, Answer codes `LA*` |
| UCUM | `http://unitsofmeasure.org` | Age quantities (`a` / `"yr"`) |
| Pedigree Variant Status | `https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status` | `obligate-carrier`, `negative-tested` |
| Pedigree Extensions | `https://lab.smarthealth.cards/StructureDefinition/pedigree-*` | Parent/twin/adoption/consanguinity graph edges and lossless metadata |
