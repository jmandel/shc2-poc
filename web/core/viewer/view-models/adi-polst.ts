/**
 * web/core/viewer/view-models/adi-polst.ts — Pure-TS ViewModel extractor for
 * Advance Directives & Portable Medical Orders (POLST) Bundles.
 *
 * Pure FHIR R4 Document Bundle consumer (PACIO ADI / National POLST): parses Composition
 * (LOINC 100821-8 / 42348-3), Patient, prioritized RelatedPerson healthcare proxies
 * (v3-RoleCode HPOWATT), Consent (scope adr), ServiceRequest portable medical orders
 * (CPR, Medical Interventions, Intubation, Artificial Nutrition, IV Fluids, Antibiotics,
 * Hospital Transfer), personal care preferences & Goal ("What Matters Most"), signing
 * Practitioner, and Provenance attestation (signatures, witnesses, notarization).
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  computeAge,
  extractNpi,
  extractPhone,
  fmtDate,
  formatObsValue,
  formatPersonName,
  indexBundle,
  joinNotes,
  profilesOf,
  resolveRef,
  safeTelHref,
  type FhirCoding,
} from "../fhir-helpers.ts";

export interface ProxyRec {
  priority: number;
  name: string;
  relationship: string;
  scope: string;
  phone: string;
  primaryTelHref: string;
  altPhone: string;
  altTelHref: string;
  email: string;
}

export interface OrderRec {
  kind:
    | "cpr"
    | "interventions"
    | "intubation"
    | "nutrition"
    | "iv-fluids"
    | "antibiotics"
    | "transfer"
    | "other";
  title: string;
  directive: string;
  detail: string;
  doNotPerform: boolean | null;
  codeSlug: string;
  note: string;
  statusKind: "stop" | "limited" | "active";
  statusLabel: string;
}

export interface PrefRec {
  label: string;
  value: string;
  code: string;
}

export interface AttestationInfo {
  clinicianName: string;
  clinicianRole: string;
  clinicianLine: string;
  clinicianNpi: string;
  clinicianPhone: string;
  clinicianTelHref: string;
  patientSignedDate: string;
  patientSignedFormatted: string;
  clinicianSignedDate: string;
  clinicianSignedFormatted: string;
  witnesses: string[];
  notarized: boolean;
  recorded: string;
}

export type AdiCodeBanner =
  | { kind: "none" }
  | {
      kind: "active";
      variant: "dnr" | "selective" | "full";
      role: "alert" | "status";
      headline: string;
      treatText: string;
      cprText: string;
      intubText: string;
      transferText: string;
      isDnr: boolean;
      isDni: boolean;
      isComfortFocused: boolean;
      additionalOrderNote: string;
    };

export interface AdiPolstViewModel {
  title: string;
  fullTitle: string;
  docKind: "polst" | "advance-directive" | "combined" | "directive";
  docTypeLabel: string;
  codeTag: string;
  headerTags: string[];
  effectiveDate: string;
  effectiveDateFormatted: string;
  reviewDate: string;
  reviewDateFormatted: string;
  jurisdiction: string;
  consentStatus: string;
  patientName: string;
  birthDate: string;
  age: number | null;
  gender: string;
  address: string;
  proxies: ProxyRec[];
  orders: OrderRec[];
  cprStatus: "dnr" | "attempt-cpr" | null;
  treatmentLevel: "comfort-focused" | "selective-treatment" | "full-treatment" | null;
  intubationStatus: "dni" | "permitted" | "limited" | null;
  transferStatus: string;
  additionalOrderNote: string;
  banner: AdiCodeBanner;
  whatMattersMost: string;
  preferences: PrefRec[];
  attestation: AttestationInfo;
}

/**
 * Pure FHIR Bundle scorer for Advance Directives & POLST.
 * - 100: PACIO ADI / POLST profile OR Composition.type LOINC `100821-8` / `42348-3`.
 * - 85: POLST ServiceRequest (`93037-0` / `75773-2` / `75774-0`), OR RelatedPerson `HPOWATT`,
 *   OR Consent with `scope=adr` + category LOINC `42348-3` / `100821-8`.
 * - 0: IPS documents (`Composition.type=60591-5`) that merely reference a bare `Consent` (`adr`)
 *   without ADI/POLST Composition, orders, or healthcare agents.
 */
