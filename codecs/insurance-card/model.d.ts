/**
 * insurance-card model: closed FHIR R4 card-contents contract for digital health insurance
 * wallet cards and benefit cost-sharing summaries.
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `insurance-card.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/insurance-card/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle`, closed
 *   derivative of CARIN Digital Insurance Card STU1.1 `hl7.fhir.us.insurance-card#1.1.0`:
 *   `C4DIC-Patient`, `C4DIC-Organization`, `C4DIC-Coverage`, plus closed R4 `RelatedPerson`,
 *   `Practitioner`, and `InsurancePlan`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: MSB-first bit-packed enums, 17-bit calendar dates (`1900-01-01..=2155-12-31`),
 *   20-bit 6-digit RxBIN, exact USD dollar/cent encoding (zero floats), `subscriberId == memberId`
 *   1-bit deduplication, `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 4096` uncompressed
 *   bytes), max `4096` wire bytes
 * - Derived artifacts: none (emits only direct structured coverage, payer, member, subscriber,
 *   PCP, and SBC benefit cost-sharing resources; no `codec-derived` tags)
 * - Entry type: `Shc2InsuranceCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2InsuranceCardBundle, "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/insurance-card/profiles/input/fsh/*.fsh`. Contained resources,
 *   `implicitRules`, `language`, `text` narratives, `modifierExtension`, primitive extensions (`_*`),
 *   unauthorized extensions, unknown keys, and dangling references are strictly rejected.
 * - Official C4DIC alignment: Uses ZERO custom extensions. Card notes use C4DIC
 *   `C4DIC-AdditionalCardInformation-extension`, non-monetary/annotated cost strings use C4DIC
 *   `C4DIC-BeneficiaryCostString-extension`, payer contacts and claims address use C4DIC
 *   `Organization.contact[]`, PBM name uses `Coverage.class[rxbin].name`, non-self policy
 *   subscriber uses `RelatedPerson` referenced by `Coverage.subscriber`, and PCP uses
 *   `Practitioner` referenced by `Patient.generalPractitioner`.
 * - Dates & instants: `Patient.birthDate`, `Coverage.period.start`, and `Coverage.period.end` are
 *   ISO calendar dates `YYYY-MM-DD` in `1900-01-01..=2155-12-31` with `end >= start`.
 *   `meta.lastUpdated` (required on `Patient`, `Organization`, `Coverage` by C4DIC 1.1.0, identical
 *   across all 3 resources) and optional `Bundle.timestamp` are FHIR R4 `instant` strings.
 * - Numeric grammar: Monetary values (`Money.value` and USD `Quantity.value`) are non-negative exact
 *   JSON decimals with at most 2 fractional digits (`0..=100000` for copays, `0..=1000000` for
 *   plan-limit/amount values). Coinsurance percentages are exact JSON integers `0..=100`.
 * - Text encoding: Every string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`). Duplicate JSON object keys are rejected.
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `insurance-card`.
 *
 * Strictly requires `bundle` (`Shc2InsuranceCardBundle`) and accepts an optional embedded SMART
 * Health Link (`shlink`). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, link-only
 * `{ "shlink": ... }`, and unknown keys are rejected.
 */
export interface Shc2InsuranceCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle`.
   */
  bundle: Shc2InsuranceCardBundle;
  /**
   * Optional embedded SMART Health Link pointing to the full Summary of Benefits and Coverage
   * (SBC) document, formulary PDF, or live eligibility endpoint.
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-insurance-card-bundle`).
 *
 * Entry cardinalities enforced by `insurance-card.wasm` and `Shc2InsuranceCardBundle`:
 * - `Patient` (`Shc2InsuranceCardPatient` / `C4DIC-Patient`): exactly `1`
 * - `Organization` (`Shc2InsuranceCardOrganization` / `C4DIC-Organization`): exactly `1`
 * - `Coverage` (`Shc2InsuranceCardCoverage` / `C4DIC-Coverage`): exactly `1`
 * - `RelatedPerson` (`Shc2InsuranceCardSubscriber`, non-self policy subscriber): `0..1`
 * - `Practitioner` (`Shc2InsuranceCardPcp`, Primary Care Provider): `0..1`
 * - `InsurancePlan` (`Shc2InsuranceCardPlan`, SBC cost-sharing summary): `0..1`
 *   (present if and only if `Coverage.costToBeneficiary` is present)
 */
