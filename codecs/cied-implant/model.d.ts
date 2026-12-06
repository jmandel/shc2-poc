/**
 * cied-implant model: Cardiac Implantable Electronic Device (Pacemaker, ICD, CRT-D, CRT-P,
 * Leadless Pacemaker, S-ICD, and ILR) Wallet Card carrying device identity, leads, MRI safety
 * conditions, programmed pacing/tachycardia settings, latest interrogation telemetry, and an
 * optional embedded SMART Health Link (`shlink`).
 *
 * Normative TypeScript definition of the JSON input encoded and decoded by `cied-implant.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/cied-implant/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"` (CardX CIED STU1; US Core
 *   Implantable Device `http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device`;
 *   ISO/IEEE 11073-10101 `urn:iso:std:iso:11073:10101` `MDC_IDC_*` codes)
 * - Canonicality & exports: strictly canonical (`canonical: true`; `shc_decode` re-encodes
 *   and rejects non-canonical wire payloads); both `shc_encode` and `shc_decode` exported (`hasEncode: true`)
 * - Wire & precision: 1-byte version/section header + `shc2_codec_kit::strpool` (`Deflate8k`,
 *   max 4,096 B uncompressed pool) + MSB-first bit-packed structured stream (`MAX_CARD_BYTES = 4,096`).
 *   All measurements use exact integer or fixed-tenth integer quantities (zero floating-point arithmetic).
 * - Derived artifacts: none (all FHIR `Device`, `Organization`, `Practitioner`, and `Observation`
 *   resources map deterministically from the encoded card input).
 * - Entry type: `CiedImplant`.
 *   Decoded output (`shc_decode`): bare FHIR R4 `Bundle` when `shlink` is omitted, or
 *   `{ bundle: FhirBundle; shlink: ShlInput }` when `shlink` is present.
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `IsoDate` is strictly `YYYY-MM-DD` (exact 10 ASCII bytes) in the inclusive Gregorian
 *   calendar span `1900-01-01..=2155-12-31` (17-bit day offset since `1900-01-01`).
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" (never "no" or `false`).
 *   Boolean safety flags (`wholeBodyAllowed`, `mriModeRequired`, `abandonedLeadsPresent`,
 *   `pacemakerDependent`) use 3-state encoding so explicit `false` is preserved distinct from omitted.
 * - Manufacturers & escapes: The 5 major CIED manufacturers (`"Medtronic"`, `"Abbott"`,
 *   `"Boston Scientific"`, `"Biotronik"`, `"MicroPort"`) pack into 3 bits; any other non-empty
 *   manufacturer string (`1..=64` UTF-8 bytes) escapes losslessly into the string pool.
 * - Numeric precision: All numeric fields MUST be canonical non-negative JSON integers (no decimals,
 *   no exponents, no leading zeros). Tenths fields (`maxFieldTeslaTenths`, `maxSarTenthWPerKg`,
 *   `batteryYearsRemainingTenths`, `thresholdTenthsV`, `sensingTenthsMv`) decode into exact decimal
 *   FHIR `Quantity.value` numbers (e.g., `15` -> `1.5`, `30` -> `3`, `8` -> `0.8`).
 * - Ordering & uniqueness: `leads[]` and `interrogation.leadMeasurements[]` preserve input order;
 *   `leadMeasurements[]` MUST have unique `chamber` values and MUST be omitted when empty.
 * - Strings & closed objects: All clinical text strings MUST be non-empty valid UTF-8 with no ASCII
 *   control bytes (`< 0x20` or `0x7F`). Objects accept only the fields listed here; unknown or
 *   duplicate keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical
 *   terminology binding (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": {
 *     "family": "Okafor",
 *     "given": ["Chidi"],
 *     "birthDate": "1952-11-04",
 *     "gender": "male"
 *   },
 *   "generator": {
 *     "deviceType": "leadless-pacemaker",
 *     "manufacturer": "Medtronic",
 *     "model": "Micra AV2 MC2AVR1",
 *     "serialNumber": "MCV2-884120",
 *     "implantDate": "2025-09-18",
 *     "implantSite": "intracardiac-rv"
 *   },
 *   "mriSafety": {
 *     "status": "conditional",
 *     "maxFieldTeslaTenths": 30,
 *     "wholeBodyAllowed": true,
 *     "mriModeRequired": true,
 *     "abandonedLeadsPresent": false
 *   },
 *   "leads": []
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for a `cied-implant` Cardiac Implantable Electronic Device wallet card.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing `Patient` (`resource:0`),
 * pulse generator `Device` (`resource:1`), `0..=6` lead `Device` resources, optional
 * `Organization` / `Practitioner`, mandatory MRI safety `Observation`, and optional
 * programmed settings, pacemaker dependence, battery status, and lead measurement `Observation`s.
 * When `shlink` is present, `shc_decode` emits `{ bundle, shlink }`.
 */
