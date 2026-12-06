/**
 * eye-exam model: comprehensive Eyes on FHIR (HL7 Eye Care IG) longitudinal glaucoma,
 * intraocular pressure (IOP), visual acuity, visual field, OCT retinal nerve fiber layer
 * (RNFL), and optical eyeglasses/contact lens `VisionPrescription` record.
 *
 * Normative TypeScript definition of the JSON input encoded by `eye-exam.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/eye-exam/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"` (Eyes on FHIR / HL7 Eye Care IG:
 *   `Patient`, optional `Practitioner`/`Organization`, optional `Condition`, optional
 *   `MedicationStatement`, optional Target IOP `Goal`s, optional pachymetry `Observation`s,
 *   per-visit lateralized ophthalmic `Observation`s, optional `VisionPrescription`s with
 *   optional per-prescription `Practitioner` and pupillary distance `Observation` `LOINC#79886-8`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: MSB-first integer-only bitstream with date-delta coding, per-eye 8-bit presence
 *   bitmasks, per-eye 3-tier integer delta prediction (`0.1` mmHg IOP, `0.01` LogMAR VA, `0.1` C/D,
 *   `0.1` dB VF MD/PSD, `1` µm RNFL/CCT), fixed-point optical prescription bit-packing (`0.25` D
 *   optical powers/prism, `1°` axis, `0.01` mm base curve, `0.1` mm diameter, `0.5` mm pupillary
 *   distance, adjacent lens string deduplication), `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`,
 *   `<= 2048` uncompressed bytes), optional pooled SMART Health Link (`shc2-codec-kit::shlink`),
 *   max `4096` wire bytes
 * - Derived artifacts: visual acuity `Observation`s include a deterministically derived Snellen
 *   equivalent `component` (`Snellen equivalent (derived)`) computed in pure integer arithmetic
 *   from exact LogMAR hundredths; no standalone `codec-derived` resources are synthesized
 * - Entry type: `EyeExamRecord` (`shc_decode` emits a bare FHIR R4 `Bundle` when `shlink` is
 *   absent, or card contents `{ bundle, shlink }` when `shlink` is present)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates & times: `patient.birthDate`, `visits[].date`, `prescriptions[].dateWritten`, and
 *   `prescriptions[].expires` are ISO calendar dates `YYYY-MM-DD` in `1900-01-01..=2155-12-31`
 *   (`17`-bit day offset `0..=93501` since `1900-01-01`). `expires` MUST be strictly `1..=4095`
 *   days after `dateWritten`. Optional `visits[].timeHhMm` is 24-hour clock time `HH:MM`
 *   (`00:00..=23:59`, formatted in FHIR `effectiveDateTime` as `YYYY-MM-DDTHH:MM:00Z`).
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" and emit no
 *   corresponding FHIR element or resource. An empty `patient` object `{}` is valid (`Patient`
 *   emits only `{"resourceType":"Patient","id":"0"}`). `glaucomaDiagnosis: "none"` explicitly
 *   emits a refuted glaucoma `Condition` (`verificationStatus = refuted`), distinct from omission.
 *   On decode, `VisionPrescription.status` is always `"active"` and `VisionPrescription.created`
 *   mirrors `dateWritten`.
 * - Numeric precision & grammar: Exam measurements, `axis`, and `duration.value` are exact integers
 *   (decimals rejected). Optical prescription decimal fields MUST be exact multiples of their
 *   fixed step (`0.25` D for `sphere`/`cylinder`/`add`/`power`/`prism[].amount`; `0.01` mm for
 *   `backCurve`; `0.1` mm for `diameter`; `0.5` mm for `pdMm`/`pdRightMm`/`pdLeftMm`).
 *   Scientific notation (`e`/`E`), leading zeros (`01`), and `-0` are rejected everywhere. Decoded
 *   FHIR numbers strip trailing fractional zeros canonically (e.g., `16.5`, `-2`, `-1.25`, `63.5`).
 * - Ordering: `visits` MUST be chronologically sorted (`visits[i].date >= visits[i - 1].date`;
 *   for same-day visits, untimed entries MUST precede timed entries and timed entries MUST be
 *   non-decreasing by `timeHhMm`). `prescriptions`, `lensSpecifications`, and `prism` preserve
 *   exact input order on encode and decode. Duplicate object keys are rejected.
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control
 *   characters (`< 0x20` or `0x7F`).
 * - Unknown properties: Objects accept only the fields listed here; extra keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology
 *   binding (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": { "family": "Okafor", "given": ["Amara"], "birthDate": "1986-02-19" },
 *   "visits": [
 *     {
 *       "date": "2026-04-12",
 *       "od": { "iopMmHgTenths": 150, "tonometryMethod": "icare-rebound", "vaCorrectedLogMarHundredths": 0 },
 *       "os": { "iopMmHgTenths": 155, "tonometryMethod": "icare-rebound", "vaCorrectedLogMarHundredths": 0 }
 *     }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for an `eye-exam` card: comprehensive eye-care record combining
 * longitudinal exam visits (`0..=64` visits across OD and OS), optional optical eyeglasses
 * and/or contact lens prescriptions (`0..=4` `VisionPrescription`s with optional pupillary
 * distance), patient demographics, managing clinician/clinic metadata, glaucoma baseline
 * (pachymetry, target IOP, diagnosis, drop regimen), and an optional embedded SMART Health
 * Link (`shlink`) to full OCT or visual field PDFs.
 *
 * Cross-field rule: at least one visit OR one prescription MUST be present
 * (`visits.length >= 1 || (prescriptions?.length ?? 0) >= 1`).
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`), or `{ bundle, shlink }` card contents when
 * `shlink` is present.
 */
