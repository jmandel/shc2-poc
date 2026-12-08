/**
 * web/core/viewer/view-models/oncology-mcode.ts — Pure TypeScript ViewModel & FHIR scorer
 * for mCODE Oncology Treatment, Biomarker & Survivorship Passports.
 *
 * ZERO React, ZERO DOM, ZERO HTML strings, ZERO Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  computeAge,
  extractNotes,
  extractPhone,
  findExtension,
  formatPersonName,
  indexBundle,
  isCodecDerived,
  isFiniteNum,
  joinNotes,
  profilesOf,
  resolveRef,
  safeTelHref,
} from "../fhir-helpers.ts";

const TNM_STAGE_CODES = new Set(["21908-9", "21902-2", "399537006", "399588009"]);
const TNM_T_CODES = new Set(["21905-5", "21899-0", "399504009", "384625004"]);
const TNM_N_CODES = new Set(["21906-3", "21900-6", "399534004", "371494008"]);
const TNM_M_CODES = new Set(["21907-1", "21901-4", "399387003", "371497001"]);
const PERF_STATUS_LOINC = new Set(["89247-1", "89243-0"]);
const TUMOR_MARKER_SPECIFIC_LOINC = new Set([
  "85337-4",
  "85339-0",
  "48676-1",
  "85147-7",
  "81695-9",
  "94076-7",
]);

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
      if (
        codes.some(
          (c) =>
            c.system.includes("snomed.info") &&
            (c.code === "1217123003" || c.code === "1287742003"),
        )
      ) {
        hasRadiotherapy = true;
      }
    }
  }

  if (hasTnm || hasRadiotherapy || hasTumorMarker || hasPerf) return 85;
  return 0;
}

export function fmtGy(cGy: number): string {
  const gy = cGy / 100;
  return Number.isInteger(gy) ? `${gy}` : gy.toFixed(1).replace(/\.0$/, "");
}

export interface PrimaryCancer {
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

export interface StageInfo {
  group: string;
  kind: "Clinical" | "Pathologic" | "Staged";
  t: string;
  n: string;
  m: string;
  date: string;
}

export interface MetastaticSite {
  site: string;
  icd10: string;
  status: string;
}

export interface BiomarkerRec {
  marker: string;
  hgncId: string;
  hgncSymbol: string;
  statusText: string;
  statusTone: "pos" | "neg" | "caut" | "neu";
  detail: string;
  date: string;
}

export interface RegimenRec {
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

export interface ImmunoFlagRec {
  text: string;
  status: string;
  start: string;
  end: string;
  codecDerived: boolean;
}

export interface RadiationRec {
  site: string;
  modality: string;
  totalDoseCgy: number | null;
  fractions: number | null;
  status: string;
  start: string;
  end: string;
  note: string;
}

export interface SurgeryRec {
  procedure: string;
  date: string;
  status: string;
  marginCode: string;
  marginLabel: string;
  marginTone: "ok" | "caut" | "alert" | "neu";
}

export interface OncologyMcodeViewModel {
  title: string;
  patient: { name: string; birthDate: string; gender: string; age: number | null };
  oncologist: { name: string; phone: string };
  center: { name: string; phone: string };
  urgentPhone: string;
  urgentTelHref: string;
  primary: PrimaryCancer | null;
  stage: StageInfo | null;
  tnmParts: string;
  metastases: MetastaticSite[];
  ecog: { score: number; description: string; date: string } | null;
  karnofsky: { score: number; date: string } | null;
  biomarkers: BiomarkerRec[];
  positiveBiomarkerCount: number;
  regimens: RegimenRec[];
  immunoFlags: ImmunoFlagRec[];
  activeImmunoFlags: ImmunoFlagRec[];
  hasCodecDerivedFlags: boolean;
  cardioNotes: { reg: string; note: string }[];
  radiations: RadiationRec[];
  surgeries: SurgeryRec[];
  extraResources: { type: string; summary: string }[];
  latestDate: string;
  hasProvenanceSection: boolean;
  jumpItems: { id: string; label: string }[];
}

function classifyBiomarkerTone(statusText: string, code: string): "pos" | "neg" | "caut" | "neu" {
  const s = statusText.toLowerCase();
  if (
    code === "LA9633-4" ||
    code === "LA6576-8" ||
    code === "LA6626-1" ||
    code === "10828004" ||
    /\b(mutated|positive|present|high|msi-h|dmmr|amplified|fusion|rearranged|pathogenic|overexpressed)\b/.test(
      s,
    )
  ) {
    return "pos";
  }
  if (
    code === "LA9634-2" ||
    code === "LA6577-6" ||
    code === "LA6627-9" ||
    code === "260385009" ||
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
    case 0:
      return "Fully active, able to carry on all pre-disease performance without restriction";
    case 1:
      return "Restricted in strenuous activity; ambulatory and able to carry out light work";
    case 2:
      return "Ambulatory and capable of all self-care; up and about >50% of waking hours";
    case 3:
      return "Capable of only limited self-care; confined to bed or chair >50% of waking hours";
    case 4:
      return "Completely disabled; cannot carry on any self-care; totally confined to bed/chair";
    default:
      return "Recorded performance status";
  }
}

export function extractOncologyMcodeViewModel(bundle: any): OncologyMcodeViewModel {
  const resources = bundleResources(bundle);
  const idx = indexBundle(bundle);

  const patient = { name: "", birthDate: "", gender: "" };
  const oncologist = { name: "", phone: "" };
  const center = { name: "", phone: "" };
  let primary: PrimaryCancer | null = null;
  let stage: StageInfo | null = null;
  const metastases: MetastaticSite[] = [];
  let ecog: { score: number; description: string; date: string } | null = null;
  let karnofsky: { score: number; date: string } | null = null;
  const biomarkers: BiomarkerRec[] = [];
  const regimens: RegimenRec[] = [];
  const immunoFlags: ImmunoFlagRec[] = [];
  const radiations: RadiationRec[] = [];
  const surgeries: SurgeryRec[] = [];
  const extraResources: { type: string; summary: string }[] = [];
  let latestDate = "";

  const trackDate = (d?: string) => {
    if (d && /^\d{4}-\d{2}-\d{2}/.test(d)) {
      const ymd = d.slice(0, 10);
      if (!latestDate || ymd > latestDate) latestDate = ymd;
    }
  };

  for (const r of resources) {
    const profs = profilesOf(r);

    if (r.resourceType === "Patient") {
      patient.name = formatPersonName(r);
      if (r.birthDate) patient.birthDate = String(r.birthDate);
      if (r.gender) patient.gender = String(r.gender);
    } else if (r.resourceType === "Practitioner") {
      if (!oncologist.name) oncologist.name = formatPersonName(r);
      const tel = extractPhone(r);
      if (tel && !oncologist.phone) oncologist.phone = tel;
    } else if (r.resourceType === "Organization") {
      if (r.name && !center.name) center.name = String(r.name);
      const tel = extractPhone(r);
      if (tel && !center.phone) center.phone = tel;
    } else if (r.resourceType === "Condition") {
      const codes = codingsOf(r.code);
      const isSecondary =
        profs.some((p) => p.includes("mcode-secondary-cancer-condition")) ||
        codes.some((c) => c.code === "128462008");

      if (isSecondary) {
        const bs = Array.isArray(r.bodySite) ? r.bodySite[0] : null;
        const site = ccLabel(bs) || ccLabel(r.code, "Metastatic site");
        const icd10 = codes.find((c) => c.system.includes("icd-10"))?.code ?? "";
        const status = codingsOf(r.clinicalStatus)[0]?.code ?? "active";
        metastases.push({ site, icd10, status });
      } else if (!primary) {
        const snomed = codes.find((c) => c.system.includes("snomed.info"));
        const icd10 = codes.find((c) => c.system.includes("icd-10"));
        const bs = Array.isArray(r.bodySite) ? r.bodySite[0] : null;
        const latExt = Array.isArray(bs?.extension)
          ? bs.extension.find((x: any) => String(x?.url ?? "").includes("laterality"))
          : null;
        const lat = latExt ? ccLabel(latExt.valueCodeableConcept) : "";
        const bodySite = ccLabel(bs);
        const diagDate = r.onsetDateTime ? String(r.onsetDateTime) : "";
        trackDate(diagDate);
        const stageSummaryText = ccLabel(r.stage?.[0]?.summary);
        primary = {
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

      // TNM Stage Group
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
        const group = ccLabel(r.valueCodeableConcept)
          .replace(/^Stage\s+/i, "")
          .replace(/\s*\(AJCC\)$/i, "");
        let t = "";
        let n = "";
        let m = "";
        for (const memberRef of Array.isArray(r.hasMember) ? r.hasMember : []) {
          const member = resolveRef(idx, memberRef, r);
          if (!member || member.resourceType !== "Observation") continue;
          const mc = new Set(codingsOf(member.code).map((c) => c.code));
          const mp = profilesOf(member);
          const v = ccLabel(member.valueCodeableConcept);
          if (
            mp.some((p) => p.includes("primary-tumor")) ||
            [...mc].some((c) => TNM_T_CODES.has(c))
          ) {
            t = v;
          } else if (
            mp.some((p) => p.includes("regional-nodes")) ||
            [...mc].some((c) => TNM_N_CODES.has(c))
          ) {
            n = v;
          } else if (
            mp.some((p) => p.includes("distant-metastases")) ||
            [...mc].some((c) => TNM_M_CODES.has(c))
          ) {
            m = v;
          }
        }
        for (const comp of Array.isArray(r.component) ? r.component : []) {
          const cc = new Set(codingsOf(comp?.code).map((c) => c.code));
          const v = ccLabel(comp?.valueCodeableConcept);
          if (!t && [...cc].some((c) => TNM_T_CODES.has(c))) t = v;
          else if (!n && [...cc].some((c) => TNM_N_CODES.has(c))) n = v;
          else if (!m && [...cc].some((c) => TNM_M_CODES.has(c))) m = v;
        }
        stage = { group: group || "Staged", kind, t, n, m, date: effDate };
        continue;
      }

      // Standalone TNM T/N/M Category Observations (already rolled into TNM Stage Group)
      if (
        profs.some(
          (p) =>
            p.includes("tnm-primary-tumor") ||
            p.includes("tnm-regional-nodes") ||
            p.includes("tnm-distant-metastases"),
        ) ||
        codes.some(
          (c) => TNM_T_CODES.has(c.code) || TNM_N_CODES.has(c.code) || TNM_M_CODES.has(c.code),
        )
      ) {
        continue;
      }

      // ECOG
      if (profs.some((p) => p.includes("ecog")) || codeSet.has("89247-1")) {
        const val = isFiniteNum(r.valueInteger)
          ? r.valueInteger
          : isFiniteNum(r.valueQuantity?.value)
            ? r.valueQuantity.value
            : null;
        if (val != null) {
          const desc = codingsOf(r.interpretation?.[0])[0]?.display || ecogMeaning(val);
          ecog = { score: val, description: desc, date: effDate };
        }
        continue;
      }

      // Karnofsky
      if (profs.some((p) => p.includes("karnofsky")) || codeSet.has("89243-0")) {
        const val = isFiniteNum(r.valueInteger)
          ? r.valueInteger
          : isFiniteNum(r.valueQuantity?.value)
            ? r.valueQuantity.value
            : null;
        if (val != null) {
          karnofsky = { score: val, date: effDate };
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
        let detail = joinNotes(r);
        for (const comp of comps) {
          const cc = new Set(codingsOf(comp?.code).map((c) => c.code));
          if (cc.has("48018-6")) {
            const c0 = codingsOf(comp?.valueCodeableConcept)[0];
            if (c0?.code) hgncId = c0.code;
            if (c0?.display) hgncSymbol = c0.display;
            else if (comp?.valueCodeableConcept?.text) {
              hgncSymbol = String(comp.valueCodeableConcept.text);
            }
          } else if (!detail && (cc.has("48005-3") || comp?.valueString)) {
            if (comp?.valueString) detail = String(comp.valueString);
          }
        }
        const marker = String(r.code?.text || hgncSymbol || codes[0]?.display || "Biomarker");
        const vcc0 = codingsOf(r.valueCodeableConcept)[0];
        const statusText = String(
          r.valueCodeableConcept?.text ||
            vcc0?.display ||
            (isFiniteNum(r.valueQuantity?.value)
              ? `${r.valueQuantity.value} ${r.valueQuantity.unit ?? ""}`.trim()
              : "Recorded"),
        );
        const statusTone = classifyBiomarkerTone(statusText, vcc0?.code ?? "");
        biomarkers.push({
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
      extraResources.push({
        type: "Observation",
        summary: `${ccLabel(r.code, "Observation")}: ${String(
          r.valueString ?? r.valueCodeableConcept?.text ?? r.valueQuantity?.value ?? "recorded",
        )}`,
      });
    } else if (r.resourceType === "MedicationStatement") {
      const name = ccLabel(r.medicationCodeableConcept, "Systemic regimen");
      const status = String(r.status ?? "unknown");
      const sr0 = Array.isArray(r.statusReason) ? r.statusReason[0] : null;
      const statusReason = ccLabel(sr0);
      const intentExt = findExtension(r, "procedure-intent");
      const intent = intentExt ? ccLabel(intentExt.valueCodeableConcept) : "";
      const start = r.effectivePeriod?.start ? String(r.effectivePeriod.start) : "";
      const end = r.effectivePeriod?.end ? String(r.effectivePeriod.end) : "";
      trackDate(end || start);

      let cyclesCompleted: number | null = null;
      let cyclesPlanned: number | null = null;
      let cardiotoxicNote = "";
      const otherNotes: string[] = [];

      for (const txt of extractNotes(r)) {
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

      regimens.push({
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
      const text = ccLabel(r.code, "Clinical safety flag");
      const start = r.period?.start ? String(r.period.start) : "";
      const end = r.period?.end ? String(r.period.end) : "";
      trackDate(end || start);
      immunoFlags.push({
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
          if (
            url.includes("radiotherapy-sessions") &&
            isFiniteNum(ex.valueUnsignedInt ?? ex.valueInteger)
          ) {
            fractions = Number(ex.valueUnsignedInt ?? ex.valueInteger);
          } else if (url.includes("dose-delivered-to-volume")) {
            const subDose = findExtension(ex, "totalDoseDelivered");
            const v = subDose?.valueQuantity?.value;
            if (isFiniteNum(v)) {
              const unit = String(
                subDose?.valueQuantity?.code ?? subDose?.valueQuantity?.unit ?? "cGy",
              ).toLowerCase();
              totalDoseCgy = unit === "gy" ? Math.round(v * 100) : v;
            }
            const subVol = findExtension(ex, "volume");
            const volRes = resolveRef(idx, subVol?.valueReference, r);
            if (volRes?.description) volSite = String(volRes.description);
          } else if (url.includes("modality-and-technique")) {
            const subTech = findExtension(ex, "radiotherapy-technique");
            const subMod = findExtension(ex, "radiotherapy-modality");
            const techLabel = ccLabel(subTech?.valueCodeableConcept);
            const modLabel = ccLabel(subMod?.valueCodeableConcept);
            modality = techLabel && !/^un-encoded$/i.test(techLabel) ? techLabel : modLabel;
          }
        }
        const site = String(
          r.bodySite?.[0]?.text ||
            volSite ||
            codingsOf(r.bodySite?.[0])[0]?.display ||
            r.code?.text ||
            "Target volume",
        );
        const start = r.performedPeriod?.start ? String(r.performedPeriod.start) : "";
        const end = r.performedPeriod?.end ? String(r.performedPeriod.end) : "";
        trackDate(end || start);
        radiations.push({
          site,
          modality: modality || "Radiotherapy",
          totalDoseCgy,
          fractions,
          status: String(r.status ?? "completed"),
          start,
          end,
          note: joinNotes(r),
        });
      } else {
        const proc = ccLabel(r.code, "Cancer surgical procedure");
        const date = String(r.performedDateTime ?? r.performedPeriod?.start ?? "");
        trackDate(date);
        const outC0 = codingsOf(r.outcome)[0];
        const outText = ccLabel(r.outcome);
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
        surgeries.push({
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

  const age = computeAge(patient.birthDate, latestDate || primary?.diagnosisDate);
  const title = patient.name
    ? `Oncology Passport — ${patient.name}`
    : "Oncology Treatment Passport";
  const activeImmunoFlags = immunoFlags.filter((f) => f.status !== "inactive");
  const hasCodecDerivedFlags = immunoFlags.some((f) => f.codecDerived);
  const cardioNotes = regimens
    .filter((r) => r.cardiotoxicNote)
    .map((r) => ({ reg: r.name, note: r.cardiotoxicNote }));
  const urgentPhone = center.phone || oncologist.phone;
  const urgentTelHref = safeTelHref(urgentPhone);
  const tnmParts = [stage?.t, stage?.n, stage?.m].filter(Boolean).join(" · ");
  const positiveBiomarkerCount = biomarkers.filter((b) => b.statusTone === "pos").length;
  const hasProvenanceSection = Boolean(
    oncologist.name || center.name || urgentPhone || hasCodecDerivedFlags,
  );

  const jumpItems: { id: string; label: string }[] = [];
  if (biomarkers.length > 0) {
    jumpItems.push({
      id: "onc-biomarkers",
      label: `Biomarkers (${biomarkers.length})`,
    });
  }
  if (regimens.length > 0) {
    jumpItems.push({
      id: "onc-regimens",
      label: `Systemic Therapy (${regimens.length})`,
    });
  }
  if (radiations.length > 0) {
    jumpItems.push({
      id: "onc-radiation",
      label: `Radiation Therapy (${radiations.length})`,
    });
  }
  if (surgeries.length > 0) {
    jumpItems.push({
      id: "onc-surgeries",
      label: `Surgical Procedures (${surgeries.length})`,
    });
  }
  if (hasProvenanceSection) {
    jumpItems.push({ id: "onc-provenance", label: "Care Team & Provenance" });
  }

  return {
    title,
    patient: { ...patient, age },
    oncologist,
    center,
    urgentPhone,
    urgentTelHref,
    primary,
    stage,
    tnmParts,
    metastases,
    ecog,
    karnofsky,
    biomarkers,
    positiveBiomarkerCount,
    regimens,
    immunoFlags,
    activeImmunoFlags,
    hasCodecDerivedFlags,
    cardioNotes,
    radiations,
    surgeries,
    extraResources,
    latestDate,
    hasProvenanceSection,
    jumpItems,
  };
}
