/**
 * web/core/viewer/view-models/genetic-pedigree.ts — Pure-TS ViewModel & NSGC layout engine
 * for Multi-Generation Family Health History & Genetic Pedigrees.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  findExtension,
  formatPersonName,
  hasCode,
  isFiniteNum,
  profilesOf,
} from "../fhir-helpers.ts";

/* ---------- Pure FHIR Bundle scorer (zero codec internals) ---------- */

function hasPedigreeExt(obj: any): boolean {
  const exts = Array.isArray(obj?.extension) ? obj.extension : [];
  return exts.some((x: any) => typeof x?.url === "string" && x.url.includes("StructureDefinition/pedigree-"));
}

/** Pure FHIR Bundle scorer for multi-generation family health history & genetic pedigrees. */
export function scoreGeneticPedigree(bundle: any): number {
  if (profilesOf(bundle).some((p) => p.includes("pedigree"))) return 100;
  const resources = bundleResources(bundle);
  let fmhCount = 0;
  let hasPersonGroup = false;

  for (const r of resources) {
    if (profilesOf(r).some((p) => p.includes("pedigree"))) return 100;
    if (hasPedigreeExt(r)) return 100;

    if (r.resourceType === "Group") {
      if (r.type === "person") hasPersonGroup = true;
      if (Array.isArray(r.member) && r.member.some((m: any) => hasPedigreeExt(m))) return 100;
    } else if (r.resourceType === "FamilyMemberHistory") {
      fmhCount++;
    }
  }

  if (fmhCount >= 1 && (hasPersonGroup || fmhCount >= 2)) return 85;
  if (fmhCount === 1) return 75;
  return 0;
}

/* ---------- Constants & Types ---------- */

export const PEDIGREE_ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII"] as const;

// Colorblind-safe clinical condition palette (Okabe-Ito-derived high-contrast distinct hues)
export const PEDIGREE_COND_COLORS = [
  "#0E6FB8", // Deep clinical blue
  "#D97706", // Ochre amber
  "#6E4FA2", // Royal purple
  "#0F766E", // Deep teal
  "#B91C1C", // Crimson
  "#475569", // Slate
] as const;

export const PEDIGREE_NODE_RADIUS = 16;

export interface PedCondition {
  key: string;
  label: string;
  snomedCode: string;
  onsetAge: number | null;
  contributedToDeath: boolean;
}

export interface PedVariant {
  gene: string;
  hgnc: string;
  variant: string;
  status: string;
  tone: "path" | "vus" | "neg" | "carrier";
}

export interface PedMember {
  idx: number;
  ref: string;
  memberId: string;
  displayName: string;
  shortName: string;
  isProband: boolean;
  relationshipCode: string;
  relationshipDisplay: string;
  sex: "male" | "female" | "other" | "unknown";
  birthYear: string;
  deceased: "living" | "deceased" | "unknown";
  ageYears: number | null;
  deceasedYear: string;
  motherIdx: number | null;
  fatherIdx: number | null;
  adopted: boolean;
  twinGroup: number | null;
  monozygotic: boolean;
  consanguineousPartnerIdx: number | null;
  conditions: PedCondition[];
  variants: PedVariant[];
  generation: number;
}

export interface PedConditionCatalogItem {
  key: string;
  label: string;
  color: string;
  count: number;
}

export interface PedUnion {
  id: string;
  p1: number;
  p2: number | null;
  children: number[];
  consanguineous: boolean;
}

export interface PedLineSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strokeWidth: number;
  dashed?: boolean;
}

export interface PedNodeLayout {
  member: PedMember;
  x: number;
  y: number;
  clipId: string;
  condColors: string[];
  isUnaffectedCarrier: boolean;
  vitalStr: string;
  primaryVar: { text: string; color: string } | null;
  tooltip: string;
}

export interface PedLayout {
  width: number;
  height: number;
  genCount: number;
  rowY: number[];
  genRails: { roman: string; y: number }[];
  pos: Map<number, { x: number; y: number }>;
  unions: PedUnion[];
  lines: PedLineSegment[];
  nodes: PedNodeLayout[];
  ariaLabel: string;
}

export interface PedPathogenicSummary {
  member: string;
  gene: string;
  variant: string;
  status: string;
}

export interface PedMemberRow {
  member: PedMember;
  genRoman: string;
  vitalText: string;
  conditions: {
    key: string;
    label: string;
    color: string;
    onsetAge: number | null;
    contributedToDeath: boolean;
  }[];
  variants: {
    gene: string;
    variant: string;
    status: string;
    hgnc: string;
    pillClass: "pill pill-alert" | "pill pill-warn" | "pill pill-ok";
  }[];
  flags: { label: string; pillClass: string }[];
}

export interface PedFact {
  label: string;
  value: string;
  mono?: boolean;
}

export interface GeneticPedigreeViewModel {
  title: string;
  probandName: string;
  probandSex: PedMember["sex"] | "";
  probandAgeYears: number | null;
  recordedDate: string;
  indication: string;
  ancestryNotes: string;
  counselorName: string;
  clinicName: string;
  probandIdx: number;
  members: PedMember[];
  conditionCatalog: PedConditionCatalogItem[];
  genCount: number;
  affectedCount: number;
  deceasedCount: number;
  allTestedCount: number;
  pathVars: PedPathogenicSummary[];
  uniquePathGenes: string[];
  tags: string[];
  layout: PedLayout;
  memberRows: PedMemberRow[];
  facts: PedFact[];
}

/* ---------- Extraction helpers ---------- */

function getExtInt(obj: any, suffix: string): number | null {
  const e = findExtension(obj, `/${suffix}`);
  return isFiniteNum(e?.valueInteger) ? e.valueInteger : null;
}

function getExtBool(obj: any, suffix: string): boolean {
  return findExtension(obj, `/${suffix}`)?.valueBoolean === true;
}

function getExtStr(obj: any, suffix: string): string {
  const e = findExtension(obj, `/${suffix}`);
  return typeof e?.valueString === "string"
    ? e.valueString
    : typeof e?.valueDate === "string"
      ? e.valueDate
      : "";
}

