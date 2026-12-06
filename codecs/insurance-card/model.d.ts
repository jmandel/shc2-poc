/**
 * insurance-card model: digital health insurance wallet card and benefit cost-sharing summary
 * (CARIN Digital Insurance Card STU1.1 `C4DIC-Coverage` plus optional SBC `InsurancePlan`).
 *
 * Normative TypeScript definition of the JSON input encoded by `insurance-card.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/insurance-card/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"` (`hl7.fhir.us.insurance-card` STU1.1
 *   `C4DIC-Patient`, `C4DIC-Organization`, `C4DIC-Coverage`, plus optional SBC `InsurancePlan`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: MSB-first bit-packed enums, 17-bit calendar dates, 20-bit 6-digit RxBIN,
 *   canonical ULEB128 exact integer cost amounts (cents / whole dollars / integer percentages),
 *   `subscriberId == memberId` 1-bit deduplication, `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`,
 *   `<= 4096` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: none (emits only direct structured coverage, payer, member, and benefit
 *   cost-sharing resources; no `codec-derived` tags)
 * - Entry type: `InsuranceCard` (without `shlink`, `shc_decode` emits a bare FHIR R4 `Bundle`; with
 *   `shlink`, it emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `member.birthDate`, `effectiveStart`, and `effectiveEnd` are ISO calendar dates
 *   `YYYY-MM-DD` in `1900-01-01..=2155-12-31` (`17`-bit day offset `0..=93501` since `1900-01-01`).
 *   When `effectiveEnd` is present, it MUST satisfy `effectiveEnd >= effectiveStart`.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" and emit no corresponding
 *   FHIR element or resource. Omitting `costSharing` or passing `[]` both encode as `0` entries and
 *   omit `Coverage.costToBeneficiary` and `InsurancePlan`.
 * - Numeric precision & grammar: All numeric fields (`costSharing[].value`, `shlink.exp`) MUST be
 *   non-negative canonical JSON integers (no decimals, no scientific notation, no leading zeros).
 *   `copay-cents` values format as exact USD decimals on decode with trailing fractional zeros
 *   stripped (e.g., `2500` -> `25`, `2550` -> `25.5`, `2505` -> `25.05`).
 * - Ordering & uniqueness: `member.given` preserves exact input order. `costSharing` input order is
 *   free; the encoder canonicalizes entries into ascending `(benefit, network)` order and rejects
 *   duplicate `(benefit, network)` pairs. Duplicate JSON object keys are rejected.
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control
 *   characters (`< 0x20` or `0x7F`).
 * - Unknown properties: Objects accept only the fields listed here; extra keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound arrays;
 *   `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "member": {
 *     "family": "Patel",
 *     "given": ["Priya"],
 *     "birthDate": "1988-04-12",
 *     "memberId": "MB90441822",
 *     "subscriberId": "MB90441822",
 *     "relationship": "self"
 *   },
 *   "payerName": "Cascadia Health Plan",
 *   "planName": "Cascadia Gold PPO",
 *   "planType": "ppo",
 *   "groupNumber": "GRP-44821",
 *   "effectiveStart": "2026-01-01",
 *   "status": "active",
 *   "pharmacy": {
 *     "rxBin": "610014",
 *     "rxPcn": "CSCDRX",
 *     "rxGroup": "RX44821"
 *   }
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for an `insurance-card` card: a complete scannable digital health insurance
 * wallet card covering medical, pharmacy, dental, or vision coverage.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing:
 * - `resource:0`: `Patient` (`C4DIC-Patient`)
 * - `resource:1`: `Organization` (Payer, `C4DIC-Organization`)
 * - `resource:2`: `Coverage` (`C4DIC-Coverage`)
 * - Optional `resource:3`: `InsurancePlan` (SBC benefit cost-sharing summary, emitted whenever
 *   `costSharing` includes any deductible, out-of-pocket max, tiered Rx, inpatient, preventive,
 *   mental-health, or out-of-network entry)
 */
