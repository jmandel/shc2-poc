/**
 * web/core/viewer/view-models/insurance-card.ts — Pure-TS ViewModel extractor for
 * Digital Health Insurance & Benefit Cost-Sharing Card Bundles.
 *
 * Pure FHIR R4 Bundle consumer (CARIN Digital Insurance Card STU1.1 `hl7.fhir.us.insurance-card#1.1.0`
 * + SBC `InsurancePlan`): parses `Patient`, `Organization`, `Coverage` (including C4DIC
 * color palette, logo, supporting image, barcode, card issue date, family roster, and
 * back-of-card notices), `RelatedPerson`, `Practitioner`, and optional `InsurancePlan`
 * (SBC deductibles, out-of-pocket maxes, cost-sharing tiers, and coverage benefit rules).
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  computeAge,
  extractPhone,
  findExtension,
  fmtDate,
  formatPersonName,
  indexBundle,
  isFiniteNum,
  profilesOf,
  resolveRef,
  safeHttpUrl,
  safeTelHref,
} from "../fhir-helpers.ts";

const usdWholeFmt = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const usdCentsFmt = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;
const SAFE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface ContactEntry {
  role: string;
  label: string;
  system: "phone" | "url" | "other";
  value: string;
  telHref: string;
  safeUrl: string;
}

export interface CostCell {
  formatted: string;
  dollars: number | null;
  note: string;
}

export interface BenefitRow {
  key: string;
  label: string;
  category: "Plan Limit" | "Medical" | "Pharmacy" | "Other";
  inNetwork: CostCell | null;
  outOfNetwork: CostCell | null;
  combinedNotes: string;
}

export interface CardColorPalette {
  background: string;
  foreground: string;
  highlight: string;
}

export interface CardImageAsset {
  dataUri: string;
  label: string;
  description: string;
}

export interface FamilyRosterMember {
  memberId: string;
  name: string;
  isSelf: boolean;
}

export interface PlanRuleItem {
  title: string;
  requirement: string;
}

export interface LimitsChartTick {
  x: number;
  anchor: "start" | "middle" | "end";
  label: string;
}

export interface LimitsChartBar {
  width: number;
  labelX: number;
  label: string;
}

export interface LimitsChartRow {
  key: string;
  y: number;
  axisLabel: string;
  inBar: LimitsChartBar | null;
  oonBar: LimitsChartBar | null;
}

export interface LimitsChartData {
  width: number;
  height: number;
  padL: number;
  padT: number;
  padB: number;
  niceMax: number;
  gridTicks: LimitsChartTick[];
  rows: LimitsChartRow[];
  aria: string;
}

export interface PlanLimitKpi {
  label: string;
  value: string;
  detail: string;
}

export interface InsuranceCardViewModel {
  memberName: string;
  birthDate: string;
  age: number | null;
  gender: string;
  memberId: string;
  payerName: string;
  payerId: string;
  claimsAddress: string;
  contacts: ContactEntry[];
  coverageStatus: string;
  isActive: boolean;
  isCancelled: boolean;
  headerTags: string[];
  title: string;
  planType: string;
  planName: string;
  planCode: string;
  groupNumber: string;
  groupName: string;
  divisionCode: string;
  divisionName: string;
  networkCode: string;
  networkName: string;
  subscriberId: string;
  subscriberName: string;
  relationship: string;
  periodStart: string;
  periodEnd: string;
  effSpan: string;
  cardIssueDate: string;
  cardIssueDateFormatted: string;
  pbmName: string;
  rxBin: string;
  rxPcn: string;
  rxGroup: string;
  rxId: string;
  hasRx: boolean;
  pcpName: string;
  pcpPhone: string;
  pcpTelHref: string;
  cardNote: string;
  noteLines: string[];
  colorPalette: CardColorPalette | null;
  logoImage: CardImageAsset | null;
  supportingImage: CardImageAsset | null;
  barcodeImage: CardImageAsset | null;
  familyRoster: FamilyRosterMember[];
  planRules: PlanRuleItem[];
  benefits: BenefitRow[];
  hasAnyOon: boolean;
  deductibleKpi: PlanLimitKpi | null;
  oopMaxKpi: PlanLimitKpi | null;
  limitsChart: LimitsChartData | null;
}

/**
 * Pure FHIR Bundle scorer for Digital Health Insurance Cards.
 * - 100: CARIN C4DIC profile (`hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC`),
 *   SHC2 closed insurance-card profile (`StructureDefinition/shc2-insurance-card`),
 *   or canonical insurance plan CodeSystem.
 * - 85: Standard FHIR `Coverage` or `InsurancePlan` resource present.
 * - 0: All other Bundles.
 */
