/**
 * Four clinically realistic HL7 FHIR R4 International Patient Summary (IPS) showcase samples.
 * Every SNOMED CT, EDQM, and LOINC code is verified against official HL7 IPS ValueSets
 * embedded directly inside ips-summary.wasm. All patient identities are fictional.
 */
import type { IpsSummaryModel } from "./model.d.ts";
import { edqm, loinc, snomed } from "./model.ts";

export interface SampleSpec {
  id: string;
  title: string;
  model: IpsSummaryModel;
}

/** 1. Complex Older Adult Traveler (68 yo) — 7 problems, 3 severe allergies, 7 meds, 5 vaccines, 3 procedures, 10 labs/vitals, 1 implanted device */
export const complexMultimorbid: IpsSummaryModel = {
  patient: {
    family: "Mercer",
    given: ["Arthur", "James"],
    birthDate: "1958-03-14",
    gender: "male",
    identifier: "IPS-DEMO-6801",
  },
  author: {
    name: "Northbridge General Hospital",
    country: "US",
  },
  custodian: {
    name: "Northbridge Health Network",
    country: "US",
  },
  date: "2026-06-15",
  problems: [
    { code: snomed("44054006"), clinicalStatus: "active", verificationStatus: "confirmed", severity: "moderate", onset: "2014-05" }, // Type 2 diabetes mellitus
    { code: snomed("59621000"), clinicalStatus: "active", verificationStatus: "confirmed", onset: "2011" }, // Essential hypertension
    { code: snomed("49436004"), clinicalStatus: "active", verificationStatus: "confirmed", severity: "moderate", onset: "2020-09-12" }, // Atrial fibrillation
    { code: snomed("443502000"), clinicalStatus: "active", verificationStatus: "confirmed", severity: "moderate", onset: "2019-02" }, // Coronary atherosclerosis
    { code: snomed("433144002"), clinicalStatus: "active", verificationStatus: "confirmed", onset: "2022-11" }, // Chronic kidney disease stage 3
    { code: snomed("396275006"), clinicalStatus: "active", verificationStatus: "confirmed", severity: "mild", onset: "2017" }, // Osteoarthritis
    { code: snomed("428251008"), clinicalStatus: "resolved", verificationStatus: "confirmed", onset: "1986" }, // History of appendectomy
  ],
  allergies: [
    {
      code: snomed("764146007"), // Penicillin
      clinicalStatus: "active",
      category: "medication",
      criticality: "high",
      reaction: snomed("39579001"), // Anaphylaxis (disorder)
      severity: "severe",
      onset: "1994",
    },
    {
      code: snomed("387406002"), // Sulfonamide
      clinicalStatus: "active",
      category: "medication",
      criticality: "high",
      reaction: snomed("827160004"), // Erythematous rash
      severity: "moderate",
      onset: "2008",
    },
    {
      code: snomed("426722004"), // Iodinated contrast media
      clinicalStatus: "active",
      category: "medication",
      criticality: "high",
      reaction: snomed("126485001"), // Urticaria (disorder)
      severity: "moderate",
      onset: "2019-02-04",
    },
  ],
  medications: [
    {
      code: snomed("774624002"), // Apixaban only product
      status: "active",
      dose: { value: 5, unit: "mg" },
      route: edqm("20053000"), // Oral use
      doseForm: edqm("10221000"), // Film-coated tablet
      frequency: "twice daily",
      start: "2020-09-12",
    },
    {
      code: snomed("776713006"), // Metformin only product
      status: "active",
      dose: { value: 500, unit: "mg" },
      route: edqm("20053000"),
      doseForm: edqm("10219000"), // Tablet
      frequency: "twice daily",
      start: "2014-05-20",
    },
    {
      code: snomed("776550005"), // Lisinopril only product
      status: "active",
      dose: { value: 20, unit: "mg" },
      route: edqm("20053000"),
      doseForm: edqm("10219000"),
      frequency: "once daily",
      start: "2011-08-01",
    },
    {
      code: snomed("773455007"), // Atorvastatin only product
      status: "active",
      dose: { value: 40, unit: "mg" },
      route: edqm("20053000"),
      doseForm: edqm("10221000"),
      frequency: "at bedtime",
      start: "2019-02-10",
    },
    {
      code: snomed("776770001"), // Metoprolol only product
      status: "active",
      dose: { value: 50, unit: "mg" },
      route: edqm("20053000"),
      doseForm: edqm("10219000"),
      frequency: "twice daily",
      start: "2020-09-12",
    },
    {
      code: snomed("776052007"), // Furosemide only product
      status: "active",
      dose: { value: 20, unit: "mg" },
      route: edqm("20053000"),
      doseForm: edqm("10219000"),
      frequency: "every morning",
      start: "2023-01-15",
    },
    {
      code: snomed("774656009"), // Aspirin only product
      status: "active",
      dose: { value: 81, unit: "mg" },
      route: edqm("20053000"),
      doseForm: edqm("10219000"),
      frequency: "once daily",
      start: "2019-02-10",
    },
  ],
  immunizations: [
    { vaccine: snomed("1119349007"), date: "2025-10-18", status: "completed" }, // SARS-CoV-2 mRNA vaccine
    { vaccine: snomed("836377006"), date: "2025-10-18", status: "completed" }, // Influenza virus antigen-containing vaccine product
    { vaccine: snomed("1156183006"), date: "2023-04-11", status: "completed" }, // Human alphaherpesvirus 3 recombinant surface glycoprotein E (Shingles)
    { vaccine: snomed("836398006"), date: "2024-03-22", status: "completed" }, // Streptococcus pneumoniae vaccine
    { vaccine: snomed("2051000221107"), date: "2021-06-05", status: "completed" }, // Adult Tdap vaccine
  ],
  procedures: [
    { code: snomed("429639007"), date: "2019-02-06", status: "completed" }, // Percutaneous transluminal balloon angioplasty with insertion of stent into coronary artery
    { code: snomed("45595009"), date: "2016-11-14", status: "completed" }, // Laparoscopic cholecystectomy
    { code: snomed("860934001"), date: "2024-08-20", status: "completed" }, // Surgery of cataract of right eye
  ],
  results: [
    { code: loinc("4548-4"), date: "2026-05-20", valueQuantity: { value: 7.2, unit: "%" }, interpretation: "H" }, // HbA1c
    { code: loinc("62238-1"), date: "2026-05-20", valueQuantity: { value: 52, unit: "mL/min/{1.73_m2}" }, interpretation: "L" }, // eGFR
    { code: loinc("2160-0"), date: "2026-05-20", valueQuantity: { value: 1.42, unit: "mg/dL" }, interpretation: "H" }, // Creatinine
    { code: loinc("2823-3"), date: "2026-05-20", valueQuantity: { value: 4.5, unit: "mmol/L" }, interpretation: "N" }, // Potassium
    { code: loinc("2951-2"), date: "2026-05-20", valueQuantity: { value: 139, unit: "mmol/L" }, interpretation: "N" }, // Sodium
    { code: loinc("718-7"), date: "2026-05-20", valueQuantity: { value: 13.4, unit: "g/dL" }, interpretation: "N" }, // Hemoglobin
    { code: loinc("6301-6"), date: "2026-05-20", valueQuantity: { value: 1.1, unit: "{INR}" }, interpretation: "N" }, // INR
    { code: loinc("13457-7"), date: "2026-05-20", valueQuantity: { value: 74, unit: "mg/dL" }, interpretation: "N" }, // LDL
    { code: loinc("8480-6"), date: "2026-05-20", valueQuantity: { value: 134, unit: "mm[Hg]" }, interpretation: "H" }, // Systolic BP
    { code: loinc("8462-4"), date: "2026-05-20", valueQuantity: { value: 78, unit: "mm[Hg]" }, interpretation: "N" }, // Diastolic BP
  ],
  devices: [
    { code: snomed("424921004"), status: "active", start: "2021-03-10" }, // Permanent cardiac pacemaker, device
  ],
};

