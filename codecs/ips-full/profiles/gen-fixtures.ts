#!/usr/bin/env bun
// Generates the positive and negative FHIR R4 Bundle validation fixtures for SHC2 IPS Closed Profiles.
//
// Usage:
//   bun codecs/ips-full/profiles/gen-fixtures.ts
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

const SHC2_BASE = "https://lab.smarthealth.cards/StructureDefinition";
const DAR_URL = "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
const DAR_UNKNOWN_EXT = [{ url: DAR_URL, valueCode: "unknown" }];

function div(html: string) {
  return { status: "generated", div: `<div xmlns="http://www.w3.org/1999/xhtml">${html}</div>` };
}

function makeComprehensiveBundle(): Record<string, any> {
  return {
    resourceType: "Bundle",
    meta: {
      profile: [`${SHC2_BASE}/shc2-ips-bundle`],
    },
    identifier: {
      system: "urn:ietf:rfc:3986",
      value: "urn:uuid:11111111-2222-4333-8444-555555555555",
    },
    type: "document",
    timestamp: "2026-04-02T12:00:00Z",
    entry: [
      // 0: Composition (all 12 supported IPS sections)
      {
        fullUrl: "resource:0",
        resource: {
          resourceType: "Composition",
          id: "0",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-composition`] },
          status: "final",
          type: {
            coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }],
          },
          subject: { reference: "resource:1" },
          date: "2026-04-02T12:00:00Z",
          author: [{ reference: "resource:2" }],
          title: "International Patient Summary",
          custodian: { reference: "resource:2" },
          section: [
            {
              title: "Allergies and Intolerances",
              code: { coding: [{ system: "http://loinc.org", code: "48765-2", display: "Allergies and adverse reactions Document" }] },
              text: div("<ul><li>Penicillin (confirmed)</li><li>Latex (refuted)</li></ul>"),
              entry: [{ reference: "resource:3" }, { reference: "resource:24" }],
            },
            {
              title: "Medication List",
              code: { coding: [{ system: "http://loinc.org", code: "10160-0", display: "History of Medication use Narrative" }] },
              text: div("<ul><li>Metformin 500 mg</li><li>Lisinopril 10 mg</li><li>Atorvastatin 20 mg (ordered)</li></ul>"),
              entry: [{ reference: "resource:4" }, { reference: "resource:6" }, { reference: "resource:22" }],
            },
            {
              title: "Problem List",
              code: { coding: [{ system: "http://loinc.org", code: "11450-4", display: "Problem list - Reported" }] },
              text: div("<ul><li>Type 2 diabetes mellitus</li><li>Essential hypertension (resolved)</li></ul>"),
              entry: [{ reference: "resource:7" }, { reference: "resource:25" }],
            },
            {
              title: "Immunizations",
              code: { coding: [{ system: "http://loinc.org", code: "11369-6", display: "History of Immunization note" }] },
              text: div("<ul><li>Influenza vaccine</li></ul>"),
              entry: [{ reference: "resource:8" }],
            },
            {
              title: "History of Procedures",
              code: { coding: [{ system: "http://loinc.org", code: "47519-4", display: "History of Procedures Document" }] },
              text: div("<ul><li>Appendectomy</li></ul>"),
              entry: [{ reference: "resource:9" }],
            },
            {
              title: "Diagnostic Results",
              code: { coding: [{ system: "http://loinc.org", code: "30954-2", display: "Relevant diagnostic tests/laboratory data note" }] },
              text: div("<ul><li>Hemoglobin A1c</li><li>eGFR</li><li>Chest X-Ray</li></ul>"),
              entry: [{ reference: "resource:10" }, { reference: "resource:11" }, { reference: "resource:12" }],
            },
            {
              title: "Vital Signs",
              code: { coding: [{ system: "http://loinc.org", code: "8716-3", display: "Vital signs note" }] },
              text: div("<ul><li>Heart rate</li><li>Blood pressure</li><li>Oxygen saturation</li></ul>"),
              entry: [{ reference: "resource:13" }, { reference: "resource:14" }, { reference: "resource:26" }],
            },
            {
              title: "Medical Devices",
              code: { coding: [{ system: "http://loinc.org", code: "46264-8", display: "History of medical device use" }] },
              text: div("<ul><li>Cardiac pacemaker</li></ul>"),
              entry: [{ reference: "resource:16" }],
            },
            {
              title: "Social History",
              code: { coding: [{ system: "http://loinc.org", code: "29762-2", display: "Social history note" }] },
              text: div("<ul><li>Tobacco smoking status</li><li>Alcoholic drinks per day</li></ul>"),
              entry: [{ reference: "resource:17" }, { reference: "resource:18" }],
            },
            {
              title: "History of Pregnancy",
              code: { coding: [{ system: "http://loinc.org", code: "10162-6", display: "History of pregnancies Narrative" }] },
              text: div("<ul><li>Pregnancy status: Pregnant (EDD 2026-10-15)</li></ul>"),
              entry: [{ reference: "resource:19" }],
            },
            {
              title: "Advance Directives",
              code: { coding: [{ system: "http://loinc.org", code: "42348-3", display: "Advance Healthcare Directives" }] },
              text: div("<ul><li>Do Not Resuscitate</li></ul>"),
              entry: [{ reference: "resource:20" }],
            },
            {
              title: "Alerts",
              code: { coding: [{ system: "http://loinc.org", code: "104605-1", display: "Alert" }] },
              text: div("<ul><li>Fall risk</li></ul>"),
              entry: [{ reference: "resource:21" }],
            },
          ],
        },
      },
      // 1: Patient (with identifier.system + value)
      {
        fullUrl: "resource:1",
        resource: {
          resourceType: "Patient",
          id: "1",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-patient`] },
          identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5", value: "MRN-8841209" }],
          name: [{ family: "Martinez", given: ["Elena"] }],
          gender: "female",
          birthDate: "1990-08-19",
        },
      },
      // 2: Author/Custodian Organization
      {
        fullUrl: "resource:2",
        resource: {
          resourceType: "Organization",
          id: "2",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-organization`] },
          name: "Mass General Brigham Primary Care",
          address: [{ country: "US" }],
        },
      },
      // 3: AllergyIntolerance (confirmed + active + reaction with manifestation)
      {
        fullUrl: "resource:3",
        resource: {
          resourceType: "AllergyIntolerance",
          id: "3",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-allergy-intolerance`] },
          clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active" }] },
          verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "confirmed" }] },
          type: "allergy",
          category: ["medication"],
          criticality: "high",
          code: { coding: [{ system: "http://snomed.info/sct", code: "764146007", display: "Penicillin" }] },
          patient: { reference: "resource:1" },
          onsetDateTime: "2008-05-12",
          reaction: [
            {
              manifestation: [{ coding: [{ system: "http://snomed.info/sct", code: "39579001", display: "Anaphylaxis" }] }],
              severity: "severe",
            },
          ],
        },
      },
      // 4: MedicationStatement with top-level Medication reference
      {
        fullUrl: "resource:4",
        resource: {
          resourceType: "MedicationStatement",
          id: "4",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-medication-statement`] },
          status: "active",
          medicationReference: { reference: "resource:5" },
          subject: { reference: "resource:1" },
          effectivePeriod: { start: "2020-03-01" },
          dosage: [
            {
              text: "500 mg twice daily with meals",
              asNeededBoolean: false,
              route: { coding: [{ system: "http://standardterms.edqm.eu", code: "20053000", display: "Oral use" }] },
              doseAndRate: [{ doseQuantity: { value: 500, unit: "mg", system: "http://unitsofmeasure.org", code: "mg" } }],
            },
          ],
        },
      },
      // 5: Top-level Medication entry (Metformin)
      {
        fullUrl: "resource:5",
        resource: {
          resourceType: "Medication",
          id: "5",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-medication`] },
          code: { coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "861007", display: "metformin hydrochloride 500 MG Oral Tablet" }] },
          form: { coding: [{ system: "http://standardterms.edqm.eu", code: "10219000", display: "Tablet" }] },
        },
      },
      // 6: MedicationStatement with unknown effective date (data-absent-reason)
      {
        fullUrl: "resource:6",
        resource: {
          resourceType: "MedicationStatement",
          id: "6",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-medication-statement`] },
          status: "active",
          medicationCodeableConcept: { coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "314076", display: "lisinopril 10 MG Oral Tablet" }] },
          subject: { reference: "resource:1" },
          _effectiveDateTime: { extension: DAR_UNKNOWN_EXT },
        },
      },
      // 7: Condition (active + recordedDate)
      {
        fullUrl: "resource:7",
        resource: {
          resourceType: "Condition",
          id: "7",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-condition`] },
          clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
          verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }] },
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-category", code: "problem-list-item", display: "Problem List Item" }] }],
          severity: { coding: [{ system: "http://snomed.info/sct", code: "6736007", display: "Moderate severity" }] },
          code: { coding: [{ system: "http://snomed.info/sct", code: "44054006", display: "Diabetes mellitus type 2" }] },
          subject: { reference: "resource:1" },
          onsetDateTime: "2018-04-10",
          recordedDate: "2018-04-15",
        },
      },
      // 8: Immunization
      {
        fullUrl: "resource:8",
        resource: {
          resourceType: "Immunization",
          id: "8",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-immunization`] },
          status: "completed",
          vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "141", display: "Influenza, split virus, trivalent, preservative" }] },
          patient: { reference: "resource:1" },
          occurrenceDateTime: "2025-10-15",
          lotNumber: "FL2025A",
        },
      },
      // 9: Procedure
      {
        fullUrl: "resource:9",
        resource: {
          resourceType: "Procedure",
          id: "9",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-procedure`] },
          status: "completed",
          code: { coding: [{ system: "http://snomed.info/sct", code: "80146002", display: "Appendectomy" }] },
          subject: { reference: "resource:1" },
          performedDateTime: "1998-07-04",
        },
      },
      // 10: Lab Observation (performer org + referenceRange)
      {
        fullUrl: "resource:10",
        resource: {
          resourceType: "Observation",
          id: "10",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-lab`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory", display: "Laboratory" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-03-18",
          performer: [{ reference: "resource:2" }],
          valueQuantity: { value: 7.1, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
          interpretation: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", code: "H", display: "High" }] }],
          referenceRange: [
            {
              low: { value: 4.0, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
              high: { value: 5.6, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
            },
          ],
        },
      },
      // 11: Lab Observation (comparator > + data-absent-reason performer)
      {
        fullUrl: "resource:11",
        resource: {
          resourceType: "Observation",
          id: "11",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-lab`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory", display: "Laboratory" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "62238-1", display: "Glomerular filtration rate [Volume Rate/Area] in Serum, Plasma or Blood by Creatinine-based formula (CKD-EPI)/1.73 sq M" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-03-18",
          performer: [{ extension: DAR_UNKNOWN_EXT }],
          valueQuantity: { value: 60, comparator: ">", unit: "mL/min", system: "http://unitsofmeasure.org", code: "mL/min" },
        },
      },
      // 12: Radiology Observation (YYYY-MM-DD satisfies ips-1)
      {
        fullUrl: "resource:12",
        resource: {
          resourceType: "Observation",
          id: "12",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-radiology`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "imaging", display: "Imaging" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "36643-5", display: "XR Chest 2 Views" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-03-10",
          performer: [{ reference: "resource:2" }],
          valueString: "No acute cardiopulmonary process",
        },
      },
      // 13: Vital Sign - Heart Rate
      {
        fullUrl: "resource:13",
        resource: {
          resourceType: "Observation",
          id: "13",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-vital-sign`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs", display: "Vital Signs" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-04-02",
          valueQuantity: { value: 72, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
        },
      },
      // 14: Vital Sign - Blood Pressure panel (85354-9 with 2 components -> FHIR R4 bp)
      {
        fullUrl: "resource:14",
        resource: {
          resourceType: "Observation",
          id: "14",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-vital-sign`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs", display: "Vital Signs" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel with all children optional" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-04-02",
          component: [
            {
              code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
              valueQuantity: { value: 128, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
              valueQuantity: { value: 78, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
          ],
        },
      },
      // 15: Device
      {
        fullUrl: "resource:15",
        resource: {
          resourceType: "Device",
          id: "15",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-device`] },
          type: { coding: [{ system: "http://snomed.info/sct", code: "14106009", display: "Cardiac pacemaker" }] },
          patient: { reference: "resource:1" },
        },
      },
      // 16: DeviceUseStatement (unknown timing using IPS 2.0.1 data-absent-reason)
      {
        fullUrl: "resource:16",
        resource: {
          resourceType: "DeviceUseStatement",
          id: "16",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-device-use-statement`] },
          status: "active",
          subject: { reference: "resource:1" },
          _timingDateTime: { extension: DAR_UNKNOWN_EXT },
          device: { reference: "resource:15" },
        },
      },
      // 17: Social History - Tobacco Use
      {
        fullUrl: "resource:17",
        resource: {
          resourceType: "Observation",
          id: "17",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-tobacco-use`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "social-history", display: "Social History" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "72166-2", display: "Tobacco smoking status" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-04-02",
          valueCodeableConcept: { coding: [{ system: "http://snomed.info/sct", code: "266919005", display: "Never smoked tobacco" }] },
        },
      },
      // 18: Social History - Alcohol Use
      {
        fullUrl: "resource:18",
        resource: {
          resourceType: "Observation",
          id: "18",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-alcohol-use`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "social-history", display: "Social History" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "74013-4", display: "Alcoholic drinks per day" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-04-02",
          valueQuantity: { value: 0, unit: "/d", system: "http://unitsofmeasure.org", code: "/d" },
        },
      },
      // 19: Pregnancy Status (with hasMember linking to EDD at resource:27)
      {
        fullUrl: "resource:19",
        resource: {
          resourceType: "Observation",
          id: "19",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-pregnancy-status`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "exam", display: "Exam" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "82810-3", display: "Pregnancy status" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-04-02",
          valueCodeableConcept: { coding: [{ system: "http://loinc.org", code: "LA15173-0", display: "Pregnant" }] },
          hasMember: [{ reference: "resource:27" }],
        },
      },
      // 20: Consent (Advance Directive with policyRule -> satisfies R4 ppc-1)
      {
        fullUrl: "resource:20",
        resource: {
          resourceType: "Consent",
          id: "20",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-consent`] },
          status: "active",
          scope: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr", display: "Advanced Care Directive" }] },
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentcategorycodes", code: "dnr", display: "Do Not Resuscitate" }] }],
          patient: { reference: "resource:1" },
          dateTime: "2025-01-12",
          policyRule: { text: "Do not attempt resuscitation per signed MOLST" },
        },
      },
      // 21: Flag (Alert, status = active)
      {
        fullUrl: "resource:21",
        resource: {
          resourceType: "Flag",
          id: "21",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-flag`] },
          status: "active",
          code: { coding: [{ system: "http://snomed.info/sct", code: "129839007", display: "At risk for falls" }] },
          subject: { reference: "resource:1" },
          period: { start: "2025-11-01" },
        },
      },
      // 22: MedicationRequest (referencing top-level Medication resource:23)
      {
        fullUrl: "resource:22",
        resource: {
          resourceType: "MedicationRequest",
          id: "22",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-medication-request`] },
          status: "active",
          intent: "order",
          medicationReference: { reference: "resource:23" },
          subject: { reference: "resource:1" },
          authoredOn: "2026-03-01",
          dosageInstruction: [
            {
              text: "20 mg once daily at bedtime",
              asNeededBoolean: false,
              route: { coding: [{ system: "http://standardterms.edqm.eu", code: "20053000", display: "Oral use" }] },
              doseAndRate: [{ doseQuantity: { value: 20, unit: "mg", system: "http://unitsofmeasure.org", code: "mg" } }],
            },
          ],
        },
      },
      // 23: Top-level Medication entry (Atorvastatin, referenced by MedicationRequest)
      {
        fullUrl: "resource:23",
        resource: {
          resourceType: "Medication",
          id: "23",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-medication`] },
          code: { coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "617310", display: "atorvastatin 20 MG Oral Tablet" }] },
          form: { coding: [{ system: "http://standardterms.edqm.eu", code: "10219000", display: "Tablet" }] },
        },
      },
      // 24: AllergyIntolerance (refuted + inactive clinicalStatus per FHIR R4 ait-1)
      {
        fullUrl: "resource:24",
        resource: {
          resourceType: "AllergyIntolerance",
          id: "24",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-allergy-intolerance`] },
          clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "inactive" }] },
          verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "refuted" }] },
          type: "intolerance",
          code: { coding: [{ system: "http://snomed.info/sct", code: "111088007", display: "Latex" }] },
          patient: { reference: "resource:1" },
        },
      },
      // 25: Condition (resolved with abatementDateTime)
      {
        fullUrl: "resource:25",
        resource: {
          resourceType: "Condition",
          id: "25",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-condition`] },
          clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "resolved" }] },
          verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }] },
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-category", code: "problem-list-item", display: "Problem List Item" }] }],
          code: { coding: [{ system: "http://snomed.info/sct", code: "59621000", display: "Essential hypertension" }] },
          subject: { reference: "resource:1" },
          onsetDateTime: "2019-02-01",
          abatementDateTime: "2024-06-15",
        },
      },
      // 26: Vital Sign - Pulse Oximetry (multi-coding 2708-6 + 59408-5 -> FHIR R4 oxygensat)
      {
        fullUrl: "resource:26",
        resource: {
          resourceType: "Observation",
          id: "26",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-vital-sign`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs", display: "Vital Signs" }] }],
          code: {
            coding: [
              { system: "http://loinc.org", code: "2708-6", display: "Oxygen saturation in Arterial blood" },
              { system: "http://loinc.org", code: "59408-5", display: "Oxygen saturation in Arterial blood by Pulse oximetry" },
            ],
          },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-04-02",
          valueQuantity: { value: 98, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
        },
      },
      // 27: Pregnancy EDD (referenced by Pregnancy Status hasMember)
      {
        fullUrl: "resource:27",
        resource: {
          resourceType: "Observation",
          id: "27",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-observation-pregnancy-edd`] },
          status: "final",
          category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "exam", display: "Exam" }] }],
          code: { coding: [{ system: "http://loinc.org", code: "11778-8", display: "Delivery date Estimated" }] },
          subject: { reference: "resource:1" },
          effectiveDateTime: "2026-04-02",
          valueDateTime: "2026-10-15",
        },
      },
    ],
  };
}

