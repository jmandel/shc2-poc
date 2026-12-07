/**
 * cied-implant model: closed FHIR R4 card-contents contract for Cardiac Implantable
 * Electronic Device (CIED) wallet cards (Pacemaker, ICD, CRT-D, CRT-P, leadless pacemaker,
 * S-ICD, and implantable loop recorder).
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `cied-implant.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/cied-implant/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle`, closed
 *   derivative of HL7 US Core STU7 `hl7.fhir.us.core#7.0.0`
 *   `http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device`,
 *   `http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient`, and
 *   `http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization`, aligned with
 *   ISO/IEEE 11073-10101 MDC IDC `urn:iso:std:iso:11073:10101` and SNOMED CT)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: MSB-first bit-packed struct + `shc2-codec-kit::strpool`
 *   (`PoolProfile::Deflate8k`, `<= 4096` uncompressed bytes), max `4096` wire bytes; exact
 *   zero-float decimal formatting for tenths quantities (`T`, `W/kg`, `a`, `V`, `mV`) and
 *   exact integers (`beats/min`, `%`, `Ohm`, shock counts)
 * - Entry type: `Shc2CiedImplantCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2CiedImplantBundle, "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/cied-implant/profiles/input/fsh/*.fsh`. Contained resources,
 *   `implicitRules`, `language`, `text` narratives, `modifierExtension`, primitive extensions
 *   (`_*`), extensions, `meta.tag`, `entered-in-error` statuses, unknown keys, and dangling
 *   references are strictly rejected.
 * - Dates & timestamps: All clinical calendar dates (`Patient.birthDate`, `Device.manufactureDate`,
 *   `Device.expirationDate`, implant dates, `Observation.effectiveDateTime`) are `YYYY-MM-DD` in
 *   `1900-01-01..=2155-12-31`. Optional `Bundle.timestamp` is a FHIR R4 `instant`
 *   (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`).
 * - Numeric grammar: Exact decimal quantities with at most 1 fractional digit for `T` (`0.1..=7.0`),
 *   `W/kg` (`0.1..=10.0`), `a` (`0.0..=25.0`), `V` (`0.1..=10.0`), and `mV` (`0.1..=35.0`); exact
 *   non-negative integers for `/min`, `%`, `Ohm` (`100..=3000`), shock counts (`0..=255`), and
 *   `shlink.exp`.
 * - Text encoding: Every string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`). Duplicate JSON object keys are rejected.
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `cied-implant`.
 *
 * Strictly requires `bundle` (`Shc2CiedImplantBundle`) and accepts an optional embedded SMART
 * Health Link (`shlink`). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, link-only
 * `{ "shlink": ... }`, and unknown keys are rejected.
 */
export interface Shc2CiedImplantCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle`.
   */
  bundle: Shc2CiedImplantBundle;
  /**
   * Optional embedded SMART Health Link pointing to a fuller remote clinical record
   * (e.g., clinic interrogation PDF, intracardiac electrograms, or longitudinal cardiology chart).
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-cied-implant-bundle`).
 *
 * Entry cardinalities enforced by `cied-implant.wasm` and `Shc2CiedImplantBundle`:
 * - `Patient` (`Shc2CiedImplantPatient`, US Core Patient derivative): exactly `1`
 * - `Device` pulse generator (`Shc2CiedImplantGenerator`, US Core Implantable Device derivative): exactly `1`
 * - `Device` leads (`Shc2CiedImplantLead`, US Core Implantable Device derivative): `0..=6`
 * - `Organization` implanting center (`Shc2CiedImplantOrganization`, US Core Organization derivative): `0..1`
 * - `Practitioner` electrophysiologist (`Shc2CiedImplantPractitioner`): `0..1`
 * - `Observation` MRI safety (`Shc2CiedImplantMriSafety`): exactly `1`
 * - `Observation` programmed settings (`Shc2CiedImplantSettings`): `0..1`
 * - `Observation` pacemaker dependence (`Shc2CiedImplantPacemakerDependence`, requires settings): `0..1`
 * - `Observation` battery & interrogation summary (`Shc2CiedImplantBattery`): `0..1`
 * - `Observation` per-chamber lead measurements (`Shc2CiedImplantLeadMeasurement`, requires battery): `0..=6`
 */