/** 2. Pediatric Asthma & Peanut Allergy (9 yo) */
export const pediatricAsthma: IpsSummaryModel = {
  patient: {
    family: "Chen",
    given: ["Maya"],
    birthDate: "2017-04-09",
    gender: "female",
  },
  author: {
    name: "Harborview Pediatrics Clinic",
    country: "CA",
  },
  date: "2026-06-10",
  problems: [
    { code: snomed("195967001"), clinicalStatus: "active", verificationStatus: "confirmed", severity: "mild", onset: "2021-03" }, // Asthma
    { code: snomed("24079001"), clinicalStatus: "active", verificationStatus: "confirmed", severity: "mild", onset: "2018-09" }, // Atopic dermatitis
  ],
  allergies: [
    {
      code: snomed("762952008"), // Peanut
      clinicalStatus: "active",
      category: "food",
      criticality: "high",
      reaction: snomed("39579001"), // Anaphylaxis (disorder)
      severity: "severe",
      onset: "2019-06",
    },
  ],
  medications: [
    {
      code: snomed("777483005"), // Albuterol only product
      status: "active",
      dose: { value: 180, unit: "ug" },
      route: edqm("20020000"), // Inhalation use
      doseForm: edqm("11107000"), // Pressurised inhalation, suspension
      frequency: "as needed",
      start: "2021-03-15",
    },
    {
      code: snomed("776016008"), // Fluticasone only product
      status: "active",
      dose: { value: 88, unit: "ug" },
      route: edqm("20020000"),
      doseForm: edqm("11107000"),
      frequency: "twice daily",
      start: "2022-10-01",
    },
    {
      code: snomed("775784001"), // Epinephrine only product
      status: "active",
      dose: { value: 0.15, unit: "mg" },
      route: edqm("20035000"), // Intramuscular use
      doseForm: edqm("11201000"), // Solution for injection
      frequency: "as needed",
      start: "2019-06-20",
      note: "Carry auto-injector at all times",
    },
  ],
  immunizations: [
    { vaccine: snomed("871831003"), date: "2021-04-12", status: "completed" }, // MMR
    { vaccine: snomed("1297217008"), date: "2021-04-12", status: "completed" }, // Pediatric DTaP
    { vaccine: snomed("871740006"), date: "2021-04-12", status: "completed" }, // Inactivated Polio
    { vaccine: snomed("836374004"), date: "2017-10-15", status: "completed" }, // Hepatitis B
    { vaccine: snomed("2221000221107"), date: "2021-04-12", status: "completed" }, // Varicella (live attenuated)
    { vaccine: snomed("836377006"), date: "2025-11-02", status: "completed" }, // Influenza
  ],
  results: [
    { code: loinc("33452-4"), date: "2026-05-18", valueQuantity: { value: 265, unit: "L/min" }, interpretation: "N" }, // Peak expiratory flow
    { code: loinc("8302-2"), date: "2026-05-18", valueQuantity: { value: 134, unit: "cm" }, interpretation: "N" }, // Body height
    { code: loinc("29463-7"), date: "2026-05-18", valueQuantity: { value: 29.4, unit: "kg" }, interpretation: "N" }, // Body weight
  ],
};

