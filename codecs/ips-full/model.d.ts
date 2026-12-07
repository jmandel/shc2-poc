/**
 * ips-full model: HL7 FHIR R4 International Patient Summary (IPS 2.0.1) backed by an
 * embedded 732,411-concept `TPK1` terminology pack and an optional embedded SMART Health Link (`shlink`).
 *
 * Normative TypeScript definition of the JSON card contents encoded and decoded by `ips-full.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/ips-full/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "document"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle`, closed derivative of
 *   `http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips`, HL7 IPS 2.0.1)
 * - Canonicality & exports: strictly canonical (`canonical: true`; `shc_decode` re-encodes
 *   and rejects non-canonical wire bytes; `shc_encode(shc_decode(wire)) === wire` bit-for-bit);
 *   both `shc_encode` and `shc_decode` exported (`hasEncode: true`)
 * - Wire & precision: 1-byte version/presence header + `shc2_codec_kit::strpool` (`Deflate32k`,
 *   max 32,768 B uncompressed pool) + MSB-first structured bit-stream (`MAX_CARD_BYTES = 4,096`).
 *   Embedded `TPK1` pack covers 732,411 active concepts across 10 code systems (SNOMED CT US,
 *   LOINC 2.83, RxNorm 2026, ICD-10-CM 2026, WHO ATC 2025, EDQM 2025, UCUM Common, CVX,
 *   HCPCS 2025, HL7 IPS Absent/Unknown); in-pack single codings encode in 9–24 bits and
 *   hydrate official display text on decode. Exact decimal `Quantity` values (scale `0..=12`,
 *   no floating-point arithmetic).
 * - Derived artifacts: none (all clinical resources come directly from input; when `Bundle.identifier`
 *   is omitted or matches the deterministic UUID v5 of `sha256(wirePayload)`, it folds to 1 wire bit
 *   and re-hydrates deterministically on decode; when `Bundle.timestamp` is omitted or equals expanded
 *   `Composition.date`, it folds to 1 wire bit; `Composition` XHTML section narratives are deterministically
 *   re-emitted; referenced `Medication` and `Device` resources live as top-level `Bundle` entries with
 *   zero `contained` resources).
 * - Entry type: `IpsFullModel` — single canonical card-contents envelope `{ "bundle"?: Shc2IpsBundle, "shlink"?: ShlInput }`:
 *   - `{ "bundle": Shc2IpsBundle }` -> clinical IPS document Bundle only
 *   - `{ "bundle": Shc2IpsBundle, "shlink": ShlInput }` -> clinical IPS document Bundle + embedded link
 *   - `{ "shlink": ShlInput }` -> link-only card
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Pure closed FHIR R4 `Bundle` I/O: `shc_encode` accepts ONLY `{ "bundle"?, "shlink"? }` where `bundle`
 *   conforms directly to the closed `Shc2IpsBundle` FHIR R4 profile graph (15 closed resource types, 12
 *   IPS Composition sections, zero `contained` resources, zero unexpected extensions or `_*` primitive
 *   extensions). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, and unknown keys are rejected.
 * - Reference resolution: `Bundle.entry[].fullUrl` MUST be unique across entries. Internal references
 *   (`subject`, `patient`, `author`, `custodian`, `section[].entry[]`, `medicationReference`, `device`,
 *   `hasMember`, `performer`) accept `resource:N`, `urn:uuid:...`, absolute `fullUrl`, or relative
 *   `ResourceType/id` and MUST resolve inside the Bundle; `shc_decode` normalizes entries to sequential
 *   `resource:0`, `resource:1`, ... IDs in fixed IPS section order.
 * - Dates: `FhirDate` accepts `YYYY`, `YYYY-MM`, `YYYY-MM-DD` (packed compactly for years
 *   `1900..=2155`), or any valid FHIR `date`/`dateTime` starting with 4 ASCII digits up to 64 UTF-8 bytes.
 *   `Composition.date` and `Bundle.timestamp` expand to RFC 3339 instants on decode (`T00:00:00Z` folds
 *   back to a 17-bit calendar date on re-encode).
 * - Coded concepts & escapes: Any `(system, code)` present in the 10-table `TPK1` pack packs as a table
 *   ordinal and hydrates its official display on decode (matching displays use zero string-pool bytes;
 *   differing non-empty custom displays are preserved losslessly). Common `Condition.severity` SNOMED codes
 *   (`255604002`, `6736007`, `24484000`) and `Observation.interpretation` codes (`N`, `H`, `L`, `HH`, `LL`,
 *   `A`) transparently fast-path on the wire.
 * - Strings & closed objects: All strings are valid UTF-8 with no embedded NUL (`0x00`) bytes.
 *   Objects accept only the fields declared here; unknown keys and duplicate JSON keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound arrays;
 *   `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "bundle": {
 *     "resourceType": "Bundle",
 *     "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle"] },
 *     "identifier": { "system": "urn:ietf:rfc:3986", "value": "urn:uuid:11111111-2222-4333-8444-555555555555" },
 *     "type": "document",
 *     "timestamp": "2026-04-02T00:00:00Z",
 *     "entry": [
 *       {
 *         "fullUrl": "resource:0",
 *         "resource": {
 *           "resourceType": "Composition",
 *           "id": "0",
 *           "status": "final",
 *           "type": { "coding": [{ "system": "http://loinc.org", "code": "60591-5", "display": "Patient summary Document" }] },
 *           "subject": { "reference": "resource:1" },
 *           "date": "2026-04-02T00:00:00Z",
 *           "author": [{ "reference": "resource:2" }],
 *           "title": "International Patient Summary",
 *           "custodian": { "reference": "resource:2" },
 *           "section": [
 *             {
 *               "title": "Allergies and Intolerances",
 *               "code": { "coding": [{ "system": "http://loinc.org", "code": "48765-2" }] },
 *               "text": { "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">No known allergies</div>" },
 *               "emptyReason": { "coding": [{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "nilknown" }] }
 *             },
 *             {
 *               "title": "Medication List",
 *               "code": { "coding": [{ "system": "http://loinc.org", "code": "10160-0" }] },
 *               "text": { "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">No known medications</div>" },
 *               "emptyReason": { "coding": [{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "nilknown" }] }
 *             },
 *             {
 *               "title": "Problem List",
 *               "code": { "coding": [{ "system": "http://loinc.org", "code": "11450-4" }] },
 *               "text": { "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">No known problems</div>" },
 *               "emptyReason": { "coding": [{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "nilknown" }] }
 *             }
 *           ]
 *         }
 *       },
 *       {
 *         "fullUrl": "resource:1",
 *         "resource": {
 *           "resourceType": "Patient",
 *           "id": "1",
 *           "name": [{ "family": "Doe", "given": ["Jane"] }],
 *           "gender": "female",
 *           "birthDate": "1980-05-12"
 *         }
 *       },
 *       {
 *         "fullUrl": "resource:2",
 *         "resource": {
 *           "resourceType": "Organization",
 *           "id": "2",
 *           "name": "Example Clinic",
 *           "address": [{ "country": "US" }]
 *         }
 *       }
 *     ]
 *   }
 * }
 * ```
 */

/* ── Top-level card contents envelope ── */

/**
 * Root card contents envelope accepted by `ips-full.wasm` (`shc_encode`) and emitted by `shc_decode`:
 * - `{ "bundle": Shc2IpsBundle }` -> clinical IPS summary only (wire header `0x18`)
 * - `{ "bundle": Shc2IpsBundle, "shlink": ShlInput }` -> clinical IPS summary + embedded link (wire header `0x1C`)
 * - `{ "shlink": ShlInput }` -> link-only card (wire header `0x14`)
 *
 * Cross-field rules:
 * - At least one of `bundle` or `shlink` MUST be present (`{}` is rejected).
 * - Bare `{ "resourceType": "Bundle", ... }` without the `{ "bundle": ... }` wrapper is rejected.
 */