export function scoreAdiPolst(bundle: any): number {
  const resources = bundleResources(bundle);
  if (resources.length === 0) return 0;

  let score = 0;
  for (const r of resources) {
    if (profilesOf(r).some((p) => /pacio-adi|polst|advance-directive/i.test(p))) return 100;

    if (r.resourceType === "Composition") {
      const tCodes = codingsOf(r.type).map((c) => c.code);
      if (tCodes.includes("100821-8") || tCodes.includes("42348-3")) return 100;
    } else if (r.resourceType === "ServiceRequest") {
      const cats: FhirCoding[] = Array.isArray(r.category) ? r.category.flatMap(codingsOf) : [];
      if (
        cats.some(
          (c) =>
            c.code === "93037-0" ||
            c.code === "100822-6" ||
            c.code === "100823-4" ||
            c.code === "75773-2" ||
            c.code === "75774-0",
        )
      ) {
        score = Math.max(score, 85);
      }
    } else if (r.resourceType === "RelatedPerson") {
      const rels: FhirCoding[] = Array.isArray(r.relationship) ? r.relationship.flatMap(codingsOf) : [];
      if (rels.some((c) => c.code === "HPOWATT")) {
        score = Math.max(score, 85);
      }
    } else if (r.resourceType === "Consent") {
      const hasAdrScope = codingsOf(r.scope).some((c) => c.code === "adr");
      const cats: FhirCoding[] = Array.isArray(r.category) ? r.category.flatMap(codingsOf) : [];
      const hasAdiCat = cats.some((c) => c.code === "42348-3" || c.code === "100821-8");
      if (hasAdrScope && hasAdiCat) {
        score = Math.max(score, 85);
      }
    }
  }
  return score;
}

function humanizeDetail(slug: string): string {
  const map: Record<string, string> = {
    "do-not-intubate": "Do not intubate (DNI)",
    "short-term-trial": "Short-term trial only",
    "non-invasive-only": "Non-invasive only (e.g., BiPAP/CPAP)",
    "intubate-if-needed": "Intubate if needed",
    none: "None / Do not administer",
    "trial-only": "Defined trial period only",
    "long-term": "Long-term permitted",
    "comfort-only": "Comfort only",
    allowed: "Allowed",
    full: "Full therapy permitted",
    "do-not-transfer": "Do not transfer to hospital",
    "comfort-only-transfer": "Transfer only if comfort needs cannot be met",
    "transfer-if-needed": "Transfer to hospital if needed",
  };
  return map[slug.toLowerCase()] ?? slug;
}

