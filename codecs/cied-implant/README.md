# cied-implant: Cardiac Implantable Device (CIED)

For wallet cards that describe a patient's cardiac implantable electronic device: pacemaker, ICD, CRT-D, CRT-P, leadless pacemaker, subcutaneous ICD or implantable loop recorder. A card lists the pulse generator and its leads, the MRI safety status, and optionally the programmed settings, pacemaker dependence, the last interrogation (battery) and per-chamber lead measurements.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle` (a `collection` Bundle). Its entries use the `shc2-cied-implant-*` profiles under the same base URL: `patient`, `generator`, `lead`, `organization`, `practitioner`, `mri-safety`, `settings`, `pacemaker-dependence`, `battery` and `lead-measurement`. Patient, generator, lead and organization derive from US Core 8.0.0 (`us-core-patient`, `us-core-implantable-device`, `us-core-organization`); codes follow ISO/IEEE 11073-10101 (MDC IDC) and SNOMED CT. FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/cied-implant/#contents). The Pack's own pieces:

- [`cied-implant-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#cied-implant/cied-implant-vocab-v1) — vocabulary: the Pack's code system `https://lab.smarthealth.cards/CodeSystem/cied-implant` (36 codes: MRI safety items, chambers, lead statuses, magnet responses, implant sites, pacing modes), 48 MDC IDC codes, 13 SNOMED CT device and body-site codes and 3 LOINC codes; the profile and code system URLs the cards use; and the codes treated as likely (MDC, SNOMED, the Pack codes, UCUM units such as `/min`, `Ohm`, `V`, `mV`, `T`, `W/kg`, `a`).
- [`cied-implant-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#cied-implant/cied-implant-prior-v1) — prior: which elements are usually present or absent (for example `Device.serialNumber` usually present, `Patient.telecom` usually absent), usual values of `Bundle.type`, `Device.status`, `Patient.gender` and `Observation.status`, and a warm-up text with common URLs and phrases ("MR Conditional", "Right ventricle (RV)").
- [`cied-implant-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#cied-implant/cied-implant-tables-v1) — lookup tables of whole CodeableConcepts, so a common concept is sent as a row number: 28 plain concepts (MDC IDC property and measurement codes, the Pack's MRI and rate-zone codes, observation categories) and 30 concepts that also carry `text` (device types, lead types, MRI statuses, chambers, lead statuses, polarities, pacing modes).
- [`cied-implant-view-v1`](https://lab.smarthealth.cards/packs/inspector/#cied-implant/cied-implant-view-v1) — profile rules. For Bundles that declare the closed Bundle profile: `type: collection` and the Bundle `meta.profile`; per resource, `id` and `meta.profile`; Device `patient`, and for leads `parent` (the generator) and `status: active`; generator `owner` (the Organization); Observation `status: final`, `subject` (Patient), `device` (generator), `performer` (Practitioner), `category: exam` on pacemaker dependence, and the UCUM system on component quantities. A second, open-world profile fills Device `status`/`patient`, Observation `status`/`subject`/`device` and Organization `active` for any other Bundle.

## FHIR mapping

Entries appear in this order, with `fullUrl` `resource:N` and references written as `resource:N`:

| Entry | Profile | Count | Content |
|---|---|---|---|
| Patient | `shc2-cied-implant-patient` | 1 | identifier, name, birthDate, optional gender |
| Device (generator) | `shc2-cied-implant-generator` | 1 | SNOMED type: `14106009` pacemaker, `72506001` ICD, `704707009` CRT-D, `704708004` CRT-P, `1204291003` leadless, `1236894001` S-ICD, `470646006` ILR; manufacturer, model, serial, optional UDI; properties for implant date (MDC `720901`), implant site (SNOMED `363698007` with a body structure plus a `cied-implant#site-*` code) and MRI safety status |
| Device (lead) | `shc2-cied-implant-lead` | 0..6 | SNOMED `360129009` pacing lead or `705939002` defibrillation lead; properties for chamber (MDC `720966`), lead status (MDC `720970`), implant date (`720964`), polarity (`720965`). Connected leads have `status: active` and `parent` = generator; abandoned or capped leads have `status: inactive` and no `parent` |
| Organization | `shc2-cied-implant-organization` | 0..1 | implanting center, referenced by generator `owner` |
| Practitioner | `shc2-cied-implant-practitioner` | 0..1 | electrophysiologist, referenced by every Observation `performer` |
| Observation | `shc2-cied-implant-mri-safety` | 1 | `cied-implant#mri-safety-status`; value `mr-conditional`, `mr-unsafe`, `mr-safe` or `mri-safety-unknown`; optional note; components for max static field (`T`), whole-body SAR (`W/kg`), whole-body scan allowed, MRI mode required, abandoned leads present |
| Observation | `shc2-cied-implant-settings` | 0..1 | MDC `730752` brady mode; components lower rate `730880`, upper tracking `731136`, upper sensor `731200`, VT/VF zone rates (all `/min`), magnet response `729472` |
| Observation | `shc2-cied-implant-pacemaker-dependence` | 0..1 | `cied-implant#pacemaker-dependent`, `valueBoolean`, category `exam` |
| Observation | `shc2-cied-implant-battery` | 0..1 | MDC `721280` battery status; components battery % (`721536`), longevity (`721472`, `a`), AT/AF burden (`737696`, `%`), recent shocks (`737824`, `1`) |
| Observation | `shc2-cied-implant-lead-measurement` | 0..6 | `cied-implant#lead-channel-measurements`, one per chamber, `bodySite` chamber, `device` = the lead; components coded with the chamber's MDC code plus `lead-impedance` (`Ohm`), `lead-pacing-threshold` (`V`) or `lead-sensing-amplitude` (`mV`) |

The view adds no derived, implied or `codec-provenance`-tagged entries: the decoded Bundle has exactly the entries that were encoded.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient and holds a CIED generator Device (SNOMED device-kind or MDC device-type code) or CIED Observations (the codes above or HL7 CardX IDCO observations); Bundles with an IPS Composition are not claimed. It then builds the closed Bundle above:

- keeps one Patient identifier and name (family plus 1–4 given names), gender and birthDate;
- keeps one generator (extra generators are reported), up to 6 leads with manufacturer, model and serial, the Organization referenced by the generator's `owner`, and a Practitioner's name text and one work phone;
- keeps the MRI safety, settings, pacemaker dependence, battery and up to 6 lead-measurement Observations; if no MRI safety status is present it adds one with "MRI Safety Information Unknown" and reports it; pacemaker dependence is dropped without settings, lead measurements without a battery Observation;
- reads FHIR R5 / CardX input: implant date and status from `DeviceAssociation`, generator type from MDC device-type codes (mapped to SNOMED), IDCO observation values, with battery longevity in months converted to years;
- truncates an MRI note longer than 160 UTF-8 bytes and keeps only the first note.

Everything else (other resource types, extra identifiers and UDI carriers, unknown properties, components, extensions) is listed as unmapped. If the pasted Bundle itself declares the closed Bundle profile, projection is strict: it refuses with the list of unmapped items instead of dropping them.

This Pack has no `budget.ts`, so there are no trimming steps.

## Files

- [`examples/`](examples/) — sample card contents (CRT-D, dual-chamber pacemaker, ICD with an abandoned lead, leadless pacemaker).
- [`profiles/`](profiles/) — FSH profiles, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection; tested by `from-bundle.test.ts`.
