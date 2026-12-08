/**
 * web/core/viewer/view-models/fhir-generic.ts — Pure TypeScript ViewModel & scorer for the
 * Universal FHIR Inspector card. Resource-level shaping lives in ../fhir-inspect/ (templates,
 * lossless residual, reference index, high-volume grouping); this module adds the card-level
 * header facts (patient banner, bundle metadata).
 *
 * ZERO React, ZERO DOM, ZERO HTML strings, ZERO Node APIs.
 */
import { computeAge, extractPatientPhotoDataUri, fmtDate, fmtDateTime, formatPersonName } from "../fhir-helpers.ts";
import { inspectBundle, type InspectorModel } from "../fhir-inspect/index.ts";

export function scoreFhirGeneric(bundle: any): number {
  return bundle && typeof bundle === "object" ? 1 : 0;
}

export interface FhirGenericPatientBanner {
  name: string;
  photoDataUri: string;
  dob: string;
  gender: string;
  id: string;
}

export interface FhirGenericTypeGroup {
  resourceType: string;
  anchorId: string;
  count: number;
  color: string;
}

export interface FhirGenericViewModel {
  model: InspectorModel;
  total: number;
  bundleType: string;
  timestamp: string;
  timestampDate: string;
  timestampDateTime: string;
  patient: FhirGenericPatientBanner | null;
  /** Resource types by descending count (with the colours used throughout the inspector). */
  groups: FhirGenericTypeGroup[];
}

export function extractFhirGenericViewModel(bundle: any): FhirGenericViewModel {
  const model = inspectBundle(bundle);
  const timestamp = model.timestamp;
  const pat = model.patientKey ? model.index.get(model.patientKey)?.resource : null;
  let patient: FhirGenericPatientBanner | null = null;
  if (pat) {
    const age = computeAge(pat.birthDate, timestamp || undefined);
    patient = {
      name: formatPersonName(pat, "Patient"),
      photoDataUri: extractPatientPhotoDataUri(pat),
      dob: pat.birthDate ? `${fmtDate(pat.birthDate)}${age != null ? ` (${age}y)` : ""}` : "",
      gender: pat.gender ? String(pat.gender) : "",
      id: pat.identifier?.[0]?.value ? String(pat.identifier[0].value) : "",
    };
  }
  return {
    model,
    total: model.total,
    bundleType: model.bundleType,
    timestamp,
    timestampDate: timestamp ? fmtDate(timestamp) : "",
    timestampDateTime: timestamp ? fmtDateTime(timestamp) : "",
    patient,
    groups: model.typeCounts,
  };
}