export interface Shc2CiedImplantBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2CiedImplantResourceMeta;
  /** Optional FHIR R4 `Bundle.identifier`. */
  identifier?: Shc2CiedImplantIdentifier;
  /** Always `"collection"`. */
  type: "collection";
  /** Optional FHIR R4 `Bundle.timestamp` (`instant`). */
  timestamp?: FhirInstant;
  /**
   * Closed list of Bundle entries (`3..=18`).
   * @minItems 3
   * @maxItems 18
   */
  entry: Shc2CiedImplantBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2CiedImplantBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 10 `Shc2CiedImplant*` entry profiles. */
  resource: Shc2CiedImplantBundleResource;
}

/** Discriminated union of the 10 closed resource profiles permitted inside `Shc2CiedImplantBundle.entry[]`. */
export type Shc2CiedImplantBundleResource =
  | Shc2CiedImplantPatient
  | Shc2CiedImplantGenerator
  | Shc2CiedImplantLead
  | Shc2CiedImplantOrganization
  | Shc2CiedImplantPractitioner
  | Shc2CiedImplantMriSafety
  | Shc2CiedImplantSettings
  | Shc2CiedImplantPacemakerDependence
  | Shc2CiedImplantBattery
  | Shc2CiedImplantLeadMeasurement;

/* ── Closed Resource Profiles ── */

/**
 * Closed derivative of US Core `Patient` (`shc2-cied-implant-patient`), required exactly once.
 */
export interface Shc2CiedImplantPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /**
   * Required patient identifier (`1` entry with both `system` and `value`, matching US Core Patient).
   * @minItems 1
   * @maxItems 1
   */
  identifier: Shc2CiedImplantRequiredIdentifier[];
  /**
   * Required patient name (`1` entry with `family` and `1..=4` `given` names).
   * @minItems 1
   * @maxItems 1
   */
  name: Shc2CiedImplantPatientName[];
  /** Optional patient administrative gender (`http://hl7.org/fhir/administrative-gender`; optional in US Core 8.0.0 Patient). */
  gender?: AdministrativeGender;
  /** Required patient date of birth (`YYYY-MM-DD`, `1900-01-01..=2155-12-31`). */
  birthDate: IsoDate;
}

/**
 * Closed derivative of US Core `Organization` (`shc2-cied-implant-organization`) representing
 * the implanting hospital or heart center.
 */
export interface Shc2CiedImplantOrganization {
  /** Always `"Organization"`. */
  resourceType: "Organization";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /** Always `true` (required by US Core Organization). */
  active: true;
  /**
   * Implanting center or hospital name (`1..=96` UTF-8 bytes).
   * @maxLength 96
   * @example "Massachusetts General Hospital Heart Center"
   */
  name: string;
}

/**
 * Closed FHIR R4 `Practitioner` (`shc2-cied-implant-practitioner`) representing the
 * implanting or follow-up electrophysiologist.
 */
export interface Shc2CiedImplantPractitioner {
  /** Always `"Practitioner"`. */
  resourceType: "Practitioner";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /**
   * Required clinician display name (`1` `HumanName` carrying `text` only, `1..=64` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  name: Shc2CiedImplantTextName[];
  /**
   * Optional work telephone number (`1` `ContactPoint` with `system: "phone"`, `use: "work"`).
   * @minItems 1
   * @maxItems 1
   */
  telecom?: Shc2CiedImplantWorkPhone[];
}

/**
 * Closed derivative of US Core `Implantable Device` (`shc2-cied-implant-generator`) representing
 * the implanted cardiac pulse generator (pacemaker, ICD, CRT-D, CRT-P, leadless pacemaker, S-ICD,
 * or implantable loop recorder).
 */
