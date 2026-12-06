import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { lintCodecEnums, lintModelDtsSource } from "./enum-lint.ts";

const REPO_ROOT = join(import.meta.dir, "..");

const SHLINK_SNIPPET = `
export interface ShlInput {
  url: string;
  key: string;
  exp?: number;
  flag?: string;
  label?: string;
}
export interface CodeableConcept {
  coding?: Array<{ system?: string; code?: string; display?: string }>;
  text?: string;
}
`;

describe("tools/enum-lint", () => {
  test("catches a truncated FHIR R4 required ValueSet (missing 'on-hold' from MedicationStatement.status)", () => {
    const src = `
      ${SHLINK_SNIPPET}
      export interface MedRecord {
        status: MedicationStatus;
        shlink?: ShlInput;
      }
      /** MedicationStatement status (http://hl7.org/fhir/CodeSystem/medication-statement-status). */
      export type MedicationStatus =
        /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|active */
        | "active"
        /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|completed */
        | "completed"
        /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|entered-in-error */
        | "entered-in-error"
        /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|intended */
        | "intended"
        /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|stopped */
        | "stopped"
        /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|unknown */
        | "unknown"
        /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|not-taken */
        | "not-taken";
    `;
    const res = lintModelDtsSource("test-codec", src);
    expect(res.checkedEnums).toBe(1);
    expect(res.violations.length).toBe(1);
    expect(res.violations[0]).toContain("MedicationStatus");
    expect(res.violations[0]).toContain('"on-hold"');
    expect(res.violations[0]).toContain("medication-statement-status");
  });

  test("catches a closed CodeableConcept clinical enum without an escape hatch (including bare 'other')", () => {
    const src = `
      ${SHLINK_SNIPPET}
      export interface ClinicalRecord {
        diagnosis: DiagnosisCategory;
        shlink?: ShlInput;
      }
      /** Clinical diagnosis category mapped to SNOMED CT. */
      export type DiagnosisCategory =
        /** @code http://snomed.info/sct|44054006 */
        | "type2-diabetes"
        /** @code http://snomed.info/sct|46635009 */
        | "type1-diabetes"
        /** Unspecified other diagnosis (NOT a valid escape hatch). */
        | "other";
    `;
    const res = lintModelDtsSource("test-codec", src);
    expect(res.checkedEnums).toBe(1);
    expect(res.violations.length).toBe(1);
    expect(res.violations[0]).toContain("ClinicalRecord.diagnosis");
    expect(res.violations[0]).toContain("DiagnosisCategory");
  });

  test("catches missing shlink declaration", () => {
    const src = `
      export interface BareRecord {
        name: string;
      }
    `;
    const res = lintModelDtsSource("no-shlink", src);
    expect(res.violations.length).toBe(1);
    expect(res.violations[0]).toContain("shlink");
  });

  test("passes complete FHIR R4 required ValueSet, BuiltInKeyword | CodeableConcept, @wire-only, and @profile-fixed enums", () => {
    const src = `
      ${SHLINK_SNIPPET}
      export interface GoodRecord {
        gender: AdministrativeGender;
        medStatus: MedicationStatus;
        immStatus: ImmunizationStatus;
        profileRestrictedStatus: NarrowedConsentStatus;
        condition: BuiltinCondition | CodeableConcept;
        directive: InlineEscapedDirective;
        precision: SamplePrecision;
        shlink?: ShlInput;
      }

      /** @fhir-required Patient administrative gender (http://hl7.org/fhir/administrative-gender). */
      export type AdministrativeGender =
        /** @code http://hl7.org/fhir/administrative-gender|male */
        | "male"
        /** @code http://hl7.org/fhir/administrative-gender|female */
        | "female"
        /** @code http://hl7.org/fhir/administrative-gender|other */
        | "other"
        /** @code http://hl7.org/fhir/administrative-gender|unknown */
        | "unknown";

      /** Complete MedicationStatement.status (http://hl7.org/fhir/CodeSystem/medication-statement-status). */
      export type MedicationStatus =
        | "active"
        | "completed"
        | "entered-in-error"
        | "intended"
        | "stopped"
        | "on-hold"
        | "unknown"
        | "not-taken";

      /** Immunization.status (http://hl7.org/fhir/event-status, immunization-status required ValueSet). */
      export type ImmunizationStatus =
        /** @code http://hl7.org/fhir/event-status|completed */
        | "completed"
        /** @code http://hl7.org/fhir/event-status|entered-in-error */
        | "entered-in-error"
        /** @code http://hl7.org/fhir/event-status|not-done */
        | "not-done";

      /**
       * Narrowed by official IG profile constraint (rationale documented in MAPPING.md).
       * @profile-fixed
       */
      export type NarrowedConsentStatus =
        /** @code http://hl7.org/fhir/consent-state-codes|active */
        | "active"
        /** @code http://hl7.org/fhir/consent-state-codes|inactive */
        | "inactive";

      /** Built-in condition fast-path keywords; property accepts BuiltinCondition | CodeableConcept. */
      export type BuiltinCondition =
        /** @code http://snomed.info/sct|44054006 */
        | "diabetes"
        /** @code http://snomed.info/sct|38341003 */
        | "hypertension";

      /** Directive enum carrying inline CodeableConcept escape. */
      export type InlineEscapedDirective =
        /** @code http://snomed.info/sct|304252001 */
        | "attempt-cpr"
        /** @code http://snomed.info/sct|304253006 */
        | "dnr"
        | CodeableConcept;

      /**
       * Wire timestamp quantization mode.
       * @wire-only
       */
      export type SamplePrecision = "coarse" | "fine";

      /* ── Helper, derived & host types (not part of codec input) ── */

      /** Derived category synthesized on decode. @derived-only */
      export type DerivedRiskTier = "low" | "moderate" | "high";
    `;
    const res = lintModelDtsSource("good-codec", src);
    expect(res.violations).toEqual([]);
    expect(res.checkedEnums).toBe(7);
  });

  test("passes against all 6 completed Batch 1 codecs + cgm-agp", () => {
    const targetCodecs = [
      "ips-full",
      "oncology-mcode",
      "insurance-card",
      "growth-chart",
      "adi-polst",
      "cied-implant",
      "cgm-agp",
    ];
    const res = lintCodecEnums(REPO_ROOT, { codecs: targetCodecs });
    expect(res.checkedCodecs).toBe(targetCodecs.length);
    expect(res.checkedEnums).toBeGreaterThan(0);
    expect(res.violations).toEqual([]);
  });
});
