/**
 * Helpers for constructing, validating, and extracting HL7 IPS models from decoded FHIR R4 Bundles.
 */
import type {
  Allergy,
  CodeableConcept,
  Immunization,
  IpsSummaryModel,
  MedicalDevice,
  Medication,
  Problem,
  Procedure,
  Quantity,
  Result,
} from "./model.d.ts";

export const SNOMED = "http://snomed.info/sct";
export const EDQM = "http://standardterms.edqm.eu";
export const LOINC = "http://loinc.org";
export const IPS_ABSENT = "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips";

export const snomed = (code: string, display?: string): CodeableConcept => ({
  coding: [display !== undefined ? { system: SNOMED, code, display } : { system: SNOMED, code }],
});

export const loinc = (code: string, display?: string): CodeableConcept => ({
  coding: [display !== undefined ? { system: LOINC, code, display } : { system: LOINC, code }],
});

export const edqm = (code: string, display?: string): CodeableConcept => ({
  coding: [display !== undefined ? { system: EDQM, code, display } : { system: EDQM, code }],
});

export const absent = (code: string, display?: string): CodeableConcept => ({
  coding: [display !== undefined ? { system: IPS_ABSENT, code, display } : { system: IPS_ABSENT, code }],
});

const SEV_SNOMED_TO_NAME: Record<string, "mild" | "moderate" | "severe"> = {
  "255604002": "mild",
  "6736007": "moderate",
  "24484000": "severe",
};

function cleanCc(cc: any): CodeableConcept {
  const out: CodeableConcept = {};
  if (Array.isArray(cc?.coding) && cc.coding.length > 0) {
    out.coding = cc.coding.map((c: any) => {
      const x: any = {};
      if (c.system !== undefined) x.system = c.system;
      if (c.code !== undefined) x.code = c.code;
      if (c.display !== undefined) x.display = c.display;
      return x;
    });
  }
  if (cc?.text !== undefined) out.text = cc.text;
  return out;
}

function cleanQty(q: any): Quantity {
  return { value: q.value, unit: q.unit };
}

/**
 * Reconstructs an IpsSummaryModel from a decoded HL7 FHIR R4 IPS Document Bundle.
 * Used to verify 100% lossless round-trip fidelity (input model -> WASM wire -> FHIR R4 Bundle -> model).
 */
