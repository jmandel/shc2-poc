/**
 * HL7 FHIR R4 IPS 2.0.1 + Big-4 Clinical + 1A SHLink Input Model for `ips-full.wasm`.
 *
 * Backed by an embedded 732,411-concept `TPK1` terminology pack covering 100% of:
 *   - SNOMED CT US Edition (390,812 active concepts, Verhoeff D5 reconstructed)
 *   - LOINC 2.83 (99,737 active numeric concepts, Mod-10 Luhn reconstructed)
 *   - RxNorm 2026 (124,919 active unsuppressed RXCUIs)
 *   - ICD-10-CM 2026 (98,505 codes)
 *   - WHO ATC 2025 (6,897), EDQM 2025 (1,203), UCUM Common (1,394), CVX (287),
 *     HCPCS 2025 (8,642), and HL7 IPS Absent/Unknown (15)
 *
 * Any concept in the embedded pack encodes in 1.1–3.0 wire bytes and hydrates its
 * exact official display on decode. Concepts outside the pack escape losslessly.
 *
 * Supports the `1A` target output shape:
 *   - Clinical IPS fields only       -> bare FHIR R4 IPS `Bundle`
 *   - Clinical IPS fields + `shlink` -> `{ "bundle": Bundle, "shlink": ShlPayload }`
 *   - `shlink` only                  -> `{ "shlink": ShlPayload }`
 */

/** FHIR date or dateTime: YYYY | YYYY-MM | YYYY-MM-DD | YYYY-MM-DDThh:mm:ssZ */
export type FhirDate = string;

export interface Coding {
  system?: string;
  code?: string;
  display?: string;
}

export interface CodeableConcept {
  coding?: Coding[];
  text?: string;
}

export interface Quantity {
  /** Exact finite decimal number (encoded without floating-point arithmetic). */
  value: number;
  /** UCUM unit code (e.g. "mg", "%", "mg/dL", "mL/min/{1.73_m2}", "mm[Hg]"). */
  unit: string;
}

export interface Patient {
  family: string;
  given: string[];
  birthDate: FhirDate;
  gender: "male" | "female" | "other" | "unknown";
  identifier?: string;
}

export interface Organization {
  name: string;
  country?: string;
}

export interface Problem {
  code: CodeableConcept;
  clinicalStatus?: "active" | "resolved" | "inactive" | "remission";
  verificationStatus?: "confirmed" | "provisional" | "refuted";
  severity?: "mild" | "moderate" | "severe";
  onset?: FhirDate;
}

export interface Allergy {
  code: CodeableConcept;
  clinicalStatus?: "active" | "resolved" | "inactive";
  category?: "food" | "medication" | "environment" | "biologic";
  criticality?: "low" | "high" | "unable-to-assess";
  reaction?: CodeableConcept;
  severity?: "mild" | "moderate" | "severe";
  onset?: FhirDate;
}

export interface Medication {
  code: CodeableConcept;
  status?: "active" | "completed" | "stopped" | "intended";
  dose?: Quantity;
  route?: CodeableConcept;
  doseForm?: CodeableConcept;
  frequency?: string;
  start?: FhirDate;
  note?: string;
}

export interface Immunization {
  vaccine: CodeableConcept;
  date: FhirDate;
  status?: "completed" | "not-done";
  lotNumber?: string;
}

export interface Procedure {
  code: CodeableConcept;
  date: FhirDate;
  status?: "completed" | "in-progress";
}

export interface ObservationEntry {
  code: CodeableConcept;
  date: FhirDate;
  valueQuantity?: Quantity;
  valueCodeableConcept?: CodeableConcept;
  valueString?: string;
  interpretation?: "N" | "H" | "L" | "HH" | "LL" | "A";
  category?: "laboratory" | "imaging";
}

export interface MedicalDevice {
  code: CodeableConcept;
  status?: "active" | "completed";
  start?: FhirDate;
}

export interface AdvanceDirective {
  code: CodeableConcept;
  status?: "active" | "inactive";
  date?: FhirDate;
  note?: string;
}

export interface Alert {
  code: CodeableConcept;
  status?: "active" | "inactive";
  start?: FhirDate;
}

export interface ShlInput {
  /** Manifest URL (https:// prefix is elided into 1 bit on the wire). */
  url: string;
  /** 43-character unpadded base64url encoding of the 32-byte AES-256-GCM key. */
  key: string;
  /** Optional UNIX epoch expiration timestamp in seconds. */
  exp?: number;
  /** Optional SHLink flags (e.g. "L", "P", "LP", "U"). */
  flag?: string;
  /** Optional human-readable label. */
  label?: string;
}

export interface IpsClinicalModel {
  patient: Patient;
  author: Organization;
  custodian?: Organization;
  date: FhirDate;
  problems?: Problem[];
  allergies?: Allergy[];
  medications?: Medication[];
  immunizations?: Immunization[];
  procedures?: Procedure[];
  results?: ObservationEntry[];
  vitalSigns?: ObservationEntry[];
  devices?: MedicalDevice[];
  socialHistory?: ObservationEntry[];
  pregnancy?: ObservationEntry[];
  advanceDirectives?: AdvanceDirective[];
  alerts?: Alert[];
}

/**
 * Top-level `ips-full` input model (`1A` target shape):
 *   - Clinical IPS fields only, OR
 *   - Clinical IPS fields + `shlink`, OR
 *   - `{ shlink }` only.
 */
export type IpsFullModel =
  | (IpsClinicalModel & { shlink?: ShlInput })
  | { shlink: ShlInput };

export interface CodecInfo {
  abi: string;
  name: string;
  version: string;
  fhirVersion: string;
  bundleType: string;
  canonical: boolean;
  profileHints: string[];
  maxMemoryPages: number;
  hasEncode: boolean;
}