export interface Shc2CiedImplantGenerator {
  /** Always `"Device"`. */
  resourceType: "Device";
  /** Optional FHIR logical ID (`"1"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /**
   * Optional UDI carrier (`1` entry when present; requires `deviceIdentifier`, optional `carrierHRF`).
   * @minItems 1
   * @maxItems 1
   */
  udiCarrier?: Shc2CiedImplantUdiCarrier[];
  /** Always `"active"` (`@profile-fixed`, excludes `entered-in-error`). */
  status: "active";
  /**
   * Optional US Core `distinctIdentifier` (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  distinctIdentifier?: string;
  /**
   * Required device manufacturer (`1..=64` UTF-8 bytes; known CIED manufacturers pack in 3 bits).
   * @maxLength 64
   * @example "Medtronic"
   */
  manufacturer: string;
  /** Optional device manufacture date (`YYYY-MM-DD`). */
  manufactureDate?: IsoDate;
  /** Optional device expiration date (`YYYY-MM-DD`). */
  expirationDate?: IsoDate;
  /**
   * Optional manufacturer lot or batch number (`1..=48` UTF-8 bytes).
   * @maxLength 48
   */
  lotNumber?: string;
  /**
   * Required generator serial number (`1..=48` UTF-8 bytes).
   * @maxLength 48
   * @example "PZR704219S"
   */
  serialNumber: string;
  /**
   * Required generator model name/number (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "Cobalt XT HF Quad CRT-D DTPA2QQ"
   */
  modelNumber: string;
  /**
   * Required device type (`CodeableConcept`, SNOMED CT `http://hl7.org/fhir/ValueSet/device-kind`
   * for built-ins or arbitrary lossless custom `CodeableConcept`).
   */
  type: Shc2CiedImplantCodeableConcept;
  /**
   * Closed device properties (`1..=3`): optional implant date (`MDC#720901`), optional implant site
   * (`SCT#363698007`), and required MRI safety status (`cied-implant#mri-safety-status`).
   * @minItems 1
   * @maxItems 3
   */
  property: Shc2CiedImplantDeviceProperty[];
  /** Reference resolving to the Bundle's `Patient`. */
  patient: Shc2CiedImplantReference;
  /** Optional reference resolving to the Bundle's implanting `Organization`. */
  owner?: Shc2CiedImplantReference;
}

/**
 * Closed derivative of US Core `Implantable Device` (`shc2-cied-implant-lead`) representing an
 * implanted, abandoned, capped, or extracted cardiac lead.
 */
export interface Shc2CiedImplantLead {
  /** Always `"Device"`. */
  resourceType: "Device";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /**
   * Optional UDI carrier (`1` entry when present).
   * @minItems 1
   * @maxItems 1
   */
  udiCarrier?: Shc2CiedImplantUdiCarrier[];
  /**
   * Lead FHIR device status (`"active"` for connected leads; `"inactive"` for abandoned, capped,
   * or extracted leads; `"unknown"` otherwise). Excludes `"entered-in-error"`.
   * @profile-fixed
   */
  status: LeadDeviceStatus;
  /**
   * Optional US Core `distinctIdentifier` (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  distinctIdentifier?: string;
  /**
   * Required lead manufacturer (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "Medtronic"
   */
  manufacturer: string;
  /** Optional lead manufacture date (`YYYY-MM-DD`). */
  manufactureDate?: IsoDate;
  /** Optional lead expiration date (`YYYY-MM-DD`). */
  expirationDate?: IsoDate;
  /**
   * Optional lead lot number (`1..=48` UTF-8 bytes).
   * @maxLength 48
   */
  lotNumber?: string;
  /**
   * Required lead serial number (`1..=48` UTF-8 bytes).
   * @maxLength 48
   */
  serialNumber: string;
  /**
   * Required lead model name/number (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  modelNumber: string;
  /**
   * Required lead type (`SCT#360129009`, `SCT#705939002`, sensing-only dual coding, or custom
   * `CodeableConcept`).
   */
  type: Shc2CiedImplantCodeableConcept;
  /**
   * Closed lead properties (`1..=4`): optional chamber (`MDC#720966`), required lead status
   * (`MDC#720970`), optional implant date (`MDC#720964`), and optional polarity (`MDC#720965`).
   * @minItems 1
   * @maxItems 4
   */
  property: Shc2CiedImplantDeviceProperty[];
  /** Reference resolving to the Bundle's `Patient`. */
  patient: Shc2CiedImplantReference;
  /**
   * Reference resolving to the Bundle's Generator `Device`. Required when `status === "active"`;
   * forbidden when `status !== "active"`.
   */
  parent?: Shc2CiedImplantReference;
}