function makeMinimalUrnUuidBundle(): Record<string, any> {
  const uComp = "urn:uuid:00000000-0000-4000-8000-000000000000";
  const uPat = "urn:uuid:00000000-0000-4000-8000-000000000001";
  const uOrg = "urn:uuid:00000000-0000-4000-8000-000000000002";
  const emptyReason = (code: string, display: string) => ({
    coding: [{ system: "http://terminology.hl7.org/CodeSystem/list-empty-reason", code, display }],
  });
  return {
    resourceType: "Bundle",
    meta: { profile: [`${SHC2_BASE}/shc2-ips-bundle`] },
    identifier: { system: "urn:ietf:rfc:3986", value: "urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" },
    type: "document",
    timestamp: "2026-04-02T00:00:00Z",
    entry: [
      {
        fullUrl: uComp,
        resource: {
          resourceType: "Composition",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-composition`] },
          status: "final",
          type: { coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }] },
          subject: { reference: uPat },
          date: "2026-04-02T00:00:00Z",
          author: [{ reference: uOrg }],
          title: "International Patient Summary",
          custodian: { reference: uOrg },
          section: [
            {
              title: "Allergies and Intolerances",
              code: { coding: [{ system: "http://loinc.org", code: "48765-2", display: "Allergies and adverse reactions Document" }] },
              text: div("No known allergies"),
              emptyReason: emptyReason("nilknown", "Nil Known"),
            },
            {
              title: "Medication List",
              code: { coding: [{ system: "http://loinc.org", code: "10160-0", display: "History of Medication use Narrative" }] },
              text: div("Medication list unavailable"),
              emptyReason: emptyReason("unavailable", "Unavailable"),
            },
            {
              title: "Problem List",
              code: { coding: [{ system: "http://loinc.org", code: "11450-4", display: "Problem list - Reported" }] },
              text: div("Problem list not asked"),
              emptyReason: emptyReason("notasked", "Not Asked"),
            },
          ],
        },
      },
      {
        fullUrl: uPat,
        resource: {
          resourceType: "Patient",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-patient`] },
          name: [{ family: "Doe", given: ["Jane"] }],
          gender: "female",
          birthDate: "1985-01-15",
        },
      },
      {
        fullUrl: uOrg,
        resource: {
          resourceType: "Organization",
          meta: { profile: [`${SHC2_BASE}/shc2-ips-organization`] },
          name: "Example Clinic",
        },
      },
    ],
  };
}