export function scoreInsuranceCard(bundle: any): number {
  const resources = bundleResources(bundle);
  if (resources.length === 0) return 0;

  let score = 0;
  for (const r of resources) {
    if (
      profilesOf(r).some(
        (p) =>
          p.includes("insurance-card/StructureDefinition/C4DIC") ||
          p.includes("StructureDefinition/shc2-insurance-card"),
      )
    ) {
      return 100;
    }
    if (r.resourceType === "Coverage" || r.resourceType === "InsurancePlan") {
      if (
        codingsOf(r.type).some(
          (c) =>
            c.system.includes("CodeSystem/shc2-insurance-plan-type") ||
            c.system.includes("CodeSystem/insurance-plan-type"),
        )
      ) {
        return 100;
      }
      score = Math.max(score, 85);
    }
  }
  return score;
}

function fmtUsd(val: number): string {
  if (!isFiniteNum(val)) return "—";
  const clean = Math.abs(val) < 1e-9 ? 0 : val;
  return Math.abs(clean - Math.round(clean)) < 1e-6
    ? usdWholeFmt.format(Math.round(clean))
    : usdCentsFmt.format(clean);
}

function safeHexColor(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : "";
}

function extractColorFromExt(parentExt: any, suffix: string): string {
  const sub = findExtension(parentExt, suffix);
  if (!sub) return "";
  const code = codingsOf(sub.valueCodeableConcept)[0]?.code;
  return safeHexColor(code ?? sub.valueCodeableConcept?.text ?? sub.valueString);
}

function extractColorPalette(cov: any): CardColorPalette | null {
  const palExt = findExtension(cov, "C4DIC-ColorPalette-extension");
  if (!palExt) return null;
  const background = extractColorFromExt(palExt, "C4DIC-BackgroundColor-extension");
  const foreground = extractColorFromExt(palExt, "C4DIC-ForegroundColor-extension");
  const highlight = extractColorFromExt(palExt, "C4DIC-HighlightColor-extension");
  if (!background && !foreground && !highlight) return null;
  return { background, foreground, highlight };
}

/**
 * Strictly validate an inline raster image (`image/png`, `image/jpeg`, `image/webp`) from a
 * CARIN C4DIC image extension (`C4DIC-Logo-extension`, `C4DIC-SupportingImage-extension`,
 * `C4DIC-Barcode-extension`). Rejects SVG, remote URLs, malformed base64, and oversized payloads.
 */
function extractSafeCardImage(cov: any, extSuffix: string): CardImageAsset | null {
  const ext = findExtension(cov, extSuffix);
  if (!ext || !Array.isArray(ext.extension)) return null;
  const imgSub = findExtension(ext, "image");
  const att = imgSub?.valueAttachment;
  if (!att || typeof att.contentType !== "string" || typeof att.data !== "string") return null;
  const ct = att.contentType.toLowerCase().trim();
  const b64 = att.data.replace(/\s+/g, "");
  if (!SAFE_IMAGE_TYPES.has(ct) || b64.length === 0 || b64.length > 500_000 || !BASE64_RE.test(b64)) {
    return null;
  }
  const labelSub = findExtension(ext, "label");
  const descSub = findExtension(ext, "description");
  return {
    dataUri: `data:${ct};base64,${b64}`,
    label: typeof labelSub?.valueString === "string" ? labelSub.valueString.trim() : "",
    description: typeof descSub?.valueString === "string" ? descSub.valueString.trim() : "",
  };
}

function extractFamilyRoster(cov: any): { memberId: string; name: string }[] {
  if (!Array.isArray(cov?.extension)) return [];
  const out: { memberId: string; name: string }[] = [];
  for (const ext of cov.extension) {
    if (typeof ext?.url !== "string" || !ext.url.endsWith("C4DIC-PlanBeneficiaries-extension")) continue;
    const idSub = findExtension(ext, "memberId");
    const nameSub = findExtension(ext, "name");
    const memberId = String(idSub?.valueString ?? idSub?.valueId ?? "").trim();
    const name = formatPersonName(nameSub?.valueHumanName ?? nameSub?.valueString ?? "");
    if (memberId || name) {
      out.push({ memberId, name });
    }
  }
  return out;
}

