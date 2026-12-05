/**
 * dental-chart model: adult 32-tooth periodontal and restorative dental examination chart.
 *
 * Normative TypeScript definition of the JSON input encoded by `dental-chart.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/dental-chart/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"` (triple-coded `bodySite`:
 *   SNOMED CT `http://snomed.info/sct`, ISO 3950 FDI `urn:iso:std:iso:3950`, and
 *   ADA Universal `http://terminology.hl7.org/CodeSystem/ada-universal-tooth-designation`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: 2D spatial arch-walk delta range coding across 192 periodontal sites,
 *   exact whole-millimeter probing (`0..=15`) and gingival margin (`-10..=+10`) integers,
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 512` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: deterministic `perio-summary` `Observation` (9 whole-chart periodontal/caries
 *   components) computed in pure integer arithmetic on decode (emitted without a `meta.tag` entry)
 * - Entry type: `DentalChart` (`shc_decode` emits a bare FHIR R4 `Bundle`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `examDate` is an ISO calendar date `YYYY-MM-DD` in `2000-01-01..=2099-12-31`.
 *   `patient.birthDate` is `YYYY-MM-DD` in `1900-01-01..=2099-12-31`.
 * - Absence vs explicit values: Omitted teeth (`teeth` entries absent for a Universal number `1..=32`)
 *   mean "not charted" and emit no per-tooth Observations. Omitted optional fields mean "not recorded"
 *   (never `0` or `false`); grade `0` for `mobility`/`furcation` and `false` in `bop` are explicit findings.
 *   If `patient` is `{}` (all fields omitted), `Patient` at `resource:0` emits `"active": true`.
 * - Numeric grammar: All numeric inputs (`tooth`, `probingMm`, `marginMm`, `mobility`, `furcation`) MUST
 *   be exact JSON integers (no decimal point or scientific notation).
 * - Ordering & uniqueness: Input order of `teeth`, `caries`, `restorations`, and `restorations[].surfaces`
 *   is free. On encode, teeth canonicalize ascending by Universal number `1..=32`, surfaces canonicalize
 *   to `M, O, D, B, L`, and restorations canonicalize ascending by `(kind, surfaces_mask)`. Duplicate
 *   tooth numbers, duplicate surfaces within a list, and duplicate object keys are rejected.
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no NUL or ASCII control
 *   characters `< 0x20` other than `\t`, `\n`, and `\r`.
 * - Unknown properties: Objects accept only the fields listed here; extra keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound arrays;
 *   `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": { "family": "Nolan", "given": ["Claire"], "birthDate": "1991-06-14" },
 *   "provider": { "name": "Dr. Maya Patel, DDS" },
 *   "examDate": "2026-04-12",
 *   "teeth": [
 *     { "tooth": 1, "status": "missing" },
 *     {
 *       "tooth": 2,
 *       "status": "present",
 *       "probingMm": [3, 2, 3, 3, 2, 3],
 *       "bop": [false, false, false, false, false, true],
 *       "restorations": [{ "kind": "composite", "surfaces": ["O"] }]
 *     }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for a `dental-chart` card: permanent adult dentition examination findings
 * (status, 6-site periodontal charting, mobility/furcation, active caries, and restorations)
 * addressed by ADA Universal tooth numbers (`1..=32`).
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing `Patient` (`resource:0`),
 * optional `Practitioner` (`resource:1`), a deterministically computed `perio-summary`
 * `Observation`, and per-tooth status, periodontal, caries, and restoration `Observation` resources.
 */
export interface DentalChart {
  /**
   * Patient identity mapped to FHIR R4 `Patient` at `resource:0`.
   * Required object; an empty object `{}` is valid and emits `{"resourceType":"Patient","id":"0","active":true}`.
   */
  patient: DentalPatient;
  /**
   * Optional examining dental clinician (`Practitioner` at `resource:1`, referenced by
   * `Observation.performer` on every emitted Observation). Omitted: no `Practitioner` emitted.
   */
  provider?: DentalProvider;
  /**
   * Examination date (`Observation.effectiveDateTime` on every emitted Observation) as an
   * ISO calendar date `YYYY-MM-DD` in `2000-01-01..=2099-12-31`.
   */
  examDate: ExamDate;
  /**
   * Charted permanent teeth (`0..=32` entries; omitted Universal tooth numbers `1..=32` are not charted).
   * Cross-field rules:
   * - Each `tooth` number MUST be unique within the array.
   * - Input order is free; decoded Observations are emitted in ascending Universal order `1..=32`.
   * @minItems 0
   * @maxItems 32
   */
  teeth: ToothFinding[];
  /**
   * Optional clinical examination summary note (`Observation.note[0].text` on `perio-summary`),
   * `1..=128` UTF-8 bytes. Omitted: not recorded (empty string `""` is rejected).
   * @maxLength 128
   * @example "Localized Stage II periodontitis; recall in 4 months."
   */
  note?: string;
}