export interface Shc2InsuranceCardBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden on Bundle). */
  meta?: Shc2InsuranceCardBundleMeta;
  /** Optional FHIR R4 `Bundle.identifier`. */
  identifier?: Shc2InsuranceCardIdentifier;
  /** Always `"collection"`. */
  type: "collection";
  /** Optional FHIR R4 `Bundle.timestamp` (`instant`). */
  timestamp?: FhirInstant;
  /**
   * Closed list of Bundle entries (`3..=6`).
   * @minItems 3
   * @maxItems 6
   */
  entry: Shc2InsuranceCardBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2InsuranceCardBundleEntry {
  /**
   * Unique entry URI within the Bundle (`resource:N`, `urn:uuid:...`, or `https://...`).
   * @minLength 1
   * @maxLength 512
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 6 `shc2-insurance-card-*` profiles. */
  resource: Shc2InsuranceCardResource;
}

/** Discriminated union of the 6 closed FHIR R4 resource profiles permitted in `Shc2InsuranceCardBundle`. */
export type Shc2InsuranceCardResource =
  | Shc2InsuranceCardPatient
  | Shc2InsuranceCardOrganization
  | Shc2InsuranceCardCoverage
  | Shc2InsuranceCardSubscriber
  | Shc2InsuranceCardPcp
  | Shc2InsuranceCardPlan;

/* ── 1. Patient (`C4DIC-Patient` derivative) ── */

/**
 * Closed derivative of `http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient`
 * (`https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-patient`).
 */
export interface Shc2InsuranceCardPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Required C4DIC metadata (`lastUpdated` + `profile` containing `C4DIC-Patient`). */
  meta: Shc2InsuranceCardC4dicMeta;
  /**
   * Single Member Number identifier (`v2-0203#MB`); value MUST match `Coverage.identifier[0].value`.
   * @minItems 1
   * @maxItems 1
   */
  identifier: [Shc2InsuranceCardMemberIdentifier];
  /**
   * Single structured `HumanName` (`family` + `1..=4` `given` names).
   * @minItems 1
   * @maxItems 1
   */
  name: [Shc2InsuranceCardPatientName];
  /** Optional administrative gender. */
  gender?: AdministrativeGender;
  /** Member date of birth (`YYYY-MM-DD`, `1900-01-01..=2155-12-31`). */
  birthDate: IsoDate;
  /**
   * Optional single reference to the assigned Primary Care Provider (`Practitioner` entry).
   * @minItems 1
   * @maxItems 1
   */
  generalPractitioner?: [Shc2InsuranceCardReference];
}

/** Closed `HumanName` for `Shc2InsuranceCardPatient`. */
export interface Shc2InsuranceCardPatientName {
  /**
   * Family (last) name.
   * @minLength 1
   * @maxLength 64
   */
  family: string;
  /**
   * Ordered given (first and optional middle) names (`1..=4`).
   * @minItems 1
   * @maxItems 4
   */
  given: string[];
}

/** Closed `Patient.identifier` (`v2-0203#MB`). */
export interface Shc2InsuranceCardMemberIdentifier {
  /** Fixed `v2-0203#MB` (*Member Number*) `CodeableConcept`. */
  type: Shc2InsuranceCardCodeableConcept;
  /**
   * Optional member ID namespace URI (when present, MUST match `Coverage.identifier[0].system`).
   * @minLength 1
   * @maxLength 160
   */
  system?: string;
  /**
   * Member ID printed on the insurance card.
   * @minLength 1
   * @maxLength 48
   */
  value: string;
}

/* ── 2. Organization (`C4DIC-Organization` derivative) ── */

/**
 * Closed derivative of `http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization`
 * (`https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-organization`).
 */
export interface Shc2InsuranceCardOrganization {
  /** Always `"Organization"`. */
  resourceType: "Organization";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Required C4DIC metadata (`lastUpdated` + `profile` containing `C4DIC-Organization`). */
  meta: Shc2InsuranceCardC4dicMeta;
  /**
   * Optional single Payer ID identifier (`C4DICIdentifierType#payerid`, e.g., EDI / NAIC Payer ID).
   * @minItems 1
   * @maxItems 1
   */
  identifier?: [Shc2InsuranceCardPayerIdentifier];
  /** Always `true`. */
  active: true;
  /**
   * Fixed `organization-type#pay` (*Payer*) classification.
   * @minItems 1
   * @maxItems 1
   */
  type: [Shc2InsuranceCardCodeableConcept];
  /**
   * Payer / insurer display name.
   * @minLength 1
   * @maxLength 80
   */
  name: string;
  /**
   * Optional role-tagged C4DIC payer contacts and claims billing address (`1..=6` unique purposes:
   * `PATINF`, `provider`, `pharma`, `behavioral-health`, `virtual`, `PAYOR`).
   * @minItems 1
   * @maxItems 6
   */
  contact?: Shc2InsuranceCardOrgContact[];
}