export interface EyeExamRecord {
  /**
   * Patient identity mapped to FHIR R4 `Patient` at `resource:0`.
   * Required object; an empty object `{}` is valid and emits `{"resourceType":"Patient","id":"0"}`.
   */
  patient: EyeExamPatient;
  /**
   * Optional managing ophthalmologist, optometrist, and/or eye clinic (`Practitioner` and/or
   * `Organization` referenced by `Observation.performer`, and used as the fallback
   * `VisionPrescription.prescriber` when a prescription omits its own `prescriber` and a
   * top-level `Practitioner` is emitted).
   * Omitted: no top-level `Practitioner` or `Organization` resource is emitted.
   * Cross-field rule: if provided, MUST NOT be empty (at least one field MUST be present).
   */
  clinician?: EyeExamClinician;
  /**
   * Optional right-eye (OD) target upper-bound intraocular pressure in whole mmHg (`5..=40`).
   * Maps to a FHIR R4 `Goal` (`lifecycleStatus: "active"`, `target[0].measure = LOINC#79892-6`,
   * `detailRange.high` in UCUM `mm[Hg]`). Omitted: no OD target `Goal` emitted.
   * @code http://loinc.org|79892-6
   * @minimum 5
   * @maximum 40
   * @example 15
   */
  targetIopOdMmHg?: number;
  /**
   * Optional left-eye (OS) target upper-bound intraocular pressure in whole mmHg (`5..=40`).
   * Maps to a FHIR R4 `Goal` (`lifecycleStatus: "active"`, `target[0].measure = LOINC#79893-4`,
   * `detailRange.high` in UCUM `mm[Hg]`). Omitted: no OS target `Goal` emitted.
   * @code http://loinc.org|79893-4
   * @minimum 5
   * @maximum 40
   * @example 16
   */
  targetIopOsMmHg?: number;
  /**
   * Optional right-eye (OD) baseline central corneal thickness (pachymetry) in whole micrometers
   * (`350..=750` µm). Maps to an `Observation` (`LOINC#79825-6`, `bodySite = SNOMED#24028007`,
   * UCUM `um`). Omitted: not recorded.
   * @code http://loinc.org|79825-6
   * @minimum 350
   * @maximum 750
   * @example 528
   */
  pachymetryOdUm?: number;
  /**
   * Optional left-eye (OS) baseline central corneal thickness (pachymetry) in whole micrometers
   * (`350..=750` µm). Maps to an `Observation` (`LOINC#79826-4`, `bodySite = SNOMED#7771000`,
   * UCUM `um`). Omitted: not recorded.
   * @code http://loinc.org|79826-4
   * @minimum 350
   * @maximum 750
   * @example 532
   */
  pachymetryOsUm?: number;
  /**
   * Optional ophthalmic / glaucoma diagnostic classification mapped to a FHIR R4 `Condition`
   * (`Condition.code`). Accepts a compact built-in SNOMED CT keyword (`GlaucomaDiagnosis`) or a
   * custom FHIR R4 `CodeableConcept` escape (e.g., congenital/pseudoexfoliative/pigmentary/
   * neovascular/uveitic glaucoma, AMD, diabetic retinopathy, cataract, keratoconus, or `{ text }`).
   * Omitted: no `Condition` emitted (distinct from `"none"`, which emits a `refuted` glaucoma `Condition`).
   */
  glaucomaDiagnosis?: GlaucomaDiagnosis | CodeableConcept;
  /**
   * Optional summary of current topical ocular hypotensive medications (`MedicationStatement`
   * with `status: "active"`, `medicationCodeableConcept.text`, and `dosage[0].route = SNOMED#54485002`
   * *Ophthalmic route*), `1..=160` UTF-8 bytes, no ASCII control characters.
   * Omitted: no `MedicationStatement` emitted.
   * @maxLength 160
   * @example "Latanoprost 0.005% QHS OU; Timolol 0.5% BID OD"
   */
  dropRegimen?: string;
  /**
   * Chronologically ordered longitudinal eye-care visits (`0..=64` entries).
   * May be empty `[]` for pure optical prescription cards when `prescriptions` has `1..=4` entries.
   * Cross-field ordering rules:
   * - `visits.length >= 1 || (prescriptions?.length ?? 0) >= 1`.
   * - `visits[i].date >= visits[i - 1].date`.
   * - On identical dates, an untimed visit MUST NOT follow a timed visit, and consecutive timed
   *   visits MUST satisfy `visits[i].timeHhMm >= visits[i - 1].timeHhMm`.
   * @minItems 0
   * @maxItems 64
   */
  visits: EyeExamVisit[];
  /**
   * Optional eyeglasses and/or contact lens optical prescriptions (`1..=4` entries when provided;
   * empty array `[]` is rejected—omit the field instead).
   * Each entry emits a FHIR R4 `VisionPrescription` (`status: "active"`), an optional
   * per-prescription `Practitioner` when `prescriber` is specified, and an optional pupillary
   * distance `Observation` (`LOINC#79886-8`) when any PD measurement is recorded.
   * @minItems 1
   * @maxItems 4
   */
  prescriptions?: EyePrescription[];
  /**
   * Optional embedded SMART Health Link (`shlink`) pointing to supplemental imaging or perimetry
   * documents (such as full OCT scans or Humphrey Visual Field PDFs).
   * When present, `shc_decode` wraps its output as `{ bundle, shlink }` instead of a bare `Bundle`.
   * Omitted: no embedded link is carried.
   */
  shlink?: EyeExamShlink;
}

