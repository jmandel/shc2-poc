# `dental-chart` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` emitted by `dental-chart`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `tooth.rs`, `model.rs`).

## 1. Output Contract

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point formatting:

- **Clinical-only (no `shlink`):** bare FHIR R4 `Bundle` (`{"resourceType":"Bundle","type":"collection","entry":[...]}`).
- **Clinical + `shlink`:** card contents envelope `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`.
- **Link-only (`{ shlink }`):** `{"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`.

Every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`.

## 2. Bundle Entries

| Entry Order | `fullUrl` | Resource | `id` | Presence |
|---:|---|---|---|---|
| 0 | `resource:0` | `Patient` | `"0"` | Always |
| 1 | `resource:1` | `Practitioner` | `"1"` | Only when `provider` is present |
| next | `resource:<idx>` | `Observation` (Periodontal Summary) | `"perio-summary"` | Always |
| per charted tooth `N` (`1..32`, ascending) | `resource:<idx>` | `Observation` (Tooth Status) | `"tooth-<N>"` | Always for charted tooth |
| per charted tooth `N` | `resource:<idx>` | `Observation` (Periodontal Exam) | `"perio-<N>"` | When any of `probingMm`, `marginMm`, `bop`, `mobility`, `furcation` is present |
| per charted tooth `N` | `resource:<idx>` | `Observation` (Active Caries) | `"caries-<N>"` | When `caries` is present |
| per restoration `r` on tooth `N` (`0..restCount-1`) | `resource:<idx>` | `Observation` (Restoration) | `"restoration-<N>-<r>"` | One per restoration in canonical sorted order |

### 2.1 `Patient` (`resource:0`) and Optional `Practitioner` (`resource:1`)

- `Patient`: `id: "0"`. If neither `name` (`family` / `given`) nor `birthDate` is present, emits `"active":true`; otherwise emits optional `name: [{ family?, given? }]` and optional `birthDate` (`YYYY-MM-DD`).
- `Practitioner` (when `provider` is present): `id: "1"`, `name: [{"text": provider.name}]`.

### 2.2 Common `Observation` Fields

Every `Observation` in the bundle includes:
- `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam","display":"Exam"}]}]`
- `subject`: `{"reference":"resource:0"}`
- `performer`: `[{"reference":"resource:1"}]` *(only when `provider` is present)*
- `effectiveDateTime`: `"<examDate>"` (`YYYY-MM-DD`)

### 2.3 Periodontal Summary `Observation` (`id: "perio-summary"`)

Computed deterministically in pure integer arithmetic from all charted teeth:
- `code`: `CS#perio-summary` (*Periodontal examination summary*), `text: "Periodontal examination summary"`.
- `note`: `[{"text": note}]` *(only when `note` is present)*.
- `component[]` (9 components, all coded in `CS = "https://lab.smarthealth.cards/CodeSystem/dental-chart"` with UCUM units `http://unitsofmeasure.org`):

| Code | Display | Value | UCUM Unit |
|---|---|---|---|
| `teeth-present` | `Teeth present` | Count of `status == "present"` | `{teeth}` |
| `teeth-missing` | `Teeth missing` | Count of `status == "missing"` | `{teeth}` |
| `teeth-implants` | `Dental implants` | Count of `status == "implant"` | `{teeth}` |
| `sites-probed` | `Periodontal sites probed` | `6 * (teeth with probingMm)` | `{sites}` |
| `bop-percent` | `Bleeding on probing percentage` | `round(bop_sites * 1000 / bop_eval) / 10` (1 decimal, `0.0` if `bop_eval == 0`) | `%` |
| `sites-ge-4mm` | `Probing sites >= 4 mm` | Count of probed sites with depth `>= 4` | `{sites}` |
| `sites-ge-6mm` | `Probing sites >= 6 mm` | Count of probed sites with depth `>= 6` | `{sites}` |
| `max-probing-depth` | `Maximum probing depth` | Maximum probed depth in mm (`0` if none) | `mm` |
| `active-caries-teeth` | `Teeth with active caries` | Count of teeth with non-empty `caries` | `{teeth}` |