/** Closed `Organization.identifier[payerid]`. */
export interface Shc2InsuranceCardPayerIdentifier {
  /** Fixed `C4DICIdentifierType#payerid` `CodeableConcept`. */
  type: Shc2InsuranceCardCodeableConcept;
  /**
   * Electronic claims Payer ID / NAIC code.
   * @minLength 1
   * @maxLength 32
   */
  value: string;
}

/** Closed `Organization.contact` item (`C4DIC-Organization`). */
export interface Shc2InsuranceCardOrgContact {
  /**
   * Contact purpose (`contactentity-type#PATINF|PAYOR`, `C4DICExtendedContactTypeCS#provider|pharma|virtual`,
   * or `shc2-insurance-contact-purpose#behavioral-health`).
   */
  purpose: Shc2InsuranceCardCodeableConcept;
  /**
   * Contact phone and/or website URL (`1..=2` for `PATINF`, `1` phone for `provider`/`pharma`/`virtual`/`behavioral-health`, omitted for `PAYOR`).
   * @minItems 1
   * @maxItems 2
   */
  telecom?: Shc2InsuranceCardContactPoint[];
  /** Claims billing postal address (only for `PAYOR`). */
  address?: Shc2InsuranceCardBillingAddress;
}

/** Closed `ContactPoint` for payer telecoms (`phone` or `url`). */
export interface Shc2InsuranceCardContactPoint {
  /**
   * ContactPoint system (`"phone"` or `"url"`).
   * @profile-fixed
   */
  system: "phone" | "url";
  /**
   * Phone number (`1..=32` UTF-8 bytes) or HTTPS URL (`1..=160` UTF-8 bytes).
   * @minLength 1
   * @maxLength 160
   */
  value: string;
  /** Optional ContactPoint use (`"work"`). */
  use?: "work";
}

/** Closed billing `Address` for `Organization.contact[PAYOR].address`. */
export interface Shc2InsuranceCardBillingAddress {
  /**
   * Address use (`"billing"` or `"work"`).
   * @profile-fixed
   */
  use?: "billing" | "work";
  /**
   * Address type (`"postal"`, `"physical"`, or `"both"`).
   * @profile-fixed
   */
  type?: "postal" | "physical" | "both";
  /**
   * Single-line claims mailing address.
   * @minLength 1
   * @maxLength 160
   */
  text: string;
}

/* ── 3. Coverage (`C4DIC-Coverage` derivative) ── */

/**
 * Closed derivative of `http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage`
 * (`https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-coverage`).
 */
export interface Shc2InsuranceCardCoverage {
  /** Always `"Coverage"`. */
  resourceType: "Coverage";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Required C4DIC metadata (`lastUpdated` + `profile` containing `C4DIC-Coverage`). */
  meta: Shc2InsuranceCardC4dicMeta;
  /**
   * Optional single official C4DIC `C4DIC-AdditionalCardInformation-extension` carrying a concise card note.
   * @minItems 1
   * @maxItems 1
   */
  extension?: [C4dicAdditionalCardInfoExt];
  /**
   * Required single `C4DIC-Coverage` `identifier:memberid` slice (`v2-0203#MB`, `system`, `value`, `assigner`).
   * @minItems 1
   * @maxItems 1
   */
  identifier: [Shc2InsuranceCardCoverageIdentifier];
  /** Coverage status (`"active"`, `"cancelled"`, or `"draft"`; `"entered-in-error"` forbidden). */
  status: CoverageStatus;
  /**
   * Plan type `CodeableConcept` (built-in `v3-ActCode` + `shc2-insurance-plan-type` coding or custom `CodeableConcept` escape).
   */
  type: Shc2InsuranceCardCodeableConcept;
  /**
   * Reference to the policy subscriber (`RelatedPerson` entry when distinct subscriber name is present,
   * otherwise `Patient` entry).
   */
  subscriber: Shc2InsuranceCardReference;
  /**
   * Policy subscriber ID (may equal `memberId`; deduplicated to 1 bit on wire when equal).
   * @minLength 1
   * @maxLength 48
   */
  subscriberId: string;
  /** Reference to the covered beneficiary (`Patient` entry). */
  beneficiary: Shc2InsuranceCardReference;
  /**
   * Relationship of the beneficiary to the subscriber (required FHIR R4 `subscriber-relationship` binding).
   */
  relationship: Shc2InsuranceCardRelationshipCC;
  /** Coverage effective period (`start` required, optional `end >= start`). */
  period: Shc2InsuranceCardPeriod;
  /**
   * Single reference to the payer `Organization` entry.
   * @minItems 1
   * @maxItems 1
   */
  payor: [Shc2InsuranceCardReference];
  /**
   * Closed C4DIC `Coverage.class` slices (`group` and `plan` required; optional pharmacy set
   * `rxbin` + `rxpcn` + optional `rxgroup` + optional `rxid`, with optional PBM name on `rxbin.name`).
   * @minItems 2
   * @maxItems 6
   */
  class: Shc2InsuranceCardCoverageClass[];
  /**
   * Optional C4DIC `costToBeneficiary` summary (`1..=16` entries, paired with `InsurancePlan`).
   * @minItems 1
   * @maxItems 16
   */
  costToBeneficiary?: Shc2InsuranceCardCostToBeneficiary[];
}