function contactPurposeLabel(code: string, sys: ContactEntry["system"]): string {
  const map: Record<string, string> = {
    PATINF: sys === "url" ? "Member Portal / Website" : "Member Services",
    provider: "Provider Services",
    pharma: "Pharmacy Help Desk",
    rxmailorder: sys === "url" ? "Mail Order Pharmacy Portal" : "Mail Order Pharmacy",
    "behavioral-health": "Behavioral Health",
    virtual: sys === "url" ? "Virtual Care Portal" : "24/7 Nurse Line / Virtual Care",
    PAYOR: "Claims / Payor",
    "member-services": "Member Services",
    "provider-services": "Provider Services",
    "pharmacy-help": "Pharmacy Help Desk",
    "nurse-line": "24/7 Nurse Line",
    "payer-website": "Member Portal / Website",
  };
  return map[code] ?? (sys === "url" ? "Member Portal / Website" : code || "Payer Contact");
}

function benefitCategoryFor(key: string): BenefitRow["category"] {
  if (/deductible|oop-max|maxoutofpocket|inded|outded|inmax|outmax/.test(key)) return "Plan Limit";
  if (/rx|pharmacy|drug|generic|preferred-brand|specialty|prescription/.test(key)) return "Pharmacy";
  if (
    /pcp|gpvisit|specialist|spvisit|urgent|er|emergency|inpatient|inpthosp|preventive|mental|lab|imaging|virtual|telehealth/.test(
      key,
    )
  ) {
    return "Medical";
  }
  return "Other";
}

function parseC4dicCopayKey(
  codings: { system: string; code: string; display: string }[],
  text: string,
): {
  key: string;
  label: string;
  netHint: "in-network" | "out-of-network" | null;
} {
  const shc2 = codings.find((c) => c.system.includes("insurance-benefit-type"));
  const c4dic = codings.find((c) => c.system.includes("C4DICExtendedCopayTypeCS"));
  const copay = codings.find((c) => c.system.includes("coverage-copay-type"));
  const drugTier = codings.find((c) => c.system.includes("DrugTierCS"));

  let netHint: "in-network" | "out-of-network" | null = null;
  if (c4dic) {
    if (c4dic.code.includes("Out")) netHint = "out-of-network";
    else if (c4dic.code.includes("In")) netHint = "in-network";
  }
  if (shc2) {
    return { key: shc2.code, label: shc2.display || text || shc2.code, netHint };
  }
  if (c4dic) {
    const map: Record<string, { key: string; label: string }> = {
      IndInDed: { key: "deductible-ind", label: "Individual Deductible" },
      IndOutDed: { key: "deductible-ind", label: "Individual Deductible" },
      FamInDed: { key: "deductible-fam", label: "Family Deductible" },
      FamOutDed: { key: "deductible-fam", label: "Family Deductible" },
      IndInMax: { key: "oop-max-ind", label: "Individual Out-of-Pocket Maximum" },
      IndOutMax: { key: "oop-max-ind", label: "Individual Out-of-Pocket Maximum" },
      FamInMax: { key: "oop-max-fam", label: "Family Out-of-Pocket Maximum" },
      FamOutMax: { key: "oop-max-fam", label: "Family Out-of-Pocket Maximum" },
      IndRxInDed: { key: "deductible-rx-ind", label: "Individual Pharmacy Deductible" },
      IndRxOutDed: { key: "deductible-rx-ind", label: "Individual Pharmacy Deductible" },
      FamRxInDed: { key: "deductible-rx-fam", label: "Family Pharmacy Deductible" },
      FamRxOutDed: { key: "deductible-rx-fam", label: "Family Pharmacy Deductible" },
      IndRxInMax: { key: "oop-max-rx-ind", label: "Individual Pharmacy Out-of-Pocket Maximum" },
      IndRxOutMax: { key: "oop-max-rx-ind", label: "Individual Pharmacy Out-of-Pocket Maximum" },
      FamRxInMax: { key: "oop-max-rx-fam", label: "Family Pharmacy Out-of-Pocket Maximum" },
      FamRxOutMax: { key: "oop-max-rx-fam", label: "Family Pharmacy Out-of-Pocket Maximum" },
      rx: { key: "rx-tiers", label: text || "Prescription Drug Tiers" },
    };
    const m = map[c4dic.code];
    if (m) return { key: m.key, label: m.label, netHint };
  }
  if (copay) {
    const copayMap: Record<string, { key: string; label: string }> = {
      gpvisit: { key: "pcp", label: "Primary Care Visit" },
      spvisit: { key: "specialist", label: "Specialist Visit" },
      urgentcare: { key: "urgent-care", label: "Urgent Care" },
      emergency: { key: "er", label: "Emergency Room" },
      inpthosp: { key: "inpatient", label: "Inpatient Hospital" },
    };
    const m = copayMap[copay.code];
    if (m) return { key: m.key, label: m.label, netHint };
  }
  if (drugTier) {
    const tierMap: Record<string, { key: string; label: string }> = {
      generic: { key: "generic-rx", label: "Generic Rx" },
      "preferred-brand": { key: "preferred-rx", label: "Preferred Brand Rx" },
      specialty: { key: "specialty-rx", label: "Specialty Rx" },
    };
    const m = tierMap[drugTier.code];
    if (m) return { key: m.key, label: m.label, netHint };
  }
  const c0 = codings[0];
  const key = c0?.code || text || "benefit";
  const label = text || c0?.display || key;
  return { key, label, netHint };
}