/* ── Patient & header metadata ── */

/**
 * Patient identity mapped to FHIR R4 `Patient` at `resource:0`.
 * All fields are optional; `{}` is accepted.
 */
export interface EyeExamPatient {
  /**
   * Patient family (last) name (`Patient.name[0].family`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 64
   * @example "Ramirez"
   */
  family?: string;
  /**
   * Patient given (first/middle) names (`Patient.name[0].given`), `1..=4` non-empty strings,
   * each `1..=64` UTF-8 bytes with no ASCII control characters (`< 0x20` or `0x7F`).
   * Omitted: not recorded (empty array `[]` is rejected).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
  /**
   * Patient date of birth (`Patient.birthDate`) as `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
   * Omitted: not recorded.
   */
  birthDate?: EyeExamDate;
  /**
   * Patient administrative gender (`Patient.gender`). Omitted: not recorded.
   */
  gender?: AdministrativeGender;
}

/**
 * Managing clinician and/or eye clinic metadata mapped to FHIR R4 `Practitioner` and/or
 * `Organization`. When `EyeExamRecord.clinician` is present, at least one field MUST be set.
 */
export interface EyeExamClinician {
  /**
   * Clinician display name (`Practitioner.name[0].text`), `1..=80` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 80
   * @example "Dr. Elena Rostova, MD"
   */
  name?: string;
  /**
   * 10-digit US National Provider Identifier (`Practitioner.identifier[0]` with
   * `system: "http://hl7.org/fhir/sid/us-npi"`). Omitted: not recorded.
   * @code http://hl7.org/fhir/sid/us-npi
   */
  npi?: NpiNumber;
  /**
   * Eye clinic or practice name (`Organization.name`), `1..=96` UTF-8 bytes,
   * no ASCII control characters. Omitted: no `Organization` resource emitted.
   * @maxLength 96
   * @example "Pacific Glaucoma & Optic Nerve Institute"
   */
  clinicName?: string;
  /**
   * Clinic or clinician telephone number (`telecom[0]` with `system: "phone"`, placed on
   * `Organization` when `clinicName` is present, else on `Practitioner`), `1..=32` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 32
   * @example "+1-415-555-0184"
   */
  phone?: string;
}

/**
 * Per-prescription prescribing clinician mapped to a dedicated FHIR R4 `Practitioner`
 * referenced by `VisionPrescription.prescriber`.
 * When `EyePrescription.prescriber` is present, at least one of `name` or `npi` MUST be supplied.
 */
export interface EyePrescriptionPrescriber {
  /**
   * Prescriber display name (`Practitioner.name[0].text`), `1..=80` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 80
   * @example "Dr. Naomi Takahashi, OD"
   */
  name?: string;
  /**
   * 10-digit US National Provider Identifier (`Practitioner.identifier[0]` with
   * `system: "http://hl7.org/fhir/sid/us-npi"`). Omitted: not recorded.
   * @code http://hl7.org/fhir/sid/us-npi
   */
  npi?: NpiNumber;
}

/* ── Clinical payload structures ── */

/**
 * One eye-care examination visit containing right-eye (`od`) and/or left-eye (`os`) clinical
 * measurements at a specific date (and optional time of day for diurnal IOP tracking).
 * Cross-field rule: at least one of `od` or `os` MUST be present.
 */