/** Official C4DIC `C4DIC-AdditionalCardInformation-extension` (`valueAnnotation.text`). */
export interface C4dicAdditionalCardInfoExt {
  /** Fixed C4DIC extension URL. */
  url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension";
  /** Annotation carrying card note text (`1..=200` UTF-8 bytes). */
  valueAnnotation: {
    /**
     * Card note text.
     * @minLength 1
     * @maxLength 200
     */
    text: string;
  };
}

/** Closed `Coverage.identifier[memberid]` required by `C4DIC-Coverage`. */
export interface Shc2InsuranceCardCoverageIdentifier {
  /** Fixed `v2-0203#MB` (*Member Number*) `CodeableConcept`. */
  type: Shc2InsuranceCardCodeableConcept;
  /**
   * Member ID namespace URI (default `"https://lab.smarthealth.cards/sid/member-id"` costs 0 extra wire bytes).
   * @minLength 1
   * @maxLength 160
   */
  system: string;
  /**
   * Member ID value.
   * @minLength 1
   * @maxLength 48
   */
  value: string;
  /** Reference to the assigning payer `Organization` entry. */
  assigner: Shc2InsuranceCardReference;
}

/** Closed `Coverage.relationship` `CodeableConcept` bound to FHIR R4 `subscriber-relationship`. */
export interface Shc2InsuranceCardRelationshipCC {
  /**
   * Single coding from `http://terminology.hl7.org/CodeSystem/subscriber-relationship`.
   * @minItems 1
   * @maxItems 1
   */
  coding: [
    {
      /** Always `"http://terminology.hl7.org/CodeSystem/subscriber-relationship"`. */
      system: "http://terminology.hl7.org/CodeSystem/subscriber-relationship";
      /** Subscriber relationship code. */
      code: SubscriberRelationship;
      /** Optional display name. */
      display?: string;
    },
  ];
  /** Optional text. */
  text?: string;
}

/** Closed C4DIC `Coverage.class` slice (`group`, `plan`, `rxbin`, `rxpcn`, `rxgroup`, or `rxid`). */
export interface Shc2InsuranceCardCoverageClass {
  /** Coverage class type (`http://terminology.hl7.org/CodeSystem/coverage-class`). */
  type: Shc2InsuranceCardCodeableConcept;
  /**
   * Class value (group number, plan name, 6-digit RxBIN, RxPCN, RxGroup, or RxID).
   * @minLength 1
   * @maxLength 96
   */
  value: string;
  /**
   * Optional human-readable class name: employer/group name on `group`, or PBM name on `rxbin`.
   * @minLength 1
   * @maxLength 80
   */
  name?: string;
}

/** Closed C4DIC `Coverage.costToBeneficiary` entry. */
export interface Shc2InsuranceCardCostToBeneficiary {
  /** Benefit type (`C4DICCopayTypeVS` + `shc2-insurance-benefit-type`, or custom `CodeableConcept`). */
  type: Shc2InsuranceCardCodeableConcept;
  /**
   * C4DIC `valueMoney`: EITHER exact `{ value, currency: "USD" }` OR official
   * `C4DIC-BeneficiaryCostString-extension` (satisfies `ValueMoney-details-or-extension`).
   */
  valueMoney: Shc2InsuranceCardUsdMoney | Shc2InsuranceCardCostStringMoney;
}

