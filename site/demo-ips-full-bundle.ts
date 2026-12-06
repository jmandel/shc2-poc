/**
 * demo-ips-full-bundle.ts — Constructs the full-fledged longitudinal EHR HL7 FHIR R4 IPS
 * Document Bundle for Elena Rosa Martinez (DOB 1954-08-19, MRN-8841209, Mass General Brigham).
 *
 * 100% clinically consistent with `codecs/ips-full/examples/us-polypharmacy-ips.model.json`
 * (same patient, allergies, problems, active medications, 2026-03-28 labs, 2026-04-02 vitals,
 * immunizations, procedures, social history, advance directive, and anticoagulation alert)
 * while expanding it into a rich longitudinal EHR IPS Bundle (~85–110 KB, ~85–95 resources)
 * showcasing the "Great Offline -> Even Better Online" progressive enhancement story.
 */

const IPS_BUNDLE_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips";
const IPS_COMP_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips";
const IPS_PATIENT_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Patient-uv-ips";
const IPS_ORG_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Organization-uv-ips";
const IPS_PRAC_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Practitioner-uv-ips";
const IPS_ALLERGY_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/AllergyIntolerance-uv-ips";
const IPS_COND_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Condition-uv-ips";
const IPS_MEDSTMT_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/MedicationStatement-uv-ips";
const IPS_MED_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Medication-uv-ips";
const IPS_LAB_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-results-laboratory-pathology-uv-ips";
const IPS_IMM_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Immunization-uv-ips";
const IPS_PROC_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Procedure-uv-ips";
const IPS_FLAG_PROFILE = "http://hl7.org/fhir/uv/ips/StructureDefinition/Flag-alert-uv-ips";

const SCT = "http://snomed.info/sct";
const LOINC = "http://loinc.org";
const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const ICD10 = "http://hl7.org/fhir/sid/icd-10-cm";
const EDQM = "http://standardterms.edqm.eu";
const CVX = "http://hl7.org/fhir/sid/cvx";
const HCPCS = "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets";
const UCUM = "http://unitsofmeasure.org";
const OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
const INTERP_SYS = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
const ALLERGY_CLIN = "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
const COND_CAT = "http://terminology.hl7.org/CodeSystem/condition-category";
const COND_CLIN = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER = "http://terminology.hl7.org/CodeSystem/condition-ver-status";

const INTERP_DISPLAY: Record<string, string> = {
  H: "High",
  HH: "Critical high",
  L: "Low",
  LL: "Critical low",
  N: "Normal",
  A: "Abnormal",
};

interface LabSpec {
  id: string;
  code: string;
  display: string;
  date: string;
  value: number;
  unit: string;
  ucumCode?: string;
  interp: "H" | "L" | "N";
  refText?: string;
  low?: number;
  high?: number;
}

interface VitalSpec {
  id: string;
  code: string;
  display: string;
  date: string;
  value: number;
  unit: string;
}

interface MedSpec {
  id: string;
  rxnorm: string;
  display: string;
  formCode: string;
  formDisplay: string;
  status: "active" | "stopped";
  doseValue: number;
  doseUnit: string;
  dosageText: string;
  start: string;
  end?: string;
  prescriberRef: string;
  note: string;
}

function makeLabObs(spec: LabSpec, patRef: string, orgRef: string): any {
  const obs: any = {
    resourceType: "Observation",
    id: spec.id,
    meta: { profile: [IPS_LAB_PROFILE] },
    status: "final",
    category: [
      {
        coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }],
      },
    ],
    code: {
      coding: [{ system: LOINC, code: spec.code, display: spec.display }],
    },
    subject: { reference: patRef },
    effectiveDateTime: spec.date,
    performer: [{ reference: orgRef }],
    valueQuantity: {
      value: spec.value,
      unit: spec.unit,
      system: UCUM,
      code: spec.ucumCode ?? spec.unit,
    },
    interpretation: [
      {
        coding: [
          {
            system: INTERP_SYS,
            code: spec.interp,
            display: INTERP_DISPLAY[spec.interp],
          },
        ],
      },
    ],
  };
  if (spec.refText || spec.low != null || spec.high != null) {
    const rr: any = {};
    if (spec.low != null) {
      rr.low = { value: spec.low, unit: spec.unit, system: UCUM, code: spec.ucumCode ?? spec.unit };
    }
    if (spec.high != null) {
      rr.high = { value: spec.high, unit: spec.unit, system: UCUM, code: spec.ucumCode ?? spec.unit };
    }
    if (spec.refText) rr.text = spec.refText;
    obs.referenceRange = [rr];
  }
  return obs;
}

function makeVitalObs(spec: VitalSpec, patRef: string, pracRef: string): any {
  return {
    resourceType: "Observation",
    id: spec.id,
    status: "final",
    category: [
      {
        coding: [{ system: OBS_CAT, code: "vital-signs", display: "Vital Signs" }],
      },
    ],
    code: {
      coding: [{ system: LOINC, code: spec.code, display: spec.display }],
    },
    subject: { reference: patRef },
    effectiveDateTime: spec.date,
    performer: [{ reference: pracRef }],
    valueQuantity: {
      value: spec.value,
      unit: spec.unit,
      system: UCUM,
      code: spec.unit,
    },
  };
}

function makeMedStmt(spec: MedSpec, patRef: string): any {
  const res: any = {
    resourceType: "MedicationStatement",
    id: spec.id,
    meta: { profile: [IPS_MEDSTMT_PROFILE] },
    contained: [
      {
        resourceType: "Medication",
        id: "med",
        meta: { profile: [IPS_MED_PROFILE] },
        code: {
          coding: [{ system: RXNORM, code: spec.rxnorm, display: spec.display }],
        },
        form: {
          coding: [{ system: EDQM, code: spec.formCode, display: spec.formDisplay }],
        },
      },
    ],
    status: spec.status,
    medicationReference: { reference: "#med" },
    subject: { reference: patRef },
    effectivePeriod: spec.end ? { start: spec.start, end: spec.end } : { start: spec.start },
    informationSource: { reference: spec.prescriberRef },
    dosage: [
      {
        text: spec.dosageText,
        route: {
          coding: [{ system: EDQM, code: "20053000", display: "Oral use" }],
        },
        doseAndRate: [
          {
            doseQuantity: {
              value: spec.doseValue,
              unit: spec.doseUnit,
              system: UCUM,
              code: spec.doseUnit,
            },
          },
        ],
      },
    ],
    note: [{ text: spec.note }],
  };
  return res;
}

/**
 * Builds a complete, self-consistent HL7 FHIR R4 Longitudinal EHR IPS Document Bundle for
 * Elena Rosa Martinez (DOB 1954-08-19, MRN-8841209), expanding the offline `ips-full`
 * snapshot (`us-polypharmacy-ips`) with 3-year longitudinal lab & vital trajectories,
 * structured DiagnosticReports (Echo, 12-Lead ECG, Chest X-Ray), full medication history
 * with prescriber clinical rationale & discontinued meds, 8-dose immunization history,
 * expanded procedures & screenings, clinician notes, blood group, Practitioner/Organization
 * details, and an active CarePlan.
 */