/* ── Patient & header metadata ── */

/**
 * Patient identity mapped to FHIR R4 `Patient` at `resource:0`.
 * When all properties are omitted (`{}`), the decoded `Patient` emits `"active": true`.
 */
export interface DentalPatient {
  /**
   * Patient family (last) name (`Patient.name[0].family`), `1..=64` UTF-8 bytes.
   * Omitted: not recorded (empty string `""` is rejected).
   * @maxLength 64
   * @example "Nolan"
   */
  family?: string;
  /**
   * Patient given (first/middle) names (`Patient.name[0].given`), `1..=4` non-empty strings,
   * each `1..=48` UTF-8 bytes. Omitted: not recorded (empty array `[]` is rejected).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
  /**
   * Patient date of birth (`Patient.birthDate`) as an ISO calendar date `YYYY-MM-DD`
   * in `1900-01-01..=2099-12-31`. Omitted: not recorded.
   */
  birthDate?: BirthDate;
}

/**
 * Examining dental clinician mapped to FHIR R4 `Practitioner` at `resource:1`
 * and referenced as `Observation.performer[0]` on every emitted `Observation`.
 */
export interface DentalProvider {
  /**
   * Clinician display name (`Practitioner.name[0].text`), `1..=80` UTF-8 bytes.
   * Required whenever `provider` is present.
   * @maxLength 80
   * @example "Dr. Maya Patel, DDS"
   */
  name: string;
}

/* ── Clinical payload structures ── */

/**
 * Examination findings for one permanent adult tooth (`1..=32`, ADA Universal Numbering).
 * Every per-tooth `Observation` carries a triple-coded `bodySite` (SNOMED CT tooth structure,
 * ISO 3950 FDI `11..48`, and ADA Universal `1..32`).
 */
export interface ToothFinding {
  /**
   * Permanent adult tooth number in ADA Universal Numbering (`1..=32`):
   * Q1 maxillary right `#1` (3rd molar) .. `#8` (central incisor);
   * Q2 maxillary left `#9` (central incisor) .. `#16` (3rd molar);
   * Q3 mandibular left `#17` (3rd molar) .. `#24` (central incisor);
   * Q4 mandibular right `#25` (central incisor) .. `#32` (3rd molar).
   * @code http://terminology.hl7.org/CodeSystem/ada-universal-tooth-designation
   * @minimum 1
   * @maximum 32
   * @example 14
   */
  tooth: number;
  /**
   * Structural presence state of the tooth; emits `Observation` (`id: "tooth-<N>"`,
   * `code: https://lab.smarthealth.cards/CodeSystem/dental-chart|tooth-status`).
   * Controls which periodontal, caries, and restorative fields are permitted on this tooth.
   */
  status: ToothStatus;
  /**
   * 6-site periodontal pocket probing depths in whole millimeters `[MB, B, DB, ML, L, DL]`
   * (mesio-buccal, mid-buccal, disto-buccal, mesio-lingual, mid-lingual, disto-lingual),
   * each integer in `0..=15` mm. Maps to `perio-<N>` `Observation.component` codes
   * `probing-MB`..`probing-DL` (UCUM `mm`).
   * Cross-field rule: ONLY allowed when `status` is `"present"` or `"implant"`.
   * Omitted: not probed.
   */
  probingMm?: SixSiteProbingMm;
  /**
   * 6-site gingival margin position relative to the cementoenamel junction in whole millimeters
   * `[MB, B, DB, ML, L, DL]`, each integer in `-10..=+10` mm (negative = gingival recession,
   * `0` = at CEJ, positive = gingival overgrowth/hyperplasia). Maps to `perio-<N>`
   * `Observation.component` codes `margin-MB`..`margin-DL` (UCUM `mm`).
   * Cross-field rule: ONLY allowed when `status` is `"present"` or `"implant"`.
   * Omitted: not recorded.
   */
  marginMm?: SixSiteMarginMm;
  /**
   * 6-site bleeding on probing (BOP) indicators `[MB, B, DB, ML, L, DL]`.
   * Maps to `perio-<N>` `Observation.component` codes `bop-MB`..`bop-DL` (`valueBoolean`)
   * and feeds the derived `bop-percent` summary component.
   * Cross-field rule: ONLY allowed when `status` is `"present"` or `"implant"`.
   * Omitted: BOP not evaluated on this tooth.
   */
  bop?: SixSiteBop;
  /**
   * Miller tooth mobility grade (`0` = physiologic/none, `1` = slight `<= 1 mm` horizontal,
   * `2` = moderate `> 1 mm` horizontal, `3` = severe horizontal + vertical depressibility).
   * Maps to `perio-<N>` `Observation.component` code `mobility` (`valueInteger`).
   * Cross-field rule: ONLY allowed when `status` is `"present"` or `"implant"`.
   * Omitted: not recorded (never defaults to `0`).
   * @minimum 0
   * @maximum 3
   */
  mobility?: PeriodontalGrade;
  /**
   * Furcation involvement grade (`0` = none, `1` = incipient/Class I, `2` = cul-de-sac/Class II,
   * `3` = through-and-through/Class III) on multi-rooted teeth.
   * Maps to `perio-<N>` `Observation.component` code `furcation` (`valueInteger`).
   * Cross-field rule: ONLY allowed when `status` is `"present"` or `"implant"`.
   * Omitted: not recorded (never defaults to `0`).
   * @minimum 0
   * @maximum 3
   */
  furcation?: PeriodontalGrade;
  /**
   * Surfaces with active dental caries (`1..=5` unique elements of `M, O, D, B, L`; empty array `[]`
   * is rejected). Emits `Observation` (`id: "caries-<N>"`, `code: http://snomed.info/sct|80967001`)
   * with surfaces emitted in canonical order `M, O, D, B, L`.
   * Cross-field rule: ONLY allowed when `status` is `"present"` or `"root-tip"`.
   * Omitted: no active caries recorded.
   * @minItems 1
   * @maxItems 5
   */
  caries?: Surface[];
  /**
   * Existing dental restorations, prostheses, or endodontic treatments on this tooth
   * (`1..=6` entries; empty array `[]` is rejected). Each entry emits one `Observation`
   * (`id: "restoration-<N>-<idx>"`). Input order is free; sorted canonically on encode by
   * `(kind, surfaces_mask)`.
   * Cross-field rule: forbidden when `status` is `"unerupted"` (allowed on `"present"`,
   * `"implant"`, `"missing"` e.g. bridge pontic, and `"root-tip"`).
   * Omitted: no restorations recorded.
   * @minItems 1
   * @maxItems 6
   */
  restorations?: ToothRestoration[];
}