/** Official C4DIC `C4DIC-BeneficiaryCostString-extension` wrapper on `Coverage.costToBeneficiary.valueMoney`. */
export interface Shc2InsuranceCardCostStringMoney {
  /**
   * Single `C4DIC-BeneficiaryCostString-extension`.
   * @minItems 1
   * @maxItems 1
   */
  extension: [
    {
      /** Fixed C4DIC extension URL. */
      url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension";
      /**
       * Canonical human-readable cost-sharing display string (e.g., `"20% after deductible"`,
       * `"$250 copay; Waived if admitted"`, `"$0 (No charge)"`).
       * @minLength 1
       * @maxLength 192
       */
      valueString: string;
    },
  ];
}

/* ── 4. RelatedPerson (Optional non-self Policy Subscriber) ── */

/**
 * Closed `RelatedPerson` profile (`https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-subscriber`)
 * carrying a non-self policy subscriber's display name.
 */
export interface Shc2InsuranceCardSubscriber {
  /** Always `"RelatedPerson"`. */
  resourceType: "RelatedPerson";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed profile metadata. */
  meta?: Shc2InsuranceCardBaseMeta;
  /** Reference to the covered beneficiary `Patient` entry. */
  patient: Shc2InsuranceCardReference;
  /**
   * Single `HumanName` carrying `text` (subscriber's full name).
   * @minItems 1
   * @maxItems 1
   */
  name: [Shc2InsuranceCardTextName];
}

/* ── 5. Practitioner (Optional Primary Care Provider / PCP) ── */

/**
 * Closed `Practitioner` profile (`https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-pcp`)
 * carrying the member's assigned Primary Care Provider (PCP) name and/or phone number.
 */
export interface Shc2InsuranceCardPcp {
  /** Always `"Practitioner"`. */
  resourceType: "Practitioner";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed profile metadata. */
  meta?: Shc2InsuranceCardBaseMeta;
  /**
   * Optional single `HumanName` carrying `text` (PCP name).
   * @minItems 1
   * @maxItems 1
   */
  name?: [Shc2InsuranceCardTextName];
  /**
   * Optional single work phone `ContactPoint`.
   * @minItems 1
   * @maxItems 1
   */
  telecom?: [Shc2InsuranceCardPhonePoint];
}

/** Closed `HumanName` carrying only `text`. */
export interface Shc2InsuranceCardTextName {
  /**
   * Display name text.
   * @minLength 1
   * @maxLength 80
   */
  text: string;
}

/** Closed phone `ContactPoint` for `Shc2InsuranceCardPcp`. */
export interface Shc2InsuranceCardPhonePoint {
  /** Always `"phone"`. */
  system: "phone";
  /**
   * Phone number.
   * @minLength 1
   * @maxLength 32
   */
  value: string;
  /** Optional use (`"work"`). */
  use?: "work";
}

/* ── 6. InsurancePlan (Optional SBC Cost-Sharing Summary) ── */

/**
 * Closed `InsurancePlan` profile (`https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-plan`)
 * carrying structured SBC annual plan limits (`generalCost`) and medical/pharmacy/other cost-sharing
 * tiers (`specificCost`). Present if and only if `Coverage.costToBeneficiary` is present.
 */
export interface Shc2InsuranceCardPlan {
  /** Always `"InsurancePlan"`. */
  resourceType: "InsurancePlan";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed profile metadata. */
  meta?: Shc2InsuranceCardBaseMeta;
  /** Publication status derived from `Coverage.status` (`active -> active`, `draft -> draft`, `cancelled -> retired`). */
  status: InsurancePlanStatus;
  /**
   * Single plan type `CodeableConcept` matching `Coverage.type`.
   * @minItems 1
   * @maxItems 1
   */
  type: [Shc2InsuranceCardCodeableConcept];
  /**
   * Plan name matching `Coverage.class[plan].value`.
   * @minLength 1
   * @maxLength 96
   */
  name: string;
  /** Effective period matching `Coverage.period`. */
  period: Shc2InsuranceCardPeriod;
  /** Reference to the payer `Organization` entry. */
  ownedBy: Shc2InsuranceCardReference;
  /**
   * Single structured plan cost schedule.
   * @minItems 1
   * @maxItems 1
   */
  plan: [Shc2InsuranceCardPlanDetail];
}