export interface CiedImplant {
  /** Patient identity and demographics (`Patient` at `resource:0`). Required. */
  patient: CiedPatient;
  /** Implanted pulse generator or cardiac monitor (`Device` at `resource:1`). Required. */
  generator: PulseGenerator;
  /**
   * Emergency MRI safety status and scanning conditions (`Observation` LOINC `75529-8` and
   * generator `Device.property`). Required for every card.
   */
  mriSafety: MriSafety;
  /**
   * Implanted transvenous, epicardial, or subcutaneous leads (`0..=6` entries, emitted in input
   * order as `Device` resources at `resource:2..`). Use `[]` for leadless pacemakers and ILRs.
   * Active leads link `Device.parent` to `resource:1`; abandoned, capped, and extracted leads
   * emit `status: "inactive"` without `parent`.
   * @minItems 0
   * @maxItems 6
   */
  leads: CiedLead[];
  /**
   * Optional programmed bradycardia and tachycardia therapy settings (`Observation`
   * `MDC_IDC_SET_BRADY_MODE` plus optional pacemaker dependence `Observation`).
   * Omitted: not recorded.
   */
  settings?: ProgrammedSettings;
  /**
   * Optional latest device interrogation telemetry (battery longevity, atrial burden, shock
   * count, and per-chamber lead measurements). Omitted: not recorded.
   */
  interrogation?: LatestInterrogation;
  /**
   * Optional embedded SMART Health Link pointing to the full interrogation report PDF or
   * longitudinal cardiology EHR record. When present, `shc_decode` emits `{ bundle, shlink }`.
   * Omitted: bare FHIR `Bundle`.
   */
  shlink?: ShlInput;
}

/* ── Patient & header metadata ── */

/** Patient demographics carried on the CIED wallet card (`Patient` at `resource:0`). */
export interface CiedPatient {
  /**
   * Patient family (surname) name (`Patient.name[0].family`), `1..=64` UTF-8 bytes.
   * No ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 64
   * @example "Vance"
   */
  family: string;
  /**
   * Patient given (first/middle) names (`Patient.name[0].given[]`), `1..=4` entries,
   * each `1..=64` UTF-8 bytes with no ASCII control characters.
   * @minItems 1
   * @maxItems 4
   * @example ["Arthur", "James"]
   */
  given: string[];
  /** Patient date of birth (`Patient.birthDate`, `1900-01-01..=2155-12-31`). */
  birthDate: IsoDate;
  /**
   * Optional administrative gender (`Patient.gender`).
   * Omitted: not recorded.
   */
  gender?: AdministrativeGender;
}

/** Electrophysiologist or cardiology device clinic follow-up contact (`Practitioner`). */
export interface Electrophysiologist {
  /**
   * Clinician or follow-up clinic display name (`Practitioner.name[0].text`), `1..=64` UTF-8 bytes.
   * No ASCII control characters.
   * @maxLength 64
   * @example "Dr. Elena Rostova, MD, FHRS"
   */
  name: string;
  /**
   * Optional 24/7 emergency cardiology or device clinic telephone number
   * (`Practitioner.telecom[0]`, `system: "phone"`, `use: "work"`), `1..=32` UTF-8 bytes.
   * Omitted: not recorded.
   * @maxLength 32
   * @example "+1-617-555-0192"
   */
  phone?: string;
}

/* ── Clinical payload structures ── */

/**
 * Implanted pulse generator or insertable cardiac monitor (`Device` at `resource:1`,
 * US Core Implantable Device profile).
 */