export interface InsuranceCard {
  /**
   * Covered member / beneficiary identity mapped to `Patient` (`resource:0`) and
   * subscriber fields on `Coverage` (`resource:2`).
   */
  member: InsuranceMember;
  /**
   * Health plan payer / issuer organization display name (`Organization.name` at `resource:1`),
   * `1..=80` UTF-8 bytes, no ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 80
   * @example "BluePeak Health Plans"
   */
  payerName: string;
  /**
   * Optional electronic payer identifier or NAIC company code
   * (`Organization.identifier[0].value` with type `C4DICIdentifierType#payerid`),
   * `1..=32` UTF-8 bytes. Omitted: no `Organization.identifier` emitted.
   * @maxLength 32
   * @example "60054"
   * @example "BCBSIL"
   */
  payerId?: string;
  /**
   * Plan marketing or benefit package name (`Coverage.class[plan].value` and `InsurancePlan.name`),
   * `1..=96` UTF-8 bytes, no ASCII control characters.
   * @maxLength 96
   * @example "BluePeak Choice PPO 1500"
   */
  planName: string;
  /**
   * Coverage product / network type mapped to `Coverage.type` (`v3-ActCode` + `insurance-plan-type`
   * for built-in slugs, or a custom FHIR `CodeableConcept` verbatim) and `InsurancePlan.type`.
   */
  planType: PlanType | CodeableConcept;
  /**
   * Employer or policy group number (`Coverage.class[group].value` and `InsurancePlan.plan[0].identifier[0].value`),
   * `1..=48` UTF-8 bytes, no ASCII control characters.
   * @maxLength 48
   * @example "GRP-884120"
   */
  groupNumber: string;
  /**
   * Optional employer or sponsor group display name (`Coverage.class[group].name`),
   * `1..=80` UTF-8 bytes. Omitted: `Coverage.class[group].name` is omitted.
   * @maxLength 80
   * @example "Northwind Robotics Inc."
   */
  groupName?: string;
  /**
   * Coverage effective start date (`Coverage.period.start` and `InsurancePlan.period.start`)
   * as `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
   */
  effectiveStart: InsuranceDate;
  /**
   * Optional coverage effective end date (`Coverage.period.end` and `InsurancePlan.period.end`)
   * as `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
   * Cross-field rule: MUST satisfy `effectiveEnd >= effectiveStart`.
   * Omitted: open-ended coverage (`period.end` omitted).
   */
  effectiveEnd?: InsuranceDate;
  /**
   * Coverage status mapped directly to `Coverage.status` (`"active"` | `"cancelled"` | `"draft"` |
   * `"entered-in-error"`) and `InsurancePlan.status` (`"active"` -> `"active"`, `"draft"` ->
   * `"draft"`, `"cancelled"` / `"entered-in-error"` -> `"retired"`).
   */
  status: CoverageStatus;
  /**
   * Optional pharmacy benefit routing block (`RxBIN`, `RxPCN`, `RxGroup`, optional `RxId`,
   * optional `pbmName`) mapped to `Coverage.class[]` (`rxbin`, `rxpcn`, `rxgroup`, `rxid`) and
   * `insurance-pbm-name` extension. Omitted: no pharmacy routing classes emitted.
   */
  pharmacy?: PharmacyRouting;
  /**
   * Optional payer service phone numbers, claims mailing address, and member portal URL mapped to
   * `Organization.telecom[]` and `Organization.address[0]`.
   * Cross-field rule: if provided, at least one property MUST be present.
   * Omitted: no `Organization.telecom` or `Organization.address` emitted.
   */
  contacts?: PayerContacts;
  /**
   * Optional benefit cost-sharing summary (`0..=16` entries) mapped to `Coverage.costToBeneficiary[]`
   * and (when deductible, OOP-max, tiered Rx, inpatient, preventive, mental-health, custom
   * `CodeableConcept` benefit, or non-in-network entries are present) `InsurancePlan` at `resource:3`.
   * Cross-field rules:
   * - Each `(benefit, network)` pair MUST be unique within `costSharing`.
   * - Input order is free; canonicalized on encode into ascending `(benefit, network)` order.
   * - Omitted or empty `[]` both encode as `0` entries.
   * @minItems 0
   * @maxItems 16
   */
  costSharing?: CostSharingEntry[];
  /**
   * Optional assigned Primary Care Provider (PCP) name, emitted inside extension
   * `https://lab.smarthealth.cards/StructureDefinition/insurance-pcp` (`name`) on `Coverage`.
   * `1..=80` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 80
   * @example "Dr. Elena Morales, MD"
   */
  pcpName?: string;
  /**
   * Optional assigned Primary Care Provider (PCP) office phone number, emitted inside extension
   * `https://lab.smarthealth.cards/StructureDefinition/insurance-pcp` (`phone`) on `Coverage`.
   * `1..=32` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 32
   * @example "1-503-555-0194"
   */
  pcpPhone?: string;
  /**
   * Optional free-text card footer or benefit instruction note, emitted as extension
   * `https://lab.smarthealth.cards/StructureDefinition/insurance-card-note` on `Coverage`.
   * `1..=200` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 200
   * @example "Prior authorization required for non-emergency inpatient admissions."
   */
  cardNote?: string;
  /**
   * Optional embedded SMART Health Link pointing to the full Summary of Benefits & Coverage (SBC)
   * PDF/FHIR bundle or real-time eligibility endpoint.
   * Omitted: `shc_decode` emits a bare FHIR R4 `Bundle`.
   * Present: `shc_decode` emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`.
   */
  shlink?: ShLink;
}