export interface EyeExamVisit {
  /**
   * Examination calendar date (`Observation.effectiveDateTime` date portion) as `YYYY-MM-DD`
   * in `1900-01-01..=2155-12-31`.
   */
  date: EyeExamDate;
  /**
   * Optional 24-hour examination time (`HH:MM`, `00:00..=23:59`) for diurnal IOP curve tracking.
   * When present, `Observation.effectiveDateTime` is emitted as `YYYY-MM-DDTHH:MM:00Z`
   * (clinic local wall-clock time formatted as a valid FHIR R4 `dateTime`).
   * Omitted: `Observation.effectiveDateTime` is emitted as date-only `YYYY-MM-DD`.
   */
  timeHhMm?: TimeHhMm;
  /**
   * Right-eye (oculus dexter, OD; `bodySite = SNOMED#24028007`) measurements for this visit.
   * Omitted: right eye not measured at this visit. If provided, MUST NOT be empty.
   */
  od?: EyeMeasurement;
  /**
   * Left-eye (oculus sinister, OS; `bodySite = SNOMED#7771000`) measurements for this visit.
   * Omitted: left eye not measured at this visit. If provided, MUST NOT be empty.
   */
  os?: EyeMeasurement;
  /**
   * Optional clinical visit note (`Observation.note[0].text` attached to the first `Observation`
   * emitted for this visit), `1..=160` UTF-8 bytes, no ASCII control characters.
   * Omitted: not recorded.
   * @maxLength 160
   * @example "At target IOP OU; VF & OCT stable"
   */
  note?: string;
}

/**
 * Lateralized ophthalmic measurements for a single eye (OD or OS) during one visit.
 * Each present field maps to a dedicated lateralized FHIR R4 `Observation` (`status: "final"`,
 * `category: "exam"`). When provided, at least one measurement field MUST be present.
 */
export interface EyeMeasurement {
  /**
   * Intraocular pressure in exact tenths of mmHg (`30..=800`, representing `3.0..=80.0` mmHg;
   * e.g., `165` -> `16.5` mmHg). Maps to `Observation.valueQuantity` (`LOINC#79892-6` OD /
   * `LOINC#79893-4` OS + `SNOMED#41633001`, UCUM `mm[Hg]`). Omitted: not measured.
   * @code http://snomed.info/sct|41633001
   * @minimum 30
   * @maximum 800
   * @example 165
   */
  iopMmHgTenths?: number;
  /**
   * Tonometry instrument / technique used for IOP measurement (`Observation.method` on the IOP
   * `Observation`). Accepts a built-in SNOMED CT keyword, `"other"`, or a custom FHIR
   * `CodeableConcept` escape (`TonometryMethodEscape`).
   * Cross-field rule: ONLY allowed when `iopMmHgTenths` is also present on this eye.
   * Omitted: method not recorded.
   */
  tonometryMethod?: TonometryMethod;
  /**
   * Uncorrected distance visual acuity in exact hundredths of LogMAR (`-30..=300`, representing
   * `-0.30..=3.00` LogMAR; e.g., `0` = `20/20`, `30` = `20/40`, `100` = `20/200`).
   * Maps to `Observation.valueQuantity` (`LOINC#79882-7` OD / `LOINC#79883-5` OS, UCUM `{LogMAR}`)
   * with a derived Snellen equivalent `component`. Omitted: not measured.
   * @minimum -30
   * @maximum 300
   * @example 30
   */
  vaUncorrectedLogMarHundredths?: number;
  /**
   * Best-corrected distance visual acuity in exact hundredths of LogMAR (`-30..=300`, representing
   * `-0.30..=3.00` LogMAR; e.g., `0` = `20/20`, `10` = `20/25`, `60` = `20/80`).
   * Maps to `Observation.valueQuantity` (`LOINC#79880-1` OD / `LOINC#79881-9` OS, UCUM `{LogMAR}`)
   * with a derived Snellen equivalent `component`. Omitted: not measured.
   * @minimum -30
   * @maximum 300
   * @example 0
   */
  vaCorrectedLogMarHundredths?: number;
  /**
   * Vertical optic disc cup-to-disc ratio in exact tenths (`1..=10`, representing `0.1..=1.0`;
   * e.g., `6` -> `0.6`). Maps to `Observation.valueQuantity` (`LOINC#71485-7` OD / `LOINC#71484-0`
   * OS, UCUM `{ratio}`). Omitted: not measured.
   * @minimum 1
   * @maximum 10
   * @example 6
   */
  cupToDiscTenths?: number;
  /**
   * Automated perimetry (Humphrey / Octopus) visual field Mean Deviation (MD) in exact tenths of
   * decibels (`-350..=100`, representing `-35.0..=+10.0` dB; e.g., `-45` -> `-4.5` dB).
   * Maps to `Observation.valueQuantity` (`https://lab.smarthealth.cards/CodeSystem/eye-exam|vf-mean-deviation`,
   * UCUM `dB`). Omitted: not measured.
   * @code https://lab.smarthealth.cards/CodeSystem/eye-exam|vf-mean-deviation
   * @minimum -350
   * @maximum 100
   * @example -45
   */
  vfMdTenthsDb?: number;
  /**
   * Automated perimetry visual field Pattern Standard Deviation (PSD) in exact tenths of decibels
   * (`0..=200`, representing `0.0..=20.0` dB; e.g., `48` -> `4.8` dB).
   * Maps to `Observation.valueQuantity` (`https://lab.smarthealth.cards/CodeSystem/eye-exam|vf-pattern-std-dev`,
   * UCUM `dB`). Omitted: not measured.
   * @code https://lab.smarthealth.cards/CodeSystem/eye-exam|vf-pattern-std-dev
   * @minimum 0
   * @maximum 200
   * @example 48
   */
  vfPsdTenthsDb?: number;
  /**
   * Optical Coherence Tomography (OCT) average peripapillary retinal nerve fiber layer (RNFL)
   * thickness in whole micrometers (`30..=150` µm).
   * Maps to `Observation.valueQuantity` (`https://lab.smarthealth.cards/CodeSystem/eye-exam|oct-rnfl-avg-thickness`,
   * UCUM `um`). Omitted: not measured.
   * @code https://lab.smarthealth.cards/CodeSystem/eye-exam|oct-rnfl-avg-thickness
   * @minimum 30
   * @maximum 150
   * @example 76
   */
  rnflAvgUm?: number;
}