export function buildFullLongitudinalIpsBundle(_offlineIpsBundle?: any): any {
  const patRef = "Patient/elena-martinez";
  const pracPcpRef = "Practitioner/dr-hannah-chen";
  const pracCardRef = "Practitioner/dr-marcus-webb";
  const orgPcpRef = "Organization/mgb-primary-care";
  const orgCardRef = "Organization/mgb-cardiology";
  const orgHieRef = "Organization/mgb-hie";

  // ---------------------------------------------------------------------------
  // 1. Patient, Practitioners & Organizations
  // ---------------------------------------------------------------------------
  const patient = {
    resourceType: "Patient",
    id: "elena-martinez",
    meta: { profile: [IPS_PATIENT_PROFILE] },
    identifier: [
      {
        use: "usual",
        type: {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/v2-0203",
              code: "MR",
              display: "Medical record number",
            },
          ],
        },
        system: "urn:oid:2.16.840.1.113883.3.1579.7277837785.1.300",
        value: "MRN-8841209",
      },
    ],
    active: true,
    name: [
      {
        use: "official",
        family: "Martinez",
        given: ["Elena", "Rosa"],
      },
    ],
    telecom: [
      { system: "phone", value: "+1-617-555-0194", use: "mobile" },
      { system: "email", value: "elena.martinez.demo@example.org", use: "home" },
    ],
    gender: "female",
    birthDate: "1954-08-19",
    address: [
      {
        use: "home",
        line: ["248 Commonwealth Ave, Apt 4B"],
        city: "Boston",
        state: "MA",
        postalCode: "02116",
        country: "US",
      },
    ],
    communication: [
      {
        language: {
          coding: [{ system: "urn:ietf:bcp:47", code: "en", display: "English" }],
        },
        preferred: true,
      },
    ],
    generalPractitioner: [{ reference: pracPcpRef, display: "Dr. Hannah Chen, MD" }],
    managingOrganization: { reference: orgPcpRef, display: "Mass General Brigham Primary Care" },
  };

  const pracPcp = {
    resourceType: "Practitioner",
    id: "dr-hannah-chen",
    meta: { profile: [IPS_PRAC_PROFILE] },
    identifier: [{ system: "http://hl7.org/fhir/sid/us-npi", value: "1487629104" }],
    active: true,
    name: [{ use: "official", prefix: ["Dr."], given: ["Hannah"], family: "Chen", suffix: ["MD"] }],
    telecom: [{ system: "phone", value: "+1-617-555-0140", use: "work" }],
    qualification: [
      {
        code: {
          coding: [{ system: SCT, code: "419772000", display: "Family / Internal Medicine Primary Care" }],
          text: "Board Certified Internal Medicine · Primary Care",
        },
      },
    ],
  };

  const pracCard = {
    resourceType: "Practitioner",
    id: "dr-marcus-webb",
    meta: { profile: [IPS_PRAC_PROFILE] },
    identifier: [{ system: "http://hl7.org/fhir/sid/us-npi", value: "1922418357" }],
    active: true,
    name: [{ use: "official", prefix: ["Dr."], given: ["Marcus"], family: "Webb", suffix: ["MD", "FACC"] }],
    telecom: [{ system: "phone", value: "+1-617-555-0182", use: "work" }],
    qualification: [
      {
        code: {
          coding: [{ system: SCT, code: "394579002", display: "Cardiology" }],
          text: "Board Certified Cardiovascular Disease & Structural Heart",
        },
      },
    ],
  };

  const orgPcp = {
    resourceType: "Organization",
    id: "mgb-primary-care",
    meta: { profile: [IPS_ORG_PROFILE] },
    active: true,
    name: "Mass General Brigham Primary Care",
    telecom: [{ system: "phone", value: "+1-617-555-0140", use: "work" }],
    address: [{ line: ["55 Fruit St, Yawkey Center Suite 4B"], city: "Boston", state: "MA", postalCode: "02114", country: "US" }],
  };

  const orgCard = {
    resourceType: "Organization",
    id: "mgb-cardiology",
    meta: { profile: [IPS_ORG_PROFILE] },
    active: true,
    name: "Mass General Brigham Cardiology",
    telecom: [{ system: "phone", value: "+1-617-555-0180", use: "work" }],
    address: [{ line: ["55 Fruit St, Corrigan Minehan Heart Center"], city: "Boston", state: "MA", postalCode: "02114", country: "US" }],
  };

  const orgHie = {
    resourceType: "Organization",
    id: "mgb-hie",
    meta: { profile: [IPS_ORG_PROFILE] },
    active: true,
    name: "Mass General Brigham Health Information Exchange",
    address: [{ city: "Boston", state: "MA", country: "US" }],
  };

  // ---------------------------------------------------------------------------
  // 2. Allergies & Intolerances (exact match to offline + rich clinician notes)
  // ---------------------------------------------------------------------------
  const allergies = [
    {
      resourceType: "AllergyIntolerance",
      id: "allergy-penicillin",
      meta: { profile: [IPS_ALLERGY_PROFILE] },
      clinicalStatus: { coding: [{ system: ALLERGY_CLIN, code: "active", display: "Active" }] },
      verificationStatus: {
        coding: [
          { system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "confirmed", display: "Confirmed" },
        ],
      },
      type: "allergy",
      category: ["medication"],
      criticality: "high",
      code: { coding: [{ system: SCT, code: "764146007", display: "Penicillin" }] },
      patient: { reference: patRef },
      onsetDateTime: "2008",
      recorder: { reference: pracPcpRef },
      reaction: [
        {
          manifestation: [{ coding: [{ system: SCT, code: "39579001", display: "Anaphylaxis" }] }],
          description: "Severe systemic anaphylaxis with laryngeal edema, urticaria, and hypotension requiring IM epinephrine in ED.",
          severity: "severe",
        },
      ],
      note: [
        {
          authorReference: { reference: pracPcpRef },
          time: "2026-03-10",
          text: "1998 childhood penicillin urticaria; 2008 severe IgE-mediated anaphylaxis after oral amoxicillin requiring ED IM epinephrine 0.3 mg. Strict lifelong avoidance of penicillins and beta-lactamase inhibitor combinations.",
        },
      ],
    },
    {
      resourceType: "AllergyIntolerance",
      id: "allergy-contrast",
      meta: { profile: [IPS_ALLERGY_PROFILE] },
      clinicalStatus: { coding: [{ system: ALLERGY_CLIN, code: "active", display: "Active" }] },
      verificationStatus: {
        coding: [
          { system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "confirmed", display: "Confirmed" },
        ],
      },
      type: "allergy",
      category: ["medication"],
      criticality: "high",
      code: { coding: [{ system: SCT, code: "426722004", display: "Iodinated contrast media" }] },
      patient: { reference: patRef },
      onsetDateTime: "2021-11",
      recorder: { reference: pracCardRef },
      reaction: [
        {
          manifestation: [{ coding: [{ system: SCT, code: "271807003", display: "Eruption" }] }],
          description: "Diffuse pruritic morbilliform and urticarial eruption with facial flushing 45 minutes post-IV iohexol.",
          severity: "moderate",
        },
      ],
      note: [
        {
          authorReference: { reference: pracCardRef },
          time: "2025-11-18",
          text: "Occurred during Nov 2021 CT angiography; resolved with IV diphenhydramine and methylprednisolone. Avoid iodinated contrast (also CKD Stage 3a); if clinically essential, use iso-osmolar non-ionic agent with 13-hour prednisone + diphenhydramine premedication and isotonic hydration.",
        },
      ],
    },
  ];

  // ---------------------------------------------------------------------------
  // 3. Conditions / Problem List (exact 6 offline conditions + clinician notes)
  // ---------------------------------------------------------------------------
  const conditions = [
    {
      resourceType: "Condition",
      id: "cond-t2dm",
      meta: { profile: [IPS_COND_PROFILE] },
      clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
      verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      severity: { coding: [{ system: SCT, code: "6736007", display: "Moderate severity" }] },
      code: {
        coding: [
          { system: SCT, code: "44054006", display: "Type 2 diabetes mellitus" },
          { system: ICD10, code: "E11.65", display: "Type 2 diabetes mellitus with hyperglycemia" },
        ],
      },
      subject: { reference: patRef },
      onsetDateTime: "2016-03",
      recorder: { reference: pracPcpRef },
      note: [
        {
          text: "HbA1c improved steadily from 8.6% (Sep 2023) to 7.4% (Mar 2026) after discontinuing glipizide and starting empagliflozin 10 mg daily alongside metformin 500 mg BID. Target HbA1c < 7.0%; no diabetic retinopathy on Sep 2025 dilated exam; foot exam intact Mar 2026.",
        },
      ],
    },
    {
      resourceType: "Condition",
      id: "cond-htn",
      meta: { profile: [IPS_COND_PROFILE] },
      clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
      verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      code: {
        coding: [
          { system: SCT, code: "38341003", display: "Hypertensive disorder" },
          { system: ICD10, code: "I10", display: "Essential (primary) hypertension" },
        ],
      },
      subject: { reference: patRef },
      onsetDateTime: "2012",
      recorder: { reference: pracPcpRef },
      note: [
        {
          text: "Well-controlled on lisinopril 10 mg daily with home BP readings 126–134/74–80 mmHg (clinic 134/78 mmHg on 2026-04-02, improved from 142/84 mmHg in Oct 2024). Goal < 130/80 mmHg for T2DM + CKD.",
        },
      ],
    },
    {
      resourceType: "Condition",
      id: "cond-afib",
      meta: { profile: [IPS_COND_PROFILE] },
      clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
      verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      code: {
        coding: [
          { system: SCT, code: "49436004", display: "Atrial fibrillation" },
          { system: ICD10, code: "I48.91", display: "Unspecified atrial fibrillation" },
        ],
      },
      subject: { reference: patRef },
      onsetDateTime: "2021-11-04",
      recorder: { reference: pracCardRef },
      note: [
        {
          text: "Persistent atrial fibrillation, rate-controlled (resting HR 72 bpm on Mar 2026 12-lead ECG). CHA2DS2-VASc = 4 (Age 71, Female, HTN, T2DM); HAS-BLED = 2. Anticoagulated with apixaban 5 mg BID since Nov 2021 (switched from warfarin for labile INR); mild LA enlargement (LAVI 36 mL/m2) on Nov 2025 echo.",
        },
      ],
    },
    {
      resourceType: "Condition",
      id: "cond-ckd3a",
      meta: { profile: [IPS_COND_PROFILE] },
      clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
      verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      code: {
        coding: [
          { system: SCT, code: "709044004", display: "Chronic kidney disease" },
          { system: ICD10, code: "N18.31", display: "Chronic kidney disease, stage 3a" },
        ],
      },
      subject: { reference: patRef },
      onsetDateTime: "2022-06",
      recorder: { reference: pracPcpRef },
      note: [
        {
          text: "KDIGO stage G3aA2 diabetic/hypertensive nephropathy. Gradual eGFR trajectory 58 (Sep 2023) -> 48 mL/min/1.73m2 (Mar 2026); urine ACR 64 mg/g. On dual renoprotective therapy (lisinopril + empagliflozin). Avoid NSAIDs and iodinated contrast; monitor BMP & potassium q3mo.",
        },
      ],
    },
    {
      resourceType: "Condition",
      id: "cond-hyperlipidemia",
      meta: { profile: [IPS_COND_PROFILE] },
      clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
      verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      code: {
        coding: [{ system: ICD10, code: "E78.5", display: "Hyperlipidemia, unspecified" }],
      },
      subject: { reference: patRef },
      onsetDateTime: "2015",
      recorder: { reference: pracPcpRef },
      note: [
        {
          text: "At high-risk ASCVD LDL target (< 70 mg/dL) on atorvastatin 40 mg QHS; LDL decreased from 89 mg/dL (Mar 2024) to 68 mg/dL (Mar 2026), HDL 52 mg/dL, triglycerides 130 mg/dL. Tolerating statin without myalgias or transaminitis.",
        },
      ],
    },
    {
      resourceType: "Condition",
      id: "cond-mrsa-wound",
      meta: { profile: [IPS_COND_PROFILE] },
      clinicalStatus: { coding: [{ system: COND_CLIN, code: "resolved", display: "Resolved" }] },
      verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      code: {
        coding: [{ system: SCT, code: "308155002", display: "MRSA infection of postoperative wound" }],
      },
      subject: { reference: patRef },
      onsetDateTime: "2023-09-12",
      abatementDateTime: "2023-10-18",
      recorder: { reference: pracCardRef },
      note: [
        {
          text: "Superficial right femoral vascular access-site wound infection 2 weeks after Aug 2023 TAVI; swab positive for MRSA. Treated with 48h IV vancomycin followed by 14-day oral doxycycline (penicillin-allergic). Complete resolution confirmed Oct 2023 with clear follow-up chest X-ray and sterile blood cultures.",
        },
      ],
    },
  ];

  // ---------------------------------------------------------------------------
  // 4. Medications (5 active matching offline + 3 historical stopped meds)
  // ---------------------------------------------------------------------------
  const medSpecs: MedSpec[] = [
    {
      id: "med-metformin",
      rxnorm: "861007",
      display: "metformin hydrochloride 500 MG Oral Tablet",
      formCode: "10219000",
      formDisplay: "Tablet",
      status: "active",
      doseValue: 500,
      doseUnit: "mg",
      dosageText: "500 mg by mouth twice daily with meals (BID with meals)",
      start: "2016-03-15",
      prescriberRef: pracPcpRef,
      note: "Renal dosing verified (eGFR 48 mL/min/1.73m2 >= 45; safe at 1,000 mg/day total). Hold 48h if acute illness or contrast procedure; B12 normal (485 pg/mL).",
    },
    {
      id: "med-lisinopril",
      rxnorm: "314076",
      display: "lisinopril 10 MG Oral Tablet",
      formCode: "10219000",
      formDisplay: "Tablet",
      status: "active",
      doseValue: 10,
      doseUnit: "mg",
      dosageText: "10 mg by mouth once daily in the morning (QD)",
      start: "2012-05-01",
      prescriberRef: pracPcpRef,
      note: "Dual indication: hypertension & proteinuric CKD Stage 3a renoprotection (UACR 64 mg/g). Serum K+ stable at 4.6 mmol/L; no cough or angioedema.",
    },
    {
      id: "med-atorvastatin",
      rxnorm: "617311",
      display: "atorvastatin 40 MG Oral Tablet",
      formCode: "10221000",
      formDisplay: "Film-coated tablet",
      status: "active",
      doseValue: 40,
      doseUnit: "mg",
      dosageText: "40 mg by mouth once daily at bedtime (QHS)",
      start: "2015-02-10",
      prescriberRef: pracPcpRef,
      note: "High-intensity statin for T2DM + structural heart disease / ASCVD risk reduction. LDL 68 mg/dL (at goal < 70); AST/ALT normal (22/26 U/L).",
    },
    {
      id: "med-apixaban",
      rxnorm: "1364445",
      display: "apixaban 5 MG Oral Tablet",
      formCode: "10221000",
      formDisplay: "Film-coated tablet",
      status: "active",
      doseValue: 5,
      doseUnit: "mg",
      dosageText: "5 mg by mouth twice daily, 12 hours apart (BID)",
      start: "2021-11-05",
      prescriberRef: pracCardRef,
      note: "Full-dose anticoagulation for persistent Afib (CHA2DS2-VASc = 4). Meets 0/3 ABC dose-reduction criteria (age 71 < 80, weight 74.2 kg > 60, Cr 1.32 < 1.5 mg/dL). Verify renal function q3mo; do not abruptly discontinue.",
    },
    {
      id: "med-empagliflozin",
      rxnorm: "1545658",
      display: "empagliflozin 10 MG Oral Tablet",
      formCode: "10221000",
      formDisplay: "Film-coated tablet",
      status: "active",
      doseValue: 10,
      doseUnit: "mg",
      dosageText: "10 mg by mouth once daily in the morning (QD)",
      start: "2023-01-18",
      prescriberRef: pracPcpRef,
      note: "Cardiorenal protection (SGLT2 inhibitor for T2DM + CKD Stage 3a + HFpEF prevention). Replaced glipizide in Jan 2023; drove 1.2% HbA1c reduction without hypoglycemia. Hold 3 days before major surgery.",
    },
    {
      id: "med-glipizide-stopped",
      rxnorm: "310489",
      display: "glipizide 5 MG Oral Tablet",
      formCode: "10219000",
      formDisplay: "Tablet",
      status: "stopped",
      doseValue: 5,
      doseUnit: "mg",
      dosageText: "5 mg by mouth once daily before breakfast (stopped 2023-01-18)",
      start: "2019-04-10",
      end: "2023-01-18",
      prescriberRef: pracPcpRef,
      note: "Discontinued 2023-01-18 due to recurrent symptomatic hypoglycemia (home glucose 54–62 mg/dL) in setting of declining eGFR; transitioned to empagliflozin 10 mg daily.",
    },
    {
      id: "med-warfarin-stopped",
      rxnorm: "855332",
      display: "warfarin sodium 5 MG Oral Tablet",
      formCode: "10219000",
      formDisplay: "Tablet",
      status: "stopped",
      doseValue: 5,
      doseUnit: "mg",
      dosageText: "5 mg by mouth once daily adjusted to INR 2.0–3.0 (stopped 2021-11-05)",
      start: "2020-06-15",
      end: "2021-11-05",
      prescriberRef: pracCardRef,
      note: "Discontinued 2021-11-05 due to labile INR (subtherapeutic 1.4 to supratherapeutic 3.8, TTR 48%) and transitioned to apixaban 5 mg BID upon confirmation of persistent atrial fibrillation.",
    },
    {
      id: "med-aspirin-stopped",
      rxnorm: "308416",
      display: "aspirin 81 MG Delayed Release Oral Tablet",
      formCode: "10221000",
      formDisplay: "Film-coated tablet",
      status: "stopped",
      doseValue: 81,
      doseUnit: "mg",
      dosageText: "81 mg by mouth once daily (stopped 2021-11-05)",
      start: "2015-02-10",
      end: "2021-11-05",
      prescriberRef: pracCardRef,
      note: "Discontinued 2021-11-05 when initiating full-dose apixaban 5 mg BID to avoid excess GI/major bleeding risk (no recent coronary stenting; TAVI managed on OAC monotherapy).",
    },
  ];
  const medications = medSpecs.map((s) => makeMedStmt(s, patRef));

  // ---------------------------------------------------------------------------
  // 5. Blood Group Observation (illuminates emergency blood group badge!)
  // ---------------------------------------------------------------------------
  const bloodGroupObs = {
    resourceType: "Observation",
    id: "obs-blood-group",
    meta: { profile: [IPS_LAB_PROFILE] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: {
      coding: [{ system: LOINC, code: "882-1", display: "ABO and Rh group [Type] in Blood" }],
    },
    subject: { reference: patRef },
    effectiveDateTime: "2023-08-15",
    performer: [{ reference: orgCardRef }],
    valueCodeableConcept: {
      coding: [{ system: SCT, code: "278149003", display: "O RhD positive" }],
      text: "O RhD positive",
    },
    note: [{ text: "Confirmed by MGB Blood Bank pre-TAVI type and screen (negative antibody screen)." }],
  };

  // ---------------------------------------------------------------------------
  // 6. 3-Year Longitudinal Lab History (2023–2026) — 42 Laboratory Observations
  //    Includes all 7 offline 2026-03-28 labs verbatim + 35 historical & CMP/CBC/lipid labs
  // ---------------------------------------------------------------------------
  const labSpecs: LabSpec[] = [
    // --- 2026-03-28 Core 7 labs (exact match to offline us-polypharmacy-ips) ---
    { id: "lab-hba1c-2026-03", code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood", date: "2026-03-28", value: 7.4, unit: "%", interp: "H", high: 5.6, refText: "< 5.7% normal; < 7.0% DM goal" },
    { id: "lab-cr-2026-03", code: "2160-0", display: "Creatinine [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 1.32, unit: "mg/dL", interp: "H", low: 0.6, high: 1.1, refText: "0.60–1.10 mg/dL" },
    { id: "lab-egfr-2026-03", code: "62238-1", display: "Glomerular filtration rate [Volume Rate/Area] in Serum, Plasma or Blood by Creatinine-based formula (CKD-EPI)/1.73 sq M", date: "2026-03-28", value: 48, unit: "mL/min/{1.73_m2}", interp: "L", low: 60, refText: ">= 60 mL/min/1.73m2" },
    { id: "lab-k-2026-03", code: "2823-3", display: "Potassium [Moles/volume] in Serum or Plasma", date: "2026-03-28", value: 4.6, unit: "mmol/L", interp: "N", low: 3.5, high: 5.1, refText: "3.5–5.1 mmol/L" },
    { id: "lab-na-2026-03", code: "2951-2", display: "Sodium [Moles/volume] in Serum or Plasma", date: "2026-03-28", value: 139, unit: "mmol/L", interp: "N", low: 136, high: 145, refText: "136–145 mmol/L" },
    { id: "lab-ldl-2026-03", code: "13457-7", display: "Cholesterol in LDL [Mass/volume] in Serum or Plasma by calculation", date: "2026-03-28", value: 68, unit: "mg/dL", interp: "N", high: 99, refText: "< 70 mg/dL high-risk target" },
    { id: "lab-hgb-2026-03", code: "718-7", display: "Hemoglobin [Mass/volume] in Blood", date: "2026-03-28", value: 12.6, unit: "g/dL", interp: "N", low: 12.0, high: 16.0, refText: "12.0–16.0 g/dL" },

    // --- 2026-03-28 Complete CMP, CBC, Lipid Panel, UACR & Specialty Biomarkers ---
    { id: "lab-glu-2026-03", code: "1558-6", display: "Fasting glucose [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 148, unit: "mg/dL", interp: "H", low: 70, high: 99, refText: "70–99 mg/dL fasting" },
    { id: "lab-bun-2026-03", code: "3094-0", display: "Urea nitrogen [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 24, unit: "mg/dL", interp: "H", low: 7, high: 20, refText: "7–20 mg/dL" },
    { id: "lab-cl-2026-03", code: "2075-0", display: "Chloride [Moles/volume] in Serum or Plasma", date: "2026-03-28", value: 103, unit: "mmol/L", interp: "N", low: 98, high: 107, refText: "98–107 mmol/L" },
    { id: "lab-co2-2026-03", code: "2028-9", display: "Carbon dioxide, total [Moles/volume] in Serum or Plasma", date: "2026-03-28", value: 24, unit: "mmol/L", interp: "N", low: 22, high: 29, refText: "22–29 mmol/L" },
    { id: "lab-ca-2026-03", code: "17861-6", display: "Calcium [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 9.4, unit: "mg/dL", interp: "N", low: 8.6, high: 10.2, refText: "8.6–10.2 mg/dL" },
    { id: "lab-ast-2026-03", code: "1920-8", display: "Aspartate aminotransferase [Enzymatic activity/volume] in Serum or Plasma", date: "2026-03-28", value: 22, unit: "U/L", interp: "N", low: 10, high: 35, refText: "10–35 U/L" },
    { id: "lab-alt-2026-03", code: "1742-6", display: "Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma", date: "2026-03-28", value: 26, unit: "U/L", interp: "N", low: 7, high: 35, refText: "7–35 U/L" },
    { id: "lab-alb-2026-03", code: "1751-7", display: "Albumin [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 4.1, unit: "g/dL", interp: "N", low: 3.5, high: 5.0, refText: "3.5–5.0 g/dL" },
    { id: "lab-wbc-2026-03", code: "6690-2", display: "Leukocytes [#/volume] in Blood by Automated count", date: "2026-03-28", value: 6.8, unit: "10*3/uL", interp: "N", low: 4.5, high: 11.0, refText: "4.5–11.0 x10^3/uL" },
    { id: "lab-hct-2026-03", code: "4544-3", display: "Hematocrit [Volume Fraction] of Blood by Automated count", date: "2026-03-28", value: 38.2, unit: "%", interp: "N", low: 36.0, high: 46.0, refText: "36.0–46.0%" },
    { id: "lab-plt-2026-03", code: "777-3", display: "Platelets [#/volume] in Blood by Automated count", date: "2026-03-28", value: 228, unit: "10*3/uL", interp: "N", low: 150, high: 400, refText: "150–400 x10^3/uL" },
    { id: "lab-bnp-2026-03", code: "30934-4", display: "Natriuretic peptide B [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 142, unit: "pg/mL", interp: "H", high: 100, refText: "< 100 pg/mL (mildly elevated in Afib/CKD)" },
    { id: "lab-tsh-2026-03", code: "3016-3", display: "Thyrotropin [Units/volume] in Serum or Plasma", date: "2026-03-28", value: 2.1, unit: "mIU/L", interp: "N", low: 0.4, high: 4.0, refText: "0.4–4.0 mIU/L" },
    { id: "lab-b12-2026-03", code: "2132-9", display: "Cobalamin (Vitamin B12) [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 485, unit: "pg/mL", interp: "N", low: 232, high: 1245, refText: "232–1245 pg/mL" },
    { id: "lab-uacr-2026-03", code: "9318-7", display: "Albumin/Creatinine [Mass Ratio] in Urine", date: "2026-03-28", value: 64, unit: "mg/g", interp: "H", high: 30, refText: "< 30 mg/g (A2 moderately increased)" },
    { id: "lab-tchol-2026-03", code: "2093-3", display: "Cholesterol [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 146, unit: "mg/dL", interp: "N", high: 199, refText: "< 200 mg/dL" },
    { id: "lab-hdl-2026-03", code: "2085-9", display: "Cholesterol in HDL [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 52, unit: "mg/dL", interp: "N", low: 50, refText: ">= 50 mg/dL" },
    { id: "lab-tg-2026-03", code: "2571-8", display: "Triglyceride [Mass/volume] in Serum or Plasma", date: "2026-03-28", value: 130, unit: "mg/dL", interp: "N", high: 149, refText: "< 150 mg/dL" },

    // --- 2025-09-22 Longitudinal Trajectory ---
    { id: "lab-hba1c-2025-09", code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood", date: "2025-09-22", value: 7.6, unit: "%", interp: "H", high: 5.6, refText: "< 5.7% normal" },
    { id: "lab-cr-2025-09", code: "2160-0", display: "Creatinine [Mass/volume] in Serum or Plasma", date: "2025-09-22", value: 1.28, unit: "mg/dL", interp: "H", low: 0.6, high: 1.1, refText: "0.60–1.10 mg/dL" },
    { id: "lab-egfr-2025-09", code: "62238-1", display: "Glomerular filtration rate [Volume Rate/Area] in Serum, Plasma or Blood by Creatinine-based formula (CKD-EPI)/1.73 sq M", date: "2025-09-22", value: 50, unit: "mL/min/{1.73_m2}", interp: "L", low: 60, refText: ">= 60 mL/min/1.73m2" },
    { id: "lab-uacr-2025-09", code: "9318-7", display: "Albumin/Creatinine [Mass Ratio] in Urine", date: "2025-09-22", value: 58, unit: "mg/g", interp: "H", high: 30, refText: "< 30 mg/g" },

    // --- 2024-10-10 Longitudinal Trajectory ---
    { id: "lab-hba1c-2024-10", code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood", date: "2024-10-10", value: 7.8, unit: "%", interp: "H", high: 5.6, refText: "< 5.7% normal" },
    { id: "lab-cr-2024-10", code: "2160-0", display: "Creatinine [Mass/volume] in Serum or Plasma", date: "2024-10-10", value: 1.24, unit: "mg/dL", interp: "H", low: 0.6, high: 1.1, refText: "0.60–1.10 mg/dL" },
    { id: "lab-egfr-2024-10", code: "62238-1", display: "Glomerular filtration rate [Volume Rate/Area] in Serum, Plasma or Blood by Creatinine-based formula (CKD-EPI)/1.73 sq M", date: "2024-10-10", value: 52, unit: "mL/min/{1.73_m2}", interp: "L", low: 60, refText: ">= 60 mL/min/1.73m2" },

    // --- 2024-03-18 Longitudinal Trajectory + Prior Lipid Panel ---
    { id: "lab-hba1c-2024-03", code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood", date: "2024-03-18", value: 8.1, unit: "%", interp: "H", high: 5.6, refText: "< 5.7% normal" },
    { id: "lab-cr-2024-03", code: "2160-0", display: "Creatinine [Mass/volume] in Serum or Plasma", date: "2024-03-18", value: 1.18, unit: "mg/dL", interp: "H", low: 0.6, high: 1.1, refText: "0.60–1.10 mg/dL" },
    { id: "lab-egfr-2024-03", code: "62238-1", display: "Glomerular filtration rate [Volume Rate/Area] in Serum, Plasma or Blood by Creatinine-based formula (CKD-EPI)/1.73 sq M", date: "2024-03-18", value: 55, unit: "mL/min/{1.73_m2}", interp: "L", low: 60, refText: ">= 60 mL/min/1.73m2" },
    { id: "lab-uacr-2024-03", code: "9318-7", display: "Albumin/Creatinine [Mass Ratio] in Urine", date: "2024-03-18", value: 42, unit: "mg/g", interp: "H", high: 30, refText: "< 30 mg/g" },
    { id: "lab-tchol-2024-03", code: "2093-3", display: "Cholesterol [Mass/volume] in Serum or Plasma", date: "2024-03-18", value: 176, unit: "mg/dL", interp: "N", high: 199, refText: "< 200 mg/dL" },
    { id: "lab-hdl-2024-03", code: "2085-9", display: "Cholesterol in HDL [Mass/volume] in Serum or Plasma", date: "2024-03-18", value: 49, unit: "mg/dL", interp: "L", low: 50, refText: ">= 50 mg/dL" },
    { id: "lab-ldl-2024-03", code: "13457-7", display: "Cholesterol in LDL [Mass/volume] in Serum or Plasma by calculation", date: "2024-03-18", value: 89, unit: "mg/dL", interp: "N", high: 99, refText: "< 70 mg/dL high-risk target" },
    { id: "lab-tg-2024-03", code: "2571-8", display: "Triglyceride [Mass/volume] in Serum or Plasma", date: "2024-03-18", value: 162, unit: "mg/dL", interp: "H", high: 149, refText: "< 150 mg/dL" },

    // --- 2023-09-15 Baseline Trajectory ---
    { id: "lab-hba1c-2023-09", code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood", date: "2023-09-15", value: 8.6, unit: "%", interp: "H", high: 5.6, refText: "< 5.7% normal" },
    { id: "lab-cr-2023-09", code: "2160-0", display: "Creatinine [Mass/volume] in Serum or Plasma", date: "2023-09-15", value: 1.12, unit: "mg/dL", interp: "H", low: 0.6, high: 1.1, refText: "0.60–1.10 mg/dL" },
    { id: "lab-egfr-2023-09", code: "62238-1", display: "Glomerular filtration rate [Volume Rate/Area] in Serum, Plasma or Blood by Creatinine-based formula (CKD-EPI)/1.73 sq M", date: "2023-09-15", value: 58, unit: "mL/min/{1.73_m2}", interp: "L", low: 60, refText: ">= 60 mL/min/1.73m2" },
  ];
  const labObservations = labSpecs.map((s) => makeLabObs(s, patRef, orgPcpRef));

  // ---------------------------------------------------------------------------
  // 7. Longitudinal Vital Signs (2024-10, 2025-09, 2026-04-02)
  // ---------------------------------------------------------------------------
  function makeBpObs(id: string, date: string, sbp: number, dbp: number): any {
    return {
      resourceType: "Observation",
      id,
      status: "final",
      category: [
        {
          coding: [{ system: OBS_CAT, code: "vital-signs", display: "Vital Signs" }],
        },
      ],
      code: {
        coding: [{ system: LOINC, code: "85354-9", display: "Blood pressure panel with all children optional" }],
      },
      subject: { reference: patRef },
      effectiveDateTime: date,
      performer: [{ reference: pracPcpRef }],
      component: [
        {
          code: { coding: [{ system: LOINC, code: "8480-6", display: "Systolic blood pressure" }] },
          valueQuantity: { value: sbp, unit: "mm[Hg]", system: UCUM, code: "mm[Hg]" },
        },
        {
          code: { coding: [{ system: LOINC, code: "8462-4", display: "Diastolic blood pressure" }] },
          valueQuantity: { value: dbp, unit: "mm[Hg]", system: UCUM, code: "mm[Hg]" },
        },
      ],
    };
  }

  const vitalSpecs: VitalSpec[] = [
    // 2026-04-02 (HR, BMI & Weight paired with 2-component BP below)
    { id: "vital-hr-2026-04", code: "8867-4", display: "Heart rate", date: "2026-04-02", value: 72, unit: "/min" },
    { id: "vital-bmi-2026-04", code: "39156-5", display: "Body mass index (BMI) [Ratio]", date: "2026-04-02", value: 28.4, unit: "kg/m2" },
    { id: "vital-wt-2026-04", code: "29463-7", display: "Body weight", date: "2026-04-02", value: 74.2, unit: "kg" },
    // 2025-09-22
    { id: "vital-hr-2025-09", code: "8867-4", display: "Heart rate", date: "2025-09-22", value: 74, unit: "/min" },
    { id: "vital-wt-2025-09", code: "29463-7", display: "Body weight", date: "2025-09-22", value: 75.8, unit: "kg" },
    // 2024-10-10
    { id: "vital-hr-2024-10", code: "8867-4", display: "Heart rate", date: "2024-10-10", value: 76, unit: "/min" },
    { id: "vital-wt-2024-10", code: "29463-7", display: "Body weight", date: "2024-10-10", value: 77.1, unit: "kg" },
  ];
  const vitalObservations = [
    makeBpObs("vital-bp-2026-04", "2026-04-02", 134, 78),
    makeBpObs("vital-bp-2025-09", "2025-09-22", 138, 82),
    makeBpObs("vital-bp-2024-10", "2024-10-10", 142, 84),
    ...vitalSpecs.map((s) => makeVitalObs(s, patRef, pracPcpRef)),
  ];

  // ---------------------------------------------------------------------------
  // 8. Structured DiagnosticReports (Echocardiogram, 12-Lead ECG, Chest X-Ray)
  // ---------------------------------------------------------------------------
  const diagnosticReports = [
    {
      resourceType: "DiagnosticReport",
      id: "diag-echo-2025-11",
      status: "final",
      category: [
        {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "EC", display: "Electrocardiac / Echocardiography" }],
          text: "Cardiology · Echocardiography",
        },
      ],
      code: {
        coding: [{ system: LOINC, code: "34552-0", display: "Transthoracic Echocardiogram (TTE) Study" }],
        text: "Transthoracic Echocardiogram (Complete w/ Doppler)",
      },
      subject: { reference: patRef },
      effectiveDateTime: "2025-11-18",
      issued: "2025-11-18T16:40:00Z",
      performer: [{ reference: pracCardRef, display: "Dr. Marcus Webb, MD, FACC" }, { reference: orgCardRef }],
      conclusion:
        "Normal left ventricular systolic function (LVEF 55% by biplane Simpson method) with mild concentric LV remodeling and grade I diastolic dysfunction. Well-seated bioprosthetic transcatheter aortic valve (s/p 2023 TAVI) with normal leaflet excursion, mean transvalvular gradient 9 mmHg, peak velocity 2.0 m/s, and no paravalvular regurgitation. Mild left atrial enlargement (LAVI 36 mL/m2). Mild mitral regurgitation; trivial tricuspid regurgitation (estimated PASP 29 mmHg). No intracardiac thrombus or pericardial effusion.",
    },
    {
      resourceType: "DiagnosticReport",
      id: "diag-ecg-2026-03",
      status: "final",
      category: [
        {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "EC", display: "Electrocardiography" }],
          text: "Cardiology · 12-Lead ECG",
        },
      ],
      code: {
        coding: [{ system: LOINC, code: "11524-6", display: "EKG study" }],
        text: "12-Lead Electrocardiogram",
      },
      subject: { reference: patRef },
      effectiveDateTime: "2026-03-10",
      issued: "2026-03-10T10:15:00Z",
      performer: [{ reference: pracCardRef, display: "Dr. Marcus Webb, MD, FACC" }, { reference: orgCardRef }],
      conclusion:
        "Atrial fibrillation with well-controlled ventricular response at 72 bpm. Normal QRS axis (+28°), QRS duration 94 ms, QTc 432 ms (Bazett). Mild left ventricular voltage criteria without strain; no acute ST-T ischemic changes, pathologic Q waves, or high-grade conduction abnormality. Unchanged compared to prior ECG (2025-09-22).",
    },
    {
      resourceType: "DiagnosticReport",
      id: "diag-cxr-2023-10",
      status: "final",
      category: [
        {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "RAD", display: "Radiology" }],
          text: "Radiology · Chest Radiograph",
        },
      ],
      code: {
        coding: [{ system: LOINC, code: "36643-5", display: "XR Chest 2 Views" }],
        text: "Chest Radiograph PA & Lateral",
      },
      subject: { reference: patRef },
      effectiveDateTime: "2023-10-20",
      issued: "2023-10-20T14:22:00Z",
      performer: [{ reference: orgPcpRef, display: "Mass General Brigham Radiology" }],
      conclusion:
        "Clear lungs bilaterally without focal consolidation, infiltrate, pulmonary edema, or pleural effusion. Bioprosthetic transcatheter aortic valve frame projects in satisfactory anatomic position. Mild cardiomegaly is stable compared with pre-procedure study; thoracic aorta mildly tortuous without acute cardiopulmonary process.",
    },
  ];

  // ---------------------------------------------------------------------------
  // 9. Full Immunization History (8 Immunizations — exact 3 offline + 5 history)
  // ---------------------------------------------------------------------------
  const immunizations = [
    {
      resourceType: "Immunization",
      id: "imm-covid-2025",
      meta: { profile: [IPS_IMM_PROFILE] },
      status: "completed",
      vaccineCode: {
        coding: [{ system: CVX, code: "208", display: "COVID-19, mRNA, LNP-S, PF, 30 mcg/0.3 mL dose" }],
      },
      patient: { reference: patRef },
      occurrenceDateTime: "2025-10-14",
      lotNumber: "PF8821A",
      performer: [{ actor: { reference: orgPcpRef } }],
      note: [{ text: "Pfizer-BioNTech Comirnaty 2025–2026 formula, left deltoid IM; tolerated well." }],
    },
    {
      resourceType: "Immunization",
      id: "imm-flu-2025",
      meta: { profile: [IPS_IMM_PROFILE] },
      status: "completed",
      vaccineCode: {
        coding: [{ system: CVX, code: "197", display: "influenza, high-dose, quadrivalent, PF" }],
      },
      patient: { reference: patRef },
      occurrenceDateTime: "2025-10-14",
      lotNumber: "FLU25H09",
      performer: [{ actor: { reference: orgPcpRef } }],
      note: [{ text: "Sanofi Pasteur Fluzone High-Dose (ages >= 65), right deltoid IM; co-administered with COVID-19 booster." }],
    },
    {
      resourceType: "Immunization",
      id: "imm-pcv15-2024",
      meta: { profile: [IPS_IMM_PROFILE] },
      status: "completed",
      vaccineCode: {
        coding: [{ system: CVX, code: "215", display: "Pneumococcal conjugate PCV15, polysaccharide CRM197 conjugate, adjuvant, PF" }],
      },
      patient: { reference: patRef },
      occurrenceDateTime: "2024-11-02",
      lotNumber: "PCV15-442B",
      performer: [{ actor: { reference: orgPcpRef } }],
      note: [{ text: "Merck Vaxneuvance PCV15, left deltoid IM; indicated for age >= 65 with T2DM & CKD." }],
    },
    {
      resourceType: "Immunization",
      id: "imm-flu-2024",
      meta: { profile: [IPS_IMM_PROFILE] },
      status: "completed",
      vaccineCode: {
        coding: [{ system: CVX, code: "197", display: "influenza, high-dose, quadrivalent, PF" }],
      },
      patient: { reference: patRef },
      occurrenceDateTime: "2024-10-12",
      lotNumber: "FLU24H18",
      performer: [{ actor: { reference: orgPcpRef } }],
      note: [{ text: "Sanofi Pasteur Fluzone High-Dose seasonal influenza vaccine, right deltoid IM." }],
    },
    {
      resourceType: "Immunization",
      id: "imm-shingrix-2-2024",
      meta: { profile: [IPS_IMM_PROFILE] },
      status: "completed",
      vaccineCode: {
        coding: [{ system: CVX, code: "187", display: "zoster recombinant" }],
      },
      patient: { reference: patRef },
      occurrenceDateTime: "2024-04-20",
      lotNumber: "SHX904K",
      performer: [{ actor: { reference: orgPcpRef } }],
      note: [{ text: "GSK Shingrix recombinant zoster vaccine — Dose 2 of 2 (series complete)." }],
    },
    {
      resourceType: "Immunization",
      id: "imm-shingrix-1-2023",
      meta: { profile: [IPS_IMM_PROFILE] },
      status: "completed",
      vaccineCode: {
        coding: [{ system: CVX, code: "187", display: "zoster recombinant" }],
      },
      patient: { reference: patRef },
      occurrenceDateTime: "2023-11-18",
      lotNumber: "SHX712C",
      performer: [{ actor: { reference: orgPcpRef } }],
      note: [{ text: "GSK Shingrix recombinant zoster vaccine — Dose 1 of 2." }],
    },
    {
      resourceType: "Immunization",
      id: "imm-rsv-2023",
      meta: { profile: [IPS_IMM_PROFILE] },
      status: "completed",
      vaccineCode: {
        coding: [{ system: CVX, code: "303", display: "RSV, recombinant, protein subunit RSVpreF, adjuvant reconstituted, 0.5 mL, PF" }],
      },
      patient: { reference: patRef },
      occurrenceDateTime: "2023-10-05",
      lotNumber: "ARX331M",
      performer: [{ actor: { reference: orgPcpRef } }],
      note: [{ text: "GSK Arexvy adjuvanted RSV vaccine, left deltoid IM; indicated for cardiopulmonary comorbidity." }],
    },
    {
      resourceType: "Immunization",
      id: "imm-tdap-2020",
      meta: { profile: [IPS_IMM_PROFILE] },
      status: "completed",
      vaccineCode: {
        coding: [{ system: CVX, code: "115", display: "Tdap" }],
      },
      patient: { reference: patRef },
      occurrenceDateTime: "2020-06-14",
      lotNumber: "TDP509E",
      performer: [{ actor: { reference: orgPcpRef } }],
      note: [{ text: "Sanofi Pasteur Adacel Tdap decennial adult booster; next due 2030." }],
    },
  ];

  // ---------------------------------------------------------------------------
  // 10. Full Procedures & Preventive Screenings (5 Procedures)
  // ---------------------------------------------------------------------------
  const procedures = [
    {
      resourceType: "Procedure",
      id: "proc-awv-2026",
      meta: { profile: [IPS_PROC_PROFILE] },
      status: "completed",
      code: {
        coding: [{ system: HCPCS, code: "G0439", display: "Ppps, subseq visit" }],
        text: "Medicare Annual Wellness Visit (Subsequent)",
      },
      subject: { reference: patRef },
      performedDateTime: "2026-03-10",
      performer: [{ actor: { reference: pracPcpRef } }],
      note: [{ text: "Comprehensive preventive review, medication reconciliation, cognitive/fall-risk screen negative, and advance directive re-confirmed." }],
    },
    {
      resourceType: "Procedure",
      id: "proc-foot-exam-2026",
      meta: { profile: [IPS_PROC_PROFILE] },
      status: "completed",
      code: {
        coding: [{ system: SCT, code: "401191002", display: "Diabetic foot examination" }],
      },
      subject: { reference: patRef },
      performedDateTime: "2026-03-10",
      performer: [{ actor: { reference: pracPcpRef } }],
      note: [{ text: "10g monofilament sensation intact bilaterally; dorsalis pedis & posterior tibial pulses 2+ bilaterally; no skin breakdown, deformity, or neuropathy." }],
    },
    {
      resourceType: "Procedure",
      id: "proc-echo-2025",
      meta: { profile: [IPS_PROC_PROFILE] },
      status: "completed",
      code: {
        coding: [{ system: SCT, code: "433236007", display: "Transthoracic echocardiography" }],
      },
      subject: { reference: patRef },
      performedDateTime: "2025-11-18",
      performer: [{ actor: { reference: pracCardRef } }],
      note: [{ text: "Annual post-TAVI surveillance echo: LVEF 55%, normal bioprosthetic aortic valve gradients (mean 9 mmHg), no paravalvular leak." }],
    },
    {
      resourceType: "Procedure",
      id: "proc-eye-exam-2025",
      meta: { profile: [IPS_PROC_PROFILE] },
      status: "completed",
      code: {
        coding: [{ system: SCT, code: "410455004", display: "Dilated eye examination for diabetic retinopathy" }],
      },
      subject: { reference: patRef },
      performedDateTime: "2025-09-14",
      performer: [{ actor: { reference: orgPcpRef, display: "Mass General Brigham Ophthalmology" } }],
      note: [{ text: "Bilateral dilated funduscopy: no diabetic retinopathy, no macular edema, IOP 14/15 mmHg. Repeat in 12 months." }],
    },
    {
      resourceType: "Procedure",
      id: "proc-tavi-2023",
      meta: { profile: [IPS_PROC_PROFILE] },
      status: "completed",
      code: {
        coding: [{ system: SCT, code: "773996000", display: "Transcatheter aortic valve implantation" }],
      },
      subject: { reference: patRef },
      performedDateTime: "2023-08-29",
      performer: [{ actor: { reference: pracCardRef }, onBehalfOf: { reference: orgCardRef } }],
      note: [{ text: "Transfemoral TAVI (26 mm self-expanding bioprosthetic valve) for severe symptomatic calcific aortic stenosis. Uncomplicated valve deployment; subsequent superficial groin wound MRSA infection resolved Oct 2023." }],
    },
  ];

  // ---------------------------------------------------------------------------
  // 11. Social History, Advance Directive, Anticoagulation Alert & CarePlan
  // ---------------------------------------------------------------------------
  const socialHistory = {
    resourceType: "Observation",
    id: "obs-smoking-status",
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "social-history", display: "Social History" }] }],
    code: { coding: [{ system: LOINC, code: "72166-2", display: "Tobacco smoking status" }] },
    subject: { reference: patRef },
    effectiveDateTime: "2026-04-02",
    valueCodeableConcept: { coding: [{ system: SCT, code: "8392000", display: "Non-smoker" }] },
  };

  const advanceDirective = {
    resourceType: "Consent",
    id: "consent-adr",
    status: "active",
    scope: {
      coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr", display: "Advanced Care Directive" }],
    },
    category: [
      {
        coding: [{ system: SCT, code: "143021000119109", display: "Do not resuscitate status with supporting documentation" }],
      },
    ],
    patient: { reference: patRef },
    dateTime: "2025-01-12",
    performer: [{ reference: patRef }],
    organization: [{ reference: orgPcpRef }],
    policyRule: { text: "Advance directive on file" },
  };

  const alertFlag = {
    resourceType: "Flag",
    id: "flag-anticoagulant",
    meta: { profile: [IPS_FLAG_PROFILE] },
    status: "active",
    category: [
      {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/flag-category", code: "drug", display: "Drug" }],
      },
    ],
    code: {
      coding: [{ system: ICD10, code: "Z79.01", display: "Long term (current) use of anticoagulants" }],
      text: "Long-term anticoagulation (Apixaban 5 mg BID) — bleeding precaution",
    },
    subject: { reference: patRef },
    period: { start: "2021-11-05" },
    author: { reference: pracCardRef },
  };

  const carePlan = {
    resourceType: "CarePlan",
    id: "careplan-longitudinal",
    status: "active",
    intent: "plan",
    category: [
      {
        coding: [{ system: SCT, code: "734163000", display: "Care plan" }],
        text: "Longitudinal Chronic Disease Care Plan",
      },
    ],
    title: "T2DM, CKD Stage 3a & Atrial Fibrillation Longitudinal Care Plan",
    description:
      "Coordinated Mass General Brigham primary care and cardiology plan targeting glycemic optimization, cardiorenal preservation, stroke prevention on apixaban, and post-TAVI surveillance.",
    subject: { reference: patRef },
    period: { start: "2025-01-12" },
    created: "2026-04-02",
    author: { reference: pracPcpRef, display: "Dr. Hannah Chen, MD" },
    contributor: [
      { reference: pracPcpRef, display: "Dr. Hannah Chen, MD" },
      { reference: pracCardRef, display: "Dr. Marcus Webb, MD, FACC" },
    ],
    addresses: [
      { reference: "Condition/cond-t2dm", display: "Type 2 diabetes mellitus" },
      { reference: "Condition/cond-ckd3a", display: "Chronic kidney disease, stage 3a" },
      { reference: "Condition/cond-afib", display: "Atrial fibrillation" },
      { reference: "Condition/cond-htn", display: "Hypertensive disorder" },
    ],
    activity: [
      {
        detail: {
          status: "in-progress",
          description:
            "Glycemic target HbA1c < 7.0% (currently 7.4%, down from 8.6% in 2023): continue metformin 500 mg BID + empagliflozin 10 mg QD, low-glycemic Mediterranean diet, and 150 min/week brisk walking; recheck HbA1c every 6 months.",
        },
      },
      {
        detail: {
          status: "in-progress",
          description:
            "Blood pressure & CKD Stage 3a protection: maintain BP < 130/80 mmHg on lisinopril 10 mg QD; repeat BMP, eGFR, potassium, and urine albumin/creatinine ratio every 3 months; strictly avoid NSAIDs and iodinated contrast.",
        },
      },
      {
        detail: {
          status: "in-progress",
          description:
            "Anticoagulation safety (CHA2DS2-VASc = 4): maintain apixaban 5 mg BID adherence; reassess renal dose-reduction thresholds (Cr >= 1.5 mg/dL, weight <= 60 kg, age >= 80) at each visit; review bleeding warning signs and perioperative hold instructions.",
        },
      },
      {
        detail: {
          status: "in-progress",
          description:
            "Post-TAVI & lipid surveillance: annual transthoracic echocardiogram and cardiology clinic visit with Dr. Marcus Webb; maintain LDL < 70 mg/dL on atorvastatin 40 mg QHS (currently 68 mg/dL).",
        },
      },
      {
        detail: {
          status: "in-progress",
          description:
            "Preventive care: annual dilated diabetic retinal examination (next due Sep 2026), comprehensive diabetic foot exam (next due Mar 2027), and autumn high-dose influenza + updated COVID-19 vaccination.",
        },
      },
    ],
  };

  // ---------------------------------------------------------------------------
  // 12. Composition (HL7 IPS LOINC 60591-5) referencing all sections
  // ---------------------------------------------------------------------------
  const allResultEntries = [
    { reference: `Observation/${bloodGroupObs.id}` },
    ...labObservations.map((o) => ({ reference: `Observation/${o.id}` })),
    ...diagnosticReports.map((d) => ({ reference: `DiagnosticReport/${d.id}` })),
  ];

  const composition = {
    resourceType: "Composition",
    id: "comp-ips-longitudinal",
    meta: { profile: [IPS_COMP_PROFILE] },
    text: {
      status: "generated",
      div: `<div xmlns="http://www.w3.org/1999/xhtml"><p><strong>Longitudinal International Patient Summary — Elena Rosa Martinez (DOB 1954-08-19, MRN-8841209)</strong></p><p>71-year-old female followed by Mass General Brigham Primary Care (Dr. Hannah Chen, MD) and Cardiology (Dr. Marcus Webb, MD, FACC) for Type 2 diabetes mellitus (HbA1c improving 8.6% to 7.4%), essential hypertension, persistent atrial fibrillation (CHA2DS2-VASc 4, anticoagulated on apixaban 5 mg BID), CKD Stage 3a (eGFR 48 mL/min/1.73m2), hyperlipidemia (LDL 68 mg/dL), and s/p 2023 transfemoral TAVI with normal bioprosthetic valve function (LVEF 55%). High-criticality allergies to Penicillin (anaphylaxis) and Iodinated contrast media (eruption). Blood group O RhD positive.</p></div>`,
    },
    status: "final",
    type: {
      coding: [{ system: LOINC, code: "60591-5", display: "Patient summary Document" }],
    },
    subject: { reference: patRef },
    date: "2026-04-02T14:30:00Z",
    author: [
      { reference: pracPcpRef, display: "Dr. Hannah Chen, MD" },
      { reference: pracCardRef, display: "Dr. Marcus Webb, MD, FACC" },
      { reference: orgPcpRef, display: "Mass General Brigham Primary Care" },
    ],
    title: "International Patient Summary — Longitudinal EHR Record",
    custodian: { reference: orgHieRef, display: "Mass General Brigham Health Information Exchange" },
    section: [
      {
        title: "Allergies and Intolerances",
        code: { coding: [{ system: LOINC, code: "48765-2", display: "Allergies and adverse reactions Document" }] },
        entry: allergies.map((a) => ({ reference: `AllergyIntolerance/${a.id}` })),
      },
      {
        title: "Medication List",
        code: { coding: [{ system: LOINC, code: "10160-0", display: "History of Medication use Narrative" }] },
        entry: medications.map((m) => ({ reference: `MedicationStatement/${m.id}` })),
      },
      {
        title: "Problem List",
        code: { coding: [{ system: LOINC, code: "11450-4", display: "Problem list - Reported" }] },
        entry: conditions.map((c) => ({ reference: `Condition/${c.id}` })),
      },
      {
        title: "Diagnostic Results",
        code: { coding: [{ system: LOINC, code: "30954-2", display: "Relevant diagnostic tests/laboratory data note" }] },
        entry: allResultEntries,
      },
      {
        title: "Vital Signs",
        code: { coding: [{ system: LOINC, code: "8716-3", display: "Vital signs note" }] },
        entry: vitalObservations.map((v) => ({ reference: `Observation/${v.id}` })),
      },
      {
        title: "Immunizations",
        code: { coding: [{ system: LOINC, code: "11369-6", display: "History of Immunization note" }] },
        entry: immunizations.map((im) => ({ reference: `Immunization/${im.id}` })),
      },
      {
        title: "History of Procedures",
        code: { coding: [{ system: LOINC, code: "47519-4", display: "History of Procedures Document" }] },
        entry: procedures.map((pr) => ({ reference: `Procedure/${pr.id}` })),
      },
      {
        title: "Plan of Care",
        code: { coding: [{ system: LOINC, code: "18776-5", display: "Plan of care note" }] },
        entry: [{ reference: `CarePlan/${carePlan.id}` }],
      },
      {
        title: "Social History",
        code: { coding: [{ system: LOINC, code: "29762-2", display: "Social history note" }] },
        entry: [{ reference: `Observation/${socialHistory.id}` }],
      },
      {
        title: "Advance Directives",
        code: { coding: [{ system: LOINC, code: "42348-3", display: "Advance Healthcare Directives" }] },
        entry: [{ reference: `Consent/${advanceDirective.id}` }],
      },
      {
        title: "Alerts",
        code: { coding: [{ system: LOINC, code: "104605-1", display: "Alert" }] },
        entry: [{ reference: `Flag/${alertFlag.id}` }],
      },
    ],
  };

  // Assemble Bundle with consistent fullUrl + resource entries
  const orderedResources: any[] = [
    composition,
    patient,
    pracPcp,
    pracCard,
    orgPcp,
    orgCard,
    orgHie,
    ...allergies,
    ...conditions,
    ...medications,
    bloodGroupObs,
    ...diagnosticReports,
    ...labObservations,
    ...vitalObservations,
    ...immunizations,
    ...procedures,
    carePlan,
    socialHistory,
    advanceDirective,
    alertFlag,
  ];

  return {
    resourceType: "Bundle",
    id: "ips-longitudinal-elena-martinez-2026",
    meta: { profile: [IPS_BUNDLE_PROFILE] },
    identifier: {
      system: "urn:ietf:rfc:3986",
      value: "urn:uuid:7c41d3c2-8b4d-4c88-a5b7-60d2f18a9104",
    },
    type: "document",
    timestamp: "2026-04-02T14:30:00Z",
    entry: orderedResources.map((r) => ({
      fullUrl: `https://lab.smarthealth.cards/fhir/${r.resourceType}/${r.id}`,
      resource: r,
    })),
  };
}
