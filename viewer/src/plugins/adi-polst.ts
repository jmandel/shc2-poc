/**
 * adi-polst.ts — Advance Directives & Portable Medical Orders (POLST) viewer plugin.
 *
 * Pure FHIR R4 Document Bundle consumer (PACIO ADI / National POLST): parses Composition
 * (LOINC 100821-8 / 42348-3), Patient, prioritized RelatedPerson healthcare proxies
 * (v3-RoleCode HPOWATT), Consent (scope adr), ServiceRequest portable medical orders
 * (CPR, Medical Interventions, Intubation, Artificial Nutrition, IV Fluids, Antibiotics,
 * Hospital Transfer), personal care preferences & Goal ("What Matters Most"), signing
 * Practitioner, and Provenance attestation (signatures, witnesses, notarization).
 */
import { esc } from "../render.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

const intFmt = new Intl.NumberFormat("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface ProxyRec {
  priority: number;
  name: string;
  relationship: string;
  scope: string;
  phone: string;
  altPhone: string;
  email: string;
}

interface OrderRec {
  kind: "cpr" | "interventions" | "intubation" | "nutrition" | "iv-fluids" | "antibiotics" | "transfer" | "other";
  title: string;
  directive: string;
  detail: string;
  doNotPerform: boolean | null;
  codeSlug: string;
  note: string;
}

interface PrefRec {
  label: string;
  value: string;
  code: string;
}

interface AttestationInfo {
  clinicianName: string;
  clinicianRole: string;
  clinicianNpi: string;
  clinicianPhone: string;
  patientSignedDate: string;
  clinicianSignedDate: string;
  witnesses: string[];
  notarized: boolean;
  recorded: string;
}

interface AdiModel {
  title: string;
  docKind: "polst" | "advance-directive" | "combined" | "directive";
  effectiveDate: string;
  reviewDate: string;
  jurisdiction: string;
  consentStatus: string;
  patientName: string;
  birthDate: string;
  gender: string;
  address: string;
  proxies: ProxyRec[];
  orders: OrderRec[];
  cprStatus: "dnr" | "attempt-cpr" | null;
  treatmentLevel: "comfort-focused" | "selective-treatment" | "full-treatment" | null;
  intubationStatus: "dni" | "permitted" | "limited" | null;
  transferStatus: string;
  additionalOrderNote: string;
  whatMattersMost: string;
  preferences: PrefRec[];
  attestation: AttestationInfo;
}

/* ---------- Pure FHIR scoring (zero codec coupling) ---------- */

function bundleResources(bundle: any): any[] {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.entry)) return [];
  const out: any[] = [];
  for (const e of bundle.entry) {
    if (e?.resource && typeof e.resource === "object") out.push(e.resource);
  }
  return out;
}

function codingsOf(cc: any): { system: string; code: string; display: string }[] {
  if (!cc || typeof cc !== "object" || !Array.isArray(cc.coding)) return [];
  return cc.coding
    .filter((c: any) => c && typeof c === "object")
    .map((c: any) => ({
      system: typeof c.system === "string" ? c.system : "",
      code: typeof c.code === "string" ? c.code : "",
      display: typeof c.display === "string" ? c.display : "",
    }));
}

function profilesOf(r: any): string[] {
  return Array.isArray(r?.meta?.profile) ? r.meta.profile.filter((p: unknown) => typeof p === "string") : [];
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
      const cats = Array.isArray(r.category) ? r.category.flatMap(codingsOf) : [];
      if (cats.some((c) => c.code === "93037-0" || c.code === "75773-2" || c.code === "75774-0")) {
        score = Math.max(score, 85);
      }
    } else if (r.resourceType === "RelatedPerson") {
      const rels = Array.isArray(r.relationship) ? r.relationship.flatMap(codingsOf) : [];
      if (rels.some((c) => c.code === "HPOWATT")) {
        score = Math.max(score, 85);
      }
    } else if (r.resourceType === "Consent") {
      const hasAdrScope = codingsOf(r.scope).some((c) => c.code === "adr");
      const cats = Array.isArray(r.category) ? r.category.flatMap(codingsOf) : [];
      const hasAdiCat = cats.some((c) => c.code === "42348-3" || c.code === "100821-8");
      if (hasAdrScope && hasAdiCat) {
        score = Math.max(score, 85);
      }
    }
  }
  return score;
}

