# `vision-rx` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` emitted by `vision-rx`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `util.rs`).

## 1. Output Contract

`shc_decode` emits a bare, minified UTF-8 JSON FHIR R4 `Bundle` (`resourceType: "Bundle"`, `type: "collection"`) with fixed key order and zero floating-point formatting. Every entry uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`.

## 2. Bundle Entries

Let `hasPrescriber` be `1` when `prescriber` is present and `0` otherwise.

| `fullUrl` | Resource | `id` | Presence |
|---|---|---|---|
| `resource:0` | `Patient` | `"0"` | Always |
| `resource:1` | `Practitioner` | `"1"` | Only when `prescriber` is present |
| `resource:<1 + hasPrescriber>` | `VisionPrescription` | `"<1 + hasPrescriber>"` | Always |
| `resource:<2 + hasPrescriber>` | `Observation` (Pupillary Distance) | `"<2 + hasPrescriber>"` | Only when any of `pdMm`, `pdRightMm`, `pdLeftMm` is present |

### 2.1 `Patient` (`resource:0`)

- `resourceType`: `"Patient"`, `id`: `"0"`
- Optional `name`: `[{"family": ..., "given": [...]}]` (omitted when both are empty)
- Optional `birthDate`: `"YYYY-MM-DD"`

### 2.2 `Practitioner` (`resource:1`, optional)

Emitted only when `prescriber` is present:
- `resourceType`: `"Practitioner"`, `id`: `"1"`
- Optional `identifier` (when `npi` is present): `[{"system":"http://hl7.org/fhir/sid/us-npi","value":"<10-digit zero-padded NPI>"}]`
- Optional `name`: `[{"family": ..., "given": [...]}]`
- Optional `qualification` (when `qualification` is present): `[{"code":{"text": prescriber.qualification}}]`

### 2.3 `VisionPrescription` (`resource:<1 + hasPrescriber>`)

- `resourceType`: `"VisionPrescription"`, `id`: `"<idx>"`
- Optional `extension` (when `expires` is present):
  `[{"url":"https://lab.smarthealth.cards/StructureDefinition/vision-rx-expires","valueDate":"<expires>"}]`
- `status`: `"active"`
- `created`: `"<dateWritten>"`
- `patient`: `{"reference":"resource:0"}`
- `dateWritten`: `"<dateWritten>"`
- Optional `prescriber` (when `prescriber` is present): `{"reference":"resource:1"}`
- `lensSpecification[]` (one entry per item in `lensSpecifications[]`, in input order):
  - `product`: `{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct","code":"lens","display":"Lens"}]}` or `code: "contact", display: "Contact Lens"`
  - `eye`: `"right"` or `"left"`
  - Optional fixed-point decimals (exact integer formatting with minimal trailing fractional zeros):
    - `sphere`, `cylinder`, `add`, `power`: quarter-diopter decimals (`-2`, `-1.5`, `-1.25`, `0.75`)
    - `axis`: integer degrees (`1..180`)
    - `prism[]`: `[{"amount": <quarter-diopter decimal>, "base": "<up|down|in|out>"}]`
    - `backCurve`: hundredths-of-mm decimal (`8.6`, `8.65`, `9`)
    - `diameter`: tenths-of-mm decimal (`14`, `14.2`)
  - Optional `duration`: `{"value": <1..365>, "unit": "<d|wk|mo>", "system": "http://unitsofmeasure.org", "code": "<d|wk|mo>"}`
  - Optional `color`, `brand`
  - Optional `note`: `[{"text": spec.note}]`

### 2.4 Pupillary Distance `Observation` (`resource:<2 + hasPrescriber>`, optional)

Emitted only when at least one of `pdMm`, `pdRightMm`, or `pdLeftMm` is present:
- `resourceType`: `"Observation"`, `id`: `"<idx>"`, `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam","display":"Exam"}]}]`
- `code`: `{"coding":[{"system":"http://loinc.org","code":"79886-8","display":"Pupillary distance"}]}`
- `subject`: `{"reference":"resource:0"}`
- `effectiveDateTime`: `"<dateWritten>"`
- Optional `valueQuantity` (when `pdMm` is present): half-mm decimal (`63`, `63.5`), UCUM `mm`
- Optional `component[]` (when `pdRightMm` and/or `pdLeftMm` is present):
  - Right: `{"code":{"text":"Right monocular pupillary distance"},"valueQuantity":{... mm}}`
  - Left: `{"code":{"text":"Left monocular pupillary distance"},"valueQuantity":{... mm}}`

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| Vision Prescription Product | `http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct` | `lens`, `contact` |
| LOINC | `http://loinc.org` | `79886-8` (*Pupillary distance*) |
| US NPI | `http://hl7.org/fhir/sid/us-npi` | Prescriber 10-digit identifier |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `exam` |
| UCUM | `http://unitsofmeasure.org` | `mm`, `d`, `wk`, `mo` |
| Expiration Extension | `https://lab.smarthealth.cards/StructureDefinition/vision-rx-expires` | Optional `valueDate` on `VisionPrescription` |

## 4. Derived-Artifact Provenance

`vision-rx` emits only direct structured prescription and pupillary distance resources; it does not synthesize derived resources or `codec-derived` tags.