/* ── Patient & header metadata ── */

/**
 * Covered member / beneficiary identity mapped to `Patient` (`resource:0`) and subscriber
 * fields on `Coverage` (`resource:2`).
 */
export interface InsuranceMember {
  /**
   * Member family (last) name (`Patient.name[0].family`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 64
   * @example "Rivera"
   */
  family: string;
  /**
   * Member given (first/middle) names (`Patient.name[0].given`), `1..=4` non-empty strings,
   * each `1..=64` UTF-8 bytes with no ASCII control characters. Preserves input order.
   * @minItems 1
   * @maxItems 4
   */
  given: string[];
  /**
   * Member date of birth (`Patient.birthDate`) as `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
   */
  birthDate: InsuranceDate;
  /**
   * Optional administrative gender (`Patient.gender`). Omitted: `Patient.gender` is omitted.
   */
  gender?: AdministrativeGender;
  /**
   * Member / beneficiary ID printed on the insurance card (`Patient.identifier[0].value`
   * with type `v2-0203#MB`), `1..=48` UTF-8 bytes, no ASCII control characters.
   * @maxLength 48
   * @example "BPK-90218442-02"
   */
  memberId: string;
  /**
   * Policy subscriber ID (`Coverage.subscriberId`), `1..=48` UTF-8 bytes, no ASCII control characters.
   * When equal to `memberId`, compressed via a 1-bit wire deduplication flag without duplicating
   * bytes in the string pool.
   * @maxLength 48
   * @example "BPK-90218442-01"
   */
  subscriberId: string;
  /**
   * Member's relationship to the policy subscriber (`Coverage.relationship`,
   * `http://terminology.hl7.org/CodeSystem/subscriber-relationship` for built-in slugs,
   * or a custom FHIR `CodeableConcept` escape).
   */
  relationship: SubscriberRelationship | CodeableConcept;
  /**
   * Optional policy subscriber full name (typically recorded for dependents when
   * `relationship !== "self"`), emitted as extension
   * `https://lab.smarthealth.cards/StructureDefinition/insurance-subscriber-name` on `Coverage`.
   * `1..=80` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 80
   * @example "Carlos Rivera"
   */
  subscriberName?: string;
}

/* ── Clinical payload structures ── */

/**
 * Pharmacy benefit routing numbers (NCPDP telecom billing fields) mapped to CARIN C4DIC
 * `Coverage.class[]` (`rxbin`, `rxpcn`, `rxgroup`, optional `rxid`) and optional PBM name extension.
 */