/** Single structured plan entry inside `InsurancePlan.plan[]`. */
export interface Shc2InsuranceCardPlanDetail {
  /**
   * Single identifier carrying `value = groupNumber`.
   * @minItems 1
   * @maxItems 1
   */
  identifier: [Shc2InsuranceCardGroupIdentifier];
  /** Plan type `CodeableConcept` matching `Coverage.type`. */
  type: Shc2InsuranceCardCodeableConcept;
  /**
   * Optional annual deductible and out-of-pocket maximum limits (`deductible-ind`, `deductible-fam`,
   * `oop-max-ind`, `oop-max-fam`).
   * @minItems 1
   * @maxItems 16
   */
  generalCost?: Shc2InsuranceCardGeneralCost[];
  /**
   * Optional categorized medical, pharmacy, and custom benefit cost-sharing tiers (`1..=3` categories).
   * @minItems 1
   * @maxItems 3
   */
  specificCost?: Shc2InsuranceCardSpecificCost[];
}

/** Closed group identifier inside `InsurancePlan.plan[].identifier[]`. */
export interface Shc2InsuranceCardGroupIdentifier {
  /**
   * Group number matching `Coverage.class[group].value`.
   * @minLength 1
   * @maxLength 48
   */
  value: string;
}

/** Annual plan limit entry in `InsurancePlan.plan[].generalCost[]`. */
export interface Shc2InsuranceCardGeneralCost {
  /** Plan limit benefit type (`C4DICExtendedCopayTypeCS` + `shc2-insurance-benefit-type`). */
  type: Shc2InsuranceCardCodeableConcept;
  /** Exact USD `Money` limit (`0..=1000000`, at most 2 fractional digits). */
  cost: Shc2InsuranceCardUsdMoney;
  /**
   * Network applicability label (`"In Network"`, `"Out of Network"`, or `"Other"`), optionally
   * followed by `"; <note>"`.
   * @minLength 1
   * @maxLength 128
   */
  comment: string;
}

/** Category group (`medical`, `pharmacy`, or `other`) inside `InsurancePlan.plan[].specificCost[]`. */
export interface Shc2InsuranceCardSpecificCost {
  /** Category `CodeableConcept` (`https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-category`). */
  category: Shc2InsuranceCardCodeableConcept;
  /**
   * Benefits in this category (`1..=16`).
   * @minItems 1
   * @maxItems 16
   */
  benefit: Shc2InsuranceCardSpecificBenefit[];
}

/** Single benefit within `InsurancePlan.plan[].specificCost[].benefit[]`. */
export interface Shc2InsuranceCardSpecificBenefit {
  /** Benefit `CodeableConcept` (`shc2-insurance-benefit-type` or custom `CodeableConcept`). */
  type: Shc2InsuranceCardCodeableConcept;
  /**
   * Network-specific cost rows (`1..=3`: `in-network`, `out-of-network`, `other`).
   * @minItems 1
   * @maxItems 3
   */
  cost: Shc2InsuranceCardSpecificBenefitCost[];
}

/** Single cost row inside `InsurancePlan.plan[].specificCost[].benefit[].cost[]`. */
export interface Shc2InsuranceCardSpecificBenefitCost {
  /** Cost-sharing kind (`https://lab.smarthealth.cards/CodeSystem/shc2-insurance-cost-kind`: `copay | coinsurance | amount | no-charge | deductible-then-coinsurance | text`). */
  type: Shc2InsuranceCardCodeableConcept;
  /** Network applicability (`http://terminology.hl7.org/CodeSystem/applicability`). */
  applicability: Shc2InsuranceCardApplicabilityCC;
  /**
   * Optional single qualifier note (`[{"text": "..."}]`); required for `text` cost kind where it carries
   * the verbatim `C4DIC-BeneficiaryCostString-extension` string (e.g., `"DED THEN $10/$40/$70/25%"`, `"N/A"`).
   * @minItems 1
   * @maxItems 1
   */
  qualifiers?: [Shc2InsuranceCardQualifier];
  /** Exact USD (`urn:iso:std:iso:4217#USD`) or percentage (`http://unitsofmeasure.org#%`) `Quantity` (required for structured kinds; omitted for `text`). */
  value?: Shc2InsuranceCardCostQuantity;
}

