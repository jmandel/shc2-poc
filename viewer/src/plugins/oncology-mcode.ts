/**
 * oncology-mcode.ts — Cancer Treatment, Biomarker & Survivorship Passport (mCODE) visualization plugin.
 *
 * Pure FHIR R4 Bundle consumer (zero codec coupling): parses mCODE Patient, Practitioner, Organization,
 * Primary & Secondary Cancer Conditions, TNM Stage Group Observation (LOINC 21908-9 / 21902-2),
 * ECOG (89247-1) & Karnofsky (89243-0) performance status, Somatic Biomarker / Tumor Marker
 * Observations, Systemic Therapy MedicationStatements, Emergency Immunotherapy irAE Flags
 * (with honest codec-derived disclosure), Radiotherapy Courses, and Cancer Surgical Procedures.
 */
import { bundleResources, codingsOf, esc, fmtDate, pluginCssFor, profilesOf } from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

/* ---------- Pure FHIR Bundle scorer (zero codec internals) ---------- */

const TNM_STAGE_CODES = new Set(["21908-9", "21902-2", "399537006", "399588009"]);
const TNM_T_CODES = new Set(["21905-5", "21899-0", "399504009", "384625004"]);
const TNM_N_CODES = new Set(["21906-3", "21900-6", "399534004", "371494008"]);
const TNM_M_CODES = new Set(["21907-1", "21901-4", "399387003", "371497001"]);
const PERF_STATUS_LOINC = new Set(["89247-1", "89243-0"]);
const TUMOR_MARKER_SPECIFIC_LOINC = new Set(["85337-4", "85339-0", "48676-1", "85147-7", "81695-9", "94076-7"]);

/** Pure FHIR Bundle scorer for mCODE oncology treatment & survivorship passports. */
export function scoreOncologyMcode(bundle: any): number {
  const resources = bundleResources(bundle);
  let hasTnm = false;
  let hasPerf = false;
  let hasTumorMarker = false;
  let hasRadiotherapy = false;

  if (profilesOf(bundle).some((p) => p.includes("shc2-oncology-mcode-bundle"))) {
    return 100;
  }

  for (const r of resources) {
    if (
      profilesOf(r).some(
        (p) =>
          p.includes("hl7.org/fhir/us/mcode/StructureDefinition/mcode-") ||
          p.includes("lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-"),
      )
    ) {
      return 100;
    }
    if (r.resourceType === "Observation") {
      const codes = codingsOf(r.code);
      if (codes.some((c) => TNM_STAGE_CODES.has(c.code))) hasTnm = true;
      if (codes.some((c) => PERF_STATUS_LOINC.has(c.code))) hasPerf = true;
      if (codes.some((c) => TUMOR_MARKER_SPECIFIC_LOINC.has(c.code))) hasTumorMarker = true;
    } else if (r.resourceType === "Procedure") {
      const codes = codingsOf(r.code);
      if (codes.some((c) => c.system.includes("snomed.info") && (c.code === "1217123003" || c.code === "1287742003"))) {
        hasRadiotherapy = true;
      }
    }
  }

  if (hasTnm || hasRadiotherapy || hasTumorMarker || hasPerf) return 85;
  return 0;
}

/* ---------- Helpers ---------- */

const numFmt = new Intl.NumberFormat("en-US");

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function fmtPeriod(start?: string, end?: string): string {
  if (!start && !end) return "Not recorded";
  if (start && end) return `${fmtDate(start)} – ${fmtDate(end)}`;
  if (start) return `${fmtDate(start)} – Ongoing`;
  return `Ended ${fmtDate(end)}`;
}

function computeAge(birthDate?: string, refDate?: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}/.test(birthDate)) return null;
  const ref = refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate) ? refDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const y = Number(ref.slice(0, 4)) - Number(birthDate.slice(0, 4));
  const age = ref.slice(5, 10) >= birthDate.slice(5, 10) ? y : y - 1;
  return age >= 0 && age < 150 ? age : null;
}

function formatPersonName(r: any): string {
  const n = Array.isArray(r?.name) ? r.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
}

function sanitizeTelHref(phone: string): string | null {
  const cleaned = phone.trim();
  if (!cleaned) return null;
  const href = `tel:${cleaned}`;
  return /^tel:[+\d().\s-]+$/.test(href) ? href : null;
}