/**
 * One eyeglasses and/or contact lens optical prescription mapped to a FHIR R4
 * `VisionPrescription` (`status: "active"`), optional per-prescription `Practitioner`,
 * and optional pupillary distance `Observation` (`LOINC#79886-8`).
 */
export interface EyePrescription {
  /**
   * Date the prescription was written (`VisionPrescription.dateWritten`, `VisionPrescription.created`,
   * and pupillary distance `Observation.effectiveDateTime`) as `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
   */
  dateWritten: EyeExamDate;
  /**
   * Optional prescription expiration date (`YYYY-MM-DD`), emitted as FHIR R4 extension
   * `http://hl7.org/fhir/StructureDefinition/visionprescription-expirationDate` (`valueDate`) on
   * `VisionPrescription`.
   * Cross-field rule: MUST be strictly `1..=4095` days after `dateWritten` and `<= 2155-12-31`.
   * Omitted: no expiration extension emitted.
   */
  expires?: EyeExamDate;
  /**
   * Optional prescribing clinician override for this prescription (emits a dedicated
   * `Practitioner` referenced by `VisionPrescription.prescriber`).
   * Omitted: falls back to the top-level `clinician` `Practitioner` if one was emitted;
   * otherwise `VisionPrescription.prescriber` is omitted.
   * Cross-field rule: if provided, at least one of `name` or `npi` MUST be present.
   */
  prescriber?: EyePrescriptionPrescriber;
  /**
   * Optional binocular pupillary distance in millimeters (`45.0..=80.0` mm, exact `0.5` mm steps).
   * Maps to `Observation.valueQuantity` (`LOINC#79886-8`, UCUM `mm`). Omitted: not recorded.
   * @code http://loinc.org|79886-8
   * @minimum 45
   * @maximum 80
   * @example 63
   * @example 64.5
   */
  pdMm?: number;
  /**
   * Optional right (OD) monocular pupillary distance in millimeters (`20.0..=45.0` mm, exact `0.5` mm steps).
   * Maps to `Observation.component` (*Right monocular pupillary distance*, UCUM `mm`) on `LOINC#79886-8`.
   * Omitted: not recorded.
   * @minimum 20
   * @maximum 45
   * @example 31.5
   */
  pdRightMm?: number;
  /**
   * Optional left (OS) monocular pupillary distance in millimeters (`20.0..=45.0` mm, exact `0.5` mm steps).
   * Maps to `Observation.component` (*Left monocular pupillary distance*, UCUM `mm`) on `LOINC#79886-8`.
   * Omitted: not recorded.
   * @minimum 20
   * @maximum 45
   * @example 32
   */
  pdLeftMm?: number;
  /**
   * Optical lens specifications (`1..=4` entries; e.g., right/left eyeglasses and/or right/left contacts).
   * Emitted in exact input order into `VisionPrescription.lensSpecification[]`.
   * @minItems 1
   * @maxItems 4
   */
  lensSpecifications: LensSpec[];
}

/**
 * Optical parameters for one eye and lens product (`VisionPrescription.lensSpecification[]`).
 */