function makeProcedureDarAndConsentCodeBundle(): Record<string, any> {
  const b = makeMinimalUrnUuidBundle();
  const comp = b.entry[0].resource;
  const uPat = b.entry[1].fullUrl;
  const uProc = "urn:uuid:00000000-0000-4000-8000-000000000010";
  const uConsent1 = "urn:uuid:00000000-0000-4000-8000-000000000011";
  const uConsent2 = "urn:uuid:00000000-0000-4000-8000-000000000012";
  comp.section.push(
    {
      title: "History of Procedures",
      code: { coding: [{ system: "http://loinc.org", code: "47519-4", display: "History of Procedures Document" }] },
      text: div("<ul><li>Coronary artery stent placement</li></ul>"),
      entry: [{ reference: uProc }],
    },
    {
      title: "Advance Directives",
      code: { coding: [{ system: "http://loinc.org", code: "42348-3", display: "Advance Healthcare Directives" }] },
      text: div("<ul><li>Do Not Resuscitate</li><li>Research directive</li></ul>"),
      entry: [{ reference: uConsent1 }, { reference: uConsent2 }],
    },
  );
  b.entry.push(
    {
      fullUrl: uProc,
      resource: {
        resourceType: "Procedure",
        meta: { profile: [`${SHC2_BASE}/shc2-ips-procedure`] },
        status: "completed",
        code: { coding: [{ system: "http://snomed.info/sct", code: "36969009", display: "Placement of stent in coronary artery" }] },
        subject: { reference: uPat },
        _performedDateTime: { extension: DAR_UNKNOWN_EXT },
      },
    },
    {
      fullUrl: uConsent1,
      resource: {
        resourceType: "Consent",
        meta: { profile: [`${SHC2_BASE}/shc2-ips-consent`] },
        status: "active",
        scope: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr", display: "Advanced Care Directive" }] },
        category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentcategorycodes", code: "dnr", display: "Do Not Resuscitate" }] }],
        patient: { reference: uPat },
        dateTime: "2021-09-01",
        policyRule: { text: "Advance directive on file" },
        provision: {
          code: [{ coding: [{ system: "http://snomed.info/sct", code: "304253006", display: "Not for resuscitation" }] }],
        },
      },
    },
    {
      fullUrl: uConsent2,
      resource: {
        resourceType: "Consent",
        meta: { profile: [`${SHC2_BASE}/shc2-ips-consent`] },
        status: "active",
        scope: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr", display: "Advanced Care Directive" }] },
        category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentcategorycodes", code: "acd", display: "Advance Directive" }] }],
        patient: { reference: uPat },
        policy: [{ uri: "https://eur-lex.europa.eu/eli/reg/2016/679/oj" }],
        provision: {
          type: "deny",
          code: [{ coding: [{ system: "http://snomed.info/sct", code: "304253006", display: "Not for resuscitation" }] }],
        },
      },
    },
  );
  return b;
}

mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

const writeJson = (dir: string, name: string, obj: unknown) =>
  writeFileSync(join(dir, name), `${JSON.stringify(obj, null, 2)}\n`);

// Positive fixtures
const posComprehensive = makeComprehensiveBundle();
writeJson(POS_DIR, "pos-comprehensive-resource-n.json", posComprehensive);
writeJson(POS_DIR, "pos-minimal-empty-urn-uuid.json", makeMinimalUrnUuidBundle());
writeJson(POS_DIR, "pos-procedure-dar-and-consent-provision-code.json", makeProcedureDarAndConsentCodeBundle());

// Negative fixtures (13 targeted safety & closure violations)
const clone = (): Record<string, any> => JSON.parse(JSON.stringify(posComprehensive));

// 1. MedicationRequest accepted by Bundle slicing, rejected specifically for doNotPerform: true (0..0)
{
  const b = clone();
  b.entry[22].resource.doNotPerform = true;
  writeJson(NEG_DIR, "neg-medication-request-donotperform.json", b);
}

// 2. MedicationRequest status = "cancelled" rejected by Shc2IpsMedicationRequestStatusVS
{
  const b = clone();
  b.entry[22].resource.status = "cancelled";
  writeJson(NEG_DIR, "neg-medication-request-cancelled.json", b);
}