/** Closed `applicability` `CodeableConcept` bound to FHIR R4 `insuranceplan-applicability`. */
export interface Shc2InsuranceCardApplicabilityCC {
  /**
   * Single coding from `http://terminology.hl7.org/CodeSystem/applicability`.
   * @minItems 1
   * @maxItems 1
   */
  coding: [
    {
      /** Always `"http://terminology.hl7.org/CodeSystem/applicability"`. */
      system: "http://terminology.hl7.org/CodeSystem/applicability";
      /** Network tier code. */
      code: NetworkTier;
      /** Optional display name. */
      display?: string;
    },
  ];
  /** Optional text. */
  text?: string;
}

/** Single free-text qualifier note inside `InsurancePlan.plan[].specificCost[].benefit[].cost[].qualifiers[]`. */
export interface Shc2InsuranceCardQualifier {
  /**
   * Concise cost-sharing qualifier note (e.g., `"Waived if admitted"`).
   * @minLength 1
   * @maxLength 96
   */
  text: string;
}

/** Closed `Quantity` for USD dollar amounts or integer percentages. */
export interface Shc2InsuranceCardCostQuantity {
  /** Exact decimal USD value (`0..=1000000`) or integer percentage (`0..=100`). @minimum 0 */
  value: number;
  /**
   * Unit string (`"USD"` or `"%"`).
   * @profile-fixed
   */
  unit: "USD" | "%";
  /**
   * Unit CodeSystem (`"urn:iso:std:iso:4217"` or `"http://unitsofmeasure.org"`).
   * @profile-fixed
   */
  system: "urn:iso:std:iso:4217" | "http://unitsofmeasure.org";
  /**
   * Unit code (`"USD"` or `"%"`).
   * @profile-fixed
   */
  code: "USD" | "%";
}

/* ── Shared Closed Datatypes & Metadata ── */

/** Closed `Bundle.meta` (`profile` only). */
export interface Shc2InsuranceCardBundleMeta {
  /**
   * Single Bundle profile URL.
   * @minItems 1
   * @maxItems 1
   */
  profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle"];
}

/** Closed C4DIC `meta` required on `Patient`, `Organization`, and `Coverage`. */
export interface Shc2InsuranceCardC4dicMeta {
  /** Required FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`), uniform across Patient, Organization, and Coverage. */
  lastUpdated: FhirInstant;
  /**
   * Profile URLs (`1..=2`): MUST include the corresponding `C4DIC-*` profile and may include the
   * corresponding `shc2-insurance-card-*` profile.
   * @minItems 1
   * @maxItems 2
   */
  profile: string[];
}

/** Closed `meta` for non-C4DIC resources (`RelatedPerson`, `Practitioner`, `InsurancePlan`). */
export interface Shc2InsuranceCardBaseMeta {
  /**
   * Single closed `shc2-insurance-card-*` profile URL.
   * @minItems 1
   * @maxItems 1
   */
  profile: [string];
}

/** Closed FHIR `Reference` carrying only `reference`. */
export interface Shc2InsuranceCardReference {
  /**
   * Relative (`ResourceType/id`) or `fullUrl` (`resource:N`, `urn:uuid:...`) reference resolving
   * to an entry in this Bundle.
   * @minLength 1
   * @maxLength 512
   */
  reference: string;
}

/** Closed FHIR `Identifier` for `Bundle.identifier`. */
export interface Shc2InsuranceCardIdentifier {
  /**
   * Optional identifier system URI.
   * @minLength 1
   * @maxLength 160
   */
  system?: string;
  /**
   * Identifier value.
   * @minLength 1
   * @maxLength 128
   */
  value: string;
}

/** Closed FHIR `Period` (`start` required, optional `end >= start`). */
export interface Shc2InsuranceCardPeriod {
  /** Start date (`YYYY-MM-DD`, `1900-01-01..=2155-12-31`). */
  start: IsoDate;
  /** Optional end date (`YYYY-MM-DD`, `>= start`). */
  end?: IsoDate;
}

/** Closed FHIR `Money` in exact decimal USD. */
export interface Shc2InsuranceCardUsdMoney {
  /**
   * Exact non-negative USD decimal (`0..=1000000`, at most 2 fractional digits).
   * @minimum 0
   * @maximum 1000000
   */
  value: number;
  /** Fixed ISO 4217 currency `"USD"`. */
  currency: "USD";
}

/** Closed FHIR `Coding` (`system`, `code`, `display`; at least one required). */
export interface Shc2InsuranceCardCoding {
  /**
   * Terminology system URI.
   * @minLength 1
   * @maxLength 160
   */
  system?: string;
  /**
   * Concept code.
   * @minLength 1
   * @maxLength 64
   */
  code?: string;
  /**
   * Human-readable concept display.
   * @minLength 1
   * @maxLength 128
   */
  display?: string;
}