export interface PulseGenerator {
  /** CIED device class (`Device.type` SNOMED CT coding + human-readable text). */
  deviceType: CiedDeviceType;
  /**
   * Device manufacturer (`Device.manufacturer`). The 5 major manufacturers pack into 3 bits;
   * any other non-empty string (`1..=64` UTF-8 bytes) escapes losslessly into the string pool.
   * @maxLength 64
   * @example "Medtronic"
   */
  manufacturer: CiedManufacturer;
  /**
   * Manufacturer model name or number (`Device.modelNumber`), `1..=64` UTF-8 bytes.
   * @maxLength 64
   * @example "Cobalt XT HF Quad CRT-D DTPA2QQ"
   */
  model: string;
  /**
   * Manufacturer serial number (`Device.serialNumber`), `1..=48` UTF-8 bytes.
   * @maxLength 48
   * @example "PZR704219S"
   */
  serialNumber: string;
  /**
   * Optional FDA / GS1 UDI Device Identifier (`Device.udiCarrier[0].deviceIdentifier`),
   * `1..=48` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 48
   * @example "00643169769854"
   */
  udiDi?: string;
  /**
   * Optional full human-readable UDI carrier string (`Device.udiCarrier[0].carrierHRF`),
   * `1..=128` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 128
   * @example "(01)00643169769854(11)250312(21)PZR704219S"
   */
  udiHr?: string;
  /** Date of pulse generator implantation (`Device.property` `MDC_IDC_PG_IMPLANT_DT`). */
  implantDate: IsoDate;
  /** Anatomical implantation pocket or intracardiac site (`Device.property` SNOMED `363698007`). */
  implantSite: ImplantSite;
  /**
   * Optional implanting hospital or device clinic name (emitted as `Organization` and linked
   * via generator `Device.owner`), `1..=96` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 96
   * @example "Massachusetts General Hospital Heart Center"
   */
  implantingCenter?: string;
  /**
   * Optional follow-up electrophysiologist and emergency clinic contact (emitted as
   * `Practitioner` and referenced by `Observation.performer`). Omitted: not recorded.
   */
  electrophysiologist?: Electrophysiologist;
}

/**
 * Life-critical MRI safety classification and scanning conditions for the complete CIED system
 * (generator plus all active and abandoned leads).
 *
 * Maps to an `Observation` (`LOINC 75529-8`) with NCI Thesaurus `valueCodeableConcept` and
 * structured condition components, plus a summary `Device.property` on `resource:1`.
 */
export interface MriSafety {
  /** Overall system MRI safety status (takes into account generator, active leads, and any abandoned hardware). */
  status: MriSafetyStatus;
  /**
   * Optional maximum allowed static magnetic field strength in tenths of a Tesla
   * (e.g., `15` = `1.5 T`, `30` = `3.0 T`). Decodes to `Observation.component` UCUM `T`.
   * Omitted: not recorded.
   * @minimum 1
   * @maximum 70
   * @example 15
   * @example 30
   */
  maxFieldTeslaTenths?: number;
  /**
   * Optional indicator of whether whole-body MRI scanning is permitted without an anatomical
   * exclusion zone (`Observation.component.valueBoolean`). Omitted: not recorded.
   */
  wholeBodyAllowed?: boolean;
  /**
   * Optional maximum whole-body Specific Absorption Rate (SAR) in tenths of `W/kg`
   * (e.g., `20` = `2.0 W/kg`, `40` = `4.0 W/kg`). Decodes to `Observation.component` UCUM `W/kg`.
   * Omitted: not recorded.
   * @minimum 1
   * @maximum 100
   * @example 20
   * @example 40
   */
  maxSarTenthWPerKg?: number;
  /**
   * Optional indicator of whether the device MUST be programmed into MRI-safe mode prior to
   * scanning and restored afterward (`Observation.component.valueBoolean`). Omitted: not recorded.
   */
  mriModeRequired?: boolean;
  /**
   * Optional critical safety flag indicating whether abandoned or capped leads remain in situ
   * (`Observation.component.valueBoolean`). Omitted: not recorded.
   */
  abandonedLeadsPresent?: boolean;
  /**
   * Optional free-text MRI safety conditions or warning note (`Observation.note[0].text`),
   * `1..=160` UTF-8 bytes, no ASCII control characters. Omitted: not recorded.
   * @maxLength 160
   * @example "MRI UNSAFE due to abandoned legacy RV lead; do not enter MRI Zone III/IV."
   */
  conditionsNote?: string;
}

/**
 * Single cardiac lead associated with the patient (`Device` at `resource:2..`,
 * US Core Implantable Device profile).
 */