export interface LensSpec {
  /**
   * Prescribed vision product type (`lensSpecification.product`).
   * Accepts a built-in keyword (`"lens"` or `"contact"`) or a custom FHIR R4 `CodeableConcept`
   * escape (e.g., low-vision aid, prism clip-on, scleral lens, or `{ text }`).
   */
  product: LensProduct | CodeableConcept;
  /** Target eye (`lensSpecification.eye`: `"right"` = OD, `"left"` = OS). */
  eye: EyeSide;
  /**
   * Spherical refractive power in diopters (`lensSpecification.sphere`), exact `0.25` D steps
   * in `-25.00..=+25.00` D. Omitted: not specified.
   * @minimum -25
   * @maximum 25
   * @example -2.25
   */
  sphere?: number;
  /**
   * Cylindrical astigmatism correction power in diopters (`lensSpecification.cylinder`),
   * exact `0.25` D steps in `-12.00..=+12.00` D. Omitted: not specified.
   * @minimum -12
   * @maximum 12
   * @example -0.75
   */
  cylinder?: number;
  /**
   * Astigmatism cylinder axis in whole integer degrees (`lensSpecification.axis`, `1..=180`).
   * Omitted: not specified.
   * @minimum 1
   * @maximum 180
   * @example 180
   */
  axis?: number;
  /**
   * Near-vision reading addition power in diopters (`lensSpecification.add`), exact `0.25` D steps
   * in `+0.25..=+5.00` D. Omitted: not specified.
   * @minimum 0.25
   * @maximum 5
   * @example 2.25
   */
  add?: number;
  /**
   * Prismatic correction entries (`lensSpecification.prism[]`, `1..=2` entries, e.g., horizontal
   * and vertical components; empty array `[]` is rejected). Omitted: no prism prescribed.
   * @minItems 1
   * @maxItems 2
   */
  prism?: Prism[];
  /**
   * Contact lens optical power in diopters (`lensSpecification.power`), exact `0.25` D steps
   * in `-25.00..=+25.00` D. Omitted: not specified.
   * @minimum -25
   * @maximum 25
   * @example -3.5
   */
  power?: number;
  /**
   * Contact lens base curve radius in millimeters (`lensSpecification.backCurve`), exact `0.01` mm
   * steps in `6.00..=11.00` mm. Omitted: not specified.
   * @minimum 6
   * @maximum 11
   * @example 8.5
   */
  backCurve?: number;
  /**
   * Contact lens overall diameter in millimeters (`lensSpecification.diameter`), exact `0.1` mm
   * steps in `8.0..=18.0` mm. Omitted: not specified.
   * @minimum 8
   * @maximum 18
   * @example 14.5
   */
  diameter?: number;
  /**
   * Contact lens wear / replacement schedule (`lensSpecification.duration`, UCUM `d`, `wk`, `mo`, or `a`).
   * Omitted: not specified.
   */
  duration?: LensDuration;
  /**
   * Lens tint or contact lens color (`lensSpecification.color`), `1..=32` UTF-8 bytes,
   * no ASCII control characters (deduplicated on the wire when identical to the preceding spec).
   * Omitted: not specified.
   * @maxLength 32
   * @example "Visibility tint"
   */
  color?: string;
  /**
   * Prescribed lens or contact lens brand (`lensSpecification.brand`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (deduplicated on the wire when identical to the preceding spec).
   * Omitted: not specified.
   * @maxLength 64
   * @example "Acuvue Oasys 1-Day for Astigmatism"
   */
  brand?: string;
  /**
   * Optical coating, material, or dispensing note (`lensSpecification.note[0].text`),
   * `1..=128` UTF-8 bytes, no ASCII control characters (deduplicated on the wire when identical
   * to the preceding spec). Omitted: not specified.
   * @maxLength 128
   * @example "High-index 1.67 AR progressive, UV400"
   */
  note?: string;
}

/**
 * One prismatic correction component (`VisionPrescription.lensSpecification.prism[]`).
 */
export interface Prism {
  /**
   * Prism power in prism diopters (`Δ`), exact `0.25` steps in `0.25..=20.00`.
   * Maps to `lensSpecification.prism[].amount`.
   * @minimum 0.25
   * @maximum 20
   * @example 1.5
   */
  amount: number;
  /** Prism base direction (`lensSpecification.prism[].base`). */
  base: PrismBase;
}

/**
 * Contact lens wear / replacement duration (`VisionPrescription.lensSpecification.duration`),
 * emitted as a FHIR `SimpleQuantity` with `system: "http://unitsofmeasure.org"`.
 */