### 2.4 Per-Tooth Observations & `bodySite`

Every per-tooth `Observation` carries a triple-coded `bodySite`:
1. **SNOMED CT** (`http://snomed.info/sct`): permanent tooth structure SCTID from `TEETH` (`tooth.rs`), display `"Structure of permanent <maxillary|mandibular> <right|left> <tooth kind> tooth"`.
2. **ISO 3950 FDI** (`urn:iso:std:iso:3950`): two-digit FDI code (`18..11`, `21..28`, `38..31`, `41..48`), display `"FDI <fdi>"`.
3. **ADA Universal** (`http://terminology.hl7.org/CodeSystem/ada-universal-tooth-designation`): `"1"`..`"32"`, display `"Universal #<N>"`.
4. `text`: `"Tooth #<N> (FDI <fdi>)"`.

#### Tooth Status (`id: "tooth-<N>"`)
- `code`: `CS#tooth-status` (*Tooth status*).
- `valueCodeableConcept`: `CS#<status>` (`present`, `missing`, `implant`, `unerupted`, `root-tip`), or the lossless custom `CodeableConcept` (`{ coding?, text? }`) when escaped (e.g., impacted, partially erupted, retained primary, fractured, supernumerary, or free-text).

#### Periodontal Examination (`id: "perio-<N>"`)
- `code`: SNOMED CT `736535008` (*Periodontal pocket depth*), `text: "Periodontal examination"`.
- `component[]` in exact order:
  1. `probing-<site>` (`site ∈ {MB, B, DB, ML, L, DL}`): `valueQuantity` in `mm` (when `probingMm` present).
  2. `margin-<site>`: signed integer `valueQuantity` in `mm` (when `marginMm` present).
  3. `bop-<site>`: `valueBoolean` (when `bop` present).
  4. `mobility`: `valueInteger` `0..3` (*Tooth mobility (Miller grade)*, when `mobility` present).
  5. `furcation`: `valueInteger` `0..3` (*Furcation involvement grade*, when `furcation` present).

#### Active Dental Caries (`id: "caries-<N>"`)
- `code`: SNOMED CT `80967001` (*Dental caries*), `text: "Active dental caries"`.
- `valueCodeableConcept`: for built-in surfaces, `coding[]` with one `CS#surface-<S>` entry per set surface in canonical order `M, O, D, B, L, I, F, R` and comma-separated `text` (e.g., `"M,O"`). For a single custom `CodeableConcept` surface, emitted verbatim with zero fabricated URIs. For mixed built-in + custom surfaces, combines all codings with comma-separated summary `text`.

#### Restorations (`id: "restoration-<N>-<idx>"`)
- `code`: `CS#restoration-<kind>` (`amalgam`, `composite`, `crown`, `veneer`, `pontic`, `root-canal`, `sealant`), or the lossless custom `CodeableConcept` when escaped (e.g., inlay/onlay, glass ionomer, post-and-core, abutment, implant crown, temporary restoration, or free-text).
- `valueCodeableConcept`: surface codings / custom `CodeableConcept` as above when `surfaces` is present; otherwise `CS#full-tooth` (*Whole tooth / unspecified surfaces*, `text: "Whole tooth"`).

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| Dental Chart Codec CodeSystem | `https://lab.smarthealth.cards/CodeSystem/dental-chart` | Summary metrics, tooth status, site components, surfaces, restorations |
| SNOMED CT | `http://snomed.info/sct` | Permanent tooth `bodySite` SCTIDs, `736535008` (pocket depth), `80967001` (caries) |
| ISO 3950 FDI | `urn:iso:std:iso:3950` | FDI permanent tooth numbering in `bodySite` |
| ADA Universal | `http://terminology.hl7.org/CodeSystem/ada-universal-tooth-designation` | Universal `1..32` tooth numbering in `bodySite` |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `exam` |
| UCUM | `http://unitsofmeasure.org` | `mm`, `%`, `{teeth}`, `{sites}` |

## 4. Derived-Artifact Provenance

The `perio-summary` `Observation` is deterministically computed from the per-tooth findings encoded in the card (at zero extra QR bytes) without emitting a `meta.tag` entry.