export type IpsFullModel =
  | {
      /** Closed HL7 FHIR R4 IPS 2.0.1 document Bundle (`Shc2IpsBundle`). */
      bundle: Shc2IpsBundle;
      /**
       * Optional embedded SMART Health Link (`shlink`) paired with the clinical IPS summary
       * (header `0x1C`). Omitted: clinical-only card (`0x18`).
       */
      shlink?: ShlInput;
    }
  | {
      /** Embedded SMART Health Link for a link-only card (header `0x14`). */
      shlink: ShlInput;
    };

/* ── Closed FHIR R4 Document Bundle ── */

/**
 * Closed HL7 FHIR R4 IPS 2.0.1 document Bundle (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle`,
 * closed derivative of `Bundle-uv-ips`).
 *
 * Cross-field rules:
 * - `entry[0].resource` MUST be `Composition` (`Shc2IpsComposition`).
 * - Every `entry[].fullUrl` MUST be unique; every `(resourceType, id)` pair MUST be unique.
 * - Exactly one `Patient` entry MUST exist (referenced by `Composition.subject` and all clinical resources).
 * - Every entry in `entry[]` MUST be `Composition`, `Patient`, `author`/`custodian` `Organization`,
 *   referenced by a supported `Composition.section[].entry[]`, or referenced via `medicationReference`,
 *   `DeviceUseStatement.device`, or `PregnancyStatus.hasMember` (orphan or unsupported entries are rejected).
 */
export interface Shc2IpsBundle {
  /** Fixed FHIR resourceType (`"Bundle"`). */
  resourceType: "Bundle";
  /** Optional FHIR resource id (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata carrying `profile` and/or optional `SUBSETTED` `tag`. */
  meta?: Shc2IpsBundleMeta;
  /**
   * Document Bundle identifier (`Bundle.identifier`).
   * Optional on encode: when omitted (or equal to the deterministic UUID v5 of `sha256(wirePayload)`),
   * folds to 1 wire bit and re-hydrates deterministically on decode.
   */
  identifier?: Identifier;
  /** Fixed FHIR Bundle.type (`"document"`). */
  type: "document";
  /**
   * Document assembly instant (`Bundle.timestamp`, RFC 3339 instant).
   * Optional on encode: when omitted or equal to expanded `Composition.date`, folds to 1 wire bit.
   */
  timestamp?: FhirInstant;
  /**
   * Document Bundle entries starting with `Composition` at index 0, followed by `Patient`,
   * `Organization`(s), and referenced clinical resources.
   * @minItems 3
   * @maxItems 8192
   */
  entry: Shc2IpsBundleEntry[];
}

/**
 * Single closed entry in `Shc2IpsBundle.entry[]` (forbids `link`, `search`, `request`, `response`).
 */
export interface Shc2IpsBundleEntry {
  /**
   * Unique entry fullUrl (`resource:N`, `urn:uuid:...`, or absolute URI), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed SHC2 IPS FHIR R4 resource instance. */
  resource: Shc2IpsResource;
}

/**
 * Closed union of the 15 FHIR R4 resource types permitted inside `Shc2IpsBundle.entry[].resource`.
 */
export type Shc2IpsResource =
  | Shc2IpsComposition
  | Shc2IpsPatient
  | Shc2IpsOrganization
  | Shc2IpsAllergyIntolerance
  | Shc2IpsCondition
  | Shc2IpsMedicationStatement
  | Shc2IpsMedicationRequest
  | Shc2IpsMedication
  | Shc2IpsImmunization
  | Shc2IpsProcedure
  | Shc2IpsObservation
  | Shc2IpsDevice
  | Shc2IpsDeviceUseStatement
  | Shc2IpsConsent
  | Shc2IpsFlag;

/* ── Closed FHIR R4 Envelope & Datatype Primitives ── */

/**
 * Closed FHIR R4 `Coding` for the FHIR `v3-ObservationValue#SUBSETTED` Bundle tag (`Shc2IpsSubsettedTag`).
 */
export interface Shc2IpsSubsettedTag {
  /** Fixed CodeSystem URI (`"http://terminology.hl7.org/CodeSystem/v3-ObservationValue"`). */
  system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
  /** Fixed subsetted code (`"SUBSETTED"`). */
  code: "SUBSETTED";
  /** Optional display string (`"subsetted"` when present). */
  display?: "subsetted";
}

/**
 * Closed FHIR R4 `Bundle.meta` carrying optional `profile` and/or `SUBSETTED` `tag`.
 */
export interface Shc2IpsBundleMeta {
  /**
   * Declared StructureDefinition canonical URL(s).
   * @minItems 1
   * @maxItems 8
   */
  profile?: string[];
  /**
   * Optional single `v3-ObservationValue#SUBSETTED` tag marking a budget-narrowed summary.
   * @minItems 1
   * @maxItems 1
   */
  tag?: Shc2IpsSubsettedTag[];
}

/**
 * Closed FHIR R4 `Meta` for entry resources allowing only `profile` (forbids `versionId`, `lastUpdated`, `source`, `security`, `tag`).
 */
export interface Shc2IpsMeta {
  /**
   * Declared StructureDefinition canonical URL(s).
   * @minItems 1
   * @maxItems 8
   */
  profile: string[];
}

/**
 * Closed FHIR R4 `Narrative` with fixed `status: "generated"` and XHTML `<div>...</div>`.
 */
export interface Narrative {
  /** Fixed narrative status (`"generated"`). */
  status: "generated";
  /** Valid XHTML `<div>...</div>` narrative fragment. */
  div: string;
}

/**
 * Closed FHIR R4 `Reference` carrying only `reference` (forbids `type`, `identifier`, `display`).
 */
export interface Reference {
  /**
   * Internal Bundle reference (`resource:N`, `urn:uuid:...`, fullUrl, or `ResourceType/id`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "resource:1"
   */
  reference: string;
}

/**
 * Official HL7 FHIR R4 `data-absent-reason: unknown` extension element.
 */
export interface DataAbsentReasonExtension {
  /** Fixed FHIR data-absent-reason extension canonical URL. */
  url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
  /** Fixed valueCode (`"unknown"`). */
  valueCode: "unknown";
}

/**
 * Closed `data-absent-reason: unknown` wrapper used on `MedicationStatement._effectiveDateTime`,
 * `Procedure._performedDateTime`, `DeviceUseStatement._timingDateTime`, and Lab/Radiology `Observation.performer[0]`.
 */
export interface DataAbsentReasonUnknown {
  /**
   * Single `data-absent-reason: unknown` extension entry.
   * @minItems 1
   * @maxItems 1
   */
  extension: DataAbsentReasonExtension[];
}

/**
 * Closed FHIR R4 `Identifier` (`Bundle.identifier` and `Patient.identifier[0]`).
 */
export interface Identifier {
  /**
   * Optional identifier namespace URI (`Identifier.system`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "urn:oid:2.16.840.1.113883.3.1579.7277837785.1.300"
   */
  system?: string;
  /**
   * Identifier value (`Identifier.value`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "MRN-8841209"
   */
  value: string;
}

/**
 * Closed FHIR R4 `HumanName` (`Patient.name[0]`).
 */
export interface HumanName {
  /**
   * Family name (`HumanName.family`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "Martinez"
   */
  family: string;
  /**
   * Given names (`HumanName.given`), `1..=8` non-empty strings of `1..=512` UTF-8 bytes each.
   * @minItems 1
   * @maxItems 8
   */
  given: string[];
}

/**
 * Closed FHIR R4 `Address` subset carrying `country` (`Organization.address[0]`).
 */
export interface Address {
  /**
   * Country code or name (`Address.country`), `1..=64` UTF-8 bytes (typically ISO 3166-1 alpha-2).
   * @maxLength 64
   * @example "US"
   */
  country: string;
}

/**
 * Closed FHIR R4 `Period` with `start` and/or `end`.
 *
 * Cross-field rule: At least one of `start` or `end` MUST be present (`{}` is rejected).
 */