function formatPlanCostCell(item: any): CostCell {
  const kind = codingsOf(item?.type)[0]?.code ?? "";
  const qualifiers: any[] = Array.isArray(item?.qualifiers) ? item.qualifiers : [];
  const note = String(qualifiers[0]?.text ?? ccLabel(qualifiers[0], ""));

  if (kind === "no-charge") {
    return { formatted: "$0 (No charge)", dollars: 0, note };
  }

  if (isFiniteNum(item?.value?.value)) {
    const v = item.value.value;
    const code = String(item.value.code || item.value.unit || "");
    if (code === "USD" || item.value.system?.includes("4217")) {
      const suffix = kind === "copay" ? " copay" : "";
      return { formatted: `${fmtUsd(v)}${suffix}`, dollars: v, note };
    }
    if (code === "%") {
      const suffix = kind === "deductible-then-coinsurance" ? " after deductible" : " coinsurance";
      return { formatted: `${v}%${suffix}`, dollars: null, note };
    }
    return { formatted: `${v} ${code}`.trim(), dollars: null, note };
  }

  return { formatted: "Recorded", dollars: null, note };
}

function formatCoverageCostCell(item: any): CostCell {
  const vm = item?.valueMoney;
  if (vm) {
    const costStrExt = findExtension(vm, "C4DIC-BeneficiaryCostString-extension");
    const costStr = typeof costStrExt?.valueString === "string" ? costStrExt.valueString.trim() : "";
    if (isFiniteNum(vm.value)) {
      return { formatted: fmtUsd(vm.value), dollars: vm.value, note: costStr };
    }
    if (costStr) {
      const semi = costStr.indexOf("; ");
      if (semi > 0) {
        return { formatted: costStr.slice(0, semi), dollars: null, note: costStr.slice(semi + 2) };
      }
      return { formatted: costStr, dollars: null, note: "" };
    }
  }
  if (isFiniteNum(item?.valueQuantity?.value)) {
    const v = item.valueQuantity.value;
    const unit = String(item.valueQuantity.unit || item.valueQuantity.code || "");
    if (unit === "%") return { formatted: `${v}% coinsurance`, dollars: null, note: "" };
    if (unit === "USD") return { formatted: fmtUsd(v), dollars: v, note: "" };
    return { formatted: `${v} ${unit}`.trim(), dollars: null, note: "" };
  }
  return { formatted: "Recorded", dollars: null, note: "" };
}

function buildLimitsChart(benefits: BenefitRow[]): LimitsChartData | null {
  const limits = benefits.filter(
    (b) => b.category === "Plan Limit" && (b.inNetwork?.dollars != null || b.outOfNetwork?.dollars != null),
  );
  if (limits.length === 0) return null;

  const maxDollars = Math.max(
    1000,
    ...limits.flatMap((l) => [l.inNetwork?.dollars ?? 0, l.outOfNetwork?.dollars ?? 0]),
  );
  const niceMax = Math.ceil(maxDollars / 1000) * 1000;

  const width = 680;
  const rowH = 44;
  const padL = 205;
  const padR = 92;
  const padT = 26;
  const padB = 22;
  const plotW = width - padL - padR;
  const height = padT + limits.length * rowH + padB;
  const xW = (d: number) => Math.max(3, (d / niceMax) * plotW);

  const gridTicks: LimitsChartTick[] = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const val = Math.round(f * niceMax);
    const x = Number((padL + f * plotW).toFixed(1));
    return {
      x,
      anchor: f === 0 ? "start" : f === 1 ? "end" : "middle",
      label: fmtUsd(val),
    };
  });

  const rows: LimitsChartRow[] = limits.map((l, idx) => {
    const y = padT + idx * rowH;
    const inD = l.inNetwork?.dollars;
    const oonD = l.outOfNetwork?.dollars;
    const axisLabel = l.label.length > 28 ? l.label.replace(/Out-of-Pocket Maximum/i, "OOP Max") : l.label;

    const inBar =
      inD != null
        ? (() => {
            const w = Number(xW(inD).toFixed(1));
            return {
              width: w,
              labelX: Number((padL + w + 6).toFixed(1)),
              label: `${fmtUsd(inD)} IN`,
            };
          })()
        : null;
    const oonBar =
      oonD != null
        ? (() => {
            const w = Number(xW(oonD).toFixed(1));
            return {
              width: w,
              labelX: Number((padL + w + 6).toFixed(1)),
              label: `${fmtUsd(oonD)} OON`,
            };
          })()
        : null;

    return { key: l.key, y, axisLabel, inBar, oonBar };
  });

  return {
    width,
    height,
    padL,
    padT,
    padB,
    niceMax,
    gridTicks,
    rows,
    aria: `Annual deductible and out-of-pocket maximum comparison chart across ${limits.length} plan limits, shared scale $0 to ${fmtUsd(niceMax)}.`,
  };
}