export interface PharmacyRouting {
  /**
   * Exact 6-digit NCPDP Processor Identification Number (`RxBIN`), mapped to
   * `Coverage.class[rxbin].value`. Packed as a 20-bit unsigned integer (`0..=999999`) on the wire.
   * @example "610014"
   * @example "003858"
   */
  rxBin: RxBinNumber;
  /**
   * NCPDP Processor Control Number (`RxPCN`), mapped to `Coverage.class[rxpcn].value`,
   * `1..=32` UTF-8 bytes, no ASCII control characters.
   * @maxLength 32
   * @example "ADV"
   */
  rxPcn: string;
  /**
   * Pharmacy benefit group identifier (`RxGroup`), mapped to `Coverage.class[rxgroup].value`,
   * `1..=32` UTF-8 bytes, no ASCII control characters.
   * @maxLength 32
   * @example "RX884120"
   */
  rxGroup: string;
  /**
   * Optional separate pharmacy member ID (`RxId`), mapped to `Coverage.class[rxid].value`,
   * `1..=48` UTF-8 bytes. Omitted: `rxid` class omitted (memberId/subscriberId applies).
   * @maxLength 48
   * @example "RXM90218442"
   */
  rxId?: string;
  /**
   * Optional Pharmacy Benefit Manager (PBM) display name, emitted as extension
   * `https://lab.smarthealth.cards/StructureDefinition/insurance-pbm-name` on `Coverage`.
   * `1..=64` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 64
   * @example "OptumRx"
   */
  pbmName?: string;
}

/**
 * Payer contact directory printed on the back of the insurance card, mapped to
 * `Organization.telecom[]` (tagged with `insurance-contact-role`) and `Organization.address[0]`.
 *
 * Cross-field rule: when `contacts` is present, at least one property MUST be provided.
 */
export interface PayerContacts {
  /**
   * Member services / customer support phone number (`role: "member-services"`), `1..=32` UTF-8 bytes.
   * @maxLength 32
   * @example "1-800-555-0140"
   */
  memberServicesPhone?: string;
  /**
   * Provider services / eligibility & prior-auth phone number (`role: "provider-services"`), `1..=32` UTF-8 bytes.
   * @maxLength 32
   * @example "1-800-555-0141"
   */
  providerServicesPhone?: string;
  /**
   * Pharmacy / pharmacist help desk phone number (`role: "pharmacy-help"`), `1..=32` UTF-8 bytes.
   * @maxLength 32
   * @example "1-800-555-0142"
   */
  pharmacyHelpPhone?: string;
  /**
   * Behavioral health / substance use helpline phone number (`role: "behavioral-health"`), `1..=32` UTF-8 bytes.
   * @maxLength 32
   * @example "1-800-555-0143"
   */
  behavioralHealthPhone?: string;
  /**
   * 24/7 nurse advice line phone number (`role: "nurse-line"`), `1..=32` UTF-8 bytes.
   * @maxLength 32
   * @example "1-800-555-0144"
   */
  nurseLinePhone?: string;
  /**
   * Paper claims mailing address (`Organization.address[0].text`, `use: "billing"`), `1..=160` UTF-8 bytes.
   * @maxLength 160
   * @example "PO Box 981106, El Paso, TX 79998-1106"
   */
  claimsAddress?: string;
  /**
   * Payer member portal or benefits URL (`role: "payer-website"`, `system: "url"`), `1..=160` UTF-8 bytes.
   * @maxLength 160
   * @example "https://members.bluepeak.example.org"
   */
  payerWebsite?: string;
}

/**
 * One benefit cost-sharing row mapped to `Coverage.costToBeneficiary[]` and (when SBC summary
 * is emitted) `InsurancePlan.plan[0].generalCost[]` or `specificCost[]`.
 */