export interface LensDuration {
  /**
   * Positive whole-number duration count (`1..=365`).
   * @minimum 1
   * @maximum 365
   * @example 1
   * @example 2
   */
  value: number;
  /** UCUM duration unit (`d`, `wk`, `mo`, or `a`). */
  unit: DurationUnit;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Standard FHIR R4 `Coding` carried inside a `CodeableConcept` escape hatch.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be present.
 * Never invent fake code-system URIs; use `{ text }` on `CodeableConcept` when no real
 * terminology system applies, and preserve offline-readable `display` whenever available.
 */
export interface Coding {
  /**
   * CodeSystem URI (e.g., `"http://snomed.info/sct"`, `"http://hl7.org/fhir/sid/icd-10-cm"`),
   * `1..=128` UTF-8 bytes, no ASCII control characters.
   * @maxLength 128
   * @example "http://snomed.info/sct"
   */
  system?: string;
  /**
   * Concept code within `system`, `1..=64` UTF-8 bytes, no ASCII control characters.
   * @maxLength 64
   * @example "204113001"
   */
  code?: string;
  /**
   * Human-readable offline display label, `1..=128` UTF-8 bytes, no ASCII control characters.
   * @maxLength 128
   * @example "Congenital glaucoma"
   */
  display?: string;
}

/**
 * Standard FHIR R4 `CodeableConcept` escape hatch accepted on `glaucomaDiagnosis` and
 * `lensSpecifications[].product` when a clinical concept falls outside the compact built-in table.
 *
 * Cross-field rules:
 * - At least one of non-empty `coding` (`1..=4` entries) or non-empty `text` MUST be supplied.
 * - MUST NOT duplicate one of the field's built-in keywords canonically.
 */
export interface CodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present; omit when absent).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Coding[];
  /**
   * Optional human-readable text preserved offline (`1..=160` UTF-8 bytes, no ASCII control
   * characters).
   * @maxLength 160
   * @example "Low-vision telescopic bioptic aid"
   */
  text?: string;
}

/**
 * FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`).
 */
export type AdministrativeGender =
  /** Male. @code http://hl7.org/fhir/administrative-gender|male */
  | "male"
  /** Female. @code http://hl7.org/fhir/administrative-gender|female */
  | "female"
  /** Other. @code http://hl7.org/fhir/administrative-gender|other */
  | "other"
  /** Unknown. @code http://hl7.org/fhir/administrative-gender|unknown */
  | "unknown";

/**
 * Glaucoma diagnostic category mapped to SNOMED CT (`http://snomed.info/sct`) on `Condition`.
 */
export type GlaucomaDiagnosis =
  /** Glaucoma explicitly ruled out (`verificationStatus = refuted`). @code http://snomed.info/sct|23986001 */
  | "none"
  /** Glaucoma suspect (`verificationStatus = provisional`). @code http://snomed.info/sct|373413006 */
  | "suspect"
  /** Primary open-angle glaucoma (POAG). @code http://snomed.info/sct|77075001 */
  | "poag"
  /** Primary angle-closure glaucoma (PACG). @code http://snomed.info/sct|392289008 */
  | "pacg"
  /** Normal-tension / low-tension glaucoma (NTG). @code http://snomed.info/sct|50485007 */
  | "ntg"
  /** Secondary glaucoma. @code http://snomed.info/sct|95717004 */
  | "secondary"
  /** Ocular hypertension (OHT). @code http://snomed.info/sct|4210003 */
  | "ocular-hypertension";

/**
 * One FHIR `Coding` inside a custom `TonometryMethodEscape` (`Observation.method.coding[0]`).
 */
export interface TonometryCoding {
  /**
   * CodeSystem URI (`1..=128` UTF-8 bytes, no ASCII control characters).
   * @maxLength 128
   * @example "http://snomed.info/sct"
   */
  system: string;
  /**
   * Concept code (`1..=64` UTF-8 bytes, no ASCII control characters).
   * Canonical rule: MUST NOT duplicate one of the 6 built-in SNOMED CT tonometry codes.
   * @maxLength 64
   * @example "164715003"
   */
  code: string;
  /**
   * Optional human-readable display string (`1..=80` UTF-8 bytes, no ASCII control characters)
   * preserved verbatim for offline display. Omitted: not recorded.
   * @maxLength 80
   * @example "Schiotz tonometry"
   */
  display?: string;
}

/**
 * Natural FHIR `CodeableConcept` escape hatch for custom tonometry instruments or techniques
 * not in the built-in SNOMED CT keyword table (e.g., Schiøtz indentation, Pascal dynamic
 * contour tonometry, Ocular Response Analyzer).
 *
 * Cross-field rules:
 * - At least one of `coding` or `text` MUST be supplied.
 * - `coding` (if provided) MUST NOT match one of the 6 built-in SNOMED CT tonometry codes.
 * - Text-only `{ "text": "Other tonometry method" }` is rejected (use `"other"` instead).
 */
export interface TonometryMethodEscape {
  /**
   * Optional single-element `Coding` array (`Observation.method.coding[0]`).
   * Omitted: text-only `CodeableConcept`.
   */
  coding?: [TonometryCoding];
  /**
   * Optional human-readable method text (`Observation.method.text`), `1..=80` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 80
   * @example "Pascal dynamic contour tonometry"
   */
  text?: string;
}

/**
 * Intraocular pressure tonometry measurement technique mapped to `Observation.method`.
 * Accepts a built-in SNOMED CT keyword, `"other"`, or a custom `TonometryMethodEscape`.
 */