/* ---------- Helpers ---------- */

function formatPersonName(resource: any): string {
  const n = Array.isArray(resource?.name) ? resource.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
}

function fmtDate(ymd?: string): string {
  if (!ymd) return "";
  const s = ymd.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return ymd;
  const m = MONTHS[Number(s.slice(5, 7)) - 1] ?? s.slice(5, 7);
  return `${m} ${Number(s.slice(8, 10))}, ${s.slice(0, 4)}`;
}

function computeAge(birthDate?: string, refDate?: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return null;
  const ref = refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate) ? refDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const y = Number(ref.slice(0, 4)) - Number(birthDate.slice(0, 4));
  const age = ref.slice(5, 10) >= birthDate.slice(5, 10) ? y : y - 1;
  return Number.isFinite(age) && age >= 0 && age <= 130 ? age : null;
}

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${intFmt.format(n)} B`;
}

function safeTelHref(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const candidate = `tel:${cleaned}`;
  if (!/^tel:[+\d().\s-]+$/.test(candidate)) return null;
  if (!/\d{3,}/.test(cleaned)) return null;
  return candidate;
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

function parseBundle(bundle: any): AdiModel {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];

  let title = "Advance Directive & Portable Medical Orders";
  let docKind: AdiModel["docKind"] = "directive";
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
    clinicianNpi: "",
    clinicianPhone: "",
    patientSignedDate: "",
    clinicianSignedDate: "",
    witnesses: [],
    notarized: false,
    recorded: "",
  };

  const refMap = new Map<string, any>();
  for (const e of entries) {
    if (e?.resource) {
      if (e.fullUrl) refMap.set(String(e.fullUrl), e.resource);
      if (e.resource.id) refMap.set(`${e.resource.resourceType}/${e.resource.id}`, e.resource);
    }
  }

  for (const e of entries) {
    const r = e?.resource;
    if (!r || typeof r !== "object") continue;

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
      if (r.policyRule?.text) jurisdiction = String(r.policyRule.text);
      if (r.provision?.period?.start && !effectiveDate) effectiveDate = String(r.provision.period.start).slice(0, 10);
      if (r.provision?.period?.end) reviewDate = String(r.provision.period.end).slice(0, 10);
    } else if (r.resourceType === "RelatedPerson") {
      const rels: any[] = Array.isArray(r.relationship) ? r.relationship : [];
      const hpo = rels.find((x) => codingsOf(x).some((c) => c.code === "HPOWATT")) ?? rels[0];
      const hpoText = String(hpo?.text ?? "");
      const prioMatch = /Priority\s+(\d+)\s*:?\s*(.*)/i.exec(hpoText);
      const priority = prioMatch ? Number(prioMatch[1]) : proxies.length + 1;
      const scope = prioMatch && prioMatch[2] ? prioMatch[2].trim() : hpoText && !/^priority/i.test(hpoText) ? hpoText : "";

      const relOther = rels.find((x) => x !== hpo);
      const relDisplay = relOther ? String(relOther.text || codingsOf(relOther)[0]?.display || codingsOf(relOther)[0]?.code || "") : "";

      const telecoms: any[] = Array.isArray(r.telecom) ? r.telecom : [];
      const phones = telecoms
        .filter((t) => t?.system === "phone" && t?.value)
        .sort((a, b) => (Number(a.rank ?? 9) - Number(b.rank ?? 9)));
      const email = telecoms.find((t) => t?.system === "email" && t?.value);

      proxies.push({
        priority,
        name: formatPersonName(r) || "Unnamed agent",
        relationship: relDisplay,
        scope,
        phone: phones[0] ? String(phones[0].value) : "",
        altPhone: phones[1] ? String(phones[1].value) : "",
        email: email ? String(email.value) : "",
      });
    } else if (r.resourceType === "ServiceRequest") {
      const cats = Array.isArray(r.category) ? r.category.flatMap(codingsOf) : [];
      const codes = codingsOf(r.code);
      const text = String(r.code?.text || codes[0]?.display || "Medical order");
      const detail = String(r.orderDetail?.[0]?.text ?? "");
      const note = String(r.note?.[0]?.text ?? "");
      const dnp = typeof r.doNotPerform === "boolean" ? r.doNotPerform : null;

      let kind: OrderRec["kind"] = "other";
      let orderTitle = text;
      let codeSlug = detail;

      if (cats.some((c) => c.code === "75773-2") || codes.some((c) => c.code === "304252001" || c.code === "304253006")) {
        kind = "cpr";
        orderTitle = "Cardiopulmonary Resuscitation (CPR)";
        codeSlug = dnp === true || codes.some((c) => c.code === "304253006") ? "dnr" : "attempt-cpr";
      } else if (cats.some((c) => c.code === "75774-0") || codes.some((c) => c.code === "LA22460-2" || c.code === "LA22461-0" || c.code === "LA22462-8")) {
        kind = "interventions";
        orderTitle = "Medical Interventions";
        if (codes.some((c) => c.code === "LA22462-8" || c.code === "133918004") || /comfort/i.test(text)) codeSlug = "comfort-focused";
        else if (codes.some((c) => c.code === "LA22461-0") || /selective/i.test(text)) codeSlug = "selective-treatment";
        else if (codes.some((c) => c.code === "LA22460-2") || /full/i.test(text)) codeSlug = "full-treatment";
      } else if (codes.some((c) => c.code === "112798008")) {
        kind = "intubation";
        orderTitle = "Intubation / Mechanical Ventilation";
      } else if (cats.some((c) => c.code === "75775-7") || codes.some((c) => c.code === "61420007")) {
        kind = "nutrition";
        orderTitle = "Artificially Administered Nutrition";
      } else if (codes.some((c) => c.code === "430894005")) {
        kind = "iv-fluids";
        orderTitle = "IV Fluids";
      } else if (codes.some((c) => c.code === "281789004")) {
        kind = "antibiotics";
        orderTitle = "Antibiotics";
      } else if (codes.some((c) => c.code === "19712007")) {
        kind = "transfer";
        orderTitle = "Hospital Transfer";
      }

      orders.push({
        kind,
        title: orderTitle,
        directive: text,
        detail: detail ? humanizeDetail(detail) : "",
        doNotPerform: dnp,
        codeSlug,
        note,
      });
    } else if (r.resourceType === "Observation") {
      const codes = codingsOf(r.code);
      const c0 = codes[0];
      const val = String(
        r.valueString ??
          r.valueCodeableConcept?.text ??
          codingsOf(r.valueCodeableConcept)[0]?.display ??
          (typeof r.valueBoolean === "boolean" ? (r.valueBoolean ? "Yes" : "No") : "—"),
      );
      let label = String(r.code?.text || c0?.display || "Care preference");
      if (codes.some((c) => c.code === "75781-5")) label = "Organ & Tissue Donation";
      else if (codes.some((c) => c.code === "75782-3")) label = "Autopsy Preference";
      else if (codes.some((c) => c.code === "81365-9")) label = "Preferred Place of Care";
      else if (codes.some((c) => c.code === "81336-0")) label = "Religious, Spiritual, or Cultural Guidance";
      preferences.push({ label, value: val, code: c0?.code ?? "" });
    } else if (r.resourceType === "Goal") {
      const desc = String(r.description?.text ?? "");
      if (desc && !whatMattersMost) whatMattersMost = desc;
    } else if (r.resourceType === "Practitioner") {
      if (!attestation.clinicianName) attestation.clinicianName = formatPersonName(r);
      const q0 = Array.isArray(r.qualification) ? r.qualification[0] : null;
      if (!attestation.clinicianRole && q0) {
        attestation.clinicianRole = String(q0.code?.text || codingsOf(q0.code)[0]?.display || codingsOf(q0.code)[0]?.code || "");
      }
      const npi = Array.isArray(r.identifier)
        ? r.identifier.find((id: any) => String(id?.system ?? "").includes("us-npi") && id?.value)
        : null;
      if (npi) attestation.clinicianNpi = String(npi.value);
      const ph = Array.isArray(r.telecom) ? r.telecom.find((t: any) => t?.system === "phone" && t?.value) : null;
      if (ph) attestation.clinicianPhone = String(ph.value);
    } else if (r.resourceType === "Provenance") {
      if (r.recorded) attestation.recorded = String(r.recorded).slice(0, 10);
      if (codingsOf(r.activity).some((c) => c.code === "NOTARIZE")) attestation.notarized = true;
      const agents: any[] = Array.isArray(r.agent) ? r.agent : [];
      for (const ag of agents) {
        const types = codingsOf(ag?.type).map((c) => c.code);
        if (types.includes("attester")) {
          const wName = String(ag?.who?.display || formatPersonName(refMap.get(String(ag?.who?.reference ?? ""))) || "");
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

  const cprOrder = orders.find((o) => o.kind === "cpr");
  const cprStatus: AdiModel["cprStatus"] =
    cprOrder?.codeSlug === "dnr" ? "dnr" : cprOrder?.codeSlug === "attempt-cpr" ? "attempt-cpr" : null;

  const intvOrder = orders.find((o) => o.kind === "interventions");
  const treatmentLevel: AdiModel["treatmentLevel"] =
    intvOrder?.codeSlug === "comfort-focused"
      ? "comfort-focused"
      : intvOrder?.codeSlug === "selective-treatment"
        ? "selective-treatment"
        : intvOrder?.codeSlug === "full-treatment"
          ? "full-treatment"
          : null;

  const intubOrder = orders.find((o) => o.kind === "intubation");
  const intubationStatus: AdiModel["intubationStatus"] = !intubOrder
    ? null
    : intubOrder.doNotPerform === true || intubOrder.codeSlug === "do-not-intubate"
      ? "dni"
      : /trial|non-invasive/i.test(intubOrder.codeSlug)
        ? "limited"
        : "permitted";

  const transferOrder = orders.find((o) => o.kind === "transfer");
  const transferStatus = transferOrder ? transferOrder.detail || transferOrder.directive : "";
  const additionalOrderNote = intvOrder?.note || orders.find((o) => o.note)?.note || "";

  return {
    title,
    docKind,
    effectiveDate,
    reviewDate,
    jurisdiction,
    consentStatus,
    patientName,
    birthDate,
    gender,
    address,
    proxies,
    orders,
    cprStatus,
    treatmentLevel,
    intubationStatus,
    transferStatus,
    additionalOrderNote,
    whatMattersMost,
    preferences,
    attestation,
  };
}

/* ---------- Scoped Styles (.adi-*) ---------- */

const STYLE = `<style>
.adi-who { margin: 0 0 var(--space-2); font-size: var(--fs-base); color: var(--fg-2); display: flex; flex-wrap: wrap; gap: 0.2rem 1rem; }
.adi-who strong { color: var(--fg-1); }