function isCodecDerived(r: any): boolean {
  const tags: any[] = Array.isArray(r?.meta?.tag) ? r.meta.tag : [];
  return tags.some(
    (t) => t?.code === "codec-derived" && String(t?.system ?? "").includes("lab.smarthealth.cards/CodeSystem/"),
  );
}

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${numFmt.format(n)} B`;
}

function fmtGy(cGy: number): string {
  const gy = cGy / 100;
  return Number.isInteger(gy) ? `${gy}` : gy.toFixed(1).replace(/\.0$/, "");
}

/* ---------- Domain Model & Parser ---------- */

interface PrimaryCancer {
  display: string;
  snomedCode: string;
  snomedDisplay: string;
  icd10Code: string;
  bodySite: string;
  laterality: string;
  clinicalStatus: string;
  diagnosisDate: string;
  stageSummaryText: string;
}

interface StageInfo {
  group: string;
  kind: "Clinical" | "Pathologic" | "Staged";
  t: string;
  n: string;
  m: string;
  date: string;
}

interface MetastaticSite {
  site: string;
  icd10: string;
  status: string;
}

interface BiomarkerRec {
  marker: string;
  hgncId: string;
  hgncSymbol: string;
  statusText: string;
  statusTone: "pos" | "neg" | "caut" | "neu";
  detail: string;
  date: string;
}

interface RegimenRec {
  name: string;
  status: string;
  statusReason: string;
  intent: string;
  start: string;
  end: string;
  cyclesCompleted: number | null;
  cyclesPlanned: number | null;
  cardiotoxicNote: string;
  otherNotes: string[];
}

interface ImmunoFlagRec {
  text: string;
  status: string;
  start: string;
  end: string;
  codecDerived: boolean;
}

interface RadiationRec {
  site: string;
  modality: string;
  totalDoseCgy: number | null;
  fractions: number | null;
  status: string;
  start: string;
  end: string;
  note: string;
}

interface SurgeryRec {
  procedure: string;
  date: string;
  status: string;
  marginCode: string;
  marginLabel: string;
  marginTone: "ok" | "caut" | "alert" | "neu";
}

interface OncologyModel {
  patient: { name: string; birthDate: string; gender: string };
  oncologist: { name: string; phone: string };
  center: { name: string; phone: string };
  primary: PrimaryCancer | null;
  stage: StageInfo | null;
  metastases: MetastaticSite[];
  ecog: { score: number; description: string; date: string } | null;
  karnofsky: { score: number; date: string } | null;
  biomarkers: BiomarkerRec[];
  regimens: RegimenRec[];
  immunoFlags: ImmunoFlagRec[];
  radiations: RadiationRec[];
  surgeries: SurgeryRec[];
  extraResources: { type: string; summary: string }[];
  latestDate: string;
}

function classifyBiomarkerTone(statusText: string, code: string): "pos" | "neg" | "caut" | "neu" {
  const s = statusText.toLowerCase();
  if (
    code === "LA9633-4" || code === "LA6576-8" || code === "LA6626-1" || code === "10828004" ||
    /\b(mutated|positive|present|high|msi-h|dmmr|amplified|fusion|rearranged|pathogenic|overexpressed)\b/.test(s)
  ) {
    return "pos";
  }
  if (
    code === "LA9634-2" || code === "LA6577-6" || code === "LA6627-9" || code === "260385009" ||
    /\b(not-detected|negative|absent|wild-?type|mss|pmmr|low)\b/.test(s)
  ) {
    return "neg";
  }
  if (/\b(equivocal|vus|indeterminate|intermediate|borderline)\b/.test(s)) {
    return "caut";
  }
  return "neu";
}

function ecogMeaning(score: number): string {
  switch (score) {
    case 0: return "Fully active, able to carry on all pre-disease performance without restriction";
    case 1: return "Restricted in strenuous activity; ambulatory and able to carry out light work";
    case 2: return "Ambulatory and capable of all self-care; up and about >50% of waking hours";
    case 3: return "Capable of only limited self-care; confined to bed or chair >50% of waking hours";
    case 4: return "Completely disabled; cannot carry on any self-care; totally confined to bed/chair";
    default: return "Recorded performance status";
  }
}

function parseOncologyBundle(bundle: any): OncologyModel {
  const resources = bundleResources(bundle);
  const byRef = new Map<string, any>();
  for (const entry of Array.isArray(bundle?.entry) ? bundle.entry : []) {
    const res = entry?.resource;
    if (!res) continue;
    if (typeof entry.fullUrl === "string" && entry.fullUrl) byRef.set(entry.fullUrl, res);
    if (res.resourceType && res.id) byRef.set(`${res.resourceType}/${res.id}`, res);
  }
  const resolveRef = (ref?: string): any => (ref ? byRef.get(ref) ?? null : null);

  const model: OncologyModel = {
    patient: { name: "", birthDate: "", gender: "" },
    oncologist: { name: "", phone: "" },
    center: { name: "", phone: "" },
    primary: null,
    stage: null,
    metastases: [],
    ecog: null,
    karnofsky: null,
    biomarkers: [],
    regimens: [],
    immunoFlags: [],
    radiations: [],
    surgeries: [],
    extraResources: [],
    latestDate: "",
  };

  const trackDate = (d?: string) => {
    if (d && /^\d{4}-\d{2}-\d{2}/.test(d)) {
      const ymd = d.slice(0, 10);
      if (!model.latestDate || ymd > model.latestDate) model.latestDate = ymd;
    }
  };

  for (const r of resources) {
    const profs = profilesOf(r);

    if (r.resourceType === "Patient") {
      model.patient.name = formatPersonName(r);
      if (r.birthDate) model.patient.birthDate = String(r.birthDate);
      if (r.gender) model.patient.gender = String(r.gender);
    } else if (r.resourceType === "Practitioner") {
      if (!model.oncologist.name) model.oncologist.name = formatPersonName(r);
      const tel = Array.isArray(r.telecom) ? r.telecom.find((t: any) => t?.system === "phone" && t?.value)?.value : null;
      if (tel && !model.oncologist.phone) model.oncologist.phone = String(tel);
    } else if (r.resourceType === "Organization") {
      if (r.name && !model.center.name) model.center.name = String(r.name);
      const tel = Array.isArray(r.telecom) ? r.telecom.find((t: any) => t?.system === "phone" && t?.value)?.value : null;
      if (tel && !model.center.phone) model.center.phone = String(tel);
    } else if (r.resourceType === "Condition") {
      const codes = codingsOf(r.code);
      const isSecondary =
        profs.some((p) => p.includes("mcode-secondary-cancer-condition")) ||
        codes.some((c) => c.code === "128462008");

      if (isSecondary) {
        const bs = Array.isArray(r.bodySite) ? r.bodySite[0] : null;
        const site = String(bs?.text || codingsOf(bs)[0]?.display || r.code?.text || "Metastatic site");
        const icd10 = codes.find((c) => c.system.includes("icd-10"))?.code ?? "";
        const status = codingsOf(r.clinicalStatus)[0]?.code ?? "active";
        model.metastases.push({ site, icd10, status });
      } else if (!model.primary) {
        const snomed = codes.find((c) => c.system.includes("snomed.info"));
        const icd10 = codes.find((c) => c.system.includes("icd-10"));
        const bs = Array.isArray(r.bodySite) ? r.bodySite[0] : null;
        const latExt = Array.isArray(bs?.extension)
          ? bs.extension.find((x: any) => String(x?.url ?? "").includes("laterality"))
          : null;
        const lat = latExt ? String(codingsOf(latExt.valueCodeableConcept)[0]?.display ?? "") : "";
        const bodySite = String(bs?.text || codingsOf(bs)[0]?.display || "");
        const diagDate = r.onsetDateTime ? String(r.onsetDateTime) : "";
        trackDate(diagDate);
        const stageSummaryText = String(r.stage?.[0]?.summary?.text ?? codingsOf(r.stage?.[0]?.summary)[0]?.display ?? "");
        model.primary = {
          display: String(r.code?.text || snomed?.display || codes[0]?.display || "Primary Cancer"),
          snomedCode: snomed?.code ?? "",
          snomedDisplay: snomed?.display ?? "",
          icd10Code: icd10?.code ?? "",
          bodySite,
          laterality: lat,
          clinicalStatus: codingsOf(r.clinicalStatus)[0]?.code ?? "",
          diagnosisDate: diagDate,
          stageSummaryText,
        };
      }
    } else if (r.resourceType === "Observation") {
      const codes = codingsOf(r.code);
      const codeSet = new Set(codes.map((c) => c.code));
      const effDate = r.effectiveDateTime ? String(r.effectiveDateTime) : "";
      trackDate(effDate);

      // TNM Stage Group (mcode-tnm-stage-group: hasMember[] referencing T/N/M Observations + component[] fallback)
      if (
        profs.some((p) => p.includes("tnm-stage-group")) ||
        codes.some((c) => TNM_STAGE_CODES.has(c.code))
      ) {
        const kind: "Clinical" | "Pathologic" | "Staged" =
          codeSet.has("21902-2") || codeSet.has("399588009")
            ? "Pathologic"
            : codeSet.has("21908-9") || codeSet.has("399537006")
              ? "Clinical"
              : "Staged";
        const group = String(
          r.valueCodeableConcept?.text || codingsOf(r.valueCodeableConcept)[0]?.display || "",
        )
          .replace(/^Stage\s+/i, "")
          .replace(/\s*\(AJCC\)$/i, "");
        let t = "",
          n = "",
          m = "";
        for (const memberRef of Array.isArray(r.hasMember) ? r.hasMember : []) {
          const member = resolveRef(memberRef?.reference);
          if (!member || member.resourceType !== "Observation") continue;
          const mc = new Set(codingsOf(member.code).map((c) => c.code));
          const mp = profilesOf(member);
          const v = String(
            member.valueCodeableConcept?.text || codingsOf(member.valueCodeableConcept)[0]?.display || "",
          );
          if (mp.some((p) => p.includes("primary-tumor")) || [...mc].some((c) => TNM_T_CODES.has(c))) t = v;
          else if (mp.some((p) => p.includes("regional-nodes")) || [...mc].some((c) => TNM_N_CODES.has(c))) n = v;
          else if (mp.some((p) => p.includes("distant-metastases")) || [...mc].some((c) => TNM_M_CODES.has(c))) m = v;
        }
        for (const comp of Array.isArray(r.component) ? r.component : []) {
          const cc = new Set(codingsOf(comp?.code).map((c) => c.code));
          const v = String(comp?.valueCodeableConcept?.text || codingsOf(comp?.valueCodeableConcept)[0]?.display || "");
          if (!t && [...cc].some((c) => TNM_T_CODES.has(c))) t = v;
          else if (!n && [...cc].some((c) => TNM_N_CODES.has(c))) n = v;
          else if (!m && [...cc].some((c) => TNM_M_CODES.has(c))) m = v;
        }
        model.stage = { group: group || "Staged", kind, t, n, m, date: effDate };
        continue;
      }

      // Standalone TNM T/N/M Category Observations (already rolled into TNM Stage Group via hasMember[])
      if (
        profs.some(
          (p) =>
            p.includes("tnm-primary-tumor") ||
            p.includes("tnm-regional-nodes") ||
            p.includes("tnm-distant-metastases"),
        ) ||
        codes.some((c) => TNM_T_CODES.has(c.code) || TNM_N_CODES.has(c.code) || TNM_M_CODES.has(c.code))
      ) {
        continue;
      }

      // ECOG
      if (profs.some((p) => p.includes("ecog")) || codeSet.has("89247-1")) {
        const val = isFiniteNum(r.valueInteger) ? r.valueInteger : isFiniteNum(r.valueQuantity?.value) ? r.valueQuantity.value : null;
        if (val != null) {
          const desc = codingsOf(r.interpretation?.[0])[0]?.display || ecogMeaning(val);
          model.ecog = { score: val, description: desc, date: effDate };
        }
        continue;
      }

      // Karnofsky
      if (profs.some((p) => p.includes("karnofsky")) || codeSet.has("89243-0")) {
        const val = isFiniteNum(r.valueInteger) ? r.valueInteger : isFiniteNum(r.valueQuantity?.value) ? r.valueQuantity.value : null;
        if (val != null) {
          model.karnofsky = { score: val, date: effDate };
        }
        continue;
      }

      // Tumor Marker / Somatic Genomic Variant
      if (
        profs.some((p) => p.includes("tumor-marker-test") || p.includes("genomic-variant")) ||
        codes.some((c) => TUMOR_MARKER_SPECIFIC_LOINC.has(c.code) || c.code === "69548-6")
      ) {
        const comps = Array.isArray(r.component) ? r.component : [];
        let hgncId = "";
        let hgncSymbol = "";
        let detail = String(r.note?.[0]?.text ?? "");
        for (const comp of comps) {
          const cc = new Set(codingsOf(comp?.code).map((c) => c.code));
          if (cc.has("48018-6")) {
            const c0 = codingsOf(comp?.valueCodeableConcept)[0];
            if (c0?.code) hgncId = c0.code;
            if (c0?.display) hgncSymbol = c0.display;
            else if (comp?.valueCodeableConcept?.text) hgncSymbol = String(comp.valueCodeableConcept.text);
          } else if (!detail && (cc.has("48005-3") || comp?.valueString)) {
            if (comp?.valueString) detail = String(comp.valueString);
          }
        }
        const marker = String(r.code?.text || hgncSymbol || codes[0]?.display || "Biomarker");
        const vcc0 = codingsOf(r.valueCodeableConcept)[0];
        const statusText = String(
          r.valueCodeableConcept?.text ||
            vcc0?.display ||
            (isFiniteNum(r.valueQuantity?.value) ? `${r.valueQuantity.value} ${r.valueQuantity.unit ?? ""}`.trim() : "Recorded"),
        );
        const statusTone = classifyBiomarkerTone(statusText, vcc0?.code ?? "");
        model.biomarkers.push({
          marker,
          hgncId,
          hgncSymbol,
          statusText,
          statusTone,
          detail,
          date: effDate,
        });
        continue;
      }

      // Preserve unknown Observations
      model.extraResources.push({
        type: "Observation",
        summary: `${String(r.code?.text || codes[0]?.display || codes[0]?.code || "Observation")}: ${String(r.valueString ?? r.valueCodeableConcept?.text ?? r.valueQuantity?.value ?? "recorded")}`,
      });
    } else if (r.resourceType === "MedicationStatement") {
      const name = String(r.medicationCodeableConcept?.text || codingsOf(r.medicationCodeableConcept)[0]?.display || "Systemic regimen");
      const status = String(r.status ?? "unknown");
      const sr0 = Array.isArray(r.statusReason) ? r.statusReason[0] : null;
      const statusReason = String(sr0?.text || codingsOf(sr0)[0]?.display || "");
      const intentExt = Array.isArray(r.extension)
        ? r.extension.find((x: any) => String(x?.url ?? "").includes("procedure-intent"))
        : null;
      const intent = intentExt
        ? String(intentExt.valueCodeableConcept?.text || codingsOf(intentExt.valueCodeableConcept)[0]?.display || "")
        : "";
      const start = r.effectivePeriod?.start ? String(r.effectivePeriod.start) : "";
      const end = r.effectivePeriod?.end ? String(r.effectivePeriod.end) : "";
      trackDate(end || start);

      let cyclesCompleted: number | null = null;
      let cyclesPlanned: number | null = null;
      let cardiotoxicNote = "";
      const otherNotes: string[] = [];

      for (const n of Array.isArray(r.note) ? r.note : []) {
        const txt = String(n?.text ?? "").trim();
        if (!txt) continue;
        const mFrac = /^Cycles:\s*(\d+)\s*\/\s*(\d+)/i.exec(txt);
        const mDone = /^Cycles\s+completed:\s*(\d+)/i.exec(txt);
        if (mFrac) {
          cyclesCompleted = Number(mFrac[1]);
          cyclesPlanned = Number(mFrac[2]);
        } else if (mDone) {
          cyclesCompleted = Number(mDone[1]);
        } else if (/cardiotoxic|anthracycline|doxorubicin|epirubicin|daunorubicin/i.test(txt)) {
          cardiotoxicNote = txt;
        } else {
          otherNotes.push(txt);
        }
      }

      model.regimens.push({
        name,
        status,
        statusReason,
        intent,
        start,
        end,
        cyclesCompleted,
        cyclesPlanned,
        cardiotoxicNote,
        otherNotes,
      });
    } else if (r.resourceType === "Flag") {
      const text = String(r.code?.text || codingsOf(r.code)[0]?.display || "Clinical safety flag");
      const start = r.period?.start ? String(r.period.start) : "";
      const end = r.period?.end ? String(r.period.end) : "";
      trackDate(end || start);
      model.immunoFlags.push({
        text,
        status: String(r.status ?? "active"),
        start,
        end,
        codecDerived: isCodecDerived(r),
      });
    } else if (r.resourceType === "Procedure") {
      const codes = codingsOf(r.code);
      const isRad =
        profs.some((p) => p.includes("radiotherapy")) ||
        codes.some((c) => c.code === "1217123003" || c.code === "1287742003") ||
        codingsOf(r.category).some((c) => c.code === "108290001");

      if (isRad) {
        const exts = Array.isArray(r.extension) ? r.extension : [];
        let fractions: number | null = null;
        let totalDoseCgy: number | null = null;
        let modality = "";
        let volSite = "";
        for (const ex of exts) {
          const url = String(ex?.url ?? "");
          if (url.includes("radiotherapy-sessions") && isFiniteNum(ex.valueUnsignedInt ?? ex.valueInteger)) {
            fractions = Number(ex.valueUnsignedInt ?? ex.valueInteger);
          } else if (url.includes("dose-delivered-to-volume")) {
            const subDose = Array.isArray(ex.extension) ? ex.extension.find((s: any) => s?.url === "totalDoseDelivered") : null;
            const v = subDose?.valueQuantity?.value;
            if (isFiniteNum(v)) {
              const unit = String(subDose?.valueQuantity?.code ?? subDose?.valueQuantity?.unit ?? "cGy").toLowerCase();
              totalDoseCgy = unit === "gy" ? Math.round(v * 100) : v;
            }
            const subVol = Array.isArray(ex.extension) ? ex.extension.find((s: any) => s?.url === "volume") : null;
            const volRes = resolveRef(subVol?.valueReference?.reference);
            if (volRes?.description) volSite = String(volRes.description);
          } else if (url.includes("modality-and-technique")) {
            const subTech = Array.isArray(ex.extension)
              ? ex.extension.find((s: any) => String(s?.url ?? "").includes("radiotherapy-technique"))
              : null;
            const subMod = Array.isArray(ex.extension)
              ? ex.extension.find((s: any) => String(s?.url ?? "").includes("radiotherapy-modality"))
              : null;
            const techLabel = String(
              subTech?.valueCodeableConcept?.text || codingsOf(subTech?.valueCodeableConcept)[0]?.display || "",
            );
            const modLabel = String(
              subMod?.valueCodeableConcept?.text || codingsOf(subMod?.valueCodeableConcept)[0]?.display || "",
            );
            modality = techLabel && !/^un-encoded$/i.test(techLabel) ? techLabel : modLabel;
          }
        }
        const site = String(r.bodySite?.[0]?.text || volSite || codingsOf(r.bodySite?.[0])[0]?.display || r.code?.text || "Target volume");
        const start = r.performedPeriod?.start ? String(r.performedPeriod.start) : "";
        const end = r.performedPeriod?.end ? String(r.performedPeriod.end) : "";
        trackDate(end || start);
        const note = String(r.note?.[0]?.text ?? "");
        model.radiations.push({
          site,
          modality: modality || "Radiotherapy",
          totalDoseCgy,
          fractions,
          status: String(r.status ?? "completed"),
          start,
          end,
          note,
        });
      } else {
        const proc = String(r.code?.text || codes[0]?.display || "Cancer surgical procedure");
        const date = String(r.performedDateTime ?? r.performedPeriod?.start ?? "");
        trackDate(date);
        const outC0 = codingsOf(r.outcome)[0];
        const outText = String(r.outcome?.text ?? outC0?.display ?? "");
        let marginCode = "";
        let marginLabel = "Not recorded";
        let marginTone: "ok" | "caut" | "alert" | "neu" = "neu";
        if (outC0?.code === "55182004" || outC0?.code === "1222638005" || /r0/i.test(outText)) {
          marginCode = "R0";
          marginLabel = "R0 — Clear margins";
          marginTone = "ok";
        } else if (outC0?.code === "1222639002" || /r1/i.test(outText)) {
          marginCode = "R1";
          marginLabel = "R1 — Microscopic residual";
          marginTone = "caut";
        } else if (outC0?.code === "1222640000" || /r2/i.test(outText)) {
          marginCode = "R2";
          marginLabel = "R2 — Macroscopic residual";
          marginTone = "alert";
        } else if (outText) {
          marginLabel = outText;
        }
        model.surgeries.push({
          procedure: proc,
          date,
          status: String(r.status ?? "completed"),
          marginCode,
          marginLabel,
          marginTone,
        });
      }
    }
  }

  return model;
}

/* ---------- Scoped Styles (.onc-*) ---------- */

const CSS = `
.onc-ident { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2); }
.onc-ident strong { color: var(--fg-1); }
.onc-irae { margin: var(--space-3) 0; padding: var(--space-4); border: 2px solid #B42318; border-left: 7px double #B42318; border-radius: var(--radius-md); background: #FEF2F2; color: var(--fg-1); }
.onc-irae-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.onc-irae-title { font-size: var(--fs-md); font-weight: 800; color: #8A1710; letter-spacing: -0.01em; }
.onc-irae-body { font-size: var(--fs-sm); line-height: 1.5; margin: 0 0 var(--space-2); }
.onc-irae-meta { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--fs-xs); color: var(--fg-2); align-items: center; }
.onc-cardio-warn { margin: var(--space-3) 0; padding: var(--space-3) var(--space-4); border: 1.5px solid #B47B00; border-left: 5px solid #B47B00; border-radius: var(--radius-md); background: #FFFBF0; color: var(--fg-1); font-size: var(--fs-sm); }
.onc-cardio-warn strong { color: #6E4900; }
.onc-derived { display: inline-flex; align-items: center; padding: 1px 8px; border: 1px dashed var(--border-strong); border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 600; color: var(--fg-2); background: var(--surface); }
.onc-hero { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--space-4); align-items: start; margin: var(--space-4) 0; padding: var(--space-4); border: 1px solid var(--border-strong); border-top: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); }
@media (max-width: 40rem) { .onc-hero { grid-template-columns: minmax(0, 1fr); } }
.onc-hero-k { font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); }
.onc-hero-dx { font-size: var(--fs-xl); font-weight: 750; color: var(--fg-1); line-height: 1.2; margin: 4px 0 6px; overflow-wrap: anywhere; }
.onc-hero-meta { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-3); font-size: var(--fs-sm); color: var(--fg-2); }
.onc-stage-box { min-width: 9.5rem; padding: var(--space-3) var(--space-4); border: 2px solid var(--fg-1); border-radius: var(--radius-md); background: var(--bg-alt); text-align: center; }
.onc-stage-k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--fg-2); }
.onc-stage-v { display: block; font-size: 1.75rem; font-weight: 800; color: var(--fg-1); line-height: 1.15; margin: 2px 0 4px; letter-spacing: -0.02em; }
.onc-stage-tnm { display: inline-block; font-family: var(--font-mono); font-size: var(--fs-xs); font-weight: 700; padding: 2px 8px; border-radius: var(--radius-sm); background: var(--surface); border: 1px solid var(--border-strong); color: var(--fg-1); }
.onc-stage-dt { display: block; font-size: 0.72rem; color: var(--fg-3); margin-top: 4px; }
.onc-mets { margin-top: var(--space-3); padding-top: var(--space-2); border-top: 1px solid var(--border-subtle); display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; font-size: var(--fs-xs); }
.onc-met-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: var(--radius-pill); background: #FDECEB; border: 1px solid #B42318; color: #8A1710; font-weight: 700; }
.onc-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 12px; font-size: var(--fs-xs); font-weight: 700; line-height: 1.35; border: 1px solid var(--border-strong); background: var(--surface-alt); color: var(--fg-2); white-space: normal; overflow-wrap: anywhere; max-width: 100%; }
.onc-pill-pos { background: #E8F4FB; border-color: #0E6FB8; color: #094D80; }
.onc-pill-alert { background: #FDECEB; border-color: #B42318; color: #8A1710; }
.onc-pill-ok { background: #E6F6EC; border-color: #2A7B4F; color: #165232; }
.onc-pill-caut { background: #FFF7E0; border-color: #B47B00; color: #6E4900; }
.onc-ecog-dots { display: inline-flex; gap: 4px; margin-top: 4px; }
.onc-ecog-dot { width: 10px; height: 10px; border-radius: 50%; border: 1.5px solid var(--border-strong); background: var(--surface); }
.onc-ecog-dot.onc-on { background: var(--brand); border-color: var(--brand-ink); }
.onc-bio-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11.5rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.onc-bio-chip { padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: 4px; }
.onc-bio-chip.onc-bio-pos { border-color: #0E6FB8; border-left: 4px solid #0E6FB8; background: #F4FAFE; }
.onc-bio-chip.onc-bio-caut { border-color: #B47B00; border-left: 4px solid #B47B00; background: #FFFDF5; }
.onc-bio-chip.onc-bio-neg { border-left: 4px solid var(--border-strong); background: var(--surface); }
.onc-bio-top { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-2); }
.onc-bio-gene { font-size: var(--fs-md); font-weight: 800; color: var(--fg-1); }
.onc-bio-hgnc { font-size: 0.7rem; color: var(--fg-3); font-family: var(--font-mono); }
.onc-bio-detail { font-size: var(--fs-xs); font-family: var(--font-mono); font-weight: 600; color: var(--fg-1); }
.onc-bio-date { font-size: 0.72rem; color: var(--fg-3); margin-top: auto; }
.onc-reg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.onc-reg-card { padding: var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: var(--space-2); }
.onc-reg-card.onc-reg-active { border-left: 4px solid var(--brand); }
.onc-reg-card.onc-reg-stopped { border-left: 4px solid #B42318; background: #FFFCFC; }
.onc-reg-card.onc-reg-done { border-left: 4px solid #2A7B4F; }
.onc-reg-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: var(--space-2); }
.onc-reg-name { font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); line-height: 1.25; }
.onc-reg-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.onc-prog-wrap { margin-top: 2px; }
.onc-prog-lbl { display: flex; justify-content: space-between; font-size: var(--fs-xs); font-weight: 600; color: var(--fg-2); margin-bottom: 4px; font-variant-numeric: tabular-nums; }
.onc-prog-track { height: 10px; border-radius: var(--radius-pill); background: var(--border-subtle); overflow: hidden; border: 1px solid var(--border); }
.onc-prog-fill { height: 100%; background: var(--brand); border-radius: var(--radius-pill); }
.onc-prog-fill.onc-fill-done { background: #2A7B4F; }
.onc-prog-fill.onc-fill-stop { background: #B45309; }
.onc-rad-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.onc-rad-card { padding: var(--space-4); border: 1px solid var(--border); border-top: 3px solid #6E4FA2; border-radius: var(--radius-md); background: var(--surface); min-width: 0; overflow-wrap: anywhere; }
.onc-rad-dose { font-size: var(--fs-xl); font-weight: 800; color: var(--fg-1); font-variant-numeric: tabular-nums; margin: 4px 0; }
.onc-rad-dose span { font-size: var(--fs-sm); font-weight: 600; color: var(--fg-2); }
`;

/* ---------- Main Renderer ---------- */

export const renderOncologyMcode: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parseOncologyBundle(ctx.bundle);
  const age = computeAge(m.patient.birthDate, m.latestDate || m.primary?.diagnosisDate);
  const title = m.patient.name ? `Oncology Passport — ${m.patient.name}` : "Oncology Treatment Passport";

  const activeImmunoFlags = m.immunoFlags.filter((f) => f.status !== "inactive");
  const cardioNotes = m.regimens.filter((r) => r.cardiotoxicNote).map((r) => ({ reg: r.name, note: r.cardiotoxicNote }));
  const phone = m.center.phone || m.oncologist.phone;
  const telHref = phone ? sanitizeTelHref(phone) : null;

  // Header tags
  const headTags: string[] = [`<span class="tag">Oncology Passport (mCODE)</span>`];
  if (m.primary?.clinicalStatus) {
    const cs = m.primary.clinicalStatus;
    const pillCls = cs === "remission" || cs === "resolved" ? "onc-pill onc-pill-ok" : cs === "recurrence" ? "onc-pill onc-pill-alert" : "onc-pill onc-pill-pos";
    headTags.push(`<span class="${pillCls}">${esc(cs.charAt(0).toUpperCase() + cs.slice(1))}</span>`);
  }
  if (m.stage?.group) headTags.push(`<span class="tag">Stage ${esc(m.stage.group)}</span>`);
  if (activeImmunoFlags.length > 0) headTags.push(`<span class="onc-pill onc-pill-alert">⚠ Immunotherapy irAE Alert</span>`);

  // Identity strip
  const identParts: string[] = [];
  if (m.patient.name) identParts.push(`<span><strong>Patient:</strong> ${esc(m.patient.name)}</span>`);
  if (m.patient.birthDate) {
    identParts.push(`<span><strong>DOB:</strong> <span class="mono">${esc(m.patient.birthDate)}</span>${age != null ? ` (${age} yr)` : ""}</span>`);
  }
  if (m.patient.gender) identParts.push(`<span><strong>Sex:</strong> ${esc(m.patient.gender)}</span>`);
  if (m.oncologist.name) identParts.push(`<span><strong>Oncologist:</strong> ${esc(m.oncologist.name)}</span>`);
  if (m.center.name) identParts.push(`<span><strong>Center:</strong> ${esc(m.center.name)}</span>`);

  const headerHtml = `<header class="top">
<p class="codec-head-tags">${headTags.join("")}</p>
<h1 tabindex="-1">${esc(title)}</h1>
<div class="onc-ident">${identParts.join("")}</div>
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // 1. Emergency Immunotherapy irAE Alert Banner (FIRST — life-safety priority)
  const iraeHtml = activeImmunoFlags
    .map((f) => `<div class="onc-irae" role="alert">
  <div class="onc-irae-head">
    <span class="onc-irae-title">⚠ EMERGENCY IMMUNOTHERAPY ALERT — irAE RISK</span>
    ${f.codecDerived ? `<span class="onc-derived">codec-derived safety flag</span>` : ""}
  </div>
  <p class="onc-irae-body">${esc(f.text)}</p>
  <div class="onc-irae-meta">
    ${f.start || f.end ? `<span><strong>Exposure period:</strong> ${esc(fmtPeriod(f.start, f.end))}</span>` : ""}
    ${phone ? `<span><strong>Urgent Oncology Contact:</strong> ${telHref ? `<a href="${esc(telHref)}"><strong>${esc(phone)}</strong></a>` : esc(phone)}</span>` : ""}
  </div>
</div>`)
    .join("\n");

  // Cardiotoxic cumulative dose safety banner (e.g., Doxorubicin survivorship alert)
  const cardioHtml =
    cardioNotes.length > 0
      ? `<div class="onc-cardio-warn" role="status">
  <strong>⚠ Lifetime Cardiotoxic Exposure Recorded:</strong>
  ${cardioNotes.map((c) => `${esc(c.note)} (${esc(c.reg)})`).join(" · ")} — Consider baseline/surveillance echocardiography and cumulative anthracycline limits.
</div>`
      : "";

  // 2. Primary Cancer Hero + Bold TNM Stage Badge
  let heroHtml = "";
  if (m.primary) {
    const tnmParts = [m.stage?.t, m.stage?.n, m.stage?.m].filter(Boolean).join(" · ");
    const stageBlock = m.stage
      ? `<div class="onc-stage-box" aria-label="${esc(`Cancer Stage ${m.stage.group}${tnmParts ? `, ${tnmParts}` : ""}`)}">
          <span class="onc-stage-k">${esc(m.stage.kind)} Stage</span>
          <span class="onc-stage-v">${esc(m.stage.group)}</span>
          ${tnmParts ? `<span class="onc-stage-tnm">${esc(tnmParts)}</span>` : ""}
          ${m.stage.date ? `<span class="onc-stage-dt">${esc(fmtDate(m.stage.date))}</span>` : ""}
        </div>`
      : m.primary.stageSummaryText
        ? `<div class="onc-stage-box"><span class="onc-stage-k">Stage</span><span class="onc-stage-v" style="font-size:1.15rem;">${esc(m.primary.stageSummaryText)}</span></div>`
        : `<div class="onc-stage-box"><span class="onc-stage-k">Stage</span><span class="onc-stage-v" style="font-size:1rem;color:var(--fg-3);">Not recorded</span></div>`;

    const metaBits: string[] = [];
    if (m.primary.bodySite) metaBits.push(`<span><strong>Site:</strong> ${esc(m.primary.bodySite)}</span>`);
    if (m.primary.diagnosisDate) metaBits.push(`<span><strong>Diagnosed:</strong> ${esc(fmtDate(m.primary.diagnosisDate))}</span>`);
    if (m.primary.icd10Code) metaBits.push(`<span class="mono">ICD-10: ${esc(m.primary.icd10Code)}</span>`);
    if (m.primary.snomedCode) metaBits.push(`<span class="mono">SNOMED: ${esc(m.primary.snomedCode)}</span>`);

    const metsHtml =
      m.metastases.length > 0
        ? `<div class="onc-mets"><strong>Metastatic sites (${m.metastases.length}):</strong> ${m.metastases
            .map((ms) => `<span class="onc-met-chip">◆ ${esc(ms.site)}${ms.icd10 ? ` <span class="mono">(${esc(ms.icd10)})</span>` : ""}</span>`)
            .join("")}</div>`
        : "";

    heroHtml = `<div class="onc-hero">
  <div style="min-width:0;">
    <span class="onc-hero-k">Primary Cancer Diagnosis</span>
    <div class="onc-hero-dx">${esc(m.primary.display)}</div>
    ${m.primary.snomedDisplay && m.primary.snomedDisplay.toLowerCase() !== m.primary.display.toLowerCase() ? `<div class="note" style="margin-bottom:6px;">${esc(m.primary.snomedDisplay)}</div>` : ""}
    <div class="onc-hero-meta">${metaBits.join("")}</div>
    ${metsHtml}
  </div>
  ${stageBlock}
</div>`;
  }

  // 3. KPI Strip (ECOG, Karnofsky, Biomarkers, Treatments, QR size)
  const posMarkers = m.biomarkers.filter((b) => b.statusTone === "pos").length;
  const ecogDots =
    m.ecog != null
      ? `<div class="onc-ecog-dots" aria-hidden="true">${[0, 1, 2, 3, 4]
          .map((n) => `<i class="onc-ecog-dot${n <= m.ecog!.score ? " onc-on" : ""}"></i>`)
          .join("")}</div>`
      : "";

  const kpiHtml = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">ECOG Performance</span>
  <span class="v">${m.ecog != null ? `ECOG ${m.ecog.score}` : "Not recorded"}</span>
  ${ecogDots}
  <span class="d">${m.ecog ? esc(m.ecog.description.slice(0, 58) + (m.ecog.description.length > 58 ? "…" : "")) : m.karnofsky ? `KPS ${m.karnofsky.score}%` : "No performance score"}</span>
</div>
${m.karnofsky != null ? `<div class="kpi-tile"><span class="k">Karnofsky (KPS)</span><span class="v">${m.karnofsky.score}%</span><span class="d">${m.karnofsky.date ? esc(fmtDate(m.karnofsky.date)) : "Functional score"}</span></div>` : ""}
<div class="kpi-tile">
  <span class="k">Biomarkers Tested</span>
  <span class="v">${m.biomarkers.length}</span>
  <span class="d">${m.biomarkers.length > 0 ? `${posMarkers} positive / actionable` : "None recorded"}</span>
</div>
<div class="kpi-tile">
  <span class="k">Therapies Recorded</span>
  <span class="v">${m.regimens.length + m.radiations.length + m.surgeries.length}</span>
  <span class="d">${m.regimens.length} systemic · ${m.radiations.length} RT · ${m.surgeries.length} surgery</span>
</div>
${ctx.cardBytes != null ? `<div class="kpi-tile"><span class="k">QR card size</span><span class="v">${esc(fmtBytesShort(ctx.cardBytes))}</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L` : "Compact card"}</span></div>` : ""}
</div>`;

  // 4. Somatic Biomarker Chips
  const bioSection =
    m.biomarkers.length > 0
      ? `<section id="onc-biomarkers">
<h2>Somatic Biomarkers &amp; Molecular Profile (${m.biomarkers.length})</h2>
<div class="onc-bio-grid">${m.biomarkers
          .map((b) => {
            const sym = b.statusTone === "pos" ? "●" : b.statusTone === "caut" ? "◇" : b.statusTone === "neg" ? "○" : "·";
            const pillCls =
              b.statusTone === "pos"
                ? "onc-pill onc-pill-pos"
                : b.statusTone === "caut"
                  ? "onc-pill onc-pill-caut"
                  : "onc-pill";
            const chipCls = b.statusTone === "pos" ? "onc-bio-pos" : b.statusTone === "caut" ? "onc-bio-caut" : "onc-bio-neg";
            return `<div class="onc-bio-chip ${chipCls}">
  <div class="onc-bio-top">
    <span class="onc-bio-gene">${esc(b.marker)}</span>
    ${b.hgncId ? `<span class="onc-bio-hgnc">${esc(b.hgncId)}</span>` : ""}
  </div>
  <div><span class="${pillCls}">${sym} ${esc(b.statusText.toUpperCase())}</span></div>
  ${b.detail ? `<div class="onc-bio-detail">${esc(b.detail)}</div>` : ""}
  ${b.date ? `<div class="onc-bio-date">Tested ${esc(fmtDate(b.date))}</div>` : ""}
</div>`;
          })
          .join("\n")}</div>
</section>`
      : "";

  // 5. Systemic Therapy Regimens & Cycle Progress Bars
  const regSection =
    m.regimens.length > 0
      ? `<section id="onc-regimens">
<h2>Systemic Therapy Regimens (${m.regimens.length})</h2>
<div class="onc-reg-grid">${m.regimens
          .map((r) => {
            const cardCls = r.status === "active" ? "onc-reg-active" : r.status === "stopped" ? "onc-reg-stopped" : "onc-reg-done";
            const stPillCls =
              r.status === "active"
                ? "onc-pill onc-pill-pos"
                : r.status === "stopped"
                  ? "onc-pill onc-pill-alert"
                  : r.status === "completed"
                    ? "onc-pill onc-pill-ok"
                    : "onc-pill";
            const reasonPretty = r.statusReason
              ? r.statusReason.replace(/^stopped-/, "Stopped: ")
              : r.status.charAt(0).toUpperCase() + r.status.slice(1);

            let cycleHtml = "";
            if (r.cyclesCompleted != null && r.cyclesPlanned != null && r.cyclesPlanned > 0) {
              const pct = Math.min(100, Math.round((r.cyclesCompleted / r.cyclesPlanned) * 100));
              const fillCls = r.status === "completed" || pct >= 100 ? "onc-fill-done" : r.status === "stopped" ? "onc-fill-stop" : "";
              cycleHtml = `<div class="onc-prog-wrap">
  <div class="onc-prog-lbl"><span>Cycle progress</span><span class="mono">${r.cyclesCompleted} / ${r.cyclesPlanned} cycles (${pct}%)</span></div>
  <div class="onc-prog-track" role="progressbar" aria-valuenow="${r.cyclesCompleted}" aria-valuemin="0" aria-valuemax="${r.cyclesPlanned}" aria-label="${esc(`${r.name}: ${r.cyclesCompleted} of ${r.cyclesPlanned} cycles completed`)}"><div class="onc-prog-fill ${fillCls}" style="width:${pct}%"></div></div>
</div>`;
            } else if (r.cyclesCompleted != null) {
              cycleHtml = `<div class="note"><strong>Cycles completed:</strong> <span class="mono">${r.cyclesCompleted}</span> (ongoing / maintenance)</div>`;
            }

            return `<div class="onc-reg-card ${cardCls}">
  <div class="onc-reg-head">
    <span class="onc-reg-name">${esc(r.name)}</span>
    <div class="onc-reg-tags">
      <span class="${stPillCls}">${esc(reasonPretty)}</span>
      ${r.intent ? `<span class="onc-pill">${esc(r.intent)}</span>` : ""}
    </div>
  </div>
  <div class="note">${esc(fmtPeriod(r.start, r.end))}</div>
  ${cycleHtml}
  ${r.cardiotoxicNote ? `<div class="note" style="color:#6E4900;font-weight:600;">⚠ ${esc(r.cardiotoxicNote)}</div>` : ""}
  ${r.otherNotes.length > 0 ? `<div class="note">${esc(r.otherNotes.join(" · "))}</div>` : ""}
</div>`;
          })
          .join("\n")}</div>
</section>`
      : "";

  // 6. Radiation Therapy Courses (Gy / Fractions Cards)
  const radSection =
    m.radiations.length > 0
      ? `<section id="onc-radiation">
<h2>Radiation Therapy Courses (${m.radiations.length})</h2>
<div class="onc-rad-grid">${m.radiations
          .map((rad) => {
            const gyStr = rad.totalDoseCgy != null ? `${fmtGy(rad.totalDoseCgy)} Gy` : "Dose not recorded";
            const fxStr = rad.fractions != null ? `${rad.fractions} fraction${rad.fractions === 1 ? "" : "s"}` : "";
            const perFx =
              rad.totalDoseCgy != null && rad.fractions != null && rad.fractions > 0
                ? `${(rad.totalDoseCgy / 100 / rad.fractions).toFixed(2).replace(/\.?0+$/, "")} Gy/fx`
                : "";
            return `<div class="onc-rad-card">
  <div class="onc-reg-head">
    <span class="onc-hero-k">${esc(rad.modality)}</span>
    <span class="onc-pill ${rad.status === "completed" ? "onc-pill-ok" : "onc-pill-pos"}">${esc(rad.status)}</span>
  </div>
  <div class="onc-rad-dose">${esc(gyStr)}${fxStr ? ` <span>/ ${esc(fxStr)}</span>` : ""}</div>
  <div style="font-weight:650;font-size:var(--fs-sm);margin-bottom:4px;">${esc(rad.site)}</div>
  <div class="note">${esc(fmtPeriod(rad.start, rad.end))}${rad.totalDoseCgy != null ? ` · <span class="mono">${numFmt.format(rad.totalDoseCgy)} cGy</span>` : ""}${perFx ? ` (${esc(perFx)})` : ""}</div>
</div>`;
          })
          .join("\n")}</div>
</section>`
      : "";

  // 7. Surgical Procedures Table (.tablewrap.stacks)
  const surgSection =
    m.surgeries.length > 0
      ? `<section id="onc-surgeries">
<h2>Cancer Surgical Procedures (${m.surgeries.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Procedure</th><th>Date</th><th>Margin Outcome</th><th>Status</th></tr></thead>
<tbody>${m.surgeries
          .map((s) => {
            const toneCls =
              s.marginTone === "ok"
                ? "onc-pill onc-pill-ok"
                : s.marginTone === "caut"
                  ? "onc-pill onc-pill-caut"
                  : s.marginTone === "alert"
                    ? "onc-pill onc-pill-alert"
                    : "onc-pill";
            return `<tr>
  <th scope="row">${esc(s.procedure)}</th>
  <td data-label="Date" class="mono">${esc(s.date ? fmtDate(s.date) : "Not recorded")}</td>
  <td data-label="Margin Outcome"><span class="${toneCls}">${esc(s.marginLabel)}</span></td>
  <td data-label="Status">${esc(s.status)}</td>
</tr>`;
          })
          .join("\n")}</tbody>
</table></div>
</section>`
      : "";

  // Extra unmapped findings
  const extraHtml =
    m.extraResources.length > 0
      ? `<details><summary>Additional recorded observations (${m.extraResources.length})</summary>
<ul class="dense">${m.extraResources.map((x) => `<li><strong>${esc(x.type)}:</strong> ${esc(x.summary)}</li>`).join("")}</ul>
</details>`
      : "";

  // Care team & provenance
  const facts: string[] = [];
  if (m.oncologist.name) facts.push(`<div><dt>Primary Oncologist</dt><dd>${esc(m.oncologist.name)}</dd></div>`);
  if (m.center.name) facts.push(`<div><dt>Cancer Center</dt><dd>${esc(m.center.name)}</dd></div>`);
  if (phone) {
    facts.push(`<div><dt>Oncology Triage Phone</dt><dd>${telHref ? `<a href="${esc(telHref)}">${esc(phone)}</a>` : esc(phone)}</dd></div>`);
  }
  if (m.immunoFlags.some((f) => f.codecDerived)) {
    facts.push(`<div><dt>Derived Safety Flags</dt><dd><span class="onc-derived">codec-derived</span> Immune checkpoint inhibitor irAE emergency alert synthesized deterministically from active/recent immunotherapy exposure.</dd></div>`);
  }
  const factsHtml =
    facts.length > 0
      ? `<section id="onc-provenance"><h2>Oncology Care Team &amp; Provenance</h2><dl class="facts">${facts.join("")}</dl></section>`
      : "";

  return {
    html: `${pluginCssFor({ id: "oncology-mcode", css: CSS })}${headerHtml}\n${iraeHtml}\n${cardioHtml}\n${heroHtml}\n${kpiHtml}\n${bioSection}\n${regSection}\n${radSection}\n${surgSection}\n${extraHtml}\n${factsHtml}`,
    hasDayPanel: false,
    shareCaption: {
      caption: `${title}${m.stage?.group ? ` (Stage ${m.stage.group})` : ""}`,
      filename: "oncology-mcode-qr.png",
    },
    downloadName: "oncology-mcode.fhir.json",
  };
};

export const oncologyMcodePlugin: ViewerPlugin = {
  id: "oncology-mcode",
  label: "Oncology Passport (mCODE)",
  canRender: scoreOncologyMcode,
  render: renderOncologyMcode,
  css: CSS,
};
