/**
 * catalog.ts — single source of truth for the 6 `fhir-generic` showcase examples
 * shared across `site/codecs-page.ts`, `compose/build.ts`, `viewer/build.ts`,
 * `site/home.ts`, and `tools/gen-docs.ts`.
 */

export interface FhirGenericExampleSpec {
  /** Canonical sample name matching `codecs/fhir-generic/examples/<name>.json`. */
  readonly name: string;
  /** Preset ID used in Card Composer (`generic:<slug>`). */
  readonly composeId: string;
  /** Preset slug used in Card Composer (`link-only` for `shlink-only`, otherwise `name`). */
  readonly composeName: string;
  /** Repository-relative path to the example JSON file. */
  readonly file: string;
  /** Concise title for Viewer and Codec hub tables. */
  readonly title: string;
  /** Descriptive title for Card Composer dropdown. */
  readonly composeTitle: string;
  /** One-sentence description shown in Viewer and Composer. */
  readonly subtitle: string;
  /** Short plain-English offline card summary for Composer. */
  readonly offlineSummary: string;
  /** FHIR version / card kind label for Viewer and Codec hub. */
  readonly fhirVersion: string;
  /** Short badge label for Composer (`"Link-only"` for `shlink-only`, otherwise `fhirVersion`). */
  readonly badge: string;
  /** Whether the example carries only an embedded SMART Health Link (no inline FHIR Bundle). */
  readonly shlinkOnly?: boolean;
}

export const FHIR_GENERIC_EXAMPLES: readonly FhirGenericExampleSpec[] = [
  {
    name: "childhood-immunizations-2020",
    composeId: "generic:childhood-immunizations-2020",
    composeName: "childhood-immunizations-2020",
    file: "codecs/fhir-generic/examples/childhood-immunizations-2020.json",
    title: "Childhood Vaccine Record (Born 2020 · 42 Doses)",
    composeTitle: "Childhood Vaccine Record — Born 2020 (42 Doses incl. COVID-19, FHIR R4)",
    subtitle:
      "Full CDC birth-to-kindergarten schedule (HepB, RV, DTaP, Hib, PCV13, IPV, MMR, Varicella, HepA, 7 annual flu & 6 pediatric COVID-19 doses) in one QR code.",
    offlineSummary: "Childhood vaccine record (42 doses)",
    fhirVersion: "FHIR R4",
    badge: "FHIR R4",
  },
  {
    name: "immunization-4doses",
    composeId: "generic:immunization-4doses",
    composeName: "immunization-4doses",
    file: "codecs/fhir-generic/examples/immunization-4doses.json",
    title: "4-Dose Immunization Record",
    composeTitle: "4-Dose COVID-19 Immunization Record (FHIR R4)",
    subtitle: "FHIR R4 Patient + 4 Immunizations with long HTTPS fullUrls rewritten to resource:#.",
    offlineSummary: "4-dose COVID-19 immunization record",
    fhirVersion: "FHIR R4",
    badge: "FHIR R4",
  },
  {
    name: "lab-bmp-cbc",
    composeId: "generic:lab-bmp-cbc",
    composeName: "lab-bmp-cbc",
    file: "codecs/fhir-generic/examples/lab-bmp-cbc.json",
    title: "BMP & CBC Lab Panel",
    composeTitle: "Basic Metabolic & CBC Lab Panel (FHIR R4)",
    subtitle: "FHIR R4 DiagnosticReport + 10 LOINC lab Observations with urn:uuid references rewritten to resource:#.",
    offlineSummary: "BMP + CBC lab panel (10 LOINC results)",
    fhirVersion: "FHIR R4",
    badge: "FHIR R4",
  },
  {
    name: "r5-medication-summary",
    composeId: "generic:r5-medication-summary",
    composeName: "r5-medication-summary",
    file: "codecs/fhir-generic/examples/r5-medication-summary.json",
    title: "R5 Medication Summary",
    composeTitle: "MedicationRequest Summary (FHIR R5 · 5.0.0)",
    subtitle: "Native FHIR R5 (5.0.0) Bundle using R5 MedicationRequest.medication.reference & R5 schemas.",
    offlineSummary: "FHIR R5 medication summary",
    fhirVersion: "FHIR R5",
    badge: "FHIR R5",
  },
  {
    name: "ips-with-urls",
    composeId: "generic:ips-with-urls",
    composeName: "ips-with-urls",
    file: "codecs/fhir-generic/examples/ips-with-urls.json",
    title: "IPS with Mixed URLs & Contained Author",
    composeTitle: "IPS Summary with Mixed URLs & Contained Author (FHIR R4)",
    subtitle:
      "FHIR R4 IPS document keeping #contained refs, external URLs, and Bundle.link intact while rewriting internal refs.",
    offlineSummary: "IPS summary card",
    fhirVersion: "FHIR R4 · IPS",
    badge: "FHIR R4 · IPS",
  },
  {
    name: "shlink-only",
    composeId: "generic:link-only",
    composeName: "link-only",
    file: "codecs/fhir-generic/examples/shlink-only.json",
    title: "Link-Only Card (SMART Health Link)",
    composeTitle: "Link-Only Card (Zero Inline Health Data)",
    subtitle: "Zero inline PHI — bit-packed embedded link (https:// elision + 32 B AES-GCM key) in under 100 bytes.",
    offlineSummary: "Link-only card (zero inline health data)",
    fhirVersion: "Embedded link",
    badge: "Link-only",
    shlinkOnly: true,
  },
] as const;