export function modelFromBundle(bundle: any): IpsSummaryModel {
  if (bundle?.resourceType !== "Bundle" || bundle?.type !== "document" || !Array.isArray(bundle.entry)) {
    throw new Error("Expected FHIR R4 IPS document Bundle");
  }
  const byFullUrl = new Map<string, any>();
  for (const e of bundle.entry) {
    if (e?.fullUrl && e?.resource) byFullUrl.set(e.fullUrl, e.resource);
  }

  const comp = bundle.entry[0]?.resource;
  if (comp?.resourceType !== "Composition") throw new Error("Entry 0 must be Composition");
  const pat = byFullUrl.get(comp.subject?.reference);
  const auth = byFullUrl.get(comp.author?.[0]?.reference);
  const cust = comp.custodian?.reference && comp.custodian.reference !== comp.author?.[0]?.reference
    ? byFullUrl.get(comp.custodian.reference)
    : undefined;

  const model: IpsSummaryModel = {
    patient: {
      family: pat.name[0].family,
      given: pat.name[0].given,
      birthDate: pat.birthDate,
      gender: pat.gender,
      ...(pat.identifier?.[0]?.value !== undefined ? { identifier: pat.identifier[0].value } : {}),
    },
    author: {
      name: auth.name,
      ...(auth.address?.[0]?.country !== undefined ? { country: auth.address[0].country } : {}),
    },
    ...(cust
      ? {
          custodian: {
            name: cust.name,
            ...(cust.address?.[0]?.country !== undefined ? { country: cust.address[0].country } : {}),
          },
        }
      : {}),
    date: comp.date,
  };

  const problems: Problem[] = [];
  const allergies: Allergy[] = [];
  const medications: Medication[] = [];
  const immunizations: Immunization[] = [];
  const procedures: Procedure[] = [];
  const results: Result[] = [];
  const devices: MedicalDevice[] = [];

  for (const e of bundle.entry) {
    const r = e.resource;
    switch (r.resourceType) {
      case "Condition": {
        const p: Problem = { code: cleanCc(r.code) };
        if (r.clinicalStatus?.coding?.[0]?.code) p.clinicalStatus = r.clinicalStatus.coding[0].code;
        if (r.verificationStatus?.coding?.[0]?.code) p.verificationStatus = r.verificationStatus.coding[0].code;
        if (r.severity?.coding?.[0]?.code) p.severity = SEV_SNOMED_TO_NAME[r.severity.coding[0].code];
        if (r.onsetDateTime) p.onset = r.onsetDateTime;
        problems.push(p);
        break;
      }
      case "AllergyIntolerance": {
        const a: Allergy = { code: cleanCc(r.code) };
        if (r.clinicalStatus?.coding?.[0]?.code) a.clinicalStatus = r.clinicalStatus.coding[0].code;
        if (r.category?.[0]) a.category = r.category[0];
        if (r.criticality) a.criticality = r.criticality;
        if (r.reaction?.[0]?.manifestation?.[0]) a.reaction = cleanCc(r.reaction[0].manifestation[0]);
        if (r.reaction?.[0]?.severity) a.severity = r.reaction[0].severity;
        if (r.onsetDateTime) a.onset = r.onsetDateTime;
        allergies.push(a);
        break;
      }
      case "MedicationStatement": {
        let code: CodeableConcept;
        let doseForm: CodeableConcept | undefined;
        if (r.medicationCodeableConcept) {
          code = cleanCc(r.medicationCodeableConcept);
        } else {
          const med = r.contained?.find((c: any) => c.resourceType === "Medication");
          code = cleanCc(med.code);
          if (med.form) doseForm = cleanCc(med.form);
        }
        const m: Medication = { code };
        if (r.status) m.status = r.status;
        const d = r.dosage?.[0];
        if (d?.doseAndRate?.[0]?.doseQuantity) m.dose = cleanQty(d.doseAndRate[0].doseQuantity);
        if (d?.route) m.route = cleanCc(d.route);
        if (doseForm) m.doseForm = doseForm;
        if (d?.text) m.frequency = d.text;
        if (r.effectivePeriod?.start) m.start = r.effectivePeriod.start;
        if (r.note?.[0]?.text) m.note = r.note[0].text;
        medications.push(m);
        break;
      }
      case "Immunization": {
        const im: Immunization = { vaccine: cleanCc(r.vaccineCode), date: r.occurrenceDateTime };
        if (r.status) im.status = r.status;
        if (r.lotNumber) im.lotNumber = r.lotNumber;
        immunizations.push(im);
        break;
      }
      case "Procedure": {
        const pr: Procedure = { code: cleanCc(r.code), date: r.performedDateTime };
        if (r.status) pr.status = r.status;
        procedures.push(pr);
        break;
      }
      case "Observation": {
        const res: Result = { code: cleanCc(r.code), date: r.effectiveDateTime };
        if (r.valueQuantity) res.valueQuantity = cleanQty(r.valueQuantity);
        if (r.valueCodeableConcept) res.valueCodeableConcept = cleanCc(r.valueCodeableConcept);
        if (r.valueString !== undefined) res.valueString = r.valueString;
        if (r.interpretation?.[0]?.coding?.[0]?.code) res.interpretation = r.interpretation[0].coding[0].code;
        results.push(res);
        break;
      }
      case "DeviceUseStatement": {
        const dev = byFullUrl.get(r.device?.reference);
        const dv: MedicalDevice = { code: cleanCc(dev.type) };
        if (r.status) dv.status = r.status;
        if (r.timingPeriod?.start) dv.start = r.timingPeriod.start;
        devices.push(dv);
        break;
      }
    }
  }

  if (problems.length) model.problems = problems;
  if (allergies.length) model.allergies = allergies;
  if (medications.length) model.medications = medications;
  if (immunizations.length) model.immunizations = immunizations;
  if (procedures.length) model.procedures = procedures;
  if (results.length) model.results = results;
  if (devices.length) model.devices = devices;

  return model;
}