export interface CostSharingEntry {
  /**
   * Benefit service category or accumulator (deductible / out-of-pocket maximum), or a custom
   * FHIR `CodeableConcept` escape (e.g., labs, imaging, outpatient surgery, telehealth, dental,
   * vision, Tier 3/4 Rx, ambulance, DME, or `{ text }`).
   * Combined with `network`, MUST be unique within `costSharing[]`.
   */
  benefit: BenefitType | CodeableConcept;
  /**
   * Provider network tier (`"in-network"`, `"out-of-network"`, or `"other"`).
   */
  network: NetworkTier;
  /**
   * Cost-sharing valuation mode determining the units and valid bounds of `value`.
   */
  kind: CostSharingKind;
  /**
   * Exact non-negative integer cost amount interpreted according to `kind`:
   * - `"copay-cents"`: integer USD cents (`0..=10000000`, e.g., `2500` = `$25.00`)
   * - `"coinsurance-pct"`: integer percentage (`0..=100`, e.g., `20` = `20%`)
   * - `"amount-dollars"`: integer whole USD dollars (`0..=1000000`, e.g., `1500` = `$1,500`)
   * - `"no-charge"`: MUST be `0` (omitted on wire; `$0` no charge)
   * - `"deductible-then-coinsurance"`: integer coinsurance percentage after deductible (`0..=100`, e.g., `20` = `Deductible then 20%`)
   * @minimum 0
   * @maximum 10000000
   * @example 2500
   * @example 20
   * @example 1500
   */
  value: number;
  /**
   * Optional qualifier or limitation note (e.g., `"Waived if admitted"`, `"30-day supply"`),
   * mapped to `insurance-cost-note` on `Coverage.costToBeneficiary` and `qualifiers[0].text` /
   * `comment` on `InsurancePlan`. `1..=96` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 96
   * @example "Waived if admitted"
   */
  note?: string;
}

/* ── Coded concepts, enumerations & escapes ── */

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
 * FHIR R4 `Coding` used inside custom `CodeableConcept` escapes (`member.relationship`,
 * `planType`, and `costSharing[].benefit`).
 *
 * Cross-field rule: at least one of `system`, `code`, or `display` MUST be present.
 */
export interface Coding {
  /**
   * Optional CodeSystem URI (`1..=160` UTF-8 bytes, no ASCII control characters).
   * @maxLength 160
   * @example "http://terminology.hl7.org/CodeSystem/v3-ActCode"
   */
  system?: string;
  /**
   * Optional code symbol within `system` (`1..=64` UTF-8 bytes, no ASCII control characters).
   * @maxLength 64
   * @example "PUBLICPOL"
   */
  code?: string;
  /**
   * Optional human-readable display string (`1..=128` UTF-8 bytes, no ASCII control characters).
   * @maxLength 128
   * @example "public healthcare"
   */
  display?: string;
}

/**
 * FHIR R4 `CodeableConcept` escape hatch for `member.relationship`, `planType`, and
 * `costSharing[].benefit` (supports `0..=4` codings and/or free-text `text`, with zero
 * synthetic URIs).
 *
 * Cross-field rule: at least one of non-empty `coding` or non-empty `text` MUST be present.
 */
export interface CodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries; empty array `[]` is rejected).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Coding[];
  /**
   * Optional plain-text representation (`1..=128` UTF-8 bytes, no ASCII control characters).
   * @maxLength 128
   * @example "Original Medicare (Part A & B)"
   */
  text?: string;
}

/**
 * Member relationship to the policy subscriber — all 7 HL7 R4 codes
 * (`http://terminology.hl7.org/CodeSystem/subscriber-relationship`).
 */
export type SubscriberRelationship =
  /** Policy subscriber / self. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|self */
  | "self"
  /** Spouse of subscriber. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|spouse */
  | "spouse"
  /** Dependent child of subscriber. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|child */
  | "child"
  /** Parent of subscriber. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|parent */
  | "parent"
  /** Common law spouse of subscriber. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|common */
  | "common"
  /** Injured party. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|injured */
  | "injured"
  /** Other covered dependent relationship. @code http://terminology.hl7.org/CodeSystem/subscriber-relationship|other */
  | "other";

/**
 * Coverage status — all 4 FHIR R4 `required` `fm-status` codes (`http://hl7.org/fhir/fm-status`).
 */
export type CoverageStatus =
  /** Coverage is active (`InsurancePlan.status = "active"`). @code http://hl7.org/fhir/fm-status|active */
  | "active"
  /** Coverage has been cancelled (`InsurancePlan.status = "retired"`). @code http://hl7.org/fhir/fm-status|cancelled */
  | "cancelled"
  /** Coverage is in draft (`InsurancePlan.status = "draft"`). @code http://hl7.org/fhir/fm-status|draft */
  | "draft"
  /** Coverage was entered in error (`InsurancePlan.status = "retired"`). @code http://hl7.org/fhir/fm-status|entered-in-error */
  | "entered-in-error";

