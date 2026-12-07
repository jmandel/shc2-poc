/**
 * insurance-card.ts — Digital Health Insurance & Benefit Cost-Sharing Card viewer plugin.
 *
 * Pure FHIR R4 Bundle consumer (CARIN Digital Insurance Card STU1.1 `hl7.fhir.us.insurance-card#1.1.0`
 * + SBC `InsurancePlan`): parses `Patient` (member ID, `generalPractitioner` PCP),
 * `Organization` (payer name, Payer ID, C4DIC `contact[]` phones, website, claims address),
 * `Coverage` (status, plan type, `subscriber` `RelatedPerson`/`Patient`/ID, `class[]` group/plan/
 * division/network/RxBIN+PBM/RxPCN/RxGroup/RxID, `C4DIC-ColorPalette-extension`,
 * `C4DIC-Logo-extension`, `C4DIC-SupportingImage-extension`, `C4DIC-Barcode-extension`,
 * `C4DIC-CardIssueDate-extension`, `C4DIC-PlanBeneficiaries-extension`,
 * `C4DIC-AdditionalCardInformation-extension`, `costToBeneficiary` including
 * `C4DIC-BeneficiaryCostString-extension`), `RelatedPerson`, `Practitioner`, and optional
 * `InsurancePlan` (SBC deductibles, out-of-pocket maxes, medical & pharmacy cost-sharing tiers,
 * and coverage benefit rules/exclusions).
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  computeAge,
  esc,
  extractPhone,
  findExtension,
  fmtDate,
  formatPersonName,
  indexBundle,
  isFiniteNum,
  profilesOf,
  qrCardKpiTile,
  renderRecordHeader,
  resolveRef,
  safeHttpUrl,
  safeTelHref,
} from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

const usdWholeFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdCentsFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;
const SAFE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

interface ContactEntry {
  role: string;
  label: string;
  system: "phone" | "url" | "other";
  value: string;
}

interface CostCell {
  formatted: string;
  dollars: number | null;
  note: string;
}

interface BenefitRow {
  key: string;
  label: string;
  category: "Plan Limit" | "Medical" | "Pharmacy" | "Other";
  inNetwork: CostCell | null;
  outOfNetwork: CostCell | null;
}

interface CardColorPalette {
  background: string;
  foreground: string;
  highlight: string;
}

interface CardImageAsset {
  dataUri: string;
  label: string;
  description: string;
}

interface FamilyRosterMember {
  memberId: string;
  name: string;
}

interface PlanRuleItem {
  title: string;
  requirement: string;
}

interface InsuranceModel {
  memberName: string;
  birthDate: string;
  gender: string;
  memberId: string;
  payerName: string;
  payerId: string;
  claimsAddress: string;
  contacts: ContactEntry[];
  coverageStatus: string;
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
  cardIssueDate: string;
  pbmName: string;
  rxBin: string;
  rxPcn: string;
  rxGroup: string;
  rxId: string;
  pcpName: string;
  pcpPhone: string;
  cardNote: string;
  colorPalette: CardColorPalette | null;
  logoImage: CardImageAsset | null;
  supportingImage: CardImageAsset | null;
  barcodeImage: CardImageAsset | null;
  familyRoster: FamilyRosterMember[];
  planRules: PlanRuleItem[];
  benefits: BenefitRow[];
}

/* ---------- Pure FHIR scoring (zero codec coupling) ---------- */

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

/* ---------- Helpers ---------- */