export type TonometryMethod =
  /** Goldmann applanation tonometry (slit-lamp reference standard). @code http://snomed.info/sct|389152008 */
  | "goldmann"
  /** iCare handheld rebound tonometry. @code http://snomed.info/sct|1286870002 */
  | "icare-rebound"
  /** Tono-Pen handheld electronic applanation tonometry. @code http://snomed.info/sct|252803002 */
  | "tonopen"
  /** Non-contact (air-puff) tonometry. @code http://snomed.info/sct|389150000 */
  | "non-contact-air"
  /** Pneumatic tonometry (pneumatonometry). @code http://snomed.info/sct|252804008 */
  | "pneumatonometry"
  /** Perkins handheld applanation tonometry. @code http://snomed.info/sct|389151001 */
  | "perkins"
  /** Other unspecified tonometry technique (`method.text = "Other tonometry method"`). */
  | "other"
  /** Custom FHIR `CodeableConcept` escape for any other coded or named tonometry technique. */
  | TonometryMethodEscape;

/**
 * Prescribed vision product type (`http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct`).
 */
export type LensProduct =
  /** Eyeglass / spectacle lens. @code http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct|lens */
  | "lens"
  /** Contact lens. @code http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct|contact */
  | "contact";

/**
 * Laterality of the prescribed lens (`http://hl7.org/fhir/vision-eye-codes`).
 */
export type EyeSide =
  /** Right eye (oculus dexter, OD). @code http://hl7.org/fhir/vision-eye-codes|right */
  | "right"
  /** Left eye (oculus sinister, OS). @code http://hl7.org/fhir/vision-eye-codes|left */
  | "left";

/**
 * Prism base orientation (`http://hl7.org/fhir/vision-base-codes`).
 */
export type PrismBase =
  /** Base up (superior). @code http://hl7.org/fhir/vision-base-codes|up */
  | "up"
  /** Base down (inferior). @code http://hl7.org/fhir/vision-base-codes|down */
  | "down"
  /** Base in (nasal). @code http://hl7.org/fhir/vision-base-codes|in */
  | "in"
  /** Base out (temporal). @code http://hl7.org/fhir/vision-base-codes|out */
  | "out";

/**
 * UCUM time unit for contact lens replacement duration (`http://unitsofmeasure.org`).
 */
export type DurationUnit =
  /** Day(s). @code http://unitsofmeasure.org|d */
  | "d"
  /** Week(s). @code http://unitsofmeasure.org|wk */
  | "wk"
  /** Month(s). @code http://unitsofmeasure.org|mo */
  | "mo"
  /** Year(s). @code http://unitsofmeasure.org|a */
  | "a";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link payload (`shc2-codec-kit::shlink`) carried alongside the eye-exam
 * and/or prescription record to link full OCT reports, Humphrey visual field PDFs, or fundus photography.
 */
export interface EyeExamShlink {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes, no ASCII control characters).
   * Leading `https://` is elided to 1 bit on the wire; the remaining body is pooled in `strpool`.
   * @maxLength 512
   * @example "https://eyecare.example.org/shl/poag-ramirez-2026"
   */
  url: string;
  /**
   * 32-byte symmetric decryption key encoded as an exact 43-character unpadded base64url string
   * with canonical zero trailing padding bits (stored as 32 raw bytes in the bitstream).
   */
  key: Base64UrlKey;
  /**
   * Optional link expiration timestamp in UNIX epoch seconds (unsigned integer, ULEB128 on wire).
   * Omitted: no expiration encoded.
   * @minimum 0
   * @example 1802000000
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes, no ASCII control characters;
   * `"L"`, `"P"`, and `"LP"` pack into 2 bits without using the string pool).
   * Omitted: no flags encoded.
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional short human-readable label (`1..=128` UTF-8 bytes, no ASCII control characters).
   * Omitted: no label encoded.
   * @maxLength 128
   * @example "Cirrus OCT & Humphrey 24-2 VF PDFs"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * ISO 8601 calendar date `YYYY-MM-DD` (valid Gregorian date in `1900-01-01..=2155-12-31`,
 * encoded as a 17-bit day offset `0..=93501` from `1900-01-01`).
 * @example "2026-02-10"
 */
export type EyeExamDate = string;

/**
 * 24-hour wall-clock time `HH:MM` (`00:00..=23:59`, encoded as an 11-bit minute-of-day integer `0..=1439`).
 * @example "09:15"
 * @example "15:45"
 */
export type TimeHhMm = string;

/**
 * 10-digit US National Provider Identifier string (`0000000000`..`9999999999`, exact 10 ASCII digits;
 * encoded as a 34-bit unsigned integer and zero-padded to 10 digits on decode).
 * @code http://hl7.org/fhir/sid/us-npi
 * @example "1487654321"
 */
export type NpiNumber = string;

/**
 * Exact 43-character unpadded base64url encoding of a 32-byte key (canonical zero trailing bits).
 * @example "dGhpcy1pcy1hLTMyLWJ5dGUtZ2xhdWNvbWEta2V5MDA"
 */
export type Base64UrlKey = string;

/**
 * Non-negative integer UNIX epoch seconds.
 * @minimum 0
 * @example 1802000000
 */
export type UnixEpochSeconds = number;