.adi-code-banner { margin: var(--space-3) 0; padding: var(--space-4); border-radius: var(--radius-md); border: 2px solid var(--border-strong); }
.adi-code-dnr { background: #fdf2f8; border-color: #9d174d; border-left: 8px double #831843; color: #500724; }
.adi-code-selective { background: #fffbeb; border-color: #b45309; border-left: 8px solid #b45309; color: #78350f; }
.adi-code-full { background: #eff6ff; border-color: #0E6FB8; border-left: 8px solid #094D80; color: #0c3356; }
.adi-code-none { background: var(--bg-alt); border-color: var(--border-strong); border-left: 6px dashed var(--fg-2); color: var(--fg-1); }

.adi-code-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); }
.adi-code-title { margin: 0; font-size: var(--fs-xl); font-weight: 800; letter-spacing: -0.015em; line-height: 1.15; }
.adi-code-pill { display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; }
.adi-code-dnr .adi-code-pill { background: #831843; color: #fff; }
.adi-code-selective .adi-code-pill { background: #b45309; color: #fff; }
.adi-code-full .adi-code-pill { background: #094D80; color: #fff; }
.adi-code-none .adi-code-pill { background: var(--fg-2); color: #fff; }

.adi-code-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); gap: var(--space-2); margin-top: var(--space-3); }
.adi-code-cell { padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: rgba(255,255,255,0.86); border: 1px solid rgba(0,0,0,0.14); min-width: 0; }
.adi-code-cell .k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-2); }
.adi-code-cell .v { display: block; font-size: var(--fs-base); font-weight: 800; color: var(--fg-1); margin-top: 2px; }
.adi-code-cell.adi-stop { border-color: #9d174d; background: #fce7f3; }
.adi-code-cell.adi-stop .v { color: #831843; }
.adi-code-note { margin: var(--space-3) 0 0; padding-top: var(--space-2); border-top: 1px solid rgba(0,0,0,0.12); font-size: var(--fs-sm); color: var(--fg-1); }

.adi-proxy-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.adi-proxy-card { padding: var(--space-4); border: 1.5px solid var(--border-strong); border-top: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
.adi-proxy-primary { border-top-color: #094D80; background: #f8fbfe; }
.adi-proxy-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); }
.adi-proxy-rank { font-size: var(--fs-xs); font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: var(--brand-ink); background: var(--brand-wash); padding: 2px 8px; border-radius: var(--radius-pill); }
.adi-proxy-name { margin: 0; font-size: var(--fs-lg); font-weight: 700; color: var(--fg-1); }
.adi-proxy-meta { margin: 0; font-size: var(--fs-sm); color: var(--fg-2); }
.adi-proxy-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: auto; padding-top: var(--space-2); }
.adi-call-btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; min-height: 2.5rem; border-radius: var(--radius-md); background: var(--brand); color: var(--on-brand); font-weight: 700; font-size: var(--fs-sm); text-decoration: none; font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.adi-call-btn:hover { background: var(--brand-ink); color: var(--on-brand); }
.adi-call-alt { background: var(--surface); color: var(--brand-ink); border: 1.5px solid var(--brand); }
.adi-call-alt:hover { background: var(--brand-wash); color: var(--brand-ink); }

.adi-badge-dnp { display: inline-block; padding: 2px 8px; border-radius: var(--radius-sm); font-size: var(--fs-xs); font-weight: 800; background: #fce7f3; color: #831843; border: 1.5px solid #9d174d; }
.adi-badge-ok { display: inline-block; padding: 2px 8px; border-radius: var(--radius-sm); font-size: var(--fs-xs); font-weight: 700; background: #e0f2fe; color: #094D80; border: 1px solid #0E6FB8; }
.adi-badge-lim { display: inline-block; padding: 2px 8px; border-radius: var(--radius-sm); font-size: var(--fs-xs); font-weight: 700; background: #fef3c7; color: #92400e; border: 1px solid #b45309; }

.adi-quote { margin: var(--space-3) 0; padding: var(--space-4); border-left: 4px solid var(--brand); border-radius: 0 var(--radius-md) var(--radius-md) 0; background: var(--info-wash); font-family: var(--font-serif); font-size: var(--fs-md); line-height: 1.55; color: var(--fg-1); }
.adi-quote-label { display: block; font-family: var(--font-sans); font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--brand-ink); margin-bottom: var(--space-1); }
</style>`;

/* ---------- Renderer ---------- */

export const renderAdiPolst: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parseBundle(ctx.bundle);
  const age = computeAge(m.birthDate, m.effectiveDate);

  const docTypeLabel =
    m.docKind === "combined"
      ? "Advance Directive + POLST"
      : m.docKind === "polst"
        ? "POLST Medical Orders"
        : "Advance Healthcare Directive";

  const codeTag =
    m.cprStatus === "dnr"
      ? "⛔ DNR"
      : m.cprStatus === "attempt-cpr"
        ? "✓ Attempt CPR"
        : "No CPR Order Recorded";

  const whoBits: string[] = [];
  if (m.patientName) whoBits.push(`<strong>${esc(m.patientName)}</strong>`);
  if (m.birthDate) whoBits.push(`DOB <span class="mono">${esc(m.birthDate)}</span>${age != null ? ` (${age}y)` : ""}`);
  if (m.gender) whoBits.push(esc(m.gender));
  if (m.address) whoBits.push(esc(m.address));
  if (m.effectiveDate) whoBits.push(`Effective <span class="mono">${esc(fmtDate(m.effectiveDate))}</span>`);

  const headerHtml = `<header class="top">
<p class="codec-head-tags">
  <span class="tag">${esc(docTypeLabel)}</span>
  <span class="tag">${esc(codeTag)}</span>
  ${m.jurisdiction ? `<span class="tag">${esc(m.jurisdiction)}</span>` : ""}
</p>
<h1 tabindex="-1">${esc(m.title)}${m.patientName ? ` — ${esc(m.patientName)}` : ""}</h1>
${whoBits.length ? `<p class="adi-who">${whoBits.join(" · ")}</p>` : ""}
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // 1. HIGH-CONTRAST EMERGENCY CODE STATUS BANNER
  let bannerHtml = "";
  if (m.orders.length === 0) {
    bannerHtml = `<div class="adi-code-banner adi-code-none" role="status">
  <div class="adi-code-head">
    <p class="adi-code-title">Healthcare Proxy Directive — No Portable Medical Orders (POLST) Recorded</p>
    <span class="adi-code-pill">Orders Not Recorded</span>
  </div>
  <p class="adi-code-note">This record designates healthcare agent(s) below and does <strong>not</strong> contain signed DNR or POLST medical orders. Follow standard emergency protocols and contact the designated healthcare proxy.</p>
</div>`;
  } else {
    const isDnr = m.cprStatus === "dnr";
    const bannerClass = isDnr
      ? "adi-code-dnr"
      : m.treatmentLevel === "selective-treatment" || m.treatmentLevel === "comfort-focused"
        ? "adi-code-selective"
        : "adi-code-full";
    const bannerRole = isDnr || m.intubationStatus === "dni" || m.treatmentLevel === "comfort-focused" ? "alert" : "status";

    const headline =
      isDnr && m.intubationStatus === "dni"
        ? "⛔ DO NOT ATTEMPT RESUSCITATION (DNR) / DO NOT INTUBATE (DNI)"
        : isDnr
          ? "⛔ DO NOT ATTEMPT RESUSCITATION (DNR)"
          : m.cprStatus === "attempt-cpr"
            ? "✓ ATTEMPT CPR (FULL CODE)"
            : "PORTABLE MEDICAL ORDERS ACTIVE";

    const cprText =
      m.cprStatus === "dnr" ? "⛔ Do Not Attempt Resuscitation (DNR)" : m.cprStatus === "attempt-cpr" ? "✓ Attempt CPR" : "Not recorded";
    const treatText =
      m.treatmentLevel === "comfort-focused"
        ? "Comfort-Focused Treatment"
        : m.treatmentLevel === "selective-treatment"
          ? "Selective Treatment"
          : m.treatmentLevel === "full-treatment"
            ? "Full Treatment"
            : "Not recorded";
    const intubText =
      m.intubationStatus === "dni"
        ? "⛔ Do Not Intubate (DNI)"
        : m.intubationStatus === "limited"
          ? m.orders.find((o) => o.kind === "intubation")?.detail || "Limited / Non-invasive"
          : m.intubationStatus === "permitted"
            ? "Intubation Permitted"
            : "Not recorded";

    bannerHtml = `<div class="adi-code-banner ${bannerClass}" role="${bannerRole}">
  <div class="adi-code-head">
    <p class="adi-code-title">${esc(headline)}</p>
    <span class="adi-code-pill">${esc(treatText)}</span>
  </div>
  <div class="adi-code-grid">
    <div class="adi-code-cell${isDnr ? " adi-stop" : ""}"><span class="k">Code Status / CPR</span><span class="v">${esc(cprText)}</span></div>
    <div class="adi-code-cell${m.intubationStatus === "dni" ? " adi-stop" : ""}"><span class="k">Intubation</span><span class="v">${esc(intubText)}</span></div>
    <div class="adi-code-cell${m.treatmentLevel === "comfort-focused" ? " adi-stop" : ""}"><span class="k">Medical Interventions</span><span class="v">${esc(treatText)}</span></div>
    <div class="adi-code-cell"><span class="k">Hospital Transfer</span><span class="v">${esc(m.transferStatus || "Not recorded")}</span></div>
  </div>
  ${m.additionalOrderNote ? `<p class="adi-code-note"><strong>Clinician Order Guidance:</strong> ${esc(m.additionalOrderNote)}</p>` : ""}
</div>`;
  }

  // KPI strip
  const kpiTiles: string[] = [
    `<div class="kpi-tile"><span class="k">Healthcare Agents</span><span class="v">${m.proxies.length}</span><span class="d">${m.proxies[0] ? `Primary: ${esc(m.proxies[0].name)}` : "None recorded"}</span></div>`,
    `<div class="kpi-tile"><span class="k">Medical Orders</span><span class="v">${m.orders.length}</span><span class="d">${m.orders.length > 0 ? "LOINC 93037-0 POLST" : "No POLST orders"}</span></div>`,
    `<div class="kpi-tile"><span class="k">Effective Date</span><span class="v mono">${esc(m.effectiveDate ? fmtDate(m.effectiveDate) : "Not recorded")}</span><span class="d">${m.reviewDate ? `Review by ${esc(fmtDate(m.reviewDate))}` : m.jurisdiction ? esc(m.jurisdiction) : "Consent active"}</span></div>`,
  ];
  if (ctx.cardBytes != null) {
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">QR Card Size</span><span class="v">${esc(fmtBytesShort(ctx.cardBytes))}</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L` : "Compact card"}</span></div>`,
    );
  }
  const kpiHtml = `<div class="kpi-strip" id="adi-summary">\n${kpiTiles.join("\n")}\n</div>`;

  // 2. Prioritized Healthcare Proxy Call Cards
  const proxyCards = m.proxies
    .map((p, idx) => {
      const primaryTel = safeTelHref(p.phone);
      const altTel = safeTelHref(p.altPhone);
      const actionBits: string[] = [];
      if (p.phone) {
        actionBits.push(
          primaryTel
            ? `<a class="adi-call-btn" href="${esc(primaryTel)}">☎ Call ${esc(p.phone)}</a>`
            : `<span class="mono">${esc(p.phone)}</span>`,
        );
      }
      if (p.altPhone) {
        actionBits.push(
          altTel
            ? `<a class="adi-call-btn adi-call-alt" href="${esc(altTel)}">☎ Alt ${esc(p.altPhone)}</a>`
            : `<span class="mono">Alt: ${esc(p.altPhone)}</span>`,
        );
      }
      return `<div class="adi-proxy-card${idx === 0 ? " adi-proxy-primary" : ""}">
  <div class="adi-proxy-head">
    <span class="adi-proxy-rank">Priority ${p.priority}${idx === 0 ? " · Primary Agent" : ""}</span>
    ${p.relationship ? `<span class="tag">${esc(p.relationship)}</span>` : ""}
  </div>
  <h3 class="adi-proxy-name">${esc(p.name)}</h3>
  ${p.scope ? `<p class="adi-proxy-meta"><strong>Authority:</strong> ${esc(p.scope)}</p>` : ""}
  ${p.email ? `<p class="adi-proxy-meta mono">${esc(p.email)}</p>` : ""}
  ${actionBits.length ? `<div class="adi-proxy-actions">${actionBits.join("\n")}</div>` : `<p class="adi-proxy-meta">Phone: Not recorded</p>`}
</div>`;
    })
    .join("\n");

  const proxiesHtml = `<section id="adi-proxies">
<h2>Healthcare Proxies &amp; Decision-Makers (${m.proxies.length})</h2>
${m.proxies.length > 0 ? `<div class="adi-proxy-grid">${proxyCards}</div>` : `<p class="note">No healthcare proxy recorded in this Bundle.</p>`}
</section>`;

  // 3. Detailed Portable Medical Orders Table
  const orderRows = m.orders
    .map((o) => {
      const badge =
        o.doNotPerform === true
          ? `<span class="adi-badge-dnp">⛔ DO NOT PERFORM</span>`
          : /comfort|selective|trial|non-invasive/i.test(o.codeSlug)
            ? `<span class="adi-badge-lim">⚠ LIMITED / COMFORT</span>`
            : `<span class="adi-badge-ok">✓ PERMITTED / ACTIVE</span>`;
      return `<tr>
  <th scope="row">${esc(o.title)}</th>
  <td data-label="Status">${badge}</td>
  <td data-label="Directive">${esc(o.detail || o.directive)}</td>
  <td data-label="Guidance">${o.note ? esc(o.note) : "—"}</td>
</tr>`;
    })
    .join("\n");

  const ordersHtml =
    m.orders.length > 0
      ? `<section id="adi-orders">
<h2>Portable Medical Orders Detail (${m.orders.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Order</th><th>Status</th><th>Directive</th><th>Guidance</th></tr></thead>
<tbody>${orderRows}</tbody>
</table></div>
</section>`
      : "";

  // 4. Personal Values, Goals & Care Preferences
  const prefRows = m.preferences
    .map(
      (p) =>
        `<tr><th scope="row">${esc(p.label)}</th><td data-label="Preference">${esc(p.value)}</td><td data-label="LOINC" class="mono">${esc(p.code || "—")}</td></tr>`,
    )
    .join("\n");

  const valuesHtml =
    m.whatMattersMost || m.preferences.length > 0
      ? `<section id="adi-values">
<h2>Personal Values, Goals &amp; Care Preferences</h2>
${m.whatMattersMost ? `<blockquote class="adi-quote"><span class="adi-quote-label">What Matters Most (Patient-Expressed Goal)</span>“${esc(m.whatMattersMost)}”</blockquote>` : ""}
${
  m.preferences.length > 0
    ? `<div class="tablewrap stacks"><table>
<thead><tr><th>Domain</th><th>Preference</th><th>LOINC</th></tr></thead>
<tbody>${prefRows}</tbody>
</table></div>`
    : ""
}
</section>`
      : "";

  // 5. Clinician & Witness Attestation
  const a = m.attestation;
  const clinPhoneHref = a.clinicianPhone ? safeTelHref(a.clinicianPhone) : null;
  const clinLine = [a.clinicianName, a.clinicianRole].filter(Boolean).join(", ");
  const facts: string[] = [
    `<div><dt>Document Scope &amp; Status</dt><dd>${esc(docTypeLabel)}${m.consentStatus ? ` · Consent status: <strong>${esc(m.consentStatus)}</strong>` : ""}</dd></div>`,
    `<div><dt>Jurisdiction</dt><dd>${esc(m.jurisdiction || "Not recorded")}</dd></div>`,
    `<div><dt>Patient / Surrogate Signature</dt><dd class="mono">${esc(a.patientSignedDate ? fmtDate(a.patientSignedDate) : "Not recorded")}</dd></div>`,
    `<div><dt>Signing Clinician</dt><dd>${clinLine ? `${esc(clinLine)}${a.clinicianNpi ? ` · NPI <span class="mono">${esc(a.clinicianNpi)}</span>` : ""}` : "Not recorded"}${a.clinicianSignedDate ? ` · Signed <span class="mono">${esc(fmtDate(a.clinicianSignedDate))}</span>` : ""}</dd></div>`,
    `<div><dt>Clinician Phone</dt><dd>${a.clinicianPhone ? (clinPhoneHref ? `<a class="adi-call-btn adi-call-alt" href="${esc(clinPhoneHref)}">☎ ${esc(a.clinicianPhone)}</a>` : `<span class="mono">${esc(a.clinicianPhone)}</span>`) : "Not recorded"}</dd></div>`,
    `<div><dt>Witnesses</dt><dd>${a.witnesses.length > 0 ? esc(a.witnesses.join(" · ")) : "Not recorded"}</dd></div>`,
    `<div><dt>Notarization</dt><dd>${a.notarized ? "<strong>✓ Notarized</strong> (v3-ActCode NOTARIZE)" : "Not recorded"}</dd></div>`,
  ];

  const attestationHtml = `<section id="adi-attestation">
<h2>Legal Authority &amp; Attestation</h2>
<dl class="facts">${facts.join("\n")}</dl>
</section>`;

  const html = `${STYLE}\n${headerHtml}\n${bannerHtml}\n${kpiHtml}\n${proxiesHtml}\n${ordersHtml}\n${valuesHtml}\n${attestationHtml}`;

  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `${docTypeLabel} — ${codeTag}`,
      filename: "adi-polst-qr.png",
    },
    downloadName: "adi-polst.fhir.json",
  };
};

export const adiPolstPlugin: ViewerPlugin = {
  id: "adi-polst",
  label: "Advance Directives & POLST",
  canRender: scoreAdiPolst,
  render: renderAdiPolst,
};