function fmtUsd(val: number): string {
  if (!isFiniteNum(val)) return "—";
  const clean = Math.abs(val) < 1e-9 ? 0 : val;
  return Math.abs(clean - Math.round(clean)) < 1e-6 ? usdWholeFmt.format(Math.round(clean)) : usdCentsFmt.format(clean);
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

function extractFamilyRoster(cov: any): FamilyRosterMember[] {
  if (!Array.isArray(cov?.extension)) return [];
  const out: FamilyRosterMember[] = [];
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
  if (/pcp|gpvisit|specialist|spvisit|urgent|er|emergency|inpatient|inpthosp|preventive|mental|lab|imaging|virtual|telehealth/.test(key)) {
    return "Medical";
  }
  return "Other";
}

function parseC4dicCopayKey(codings: { system: string; code: string; display: string }[], text: string): {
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

function parseBundle(bundle: any): InsuranceModel {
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
  const familyRoster: FamilyRosterMember[] = [];
  const planRules: PlanRuleItem[] = [];

  const benefitMap = new Map<string, BenefitRow>();
  const ensureBenefit = (key: string, label: string, catHint?: BenefitRow["category"]): BenefitRow => {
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

  // Identify the beneficiary Patient from Coverage first (so multi-Patient C4DIC Bundles pick the cardholder)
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

  // First pass: Organization & InsurancePlan
  for (const r of resources) {
    if (r.resourceType === "Organization") {
      if (r.name && !payerName) payerName = String(r.name);
      const ids: any[] = Array.isArray(r.identifier) ? r.identifier : [];
      const pid = ids.find((id) => codingsOf(id?.type).some((c) => c.code === "payerid")) ?? ids[0];
      if (pid?.value && !payerId) payerId = String(pid.value);

      // Official C4DIC Organization.contact[]
      const orgContacts: any[] = Array.isArray(r.contact) ? r.contact : [];
      for (const oc of orgContacts) {
        const pCode = codingsOf(oc?.purpose)[0]?.code ?? "";
        const telecoms: any[] = Array.isArray(oc?.telecom) ? oc.telecom : [];
        for (const t of telecoms) {
          if (!t?.value) continue;
          const sys: ContactEntry["system"] = t.system === "phone" ? "phone" : t.system === "url" ? "url" : "other";
          contacts.push({
            role: pCode,
            label: contactPurposeLabel(pCode, sys),
            system: sys,
            value: String(t.value),
          });
        }
        if (oc?.address && !claimsAddress) {
          const a = oc.address;
          claimsAddress = String(a.text || [a.line?.join(", "), a.city, a.state, a.postalCode].filter(Boolean).join(", "));
        }
      }

      // Graceful fallback for third-party Organizations using top-level telecom/address
      const topTelecoms: any[] = Array.isArray(r.telecom) ? r.telecom : [];
      for (const t of topTelecoms) {
        if (!t?.value) continue;
        const sys: ContactEntry["system"] = t.system === "phone" ? "phone" : t.system === "url" ? "url" : "other";
        contacts.push({
          role: "",
          label: contactPurposeLabel("", sys),
          system: sys,
          value: String(t.value),
        });
      }
      const addr0 = Array.isArray(r.address) ? r.address[0] : null;
      if (addr0 && !claimsAddress) {
        claimsAddress = String(addr0.text || [addr0.line?.join(", "), addr0.city, addr0.state, addr0.postalCode].filter(Boolean).join(", "));
      }
    } else if (r.resourceType === "InsurancePlan") {
      if (!planName && r.name) planName = String(r.name);
      if (!periodStart && r.period?.start) periodStart = String(r.period.start).slice(0, 10);
      if (!periodEnd && r.period?.end) periodEnd = String(r.period.end).slice(0, 10);

      // Extract SBC coverage benefit rules & exclusions if present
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
          const isOon = parsed.netHint === "out-of-network" || lc.startsWith("out-of-network") || lc.startsWith("out of network");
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
          const cat: BenefitRow["category"] = catCode === "pharmacy" ? "Pharmacy" : catCode === "medical" ? "Medical" : "Other";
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

  // Second pass: Coverage (populates header, C4DIC extensions, and fills any costToBeneficiary not already covered by InsurancePlan)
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

    // Official C4DIC extensions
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
    if (familyRoster.length === 0) {
      familyRoster.push(...extractFamilyRoster(r));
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

  // Order benefits clinically: Plan Limits, then Medical, then Pharmacy, then Other
  const catRank: Record<BenefitRow["category"], number> = { "Plan Limit": 0, Medical: 1, Pharmacy: 2, Other: 3 };
  const benefits = Array.from(benefitMap.values()).sort((a, b) => catRank[a.category] - catRank[b.category]);

  return {
    memberName,
    birthDate,
    gender,
    memberId,
    payerName,
    payerId,
    claimsAddress,
    contacts,
    coverageStatus,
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
    cardIssueDate,
    pbmName,
    rxBin,
    rxPcn,
    rxGroup,
    rxId,
    pcpName,
    pcpPhone,
    cardNote,
    colorPalette,
    logoImage,
    supportingImage,
    barcodeImage,
    familyRoster,
    planRules,
    benefits,
  };
}

/* ---------- Inline SVG Deductible & OOP Max Comparison ---------- */

function buildLimitsSvg(benefits: BenefitRow[]): string {
  const limits = benefits.filter(
    (b) => b.category === "Plan Limit" && (b.inNetwork?.dollars != null || b.outOfNetwork?.dollars != null),
  );
  if (limits.length === 0) return "";

  const maxDollars = Math.max(
    1000,
    ...limits.flatMap((l) => [l.inNetwork?.dollars ?? 0, l.outOfNetwork?.dollars ?? 0]),
  );
  const niceMax = Math.ceil(maxDollars / 1000) * 1000;

  const W = 680;
  const rowH = 44;
  const padL = 205;
  const padR = 92;
  const padT = 26;
  const padB = 22;
  const plotW = W - padL - padR;
  const H = padT + limits.length * rowH + padB;
  const xW = (d: number) => Math.max(3, (d / niceMax) * plotW);

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const val = Math.round(f * niceMax);
    const x = padL + f * plotW;
    return `<line x1="${x.toFixed(1)}" y1="${padT - 6}" x2="${x.toFixed(1)}" y2="${H - padB}" stroke="#e2e8f0" stroke-width="1"/>` +
      `<text x="${x.toFixed(1)}" y="${padT - 10}" text-anchor="${f === 0 ? "start" : f === 1 ? "end" : "middle"}" font-size="10" fill="#64748b" font-family="var(--font-mono, monospace)">${esc(fmtUsd(val))}</text>`;
  });

  const rowsSvg = limits
    .map((l, idx) => {
      const y = padT + idx * rowH;
      const inD = l.inNetwork?.dollars;
      const oonD = l.outOfNetwork?.dollars;
      const axisLabel = l.label.length > 28 ? l.label.replace(/Out-of-Pocket Maximum/i, "OOP Max") : l.label;
      let bars = `<text x="${padL - 10}" y="${y + 18}" text-anchor="end" font-size="11" font-weight="600" fill="#1F2933" font-family="var(--font-sans, sans-serif)">${esc(axisLabel)}</text>`;
      if (inD != null) {
        const w = xW(inD);
        bars += `<rect x="${padL}" y="${y + 4}" width="${w.toFixed(1)}" height="12" rx="2" fill="#0E6FB8"/>`;
        bars += `<text x="${(padL + w + 6).toFixed(1)}" y="${y + 14}" font-size="10.5" font-weight="700" fill="#094D80" font-family="var(--font-mono, monospace)">${esc(fmtUsd(inD))} IN</text>`;
      }
      if (oonD != null) {
        const w = xW(oonD);
        bars += `<rect x="${padL}" y="${y + 20}" width="${w.toFixed(1)}" height="12" rx="2" fill="url(#ins-oon-hatch)" stroke="#475569" stroke-width="1"/>`;
        bars += `<text x="${(padL + w + 6).toFixed(1)}" y="${y + 30}" font-size="10.5" font-weight="600" fill="#334155" font-family="var(--font-mono, monospace)">${esc(fmtUsd(oonD))} OON</text>`;
      }
      return bars;
    })
    .join("\n");

  const aria = `Annual deductible and out-of-pocket maximum comparison chart across ${limits.length} plan limits, shared scale $0 to ${fmtUsd(niceMax)}.`;

  return `<div class="viz-card ins-chart">
  <div class="viz-head">
    <span class="ins-chart-title">Annual Deductibles &amp; Out-of-Pocket Maximums (Shared Scale)</span>
    <span class="ins-chart-leg"><i class="ins-sw-in"></i> In-Network (IN) &nbsp; <i class="ins-sw-oon"></i> Out-of-Network (OON)</span>
  </div>
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
    <defs>
      <pattern id="ins-oon-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="#e2e8f0"/>
        <line x1="0" y1="0" x2="0" y2="6" stroke="#475569" stroke-width="1.5"/>
      </pattern>
    </defs>
    ${gridTicks.join("\n    ")}
    ${rowsSvg}
  </svg>
</div>`;
}

/* ---------- Scoped Styles (.ins-*) ---------- */

const CSS = `
.ins-wallet { margin: var(--space-3) 0; border: 1.5px solid var(--ins-accent, var(--border-strong)); border-radius: var(--radius-lg); background: var(--surface); overflow: hidden; box-shadow: var(--shadow-md); }
.ins-wallet-bar { padding: var(--space-3) var(--space-4); background: var(--ins-bar-bg, var(--brand-ink)); color: var(--ins-bar-fg, var(--on-brand)); display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); border-bottom: 3px solid var(--ins-bar-hl, transparent); }
.ins-wallet-brand { display: flex; align-items: center; gap: var(--space-3); min-width: 0; flex: 1 1 12rem; }
.ins-wallet-logo { width: 46px; height: 46px; border-radius: 10px; object-fit: contain; flex: 0 0 auto; background: rgba(255,255,255,0.12); padding: 2px; }
.ins-wallet-brand-text { min-width: 0; }
.ins-wallet-payer { font-size: var(--fs-lg); font-weight: 800; letter-spacing: -0.01em; margin: 0; color: var(--ins-bar-fg, #fff); overflow-wrap: anywhere; }
.ins-wallet-plan { font-size: var(--fs-sm); color: var(--ins-bar-fg, #fff); opacity: 0.9; margin: 2px 0 0; overflow-wrap: anywhere; }
.ins-wallet-badges { display: flex; flex-wrap: wrap; gap: var(--space-1); }
.ins-wbadge { display: inline-flex; align-items: center; padding: 2px 10px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 700; background: rgba(255,255,255,0.18); color: var(--ins-bar-fg, #fff); border: 1px solid rgba(255,255,255,0.4); }
.ins-wbadge-active { background: #ecfdf5; color: #065f46; border-color: #a7f3d0; }
.ins-wbadge-cancel { background: #fee2e2; color: #7f1d1d; border-color: #fca5a5; }

.ins-wallet-body { padding: var(--space-4); margin: 0; }
.ins-wallet-body .kv-item { padding: 0; border: 0; background: transparent; }
.ins-wallet-body .k { display: block; font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-3); }
.ins-wallet-body .v { display: block; font-size: var(--fs-base); font-weight: 700; color: var(--fg-1); overflow-wrap: anywhere; margin-top: 2px; font-variant-numeric: tabular-nums; }
.ins-wallet-body .sub { display: block; font-size: var(--fs-xs); color: var(--fg-2); margin-top: 1px; overflow-wrap: anywhere; }

.ins-rx-strip { padding: var(--space-3) var(--space-4); background: var(--bg-alt); border-top: 1px solid var(--border); }
.ins-rx-title { margin: 0 0 var(--space-2); font-size: var(--fs-xs); font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em; color: var(--brand-ink); display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-2); }
.ins-rx-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 7.5rem), 1fr)); gap: var(--space-2) var(--space-3); }
.ins-rx-cell { padding: var(--space-2) var(--space-3); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm); min-width: 0; }
.ins-rx-cell .k { display: block; font-size: 0.7rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); }
.ins-rx-cell .v { display: block; font-family: var(--font-mono); font-size: var(--fs-md); font-weight: 800; color: var(--fg-1); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }

.ins-art-strip { padding: var(--space-3) var(--space-4); background: var(--surface); border-top: 1px solid var(--border); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3); }
.ins-art-item { display: flex; flex-direction: column; gap: 4px; min-width: 0; max-width: 100%; }
.ins-art-barcode img { display: block; max-width: 100%; width: auto; max-height: 64px; height: auto; border: 1px solid var(--border); border-radius: var(--radius-sm); background: #fff; padding: 2px; }
.ins-art-support img { display: block; max-width: 100%; width: auto; max-height: 54px; height: auto; border-radius: var(--radius-sm); }
.ins-art-cap { font-size: var(--fs-xs); color: var(--fg-2); overflow-wrap: anywhere; }

.ins-roster-strip { padding: var(--space-3) var(--space-4); background: var(--ins-hl-tint, var(--bg-alt)); border-top: 1px solid var(--border); }
.ins-roster-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); gap: var(--space-2); }
.ins-roster-card { padding: var(--space-2) var(--space-3); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm); min-width: 0; }
.ins-roster-self { border-color: var(--brand-ink); box-shadow: inset 3px 0 0 var(--brand-ink); }
.ins-roster-name { display: block; font-weight: 700; font-size: var(--fs-sm); color: var(--fg-1); overflow-wrap: anywhere; }
.ins-roster-id { display: block; font-family: var(--font-mono); font-size: var(--fs-xs); color: var(--fg-2); margin-top: 2px; overflow-wrap: anywhere; }

.ins-note-lines { margin: 4px 0 0; }
.ins-note-lines p { margin: 0 0 6px; line-height: 1.45; }
.ins-note-lines p:last-child { margin-bottom: 0; }

.ins-chart-title { font-size: var(--fs-sm); font-weight: 700; color: var(--fg-1); }
.ins-chart-leg { font-size: var(--fs-xs); color: var(--fg-2); display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.ins-sw-in { display: inline-block; width: 10px; height: 10px; background: #0E6FB8; border-radius: 2px; }
.ins-sw-oon { display: inline-block; width: 10px; height: 10px; background: repeating-linear-gradient(45deg, #e2e8f0 0 2px, #475569 2px 3.5px); border: 1px solid #475569; border-radius: 2px; }
.ins-chart svg { display: block; width: 100%; height: auto; }

.ins-val-in { font-family: var(--font-mono); font-weight: 700; color: var(--brand-ink); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ins-val-oon { font-family: var(--font-mono); font-weight: 600; color: var(--fg-2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ins-nr { color: var(--fg-3); font-style: italic; }

.ins-contact-k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-3); margin-bottom: 4px; }
.ins-tel { display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-weight: 700; font-size: var(--fs-sm); color: var(--brand-ink); text-decoration: none; overflow-wrap: anywhere; }
.ins-tel:hover { text-decoration: underline; }
`;

/* ---------- Renderer ---------- */

export const renderInsuranceCard: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parseBundle(ctx.bundle);
  const age = computeAge(m.birthDate, m.periodStart);
  const isActive = m.coverageStatus.toLowerCase() === "active" || m.coverageStatus === "";
  const isCancelled = m.coverageStatus.toLowerCase() === "cancelled";

  const whoBits: string[] = [];
  if (m.memberName) whoBits.push(`<strong>${esc(m.memberName)}</strong>`);
  if (m.birthDate) whoBits.push(`DOB <span class="mono">${esc(m.birthDate)}</span>${age != null ? ` (${age}y)` : ""}`);
  if (m.gender) whoBits.push(esc(m.gender));
  if (m.relationship) whoBits.push(`Relationship: ${esc(m.relationship)}`);

  const headerTags = ["Health Insurance Card"];
  if (m.planType) headerTags.push(m.planType);
  if (m.coverageStatus) headerTags.push(isActive ? "✓ Active" : `⚠ ${m.coverageStatus}`);

  const headerHtml = renderRecordHeader({
    tags: headerTags,
    title: `${m.payerName || "Digital Health Insurance Card"}${m.memberName ? ` — ${m.memberName}` : ""}`,
    subtitleHtml: whoBits.length ? `<p class="rec-ident">${whoBits.join(" · ")}</p>` : "",
    meta: ctx.label,
  });

  // Coverage cancellation safety alert
  const alertHtml = isCancelled
    ? `<div class="callout-banner callout-danger" role="alert"><strong>⚠ COVERAGE CANCELLED / INACTIVE</strong> — Verify current insurance eligibility before billing or dispensing.</div>`
    : "";

  // Branded C4DIC Color Palette CSS custom properties (strictly validated #RRGGBB hex)
  const paletteVars: string[] = [];
  if (m.colorPalette?.background) {
    paletteVars.push(`--ins-bar-bg:${m.colorPalette.background}`);
    paletteVars.push(`--ins-accent:${m.colorPalette.background}`);
  }
  if (m.colorPalette?.foreground) paletteVars.push(`--ins-bar-fg:${m.colorPalette.foreground}`);
  if (m.colorPalette?.highlight) paletteVars.push(`--ins-bar-hl:${m.colorPalette.highlight}`);
  const walletStyleAttr = paletteVars.length > 0 ? ` style="${paletteVars.join(";")}"` : "";

  // Wallet Card Hero + Pharmacy Routing Strip + Optional C4DIC Artwork & Family Roster
  const effSpan = m.periodStart
    ? m.periodEnd
      ? `${fmtDate(m.periodStart)} – ${fmtDate(m.periodEnd)}`
      : `Effective ${fmtDate(m.periodStart)}`
    : "Not recorded";

  const pcpTelHref = safeTelHref(m.pcpPhone);
  const pcpValHtml = m.pcpName
    ? `${esc(m.pcpName)}${m.pcpPhone ? `<span class="sub">${pcpTelHref ? `<a href="${esc(pcpTelHref)}">☎ ${esc(m.pcpPhone)}</a>` : esc(m.pcpPhone)}</span>` : ""}`
    : m.pcpPhone
      ? `${pcpTelHref ? `<a href="${esc(pcpTelHref)}">☎ ${esc(m.pcpPhone)}</a>` : esc(m.pcpPhone)}`
      : "";

  const logoHtml = m.logoImage
    ? `<img class="ins-wallet-logo" src="${m.logoImage.dataUri}" alt="${esc(m.logoImage.label || m.payerName || "Payer logo")}" loading="lazy"/>`
    : "";

  const hasRx = Boolean(m.rxBin || m.rxPcn || m.rxGroup || m.rxId || m.pbmName);
  const rxStripHtml = `<div class="ins-rx-strip">
  <p class="ins-rx-title"><span>Pharmacy Claims Routing (NCPDP)</span>${m.pbmName ? `<span>PBM: ${esc(m.pbmName)}</span>` : ""}</p>
  ${
    hasRx
      ? `<div class="ins-rx-grid">
    <div class="ins-rx-cell"><span class="k">RxBIN</span><span class="v">${esc(m.rxBin || "Not recorded")}</span></div>
    <div class="ins-rx-cell"><span class="k">RxPCN</span><span class="v">${esc(m.rxPcn || "Not recorded")}</span></div>
    <div class="ins-rx-cell"><span class="k">RxGroup</span><span class="v">${esc(m.rxGroup || "Not recorded")}</span></div>
    ${m.rxId ? `<div class="ins-rx-cell"><span class="k">RxID</span><span class="v">${esc(m.rxId)}</span></div>` : ""}
  </div>`
      : `<p class="note" style="margin:0">Pharmacy routing (RxBIN / RxPCN / RxGroup) not recorded on this card.</p>`
  }
</div>`;

  // Optional C4DIC Barcode & Supporting Image Strip
  const artItems: string[] = [];
  if (m.barcodeImage) {
    const cap = m.barcodeImage.label || "Member ID Barcode";
    artItems.push(
      `<div class="ins-art-item ins-art-barcode"><img src="${m.barcodeImage.dataUri}" alt="${esc(cap)}" loading="lazy"/><span class="ins-art-cap"><strong>${esc(cap)}</strong>${m.barcodeImage.description ? ` — ${esc(m.barcodeImage.description)}` : ""}</span></div>`,
    );
  }
  if (m.supportingImage) {
    const cap = m.supportingImage.label || "Network Emblem";
    artItems.push(
      `<div class="ins-art-item ins-art-support"><img src="${m.supportingImage.dataUri}" alt="${esc(cap)}" loading="lazy"/><span class="ins-art-cap"><strong>${esc(cap)}</strong>${m.supportingImage.description ? ` — ${esc(m.supportingImage.description)}` : ""}</span></div>`,
    );
  }
  const artStripHtml = artItems.length > 0 ? `<div class="ins-art-strip">${artItems.join("\n")}</div>` : "";

  // Optional C4DIC Family Roster (C4DIC-PlanBeneficiaries-extension)
  const rosterHtml =
    m.familyRoster.length > 0
      ? `<div class="ins-roster-strip">
  <p class="ins-rx-title"><span>Covered Plan Beneficiaries (${m.familyRoster.length})</span><span>Family Roster</span></p>
  <div class="ins-roster-grid">
    ${m.familyRoster
      .map((fm) => {
        const isSelf = Boolean(m.memberId && fm.memberId && fm.memberId === m.memberId);
        return `<div class="ins-roster-card${isSelf ? " ins-roster-self" : ""}"><span class="ins-roster-name">${esc(fm.name || "Covered Member")}${isSelf ? " (Cardholder)" : ""}</span>${fm.memberId ? `<span class="ins-roster-id">${esc(fm.memberId)}</span>` : ""}</div>`;
      })
      .join("\n    ")}
  </div>
</div>`
      : "";

  const networkVal = m.networkName
    ? `${esc(m.networkName)}${m.networkCode ? `<span class="sub mono">${esc(m.networkCode)}</span>` : ""}`
    : m.networkCode
      ? `<span class="mono">${esc(m.networkCode)}</span>`
      : "";
  const divisionVal = m.divisionCode
    ? `<span class="mono">${esc(m.divisionCode)}</span>${m.divisionName ? `<span class="sub">${esc(m.divisionName)}</span>` : ""}`
    : m.divisionName
      ? esc(m.divisionName)
      : "";

  const walletHtml = `<div class="ins-wallet" id="ins-card"${walletStyleAttr}>
  <div class="ins-wallet-bar">
    <div class="ins-wallet-brand">
      ${logoHtml}
      <div class="ins-wallet-brand-text">
        <p class="ins-wallet-payer">${esc(m.payerName || "Health Plan")}</p>
        ${m.planName ? `<p class="ins-wallet-plan">${esc(m.planName)}${m.planCode ? ` · <span class="mono">${esc(m.planCode)}</span>` : ""}</p>` : ""}
      </div>
    </div>
    <div class="ins-wallet-badges">
      ${m.planType ? `<span class="ins-wbadge">${esc(m.planType)}</span>` : ""}
      ${m.payerId ? `<span class="ins-wbadge mono">Payer ID ${esc(m.payerId)}</span>` : ""}
      ${m.divisionCode ? `<span class="ins-wbadge mono">Div ${esc(m.divisionCode)}</span>` : ""}
      <span class="ins-wbadge ${isCancelled ? "ins-wbadge-cancel" : "ins-wbadge-active"}">${isCancelled ? "⚠ Cancelled" : "✓ Active"}</span>
    </div>
  </div>
  <div class="ins-wallet-body kv-grid">
    <div class="kv-item"><span class="k">Member Name</span><span class="v">${esc(m.memberName || "Not recorded")}</span>${m.relationship ? `<span class="sub">${esc(m.relationship)}</span>` : ""}</div>
    <div class="kv-item"><span class="k">Member ID</span><span class="v mono">${esc(m.memberId || m.subscriberId || "Not recorded")}</span>${m.subscriberId && m.subscriberId !== m.memberId ? `<span class="sub mono">Subscriber ID: ${esc(m.subscriberId)}</span>` : ""}</div>
    <div class="kv-item"><span class="k">Group Number</span><span class="v mono">${esc(m.groupNumber || "Not recorded")}</span>${m.groupName ? `<span class="sub">${esc(m.groupName)}</span>` : ""}</div>
    <div class="kv-item"><span class="k">Coverage Period</span><span class="v mono">${esc(effSpan)}</span>${m.cardIssueDate ? `<span class="sub">Card issued ${esc(fmtDate(m.cardIssueDate))}</span>` : ""}</div>
    ${m.subscriberName ? `<div class="kv-item"><span class="k">Policy Subscriber</span><span class="v">${esc(m.subscriberName)}</span></div>` : ""}
    ${pcpValHtml ? `<div class="kv-item"><span class="k">Primary Care Provider (PCP)</span><span class="v">${pcpValHtml}</span></div>` : ""}
    ${networkVal ? `<div class="kv-item"><span class="k">Plan Network</span><span class="v">${networkVal}</span></div>` : ""}
    ${divisionVal ? `<div class="kv-item"><span class="k">Plan Division</span><span class="v">${divisionVal}</span></div>` : ""}
  </div>
  ${rxStripHtml}
  ${artStripHtml}
  ${rosterHtml}
</div>`;

  // Back-of-Card Information (preserve newlines safely via esc())
  const noteLines = m.cardNote
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const noteHtml =
    noteLines.length > 1
      ? `<div class="notice"><strong>Back-of-Card &amp; Plan Notices:</strong><div class="ins-note-lines">${noteLines.map((l) => `<p>${esc(l)}</p>`).join("")}</div></div>`
      : noteLines.length === 1
        ? `<div class="notice"><strong>Plan Note:</strong> ${esc(noteLines[0])}</div>`
        : "";

  // Summary KPIs (Deductible / OOP Max / Cost Items / QR Size)
  const dedInd = m.benefits.find((b) => b.key === "deductible-ind" || b.key === "deductible");
  const dedFam = m.benefits.find((b) => b.key === "deductible-fam");
  const oopInd = m.benefits.find((b) => b.key === "oop-max-ind" || b.key === "maxoutofpocket");
  const oopFam = m.benefits.find((b) => b.key === "oop-max-fam");

  const kpiTiles: string[] = [];
  if (dedInd?.inNetwork || dedFam?.inNetwork) {
    const primary = dedInd?.inNetwork ?? dedFam!.inNetwork!;
    const subParts: string[] = [];
    if (dedInd?.inNetwork && dedFam?.inNetwork) subParts.push(`Family ${dedFam.inNetwork.formatted}`);
    if (dedInd?.outOfNetwork) subParts.push(`OON ${dedInd.outOfNetwork.formatted}`);
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">${dedInd?.inNetwork ? "In-Network Deductible (Ind)" : "In-Network Deductible (Fam)"}</span><span class="v mono">${esc(primary.formatted)}</span><span class="d">${esc(subParts.join(" · ") || "Annual deductible")}</span></div>`,
    );
  }
  if (oopInd?.inNetwork || oopFam?.inNetwork) {
    const primary = oopInd?.inNetwork ?? oopFam!.inNetwork!;
    const subParts: string[] = [];
    if (oopInd?.inNetwork && oopFam?.inNetwork) subParts.push(`Family ${oopFam.inNetwork.formatted}`);
    if (oopInd?.outOfNetwork) subParts.push(`OON ${oopInd.outOfNetwork.formatted}`);
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">${oopInd?.inNetwork ? "In-Network OOP Max (Ind)" : "In-Network OOP Max (Fam)"}</span><span class="v mono">${esc(primary.formatted)}</span><span class="d">${esc(subParts.join(" · ") || "Annual out-of-pocket max")}</span></div>`,
    );
  }
  kpiTiles.push(
    `<div class="kpi-tile"><span class="k">Cost-Sharing Benefits</span><span class="v">${m.benefits.length}</span><span class="d">${m.benefits.length > 0 ? "Coverage / InsurancePlan" : "ID & Rx routing only"}</span></div>`,
  );
  const qrTile = qrCardKpiTile(ctx);
  if (qrTile) kpiTiles.push(qrTile);
  const kpiHtml = `<div class="kpi-strip" id="ins-summary">\n${kpiTiles.join("\n")}\n</div>`;

  // In-Network vs. Out-of-Network Cost-Sharing Grid + Deductible/OOP SVG
  const limitsSvg = buildLimitsSvg(m.benefits);
  const hasAnyOon = m.benefits.some((b) => b.outOfNetwork != null);

  const benefitRows = m.benefits
    .map((b) => {
      const notes = [b.inNetwork?.note, b.outOfNetwork?.note && b.outOfNetwork.note !== b.inNetwork?.note ? `OON: ${b.outOfNetwork.note}` : ""]
        .filter(Boolean)
        .join(" · ");
      const inCell = b.inNetwork ? `<span class="ins-val-in">${esc(b.inNetwork.formatted)}</span>` : `<span class="ins-nr">Not recorded</span>`;
      const oonCell = b.outOfNetwork ? `<span class="ins-val-oon">${esc(b.outOfNetwork.formatted)}</span>` : `<span class="ins-nr">Not recorded</span>`;
      return `<tr>
  <th scope="row">${esc(b.label)}</th>
  <td data-label="Category"><span class="pill">${esc(b.category)}</span></td>
  <td data-label="In-Network">${inCell}</td>
  ${hasAnyOon ? `<td data-label="Out-of-Network">${oonCell}</td>` : ""}
  <td data-label="Notes">${notes ? esc(notes) : "—"}</td>
</tr>`;
    })
    .join("\n");

  const benefitsHtml = `<section id="ins-benefits">
<h2>Benefit Cost-Sharing${hasAnyOon ? " (In-Network vs. Out-of-Network)" : " (In-Network)"}</h2>
${limitsSvg}
${
  m.benefits.length > 0
    ? `<div class="tablewrap stacks"><table>
<thead><tr><th>Benefit</th><th>Category</th><th>In-Network</th>${hasAnyOon ? "<th>Out-of-Network</th>" : ""}<th>Notes</th></tr></thead>
<tbody>${benefitRows}</tbody>
</table></div>`
    : `<p class="note">No copay, deductible, or coinsurance cost-sharing schedule recorded on this card.</p>`
}
</section>`;

  // Optional SBC Coverage Rules & Plan Exclusions (from InsurancePlan.coverage[].benefit[])
  const rulesHtml =
    m.planRules.length > 0
      ? `<section id="ins-sbc-rules">
<h2>Summary of Benefits &amp; Coverage (SBC) Rules &amp; Exclusions</h2>
<dl class="facts">
  ${m.planRules.map((pr) => `<div><dt>${esc(pr.title)}</dt><dd>${esc(pr.requirement)}</dd></div>`).join("\n  ")}
</dl>
</section>`
      : "";

  // Payer Contact Directory & Claims Address
  const contactCards = m.contacts
    .map((c) => {
      let valHtml = `<span class="mono">${esc(c.value)}</span>`;
      if (c.system === "phone") {
        const href = safeTelHref(c.value);
        if (href) valHtml = `<a class="ins-tel" href="${esc(href)}">☎ ${esc(c.value)}</a>`;
      } else if (c.system === "url") {
        const safeUrl = safeHttpUrl(c.value, { httpsOnly: true });
        if (safeUrl) {
          valHtml = `<a class="ins-tel" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">↗ ${esc(c.value.trim())}</a>`;
        }
      }
      return `<div class="kv-item"><span class="ins-contact-k">${esc(c.label)}</span>${valHtml}</div>`;
    })
    .join("\n");

  const contactsHtml = `<section id="ins-contacts">
<h2>Payer Contacts &amp; Claims Billing</h2>
${m.contacts.length > 0 ? `<div class="kv-grid">${contactCards}</div>` : `<p class="note">No payer phone numbers or website recorded.</p>`}
<dl class="facts">
  <div><dt>Payer Organization</dt><dd>${esc(m.payerName || "Not recorded")}${m.payerId ? ` · Payer ID <span class="mono">${esc(m.payerId)}</span>` : ""}</dd></div>
  <div><dt>Claims Billing Address</dt><dd>${esc(m.claimsAddress || "Not recorded")}</dd></div>
</dl>
</section>`;

  const html = `${headerHtml}\n${alertHtml}\n${walletHtml}\n${noteHtml}\n${kpiHtml}\n${benefitsHtml}\n${rulesHtml}\n${contactsHtml}`;

  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `Insurance Card — ${m.payerName || "Health Plan"}${m.planName ? ` (${m.planName})` : ""}`,
      filename: "insurance-card-qr.png",
    },
    downloadName: "insurance-card.fhir.json",
  };
};

export const insuranceCardPlugin: ViewerPlugin = {
  id: "insurance-card",
  label: "Health Insurance Card",
  canRender: scoreInsuranceCard,
  render: renderInsuranceCard,
  css: CSS,
};