export function extractAdiPolstViewModel(bundle: any): AdiPolstViewModel {
  const resources = bundleResources(bundle);
  const idx = indexBundle(bundle);

  let title = "Advance Directive & Portable Medical Orders";
  let docKind: AdiPolstViewModel["docKind"] = "directive";
  let effectiveDate = "";
  let reviewDate = "";
  let jurisdiction = "";
  let consentStatus = "";
  let patientName = "";
  let birthDate = "";
  let gender = "";
  let address = "";

  const proxies: ProxyRec[] = [];
  const orders: OrderRec[] = [];
  const preferences: PrefRec[] = [];
  let whatMattersMost = "";

  const attestation: AttestationInfo = {
    clinicianName: "",
    clinicianRole: "",
    clinicianLine: "",
    clinicianNpi: "",
    clinicianPhone: "",
    clinicianTelHref: "",
    patientSignedDate: "",
    patientSignedFormatted: "",
    clinicianSignedDate: "",
    clinicianSignedFormatted: "",
    witnesses: [],
    notarized: false,
    recorded: "",
  };

  for (const r of resources) {
    if (r.resourceType === "Composition") {
      if (r.title) title = String(r.title);
      if (r.date && !effectiveDate) effectiveDate = String(r.date).slice(0, 10);
      const tCodes = codingsOf(r.type).map((c) => c.code);
      if (tCodes.includes("100821-8") && tCodes.includes("42348-3")) docKind = "combined";
      else if (tCodes.includes("100821-8")) docKind = "polst";
      else if (tCodes.includes("42348-3")) docKind = "advance-directive";

      const attesters = Array.isArray(r.attester) ? r.attester : [];
      for (const a of attesters) {
        if (a?.mode === "personal" && a?.time) attestation.patientSignedDate = String(a.time).slice(0, 10);
        if (a?.mode === "professional" && a?.time) attestation.clinicianSignedDate = String(a.time).slice(0, 10);
      }
    } else if (r.resourceType === "Patient") {
      if (!patientName) patientName = formatPersonName(r);
      if (!birthDate && r.birthDate) birthDate = String(r.birthDate);
      if (!gender && r.gender) gender = String(r.gender);
      if (!address && Array.isArray(r.address) && r.address[0]) {
        const a0 = r.address[0];
        address = String(a0.text || [a0.city, a0.state].filter(Boolean).join(", "));
      }
    } else if (r.resourceType === "Consent") {
      if (r.status) consentStatus = String(r.status);
      if (r.dateTime && !effectiveDate) effectiveDate = String(r.dateTime).slice(0, 10);
      if (r.policyRule?.text && String(r.policyRule.text) !== "Unspecified jurisdiction") {
        jurisdiction = String(r.policyRule.text);
      }
      if (r.provision?.period?.start && !effectiveDate) effectiveDate = String(r.provision.period.start).slice(0, 10);
      if (r.provision?.period?.end) reviewDate = String(r.provision.period.end).slice(0, 10);
    } else if (r.resourceType === "RelatedPerson") {
      const rels: any[] = Array.isArray(r.relationship) ? r.relationship : [];
      const hpo = rels.find((x) => codingsOf(x).some((c) => c.code === "HPOWATT")) ?? rels[0];
      const hpoText = String(hpo?.text ?? "");
      const prioMatch = /Priority\s+(\d+)\s*:?\s*(.*)/i.exec(hpoText);
      const priority = prioMatch ? Number(prioMatch[1]) : proxies.length + 1;
      const scope =
        prioMatch && prioMatch[2]
          ? prioMatch[2].trim()
          : hpoText && !/^priority/i.test(hpoText)
            ? hpoText
            : "";

      const relOther = rels.find((x) => x !== hpo);
      const relDisplay = relOther ? ccLabel(relOther) : "";

      const telecoms: any[] = Array.isArray(r.telecom) ? r.telecom : [];
      const phones = telecoms
        .filter((t) => t?.system === "phone" && t?.value)
        .sort((a, b) => Number(a.rank ?? 9) - Number(b.rank ?? 9));
      const email = telecoms.find((t) => t?.system === "email" && t?.value);

      const phone = phones[0] ? String(phones[0].value) : "";
      const altPhone = phones[1] ? String(phones[1].value) : "";

      proxies.push({
        priority,
        name: formatPersonName(r, "Unnamed agent"),
        relationship: relDisplay,
        scope,
        phone,
        primaryTelHref: safeTelHref(phone),
        altPhone,
        altTelHref: safeTelHref(altPhone),
        email: email ? String(email.value) : "",
      });
    } else if (r.resourceType === "ServiceRequest") {
      const cats: FhirCoding[] = Array.isArray(r.category) ? r.category.flatMap(codingsOf) : [];
      const codes = codingsOf(r.code);
      const text = ccLabel(r.code, "Medical order");
      const detail = String(r.orderDetail?.[0]?.text ?? "");
      const note = joinNotes(r);
      const dnp = typeof r.doNotPerform === "boolean" ? r.doNotPerform : null;

      let kind: OrderRec["kind"] = "other";
      let orderTitle = text;
      let codeSlug = detail;

      if (
        cats.some((c) => c.code === "100822-6" || c.code === "75773-2") ||
        codes.some((c) => c.code === "304252001" || c.code === "304253006")
      ) {
        kind = "cpr";
        orderTitle = "Cardiopulmonary Resuscitation (CPR)";
        codeSlug = dnp === true || codes.some((c) => c.code === "304253006") ? "dnr" : "attempt-cpr";
      } else if (
        cats.some((c) => c.code === "100823-4" || c.code === "75774-0") ||
        codes.some(
          (c) =>
            c.code === "LA33473-2" ||
            c.code === "LA33474-0" ||
            c.code === "LA33475-7" ||
            c.code === "LA22460-2" ||
            c.code === "LA22461-0" ||
            c.code === "LA22462-8",
        )
      ) {
        kind = "interventions";
        orderTitle = "Medical Interventions";
        if (
          codes.some((c) => c.code === "LA33475-7" || c.code === "133918004" || c.code === "LA22462-8") ||
          /comfort/i.test(text)
        ) {
          codeSlug = "comfort-focused";
        } else if (
          codes.some((c) => c.code === "LA33474-0" || c.code === "LA22461-0") ||
          /selective/i.test(text)
        ) {
          codeSlug = "selective-treatment";
        } else if (
          codes.some((c) => c.code === "LA33473-2" || c.code === "LA22460-2") ||
          /full/i.test(text)
        ) {
          codeSlug = "full-treatment";
        }
      } else if (codes.some((c) => c.code === "112798008")) {
        kind = "intubation";
        orderTitle = "Intubation / Mechanical Ventilation";
      } else if (
        cats.some((c) => c.code === "100825-9" || c.code === "75775-7") ||
        codes.some((c) => c.code === "229912004" || c.code === "61420007")
      ) {
        kind = "nutrition";
        orderTitle = "Artificially Administered Nutrition";
      } else if (codes.some((c) => c.code === "281800008" || c.code === "103744005" || c.code === "430894005")) {
        kind = "iv-fluids";
        orderTitle = "IV Fluids";
      } else if (codes.some((c) => c.code === "281789004")) {
        kind = "antibiotics";
        orderTitle = "Antibiotics";
      } else if (codes.some((c) => c.code === "19712007")) {
        kind = "transfer";
        orderTitle = "Hospital Transfer";
      }

      const statusKind: OrderRec["statusKind"] =
        dnp === true
          ? "stop"
          : /comfort|selective|trial|non-invasive/i.test(codeSlug)
            ? "limited"
            : "active";
      const statusLabel =
        statusKind === "stop"
          ? "⛔ DO NOT PERFORM"
          : statusKind === "limited"
            ? "⚠ LIMITED / COMFORT"
            : "✓ PERMITTED / ACTIVE";

      orders.push({
        kind,
        title: orderTitle,
        directive: text,
        detail: detail ? humanizeDetail(detail) : "",
        doNotPerform: dnp,
        codeSlug,
        note,
        statusKind,
        statusLabel,
      });
    } else if (r.resourceType === "Observation") {
      const codes = codingsOf(r.code);
      const c0 = codes[0];
      const val = formatObsValue(r) || "—";
      let label = ccLabel(r.code, "Care preference");
      if (codes.some((c) => c.code === "75781-5")) label = "Organ & Tissue Donation";
      else if (codes.some((c) => c.code === "75782-3")) label = "Autopsy Preference";
      else if (codes.some((c) => c.code === "75780-7" || c.code === "81365-9")) label = "Preferred Place of Care";
      else if (codes.some((c) => c.code === "81364-2" || c.code === "81336-0")) {
        label = "Religious, Spiritual, or Cultural Guidance";
      }
      preferences.push({ label, value: val, code: c0?.code ?? "" });
    } else if (r.resourceType === "Goal") {
      const desc = String(r.description?.text ?? "");
      if (desc && !whatMattersMost) whatMattersMost = desc;
    } else if (r.resourceType === "Practitioner") {
      if (!attestation.clinicianName) attestation.clinicianName = formatPersonName(r);
      const q0 = Array.isArray(r.qualification) ? r.qualification[0] : null;
      if (!attestation.clinicianRole && q0) {
        attestation.clinicianRole = ccLabel(q0.code);
      }
      const npi = extractNpi(r);
      if (npi) attestation.clinicianNpi = npi;
      const ph = extractPhone(r);
      if (ph) attestation.clinicianPhone = ph;
    } else if (r.resourceType === "Provenance") {
      if (r.recorded) attestation.recorded = String(r.recorded).slice(0, 10);
      if (codingsOf(r.activity).some((c) => c.code === "LA" || c.code === "NOTARY")) attestation.notarized = true;
      const agents: any[] = Array.isArray(r.agent) ? r.agent : [];
      for (const ag of agents) {
        const types = codingsOf(ag?.type).map((c) => c.code);
        if (types.includes("attester")) {
          const wName = String(ag?.who?.display || formatPersonName(resolveRef(idx, ag?.who, r)) || "");
          if (wName) attestation.witnesses.push(wName);
        }
      }
      const sigs: any[] = Array.isArray(r.signature) ? r.signature : [];
      for (const sig of sigs) {
        const sCodes = Array.isArray(sig?.type) ? sig.type.map((t: any) => String(t?.code ?? "")) : [];
        if (sCodes.includes("1.2.840.10065.1.12.1.1") && sig.when && !attestation.patientSignedDate) {
          attestation.patientSignedDate = String(sig.when).slice(0, 10);
        }
        if (sCodes.includes("1.2.840.10065.1.12.1.5") && sig.when && !attestation.clinicianSignedDate) {
          attestation.clinicianSignedDate = String(sig.when).slice(0, 10);
        }
      }
    }
  }

  proxies.sort((a, b) => a.priority - b.priority);

  attestation.clinicianLine = [attestation.clinicianName, attestation.clinicianRole].filter(Boolean).join(", ");
  attestation.clinicianTelHref = safeTelHref(attestation.clinicianPhone);
  attestation.patientSignedFormatted = attestation.patientSignedDate
    ? fmtDate(attestation.patientSignedDate)
    : "";
  attestation.clinicianSignedFormatted = attestation.clinicianSignedDate
    ? fmtDate(attestation.clinicianSignedDate)
    : "";

  const cprOrder = orders.find((o) => o.kind === "cpr");
  const cprStatus: AdiPolstViewModel["cprStatus"] =
    cprOrder?.codeSlug === "dnr" ? "dnr" : cprOrder?.codeSlug === "attempt-cpr" ? "attempt-cpr" : null;

  const intvOrder = orders.find((o) => o.kind === "interventions");
  const treatmentLevel: AdiPolstViewModel["treatmentLevel"] =
    intvOrder?.codeSlug === "comfort-focused"
      ? "comfort-focused"
      : intvOrder?.codeSlug === "selective-treatment"
        ? "selective-treatment"
        : intvOrder?.codeSlug === "full-treatment"
          ? "full-treatment"
          : null;

  const intubOrder = orders.find((o) => o.kind === "intubation");
  const intubationStatus: AdiPolstViewModel["intubationStatus"] = !intubOrder
    ? null
    : intubOrder.doNotPerform === true || intubOrder.codeSlug === "do-not-intubate"
      ? "dni"
      : /trial|non-invasive/i.test(intubOrder.codeSlug)
        ? "limited"
        : "permitted";

  const transferOrder = orders.find((o) => o.kind === "transfer");
  const transferStatus = transferOrder ? transferOrder.detail || transferOrder.directive : "";
  const additionalOrderNote = intvOrder?.note || orders.find((o) => o.note)?.note || "";

  const age = computeAge(birthDate, effectiveDate);
  const docTypeLabel =
    docKind === "combined"
      ? "Advance Directive + POLST"
      : docKind === "polst"
        ? "POLST Medical Orders"
        : "Advance Healthcare Directive";
  const codeTag =
    cprStatus === "dnr"
      ? "⛔ DNR"
      : cprStatus === "attempt-cpr"
        ? "✓ Attempt CPR"
        : "No CPR Order Recorded";
  const headerTags = [docTypeLabel, codeTag, ...(jurisdiction ? [jurisdiction] : [])];
  const fullTitle = `${title}${patientName ? ` — ${patientName}` : ""}`;

  let banner: AdiCodeBanner;
  if (orders.length === 0) {
    banner = { kind: "none" };
  } else {
    const isDnr = cprStatus === "dnr";
    const variant: "dnr" | "selective" | "full" = isDnr
      ? "dnr"
      : treatmentLevel === "selective-treatment" || treatmentLevel === "comfort-focused"
        ? "selective"
        : "full";
    const role: "alert" | "status" =
      isDnr || intubationStatus === "dni" || treatmentLevel === "comfort-focused" ? "alert" : "status";
    const headline =
      isDnr && intubationStatus === "dni"
        ? "⛔ DO NOT ATTEMPT RESUSCITATION (DNR) / DO NOT INTUBATE (DNI)"
        : isDnr
          ? "⛔ DO NOT ATTEMPT RESUSCITATION (DNR)"
          : cprStatus === "attempt-cpr"
            ? "✓ ATTEMPT CPR (FULL CODE)"
            : "PORTABLE MEDICAL ORDERS ACTIVE";
    const cprText =
      cprStatus === "dnr"
        ? "⛔ Do Not Attempt Resuscitation (DNR)"
        : cprStatus === "attempt-cpr"
          ? "✓ Attempt CPR"
          : "Not recorded";
    const treatText =
      treatmentLevel === "comfort-focused"
        ? "Comfort-Focused Treatment"
        : treatmentLevel === "selective-treatment"
          ? "Selective Treatment"
          : treatmentLevel === "full-treatment"
            ? "Full Treatment"
            : "Not recorded";
    const intubText =
      intubationStatus === "dni"
        ? "⛔ Do Not Intubate (DNI)"
        : intubationStatus === "limited"
          ? intubOrder?.detail || "Limited / Non-invasive"
          : intubationStatus === "permitted"
            ? "Intubation Permitted"
            : "Not recorded";

    banner = {
      kind: "active",
      variant,
      role,
      headline,
      treatText,
      cprText,
      intubText,
      transferText: transferStatus || "Not recorded",
      isDnr,
      isDni: intubationStatus === "dni",
      isComfortFocused: treatmentLevel === "comfort-focused",
      additionalOrderNote,
    };
  }

  return {
    title,
    fullTitle,
    docKind,
    docTypeLabel,
    codeTag,
    headerTags,
    effectiveDate,
    effectiveDateFormatted: effectiveDate ? fmtDate(effectiveDate) : "",
    reviewDate,
    reviewDateFormatted: reviewDate ? fmtDate(reviewDate) : "",
    jurisdiction,
    consentStatus,
    patientName,
    birthDate,
    age,
    gender,
    address,
    proxies,
    orders,
    cprStatus,
    treatmentLevel,
    intubationStatus,
    transferStatus,
    additionalOrderNote,
    banner,
    whatMattersMost,
    preferences,
    attestation,
  };
}