/**
 * Health insurance plan product type (`https://lab.smarthealth.cards/CodeSystem/insurance-plan-type`,
 * paired with HL7 `http://terminology.hl7.org/CodeSystem/v3-ActCode` on decode).
 */
export type PlanType =
  /** Preferred Provider Organization (`v3-ActCode#PPO`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|ppo */
  | "ppo"
  /** Health Maintenance Organization (`v3-ActCode#HMO`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|hmo */
  | "hmo"
  /** Exclusive Provider Organization (`v3-ActCode#EHCPOL`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|epo */
  | "epo"
  /** Point of Service (`v3-ActCode#POS`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|pos */
  | "pos"
  /** High-Deductible Health Plan / HSA-eligible (`v3-ActCode#HIP`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|hdhp */
  | "hdhp"
  /** Medicare Advantage / Part C (`v3-ActCode#MCPOL`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|medicare-advantage */
  | "medicare-advantage"
  /** Medicaid managed care or state program (`v3-ActCode#SUBSIDIZ`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|medicaid */
  | "medicaid"
  /** TRICARE military health program (`v3-ActCode#MILITARY`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|tricare */
  | "tricare"
  /** Standalone dental plan (`v3-ActCode#DENTAL`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|dental */
  | "dental"
  /** Standalone vision plan (`v3-ActCode#VISIONPOL`). @code https://lab.smarthealth.cards/CodeSystem/insurance-plan-type|vision */
  | "vision";

/**
 * Benefit service category or plan accumulator (`https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type`,
 * paired with HL7 `http://terminology.hl7.org/CodeSystem/coverage-copay-type` where defined).
 */
export type BenefitType =
  /** Primary care provider office visit (`coverage-copay-type#gpvisit`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|pcp */
  | "pcp"
  /** Specialist office visit (`coverage-copay-type#spvisit`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|specialist */
  | "specialist"
  /** Urgent care center visit (`coverage-copay-type#urgentcare`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|urgent-care */
  | "urgent-care"
  /** Emergency room visit (`coverage-copay-type#emergency`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|er */
  | "er"
  /** Inpatient hospital admission (`coverage-copay-type#inpthosp`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|inpatient */
  | "inpatient"
  /** Tier 1 generic prescription drug. @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|generic-rx */
  | "generic-rx"
  /** Tier 2 preferred brand prescription drug. @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|preferred-rx */
  | "preferred-rx"
  /** Specialty tier prescription drug. @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|specialty-rx */
  | "specialty-rx"
  /** ACA / routine preventive care services. @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|preventive */
  | "preventive"
  /** Outpatient behavioral / mental health visit. @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|mental-health */
  | "mental-health"
  /** Annual individual deductible (`coverage-copay-type#deductible`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|deductible-ind */
  | "deductible-ind"
  /** Annual family deductible (`coverage-copay-type#deductible`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|deductible-fam */
  | "deductible-fam"
  /** Annual individual out-of-pocket maximum (`coverage-copay-type#maxoutofpocket`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|oop-max-ind */
  | "oop-max-ind"
  /** Annual family out-of-pocket maximum (`coverage-copay-type#maxoutofpocket`). @code https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type|oop-max-fam */
  | "oop-max-fam";

/**
 * Provider network tier — all 3 FHIR R4 `required` `insuranceplan-applicability` codes
 * (`http://terminology.hl7.org/CodeSystem/applicability`).
 */
export type NetworkTier =
  /** In-network participating provider. @code http://terminology.hl7.org/CodeSystem/applicability|in-network */
  | "in-network"
  /** Out-of-network non-participating provider. @code http://terminology.hl7.org/CodeSystem/applicability|out-of-network */
  | "out-of-network"
  /** Other network tier / applicability. @code http://terminology.hl7.org/CodeSystem/applicability|other */
  | "other";

/**
 * Cost-sharing valuation mode (`https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind`).
 */