/** Closed FHIR `CodeableConcept` (`0..=4` codings and/or `text`; at least one required). */
export interface Shc2InsuranceCardCodeableConcept {
  /**
   * Up to 4 codings.
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2InsuranceCardCoding[];
  /**
   * Human-readable text.
   * @minLength 1
   * @maxLength 128
   */
  text?: string;
}

/* ── Closed Enumerations & Primitives ── */

/**
 * FHIR R4 `administrative-gender` (`http://hl7.org/fhir/administrative-gender`, `required`).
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
 * FHIR R4 `subscriber-relationship` (`http://terminology.hl7.org/CodeSystem/subscriber-relationship`,
 * `required` in `C4DIC-Coverage`).
 * @fhir-required
 */
export type SubscriberRelationship =
  /** Self. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|self */
  | "self"
  /** Spouse. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|spouse */
  | "spouse"
  /** Child. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|child */
  | "child"
  /** Parent. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|parent */
  | "parent"
  /** Common Law Spouse. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|common */
  | "common"
  /** Injured Party. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|injured */
  | "injured"
  /** Other. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|other */
  | "other";

/**
 * Allowed `Coverage.status` codes (`http://hl7.org/fhir/fm-status`, restricted to exclude
 * `entered-in-error` in `Shc2InsuranceCoverageStatusVS`).
 * @profile-fixed
 */
export type CoverageStatus =
  /** Active coverage. @code http://hl7.org/fhir/fm-status|active */
  | "active"
  /** Cancelled coverage. @code http://hl7.org/fhir/fm-status|cancelled */
  | "cancelled"
  /** Draft coverage. @code http://hl7.org/fhir/fm-status|draft */
  | "draft";

/**
 * Allowed `InsurancePlan.status` codes (`http://hl7.org/fhir/publication-status`, restricted to
 * `active | draft | retired` in `Shc2InsurancePlanStatusVS`).
 * @profile-fixed
 */
export type InsurancePlanStatus =
  /** Active plan. @code http://hl7.org/fhir/publication-status|active */
  | "active"
  /** Draft plan. @code http://hl7.org/fhir/publication-status|draft */
  | "draft"
  /** Retired plan (maps from `cancelled` coverage). @code http://hl7.org/fhir/publication-status|retired */
  | "retired";

/**
 * FHIR R4 `applicability` (`http://terminology.hl7.org/CodeSystem/applicability`, `required`).
 */
export type NetworkTier =
  /** In Network. @code http://terminology.hl7.org/CodeSystem/applicability|in-network */
  | "in-network"
  /** Out of Network. @code http://terminology.hl7.org/CodeSystem/applicability|out-of-network */
  | "out-of-network"
  /** Other. @code http://terminology.hl7.org/CodeSystem/applicability|other */
  | "other";

/**
 * FHIR R4 logical ID (`[A-Za-z0-9\-\.]{1,64}`).
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 */
export type FhirId = string;

/**
 * ISO 8601 calendar date `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
 * @pattern ^\d{4}-\d{2}-\d{2}$
 */
export type IsoDate = string;

/**
 * FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`).
 * @pattern ^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$
 */
export type FhirInstant = string;

/* ── Embedded SMART Health Link ── */

/**
 * Optional embedded SMART Health Link (`shlink`) input encoded alongside the FHIR `Bundle`.
 */
export interface ShlInput {
  /**
   * Manifest or direct resource URL (leading `"https://"` compressed to 1 bit on wire).
   * @minLength 1
   * @maxLength 2048
   */
  url: string;
  /**
   * 32-byte symmetric encryption key as 43-character unpadded base64url.
   * @pattern ^[A-Za-z0-9_-]{43}$
   */
  key: string;
  /**
   * Optional expiration time as UNIX epoch seconds (`0..=9007199254740991`).
   * @integer
   * @minimum 0
   * @maximum 9007199254740991
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (e.g., `"L"`, `"P"`, `"LP"`).
   * @minLength 1
   * @maxLength 16
   */
  flag?: string;
  /**
   * Optional human-readable label (e.g., `"2026 Summary of Benefits & Coverage (SBC)"`).
   * @minLength 1
   * @maxLength 80
   */
  label?: string;
  /**
   * Optional SMART Health Link protocol version (always `1` when present).
   * @integer
   * @minimum 1
   * @maximum 1
   */
  v?: 1;
}
