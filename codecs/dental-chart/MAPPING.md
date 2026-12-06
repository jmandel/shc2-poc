# `dental-chart` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the closed FHIR R4 `Bundle` contract accepted by `shc_encode` and emitted deterministically by `shc_decode` for `dental-chart` (source: `rust/core/src/bundle.rs`, `json.rs`, `tooth.rs`, `model.rs`, and `profiles/input/fsh/*.fsh`).

## 1. Card-Contents Envelope Contract

Both `shc_encode` and `shc_decode` use the canonical CODEC-ABI v0.2 card-contents envelope with fixed key order and zero floating-point formatting:

- **Clinical-only (no `shlink`):** `{"bundle":<Bundle>}`
- **Clinical + `shlink`:** `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`
- **Link-only:** `{"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`

On `shc_encode` input, bare `{ "resourceType": "Bundle", ... }`, empty `{}`, unknown keys, duplicate keys, `contained`, extensions, `modifierExtension`, primitive extensions (`_*`), `entered-in-error` statuses, and dangling references are strictly rejected with `MALFORMED`.

On `shc_decode` output, the Bundle declares `meta.profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle"]`, every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), every internal reference uses `"resource:N"`, and every resource declares its closed `shc2-dental-chart-*` profile URL.

## 2. Bundle Entries & Profiles

| Entry Order | `fullUrl` | Resource & Profile | `id` | Presence |
|---:|---|---|---|---|
| 0 | `resource:0` | `Patient` (`shc2-dental-chart-patient`) | `"0"` | Always (`1..1`) |
| 1 | `resource:1` | `Practitioner` (`shc2-dental-chart-practitioner`) | `"1"` | Only when clinician present (`0..1`) |
| next | `resource:<idx>` | `Observation` Periodontal Summary (`shc2-dental-chart-perio-summary`) | `"perio-summary"` | Always on decode; optional on input (`0..1`) |
| per charted tooth `N` (`1..32`, ascending) | `resource:<idx>` | `Observation` Tooth Status (`shc2-dental-chart-tooth-status`) | `"tooth-<N>"` | Always for charted tooth (`0..32`) |
| per charted tooth `N` | `resource:<idx>` | `Observation` Periodontal Exam (`shc2-dental-chart-perio`) | `"perio-<N>"` | When any probing/margin/BOP/mobility/furcation is recorded (`0..32`) |
| per charted tooth `N` | `resource:<idx>` | `Observation` Active Caries (`shc2-dental-chart-caries`) | `"caries-<N>"` | When active caries surfaces are recorded (`0..32`) |
| per restoration `r` on tooth `N` (`0..restCount-1`) | `resource:<idx>` | `Observation` Restoration (`shc2-dental-chart-restoration`) | `"restoration-<N>-<r>"` | One per restoration in canonical sorted order (`0..192`) |

### 2.1 `Patient` (`resource:0`) and Optional `Practitioner` (`resource:1`)

- `Patient` (`shc2-dental-chart-patient`): `id: "0"`. Carries optional `name: [{ family?, given? }]` (`family` `1..=64` B, `given` `1..=4` entries of `1..=48` B; `text` forbidden) and optional `birthDate` (`YYYY-MM-DD`, `1900..=2099`). When both `name` and `birthDate` are omitted, emits `"active": true`.
- `Practitioner` (`shc2-dental-chart-practitioner`, optional): `id: "1"`, `name: [{"text": "<clinician name>"}]` (`1..=80` B; `family`/`given` forbidden).

### 2.2 Common `Observation` Fields

Every `Observation` in the bundle includes:
- `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam","display":"Exam"}]}]`
- `subject`: `{"reference":"resource:0"}` (resolves to Bundle `Patient`)
- `performer`: `[{"reference":"resource:1"}]` *(required on every Observation iff a `Practitioner` is present in the Bundle; forbidden otherwise)*
- `effectiveDateTime`: `"YYYY-MM-DD"` (`2000-01-01..=2099-12-31`, identical across every Observation in the Bundle)

### 2.3 Periodontal Summary `Observation` (`id: "perio-summary"`)

Computed deterministically in pure integer arithmetic from all charted teeth and tagged as codec-derived:
- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary"]`
- `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Computed deterministically by WASM codec from charted tooth findings"}]`
- `code`: `CS#perio-summary` (*Periodontal examination summary*), `text: "Periodontal examination summary"`.
- `note`: `[{"text": note}]` *(optional clinical exam summary note, `1..=128` B)*.
- `component[]` (9 components, all coded in `CS = "https://lab.smarthealth.cards/CodeSystem/dental-chart"` with UCUM units `http://unitsofmeasure.org`):

| Code | Display | Value | UCUM Unit |
|---|---|---|---|
| `teeth-present` | `Teeth present` | Count of `status == "present"` | `{teeth}` |
| `teeth-missing` | `Teeth missing` | Count of `status == "missing"` | `{teeth}` |
| `teeth-implants` | `Dental implants` | Count of `status == "implant"` | `{teeth}` |
| `sites-probed` | `Periodontal sites probed` | `6 * (teeth with probing)` | `{sites}` |
| `bop-percent` | `Bleeding on probing percentage` | `round(bop_sites * 1000 / bop_eval) / 10` (1 decimal, `0.0` if `bop_eval == 0`) | `%` |
| `sites-ge-4mm` | `Probing sites >= 4 mm` | Count of probed sites with depth `>= 4` | `{sites}` |
| `sites-ge-6mm` | `Probing sites >= 6 mm` | Count of probed sites with depth `>= 6` | `{sites}` |
| `max-probing-depth` | `Maximum probing depth` | Maximum probed depth in mm (`0` if none) | `mm` |
| `active-caries-teeth` | `Teeth with active caries` | Count of teeth with non-empty caries | `{teeth}` |