// 3. Second Patient entry rejected by Bundle.entry:patient 1..1
{
  const b = clone();
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "Patient",
      id: "99",
      meta: { profile: [`${SHC2_BASE}/shc2-ips-patient`] },
      name: [{ family: "Other", given: ["Bob"] }],
      gender: "male",
      birthDate: "1970-01-01",
    },
  });
  writeJson(NEG_DIR, "neg-two-patients.json", b);
}

// 4. Observation status = "entered-in-error" rejected by fixed #final
{
  const b = clone();
  b.entry[10].resource.status = "entered-in-error";
  writeJson(NEG_DIR, "neg-entered-in-error-obs.json", b);
}

// 5. Condition verificationStatus = "entered-in-error" rejected by Shc2IpsConditionVerificationStatusVS
{
  const b = clone();
  b.entry[7].resource.verificationStatus = {
    coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "entered-in-error" }],
  };
  delete b.entry[7].resource.clinicalStatus;
  writeJson(NEG_DIR, "neg-entered-in-error-cond.json", b);
}

// 6. Unsupported ImagingStudy entry rejected by Bundle.entry:imagingstudy 0..0
{
  const b = clone();
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "ImagingStudy",
      id: "99",
      status: "available",
      subject: { reference: "resource:1" },
    },
  });
  writeJson(NEG_DIR, "neg-imaging-study.json", b);
}