/**
 * One existing restoration, prosthesis, or endodontic treatment on a tooth.
 * Maps to a FHIR R4 `Observation` (`id: "restoration-<N>-<idx>"`,
 * `code: https://lab.smarthealth.cards/CodeSystem/dental-chart|restoration-<kind>`).
 */
export interface ToothRestoration {
  /** Restoration or treatment type. */
  kind: RestorativeKind;
  /**
   * Optional non-empty subset of involved tooth surfaces (`1..=5` unique elements; empty array `[]`
   * is rejected). Input order is free; canonicalized to `M, O, D, B, L`.
   * Omitted: decoded `valueCodeableConcept` emits `full-tooth` (*Whole tooth / unspecified surfaces*).
   * @minItems 1
   * @maxItems 5
   */
  surfaces?: Surface[];
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Tooth structural status codes (`https://lab.smarthealth.cards/CodeSystem/dental-chart`).
 */
export type ToothStatus =
  /** Natural erupted tooth present in the arch. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|present */
  | "present"
  /** Tooth absent/extracted; periodontal and caries fields forbidden (bridge `pontic` restoration allowed). @code https://lab.smarthealth.cards/CodeSystem/dental-chart|missing */
  | "missing"
  /** Osseointegrated dental implant; periodontal charting allowed, caries forbidden. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|implant */
  | "implant"
  /** Unerupted or impacted tooth; periodontal, caries, and restoration fields all forbidden. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|unerupted */
  | "unerupted"
  /** Retained root tip; periodontal fields forbidden, caries and restorations allowed. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|root-tip */
  | "root-tip";

/**
 * Standard 5-surface dental notation (`https://lab.smarthealth.cards/CodeSystem/dental-chart`,
 * encoded as `surface-<S>` in canonical order `M, O, D, B, L`).
 */
export type Surface =
  /** Mesial surface (toward dental midline). @code https://lab.smarthealth.cards/CodeSystem/dental-chart|surface-M */
  | "M"
  /** Occlusal (posterior) or incisal (anterior) biting surface. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|surface-O */
  | "O"
  /** Distal surface (away from dental midline). @code https://lab.smarthealth.cards/CodeSystem/dental-chart|surface-D */
  | "D"
  /** Buccal (posterior) or facial/labial (anterior) outer surface. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|surface-B */
  | "B"
  /** Lingual (mandibular) or palatal (maxillary) inner surface. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|surface-L */
  | "L";

/**
 * Restorative, prosthetic, and endodontic treatment kinds
 * (`https://lab.smarthealth.cards/CodeSystem/dental-chart`, mapped to `restoration-<kind>`).
 */
export type RestorativeKind =
  /** Silver amalgam filling. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|restoration-amalgam */
  | "amalgam"
  /** Tooth-colored composite resin filling. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|restoration-composite */
  | "composite"
  /** Full-coverage or partial dental crown. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|restoration-crown */
  | "crown"
  /** Esthetic labial/facial veneer. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|restoration-veneer */
  | "veneer"
  /** Fixed bridge pontic spanning a missing tooth space. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|restoration-pontic */
  | "pontic"
  /** Endodontic root canal therapy. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|restoration-root-canal */
  | "root-canal"
  /** Preventive pit-and-fissure dental sealant. @code https://lab.smarthealth.cards/CodeSystem/dental-chart|restoration-sealant */
  | "sealant";

/* ── Shared scalar, date & code aliases ── */

/**
 * 6-site probing depth tuple `[MB, B, DB, ML, L, DL]` in whole millimeters (`0..=15` mm each).
 * @minimum 0
 * @maximum 15
 */
export type SixSiteProbingMm = [number, number, number, number, number, number];

/**
 * 6-site gingival margin tuple `[MB, B, DB, ML, L, DL]` in whole millimeters (`-10..=+10` mm each;
 * negative indicates recession, positive indicates hyperplasia).
 * @minimum -10
 * @maximum 10
 */
export type SixSiteMarginMm = [number, number, number, number, number, number];

/**
 * 6-site bleeding on probing boolean tuple `[MB, B, DB, ML, L, DL]`.
 */
export type SixSiteBop = [boolean, boolean, boolean, boolean, boolean, boolean];

/**
 * Whole-number clinical grade `0..=3` used for Miller mobility and furcation involvement.
 * @minimum 0
 * @maximum 3
 */
export type PeriodontalGrade = 0 | 1 | 2 | 3;

/**
 * ISO 8601 examination date `YYYY-MM-DD` (valid Gregorian date in `2000-01-01..=2099-12-31`).
 * @example "2026-04-12"
 */
export type ExamDate = string;

/**
 * ISO 8601 patient birth date `YYYY-MM-DD` (valid Gregorian date in `1900-01-01..=2099-12-31`).
 * @example "1991-06-14"
 */
export type BirthDate = string;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Whole-chart periodontal and caries summary metrics deterministically computed from
 * `DentalChart.teeth` on decode (and by the reference TypeScript helper in `model.ts`).
 *
 * **Not accepted as codec input.** On decode, `dental-chart.wasm` emits 9 of these metrics
 * as components of the `perio-summary` `Observation` (`https://lab.smarthealth.cards/CodeSystem/dental-chart`)
 * at zero extra QR bytes (without emitting a `meta.tag` entry).
 */
export interface PeriodontalSummary {
  /** Count of charted teeth with `status === "present"` (component `teeth-present`, UCUM `{teeth}`). */
  teethPresent: number;
  /** Count of charted teeth with `status === "missing"` (component `teeth-missing`, UCUM `{teeth}`). */
  teethMissing: number;
  /** Count of charted teeth with `status === "implant"` (component `teeth-implants`, UCUM `{teeth}`). */
  teethImplants: number;
  /** Total probed sites (`6 * count(teeth with probingMm)`; component `sites-probed`, UCUM `{sites}`). */
  sitesProbed: number;
  /** Count of evaluated sites where `bop[i] === true` (used as numerator for `bopPercent`). */
  bopSites: number;
  /** Total sites evaluated for BOP (`6 * count(teeth with bop)`; denominator for `bopPercent`). */
  bopEvaluatedSites: number;
  /**
   * Bleeding on probing percentage rounded half-up to 1 decimal place
   * (`round(bopSites * 1000 / bopEvaluatedSites) / 10`, or `0.0` when `bopEvaluatedSites === 0`;
   * component `bop-percent`, UCUM `%`).
   * @example 2.4
   */
  bopPercent: number;
  /** Count of probed sites with depth `>= 4 mm` (component `sites-ge-4mm`, UCUM `{sites}`). */
  sitesGe4mm: number;
  /** Count of probed sites with depth `>= 6 mm` (component `sites-ge-6mm`, UCUM `{sites}`). */
  sitesGe6mm: number;
  /** Maximum probing depth in mm across all probed sites (`0` if none probed; component `max-probing-depth`, UCUM `mm`). */
  maxProbingDepthMm: number;
  /** Count of charted teeth with active `caries` (component `active-caries-teeth`, UCUM `{teeth}`). */
  activeCariesTeeth: number;
}
