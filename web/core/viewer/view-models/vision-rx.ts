/**
 * web/core/viewer/view-models/vision-rx.ts — Pure FHIR R4 Vision Prescription ViewModel.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  capFirst,
  ccLabel,
  computeAge,
  extractNpi,
  fmtDate,
  formatPersonName,
  indexBundle,
} from "../fhir-helpers.ts";
import {
  collectDispensingNotes,
  fmtPdKpi,
  parsePupillaryDistance,
  parseVisionPrescriptions,
  sortByEye,
  type DispensingNoteItem,
  type ParsedLensSpec,
  type ParsedVisionRx,
  type PdInfo,
} from "./vision-rx-shared.ts";

export interface VisionRxViewModel {
  prescriptions: ParsedVisionRx[];
  pd: PdInfo | null;
  pdKpi: { value: string; detail: string };
  patientName: string;
  patientBirthDate?: string;
  patientAge: number | null;
  status: string;
  statusLabel: string;
  dateWritten?: string;
  expires?: string;
  glassesExpires?: string;
  contactsExpires?: string;
  expSummary: string;
  glasses: ParsedLensSpec[];
  contacts: ParsedLensSpec[];
  prescriber: {
    name?: string;
    qualification?: string;
    npi?: string;
    hasPractitioner: boolean;
    value: string;
    detail: string;
  };
  productLabel: string;
  heading: string;
  slug: string;
  showContactsProtractor: boolean;
  dispensingNotes: DispensingNoteItem[];
  factRows: { label: string; value: string }[];
}

export function scoreVisionRx(bundle: any): number {
  return bundleResources(bundle, "VisionPrescription").length > 0 ? 85 : 0;
}

export function extractVisionRxViewModel(bundle: any): VisionRxViewModel {
  const idx = indexBundle(bundle);
  const rxs = parseVisionPrescriptions(bundle, idx);
  const pd = parsePupillaryDistance(bundle);

  const patRes = bundleResources(bundle, "Patient")[0];
  const patName = formatPersonName(patRes);
  const patBirthDate = typeof patRes?.birthDate === "string" ? patRes.birthDate : undefined;

  const status = rxs[0]?.status ?? "active";
  const dateWritten = rxs.find((r) => r.dateWritten)?.dateWritten;
  const expires = rxs.find((r) => r.expires)?.expires;
  const glassesExpires = rxs.find((r) => r.glasses.length > 0 && r.expires)?.expires;
  const contactsExpires = rxs.find((r) => r.contacts.length > 0 && r.expires)?.expires;
  const glasses = rxs.flatMap((r) => r.glasses).sort(sortByEye);
  const contacts = rxs.flatMap((r) => r.contacts).sort(sortByEye);

  const rxWithPrac = rxs.find((r) => r.prescriberName || r.prescriberQualification || r.prescriberNpi);
  let pracName = rxWithPrac?.prescriberName;
  let pracQual = rxWithPrac?.prescriberQualification;
  let pracNpi = rxWithPrac?.prescriberNpi;
  if (!pracName && !pracQual && !pracNpi) {
    const fallbackPrac = bundleResources(bundle, "Practitioner")[0];
    if (fallbackPrac) {
      pracName = formatPersonName(fallbackPrac) || undefined;
      pracQual = ccLabel(fallbackPrac.qualification?.[0]?.code) || undefined;
      pracNpi = extractNpi(fallbackPrac) || undefined;
    }
  }
  const hasPractitioner = Boolean(pracName || pracQual || pracNpi);

  const productLabel =
    glasses.length && contacts.length
      ? "Eyeglasses + Contacts"
      : contacts.length
        ? "Contact Lenses"
        : glasses.length
          ? "Eyeglasses"
          : "Vision Prescription";

  const patientAge = patBirthDate ? computeAge(patBirthDate, dateWritten) : null;
  const heading = patName ? `Vision Prescription — ${patName}` : "Vision Prescription";
  const pdKpi = fmtPdKpi(pd);

  const expSummary =
    glassesExpires && contactsExpires && glassesExpires !== contactsExpires
      ? `Glasses ${fmtDate(glassesExpires)} · Contacts ${fmtDate(contactsExpires)}`
      : expires
        ? `Expires ${fmtDate(expires)}`
        : "No expiration date recorded";

  const pracVal = hasPractitioner
    ? `${pracName || "Prescribing clinician"}${pracQual ? `, ${pracQual}` : ""}`
    : "Not recorded";
  const pracSub = pracNpi ? `US NPI ${pracNpi}` : hasPractitioner ? "Prescribing clinician" : "No Practitioner resource";

  const contactsHaveAxisOrPrism = contacts.some((c) => c.axis != null || c.prism.length > 0);
  const showContactsProtractor = contacts.length > 0 && (!glasses.length || contactsHaveAxisOrPrism);

  const dispensingNotes = collectDispensingNotes(glasses, contacts, "Contact lenses");

  const factRows: { label: string; value: string }[] = [];
  if (patName) {
    factRows.push({
      label: "Patient",
      value: `${patName}${patBirthDate ? ` (DOB ${fmtDate(patBirthDate)})` : ""}`,
    });
  }
  if (hasPractitioner) {
    factRows.push({
      label: "Prescriber",
      value: `${pracVal}${pracNpi ? ` · NPI ${pracNpi}` : ""}`,
    });
  }
  if (dateWritten) factRows.push({ label: "Date written", value: fmtDate(dateWritten) });
  if (glassesExpires && contactsExpires && glassesExpires !== contactsExpires) {
    factRows.push({ label: "Eyeglasses expiration", value: fmtDate(glassesExpires) });
    factRows.push({ label: "Contact lenses expiration", value: fmtDate(contactsExpires) });
  } else if (expires) {
    factRows.push({ label: "Expiration date", value: fmtDate(expires) });
  }
  if (pd) factRows.push({ label: "Pupillary distance", value: `${pdKpi.value} (${pdKpi.detail})` });

  return {
    prescriptions: rxs,
    pd,
    pdKpi,
    patientName: patName,
    patientBirthDate: patBirthDate,
    patientAge,
    status,
    statusLabel: capFirst(status),
    dateWritten,
    expires,
    glassesExpires,
    contactsExpires,
    expSummary,
    glasses,
    contacts,
    prescriber: {
      name: pracName,
      qualification: pracQual,
      npi: pracNpi,
      hasPractitioner,
      value: pracVal,
      detail: pracSub,
    },
    productLabel,
    heading,
    slug: dateWritten ?? "record",
    showContactsProtractor,
    dispensingNotes,
    factRows,
  };
}