function shortLabel(name: string, max = 14): string {
  const s = name
    .replace(/\bMaternal Grandmother\b/i, "Mat. GM")
    .replace(/\bMaternal Grandfather\b/i, "Mat. GF")
    .replace(/\bPaternal Grandmother\b/i, "Pat. GM")
    .replace(/\bPaternal Grandfather\b/i, "Pat. GF")
    .replace(/\bPaternal Great-Grandmother\b/i, "Pat. GGM")
    .replace(/\bPaternal Great-Grandfather\b/i, "Pat. GGF")
    .replace(/\bPaternal Great-Uncle\b/i, "Pat. G-Unc")
    .replace(/\bMaternal Great-Grandmother\b/i, "Mat. GGM")
    .replace(/\bMaternal Great-Grandfather\b/i, "Mat. GGF")
    .replace(/\bIdentical Twin Sister\b/i, "Twin Sis")
    .replace(/\bIdentical Twin Brother\b/i, "Twin Bro")
    .replace(/\bSister \(Fraternal Twin A\)\b/i, "Twin Sis A")
    .replace(/\bBrother \(Fraternal Twin B\)\b/i, "Twin Bro B")
    .replace(/\bMaternal Aunt\b/i, "Mat. Aunt")
    .replace(/\bMaternal Uncle\b/i, "Mat. Uncle")
    .replace(/\bMaternal Cousin\b/i, "Mat. Cous")
    .replace(/\bPaternal Aunt\b/i, "Pat. Aunt")
    .replace(/\bPaternal Uncle\b/i, "Pat. Uncle")
    .replace(/\bPaternal Cousin\b/i, "Pat. Cous")
    .replace(/\s*\(Adopted\)/i, "")
    .trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function classifyVariantTone(status: string): "path" | "vus" | "neg" | "carrier" {
  const s = status.toLowerCase();
  if (s.includes("negative") || s.includes("absent") || s.includes("benign")) return "neg";
  if (s.includes("obligate") || s.includes("carrier")) return "carrier";
  if (s.includes("vus") || s.includes("uncertain")) return "vus";
  return "path";
}

function inferRoleGenFallback(roleCode: string): number {
  const r = roleCode.toUpperCase();
  if (r.includes("GGR")) return -3;
  if (r.includes("GRFTH") || r.includes("GRMTH") || r.includes("GRPRN")) return -2;
  if (r === "MTH" || r === "FTH" || r.includes("AUNT") || r.includes("UNCLE") || r === "PRN") return -1;
  if (
    r === "SON" ||
    r === "SONC" ||
    r === "DAU" ||
    r === "DAUC" ||
    r === "CHILD" ||
    r === "NIECE" ||
    r === "NEPHEW"
  ) {
    return 1;
  }
  if (r.includes("GRND")) return 2;
  return 0;
}

interface ParsedPedModel {
  recordedDate: string;
  indication: string;
  ancestryNotes: string;
  counselorName: string;
  clinicName: string;
  probandIdx: number;
  members: PedMember[];
  conditionCatalog: PedConditionCatalogItem[];
}

function parsePedigreeBundle(bundle: any): ParsedPedModel {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];

  let patient: any = null;
  let patientRef = "resource:0";
  let group: any = null;
  let counselorName = "";
  let clinicName = "";
  const probandConds: PedCondition[] = [];
  const probandVars: PedVariant[] = [];
  const fmhEntries: { ref: string; res: any }[] = [];

  for (const e of entries) {
    const r = e?.resource;
    if (!r) continue;
    const ref = String(e.fullUrl ?? (r.id ? `${r.resourceType}/${r.id}` : ""));

    if (r.resourceType === "Patient" && !patient) {
      patient = r;
      patientRef = ref;
    } else if (r.resourceType === "Group" && !group) {
      group = r;
    } else if (r.resourceType === "Practitioner" && !counselorName) {
      counselorName = formatPersonName(r);
    } else if (r.resourceType === "Organization" && !clinicName && r.name) {
      clinicName = String(r.name);
    } else if (r.resourceType === "Condition") {
      const c0 = codingsOf(r.code)[0];
      const label = ccLabel(r.code, "Condition");
      const key = c0?.code ? `${c0.code}|${c0.display || label}` : label.toLowerCase();
      probandConds.push({
        key,
        label,
        snomedCode: c0?.code ?? "",
        onsetAge: isFiniteNum(r.onsetAge?.value) ? r.onsetAge.value : null,
        contributedToDeath: getExtBool(r, "pedigree-contributed-to-death"),
      });
    } else if (r.resourceType === "Observation" && hasCode(r.code, "69548-6")) {
      const comps = Array.isArray(r.component) ? r.component : [];
      let gene = "";
      let hgnc = "";
      let variant = "";
      let status = "";
      for (const comp of comps) {
        if (hasCode(comp?.code, "48018-6")) {
          const g0 = codingsOf(comp?.valueCodeableConcept)[0];
          gene = ccLabel(comp?.valueCodeableConcept);
          hgnc = g0?.code ?? "";
        } else if (hasCode(comp?.code, "53037-8")) {
          status = ccLabel(comp?.valueCodeableConcept);
        } else if (hasCode(comp?.code, "81252-9")) {
          variant =
            ccLabel(comp?.valueCodeableConcept) ||
            (typeof comp?.valueString === "string" ? comp.valueString : "");
        }
      }
      if (!status) {
        status = hasCode(r.valueCodeableConcept, "LA9634-2") ? "negative-tested" : "pathogenic";
      }
      if (gene || variant) {
        probandVars.push({
          gene: gene || "Variant",
          hgnc,
          variant,
          status,
          tone: classifyVariantTone(status),
        });
      }
    } else if (r.resourceType === "FamilyMemberHistory") {
      fmhEntries.push({ ref, res: r });
    }
  }

  const recordedDate = group ? getExtStr(group, "pedigree-recorded-date") : "";
  const indication = group ? getExtStr(group, "pedigree-indication") : "";
  const ancestryNotes = group ? getExtStr(group, "pedigree-ancestry-notes") : "";

  const memberList: PedMember[] = [];
  const seenRefs = new Set<string>();

  function buildMemberFromResource(
    r: any,
    ref: string,
    fallbackIdx: number,
    groupMemberExtHolder?: any,
  ): PedMember {
    const isPat = r.resourceType === "Patient";
    const extSrc = groupMemberExtHolder ?? r;
    const idx =
      getExtInt(extSrc, "pedigree-member-index") ??
      getExtInt(r, "pedigree-member-index") ??
      fallbackIdx;
    const motherIdx =
      getExtInt(extSrc, "pedigree-mother-index") ?? getExtInt(r, "pedigree-mother-index");
    const fatherIdx =
      getExtInt(extSrc, "pedigree-father-index") ?? getExtInt(r, "pedigree-father-index");
    const adopted = getExtBool(extSrc, "pedigree-adopted") || getExtBool(r, "pedigree-adopted");
    const twinGroup =
      getExtInt(extSrc, "pedigree-twin-group") ?? getExtInt(r, "pedigree-twin-group");
    const monozygotic =
      getExtBool(extSrc, "pedigree-monozygotic") || getExtBool(r, "pedigree-monozygotic");
    const consang =
      getExtInt(extSrc, "pedigree-consanguineous-partner-index") ??
      getExtInt(r, "pedigree-consanguineous-partner-index");
    const memberId = getExtStr(r, "pedigree-member-id");

    let displayName = "";
    let sex: "male" | "female" | "other" | "unknown" = "unknown";
    let birthYear = "";
    let deceased: "living" | "deceased" | "unknown" = "unknown";
    let ageYears: number | null = null;
    let deceasedYear = "";
    let relCode = isPat ? "SELF" : "";
    let relDisplay = isPat ? "Proband (Self)" : "";
    const conditions: PedCondition[] = [];
    const variants: PedVariant[] = [];

    if (isPat) {
      const fullName = formatPersonName(r);
      const dispLbl = getExtStr(r, "pedigree-display-label");
      displayName = fullName || dispLbl || "Proband";
      if (r.gender === "male" || r.gender === "female" || r.gender === "other") sex = r.gender;
      if (r.birthDate) birthYear = String(r.birthDate).slice(0, 4);
      const ageExt = findExtension(r, "/pedigree-age-years");
      if (isFiniteNum(ageExt?.valueQuantity?.value)) ageYears = ageExt.valueQuantity.value;
      if (r.deceasedBoolean === false) deceased = "living";
      else if (r.deceasedBoolean === true) deceased = "deceased";
      else if (r.deceasedDateTime) {
        deceased = "deceased";
        deceasedYear = String(r.deceasedDateTime).slice(0, 4);
      }
      conditions.push(...probandConds);
      variants.push(...probandVars);
    } else {
      const dispLbl = getExtStr(r, "pedigree-display-label");
      const fam = getExtStr(r, "pedigree-person-family");
      const giv = getExtStr(r, "pedigree-person-given");
      const fullFromExt = [giv, fam].filter(Boolean).join(" ");
      displayName = String(
        r.name || dispLbl || fullFromExt || codingsOf(r.relationship)[0]?.display || `Relative #${idx}`,
      );
      const r0 = codingsOf(r.relationship)[0];
      relCode = r0?.code ?? "";
      relDisplay = ccLabel(r.relationship, "Relative");
      const sx = codingsOf(r.sex)[0]?.code;
      if (sx === "male" || sx === "female" || sx === "other") sex = sx;
      if (r.bornString) birthYear = String(r.bornString).slice(0, 4);
      else if (r.bornDate) birthYear = String(r.bornDate).slice(0, 4);

      const fmhAgeExt = findExtension(r, "/pedigree-age-years");
      const extAgeYears = isFiniteNum(fmhAgeExt?.valueQuantity?.value)
        ? fmhAgeExt.valueQuantity.value
        : null;
      const dyInt = getExtInt(r, "pedigree-deceased-year");
      const extDeceasedYear = dyInt !== null ? String(dyInt) : getExtStr(r, "pedigree-deceased-year");

      if (r.deceasedBoolean === false) {
        deceased = "living";
        if (isFiniteNum(r.ageAge?.value)) ageYears = r.ageAge.value;
        else if (extAgeYears !== null) ageYears = extAgeYears;
      } else if (isFiniteNum(r.deceasedAge?.value)) {
        deceased = "deceased";
        ageYears = r.deceasedAge.value;
        deceasedYear = extDeceasedYear;
      } else if (r.deceasedDate) {
        deceased = "deceased";
        deceasedYear = String(r.deceasedDate).slice(0, 4);
      } else if (r.deceasedBoolean === true) {
        deceased = "deceased";
        deceasedYear = extDeceasedYear;
      } else if (isFiniteNum(r.ageAge?.value)) {
        ageYears = r.ageAge.value;
      } else if (extAgeYears !== null) {
        ageYears = extAgeYears;
      }

      for (const c of Array.isArray(r.condition) ? r.condition : []) {
        const c0 = codingsOf(c?.code)[0];
        const label = ccLabel(c?.code, "Condition");
        const key = c0?.code ? `${c0.code}|${c0.display || label}` : label.toLowerCase();
        conditions.push({
          key,
          label,
          snomedCode: c0?.code ?? "",
          onsetAge: isFiniteNum(c?.onsetAge?.value) ? c.onsetAge.value : null,
          contributedToDeath: c?.contributedToDeath === true,
        });
      }

      for (const ex of Array.isArray(r.extension) ? r.extension : []) {
        if (
          typeof ex?.url === "string" &&
          ex.url.endsWith("/pedigree-genetic-variant") &&
          Array.isArray(ex.extension)
        ) {
          let gene = "";
          let hgnc = "";
          let variant = "";
          let status = "";
          for (const sub of ex.extension) {
            if (sub?.url === "gene" && sub.valueString) gene = String(sub.valueString);
            else if (sub?.url === "hgnc" && sub.valueString) hgnc = String(sub.valueString);
            else if (sub?.url === "variant" && sub.valueString) variant = String(sub.valueString);
            else if (sub?.url === "status") {
              if (sub.valueCode || sub.valueString) {
                status = String(sub.valueCode ?? sub.valueString);
              } else if (sub.valueCodeableConcept) {
                status = ccLabel(sub.valueCodeableConcept);
              }
            }
          }
          if (gene || variant) {
            variants.push({
              gene: gene || "Variant",
              hgnc,
              variant,
              status: status || "recorded",
              tone: classifyVariantTone(status || "pathogenic"),
            });
          }
        }
      }
    }

    const shortBase = isPat ? displayName.split(" ")[0] || "Proband" : shortLabel(displayName, 14);
    return {
      idx,
      ref,
      memberId,
      displayName,
      shortName: shortBase,
      isProband: isPat || idx === 0,
      relationshipCode: relCode,
      relationshipDisplay: relDisplay,
      sex,
      birthYear,
      deceased,
      ageYears,
      deceasedYear,
      motherIdx,
      fatherIdx,
      adopted,
      twinGroup,
      monozygotic,
      consanguineousPartnerIdx: consang,
      conditions,
      variants,
      generation: 0,
    };
  }

  const groupMemberByRef = new Map<string, any>();
  if (group && Array.isArray(group.member)) {
    for (const gm of group.member) {
      const ref = String(gm?.entity?.reference ?? "");
      if (ref && hasPedigreeExt(gm)) groupMemberByRef.set(ref, gm);
    }
  }

  if (patient) {
    seenRefs.add(patientRef);
    memberList.push(buildMemberFromResource(patient, patientRef, 0, groupMemberByRef.get(patientRef)));
  }
  for (let i = 0; i < fmhEntries.length; i++) {
    const item = fmhEntries[i]!;
    if (seenRefs.has(item.ref)) continue;
    seenRefs.add(item.ref);
    memberList.push(
      buildMemberFromResource(item.res, item.ref, i + 1, groupMemberByRef.get(item.ref)),
    );
  }
  memberList.sort((a, b) => a.idx - b.idx);

  const condCounts = new Map<string, { label: string; count: number }>();
  for (const m of memberList) {
    const seenMemberCond = new Set<string>();
    for (const c of m.conditions) {
      const normKey = c.snomedCode ? `sct:${c.snomedCode}` : `txt:${c.label.toLowerCase()}`;
      c.key = normKey;
      if (seenMemberCond.has(normKey)) continue;
      seenMemberCond.add(normKey);
      const prev = condCounts.get(normKey);
      if (prev) prev.count++;
      else condCounts.set(normKey, { label: c.label, count: 1 });
    }
  }

  const sortedConds = [...condCounts.entries()].sort((a, b) => b[1].count - a[1].count);
  const conditionCatalog: PedConditionCatalogItem[] = sortedConds.map(([key, info], i) => ({
    key,
    label: info.label,
    color: PEDIGREE_COND_COLORS[i % PEDIGREE_COND_COLORS.length]!,
    count: info.count,
  }));

  const proband = memberList.find((m) => m.isProband) ?? memberList[0];
  return {
    recordedDate,
    indication,
    ancestryNotes,
    counselorName,
    clinicName,
    probandIdx: proband ? proband.idx : 0,
    members: memberList,
    conditionCatalog,
  };
}