export interface Period {
  /** Optional start date or dateTime (`Period.start`). */
  start?: FhirDate;
  /** Optional end date or dateTime (`Period.end`). */
  end?: FhirDate;
}

/**
 * Closed FHIR R4 `Annotation` carrying free-text `text` on clinical resources (`CloseNote`, max 1,024 UTF-8 bytes).
 */
export interface Annotation {
  /**
   * Note text (`Annotation.text`), `1..=1024` UTF-8 bytes.
   * @maxLength 1024
   */
  text: string;
}

/**
 * Closed FHIR R4 `Coding` inside a `CodeableConcept` (`Shc2IpsCoding`).
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be non-empty.
 */
export interface Coding {
  /**
   * Canonical CodeSystem URI (`Coding.system`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "http://snomed.info/sct"
   */
  system?: string;
  /**
   * Code symbol within `system` (`Coding.code`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "44054006"
   */
  code?: string;
  /**
   * Optional human-readable display (`Coding.display`), `1..=512` UTF-8 bytes.
   * For in-pack `(system, code)` pairs, omitting `display` (or matching the official `TPK1`
   * display) uses zero string-pool bytes and hydrates the official `TPK1` display on decode;
   * supplying a different non-empty string preserves the custom display via `str_pool`.
   * @maxLength 512
   */
  display?: string;
}

/**
 * Closed FHIR R4 `CodeableConcept` (`Shc2IpsCodeableConcept`) supporting up to 8 codings and/or `text`.
 *
 * Cross-field rule: At least one of non-empty `coding` or non-empty `text` MUST be present.
 */