### 2.4 Per-Tooth Observations & `bodySite`

Every per-tooth `Observation` carries a triple-coded `bodySite` (`shc2-dental-chart-tooth-body-site`):
1. **SNOMED CT** (`http://snomed.info/sct`): permanent tooth structure SCTID from `TEETH` (`tooth.rs`), display `"Structure of permanent <maxillary|mandibular> <right|left> <tooth kind> tooth"`.
2. **HL7 THO `ex-tooth` (FDI)** (`http://terminology.hl7.org/CodeSystem/ex-tooth`): two-digit FDI permanent tooth code (`11..18`, `21..28`, `31..38`, `41..48`), display `"<fdi>"`.
3. **HL7 THO ADA Universal** (`http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem`): `"1"`..`"32"`.
4. `text`: `"Tooth #<N> (FDI <fdi>)"`.

On `shc_encode` input, `bodySite.coding[]` accepts `1..=3` codings from those three official systems, requiring all supplied codings to agree on the same permanent tooth `1..=32`.

#### Tooth Status (`id: "tooth-<N>"`, `shc2-dental-chart-tooth-status`)
- `code`: `CS#tooth-status` (*Tooth status*).
- `valueCodeableConcept`: `CS#<status>` (`present`, `missing`, `implant`, `unerupted`, `root-tip`), or a lossless custom `CodeableConcept` (`{ coding?, text? }`) escape.

#### Periodontal Examination (`id: "perio-<N>"`, `shc2-dental-chart-perio`)
- `code`: SNOMED CT `286546002` (*Depth of periodontal pocket*), `text: "Periodontal examination"`.
- `component[]` in exact order:
  1. `probing-<site>` (`site ∈ {MB, B, DB, ML, L, DL}`): `valueQuantity` in `mm` (`0..=15`; all 6 sites or none).
  2. `margin-<site>`: signed integer `valueQuantity` in `mm` (`-10..=+10`; all 6 sites or none).
  3. `bop-<site>`: `valueBoolean` (all 6 sites or none).
  4. `mobility`: `valueInteger` `0..=3` (*Tooth mobility (Miller grade)*).
  5. `furcation`: `valueInteger` `0..=3` (*Furcation involvement grade*).

#### Active Dental Caries (`id: "caries-<N>"`, `shc2-dental-chart-caries`)
- `code`: SNOMED CT `80967001` (*Dental caries*), `text: "Active dental caries"`.
- `valueCodeableConcept`: for built-in surfaces, `coding[]` with one `CS#surface-<S>` entry per set surface in canonical order `M, O, D, B, L, I, F, R` and comma-separated `text` (e.g., `"M,O"`). For a single custom `CodeableConcept` surface, emitted verbatim with zero fabricated URIs. For mixed built-in + custom surfaces, combines all codings with comma-separated summary `text`.

#### Restorations (`id: "restoration-<N>-<idx>"`, `shc2-dental-chart-restoration`)
- `code`: `CS#restoration-<kind>` (`amalgam`, `composite`, `crown`, `veneer`, `pontic`, `root-canal`, `sealant`), or a lossless custom restorative `CodeableConcept`.
- `valueCodeableConcept`: surface codings / custom `CodeableConcept` as above when surfaces are recorded; otherwise `CS#full-tooth` (*Whole tooth / unspecified surfaces*, `text: "Whole tooth"`).

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| Dental Chart Codec CodeSystem | `https://lab.smarthealth.cards/CodeSystem/dental-chart` | Summary metrics, tooth status, site components, surfaces, restorations |
| Codec Provenance CodeSystem | `https://lab.smarthealth.cards/CodeSystem/codec-provenance` | `codec-derived` provenance tag on `perio-summary` |
| SNOMED CT | `http://snomed.info/sct` | Permanent tooth `bodySite` SCTIDs, `286546002` (Depth of periodontal pocket), `80967001` (Dental caries) |
| HL7 THO Oral Site Codes (FDI) | `http://terminology.hl7.org/CodeSystem/ex-tooth` | FDI permanent tooth numbering (`11..48`) in `bodySite` |
| HL7 THO ADA Universal Tooth Designation | `http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem` | Universal `1..32` permanent tooth numbering in `bodySite` |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `exam` |
| UCUM | `http://unitsofmeasure.org` | `mm`, `%`, `{teeth}`, `{sites}` |

## 4. Derived-Artifact Provenance & Input Verification

The `perio-summary` `Observation` is deterministically computed from the per-tooth findings encoded in the card (at zero extra QR bytes) and tagged with `meta.tag` `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`. On `shc_encode` input, `perio-summary` is optional when at least one tooth `Observation` is present and no exam `note` is recorded; whenever `perio-summary` is present on input, all 9 derived component values are mathematically verified against the primary tooth `Observation`s, and any discrepancy is rejected as `MALFORMED`.