export interface CiedLead {
  /** Anatomical chamber or placement location (`Device.property` `MDC_IDC_LEAD_LOCATION`). */
  chamber: LeadChamber;
  /** Electrical therapy/sensing function (`Device.type` SNOMED CT coding). */
  function: LeadFunction;
  /**
   * Clinical status of the lead (`Device.property` `MDC_IDC_LEAD_STATUS`).
   * `"active"` sets `Device.status = "active"` and links `Device.parent = resource:1`;
   * `"abandoned"`, `"capped"`, and `"extracted"` set `Device.status = "inactive"` without `parent`.
   */
  status: LeadStatus;
  /**
   * Lead manufacturer (`Device.manufacturer`). The 5 major manufacturers pack into 3 bits;
   * any other non-empty string (`1..=64` UTF-8 bytes) escapes into the string pool.
   * @maxLength 64
   * @example "Medtronic"
   */
  manufacturer: CiedManufacturer;
  /**
   * Lead model name or number (`Device.modelNumber`), `1..=64` UTF-8 bytes.
   * @maxLength 64
   * @example "Sprint Quattro Secure MRI 6935M"
   */
  model: string;
  /**
   * Lead serial number (`Device.serialNumber`), `1..=48` UTF-8 bytes.
   * @maxLength 48
   * @example "TDG492011V"
   */
  serialNumber: string;
  /**
   * Date the lead was implanted (`Device.property` `MDC_IDC_LEAD_IMPLANT_DT`).
   * Packs into 1 bit on the wire when equal to `generator.implantDate`.
   */
  implantDate: IsoDate;
  /**
   * Optional lead sensing/pacing polarity (`Device.property` `MDC_IDC_LEAD_POLARITY_TYPE`).
   * Omitted: not recorded.
   */
  polarity?: LeadPolarity;
}

/**
 * Programmed bradycardia pacing and tachycardia detection settings
 * (`Observation` `MDC_IDC_SET_BRADY_MODE`, plus optional SNOMED `441509002` dependence `Observation`).
 */
export interface ProgrammedSettings {
  /** Programmed bradycardia / CRT pacing mode (`Observation.valueCodeableConcept.text`). */
  pacingMode: PacingMode;
  /**
   * Programmed lower rate limit in beats/min (`MDC_IDC_SET_BRADY_LOWRATE`, UCUM `/min`).
   * @minimum 30
   * @maximum 150
   * @example 60
   */
  lowerRateBpm: number;
  /**
   * Optional upper tracking rate in beats/min (`MDC_IDC_SET_BRADY_MAX_TRACKING_RATE`, UCUM `/min`).
   * Omitted: not recorded.
   * @minimum 80
   * @maximum 220
   * @example 130
   */
  upperTrackBpm?: number;
  /**
   * Optional maximum sensor-driven rate in beats/min (`MDC_IDC_SET_BRADY_MAX_SENSOR_RATE`, UCUM `/min`).
   * Omitted: not recorded.
   * @minimum 80
   * @maximum 220
   * @example 130
   */
  upperSensorBpm?: number;
  /**
   * Optional ventricular tachycardia (VT) detection zone threshold in beats/min
   * (`MDC_IDC_SET_TACHYTHERAPY_VT`, UCUM `/min`). Omitted: not recorded.
   * @minimum 100
   * @maximum 260
   * @example 171
   */
  vtZoneBpm?: number;
  /**
   * Optional ventricular fibrillation (VF) detection zone threshold in beats/min
   * (`MDC_IDC_SET_TACHYTHERAPY_VF`, UCUM `/min`). Omitted: not recorded.
   * @minimum 150
   * @maximum 300
   * @example 207
   */
  vfZoneBpm?: number;
  /**
   * Optional clinical device behavior upon magnet application (`MDC_IDC_SET_MAGNET_RESPONSE`).
   * Omitted: not recorded.
   */
  magnetResponse?: MagnetResponse;
  /**
   * Optional pacemaker dependence flag (emitted as dedicated `Observation` SNOMED CT `441509002`
   * *Cardiac pacemaker dependency*, `valueBoolean`). Omitted: not recorded.
   */
  pacemakerDependent?: boolean;
}

/**
 * Latest clinic or remote device interrogation snapshot (`Observation` `MDC_IDC_STAT_BATT_STATUS`
 * plus per-chamber lead measurement `Observation`s).
 */