/** 3. Pregnant Traveler IPS (31 yo) — O Rh(D) negative blood group, GDM, anemia, latex allergy, Tdap + RSV */
export const prenatalSummary: IpsSummaryModel = {
  patient: {
    family: "Okafor",
    given: ["Elena"],
    birthDate: "1995-07-22",
    gender: "female",
  },
  author: {
    name: "St. Clare Maternal Health Center",
    country: "GB",
  },
  date: "2026-06-12",
  problems: [
    { code: snomed("72892002"), clinicalStatus: "active", verificationStatus: "confirmed", onset: "2025-11-10" }, // Normal pregnancy
    { code: snomed("11687002"), clinicalStatus: "active", verificationStatus: "confirmed", severity: "mild", onset: "2026-04-28" }, // Gestational diabetes mellitus
    { code: snomed("87522002"), clinicalStatus: "active", verificationStatus: "confirmed", severity: "mild", onset: "2026-03-15" }, // Iron deficiency anemia
  ],
  allergies: [
    {
      code: snomed("111088007"), // Latex
      clinicalStatus: "active",
      category: "environment",
      criticality: "high",
      reaction: snomed("126485001"), // Urticaria (disorder)
      severity: "moderate",
      onset: "2018",
    },
  ],
  medications: [
    {
      code: snomed("776022004"), // Folic acid only product
      status: "active",
      dose: { value: 400, unit: "ug" },
      route: edqm("20053000"),
      doseForm: edqm("10219000"),
      frequency: "once daily",
      start: "2025-10-01",
    },
    {
      code: snomed("775951009"), // Ferrous sulfate only product
      status: "active",
      dose: { value: 325, unit: "mg" },
      route: edqm("20053000"),
      doseForm: edqm("10219000"),
      frequency: "once daily",
      start: "2026-03-16",
    },
    {
      code: snomed("776343005"), // Insulin glargine only product
      status: "active",
      dose: { value: 12, unit: "U" },
      route: edqm("20066000"), // Subcutaneous use
      doseForm: edqm("11201000"), // Solution for injection
      frequency: "at bedtime",
      start: "2026-05-04",
    },
    {
      code: snomed("776454004"), // Labetalol only product
      status: "active",
      dose: { value: 100, unit: "mg" },
      route: edqm("20053000"),
      doseForm: edqm("10221000"),
      frequency: "twice daily",
      start: "2026-05-19",
    },
  ],
  immunizations: [
    { vaccine: snomed("2051000221107"), date: "2026-05-22", status: "completed" }, // Adult Tdap
    { vaccine: snomed("51311000087100"), date: "2026-06-05", status: "completed" }, // RSV vaccine
  ],
  results: [
    { code: loinc("882-1"), date: "2026-01-12", valueCodeableConcept: snomed("278148006") }, // Blood group O Rh(D) negative!
    { code: loinc("718-7"), date: "2026-06-05", valueQuantity: { value: 10.6, unit: "g/dL" }, interpretation: "L" }, // Hemoglobin
    { code: loinc("2345-7"), date: "2026-06-05", valueQuantity: { value: 94, unit: "mg/dL" }, interpretation: "N" }, // Fasting Glucose
    { code: loinc("8480-6"), date: "2026-06-05", valueQuantity: { value: 126, unit: "mm[Hg]" }, interpretation: "N" }, // Systolic BP
    { code: loinc("8462-4"), date: "2026-06-05", valueQuantity: { value: 76, unit: "mm[Hg]" }, interpretation: "N" }, // Diastolic BP
  ],
};