export function extractInsuranceCardViewModel(bundle: any): InsuranceCardViewModel {
  const resources = bundleResources(bundle);
  const byRef = indexBundle(bundle);

  let memberName = "";
  let birthDate = "";
  let gender = "";
  let memberId = "";
  let payerName = "";
  let payerId = "";
  let claimsAddress = "";
  const contacts: ContactEntry[] = [];

  let coverageStatus = "";
  let planType = "";
  let planName = "";
  let planCode = "";
  let groupNumber = "";
  let groupName = "";
  let divisionCode = "";
  let divisionName = "";
  let networkCode = "";
  let networkName = "";
  let subscriberId = "";
  let subscriberName = "";
  let relationship = "";
  let periodStart = "";
  let periodEnd = "";
  let cardIssueDate = "";
  let pbmName = "";
  let rxBin = "";
  let rxPcn = "";
  let rxGroup = "";
  let rxId = "";
  let pcpName = "";
  let pcpPhone = "";
  let cardNote = "";
  let colorPalette: CardColorPalette | null = null;
  let logoImage: CardImageAsset | null = null;
  let supportingImage: CardImageAsset | null = null;
  let barcodeImage: CardImageAsset | null = null;
  const rawRoster: { memberId: string; name: string }[] = [];
  const planRules: PlanRuleItem[] = [];

  const benefitMap = new Map<string, Omit<BenefitRow, "combinedNotes">>();
  const ensureBenefit = (
    key: string,
    label: string,
    catHint?: BenefitRow["category"],
  ): Omit<BenefitRow, "combinedNotes"> => {
    const norm = key.toLowerCase();
    let row = benefitMap.get(norm);
    if (!row) {
      row = {
        key: norm,
        label: label || key,
        category: catHint ?? benefitCategoryFor(norm),
        inNetwork: null,
        outOfNetwork: null,
      };
      benefitMap.set(norm, row);
    }
    return row;
  };

  const firstCoverage = resources.find((r) => r.resourceType === "Coverage");
  const beneficiaryPatient = firstCoverage ? resolveRef(byRef, firstCoverage.beneficiary, firstCoverage) : null;
  const primaryPatient =
    beneficiaryPatient?.resourceType === "Patient"
      ? beneficiaryPatient
      : resources.find((r) => r.resourceType === "Patient") ?? null;

  if (primaryPatient) {
    memberName = formatPersonName(primaryPatient);
    if (primaryPatient.birthDate) birthDate = String(primaryPatient.birthDate);
    if (primaryPatient.gender) gender = String(primaryPatient.gender);
    const ids: any[] = Array.isArray(primaryPatient.identifier) ? primaryPatient.identifier : [];
    const mb = ids.find((id) => codingsOf(id?.type).some((c) => c.code === "MB")) ?? ids[0];
    if (mb?.value) memberId = String(mb.value);

    const gps: any[] = Array.isArray(primaryPatient.generalPractitioner) ? primaryPatient.generalPractitioner : [];
    for (const gp of gps) {
      const prac = resolveRef(byRef, gp, primaryPatient);
      if (prac?.resourceType === "Practitioner") {
        if (!pcpName) pcpName = formatPersonName(prac);
        if (!pcpPhone) pcpPhone = extractPhone(prac);
      }
    }
  }

  for (const r of resources) {
    if (r.resourceType === "Organization") {
      if (r.name && !payerName) payerName = String(r.name);
      const ids: any[] = Array.isArray(r.identifier) ? r.identifier : [];
      const pid = ids.find((id) => codingsOf(id?.type).some((c) => c.code === "payerid")) ?? ids[0];
      if (pid?.value && !payerId) payerId = String(pid.value);

      const orgContacts: any[] = Array.isArray(r.contact) ? r.contact : [];
      for (const oc of orgContacts) {
        const pCode = codingsOf(oc?.purpose)[0]?.code ?? "";
        const telecoms: any[] = Array.isArray(oc?.telecom) ? oc.telecom : [];
        for (const t of telecoms) {
          if (!t?.value) continue;
          const sys: ContactEntry["system"] =
            t.system === "phone" ? "phone" : t.system === "url" ? "url" : "other";
          const val = String(t.value);
          contacts.push({
            role: pCode,
            label: contactPurposeLabel(pCode, sys),
            system: sys,
            value: val,
            telHref: sys === "phone" ? safeTelHref(val) : "",
            safeUrl: sys === "url" ? safeHttpUrl(val, { httpsOnly: true }) : "",
          });
        }
        if (oc?.address && !claimsAddress) {
          const a = oc.address;
          claimsAddress = String(
            a.text || [a.line?.join(", "), a.city, a.state, a.postalCode].filter(Boolean).join(", "),
          );
        }
      }

      const topTelecoms: any[] = Array.isArray(r.telecom) ? r.telecom : [];
      for (const t of topTelecoms) {
        if (!t?.value) continue;
        const sys: ContactEntry["system"] =
          t.system === "phone" ? "phone" : t.system === "url" ? "url" : "other";
        const val = String(t.value);
        contacts.push({
          role: "",
          label: contactPurposeLabel("", sys),
          system: sys,
          value: val,
          telHref: sys === "phone" ? safeTelHref(val) : "",
          safeUrl: sys === "url" ? safeHttpUrl(val, { httpsOnly: true }) : "",
        });
      }
      const addr0 = Array.isArray(r.address) ? r.address[0] : null;
      if (addr0 && !claimsAddress) {
        claimsAddress = String(
          addr0.text || [addr0.line?.join(", "), addr0.city, addr0.state, addr0.postalCode].filter(Boolean).join(", "),
        );
      }
    } else if (r.resourceType === "InsurancePlan") {
      if (!planName && r.name) planName = String(r.name);
      if (!periodStart && r.period?.start) periodStart = String(r.period.start).slice(0, 10);
      if (!periodEnd && r.period?.end) periodEnd = String(r.period.end).slice(0, 10);

      const covList: any[] = Array.isArray(r.coverage) ? r.coverage : [];
      for (const cv of covList) {
        const cvBens: any[] = Array.isArray(cv?.benefit) ? cv.benefit : [];
        for (const b of cvBens) {
          const title = ccLabel(b?.type);
          const req = typeof b?.requirement === "string" ? b.requirement.trim() : "";
          if (title && req) {
            planRules.push({ title, requirement: req });
          }
        }
      }

      const p0 = Array.isArray(r.plan) ? r.plan[0] : null;
      if (p0) {
        const genCosts: any[] = Array.isArray(p0.generalCost) ? p0.generalCost : [];
        for (const gc of genCosts) {
          const parsed = parseC4dicCopayKey(codingsOf(gc?.type), String(gc?.type?.text ?? ""));
          const rawComment = String(gc?.comment ?? "");
          const lc = rawComment.toLowerCase();
          const isOon =
            parsed.netHint === "out-of-network" ||
            lc.startsWith("out-of-network") ||
            lc.startsWith("out of network");
          const semi = rawComment.indexOf("; ");
          const note = semi > 0 ? rawComment.slice(semi + 2) : "";
          const row = ensureBenefit(parsed.key, parsed.label, "Plan Limit");
          const val = gc?.cost?.value;
          if (isFiniteNum(val)) {
            const cell: CostCell = { formatted: fmtUsd(val), dollars: val, note };
            if (isOon && !row.outOfNetwork) row.outOfNetwork = cell;
            else if (!isOon && !row.inNetwork) row.inNetwork = cell;
          }
        }

        const specCosts: any[] = Array.isArray(p0.specificCost) ? p0.specificCost : [];
        for (const sc of specCosts) {
          const catCode = codingsOf(sc?.category)[0]?.code?.toLowerCase() ?? "";
          const cat: BenefitRow["category"] =
            catCode === "pharmacy" ? "Pharmacy" : catCode === "medical" ? "Medical" : "Other";
          const bens: any[] = Array.isArray(sc?.benefit) ? sc.benefit : [];
          for (const b of bens) {
            const parsed = parseC4dicCopayKey(codingsOf(b?.type), String(b?.type?.text ?? ""));
            const row = ensureBenefit(parsed.key, parsed.label, cat);
            const costArr: any[] = Array.isArray(b?.cost) ? b.cost : [];
            for (const c of costArr) {
              const app = codingsOf(c?.applicability)[0]?.code ?? "in-network";
              const cell = formatPlanCostCell(c);
              if (app === "out-of-network" && !row.outOfNetwork) row.outOfNetwork = cell;
              else if (app !== "out-of-network" && !row.inNetwork) row.inNetwork = cell;
            }
          }
        }
      }
    }
  }

  for (const r of resources) {
    if (r.resourceType !== "Coverage") continue;
    if (r.status) coverageStatus = String(r.status);
    const tCodes = codingsOf(r.type);
    planType = String(
      r.type?.text ||
        tCodes.find((c) => c.system.includes("insurance-plan-type"))?.display ||
        tCodes[0]?.display ||
        "",
    );
    if (r.subscriberId) subscriberId = String(r.subscriberId);
    if (!memberId) {
      const cids: any[] = Array.isArray(r.identifier) ? r.identifier : [];
      const mb = cids.find((id) => codingsOf(id?.type).some((c) => c.code === "MB")) ?? cids[0];
      if (mb?.value) memberId = String(mb.value);
    }

    const subRes = resolveRef(byRef, r.subscriber, r);
    if (!subscriberName && subRes) {
      if (subRes.resourceType === "RelatedPerson") {
        subscriberName = formatPersonName(subRes);
      } else if (subRes.resourceType === "Patient" && subRes !== primaryPatient) {
        subscriberName = formatPersonName(subRes);
      }
    }
    if (!subscriberName && typeof r.subscriber?.display === "string" && r.subscriber.display.trim()) {
      const subDisp = r.subscriber.display.trim();
      if (subDisp !== memberName) subscriberName = subDisp;
    }

    const relLabel = ccLabel(r.relationship);
    if (relLabel) relationship = relLabel;
    if (r.period?.start) periodStart = String(r.period.start).slice(0, 10);
    if (r.period?.end) periodEnd = String(r.period.end).slice(0, 10);

    const addlExt = findExtension(r, "C4DIC-AdditionalCardInformation-extension");
    if (addlExt?.valueAnnotation?.text && !cardNote) {
      cardNote = String(addlExt.valueAnnotation.text);
    }
    const issueExt = findExtension(r, "C4DIC-CardIssueDate-extension");
    if (typeof issueExt?.valueDate === "string" && !cardIssueDate) {
      cardIssueDate = issueExt.valueDate.slice(0, 10);
    }
    if (!colorPalette) colorPalette = extractColorPalette(r);
    if (!logoImage) logoImage = extractSafeCardImage(r, "C4DIC-Logo-extension");
    if (!supportingImage) supportingImage = extractSafeCardImage(r, "C4DIC-SupportingImage-extension");
    if (!barcodeImage) barcodeImage = extractSafeCardImage(r, "C4DIC-Barcode-extension");
    if (rawRoster.length === 0) {
      rawRoster.push(...extractFamilyRoster(r));
    }

    const classes: any[] = Array.isArray(r.class) ? r.class : [];
    for (const cl of classes) {
      const cCode = codingsOf(cl?.type)[0]?.code?.toLowerCase() ?? "";
      const val = String(cl?.value ?? "");
      const nm = typeof cl?.name === "string" ? cl.name.trim() : "";
      if (cCode === "group") {
        groupNumber = val;
        if (nm) groupName = nm;
      } else if (cCode === "plan") {
        if (nm) {
          planName = nm;
          if (val && val !== nm) planCode = val;
        } else if (val) {
          planName = val;
        }
      } else if (cCode === "division") {
        divisionCode = val;
        if (nm) divisionName = nm;
      } else if (cCode === "network") {
        networkCode = val;
        if (nm) networkName = nm;
      } else if (cCode === "rxbin") {
        rxBin = val;
        if (nm && !pbmName) pbmName = nm;
      } else if (cCode === "rxpcn") {
        rxPcn = val;
      } else if (cCode === "rxgroup") {
        rxGroup = val;
      } else if (cCode === "rxid") {
        rxId = val;
      }
    }

    const costs: any[] = Array.isArray(r.costToBeneficiary) ? r.costToBeneficiary : [];
    for (const c of costs) {
      const parsed = parseC4dicCopayKey(codingsOf(c?.type), String(c?.type?.text ?? ""));
      const row = ensureBenefit(parsed.key, parsed.label);
      const cell = formatCoverageCostCell(c);
      if (parsed.netHint === "out-of-network") {
        if (!row.outOfNetwork) row.outOfNetwork = cell;
      } else {
        if (!row.inNetwork) row.inNetwork = cell;
      }
    }
  }

  const catRank: Record<BenefitRow["category"], number> = {
    "Plan Limit": 0,
    Medical: 1,
    Pharmacy: 2,
    Other: 3,
  };
  const benefits: BenefitRow[] = Array.from(benefitMap.values())
    .sort((a, b) => catRank[a.category] - catRank[b.category])
    .map((b) => ({
      ...b,
      combinedNotes: [
        b.inNetwork?.note,
        b.outOfNetwork?.note && b.outOfNetwork.note !== b.inNetwork?.note ? `OON: ${b.outOfNetwork.note}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
    }));

  const age = computeAge(birthDate, periodStart);
  const isActive = coverageStatus.toLowerCase() === "active" || coverageStatus === "";
  const isCancelled = coverageStatus.toLowerCase() === "cancelled";

  const headerTags = ["Health Insurance Card"];
  if (planType) headerTags.push(planType);
  if (coverageStatus) headerTags.push(isActive ? "✓ Active" : `⚠ ${coverageStatus}`);

  const title = `${payerName || "Digital Health Insurance Card"}${memberName ? ` — ${memberName}` : ""}`;
  const effSpan = periodStart
    ? periodEnd
      ? `${fmtDate(periodStart)} – ${fmtDate(periodEnd)}`
      : `Effective ${fmtDate(periodStart)}`
    : "Not recorded";
  const hasRx = Boolean(rxBin || rxPcn || rxGroup || rxId || pbmName);
  const pcpTelHref = safeTelHref(pcpPhone);
  const noteLines = cardNote
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const familyRoster: FamilyRosterMember[] = rawRoster.map((fm) => ({
    memberId: fm.memberId,
    name: fm.name,
    isSelf: Boolean(memberId && fm.memberId && fm.memberId === memberId),
  }));

  const dedInd = benefits.find((b) => b.key === "deductible-ind" || b.key === "deductible");
  const dedFam = benefits.find((b) => b.key === "deductible-fam");
  const oopInd = benefits.find((b) => b.key === "oop-max-ind" || b.key === "maxoutofpocket");
  const oopFam = benefits.find((b) => b.key === "oop-max-fam");

  let deductibleKpi: PlanLimitKpi | null = null;
  if (dedInd?.inNetwork || dedFam?.inNetwork) {
    const primary = dedInd?.inNetwork ?? dedFam!.inNetwork!;
    const subParts: string[] = [];
    if (dedInd?.inNetwork && dedFam?.inNetwork) subParts.push(`Family ${dedFam.inNetwork.formatted}`);
    if (dedInd?.outOfNetwork) subParts.push(`OON ${dedInd.outOfNetwork.formatted}`);
    deductibleKpi = {
      label: dedInd?.inNetwork ? "In-Network Deductible (Ind)" : "In-Network Deductible (Fam)",
      value: primary.formatted,
      detail: subParts.join(" · ") || "Annual deductible",
    };
  }

  let oopMaxKpi: PlanLimitKpi | null = null;
  if (oopInd?.inNetwork || oopFam?.inNetwork) {
    const primary = oopInd?.inNetwork ?? oopFam!.inNetwork!;
    const subParts: string[] = [];
    if (oopInd?.inNetwork && oopFam?.inNetwork) subParts.push(`Family ${oopFam.inNetwork.formatted}`);
    if (oopInd?.outOfNetwork) subParts.push(`OON ${oopInd.outOfNetwork.formatted}`);
    oopMaxKpi = {
      label: oopInd?.inNetwork ? "In-Network OOP Max (Ind)" : "In-Network OOP Max (Fam)",
      value: primary.formatted,
      detail: subParts.join(" · ") || "Annual out-of-pocket max",
    };
  }

  const hasAnyOon = benefits.some((b) => b.outOfNetwork != null);
  const limitsChart = buildLimitsChart(benefits);

  return {
    memberName,
    birthDate,
    age,
    gender,
    memberId,
    payerName,
    payerId,
    claimsAddress,
    contacts,
    coverageStatus,
    isActive,
    isCancelled,
    headerTags,
    title,
    planType,
    planName,
    planCode,
    groupNumber,
    groupName,
    divisionCode,
    divisionName,
    networkCode,
    networkName,
    subscriberId,
    subscriberName,
    relationship,
    periodStart,
    periodEnd,
    effSpan,
    cardIssueDate,
    cardIssueDateFormatted: cardIssueDate ? fmtDate(cardIssueDate) : "",
    pbmName,
    rxBin,
    rxPcn,
    rxGroup,
    rxId,
    hasRx,
    pcpName,
    pcpPhone,
    pcpTelHref,
    cardNote,
    noteLines,
    colorPalette,
    logoImage,
    supportingImage,
    barcodeImage,
    familyRoster,
    planRules,
    benefits,
    hasAnyOon,
    deductibleKpi,
    oopMaxKpi,
    limitsChart,
  };
}