export interface LatestInterrogation {
  /** Date of the device interrogation (`Observation.effectiveDateTime`). */
  date: IsoDate;
  /** Battery service state (`MDC_IDC_STAT_BATT_STATUS` `valueCodeableConcept`). */
  batteryStatus: BatteryStatus;
  /**
   * Optional remaining battery capacity percentage (`MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE`, UCUM `%`).
   * Omitted: not recorded.
   * @minimum 0
   * @maximum 100
   * @example 78
   */
  batteryPct?: number;
  /**
   * Optional estimated remaining battery longevity in tenths of years (e.g., `65` = `6.5 yr`;
   * `MDC_IDC_STAT_BATT_REMAINING_LONGEVITY`, UCUM `a`). Omitted: not recorded.
   * @minimum 0
   * @maximum 250
   * @example 65
   */
  batteryYearsRemainingTenths?: number;
  /**
   * Optional percentage of time in atrial tachycardia / atrial fibrillation (AT/AF)
   * (`MDC_IDC_STAT_AT_BURDEN_PERCENT`, UCUM `%`). Omitted: not recorded.
   * @minimum 0
   * @maximum 100
   * @example 4
   */
  atrialBurdenPct?: number;
  /**
   * Optional count of defibrillation shocks delivered in the past 12 months
   * (`MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT`, UCUM `{shocks}`). Omitted: not recorded.
   * @minimum 0
   * @maximum 255
   * @example 0
   */
  shockCount12m?: number;
  /**
   * Optional per-chamber electrical lead measurements (`1..=6` entries when present; MUST be
   * omitted when empty). Cross-field rule: `chamber` values MUST be unique across entries.
   * Each entry decodes to a dedicated `Observation` referencing the matching active lead `Device`
   * (or generator `resource:1` when no active lead matches that chamber).
   * @minItems 1
   * @maxItems 6
   */
  leadMeasurements?: LeadMeasurement[];
}

/**
 * Electrical interrogation measurements for one cardiac chamber (`Observation` `MDC_IDC_MSMT_LEADCHNL`).
 * Cross-field rule: at least one of `impedanceOhms`, `thresholdTenthsV`, or `sensingTenthsMv`
 * MUST be present.
 */
export interface LeadMeasurement {
  /** Target cardiac chamber for these electrical measurements. */
  chamber: LeadChamber;
  /**
   * Optional lead pacing impedance in Ohms (`MDC_IDC_MSMT_LEADCHNL_IMPEDANCE_VALUE`, UCUM `Ohm`).
   * Omitted: not recorded.
   * @minimum 100
   * @maximum 3000
   * @example 540
   */
  impedanceOhms?: number;
  /**
   * Optional pacing capture threshold amplitude in tenths of Volts (e.g., `8` = `0.8 V`;
   * `MDC_IDC_MSMT_LEADCHNL_PACING_THRESHOLD_AMPLITUDE`, UCUM `V`). Omitted: not recorded.
   * @minimum 1
   * @maximum 100
   * @example 8
   */
  thresholdTenthsV?: number;
  /**
   * Optional intrinsic sensing amplitude in tenths of millivolts (e.g., `124` = `12.4 mV`;
   * `MDC_IDC_MSMT_LEADCHNL_SENSING_INTR_AMPL_MEAN`, UCUM `mV`). Omitted: not recorded.
   * @minimum 1
   * @maximum 350
   * @example 124
   */
  sensingTenthsMv?: number;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Standard FHIR R4 `Coding` carried inside a `CodeableConcept` escape hatch.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be present.
 * Never invent fake code-system URIs; use `{ text }` on `CodeableConcept` when no real
 * terminology system applies, and include offline-readable `display` whenever available.
 */
export interface Coding {
  /**
   * Code system URI (e.g., `"http://snomed.info/sct"`, `"urn:iso:std:iso:11073:10101"`,
   * `"http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl"`), `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "http://snomed.info/sct"
   */
  system?: string;
  /**
   * Code symbol within `system`, `1..=64` UTF-8 bytes.
   * @maxLength 64
   * @example "72506001"
   */
  code?: string;
  /**
   * Human-readable offline display label, `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "Extravascular ICD (EV-ICD)"
   */
  display?: string;
}

/**
 * Standard FHIR R4 `CodeableConcept` escape hatch accepted on all 10 clinical CIED coded fields
 * when a device class, site, lead attribute, pacing mode, or telemetry status falls outside the
 * codec's compact built-in keyword table.
 *
 * Wire encoding: signalled by the field's highest sentinel code point (`2^k - 1`), followed by
 * `ncodings` (`3` bits, `0..=4`), `has_text` (`1` bit), per-coding `(has_system, has_code, has_display)`
 * flags, and pooled UTF-8 strings. Built-in keywords pay zero `CodeableConcept` wire overhead.
 *
 * Cross-field rule: At least one of non-empty `coding` (`1..=4` entries) or non-empty `text`
 * MUST be present. When `coding` is present, it MUST contain at least 1 entry.
 */
export interface CodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present; omit when absent).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Coding[];
  /**
   * Optional human-readable text preserved offline (`1..=240` UTF-8 bytes, no ASCII control
   * characters).
   * @maxLength 240
   * @example "Extravascular ICD (EV-ICD)"
   */
  text?: string;
}