/** 4. Healthy Adult Traveler (34 yo) — No known problems/allergies/meds, 3 vaccines, A+ blood group, 2 wellness labs */
export const healthyMinimal: IpsSummaryModel = {
  patient: {
    family: "Lindqvist",
    given: ["David"],
    birthDate: "1992-01-30",
    gender: "male",
  },
  author: {
    name: "Nordic Primary Care",
    country: "SE",
  },
  date: "2026-06-15",
  immunizations: [
    { vaccine: snomed("2051000221107"), date: "2022-05-14", status: "completed" }, // Tdap
    { vaccine: snomed("836377006"), date: "2025-10-20", status: "completed" }, // Influenza
    { vaccine: snomed("1119349007"), date: "2024-11-03", status: "completed" }, // SARS-CoV-2 mRNA
  ],
  results: [
    { code: loinc("882-1"), date: "2024-03-10", valueCodeableConcept: snomed("278149003") }, // Blood group A Rh(D) positive
    { code: loinc("4548-4"), date: "2026-04-02", valueQuantity: { value: 5.1, unit: "%" }, interpretation: "N" }, // HbA1c
    { code: loinc("8480-6"), date: "2026-04-02", valueQuantity: { value: 118, unit: "mm[Hg]" }, interpretation: "N" }, // Systolic BP
  ],
};

export const SAMPLES: SampleSpec[] = [
  { id: "complex-multimorbid", title: "Complex Older Adult Traveler (68 yo)", model: complexMultimorbid },
  { id: "pediatric-asthma", title: "Pediatric Asthma & Peanut Allergy (9 yo)", model: pediatricAsthma },
  { id: "prenatal-summary", title: "Pregnant Traveler IPS (31 yo)", model: prenatalSummary },
  { id: "healthy-minimal", title: "Healthy Adult Traveler (34 yo)", model: healthyMinimal },
];