// 7. Unsupported Patient.telecom rejected by 0..0
{
  const b = clone();
  b.entry[1].resource.telecom = [{ system: "phone", value: "555-1234" }];
  writeJson(NEG_DIR, "neg-patient-telecom.json", b);
}

// 8. Unsupported AllergyIntolerance.note.authorString rejected by CloseNote
{
  const b = clone();
  b.entry[3].resource.note = [{ authorString: "Dr. House", text: "Patient carries EpiPen at all times" }];
  writeJson(NEG_DIR, "neg-allergy-note-author.json", b);
}

// 9. Contained resource rejected by contained 0..0 and shc2-bdl-no-contained
{
  const b = clone();
  b.entry[6].resource.contained = [{ resourceType: "Medication", id: "m1", code: { text: "Lisinopril" } }];
  writeJson(NEG_DIR, "neg-contained-resource.json", b);
}

// 10. Unsupported Plan of Care section rejected by sectionPlanOfCare 0..0
{
  const b = clone();
  b.entry[0].resource.section.push({
    title: "Plan of Care",
    code: { coding: [{ system: "http://loinc.org", code: "18776-5" }] },
    text: div("Follow up in 3 months"),
  });
  writeJson(NEG_DIR, "neg-plan-of-care-section.json", b);
}

// 11. Primitive extension on _status rejected by shc2-bdl-no-ext
{
  const b = clone();
  b.entry[10].resource._status = {
    extension: [{ url: "https://example.org/ext/hidden-flag", valueString: "secret" }],
  };
  writeJson(NEG_DIR, "neg-primitive-extension.json", b);
}

// 12. Flag status = "inactive" rejected by fixed #active
{
  const b = clone();
  b.entry[21].resource.status = "inactive";
  writeJson(NEG_DIR, "neg-inactive-flag.json", b);
}

// 13. Dangling internal reference rejected by shc2-bdl-refs-resolve
{
  const b = clone();
  b.entry[7].resource.subject = { reference: "Patient/nobody" };
  writeJson(NEG_DIR, "neg-dangling-reference.json", b);
}

// 14. Empty Consent.provision rejected by shc2-ips-consent-provision-nonempty
{
  const b = clone();
  b.entry[20].resource.provision = {};
  writeJson(NEG_DIR, "neg-empty-consent-provision.json", b);
}

console.log("Generated 3 positive + 14 negative fixtures under", join(HERE, "fixtures"));