/** HL7 FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`). */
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
 * CIED pulse generator / monitor type mapped to SNOMED CT (`http://snomed.info/sct`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., EV-ICD, CCM,
 * dual-chamber leadless pacemaker, wearable cardioverter-defibrillator).
 */
export type CiedDeviceType =
  /** Transvenous cardiac pacemaker. @code http://snomed.info/sct|14106009 */
  | "pacemaker"
  /** Transvenous implantable cardioverter-defibrillator. @code http://snomed.info/sct|72506001 */
  | "icd"
  /** Cardiac resynchronization therapy defibrillator. @code http://snomed.info/sct|704707009 */
  | "crt-d"
  /** Cardiac resynchronization therapy pacemaker. @code http://snomed.info/sct|704708004 */
  | "crt-p"
  /** Intracardiac leadless cardiac pacemaker. @code http://snomed.info/sct|14106009 */
  | "leadless-pacemaker"
  /** Subcutaneous implantable cardioverter-defibrillator. @code http://snomed.info/sct|72506001 */
  | "s-icd"
  /** Insertable cardiac monitor / implantable loop recorder. @code http://snomed.info/sct|468875000 */
  | "ilr"
  /** Custom coded or free-text CIED device type (emitted verbatim as generator `Device.type`). */
  | CodeableConcept;

/**
 * Five major CIED manufacturers encoded in 3 bits on the wire.
 * Any other manufacturer string (`1..=64` UTF-8 bytes) is carried losslessly via the string pool.
 */
export type KnownCiedManufacturer =
  /** Medtronic plc. */
  | "Medtronic"
  /** Abbott (formerly St. Jude Medical). */
  | "Abbott"
  /** Boston Scientific (formerly Guidant). */
  | "Boston Scientific"
  /** Biotronik SE & Co. KG. */
  | "Biotronik"
  /** MicroPort CRM (formerly Sorin / LivaNova). */
  | "MicroPort";

/**
 * CIED manufacturer name: one of the 5 bit-packed `KnownCiedManufacturer` literals or any
 * custom non-empty UTF-8 manufacturer name (`1..=64` UTF-8 bytes).
 * @maxLength 64
 */
export type CiedManufacturer = KnownCiedManufacturer | (string & {});

/**
 * Anatomical pocket or intracardiac generator site mapped to SNOMED CT body structure.
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., intracardiac RA,
 * substernal, epicardial, submuscular pocket).
 */
export type ImplantSite =
  /** Left pectoral / prepectoral pocket. @code http://snomed.info/sct|78904004 */
  | "left-pectoral"
  /** Right pectoral / prepectoral pocket. @code http://snomed.info/sct|78904004 */
  | "right-pectoral"
  /** Abdominal wall pocket. @code http://snomed.info/sct|818983003 */
  | "abdominal"
  /** Left midaxillary subcutaneous pocket (typical for S-ICD). @code http://snomed.info/sct|78904004 */
  | "left-midaxillary"
  /** Intracardiac right ventricular implant (leadless pacemaker). @code http://snomed.info/sct|53085002 */
  | "intracardiac-rv"
  /** Custom coded or free-text anatomical implant site (emitted verbatim in generator `Device.property`). */
  | CodeableConcept;

/**
 * MRI safety classification mapped to FDA GUDID / NCI Thesaurus
 * (`http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl`).
 * Accepts all 4 FDA GUDID built-in classes (`"conditional"`, `"unsafe"`, `"unknown"`, `"mr-safe"`)
 * or a `CodeableConcept` escape.
 */
export type MriSafetyStatus =
  /** MR Conditional — safe under documented field, SAR, and programming conditions. @code http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl|C106046 */
  | "conditional"
  /** MR Unsafe — MRI contraindicated (e.g., abandoned leads or non-conditional system). @code http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl|C106047 */
  | "unsafe"
  /** MRI safety status unknown or unverified. @code http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl|C113844 */
  | "unknown"
  /** MR Safe — poses no known hazards in any MRI environment. @code http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl|C106045 */
  | "mr-safe"
  /** Custom coded or free-text MRI safety classification (emitted verbatim on generator property and MRI `Observation`). */
  | CodeableConcept;

/**
 * Cardiac lead anatomical chamber or conduction-system location (`MDC_IDC_LEAD_LOCATION`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., epicardial LV/RV/RA,
 * substernal, SVC/azygos defibrillation coil).
 */