export type CostSharingKind =
  /** Fixed copayment in exact USD cents (`0..=10000000`, e.g., `2500` = `$25.00`). @code https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind|copay-cents */
  | "copay-cents"
  /** Percentage coinsurance (`0..=100`, e.g., `20` = `20%`). @code https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind|coinsurance-pct */
  | "coinsurance-pct"
  /** Whole-dollar accumulator or fixed amount (`0..=1000000`, e.g., `1500` = `$1,500`). @code https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind|amount-dollars */
  | "amount-dollars"
  /** Covered in full at `$0` (`value` MUST be `0`). @code https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind|no-charge */
  | "no-charge"
  /** Deductible applies first, then percentage coinsurance (`0..=100`). @code https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind|deductible-then-coinsurance */
  | "deductible-then-coinsurance";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link carried inside card contents alongside the offline FHIR R4 `Bundle`
 * (for linking to the full Summary of Benefits & Coverage PDF/FHIR bundle or live eligibility endpoint).
 *
 * Encoded via `shc2_codec_kit::shlink` (`https://` elision + raw 32-byte key + pooled text).
 */
export interface ShLink {
  /**
   * SMART Health Link manifest URL (`1..=512` UTF-8 bytes, no ASCII control characters).
   * Leading `https://` is elided to a 1-bit wire flag.
   * @maxLength 512
   * @example "https://sbc.bluepeak.example.org/shl/ppo-2026-884120"
   */
  url: string;
  /**
   * 32-byte symmetric decryption key encoded as exactly 43 unpadded base64url characters
   * (canonical zero trailing padding bits).
   * @example "k7vM2pQ9rT4xW8yZ1aB3cD5eF6gH7iJ8kL9mN0oP1qQ"
   */
  key: Base64UrlKey;
  /**
   * Optional link expiration timestamp in integer UNIX epoch seconds (`0..=2^64-1`).
   * Omitted: no expiration set.
   * @minimum 0
   * @example 1798761599
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; `"L"`, `"P"`, and `"LP"` pack into
   * 2 bits; any other non-empty ASCII/UTF-8 string uses the string pool).
   * @maxLength 16
   * @example "L"
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional short human-readable label for the linked resource (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "2026 Summary of Benefits & Coverage (SBC)"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * ISO 8601 calendar date (`YYYY-MM-DD`) in `1900-01-01..=2155-12-31`
 * (packed as 17-bit day offset `0..=93501` since `1900-01-01`).
 * @example "2026-01-01"
 * @example "1985-09-14"
 */
export type InsuranceDate = string;

/**
 * Exact 6-digit NCPDP RxBIN string (`"000000"`..`"999999"`), packed into 20 bits on the wire.
 * @example "610014"
 * @example "003858"
 */
export type RxBinNumber = string;

/**
 * 43-character unpadded base64url encoding of a 32-byte key (canonical zero trailing bits).
 * @example "k7vM2pQ9rT4xW8yZ1aB3cD5eF6gH7iJ8kL9mN0oP1qQ"
 */
export type Base64UrlKey = string;

/**
 * Non-negative integer UNIX timestamp in seconds since `1970-01-01T00:00:00Z`.
 * @minimum 0
 * @example 1798761599
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Decoded output shape produced by `insurance-card.wasm`'s `shc_decode`.
 * NOT accepted as codec input.
 * - Without `shlink`: a bare FHIR R4 `Bundle` (`type: "collection"`).
 * - With `shlink`: a card contents envelope `{"bundle": <Bundle>, "shlink": <ShLink>}`.
 */
export type DecodedInsuranceCardOutput =
  | FhirBundle
  | {
      /** Decoded FHIR R4 `collection` `Bundle`. */
      bundle: FhirBundle;
      /** Decoded embedded SMART Health Link. */
      shlink: ShLink;
    };

/**
 * Minimal structural typing for a decoded FHIR R4 `Bundle` (`type: "collection"`).
 * NOT accepted as codec input.
 */
export interface FhirBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Always `"collection"`. */
  type: "collection";
  /** Sequential `resource:0`..`resource:N` Bundle entries. */
  entry: Array<{
    /** Sequential `resource:N` fullUrl. */
    fullUrl: string;
    /** FHIR R4 resource object. */
    resource: Record<string, unknown>;
  }>;
}