export interface CodeableConcept {
  /**
   * Coded representations (`CodeableConcept.coding`), `1..=8` entries.
   * @minItems 1
   * @maxItems 8
   */
  coding?: Coding[];
  /**
   * Optional plain-text representation (`CodeableConcept.text`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  text?: string;
}

/**
 * Closed FHIR R4 `SimpleQuantity` (`Shc2IpsSimpleQuantity`: exact finite decimal, UCUM unit, no `comparator`).
 * Used for `Dosage.doseAndRate[0].doseQuantity` and `Observation.referenceRange[0].low`/`high`.
 */
export interface SimpleQuantity {
  /**
   * Exact finite decimal value (scale `0..=12`, zero floating-point arithmetic).
   * @example 500
   */
  value: number;
  /**
   * Human-readable UCUM unit (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "mg"
   */
  unit: UcumUnit;
  /** Fixed UCUM CodeSystem URI (`"http://unitsofmeasure.org"`). */
  system: "http://unitsofmeasure.org";
  /**
   * Canonical UCUM unit code (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "mg"
   */
  code: UcumUnit;
}

/**
 * Closed FHIR R4 `Quantity` (`Shc2IpsQuantity`: exact finite decimal, UCUM unit, optional `comparator`).
 * Used for `Observation.valueQuantity` and `Observation.component[].valueQuantity`.
 */
export interface Quantity {
  /**
   * Exact finite decimal value (scale `0..=12`, zero floating-point arithmetic).
   * @example 7.4
   */
  value: number;
  /**
   * Optional FHIR quantity comparator (`http://hl7.org/fhir/quantity-comparator`).
   */
  comparator?: QuantityComparator;
  /**
   * Human-readable UCUM unit (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "mg/dL"
   */
  unit: UcumUnit;
  /** Fixed UCUM CodeSystem URI (`"http://unitsofmeasure.org"`). */
  system: "http://unitsofmeasure.org";
  /**
   * Canonical UCUM unit code (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "mg/dL"
   */
  code: UcumUnit;
}

/**
 * Single `Dosage.doseAndRate` entry carrying `doseQuantity`.
 */
export interface DosageDoseAndRate {
  /** Single-administration dose quantity (`Dosage.doseAndRate[0].doseQuantity`). */
  doseQuantity: SimpleQuantity;
}

/**
 * Closed FHIR R4 `Dosage` used on `MedicationStatement.dosage[0]` and `MedicationRequest.dosageInstruction[0]`.
 *
 * Cross-field rule: At least one of `text`, `route`, `asNeededBoolean`, or `doseAndRate` MUST be present.
 */
export interface Dosage {
  /**
   * Optional free-text dosing instructions (`Dosage.text`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "BID with meals"
   */
  text?: string;
  /** Optional PRN flag (`Dosage.asNeededBoolean`). */
  asNeededBoolean?: boolean;
  /** Optional administration route (`Dosage.route`), e.g. EDQM or SNOMED CT. */
  route?: CodeableConcept;
  /**
   * Optional single-administration dose quantity (`Dosage.doseAndRate`).
   * @minItems 1
   * @maxItems 1
   */
  doseAndRate?: DosageDoseAndRate[];
}

/**
 * Closed FHIR R4 `Observation.referenceRange` entry on Lab/Radiology `Observation`.
 *
 * Cross-field rule (`obs-3`): At least one of `low`, `high`, or `text` MUST be present.
 */
export interface ObservationReferenceRange {
  /** Optional lower reference bound (`Observation.referenceRange[0].low`). */
  low?: SimpleQuantity;
  /** Optional upper reference bound (`Observation.referenceRange[0].high`). */
  high?: SimpleQuantity;
  /**
   * Optional human-readable reference range text (`Observation.referenceRange[0].text`), `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "< 5.7% normal"
   */
  text?: string;
}

/**
 * Closed FHIR R4 `Observation.component` entry on Result or Vital Sign `Observation`.
 *
 * Cross-field rule: Exactly one of `valueQuantity`, `valueCodeableConcept`, or `valueString` MUST be set
 * (and on vital signs, `valueQuantity` is required).
 */
export interface ObservationComponent {
  /** Component observation code (`Observation.component[].code`), e.g. LOINC `8480-6`. */
  code: CodeableConcept;
  /** Numeric component measurement (`Observation.component[].valueQuantity`). */
  valueQuantity?: Quantity;
  /** Coded component value (`Observation.component[].valueCodeableConcept`). */
  valueCodeableConcept?: CodeableConcept;
  /**
   * Free-text component value (`Observation.component[].valueString`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  valueString?: string;
  /**
   * Optional component clinical interpretation (`Observation.component[].interpretation`).
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: CodeableConcept[];
}

/**
 * Closed FHIR R4 `AllergyIntolerance.reaction` entry (`AllergyIntolerance.reaction[0]`).
 */
export interface AllergyReaction {
  /**
   * Clinical manifestation (`AllergyIntolerance.reaction[0].manifestation`).
   * @minItems 1
   * @maxItems 1
   */
  manifestation: CodeableConcept[];
  /** Optional clinical reaction severity (`AllergyIntolerance.reaction[0].severity`). */
  severity?: ReactionSeverity;
}

/* ── Closed Single-Code CodeableConcept Helpers ── */

/** Closed `Coding` for `Composition.section[].emptyReason` (`Shc2IpsEmptyReasonVS`). */
export interface EmptyReasonCoding {
  /** Fixed CodeSystem URI (`http://terminology.hl7.org/CodeSystem/list-empty-reason`). */
  system: "http://terminology.hl7.org/CodeSystem/list-empty-reason";
  /** Empty reason code (`Shc2IpsEmptyReasonVS`). */
  code: SectionEmptyReason;
  /**
   * Optional display text (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  display?: string;
}

/** Closed `CodeableConcept` for mandatory section `emptyReason`. */
export interface EmptyReasonCodeableConcept {
  /**
   * Single emptyReason coding.
   * @minItems 1
   * @maxItems 1
   */
  coding: EmptyReasonCoding[];
}

/** Closed `Coding` for `Condition.clinicalStatus`. */
export interface ConditionClinicalStatusCoding {
  /** Fixed CodeSystem URI (`http://terminology.hl7.org/CodeSystem/condition-clinical`). */
  system: "http://terminology.hl7.org/CodeSystem/condition-clinical";
  /** Condition clinical status code. */
  code: ConditionClinicalStatus;
  /**
   * Optional display text (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  display?: string;
}

/** Closed `CodeableConcept` for `Condition.clinicalStatus`. */
export interface ConditionClinicalStatusCC {
  /**
   * Single clinicalStatus coding.
   * @minItems 1
   * @maxItems 1
   */
  coding: ConditionClinicalStatusCoding[];
}

/** Closed `Coding` for `Condition.verificationStatus` (`Shc2IpsConditionVerificationStatusVS`). */
export interface ConditionVerificationStatusCoding {
  /** Fixed CodeSystem URI (`http://terminology.hl7.org/CodeSystem/condition-ver-status`). */
  system: "http://terminology.hl7.org/CodeSystem/condition-ver-status";
  /** Condition verification status code (excludes `entered-in-error`). */
  code: ConditionVerificationStatus;
  /**
   * Optional display text (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  display?: string;
}

/** Closed `CodeableConcept` for `Condition.verificationStatus`. */
export interface ConditionVerificationStatusCC {
  /**
   * Single verificationStatus coding.
   * @minItems 1
   * @maxItems 1
   */
  coding: ConditionVerificationStatusCoding[];
}

/** Closed `Coding` for `Condition.category[0]` (`problem-list-item`). */
export interface ConditionCategoryCoding {
  /** Fixed CodeSystem URI (`http://terminology.hl7.org/CodeSystem/condition-category`). */
  system: "http://terminology.hl7.org/CodeSystem/condition-category";
  /** Fixed category code (`"problem-list-item"`). */
  code: "problem-list-item";
  /**
   * Optional display text (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  display?: string;
}

/** Closed `CodeableConcept` for `Condition.category[0]`. */
export interface ConditionCategoryCC {
  /**
   * Single problem-list-item coding.
   * @minItems 1
   * @maxItems 1
   */
  coding: ConditionCategoryCoding[];
}

/** Closed `Coding` for `AllergyIntolerance.clinicalStatus`. */
export interface AllergyClinicalStatusCoding {
  /** Fixed CodeSystem URI (`http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical`). */
  system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
  /** Allergy clinical status code. */
  code: AllergyClinicalStatus;
  /**
   * Optional display text (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  display?: string;
}

/** Closed `CodeableConcept` for `AllergyIntolerance.clinicalStatus`. */
export interface AllergyClinicalStatusCC {
  /**
   * Single clinicalStatus coding.
   * @minItems 1
   * @maxItems 1
   */
  coding: AllergyClinicalStatusCoding[];
}

/** Closed `Coding` for `AllergyIntolerance.verificationStatus` (`Shc2IpsAllergyVerificationStatusVS`). */
export interface AllergyVerificationStatusCoding {
  /** Fixed CodeSystem URI (`http://terminology.hl7.org/CodeSystem/allergyintolerance-verification`). */
  system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification";
  /** Allergy verification status code (excludes `entered-in-error`). */
  code: AllergyVerificationStatus;
  /**
   * Optional display text (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  display?: string;
}

/** Closed `CodeableConcept` for `AllergyIntolerance.verificationStatus`. */
export interface AllergyVerificationStatusCC {
  /**
   * Single verificationStatus coding.
   * @minItems 1
   * @maxItems 1
   */
  coding: AllergyVerificationStatusCoding[];
}

/** Closed `Coding` for `Consent.scope` (`adr`). */
export interface ConsentScopeCoding {
  /** Fixed CodeSystem URI (`http://terminology.hl7.org/CodeSystem/consentscope`). */
  system: "http://terminology.hl7.org/CodeSystem/consentscope";
  /** Fixed advance directive scope code (`"adr"`). */
  code: "adr";
  /**
   * Optional display text (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  display?: string;
}

/** Closed `CodeableConcept` for `Consent.scope`. */
export interface ConsentScopeCC {
  /**
   * Single scope coding (`consentscope|adr`).
   * @minItems 1
   * @maxItems 1
   */
  coding: ConsentScopeCoding[];
}

/**
 * Closed `Composition.section` entry (one of the 12 supported HL7 IPS 2.0.1 sections).
 *
 * Cross-field rules:
 * - Mandatory sections (`48765-2`, `10160-0`, `11450-4`) MUST appear and MUST carry either `entry` or `emptyReason` (never both).
 * - Optional sections (`11369-6`, `47519-4`, `30954-2`, `8716-3`, `46264-8`, `29762-2`, `10162-6`, `42348-3`, `104605-1`)
 *   MUST carry non-empty `entry` and MUST NOT carry `emptyReason`.
 * - Unsupported IPS sections (e.g. `18776-5` Plan of Care, Functional Status, Past Problems, Patient Story) are rejected.
 */
export interface CompositionSection {
  /**
   * Human-readable section title (`1..=512` UTF-8 bytes).
   * @maxLength 512
   */
  title: string;
  /** IPS section LOINC code (`CodeableConcept` carrying one of the 12 supported LOINC section codes). */
  code: CodeableConcept;
  /** Generated XHTML narrative for the section (`status: "generated"`). */
  text: Narrative;
  /**
   * References to clinical resources belonging to this section. Mutually exclusive with `emptyReason`.
   * @minItems 1
   * @maxItems 128
   */
  entry?: Reference[];
  /** Empty reason for an empty mandatory section (`48765-2`, `10160-0`, `11450-4`). Mutually exclusive with `entry`. */
  emptyReason?: EmptyReasonCodeableConcept;
}

/* ── Closed FHIR R4 Resource Profiles (15 resource types) ── */

/**
 * Closed `Composition` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-composition`).
 */
export interface Shc2IpsComposition {
  /** Fixed FHIR resourceType (`"Composition"`). */
  resourceType: "Composition";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Fixed Composition status (`"final"`). */
  status: "final";
  /** Document type carrying `http://loinc.org|60591-5` (*"Patient summary Document"*). */
  type: CodeableConcept;
  /** Reference to the single Bundle `Patient`. */
  subject: Reference;
  /** Summary authoring date or instant (`Composition.date`). */
  date: FhirDate;
  /**
   * Authoring `Organization` reference.
   * @minItems 1
   * @maxItems 1
   */
  author: Reference[];
  /**
   * Human-readable summary title (`1..=512` UTF-8 bytes).
   * @maxLength 512
   * @example "International Patient Summary"
   */
  title: string;
  /** Reference to the custodian `Organization` (may equal `author[0]`). */
  custodian: Reference;
  /**
   * IPS sections (`3..=12` unique sections; all 3 mandatory sections MUST be present).
   * @minItems 3
   * @maxItems 12
   */
  section: CompositionSection[];
}

/**
 * Closed `Patient` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-patient`).
 */
export interface Shc2IpsPatient {
  /** Fixed FHIR resourceType (`"Patient"`). */
  resourceType: "Patient";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /**
   * Optional patient identifier (`Patient.identifier`).
   * @minItems 1
   * @maxItems 1
   */
  identifier?: Identifier[];
  /**
   * Patient name (`Patient.name`).
   * @minItems 1
   * @maxItems 1
   */
  name: HumanName[];
  /** Administrative gender (`Patient.gender`, `http://hl7.org/fhir/administrative-gender`). */
  gender: AdministrativeGender;
  /** Patient date of birth (`Patient.birthDate`). */
  birthDate: FhirDate;
}

/**
 * Closed `Organization` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-organization`).
 */
export interface Shc2IpsOrganization {
  /** Fixed FHIR resourceType (`"Organization"`). */
  resourceType: "Organization";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /**
   * Organization display name (`Organization.name`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "Mass General Brigham Primary Care"
   */
  name: string;
  /**
   * Optional organization address carrying `country` (`Organization.address`).
   * @minItems 1
   * @maxItems 1
   */
  address?: Address[];
}

/**
 * Closed `AllergyIntolerance` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-allergy-intolerance`).
 */
export interface Shc2IpsAllergyIntolerance {
  /** Fixed FHIR resourceType (`"AllergyIntolerance"`). */
  resourceType: "AllergyIntolerance";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Optional clinical status (defaults to `active` on encode/decode per FHIR R4 `ait-1`). */
  clinicalStatus?: AllergyClinicalStatusCC;
  /** Optional verification status (excludes `entered-in-error`). */
  verificationStatus?: AllergyVerificationStatusCC;
  /** Optional underlying mechanism (`allergy` or `intolerance`). */
  type?: AllergyType;
  /**
   * Optional substance category (`AllergyIntolerance.category`).
   * @minItems 1
   * @maxItems 1
   */
  category?: AllergyCategory[];
  /** Optional criticality estimate. */
  criticality?: AllergyCriticality;
  /** Allergen, substance, or intolerance concept (`AllergyIntolerance.code`). */
  code: CodeableConcept;
  /** Reference to the Bundle `Patient`. */
  patient: Reference;
  /** Optional onset date or dateTime (`AllergyIntolerance.onsetDateTime`). */
  onsetDateTime?: FhirDate;
  /**
   * Optional clinical note (`AllergyIntolerance.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
  /**
   * Optional adverse reaction event (`AllergyIntolerance.reaction`).
   * @minItems 1
   * @maxItems 1
   */
  reaction?: AllergyReaction[];
}

/**
 * Closed `Condition` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-condition`).
 *
 * Cross-field rule (`con-4`): If `abatementDateTime` is present, `clinicalStatus` MUST be
 * `inactive`, `remission`, or `resolved`.
 */
export interface Shc2IpsCondition {
  /** Fixed FHIR resourceType (`"Condition"`). */
  resourceType: "Condition";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Optional clinical status (`Condition.clinicalStatus`). */
  clinicalStatus?: ConditionClinicalStatusCC;
  /** Optional verification status (`Condition.verificationStatus`, excludes `entered-in-error`). */
  verificationStatus?: ConditionVerificationStatusCC;
  /**
   * Fixed IPS problem-list-item category (`Condition.category`).
   * @minItems 1
   * @maxItems 1
   */
  category: ConditionCategoryCC[];
  /** Optional condition severity (`Condition.severity`). */
  severity?: CodeableConcept;
  /** Condition concept (`Condition.code`), e.g. SNOMED CT and/or ICD-10-CM. */
  code: CodeableConcept;
  /** Reference to the Bundle `Patient`. */
  subject: Reference;
  /** Optional onset date or dateTime (`Condition.onsetDateTime`). */
  onsetDateTime?: FhirDate;
  /** Optional abatement/resolution date or dateTime (`Condition.abatementDateTime`). */
  abatementDateTime?: FhirDate;
  /** Optional date first recorded (`Condition.recordedDate`). */
  recordedDate?: FhirDate;
  /**
   * Optional clinical note (`Condition.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
}

/**
 * Closed `Medication` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-medication`),
 * carried as a top-level Bundle entry referenced via `medicationReference` (zero `contained` resources).
 */
export interface Shc2IpsMedication {
  /** Fixed FHIR resourceType (`"Medication"`). */
  resourceType: "Medication";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Medication product or substance concept (`Medication.code`). */
  code: CodeableConcept;
  /** Optional pharmaceutical dose form (`Medication.form`), e.g. EDQM Standard Terms. */
  form?: CodeableConcept;
}

/**
 * Closed `MedicationStatement` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-medication-statement`).
 *
 * Cross-field rules:
 * - Exactly one of `medicationCodeableConcept` or `medicationReference` MUST be present.
 * - Exactly one of `effectiveDateTime`, `effectivePeriod`, or `_effectiveDateTime` (`data-absent-reason: unknown`) MUST be present.
 */
export interface Shc2IpsMedicationStatement {
  /** Fixed FHIR resourceType (`"MedicationStatement"`). */
  resourceType: "MedicationStatement";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** MedicationStatement status (excludes `entered-in-error`). */
  status: MedicationStatementStatus;
  /** Inline medication concept (mutually exclusive with `medicationReference`). */
  medicationCodeableConcept?: CodeableConcept;
  /** Reference to a top-level `Shc2IpsMedication` Bundle entry (mutually exclusive with `medicationCodeableConcept`). */
  medicationReference?: Reference;
  /** Reference to the Bundle `Patient`. */
  subject: Reference;
  /** Point-in-time effective date/dateTime. Mutually exclusive with `effectivePeriod` and `_effectiveDateTime`. */
  effectiveDateTime?: FhirDate;
  /** Unknown effective date (`data-absent-reason: unknown`). Mutually exclusive with `effectiveDateTime` and `effectivePeriod`. */
  _effectiveDateTime?: DataAbsentReasonUnknown;
  /** Effective therapy period. Mutually exclusive with `effectiveDateTime` and `_effectiveDateTime`. */
  effectivePeriod?: Period;
  /**
   * Optional clinical note (`MedicationStatement.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
  /**
   * Optional dosing instruction (`MedicationStatement.dosage`).
   * @minItems 1
   * @maxItems 1
   */
  dosage?: Dosage[];
}

/**
 * Closed `MedicationRequest` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-medication-request`).
 *
 * Cross-field rule:
 * - Exactly one of `medicationCodeableConcept` or `medicationReference` MUST be present.
 */
export interface Shc2IpsMedicationRequest {
  /** Fixed FHIR resourceType (`"MedicationRequest"`). */
  resourceType: "MedicationRequest";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** MedicationRequest status (excludes `entered-in-error`, `cancelled`, `draft`). */
  status: MedicationRequestStatus;
  /** MedicationRequest intent (`order`, `plan`, or `instance-order`). */
  intent: MedicationRequestIntent;
  /** Inline medication concept (mutually exclusive with `medicationReference`). */
  medicationCodeableConcept?: CodeableConcept;
  /** Reference to a top-level `Shc2IpsMedication` Bundle entry (mutually exclusive with `medicationCodeableConcept`). */
  medicationReference?: Reference;
  /** Reference to the Bundle `Patient`. */
  subject: Reference;
  /** Optional prescription/order date (`MedicationRequest.authoredOn`). */
  authoredOn?: FhirDate;
  /**
   * Optional clinical note (`MedicationRequest.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
  /**
   * Optional dosing instruction (`MedicationRequest.dosageInstruction`).
   * @minItems 1
   * @maxItems 1
   */
  dosageInstruction?: Dosage[];
}

/**
 * Closed `Immunization` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-immunization`).
 */
export interface Shc2IpsImmunization {
  /** Fixed FHIR resourceType (`"Immunization"`). */
  resourceType: "Immunization";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Immunization status (`completed` or `not-done`, excludes `entered-in-error`). */
  status: ImmunizationStatus;
  /** Vaccine administered (`Immunization.vaccineCode`), e.g. CVX, SNOMED CT, or WHO ATC. */
  vaccineCode: CodeableConcept;
  /** Reference to the Bundle `Patient`. */
  patient: Reference;
  /** Administration date or dateTime (`Immunization.occurrenceDateTime`). */
  occurrenceDateTime: FhirDate;
  /**
   * Optional vaccine lot number (`Immunization.lotNumber`), `1..=64` UTF-8 bytes.
   * @maxLength 64
   * @example "PF8821A"
   */
  lotNumber?: string;
  /**
   * Optional clinical note (`Immunization.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
}

/**
 * Closed `Procedure` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-procedure`).
 *
 * Cross-field rule:
 * - Exactly one of `performedDateTime` or `_performedDateTime` (`data-absent-reason: unknown`) MUST be present.
 */
export interface Shc2IpsProcedure {
  /** Fixed FHIR resourceType (`"Procedure"`). */
  resourceType: "Procedure";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Procedure status (excludes `entered-in-error`). */
  status: ProcedureStatus;
  /** Procedure concept (`Procedure.code`), e.g. SNOMED CT or HCPCS. */
  code: CodeableConcept;
  /** Reference to the Bundle `Patient`. */
  subject: Reference;
  /** Date or dateTime the procedure was performed (`Procedure.performedDateTime`). Mutually exclusive with `_performedDateTime`. */
  performedDateTime?: FhirDate;
  /** Unknown performed date (`data-absent-reason: unknown`). Mutually exclusive with `performedDateTime`. */
  _performedDateTime?: DataAbsentReasonUnknown;
  /**
   * Optional clinical note (`Procedure.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
}

/**
 * Closed `Observation` covering Lab/Pathology (`shc2-ips-observation-lab`), Radiology
 * (`shc2-ips-observation-radiology`), Vital Signs (`shc2-ips-observation-vital-sign`),
 * Social History (`shc2-ips-observation-tobacco-use` / `shc2-ips-observation-alcohol-use`),
 * and Pregnancy (`shc2-ips-observation-pregnancy-status` / `edd` / `outcome`).
 *
 * Cross-field rules:
 * - At most one `value[x]` (`valueQuantity`, `valueCodeableConcept`, `valueString`, `valueDateTime`) may be set.
 * - Lab/Radiology require `performer` (`data-absent-reason: unknown` or author/custodian `Organization`),
 *   require a value or `component` (`ips-2`), and Radiology requires day precision `YYYY-MM-DD` (`ips-1`).
 * - Vital signs, social history, and pregnancy require `status: "final"` and forbid `performer` and `referenceRange`.
 * - `hasMember` is permitted only on Pregnancy Status (`LOINC#82810-3`) referencing a Pregnancy EDD Observation.
 */
export interface Shc2IpsObservation {
  /** Fixed FHIR resourceType (`"Observation"`). */
  resourceType: "Observation";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Observation status (`final` for vitals/social/pregnancy; `final|preliminary|amended|corrected` for lab/radiology). */
  status: ResultObservationStatus;
  /**
   * Observation category (`laboratory`, `imaging`, `vital-signs`, `social-history`, or optional `exam` for pregnancy).
   * @minItems 1
   * @maxItems 1
   */
  category?: CodeableConcept[];
  /** Observation code (`Observation.code`), e.g. LOINC or SNOMED CT. */
  code: CodeableConcept;
  /** Reference to the Bundle `Patient`. */
  subject: Reference;
  /** Clinical effective date or dateTime (`Observation.effectiveDateTime`). */
  effectiveDateTime: FhirDate;
  /**
   * Required on Lab/Radiology observations (`data-absent-reason: unknown` or reference to author/custodian `Organization`).
   * Forbidden on vital signs, social history, and pregnancy observations.
   * @minItems 1
   * @maxItems 1
   */
  performer?: (Reference | DataAbsentReasonUnknown)[];
  /** Optional numeric measurement with UCUM unit (`Observation.valueQuantity`). */
  valueQuantity?: Quantity;
  /** Optional coded result value (`Observation.valueCodeableConcept`). */
  valueCodeableConcept?: CodeableConcept;
  /**
   * Optional free-text result value (`Observation.valueString`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  valueString?: string;
  /** Optional date/dateTime result value (`Observation.valueDateTime`, Pregnancy EDD only). */
  valueDateTime?: FhirDate;
  /**
   * Optional clinical interpretation (`Observation.interpretation`).
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: CodeableConcept[];
  /**
   * Optional clinical note (`Observation.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
  /**
   * Optional reference range (`Observation.referenceRange`, Lab/Radiology only).
   * @minItems 1
   * @maxItems 1
   */
  referenceRange?: ObservationReferenceRange[];
  /**
   * Optional link from Pregnancy Status (`82810-3`) to Pregnancy EDD (`11778-8`/`11779-6`/`11780-4`).
   * @minItems 1
   * @maxItems 1
   */
  hasMember?: Reference[];
  /**
   * Optional structured observation components (`Observation.component`, Lab/Radiology and Vital Signs only).
   * @minItems 1
   * @maxItems 8
   */
  component?: ObservationComponent[];
}

/**
 * Closed `Device` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-device`),
 * carried as a top-level Bundle entry referenced by `DeviceUseStatement.device`.
 */
export interface Shc2IpsDevice {
  /** Fixed FHIR resourceType (`"Device"`). */
  resourceType: "Device";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Device type concept (`Device.type`), e.g. SNOMED CT. */
  type: CodeableConcept;
  /** Reference to the Bundle `Patient`. */
  patient: Reference;
}

/**
 * Closed `DeviceUseStatement` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-device-use-statement`).
 *
 * Cross-field rule:
 * - Exactly one of `timingDateTime`, `timingPeriod`, or `_timingDateTime` (`data-absent-reason: unknown`) MUST be present.
 */
export interface Shc2IpsDeviceUseStatement {
  /** Fixed FHIR resourceType (`"DeviceUseStatement"`). */
  resourceType: "DeviceUseStatement";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Device use status (excludes `entered-in-error`). */
  status: DeviceUseStatus;
  /** Reference to the Bundle `Patient`. */
  subject: Reference;
  /** Point-in-time timing date/dateTime. Mutually exclusive with `timingPeriod` and `_timingDateTime`. */
  timingDateTime?: FhirDate;
  /** Unknown timing date (`data-absent-reason: unknown`). Mutually exclusive with `timingDateTime` and `timingPeriod`. */
  _timingDateTime?: DataAbsentReasonUnknown;
  /** Device use period. Mutually exclusive with `timingDateTime` and `_timingDateTime`. */
  timingPeriod?: Period;
  /** Reference to the top-level `Shc2IpsDevice` Bundle entry. */
  device: Reference;
  /**
   * Optional clinical note (`DeviceUseStatement.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
}

/**
 * Closed FHIR R4 `Consent.policy` entry carrying a policy URI (`Shc2IpsConsent`).
 */
export interface ConsentPolicy {
  /**
   * Policy document or statutory URI (`Consent.policy[0].uri`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "https://eur-lex.europa.eu/eli/reg/2016/679/oj"
   */
  uri: string;
}

/**
 * Closed FHIR R4 `Consent.provision` entry carrying optional `type` (`permit` or `deny`), optional `action[]`,
 * optional `purpose[]`, and optional `code[]` (`Shc2IpsConsent`).
 *
 * Cross-field rule (`shc2-ips-consent-provision-nonempty`):
 * - At least one of `type`, `action`, `purpose`, or `code` MUST be present.
 */
export interface ConsentProvision {
  /** Optional provision decision (`permit` or `deny`). */
  type?: ConsentProvisionType;
  /**
   * Optional permitted or denied actions (`Consent.provision.action`), `1..=8` concepts.
   * @minItems 1
   * @maxItems 8
   */
  action?: CodeableConcept[];
  /**
   * Optional purposes of use (`Consent.provision.purpose`), `1..=24` codings (e.g., `v3-ActReason`).
   * @minItems 1
   * @maxItems 24
   */
  purpose?: Coding[];
  /**
   * Optional clinical or directive codes governed by this provision (`Consent.provision.code`, e.g., SNOMED CT `304253006` "Not for resuscitation"), `1..=8` concepts.
   * @minItems 1
   * @maxItems 8
   */
  code?: CodeableConcept[];
}

/**
 * Closed `Consent` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-consent`) for IPS Advance Directives.
 *
 * Cross-field rule (`ppc-1`): At least one of `policy` or `policyRule` MUST be present.
 */
export interface Shc2IpsConsent {
  /** Fixed FHIR resourceType (`"Consent"`). */
  resourceType: "Consent";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Directive status (excludes `entered-in-error`). */
  status: ConsentStatus;
  /** Fixed advance directive scope (`consentscope|adr`). */
  scope: ConsentScopeCC;
  /**
   * Advance directive category/type (`Consent.category`).
   * @minItems 1
   * @maxItems 1
   */
  category: CodeableConcept[];
  /** Reference to the Bundle `Patient`. */
  patient: Reference;
  /** Optional date the directive was executed (`Consent.dateTime`). */
  dateTime?: FhirDate;
  /**
   * Optional policy URI (`Consent.policy`, satisfies FHIR R4 `ppc-1` when `policyRule` is omitted).
   * @minItems 1
   * @maxItems 1
   */
  policy?: ConsentPolicy[];
  /**
   * Optional policy rule (`Consent.policyRule`, satisfies FHIR R4 `ppc-1` when `policy` is omitted;
   * `{ text: "Advance directive on file" }` with no `policy` folds to 0 string bytes).
   */
  policyRule?: CodeableConcept;
  /** Optional consent provision (`Consent.provision`: `permit`/`deny`, `action[]`, `purpose[]`). */
  provision?: ConsentProvision;
}

/**
 * Closed `Flag` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-flag`, fixed `status: "active"`).
 */
export interface Shc2IpsFlag {
  /** Fixed FHIR resourceType (`"Flag"`). */
  resourceType: "Flag";
  /** Optional FHIR resource id. */
  id?: FhirId;
  /** Optional closed FHIR Meta. */
  meta?: Shc2IpsMeta;
  /** Fixed active alert status (`"active"`). */
  status: "active";
  /** Alert concept (`Flag.code`), e.g. SNOMED CT or ICD-10-CM. */
  code: CodeableConcept;
  /** Reference to the Bundle `Patient`. */
  subject: Reference;
  /** Optional alert effective period (`Flag.period`). */
  period?: Period;
}

/* ── Enumerations & ValueSets ── */

/** Patient administrative gender (`http://hl7.org/fhir/administrative-gender`). */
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
 * FHIR R4 Quantity comparator (`http://hl7.org/fhir/quantity-comparator`, complete FHIR R4 required ValueSet).
 * @fhir-required
 */
export type QuantityComparator =
  /** Less than. @code http://hl7.org/fhir/quantity-comparator|< */
  | "<"
  /** Less than or equal to. @code http://hl7.org/fhir/quantity-comparator|<= */
  | "<="
  /** Greater than or equal to. @code http://hl7.org/fhir/quantity-comparator|>= */
  | ">="
  /** Greater than. @code http://hl7.org/fhir/quantity-comparator|> */
  | ">";

/**
 * Mandatory IPS Composition section empty reason (`http://terminology.hl7.org/CodeSystem/list-empty-reason`),
 * bound required to `Shc2IpsEmptyReasonVS` in `shc2-ips-composition`.
 * @profile-fixed
 */
export type SectionEmptyReason =
  /** Nil Known. @code http://terminology.hl7.org/CodeSystem/list-empty-reason|nilknown */
  | "nilknown"
  /** Information Unavailable. @code http://terminology.hl7.org/CodeSystem/list-empty-reason|unavailable */
  | "unavailable"
  /** Not Asked. @code http://terminology.hl7.org/CodeSystem/list-empty-reason|notasked */
  | "notasked"
  /** Closed. @code http://terminology.hl7.org/CodeSystem/list-empty-reason|closed */
  | "closed";

/** Condition clinical status (`http://terminology.hl7.org/CodeSystem/condition-clinical`). */
export type ConditionClinicalStatus =
  /** Active condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|active */
  | "active"
  /** Recurrence of a previously resolved condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|recurrence */
  | "recurrence"
  /** Relapse of a condition previously in remission. @code http://terminology.hl7.org/CodeSystem/condition-clinical|relapse */
  | "relapse"
  /** Inactive condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|inactive */
  | "inactive"
  /** Condition in remission. @code http://terminology.hl7.org/CodeSystem/condition-clinical|remission */
  | "remission"
  /** Resolved condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|resolved */
  | "resolved";

/**
 * Condition verification status (`http://terminology.hl7.org/CodeSystem/condition-ver-status`,
 * bound required to `Shc2IpsConditionVerificationStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type ConditionVerificationStatus =
  /** Unconfirmed diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|unconfirmed */
  | "unconfirmed"
  /** Provisional diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|provisional */
  | "provisional"
  /** Differential diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|differential */
  | "differential"
  /** Confirmed diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|confirmed */
  | "confirmed"
  /** Refuted diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|refuted */
  | "refuted";

/** AllergyIntolerance reaction severity (`http://hl7.org/fhir/reaction-event-severity`). */
export type ReactionSeverity =
  /** Mild reaction. @code http://hl7.org/fhir/reaction-event-severity|mild */
  | "mild"
  /** Moderate reaction. @code http://hl7.org/fhir/reaction-event-severity|moderate */
  | "moderate"
  /** Severe reaction. @code http://hl7.org/fhir/reaction-event-severity|severe */
  | "severe";

/** AllergyIntolerance underlying mechanism (`http://hl7.org/fhir/allergy-intolerance-type`). */
export type AllergyType =
  /** Allergy. @code http://hl7.org/fhir/allergy-intolerance-type|allergy */
  | "allergy"
  /** Intolerance. @code http://hl7.org/fhir/allergy-intolerance-type|intolerance */
  | "intolerance";

/** AllergyIntolerance clinical status (`http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical`). */
export type AllergyClinicalStatus =
  /** Active allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|active */
  | "active"
  /** Inactive allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|inactive */
  | "inactive"
  /** Resolved allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|resolved */
  | "resolved";

/**
 * AllergyIntolerance verification status (`http://terminology.hl7.org/CodeSystem/allergyintolerance-verification`,
 * bound required to `Shc2IpsAllergyVerificationStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type AllergyVerificationStatus =
  /** Unconfirmed allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-verification|unconfirmed */
  | "unconfirmed"
  /** Confirmed allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-verification|confirmed */
  | "confirmed"
  /** Refuted allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-verification|refuted */
  | "refuted";

/** AllergyIntolerance substance category (`http://hl7.org/fhir/allergy-intolerance-category`). */
export type AllergyCategory =
  /** Food allergen. @code http://hl7.org/fhir/allergy-intolerance-category|food */
  | "food"
  /** Medication allergen. @code http://hl7.org/fhir/allergy-intolerance-category|medication */
  | "medication"
  /** Environmental allergen. @code http://hl7.org/fhir/allergy-intolerance-category|environment */
  | "environment"
  /** Biologic allergen. @code http://hl7.org/fhir/allergy-intolerance-category|biologic */
  | "biologic";

/** AllergyIntolerance criticality (`http://hl7.org/fhir/allergy-intolerance-criticality`). */
export type AllergyCriticality =
  /** Low risk of life-threatening reaction. @code http://hl7.org/fhir/allergy-intolerance-criticality|low */
  | "low"
  /** High risk of life-threatening reaction. @code http://hl7.org/fhir/allergy-intolerance-criticality|high */
  | "high"
  /** Unable to assess criticality. @code http://hl7.org/fhir/allergy-intolerance-criticality|unable-to-assess */
  | "unable-to-assess";

/**
 * MedicationStatement status (`http://hl7.org/fhir/CodeSystem/medication-statement-status`,
 * bound required to `Shc2IpsMedicationStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type MedicationStatementStatus =
  /** Currently taking. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|active */
  | "active"
  /** Course completed. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|completed */
  | "completed"
  /** Intended to be taken. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|intended */
  | "intended"
  /** Medication discontinued. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|stopped */
  | "stopped"
  /** Temporarily held. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|on-hold */
  | "on-hold"
  /** Status unknown. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|unknown */
  | "unknown"
  /** Medication not taken. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|not-taken */
  | "not-taken";

/**
 * MedicationRequest status (`http://hl7.org/fhir/CodeSystem/medicationrequest-status`,
 * bound required to `Shc2IpsMedicationRequestStatusVS` excluding `entered-in-error`, `cancelled`, `draft`).
 * @profile-fixed
 */
export type MedicationRequestStatus =
  /** Active order. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|active */
  | "active"
  /** Order on hold. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|on-hold */
  | "on-hold"
  /** Order completed. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|completed */
  | "completed"
  /** Order stopped. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|stopped */
  | "stopped"
  /** Status unknown. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|unknown */
  | "unknown";

/**
 * MedicationRequest intent (`http://hl7.org/fhir/CodeSystem/medicationrequest-intent`,
 * bound required to `Shc2IpsMedicationRequestIntentVS` in `shc2-ips-medication-request`).
 * @profile-fixed
 */
export type MedicationRequestIntent =
  /** Authorization / prescription order. @code http://hl7.org/fhir/CodeSystem/medicationrequest-intent|order */
  | "order"
  /** Intention to ensure something occurs without providing authorization. @code http://hl7.org/fhir/CodeSystem/medicationrequest-intent|plan */
  | "plan"
  /** Order representing a specific instance of medication administration. @code http://hl7.org/fhir/CodeSystem/medicationrequest-intent|instance-order */
  | "instance-order";

/**
 * Immunization status (`http://hl7.org/fhir/event-status`,
 * bound required to `Shc2IpsImmunizationStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type ImmunizationStatus =
  /** Vaccine administered. @code http://hl7.org/fhir/event-status|completed */
  | "completed"
  /** Vaccine not administered. @code http://hl7.org/fhir/event-status|not-done */
  | "not-done";

/**
 * Procedure status (`http://hl7.org/fhir/event-status`,
 * bound required to `Shc2IpsProcedureStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type ProcedureStatus =
  /** Preparation prior to procedure. @code http://hl7.org/fhir/event-status|preparation */
  | "preparation"
  /** Procedure currently in progress. @code http://hl7.org/fhir/event-status|in-progress */
  | "in-progress"
  /** Procedure not performed. @code http://hl7.org/fhir/event-status|not-done */
  | "not-done"
  /** Procedure temporarily suspended. @code http://hl7.org/fhir/event-status|on-hold */
  | "on-hold"
  /** Procedure terminated before completion. @code http://hl7.org/fhir/event-status|stopped */
  | "stopped"
  /** Procedure completed. @code http://hl7.org/fhir/event-status|completed */
  | "completed"
  /** Status unknown. @code http://hl7.org/fhir/event-status|unknown */
  | "unknown";

/**
 * Diagnostic result observation status (`http://hl7.org/fhir/observation-status`, excludes `entered-in-error`).
 * @profile-fixed
 */
export type ResultObservationStatus =
  /** Final verified result. @code http://hl7.org/fhir/observation-status|final */
  | "final"
  /** Preliminary / initial result. @code http://hl7.org/fhir/observation-status|preliminary */
  | "preliminary"
  /** Amended result. @code http://hl7.org/fhir/observation-status|amended */
  | "amended"
  /** Corrected result. @code http://hl7.org/fhir/observation-status|corrected */
  | "corrected";

/**
 * DeviceUseStatement status (`http://hl7.org/fhir/device-statement-status`,
 * bound required to `Shc2IpsDeviceStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type DeviceUseStatus =
  /** Device currently in use / implanted. @code http://hl7.org/fhir/device-statement-status|active */
  | "active"
  /** Device use completed / explanted. @code http://hl7.org/fhir/device-statement-status|completed */
  | "completed"
  /** Intended for future use. @code http://hl7.org/fhir/device-statement-status|intended */
  | "intended"
  /** Device use stopped. @code http://hl7.org/fhir/device-statement-status|stopped */
  | "stopped"
  /** Device use temporarily on hold. @code http://hl7.org/fhir/device-statement-status|on-hold */
  | "on-hold";

/**
 * Consent status (`http://hl7.org/fhir/consent-state-codes`,
 * bound required to `Shc2IpsConsentStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type ConsentStatus =
  /** Draft directive awaiting finalization. @code http://hl7.org/fhir/consent-state-codes|draft */
  | "draft"
  /** Proposed directive not yet active. @code http://hl7.org/fhir/consent-state-codes|proposed */
  | "proposed"
  /** Currently active. @code http://hl7.org/fhir/consent-state-codes|active */
  | "active"
  /** Rejected directive. @code http://hl7.org/fhir/consent-state-codes|rejected */
  | "rejected"
  /** Inactive / superseded directive. @code http://hl7.org/fhir/consent-state-codes|inactive */
  | "inactive";

/**
 * Consent provision type (`http://hl7.org/fhir/consent-provision-type`, complete FHIR R4 required ValueSet).
 * @fhir-required
 */
export type ConsentProvisionType =
  /** Action is permitted. @code http://hl7.org/fhir/consent-provision-type|permit */
  | "permit"
  /** Action is denied. @code http://hl7.org/fhir/consent-provision-type|deny */
  | "deny";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link (`shlink`) payload packed via `shc2_codec_kit::shlink::encode_shlink_pooled`.
 */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes). Leading `"https://"` is elided into a 1-bit wire flag.
   * @maxLength 512
   * @example "https://shl.example.org/m/8f2c9a71b4e04d3c9f1a6b2e"
   */
  url: string;
  /**
   * Exact 43-character unpadded base64url encoding of the 32-byte (256-bit) AES-256-GCM key.
   */
  key: Base64UrlKey;
  /**
   * Optional expiration timestamp in whole UNIX epoch seconds (canonical ULEB128 `u64`).
   * @minimum 0
   * @example 1798761600
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; empty string rejected).
   * @maxLength 16
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable label (`1..=128` UTF-8 bytes; empty string rejected).
   * @maxLength 128
   * @example "Full Cardiology EHR Record"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * FHIR R4 logical resource id (`[A-Za-z0-9\-\.]{1,64}`).
 * @maxLength 64
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 * @example "0"
 */
export type FhirId = string;

/**
 * FHIR `date` or `dateTime` string (`1..=64` UTF-8 bytes, starting with 4 ASCII digits).
 * @maxLength 64
 * @example "2026-04-02"
 * @example "2016-03"
 * @example "2026-04-02T14:30:00Z"
 */
export type FhirDate = string;

/**
 * FHIR R4 `instant` string (`YYYY-MM-DDThh:mm:ss(.sss)?(Z|±hh:mm)`, `1..=64` UTF-8 bytes).
 * @maxLength 64
 * @example "2026-04-02T00:00:00Z"
 */
export type FhirInstant = string;

/**
 * UCUM unit code (`http://unitsofmeasure.org`), `1..=64` UTF-8 bytes.
 * @maxLength 64
 * @example "mg/dL"
 * @example "mm[Hg]"
 */
export type UcumUnit = string;

/**
 * Canonical 43-character unpadded base64url string (`[A-Za-z0-9_-]{43}`) encoding 32 raw key bytes
 * with zero trailing padding bits.
 * @maxLength 43
 * @example "c2VjcmV0LWtleS0zMi1ieXRlcy1mb3Itc2hsLTIwMjY"
 */
export type Base64UrlKey = string;

/**
 * Non-negative integer timestamp in seconds since the Unix epoch (`1970-01-01T00:00:00Z`).
 * @minimum 0
 * @example 1798761600
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Static metadata JSON returned by `ips-full.wasm`'s `shc_info()` export (CODEC-ABI v0.2).
 * Host/ABI metadata type — NOT part of the `IpsFullModel` JSON input model.
 */
export interface CodecInfo {
  /** CODEC-ABI specification version (`"0.2"`). */
  abi: string;
  /** Codec identifier (`"ips-full"`). */
  name: string;
  /** Semantic version of the codec module (`"1.0.0"`). */
  version: string;
  /** Target FHIR version (`"4.0.1"`). */
  fhirVersion: string;
  /** Emitted FHIR `Bundle.type` (`"document"`). */
  bundleType: string;
  /** Whether the codec enforces canonical 1-to-1 wire encoding (`true`). */
  canonical: boolean;
  /** FHIR StructureDefinition profile URLs advertised by the codec. */
  profileHints: string[];
  /** Maximum WebAssembly linear memory pages (64 KiB each) required by the module (`512`). */
  maxMemoryPages: number;
  /** Whether the WASM module exports `shc_encode` (`true`). */
  hasEncode: boolean;
}