/* ---------- NSGC Multi-Generation Pedigree Layout Engine ---------- */

function computePedigreeLayout(model: ParsedPedModel): PedLayout {
  if (model.members.length === 0) {
    return {
      width: 460,
      height: 200,
      genCount: 0,
      rowY: [],
      genRails: [],
      pos: new Map(),
      unions: [],
      lines: [],
      nodes: [],
      ariaLabel: "NSGC genetic pedigree diagram spanning 0 generations and 0 family members (0 affected).",
    };
  }

  const byIdx = new Map<number, PedMember>();
  for (const m of model.members) byIdx.set(m.idx, m);

  // 1. Collect unions
  const unionMap = new Map<string, PedUnion>();
  const partnerAdj = new Map<number, Set<number>>();
  const addPartnerEdge = (a: number, b: number) => {
    if (!partnerAdj.has(a)) partnerAdj.set(a, new Set());
    if (!partnerAdj.has(b)) partnerAdj.set(b, new Set());
    partnerAdj.get(a)!.add(b);
    partnerAdj.get(b)!.add(a);
  };

  for (const m of model.members) {
    const mo = m.motherIdx != null && byIdx.has(m.motherIdx) ? m.motherIdx : null;
    const fa = m.fatherIdx != null && byIdx.has(m.fatherIdx) ? m.fatherIdx : null;
    if (mo != null || fa != null) {
      let p1: number;
      let p2: number | null;
      if (mo != null && fa != null) {
        p1 = Math.min(mo, fa);
        p2 = Math.max(mo, fa);
        addPartnerEdge(p1, p2);
      } else {
        p1 = (mo ?? fa)!;
        p2 = null;
      }
      const key = p2 != null ? `${p1}-${p2}` : `${p1}-single`;
      let u = unionMap.get(key);
      if (!u) {
        u = { id: key, p1, p2, children: [], consanguineous: false };
        unionMap.set(key, u);
      }
      u.children.push(m.idx);
    }
  }

  for (const m of model.members) {
    if (m.consanguineousPartnerIdx != null && byIdx.has(m.consanguineousPartnerIdx)) {
      const a = Math.min(m.idx, m.consanguineousPartnerIdx);
      const b = Math.max(m.idx, m.consanguineousPartnerIdx);
      addPartnerEdge(a, b);
      const key = `${a}-${b}`;
      let u = unionMap.get(key);
      if (!u) {
        u = { id: key, p1: a, p2: b, children: [], consanguineous: true };
        unionMap.set(key, u);
      } else {
        u.consanguineous = true;
      }
    }
    const rc = m.relationshipCode.toUpperCase();
    const isPartnerRole = rc === "SIGOTHR" || rc === "SPS" || rc === "HUSB" || rc === "WIFE";
    if (
      isPartnerRole &&
      (!partnerAdj.has(m.idx) || partnerAdj.get(m.idx)!.size === 0) &&
      m.idx !== model.probandIdx &&
      byIdx.has(model.probandIdx)
    ) {
      const a = Math.min(model.probandIdx, m.idx);
      const b = Math.max(model.probandIdx, m.idx);
      addPartnerEdge(a, b);
      const key = `${a}-${b}`;
      if (!unionMap.has(key)) {
        unionMap.set(key, { id: key, p1: a, p2: b, children: [], consanguineous: false });
      }
    }
  }

  // 2. Exact generation assignment via signed-difference BFS from proband
  const diffAdj = new Map<number, { to: number; delta: number }[]>();
  const addDiff = (a: number, b: number, delta: number) => {
    if (!diffAdj.has(a)) diffAdj.set(a, []);
    if (!diffAdj.has(b)) diffAdj.set(b, []);
    diffAdj.get(a)!.push({ to: b, delta });
    diffAdj.get(b)!.push({ to: a, delta: -delta });
  };
  for (const m of model.members) {
    if (m.motherIdx != null && byIdx.has(m.motherIdx)) addDiff(m.motherIdx, m.idx, 1);
    if (m.fatherIdx != null && byIdx.has(m.fatherIdx)) addDiff(m.fatherIdx, m.idx, 1);
  }
  for (const [a, bs] of partnerAdj.entries()) {
    for (const b of bs) {
      if (a < b) addDiff(a, b, 0);
    }
  }

  const genMap = new Map<number, number>();
  const startIdx = byIdx.has(model.probandIdx) ? model.probandIdx : (model.members[0]?.idx ?? 0);
  const queue: number[] = [startIdx];
  genMap.set(startIdx, 0);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const g = genMap.get(cur)!;
    for (const edge of diffAdj.get(cur) ?? []) {
      if (!genMap.has(edge.to)) {
        genMap.set(edge.to, g + edge.delta);
        queue.push(edge.to);
      }
    }
  }
  for (const m of model.members) {
    if (!genMap.has(m.idx)) {
      genMap.set(m.idx, inferRoleGenFallback(m.relationshipCode));
    }
  }
  let minGen = Infinity;
  for (const g of genMap.values()) minGen = Math.min(minGen, g);
  if (!Number.isFinite(minGen)) minGen = 0;

  let maxGen = 0;
  for (const m of model.members) {
    m.generation = (genMap.get(m.idx) ?? 0) - minGen;
    maxGen = Math.max(maxGen, m.generation);
  }
  const genCount = maxGen + 1;

  // 3. Classify maternal (-1) vs center (0) vs paternal (+1) lineage
  const sideBias = new Map<number, number>();
  const proband = byIdx.get(startIdx);
  const markSide = (seed: number | null, block: number | null, val: number) => {
    if (seed == null || !byIdx.has(seed)) return;
    const q = [seed];
    const vis = new Set<number>([seed]);
    if (block != null) vis.add(block);
    if (proband) vis.add(proband.idx);
    while (q.length > 0) {
      const cur = q.shift()!;
      if (!sideBias.has(cur)) sideBias.set(cur, val);
      const mem = byIdx.get(cur);
      if (!mem) continue;
      const neighbors: number[] = [];
      if (mem.motherIdx != null) neighbors.push(mem.motherIdx);
      if (mem.fatherIdx != null) neighbors.push(mem.fatherIdx);
      for (const other of model.members) {
        if (other.motherIdx === cur || other.fatherIdx === cur) {
          if (other.motherIdx !== block && other.fatherIdx !== block) neighbors.push(other.idx);
        }
      }
      for (const p of partnerAdj.get(cur) ?? []) {
        if (p !== block) neighbors.push(p);
      }
      for (const nxt of neighbors) {
        if (!vis.has(nxt) && byIdx.has(nxt)) {
          vis.add(nxt);
          q.push(nxt);
        }
      }
    }
  };
  if (proband) {
    markSide(proband.motherIdx, proband.fatherIdx, -1);
    markSide(proband.fatherIdx, proband.motherIdx, 1);
  }

  // 4. Group nodes in each generation into horizontal atomic units
  const NODE_W = 98;
  const COUPLE_GAP = 76;
  const ROW_H = 132;
  const PAD_L = 64;
  const PAD_R = 44;
  const PAD_T = 42;
  const PAD_B = 56;

  const coupleOf = new Map<number, number[]>();
  const paired = new Set<number>();
  const twoParentUnions = [...unionMap.values()].filter((u) => u.p2 != null);
  twoParentUnions.sort((a, b) => b.children.length - a.children.length);
  for (const u of twoParentUnions) {
    if (u.p2 == null) continue;
    if (paired.has(u.p1) || paired.has(u.p2)) continue;
    const m1 = byIdx.get(u.p1)!;
    const m2 = byIdx.get(u.p2)!;
    if (m1.generation !== m2.generation) continue;
    const b1 = sideBias.get(u.p1) ?? 0;
    const b2 = sideBias.get(u.p2) ?? 0;
    let left = u.p1;
    let right = u.p2;
    if (b1 !== b2) {
      if (b1 > b2) {
        left = u.p2;
        right = u.p1;
      }
    } else if (m1.isProband) {
      left = u.p1;
      right = u.p2;
    } else if (m2.isProband) {
      left = u.p2;
      right = u.p1;
    } else if (m2.sex === "male" && m1.sex !== "male") {
      left = u.p2;
      right = u.p1;
    }
    u.p1 = left;
    u.p2 = right;
    const arr = [left, right];
    coupleOf.set(left, arr);
    coupleOf.set(right, arr);
    paired.add(left);
    paired.add(right);
  }

  interface GenUnit {
    members: number[];
    x: number;
    bias: number;
    parentKey: string;
    twinKey: string;
  }

  const genUnits: GenUnit[][] = Array.from({ length: genCount }, () => []);
  for (let g = 0; g < genCount; g++) {
    const membersInGen = model.members.filter((m) => m.generation === g);
    const placed = new Set<number>();
    for (const m of membersInGen) {
      if (placed.has(m.idx)) continue;
      const pair = coupleOf.get(m.idx);
      const grp =
        pair && pair.every((id) => !placed.has(id) && byIdx.get(id)?.generation === g)
          ? pair
          : [m.idx];
      for (const id of grp) placed.add(id);

      const biases = grp.map((id) => sideBias.get(id) ?? 0);
      const bias = biases.reduce((a, b) => a + b, 0) / biases.length;
      const primary =
        grp.find((id) => {
          const mem = byIdx.get(id);
          return mem && (mem.motherIdx != null || mem.fatherIdx != null);
        }) ?? grp[0]!;
      const pm = byIdx.get(primary)!;
      const parentKey =
        pm.motherIdx != null || pm.fatherIdx != null
          ? `${pm.motherIdx ?? "x"}-${pm.fatherIdx ?? "x"}`
          : `root-${primary}`;
      const twinKey = pm.twinGroup != null ? `${parentKey}-tw-${pm.twinGroup}` : "";

      genUnits[g]!.push({ members: grp, x: 0, bias, parentKey, twinKey });
    }
  }

  for (let g = 0; g < genCount; g++) {
    genUnits[g]!.sort((a, b) => {
      if (a.bias !== b.bias) return a.bias - b.bias;
      if (a.parentKey !== b.parentKey) return a.parentKey.localeCompare(b.parentKey);
      if (a.twinKey !== b.twinKey) return a.twinKey.localeCompare(b.twinKey);
      return a.members[0]! - b.members[0]!;
    });
  }

  const xPos = new Map<number, number>();
  const assignFromOrder = (g: number) => {
    let cursor = PAD_L;
    const units = genUnits[g]!;
    for (let i = 0; i < units.length; i++) {
      const u = units[i]!;
      if (i > 0) {
        const prev = units[i - 1]!;
        const sameTwin = Boolean(u.twinKey && u.twinKey === prev.twinKey);
        const sameSib = u.parentKey === prev.parentKey;
        cursor += sameTwin ? 76 : sameSib ? NODE_W : NODE_W + 14;
      }
      u.x = cursor;
      xPos.set(u.members[0]!, cursor);
      if (u.members.length === 2) {
        cursor += COUPLE_GAP;
        xPos.set(u.members[1]!, cursor);
      }
    }
  };

  for (let g = 0; g < genCount; g++) assignFromOrder(g);

  const childrenOfMember = new Map<number, number[]>();
  for (const m of model.members) {
    if (m.motherIdx != null) {
      if (!childrenOfMember.has(m.motherIdx)) childrenOfMember.set(m.motherIdx, []);
      childrenOfMember.get(m.motherIdx)!.push(m.idx);
    }
    if (m.fatherIdx != null) {
      if (!childrenOfMember.has(m.fatherIdx)) childrenOfMember.set(m.fatherIdx, []);
      childrenOfMember.get(m.fatherIdx)!.push(m.idx);
    }
  }

  const unitCenter = (u: GenUnit): number => {
    const xs = u.members.map((id) => xPos.get(id) ?? 0);
    return xs.reduce((a, b) => a + b, 0) / xs.length;
  };

  const relaxGeneration = (g: number, targets: Map<GenUnit, number>) => {
    const units = genUnits[g]!;
    if (units.length === 0) return;

    const twinAvg = new Map<string, number>();
    for (const u of units) {
      if (!u.twinKey) continue;
      const peers = units.filter((x) => x.twinKey === u.twinKey);
      const avg = peers.reduce((s, x) => s + (targets.get(x) ?? unitCenter(x)), 0) / peers.length;
      twinAvg.set(u.twinKey, avg);
    }

    units.sort((a, b) => {
      const ta = a.twinKey ? twinAvg.get(a.twinKey)! : (targets.get(a) ?? unitCenter(a));
      const tb = b.twinKey ? twinAvg.get(b.twinKey)! : (targets.get(b) ?? unitCenter(b));
      if (Math.abs(ta - tb) > 1) return ta - tb;
      if (a.bias !== b.bias) return a.bias - b.bias;
      return a.members[0]! - b.members[0]!;
    });

    const desired = units.map((u) => {
      const t = targets.get(u);
      const halfSpan = u.members.length === 2 ? COUPLE_GAP / 2 : 0;
      return t != null ? t - halfSpan : u.x;
    });

    const placedX = [...desired];
    for (let i = 1; i < units.length; i++) {
      const prev = units[i - 1]!;
      const cur = units[i]!;
      const prevRight = placedX[i - 1]! + (prev.members.length === 2 ? COUPLE_GAP : 0);
      const sameTwin = Boolean(cur.twinKey && cur.twinKey === prev.twinKey);
      const minGap = sameTwin ? 76 : NODE_W;
      if (placedX[i]! < prevRight + minGap) {
        placedX[i] = prevRight + minGap;
      }
    }

    for (let i = units.length - 2; i >= 0; i--) {
      const cur = units[i]!;
      const next = units[i + 1]!;
      const curSpan = cur.members.length === 2 ? COUPLE_GAP : 0;
      const sameTwin = Boolean(next.twinKey && next.twinKey === cur.twinKey);
      const minGap = sameTwin ? 76 : NODE_W;
      const maxAllowed = placedX[i + 1]! - minGap - curSpan;
      if (placedX[i]! < desired[i]!) {
        placedX[i] = Math.min(desired[i]!, maxAllowed);
      }
    }

    for (let i = 0; i < units.length; i++) {
      const u = units[i]!;
      u.x = placedX[i]!;
      xPos.set(u.members[0]!, u.x);
      if (u.members.length === 2) {
        xPos.set(u.members[1]!, u.x + COUPLE_GAP);
      }
    }
  };

  for (let iter = 0; iter < 6; iter++) {
    for (let g = genCount - 2; g >= 0; g--) {
      const targets = new Map<GenUnit, number>();
      for (const u of genUnits[g]!) {
        const kidXs: number[] = [];
        for (const id of u.members) {
          for (const kid of childrenOfMember.get(id) ?? []) {
            const kx = xPos.get(kid);
            if (kx != null) kidXs.push(kx);
          }
        }
        if (kidXs.length > 0) {
          targets.set(u, (Math.min(...kidXs) + Math.max(...kidXs)) / 2);
        }
      }
      relaxGeneration(g, targets);
    }

    for (let g = 1; g < genCount; g++) {
      const targets = new Map<GenUnit, number>();
      for (const u of genUnits[g]!) {
        const parXs: number[] = [];
        for (const id of u.members) {
          const mem = byIdx.get(id)!;
          if (mem.motherIdx != null && xPos.has(mem.motherIdx)) parXs.push(xPos.get(mem.motherIdx)!);
          if (mem.fatherIdx != null && xPos.has(mem.fatherIdx)) parXs.push(xPos.get(mem.fatherIdx)!);
        }
        if (parXs.length > 0) {
          targets.set(u, parXs.reduce((a, b) => a + b, 0) / parXs.length);
        }
      }
      relaxGeneration(g, targets);
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  for (const x of xPos.values()) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 200;
  }
  const shiftX = PAD_L - minX;

  const pos = new Map<number, { x: number; y: number }>();
  const rowY: number[] = [];
  for (let g = 0; g < genCount; g++) rowY.push(PAD_T + g * ROW_H);
  for (const m of model.members) {
    const x = (xPos.get(m.idx) ?? PAD_L) + shiftX;
    pos.set(m.idx, { x, y: rowY[m.generation]! });
  }

  const width = Math.max(460, Math.round(maxX + shiftX + PAD_R + 40));
  const height = Math.max(200, Math.round(PAD_T + (genCount - 1) * ROW_H + PAD_B + 46));
  const unions = [...unionMap.values()];

  const genRails = rowY.map((y, g) => ({
    roman: PEDIGREE_ROMAN[g] ?? `${g + 1}`,
    y,
  }));

  // Build declarative line geometry for unions, descent stems, sibship bars, and twin branches
  const R = PEDIGREE_NODE_RADIUS;
  const lines: PedLineSegment[] = [];

  for (const u of unions) {
    const p1 = pos.get(u.p1);
    if (!p1) continue;
    const p2 = u.p2 != null ? pos.get(u.p2) : null;

    let originX = p1.x;
    let originY = p1.y + R;

    if (p2) {
      const leftX = Math.min(p1.x, p2.x);
      const rightX = Math.max(p1.x, p2.x);
      const my = p1.y;
      if (u.consanguineous) {
        lines.push({ x1: leftX + R, y1: my - 2.5, x2: rightX - R, y2: my - 2.5, strokeWidth: 1.6 });
        lines.push({ x1: leftX + R, y1: my + 2.5, x2: rightX - R, y2: my + 2.5, strokeWidth: 1.6 });
      } else {
        lines.push({ x1: leftX + R, y1: my, x2: rightX - R, y2: my, strokeWidth: 1.8 });
      }
      originX = (leftX + rightX) / 2;
      originY = my;
    }

    const kids = u.children
      .map((id) => ({ m: byIdx.get(id)!, p: pos.get(id)! }))
      .filter((k) => k.m && k.p)
      .sort((a, b) => a.p.x - b.p.x);

    if (kids.length === 0) continue;

    const minChildY = Math.min(...kids.map((k) => k.p.y));
    const sibY = minChildY - 40;

    const twinGroups = new Map<number, typeof kids>();
    const singles: typeof kids = [];
    for (const k of kids) {
      if (k.m.twinGroup != null) {
        const arr = twinGroups.get(k.m.twinGroup) ?? [];
        arr.push(k);
        twinGroups.set(k.m.twinGroup, arr);
      } else {
        singles.push(k);
      }
    }

    const attachXs: number[] = [];
    for (const k of singles) attachXs.push(k.p.x);
    for (const grp of twinGroups.values()) {
      if (grp.length >= 2) {
        attachXs.push((grp[0]!.p.x + grp[grp.length - 1]!.p.x) / 2);
      } else {
        attachXs.push(grp[0]!.p.x);
      }
    }

    lines.push({ x1: originX, y1: originY, x2: originX, y2: sibY, strokeWidth: 1.6 });

    const barMinX = Math.min(originX, ...attachXs);
    const barMaxX = Math.max(originX, ...attachXs);
    if (barMaxX - barMinX > 0.5) {
      lines.push({ x1: barMinX, y1: sibY, x2: barMaxX, y2: sibY, strokeWidth: 1.6 });
    }

    for (const k of singles) {
      lines.push({
        x1: k.p.x,
        y1: sibY,
        x2: k.p.x,
        y2: k.p.y - R,
        strokeWidth: 1.6,
        dashed: k.m.adopted,
      });
    }

    for (const grp of twinGroups.values()) {
      if (grp.length < 2) {
        const k = grp[0]!;
        lines.push({ x1: k.p.x, y1: sibY, x2: k.p.x, y2: k.p.y - R, strokeWidth: 1.6 });
        continue;
      }
      const leftKid = grp[0]!;
      const rightKid = grp[grp.length - 1]!;
      const apexX = (leftKid.p.x + rightKid.p.x) / 2;
      const topY = sibY;
      const botY = leftKid.p.y - R;
      for (const k of grp) {
        lines.push({ x1: apexX, y1: topY, x2: k.p.x, y2: k.p.y - R, strokeWidth: 1.6 });
      }
      if (grp.some((k) => k.m.monozygotic)) {
        const t = 0.55;
        const mx1 = apexX + (leftKid.p.x - apexX) * t;
        const mx2 = apexX + (rightKid.p.x - apexX) * t;
        const my = topY + (botY - topY) * t;
        lines.push({ x1: mx1, y1: my, x2: mx2, y2: my, strokeWidth: 1.8 });
      }
    }
  }

  const colorMap = new Map<string, string>();
  for (const c of model.conditionCatalog) colorMap.set(c.key, c.color);

  const nodes: PedNodeLayout[] = [];
  for (const m of model.members) {
    const pt = pos.get(m.idx);
    if (!pt) continue;
    const condColors: string[] = [];
    for (const c of m.conditions) {
      const col = colorMap.get(c.key) ?? PEDIGREE_COND_COLORS[0]!;
      if (!condColors.includes(col)) condColors.push(col);
    }

    const isUnaffectedCarrier =
      condColors.length === 0 && m.variants.some((v) => v.tone === "path" || v.tone === "carrier");

    const vitalStr =
      m.deceased === "deceased"
        ? m.ageYears != null
          ? `d.${m.ageYears}y`
          : m.deceasedYear
            ? `d.${m.deceasedYear}`
            : "dec."
        : m.ageYears != null
          ? `${m.ageYears}y`
          : m.birthYear
            ? `b.${m.birthYear}`
            : "";

    const primaryV = m.variants[0];
    let primaryVar: { text: string; color: string } | null = null;
    if (primaryV) {
      const sym = primaryV.tone === "neg" ? "−" : primaryV.tone === "vus" ? "VUS" : "+";
      const color =
        primaryV.tone === "path" || primaryV.tone === "carrier"
          ? "#8A1710"
          : primaryV.tone === "vus"
            ? "#6E4900"
            : "#4B5563";
      primaryVar = { text: `${primaryV.gene} ${sym}`, color };
    }

    const tooltip = `${m.displayName} (${m.relationshipDisplay}, ${m.sex})${vitalStr ? `, ${vitalStr}` : ""}${
      m.conditions.length
        ? ` — ${m.conditions
            .map((c) => c.label + (c.onsetAge != null ? ` @${c.onsetAge}y` : ""))
            .join(", ")}`
        : ""
    }`;

    nodes.push({
      member: m,
      x: pt.x,
      y: pt.y,
      clipId: `ped-clip-${m.idx}`,
      condColors,
      isUnaffectedCarrier,
      vitalStr,
      primaryVar,
      tooltip,
    });
  }

  const affectedCnt = model.members.filter((m) => m.conditions.length > 0).length;
  const ariaLabel = `NSGC genetic pedigree diagram spanning ${genCount} generations and ${model.members.length} family members (${affectedCnt} affected).`;

  return {
    width,
    height,
    genCount,
    rowY,
    genRails,
    pos,
    unions,
    lines,
    nodes,
    ariaLabel,
  };
}