export type LeadChamber =
  /** Right atrium. */
  | "ra"
  /** Right ventricle. */
  | "rv"
  /** Left ventricle via coronary sinus (CRT). */
  | "lv-cs"
  /** His bundle conduction-system pacing. */
  | "his-bundle"
  /** Left bundle branch area pacing (LBBAP). */
  | "lbbap"
  /** Extrathoracic / parasternal subcutaneous lead (S-ICD). */
  | "subcutaneous"
  /** Custom coded or free-text lead location (emitted in lead `Device.property` and measurement `Observation.bodySite`). */
  | CodeableConcept;

/**
 * Primary electrical lead function mapped to SNOMED CT (`http://snomed.info/sct`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape.
 */
export type LeadFunction =
  /** Bradycardia pacing and intrinsic sensing lead. @code http://snomed.info/sct|360129009 */
  | "pacing-sensing"
  /** High-voltage defibrillation / cardioversion lead (with pace/sense). @code http://snomed.info/sct|467060005 */
  | "defibrillation"
  /** Sensing-only lead. @code http://snomed.info/sct|360129009 */
  | "sensing-only"
  /** Custom coded or free-text lead function (emitted verbatim as lead `Device.type`). */
  | CodeableConcept;

/**
 * Clinical lead lifecycle status (`MDC_IDC_LEAD_STATUS`).
 * `"active"` sets `Device.status = "active"` and links `Device.parent = resource:1`;
 * `"abandoned"`, `"capped"`, and `"extracted"` set `Device.status = "inactive"` without `parent`;
 * `"unknown"` and custom `CodeableConcept` escapes (e.g., fractured, recalled) set `Device.status = "unknown"` without `parent`.
 */
export type LeadStatus =
  /** Connected to active generator and in clinical use (`Device.status = "active"`). */
  | "active"
  /** Disconnected lead left in situ (`Device.status = "inactive"`; major MRI safety hazard). */
  | "abandoned"
  /** Disconnected lead with terminal pin capped (`Device.status = "inactive"`). */
  | "capped"
  /** Previously implanted lead surgically extracted (`Device.status = "inactive"`). */
  | "extracted"
  /** Lead lifecycle status unknown (`Device.status = "unknown"`). */
  | "unknown"
  /** Custom coded or free-text lead status (e.g., fractured, recalled; `Device.status = "unknown"`, emitted verbatim in `MDC_IDC_LEAD_STATUS`). */
  | CodeableConcept;

/**
 * Lead electrode polarity configuration (`MDC_IDC_LEAD_POLARITY_TYPE`).
 * Accepts built-in keywords including `"quadripolar"` or a `CodeableConcept` escape.
 */
export type LeadPolarity =
  /** True bipolar (tip-to-ring). */
  | "bipolar"
  /** Unipolar (tip-to-can). */
  | "unipolar"
  /** Integrated bipolar (tip-to-RV defibrillation coil). */
  | "integrated-bipolar"
  /** Quadripolar multi-vector electrode (common on CRT LV coronary sinus leads). */
  | "quadripolar"
  /** Custom coded or free-text polarity configuration (emitted verbatim in `MDC_IDC_LEAD_POLARITY_TYPE`). */
  | CodeableConcept;

/**
 * NASPE/BPEG programmed bradycardia and CRT pacing modes (`MDC_IDC_SET_BRADY_MODE`).
 * Accepts built-in pacing modes or a `CodeableConcept` escape (e.g., `DDIR`, `VDD`, `VDDR`,
 * `AOO`, `OFF`, `CRT-VVI`).
 */
export type PacingMode =
  /** Dual-chamber pacing, dual sensing, dual response. */
  | "DDD"
  /** Dual-chamber pacing with rate-responsive sensor. */
  | "DDDR"
  /** Single-chamber ventricular inhibited pacing. */
  | "VVI"
  /** Single-chamber ventricular rate-responsive pacing. */
  | "VVIR"
  /** Single-chamber atrial inhibited pacing. */
  | "AAI"
  /** Single-chamber atrial rate-responsive pacing. */
  | "AAIR"
  /** Dual-chamber pacing, dual sensing, inhibited only (no atrial tracking). */
  | "DDI"
  /** Asynchronous ventricular pacing (e.g., fixed-rate MRI/OR mode). */
  | "VOO"
  /** Asynchronous dual-chamber pacing (e.g., fixed-rate MRI/OR mode). */
  | "DOO"
  /** Sensing/monitoring only (pacing off). */
  | "ODO"
  /** Biventricular cardiac resynchronization DDD mode. */
  | "CRT-DDD"
  /** Biventricular cardiac resynchronization rate-responsive DDDR mode. */
  | "CRT-DDDR"
  /** Custom coded or free-text pacing mode (emitted verbatim as `Observation.valueCodeableConcept`). */
  | CodeableConcept;