/**
 * Closed MRI Safety `Observation` (`shc2-cied-implant-mri-safety`), required exactly once.
 */
export interface Shc2CiedImplantMriSafety {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required `procedure` observation category (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CiedImplantCodeableConcept[];
  /** Closed observation code carrying `cied-implant#mri-safety-status`. */
  code: Shc2CiedImplantCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CiedImplantReference;
  /** Optional observation effective date (`YYYY-MM-DD`, present iff interrogation date or generator implant date is set). */
  effectiveDateTime?: IsoDate;
  /**
   * Optional performer reference resolving to the Bundle's `Practitioner` (required iff present).
   * @minItems 1
   * @maxItems 1
   */
  performer?: Shc2CiedImplantReference[];
  /**
   * System MRI safety classification (`cied-implant#mr-conditional`, `#mr-unsafe`, `#mr-safe`,
   * `#mri-safety-unknown`, or custom `CodeableConcept`). Must match the generator's `mriSafety` property.
   */
  valueCodeableConcept: Shc2CiedImplantCodeableConcept;
  /**
   * Optional conditional MRI safety instructions (`1` `Annotation`, `1..=160` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2CiedImplantAnnotation[];
  /** Reference resolving to the Bundle's Generator `Device`. */
  device: Shc2CiedImplantReference;
  /**
   * Optional MRI scan condition components (`1..=5` when present): max static field (`T`),
   * whole-body allowed (`boolean`), max SAR (`W/kg`), MRI mode required (`boolean`), and
   * abandoned leads present (`boolean`).
   * @minItems 1
   * @maxItems 5
   */
  component?: Shc2CiedImplantMriComponent[];
}

/**
 * Closed Programmed Pacing & Shock Settings `Observation` (`shc2-cied-implant-settings`).
 */
export interface Shc2CiedImplantSettings {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required `procedure` observation category (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CiedImplantCodeableConcept[];
  /** Closed observation code carrying `urn:iso:std:iso:11073:10101#730752` (`MDC_IDC_SET_BRADY_MODE`). */
  code: Shc2CiedImplantCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CiedImplantReference;
  /** Optional observation effective date (`YYYY-MM-DD`, present iff interrogation date or generator implant date is set). */
  effectiveDateTime?: IsoDate;
  /**
   * Optional performer reference resolving to the Bundle's `Practitioner`.
   * @minItems 1
   * @maxItems 1
   */
  performer?: Shc2CiedImplantReference[];
  /** Programmed bradycardia pacing mode (`MDC_IDC_ENUM_BRADY_MODE_*`, CRT modes, or custom `CodeableConcept`). */
  valueCodeableConcept: Shc2CiedImplantCodeableConcept;
  /** Reference resolving to the Bundle's Generator `Device`. */
  device: Shc2CiedImplantReference;
  /**
   * Programmed rate/zone/magnet components (`1..=6`; requires `MDC#730880` lower rate limit).
   * @minItems 1
   * @maxItems 6
   */
  component: Shc2CiedImplantSettingsComponent[];
}

/**
 * Closed Pacemaker Dependence `Observation` (`shc2-cied-implant-pacemaker-dependence`).
 */
export interface Shc2CiedImplantPacemakerDependence {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required `exam` observation category (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CiedImplantCodeableConcept[];
  /** Closed observation code carrying `cied-implant#pacemaker-dependent`. */
  code: Shc2CiedImplantCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CiedImplantReference;
  /** Optional observation effective date (`YYYY-MM-DD`, present iff interrogation date or generator implant date is set). */
  effectiveDateTime?: IsoDate;
  /**
   * Optional performer reference resolving to the Bundle's `Practitioner`.
   * @minItems 1
   * @maxItems 1
   */
  performer?: Shc2CiedImplantReference[];
  /** Boolean pacemaker dependence status. */
  valueBoolean: boolean;
  /** Reference resolving to the Bundle's Generator `Device`. */
  device: Shc2CiedImplantReference;
}

/**
 * Closed Battery Status & Interrogation Summary `Observation` (`shc2-cied-implant-battery`).
 */
export interface Shc2CiedImplantBattery {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required `procedure` observation category (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CiedImplantCodeableConcept[];
  /** Closed observation code carrying `urn:iso:std:iso:11073:10101#721280` (`MDC_IDC_MSMT_BATTERY_STATUS`). */
  code: Shc2CiedImplantCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CiedImplantReference;
  /** Latest interrogation date (`YYYY-MM-DD`). */
  effectiveDateTime: IsoDate;
  /**
   * Optional performer reference resolving to the Bundle's `Practitioner`.
   * @minItems 1
   * @maxItems 1
   */
  performer?: Shc2CiedImplantReference[];
  /** Battery status (`MDC#754113` BOS, `MDC#754115` RRT/ERI, `MDC#754114` EOS/EOL, or custom `CodeableConcept`). */
  valueCodeableConcept: Shc2CiedImplantCodeableConcept;
  /** Reference resolving to the Bundle's Generator `Device`. */
  device: Shc2CiedImplantReference;
  /**
   * Optional interrogation telemetry components (`1..=4` when present): battery %, longevity (`a`),
   * AT/AF burden (`%`), and 12-month shocks (`1`).
   * @minItems 1
   * @maxItems 4
   */
  component?: Shc2CiedImplantQuantityComponent[];
}

/**
 * Closed Per-Chamber Lead Electrical Measurements `Observation` (`shc2-cied-implant-lead-measurement`).
 */
export interface Shc2CiedImplantLeadMeasurement {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CiedImplantResourceMeta;
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required `procedure` observation category (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CiedImplantCodeableConcept[];
  /** Closed observation code carrying `cied-implant#lead-channel-measurements`. */
  code: Shc2CiedImplantCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CiedImplantReference;
  /** Interrogation date (`YYYY-MM-DD`, must match Battery Observation's `effectiveDateTime`). */
  effectiveDateTime: IsoDate;
  /**
   * Optional performer reference resolving to the Bundle's `Practitioner`.
   * @minItems 1
   * @maxItems 1
   */
  performer?: Shc2CiedImplantReference[];
  /** Required chamber location (`MDC#753859` RA, `MDC#753860` RV, `MDC#753858` LV, supplemental, or custom). */
  bodySite: Shc2CiedImplantCodeableConcept;
  /** Reference resolving to the matching active Lead `Device` (or Generator `Device` when no active lead matches). */
  device: Shc2CiedImplantReference;
  /**
   * Lead electrical measurements (`1..=3`): impedance (`Ohm`), capture threshold (`V`),
   * and/or intrinsic sensing amplitude (`mV`).
   * @minItems 1
   * @maxItems 3
   */
  component: Shc2CiedImplantQuantityComponent[];
}

/* ── Closed FHIR R4 Supporting Datatypes ── */

/** Closed resource `Meta` carrying only canonical `profile` URLs (`tag` forbidden). */
export interface Shc2CiedImplantResourceMeta {
  /**
   * Non-empty list of canonical StructureDefinition profile URLs.
   * @minItems 1
   */
  profile: string[];
}

/** Closed FHIR R4 `Reference` carrying only an internal Bundle reference (`resource:N`, `urn:uuid:...`, or `Type/id`). */
export interface Shc2CiedImplantReference {
  /**
   * Internal Bundle reference URI (`1..=512` UTF-8 bytes).
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/** Closed FHIR R4 `Identifier` (`system` optional, `value` required). */
export interface Shc2CiedImplantIdentifier {
  /**
   * Optional identifier system URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  system?: string;
  /**
   * Required identifier value (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  value: string;
}

/** Closed US Core `Patient.identifier` requiring both `system` and `value`. */
export interface Shc2CiedImplantRequiredIdentifier {
  /**
   * Required identifier system URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "urn:oid:2.16.840.1.113883.19.5"
   */
  system: string;
  /**
   * Required identifier value (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "MGH-704219"
   */
  value: string;
}

/** Closed `HumanName` for `Patient` (`family` + `1..=4` `given` names). */
export interface Shc2CiedImplantPatientName {
  /**
   * Family name (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  family: string;
  /**
   * Given names (`1..=4` entries, each `1..=64` UTF-8 bytes).
   * @minItems 1
   * @maxItems 4
   */
  given: string[];
}

/** Closed `HumanName` for `Practitioner` (`text` only). */
export interface Shc2CiedImplantTextName {
  /**
   * Full clinician display name (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "Dr. Elena Rostova, MD, FHRS"
   */
  text: string;
}

/** Closed `ContactPoint` for `Practitioner` work telephone. */
export interface Shc2CiedImplantWorkPhone {
  /** Always `"phone"`. */
  system: "phone";
  /**
   * Telephone number (`1..=32` UTF-8 bytes).
   * @maxLength 32
   * @example "+1-617-555-0192"
   */
  value: string;
  /** Always `"work"`. */
  use: "work";
}

/** Closed US Core `Device.udiCarrier` (`deviceIdentifier` required, `carrierHRF` optional). */
export interface Shc2CiedImplantUdiCarrier {
  /**
   * Required FDA GUDID Device Identifier (`1..=48` UTF-8 bytes).
   * @maxLength 48
   * @example "00643169769854"
   */
  deviceIdentifier: string;
  /**
   * Optional human-readable UDI carrier string (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "(01)00643169769854(11)250312(21)PZR704219S"
   */
  carrierHRF?: string;
}

/** Closed `Device.property` carrying `type` and exactly 1 `valueCode` `CodeableConcept`. */
export interface Shc2CiedImplantDeviceProperty {
  /** Closed property type code. */
  type: Shc2CiedImplantCodeableConcept;
  /**
   * Exactly 1 `CodeableConcept` value.
   * @minItems 1
   * @maxItems 1
   */
  valueCode: Shc2CiedImplantCodeableConcept[];
}

/** Closed FHIR R4 `Coding` (`system`, `code`, `display`; at least one required). */
export interface Shc2CiedImplantCoding {
  /**
   * Optional CodeSystem URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  system?: string;
  /**
   * Optional code (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  code?: string;
  /**
   * Optional display string (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  display?: string;
}

/** Closed FHIR R4 `CodeableConcept` (`0..=4` codings and/or `text`; at least one required). */
export interface Shc2CiedImplantCodeableConcept {
  /**
   * Optional list of closed `Coding` entries (`1..=4` when present).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2CiedImplantCoding[];
  /**
   * Optional display text (`1..=240` UTF-8 bytes).
   * @maxLength 240
   */
  text?: string;
}

/** Closed UCUM `Quantity` without comparator or extensions. */
export interface Shc2CiedImplantQuantity {
  /** Exact decimal or integer quantity value. */
  value: number;
  /**
   * Human-readable unit (`1..=32` UTF-8 bytes).
   * @maxLength 32
   */
  unit: string;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /**
   * UCUM unit code (`1..=32` UTF-8 bytes, e.g., `"T"`, `"W/kg"`, `"/min"`, `"%"`, `"a"`, `"1"`, `"Ohm"`, `"V"`, `"mV"`).
   * @maxLength 32
   */
  code: string;
}

/** Closed `Annotation` carrying only `text` (`1..=160` UTF-8 bytes). */
export interface Shc2CiedImplantAnnotation {
  /**
   * Free-text clinical note (`1..=160` UTF-8 bytes).
   * @maxLength 160
   */
  text: string;
}

/** Closed `Observation.component` carrying a UCUM `valueQuantity`. */
export interface Shc2CiedImplantQuantityComponent {
  /** Closed component code. */
  code: Shc2CiedImplantCodeableConcept;
  /** Closed UCUM quantity value. */
  valueQuantity: Shc2CiedImplantQuantity;
}

/** Closed `Observation.component` carrying a `valueBoolean`. */
export interface Shc2CiedImplantBooleanComponent {
  /** Closed component code. */
  code: Shc2CiedImplantCodeableConcept;
  /** Boolean component value. */
  valueBoolean: boolean;
}

/** Closed `Observation.component` carrying a `valueCodeableConcept`. */
export interface Shc2CiedImplantCodeComponent {
  /** Closed component code. */
  code: Shc2CiedImplantCodeableConcept;
  /** Closed coded component value. */
  valueCodeableConcept: Shc2CiedImplantCodeableConcept;
}

/** Component union for `Shc2CiedImplantMriSafety` (`valueQuantity` or `valueBoolean`). */
export type Shc2CiedImplantMriComponent =
  | Shc2CiedImplantQuantityComponent
  | Shc2CiedImplantBooleanComponent;

/** Component union for `Shc2CiedImplantSettings` (`valueQuantity` or `valueCodeableConcept`). */
export type Shc2CiedImplantSettingsComponent =
  | Shc2CiedImplantQuantityComponent
  | Shc2CiedImplantCodeComponent;

/* ── Primitive Aliases & Required FHIR ValueSets ── */

/**
 * FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`, required).
 */
export type AdministrativeGender = "male" | "female" | "other" | "unknown";

/**
 * Permitted FHIR `Device.status` values on `Shc2CiedImplantLead` (excludes `entered-in-error`).
 * @profile-fixed
 */
export type LeadDeviceStatus = "active" | "inactive" | "unknown";

/**
 * FHIR R4 logical ID (`[A-Za-z0-9\-\.]{1,64}`).
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 * @maxLength 64
 */
export type FhirId = string;

/**
 * ISO 8601 calendar date (`YYYY-MM-DD`, valid range `1900-01-01..=2155-12-31`).
 * @pattern ^\d{4}-\d{2}-\d{2}$
 * @example "2025-03-12"
 */
export type IsoDate = string;

/**
 * FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`).
 * @pattern ^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$
 * @maxLength 64
 * @example "2025-09-18T14:30:00Z"
 */
export type FhirInstant = string;

/* ── Embedded SMART Health Link (`shlink`) ── */

/**
 * Embedded SMART Health Link (`shlink`) encoded via `shc2-codec-kit::shlink`.
 */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes; `https://` prefix elided automatically on wire).
   * @maxLength 512
   * @example "https://cardiology.example.org/shl/cied-vance-20260402"
   */
  url: string;
  /**
   * 32-byte symmetric key encoded as 43 unpadded base64url characters (`[A-Za-z0-9_-]{43}`).
   * @pattern ^[A-Za-z0-9_-]{43}$
   * @example "q83v_R7sT2uV4wX6yZ8aB0cD2eF4gH6iJ8kL0mN2oPA"
   */
  key: string;
  /**
   * Optional UNIX epoch expiration timestamp in seconds (`0..=9007199254740991`).
   * @minimum 0
   * @maximum 9007199254740991
   * @example 1806624000
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes, e.g., `"L"`, `"P"`, `"LP"`).
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "Full CRT-D Interrogation PDF & Electrograms"
   */
  label?: string;
  /** Optional SMART Health Link specification version (must be `1` when present). */
  v?: 1;
}