/* ---------- Main ViewModel Extractor ---------- */

export function extractGeneticPedigreeViewModel(bundle: any): GeneticPedigreeViewModel {
  const m = parsePedigreeBundle(bundle);
  const layout = computePedigreeLayout(m);
  const proband = m.members.find((x) => x.isProband) ?? m.members[0];
  const probandName = proband?.displayName || "";
  const title = probandName
    ? `Genetic Pedigree — ${probandName}`
    : "Family Health History & Genetic Pedigree";

  const genCount = m.members.length > 0 ? Math.max(...m.members.map((x) => x.generation)) + 1 : 0;
  const affectedCount = m.members.filter((x) => x.conditions.length > 0).length;
  const deceasedCount = m.members.filter((x) => x.deceased === "deceased").length;
  const allTestedCount = m.members.filter((x) => x.variants.length > 0).length;

  const pathVars: PedPathogenicSummary[] = [];
  for (const mem of m.members) {
    for (const v of mem.variants) {
      if (v.tone === "path" || v.tone === "carrier") {
        pathVars.push({
          member: mem.displayName,
          gene: v.gene,
          variant: v.variant,
          status: v.status,
        });
      }
    }
  }
  const uniquePathGenes = [
    ...new Set(pathVars.map((v) => `${v.gene}${v.variant ? ` ${v.variant}` : ""}`)),
  ];

  const tags: string[] = [
    "Genetic Pedigree (NSGC)",
    `${genCount} generation${genCount === 1 ? "" : "s"} · ${m.members.length} members`,
  ];
  if (uniquePathGenes.length > 0) {
    tags.push(`⚠ ${uniquePathGenes[0]!}`);
  }

  const colorMap = new Map<string, string>();
  for (const c of m.conditionCatalog) colorMap.set(c.key, c.color);

  const memberRows: PedMemberRow[] = [...m.members]
    .sort((a, b) => (a.generation !== b.generation ? a.generation - b.generation : a.idx - b.idx))
    .map((mem) => {
      const genRoman = PEDIGREE_ROMAN[mem.generation] ?? `${mem.generation + 1}`;
      const vitalParts: string[] = [];
      if (mem.deceased === "deceased") {
        vitalParts.push(
          `Deceased${mem.ageYears != null ? ` (${mem.ageYears} yr)` : ""}${mem.deceasedYear ? ` · ${mem.deceasedYear}` : ""}`,
        );
      } else if (mem.deceased === "living") {
        vitalParts.push(`Living${mem.ageYears != null ? ` (${mem.ageYears} yr)` : ""}`);
      } else {
        vitalParts.push(mem.ageYears != null ? `${mem.ageYears} yr` : "Not recorded");
      }
      if (mem.birthYear) vitalParts.push(`b. ${mem.birthYear}`);

      const conditions = mem.conditions.map((c) => ({
        key: c.key,
        label: c.label,
        color: colorMap.get(c.key) ?? PEDIGREE_COND_COLORS[0]!,
        onsetAge: c.onsetAge,
        contributedToDeath: c.contributedToDeath,
      }));

      const variants = mem.variants.map((v) => ({
        gene: v.gene,
        variant: v.variant,
        status: v.status,
        hgnc: v.hgnc,
        pillClass: (v.tone === "path" || v.tone === "carrier"
          ? "pill pill-alert"
          : v.tone === "vus"
            ? "pill pill-warn"
            : "pill pill-ok") as "pill pill-alert" | "pill pill-warn" | "pill pill-ok",
      }));

      const flags: { label: string; pillClass: string }[] = [];
      if (mem.isProband) flags.push({ label: "Proband", pillClass: "pill pill-brand" });
      if (mem.twinGroup != null) {
        flags.push({ label: mem.monozygotic ? "MZ Twin" : "DZ Twin", pillClass: "pill" });
      }
      if (mem.adopted) flags.push({ label: "Adopted", pillClass: "pill" });
      if (mem.consanguineousPartnerIdx != null) {
        flags.push({ label: "Consanguineous", pillClass: "pill pill-warn" });
      }

      return {
        member: mem,
        genRoman,
        vitalText: `${mem.sex} · ${vitalParts.join(" · ")}`,
        conditions,
        variants,
        flags,
      };
    });

  const facts: PedFact[] = [];
  if (m.indication) facts.push({ label: "Clinical Indication", value: m.indication });
  if (m.ancestryNotes) facts.push({ label: "Ancestry & Background", value: m.ancestryNotes });
  if (m.counselorName) facts.push({ label: "Genetic Counselor", value: m.counselorName });
  if (m.clinicName) facts.push({ label: "Genetics Clinic", value: m.clinicName });
  if (m.recordedDate) facts.push({ label: "Recorded Date", value: m.recordedDate, mono: true });

  return {
    title,
    probandName,
    probandSex: proband?.sex && proband.sex !== "unknown" ? proband.sex : "",
    probandAgeYears: proband?.ageYears ?? null,
    recordedDate: m.recordedDate,
    indication: m.indication,
    ancestryNotes: m.ancestryNotes,
    counselorName: m.counselorName,
    clinicName: m.clinicName,
    probandIdx: m.probandIdx,
    members: m.members,
    conditionCatalog: m.conditionCatalog,
    genCount,
    affectedCount,
    deceasedCount,
    allTestedCount,
    pathVars,
    uniquePathGenes,
    tags,
    layout,
    memberRows,
    facts,
  };
}