/**
 * Expected device behavior when a clinical magnet is placed over the pulse generator
 * (`MDC_IDC_SET_MAGNET_RESPONSE`).
 * Accepts built-in keywords including `"off"` or a `CodeableConcept` escape.
 */
export type MagnetResponse =
  /** Reverts to fixed-rate asynchronous pacing (typical pacemaker behavior). */
  | "async-pacing"
  /** Suspends tachycardia therapies/shocks without altering bradycardia pacing (typical ICD behavior). */
  | "tachy-inhibit"
  /** Monitor/telemetry response only without altering therapy. */
  | "monitor-only"
  /** Magnet response programmed off / disabled. */
  | "off"
  /** Custom coded or free-text magnet behavior (emitted verbatim in `MDC_IDC_SET_MAGNET_RESPONSE`). */
  | CodeableConcept;

/**
 * Pulse generator battery service status (`MDC_IDC_STAT_BATT_STATUS`).
 * Accepts built-in keywords (`"ok"`, `"eri"`, `"eol"`) or a `CodeableConcept` escape
 * (e.g., `MOS`, `RRT`, `unknown`).
 */
export type BatteryStatus =
  /** Normal battery capacity / Beginning of Service (`BOS`). @code urn:iso:std:iso:11073:10101|BOS */
  | "ok"
  /** Elective Replacement Indicator — generator replacement recommended (`ERI`). @code urn:iso:std:iso:11073:10101|ERI */
  | "eri"
  /** End of Life — urgent generator replacement required (`EOL`). @code urn:iso:std:iso:11073:10101|EOL */
  | "eol"
  /** Custom coded or free-text battery service status (emitted verbatim as `Observation.valueCodeableConcept`). */
  | CodeableConcept;

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link (`shlink`) carried alongside the CIED card to reference the
 * full interrogation PDF, intracardiac electrograms, or longitudinal cardiology EHR record.
 * Encoded via `shc2_codec_kit::shlink` (`https://` elision + raw 32-byte key + pooled text).
 */
export interface ShlInput {
  /**
   * Manifest or direct payload URL (`1..=512` UTF-8 bytes).
   * Leading `https://` is elided to 1 bit on the wire and restored verbatim on decode.
   * @maxLength 512
   * @example "https://cardiology.example.org/shl/cied-interrogation-2026"
   */
  url: string;
  /**
   * 256-bit symmetric decryption key encoded as exactly 43 unpadded base64url characters
   * (`A-Z`, `a-z`, `0-9`, `-`, `_`) with canonical zero trailing padding bits.
   * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
   */
  key: Base64UrlKey;
  /**
   * Optional UNIX epoch expiration timestamp in seconds (unsigned 64-bit integer).
   * Omitted: no expiration encoded.
   * @minimum 0
   * @example 1893456000
   */
  exp?: number;
  /**
   * Optional SMART Health Link flag string (`1..=16` UTF-8 bytes; `"L"`, `"P"`, and `"LP"` pack
   * into 2 bits, any other value escapes into the string pool). Omitted: not recorded.
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=128` UTF-8 bytes). Omitted: not recorded.
   * @maxLength 128
   * @example "Full CRT-D Interrogation PDF & Electrograms"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * Exact ISO 8601 calendar date (`YYYY-MM-DD`, 10 ASCII bytes) in the inclusive Gregorian
 * range `1900-01-01..=2155-12-31`.
 * @example "2026-04-12"
 */
export type IsoDate = string;

/**
 * 43-character unpadded base64url encoding of a 32-byte (256-bit) SMART Health Link key.
 * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
 */
export type Base64UrlKey = string;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Decoded FHIR R4 `Bundle` (`type: "collection"`).
 * Host output shape only; NOT accepted as codec input.
 */
export interface FhirBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Always `"collection"`. */
  type: "collection";
  /** Sequential `resource:0`, `resource:1`, ... FHIR R4 entries. */
  entry: Array<{
    /** Sequential internal URI `"resource:N"`. */
    fullUrl: string;
    /** Decoded FHIR R4 resource object. */
    resource: Record<string, unknown>;
  }>;
}

/**
 * Decoded JSON output emitted by `cied-implant.wasm::shc_decode`.
 * Returns a bare `FhirBundle` when `shlink` is absent, or `{ bundle, shlink }` when `shlink` is present.
 * Host output shape only; NOT accepted as codec input.
 */
export type CiedDecodedOutput = FhirBundle | { bundle: FhirBundle; shlink: ShlInput };
