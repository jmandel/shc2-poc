/**
 * genetic-pedigree.ts — Multi-Generation Family Health History & Genetic Pedigree (NSGC) plugin.
 *
 * Pure FHIR R4 Bundle consumer (zero codec coupling): parses Patient (proband), Group ("pedigree"
 * with parent/twin/adopted/consanguineous extensions), proband Conditions, proband Genetic Variant
 * Observations (LOINC 69548-6), FamilyMemberHistory relatives, Practitioner (genetic counselor),
 * and Organization (clinic).
 *
 * Renders a textbook NSGC inline SVG pedigree tree diagram (squares=male, circles=female,
 * diamonds=unknown, filled/split quadrants=affected, center dot=unaffected carrier, diagonal
 * slash=deceased, arrow=proband, brackets=adopted, twin V / MZ crossbar, double line=consanguinity),
 * condition color+shape legend, hereditary actionability alert, and structured relative/variant table.
 */
import { esc } from "../render.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

/* ---------- Pure FHIR Bundle scorer (zero codec internals) ---------- */

function bundleResources(bundle: any): any[] {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.entry)) return [];
  const out: any[] = [];
  for (const e of bundle.entry) {
    if (e?.resource && typeof e.resource === "object") out.push(e.resource);
  }
  return out;
}

function hasPedigreeExt(obj: any): boolean {
  const exts = Array.isArray(obj?.extension) ? obj.extension : [];
  return exts.some((x: any) => typeof x?.url === "string" && x.url.includes("StructureDefinition/pedigree-"));
}

/** Pure FHIR Bundle scorer for multi-generation family health history & genetic pedigrees. */
export function scoreGeneticPedigree(bundle: any): number {
  const resources = bundleResources(bundle);
  let fmhCount = 0;
  let hasPersonGroup = false;

  for (const r of resources) {
    const profiles: string[] = Array.isArray(r?.meta?.profile) ? r.meta.profile : [];
    if (profiles.some((p) => typeof p === "string" && p.includes("pedigree"))) return 100;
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

/* ---------- Helpers ---------- */

const numFmt = new Intl.NumberFormat("en-US");
const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII"];

// Colorblind-safe clinical condition palette (Okabe-Ito-derived high-contrast distinct hues)
const COND_COLORS = [
  "#0E6FB8", // Deep clinical blue
  "#D97706", // Ochre amber
  "#6E4FA2", // Royal purple
  "#0F766E", // Deep teal
  "#B91C1C", // Crimson
  "#475569", // Slate
];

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

function getExt(obj: any, suffix: string): any {
  const exts = Array.isArray(obj?.extension) ? obj.extension : [];
  return exts.find((x: any) => typeof x?.url === "string" && x.url.endsWith(`/${suffix}`));
}

function getExtInt(obj: any, suffix: string): number | null {
  const e = getExt(obj, suffix);
  return typeof e?.valueInteger === "number" && Number.isFinite(e.valueInteger) ? e.valueInteger : null;
}

function getExtBool(obj: any, suffix: string): boolean {
  const e = getExt(obj, suffix);
  return e?.valueBoolean === true;
}

function getExtStr(obj: any, suffix: string): string {
  const e = getExt(obj, suffix);
  return typeof e?.valueString === "string" ? e.valueString : typeof e?.valueDate === "string" ? e.valueDate : "";
}

function formatPersonName(r: any): string {
  if (typeof r?.name === "string") return r.name;
  const n = Array.isArray(r?.name) ? r.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
}

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${numFmt.format(n)} B`;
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

/* ---------- Domain Model & Parser ---------- */

interface PedCondition {
  key: string;
  label: string;
  snomedCode: string;
  onsetAge: number | null;
  contributedToDeath: boolean;
}

interface PedVariant {
  gene: string;
  hgnc: string;
  variant: string;
  status: string; // pathogenic | likely-pathogenic | vus | obligate-carrier | negative-tested | etc.
  tone: "path" | "vus" | "neg" | "carrier";
}

interface PedMember {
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

interface PedModel {
  recordedDate: string;
  indication: string;
  ancestryNotes: string;
  counselorName: string;
  clinicName: string;
  probandIdx: number;
  members: PedMember[];
  conditionCatalog: { key: string; label: string; color: string; count: number }[];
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
  if (r === "SON" || r === "SONC" || r === "DAU" || r === "DAUC" || r === "CHILD" || r === "NIECE" || r === "NEPHEW") return 1;
  if (r.includes("GRND")) return 2;
  return 0;
}

function parsePedigreeBundle(bundle: any): PedModel {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];
  const byUrl = new Map<string, any>();
  for (const e of entries) {
    if (e?.resource) {
      const url = String(e.fullUrl ?? (e.resource.id ? `${e.resource.resourceType}/${e.resource.id}` : ""));
      if (url) byUrl.set(url, e.resource);
    }
  }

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
      const label = String(r.code?.text || c0?.display || c0?.code || "Condition");
      const key = c0?.code ? `${c0.code}|${c0.display || label}` : label.toLowerCase();
      probandConds.push({
        key,
        label,
        snomedCode: c0?.code ?? "",
        onsetAge: typeof r.onsetAge?.value === "number" ? r.onsetAge.value : null,
        contributedToDeath: getExtBool(r, "pedigree-contributed-to-death"),
      });
    } else if (r.resourceType === "Observation" && codingsOf(r.code).some((c) => c.code === "69548-6")) {
      const comps = Array.isArray(r.component) ? r.component : [];
      let gene = "";
      let hgnc = "";
      let variant = "";
      let status = "";
      for (const comp of comps) {
        const cc = new Set(codingsOf(comp?.code).map((c) => c.code));
        if (cc.has("48018-6")) {
          const g0 = codingsOf(comp?.valueCodeableConcept)[0];
          gene = String(comp?.valueCodeableConcept?.text || g0?.display || g0?.code || "");
          hgnc = g0?.code ?? "";
        } else if (cc.has("53037-8")) {
          status = String(comp?.valueCodeableConcept?.text || codingsOf(comp?.valueCodeableConcept)[0]?.display || "");
        } else if (cc.has("81252-9")) {
          variant = String(comp?.valueCodeableConcept?.text || comp?.valueString || "");
        }
      }
      if (!status) {
        status = codingsOf(r.valueCodeableConcept).some((c) => c.code === "LA9634-2") ? "negative-tested" : "pathogenic";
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
    const idx = getExtInt(extSrc, "pedigree-member-index") ?? getExtInt(r, "pedigree-member-index") ?? fallbackIdx;
    const motherIdx = getExtInt(extSrc, "pedigree-mother-index") ?? getExtInt(r, "pedigree-mother-index");
    const fatherIdx = getExtInt(extSrc, "pedigree-father-index") ?? getExtInt(r, "pedigree-father-index");
    const adopted = getExtBool(extSrc, "pedigree-adopted") || getExtBool(r, "pedigree-adopted");
    const twinGroup = getExtInt(extSrc, "pedigree-twin-group") ?? getExtInt(r, "pedigree-twin-group");
    const monozygotic = getExtBool(extSrc, "pedigree-monozygotic") || getExtBool(r, "pedigree-monozygotic");
    const consang = getExtInt(extSrc, "pedigree-consanguineous-partner-index") ?? getExtInt(r, "pedigree-consanguineous-partner-index");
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
      const ageExt = getExt(r, "pedigree-age-years");
      if (typeof ageExt?.valueQuantity?.value === "number") ageYears = ageExt.valueQuantity.value;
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
      displayName = String(r.name || dispLbl || fullFromExt || codingsOf(r.relationship)[0]?.display || `Relative #${idx}`);
      const r0 = codingsOf(r.relationship)[0];
      relCode = r0?.code ?? "";
      relDisplay = r0?.display || r.relationship?.text || relCode || "Relative";
      const sx = codingsOf(r.sex)[0]?.code;
      if (sx === "male" || sx === "female" || sx === "other") sex = sx;
      if (r.bornString) birthYear = String(r.bornString).slice(0, 4);
      else if (r.bornDate) birthYear = String(r.bornDate).slice(0, 4);

      if (r.deceasedBoolean === false) {
        deceased = "living";
        if (typeof r.ageAge?.value === "number") ageYears = r.ageAge.value;
      } else if (r.deceasedAge && typeof r.deceasedAge.value === "number") {
        deceased = "deceased";
        ageYears = r.deceasedAge.value;
        deceasedYear = getExtStr(r, "pedigree-deceased-year");
      } else if (r.deceasedDate) {
        deceased = "deceased";
        deceasedYear = String(r.deceasedDate).slice(0, 4);
      } else if (r.deceasedBoolean === true) {
        deceased = "deceased";
        deceasedYear = getExtStr(r, "pedigree-deceased-year");
      } else if (typeof r.ageAge?.value === "number") {
        ageYears = r.ageAge.value;
      }

      for (const c of Array.isArray(r.condition) ? r.condition : []) {
        const c0 = codingsOf(c?.code)[0];
        const label = String(c?.code?.text || c0?.display || c0?.code || "Condition");
        const key = c0?.code ? `${c0.code}|${c0.display || label}` : label.toLowerCase();
        conditions.push({
          key,
          label,
          snomedCode: c0?.code ?? "",
          onsetAge: typeof c?.onsetAge?.value === "number" ? c.onsetAge.value : null,
          contributedToDeath: c?.contributedToDeath === true,
        });
      }

      // Structured genetic variant extensions on FamilyMemberHistory
      for (const ex of Array.isArray(r.extension) ? r.extension : []) {
        if (typeof ex?.url === "string" && ex.url.endsWith("/pedigree-genetic-variant") && Array.isArray(ex.extension)) {
          let gene = "", hgnc = "", variant = "", status = "";
          for (const sub of ex.extension) {
            if (sub?.url === "gene" && sub.valueString) gene = String(sub.valueString);
            else if (sub?.url === "hgnc" && sub.valueString) hgnc = String(sub.valueString);
            else if (sub?.url === "variant" && sub.valueString) variant = String(sub.valueString);
            else if (sub?.url === "status" && (sub.valueCode || sub.valueString)) status = String(sub.valueCode ?? sub.valueString);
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

    const shortBase = isPat ? (displayName.split(" ")[0] || "Proband") : shortLabel(displayName, 14);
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

  // Prefer Group.member[] ordering when present
  if (group && Array.isArray(group.member) && group.member.length > 0) {
    for (let i = 0; i < group.member.length; i++) {
      const gm = group.member[i];
      const ref = String(gm?.entity?.reference ?? "");
      const res = byUrl.get(ref);
      if (!res) continue;
      seenRefs.add(ref);
      memberList.push(buildMemberFromResource(res, ref, i, gm));
    }
  } else {
    if (patient) {
      seenRefs.add(patientRef);
      memberList.push(buildMemberFromResource(patient, patientRef, 0));
    }
    for (let i = 0; i < fmhEntries.length; i++) {
      const item = fmhEntries[i]!;
      if (seenRefs.has(item.ref)) continue;
      seenRefs.add(item.ref);
      memberList.push(buildMemberFromResource(item.res, item.ref, i + 1));
    }
  }

  // Catch any FMH not listed in Group.member
  for (const item of fmhEntries) {
    if (!seenRefs.has(item.ref)) {
      seenRefs.add(item.ref);
      memberList.push(buildMemberFromResource(item.res, item.ref, memberList.length));
    }
  }

  // Normalize condition catalog (group by SNOMED code when present so Breast Cancer subtypes share swatch!)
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
  const conditionCatalog = sortedConds.map(([key, info], i) => ({
    key,
    label: info.label,
    color: COND_COLORS[i % COND_COLORS.length]!,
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

interface Union {
  id: string;
  p1: number; // left / primary parent idx
  p2: number | null; // right partner idx (or null for single-parent descent)
  children: number[];
  consanguineous: boolean;
}

interface PedLayout {
  width: number;
  height: number;
  genCount: number;
  pos: Map<number, { x: number; y: number }>;
  unions: Union[];
  rowY: number[];
}

function computePedigreeLayout(model: PedModel): PedLayout {
  const byIdx = new Map<number, PedMember>();
  for (const m of model.members) byIdx.set(m.idx, m);

  // 1. Collect unions (co-parents, consanguineous pairs, childless proband partner)
  const unionMap = new Map<string, Union>();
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
      let p1: number, p2: number | null;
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

  // Consanguineous edges & childless partner edges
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
    if (isPartnerRole && (!partnerAdj.has(m.idx) || partnerAdj.get(m.idx)!.size === 0) && m.idx !== model.probandIdx && byIdx.has(model.probandIdx)) {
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
  // Fallback for any disconnected relatives (e.g. plain FHIR FMH without parent pointers)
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

  // 3. Classify maternal (-1) vs center (0) vs paternal (+1) lineage for clean left-to-right ordering
  const sideBias = new Map<number, number>();
  const proband = byIdx.get(startIdx);
  const markSide = (seed: number | null, block: number | null, val: number) => {
    if (seed == null || !byIdx.has(seed)) return;
    const q = [seed];
    const vis = new Set<number>([seed]);
    if (block != null) vis.add(block);
    // Do not cross proband's own sibship downward
    if (proband) vis.add(proband.idx);
    while (q.length > 0) {
      const cur = q.shift()!;
      if (!sideBias.has(cur)) sideBias.set(cur, val);
      const mem = byIdx.get(cur);
      if (!mem) continue;
      // Ancestors & siblings/cousins on that side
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

  // 4. Group nodes in each generation into horizontal atomic units (married couples stay strictly adjacent!)
  const NODE_W = 98;
  const COUPLE_GAP = 76;
  const ROW_H = 132;
  const PAD_L = 64;
  const PAD_R = 44;
  const PAD_T = 42;
  const PAD_B = 56;

  // Determine canonical left-to-right pair order inside each two-parent union
  const coupleOf = new Map<number, number[]>(); // memberIdx -> [leftIdx, rightIdx]
  const paired = new Set<number>();
  const twoParentUnions = [...unionMap.values()].filter((u) => u.p2 != null);
  // Prioritize unions with children first
  twoParentUnions.sort((a, b) => b.children.length - a.children.length);
  for (const u of twoParentUnions) {
    if (u.p2 == null) continue;
    if (paired.has(u.p1) || paired.has(u.p2)) continue;
    const m1 = byIdx.get(u.p1)!;
    const m2 = byIdx.get(u.p2)!;
    if (m1.generation !== m2.generation) continue;
    // Order inside couple: maternal side on left, paternal side on right; else male on left (NSGC convention) or proband on left
    const b1 = sideBias.get(u.p1) ?? 0;
    const b2 = sideBias.get(u.p2) ?? 0;
    let left = u.p1;
    let right = u.p2;
    if (b1 !== b2) {
      if (b1 > b2) { left = u.p2; right = u.p1; }
    } else if (m1.isProband) {
      left = u.p1; right = u.p2;
    } else if (m2.isProband) {
      left = u.p2; right = u.p1;
    } else if (m2.sex === "male" && m1.sex !== "male") {
      left = u.p2; right = u.p1;
    }
    u.p1 = left;
    u.p2 = right;
    const arr = [left, right];
    coupleOf.set(left, arr);
    coupleOf.set(right, arr);
    paired.add(left);
    paired.add(right);
  }

  // Build units per generation
  interface GenUnit {
    members: number[]; // length 1 or 2
    x: number; // left member x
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
      const grp = pair && pair.every((id) => !placed.has(id) && byIdx.get(id)?.generation === g) ? pair : [m.idx];
      for (const id of grp) placed.add(id);

      // Compute lineage bias & parent grouping
      const biases = grp.map((id) => sideBias.get(id) ?? 0);
      const bias = biases.reduce((a, b) => a + b, 0) / biases.length;
      const primary = grp.find((id) => {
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

  // Initial sort within each generation: by lineage bias, then parentKey (keep sibships & twins together), then idx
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
        const sameTwin = u.twinKey && u.twinKey === prev.twinKey;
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

  // Build parent/child lookup for barycenter passes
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

  // Helper: pack units toward target centers while preserving order and minimum non-overlapping spacing
  const relaxGeneration = (g: number, targets: Map<GenUnit, number>) => {
    const units = genUnits[g]!;
    if (units.length === 0) return;

    // Sort units by target X (preserving twin adjacency by averaging twin group targets)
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

    // Desired left-slot x for each unit
    const desired = units.map((u) => {
      const t = targets.get(u);
      const halfSpan = u.members.length === 2 ? COUPLE_GAP / 2 : 0;
      return t != null ? t - halfSpan : u.x;
    });

    // Forward pass: enforce minimum spacing
    const placedX = [...desired];
    for (let i = 1; i < units.length; i++) {
      const prev = units[i - 1]!;
      const cur = units[i]!;
      const prevRight = placedX[i - 1]! + (prev.members.length === 2 ? COUPLE_GAP : 0);
      const sameTwin = cur.twinKey && cur.twinKey === prev.twinKey;
      const minGap = sameTwin ? 76 : NODE_W;
      if (placedX[i]! < prevRight + minGap) {
        placedX[i] = prevRight + minGap;
      }
    }

    // Backward gentle centering pull (without violating spacing)
    for (let i = units.length - 2; i >= 0; i--) {
      const cur = units[i]!;
      const next = units[i + 1]!;
      const curSpan = cur.members.length === 2 ? COUPLE_GAP : 0;
      const sameTwin = next.twinKey && next.twinKey === cur.twinKey;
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

  // Run alternating bottom-up and top-down alignment passes
  for (let iter = 0; iter < 6; iter++) {
    // Bottom-up: center parents over their children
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

    // Top-down: center children under their parents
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

  // Normalize X coordinates so minimum X == PAD_L
  let minX = Infinity;
  let maxX = -Infinity;
  for (const x of xPos.values()) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }
  if (!Number.isFinite(minX)) { minX = 0; maxX = 200; }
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

  return {
    width,
    height,
    genCount,
    pos,
    unions: [...unionMap.values()],
    rowY,
  };
}

/* ---------- Inline SVG Pedigree Renderer ---------- */

function buildPedigreeSvg(model: PedModel): string {
  if (model.members.length === 0) return "";
  const layout = computePedigreeLayout(model);
  const byIdx = new Map<number, PedMember>();
  for (const m of model.members) byIdx.set(m.idx, m);
  const colorMap = new Map<string, string>();
  for (const c of model.conditionCatalog) colorMap.set(c.key, c.color);

  const R = 16;
  let defsSvg = "";
  let linesSvg = "";
  let nodesSvg = "";
  let genRailSvg = "";

  // Generation Roman numeral rail on left
  for (let g = 0; g < layout.genCount; g++) {
    const y = layout.rowY[g]!;
    const roman = ROMAN[g] ?? `${g + 1}`;
    genRailSvg += `<text x="16" y="${(y + 5).toFixed(1)}" font-size="13" font-weight="700" fill="#5B6675" font-family="var(--font-serif)">${roman}</text>`;
    genRailSvg += `<line x1="36" y1="${y.toFixed(1)}" x2="${layout.width - 16}" y2="${y.toFixed(1)}" stroke="#F1F5F9" stroke-width="1"/>`;
  }

  // Draw unions (marriage lines, descent stems, sibship bars, twin connectors)
  for (const u of layout.unions) {
    const p1 = layout.pos.get(u.p1);
    if (!p1) continue;
    const p2 = u.p2 != null ? layout.pos.get(u.p2) : null;

    let originX = p1.x;
    let originY = p1.y + R;

    if (p2) {
      const leftX = Math.min(p1.x, p2.x);
      const rightX = Math.max(p1.x, p2.x);
      const my = p1.y;
      if (u.consanguineous) {
        linesSvg += `<line x1="${(leftX + R).toFixed(1)}" y1="${(my - 2.5).toFixed(1)}" x2="${(rightX - R).toFixed(1)}" y2="${(my - 2.5).toFixed(1)}" stroke="#1F2933" stroke-width="1.6"/>`;
        linesSvg += `<line x1="${(leftX + R).toFixed(1)}" y1="${(my + 2.5).toFixed(1)}" x2="${(rightX - R).toFixed(1)}" y2="${(my + 2.5).toFixed(1)}" stroke="#1F2933" stroke-width="1.6"/>`;
      } else {
        linesSvg += `<line x1="${(leftX + R).toFixed(1)}" y1="${my.toFixed(1)}" x2="${(rightX - R).toFixed(1)}" y2="${my.toFixed(1)}" stroke="#1F2933" stroke-width="1.8"/>`;
      }
      originX = (leftX + rightX) / 2;
      originY = my;
    }

    const kids = u.children
      .map((id) => ({ m: byIdx.get(id)!, p: layout.pos.get(id)! }))
      .filter((k) => k.m && k.p)
      .sort((a, b) => a.p.x - b.p.x);

    if (kids.length === 0) continue;

    // Sibship bar sits cleanly above the children's row
    const minChildY = Math.min(...kids.map((k) => k.p.y));
    const sibY = minChildY - 40;

    // Group twins inside this sibship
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

    // Attachment X points along sibship bar (for twins, apex is midpoint of twins!)
    const attachXs: number[] = [];
    for (const k of singles) attachXs.push(k.p.x);
    for (const grp of twinGroups.values()) {
      if (grp.length >= 2) {
        const ax = (grp[0]!.p.x + grp[grp.length - 1]!.p.x) / 2;
        attachXs.push(ax);
      } else {
        attachXs.push(grp[0]!.p.x);
      }
    }

    // Descent vertical stem from marriage midpoint (or single parent bottom) to sibship bar
    linesSvg += `<line x1="${originX.toFixed(1)}" y1="${originY.toFixed(1)}" x2="${originX.toFixed(1)}" y2="${sibY.toFixed(1)}" stroke="#1F2933" stroke-width="1.6"/>`;

    // Horizontal sibship bar spanning originX and all child attachment points
    const barMinX = Math.min(originX, ...attachXs);
    const barMaxX = Math.max(originX, ...attachXs);
    if (barMaxX - barMinX > 0.5) {
      linesSvg += `<line x1="${barMinX.toFixed(1)}" y1="${sibY.toFixed(1)}" x2="${barMaxX.toFixed(1)}" y2="${sibY.toFixed(1)}" stroke="#1F2933" stroke-width="1.6"/>`;
    }

    // Single-child vertical drops
    for (const k of singles) {
      const dash = k.m.adopted ? ` stroke-dasharray="4 3"` : "";
      linesSvg += `<line x1="${k.p.x.toFixed(1)}" y1="${sibY.toFixed(1)}" x2="${k.p.x.toFixed(1)}" y2="${(k.p.y - R).toFixed(1)}" stroke="#1F2933" stroke-width="1.6"${dash}/>`;
    }

    // Twin V-branches (+ horizontal MZ crossbar if monozygotic)
    for (const grp of twinGroups.values()) {
      if (grp.length < 2) {
        const k = grp[0]!;
        linesSvg += `<line x1="${k.p.x.toFixed(1)}" y1="${sibY.toFixed(1)}" x2="${k.p.x.toFixed(1)}" y2="${(k.p.y - R).toFixed(1)}" stroke="#1F2933" stroke-width="1.6"/>`;
        continue;
      }
      const leftKid = grp[0]!;
      const rightKid = grp[grp.length - 1]!;
      const apexX = (leftKid.p.x + rightKid.p.x) / 2;
      const topY = sibY;
      const botY = leftKid.p.y - R;
      for (const k of grp) {
        linesSvg += `<line x1="${apexX.toFixed(1)}" y1="${topY.toFixed(1)}" x2="${k.p.x.toFixed(1)}" y2="${(k.p.y - R).toFixed(1)}" stroke="#1F2933" stroke-width="1.6"/>`;
      }
      if (grp.some((k) => k.m.monozygotic)) {
        const t = 0.55;
        const mx1 = apexX + (leftKid.p.x - apexX) * t;
        const mx2 = apexX + (rightKid.p.x - apexX) * t;
        const my = topY + (botY - topY) * t;
        linesSvg += `<line x1="${mx1.toFixed(1)}" y1="${my.toFixed(1)}" x2="${mx2.toFixed(1)}" y2="${my.toFixed(1)}" stroke="#1F2933" stroke-width="1.8"/>`;
      }
    }
  }

  // Draw individual NSGC symbols & labels
  for (const m of model.members) {
    const pt = layout.pos.get(m.idx);
    if (!pt) continue;
    const { x, y } = pt;
    const clipId = `ped-clip-${m.idx}`;

    // Shape element string for both clipPath and outer stroke
    const shapeGeom =
      m.sex === "male"
        ? `<rect x="${(x - R).toFixed(1)}" y="${(y - R).toFixed(1)}" width="${2 * R}" height="${2 * R}"/>`
        : m.sex === "female"
          ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${R}"/>`
          : `<polygon points="${x.toFixed(1)},${(y - R - 2).toFixed(1)} ${(x + R + 2).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + R + 2).toFixed(1)} ${(x - R - 2).toFixed(1)},${y.toFixed(1)}"/>`;

    // Deduplicated condition fills for this person
    const condColors: string[] = [];
    for (const c of m.conditions) {
      const col = colorMap.get(c.key) ?? COND_COLORS[0]!;
      if (!condColors.includes(col)) condColors.push(col);
    }

    let fillSvg = "";
    if (condColors.length === 0) {
      fillSvg = `<g fill="#FFFFFF">${shapeGeom}</g>`;
    } else if (condColors.length === 1) {
      fillSvg = `<g fill="${condColors[0]}">${shapeGeom}</g>`;
    } else {
      defsSvg += `<clipPath id="${clipId}">${shapeGeom}</clipPath>`;
      if (condColors.length === 2) {
        fillSvg = `<g clip-path="url(#${clipId})">
          <rect x="${(x - R - 3).toFixed(1)}" y="${(y - R - 3).toFixed(1)}" width="${R + 3}" height="${2 * R + 6}" fill="${condColors[0]}"/>
          <rect x="${x.toFixed(1)}" y="${(y - R - 3).toFixed(1)}" width="${R + 3}" height="${2 * R + 6}" fill="${condColors[1]}"/>
          <line x1="${x.toFixed(1)}" y1="${(y - R - 3).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(y + R + 3).toFixed(1)}" stroke="#FFFFFF" stroke-width="1.4"/>
        </g>`;
      } else {
        const c0 = condColors[0]!;
        const c1 = condColors[1]!;
        const c2 = condColors[2]!;
        const c3 = condColors[3] ?? "#FFFFFF";
        fillSvg = `<g clip-path="url(#${clipId})">
          <rect x="${(x - R - 3).toFixed(1)}" y="${(y - R - 3).toFixed(1)}" width="${R + 3}" height="${R + 3}" fill="${c0}"/>
          <rect x="${x.toFixed(1)}" y="${(y - R - 3).toFixed(1)}" width="${R + 3}" height="${R + 3}" fill="${c1}"/>
          <rect x="${(x - R - 3).toFixed(1)}" y="${y.toFixed(1)}" width="${R + 3}" height="${R + 3}" fill="${c2}"/>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${R + 3}" height="${R + 3}" fill="${c3}"/>
          <line x1="${x.toFixed(1)}" y1="${(y - R - 3).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(y + R + 3).toFixed(1)}" stroke="#FFFFFF" stroke-width="1.2"/>
          <line x1="${(x - R - 3).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + R + 3).toFixed(1)}" y2="${y.toFixed(1)}" stroke="#FFFFFF" stroke-width="1.2"/>
        </g>`;
      }
    }

    // Unaffected carrier central dot (NSGC convention)
    const isUnaffectedCarrier =
      condColors.length === 0 && m.variants.some((v) => v.tone === "path" || v.tone === "carrier");
    const carrierDot = isUnaffectedCarrier
      ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="#1F2933"/>`
      : "";

    // Outer symbol border
    const borderSvg = `<g fill="none" stroke="#1F2933" stroke-width="${m.isProband ? "2.4" : "1.8"}">${shapeGeom}</g>`;

    // Deceased slash
    const slashSvg =
      m.deceased === "deceased"
        ? `<line x1="${(x - R - 5).toFixed(1)}" y1="${(y + R + 5).toFixed(1)}" x2="${(x + R + 5).toFixed(1)}" y2="${(y - R - 5).toFixed(1)}" stroke="#1F2933" stroke-width="2"/>`
        : "";

    // Adopted brackets [  ]
    const adoptSvg = m.adopted
      ? `<path d="M${(x - R - 3).toFixed(1)},${(y - R - 2).toFixed(1)} h-4 v${2 * R + 4} h4 M${(x + R + 3).toFixed(1)},${(y - R - 2).toFixed(1)} h4 v${2 * R + 4} h-4" fill="none" stroke="#1F2933" stroke-width="1.6"/>`
      : "";

    // Proband upward-right arrow
    const probandSvg = m.isProband
      ? `<line x1="${(x - R - 18).toFixed(1)}" y1="${(y + R + 16).toFixed(1)}" x2="${(x - R - 3).toFixed(1)}" y2="${(y + R + 2).toFixed(1)}" stroke="#094D80" stroke-width="2.2"/>
         <polygon points="${(x - R - 2).toFixed(1)},${(y + R + 1).toFixed(1)} ${(x - R - 10).toFixed(1)},${(y + R + 2).toFixed(1)} ${(x - R - 4).toFixed(1)},${(y + R + 9).toFixed(1)}" fill="#094D80"/>
         <text x="${(x - R - 23).toFixed(1)}" y="${(y + R + 21).toFixed(1)}" font-size="10" font-weight="800" fill="#094D80" font-family="var(--font-sans)">P</text>`
      : "";

    // Text annotations below symbol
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

    const primaryVar = m.variants[0];
    let varLine = "";
    if (primaryVar) {
      const sym = primaryVar.tone === "neg" ? "−" : primaryVar.tone === "vus" ? "VUS" : "+";
      const vColor = primaryVar.tone === "path" || primaryVar.tone === "carrier" ? "#8A1710" : primaryVar.tone === "vus" ? "#6E4900" : "#4B5563";
      varLine = `<text x="${x.toFixed(1)}" y="${(y + R + 38).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${vColor}" font-family="var(--font-mono)">${esc(`${primaryVar.gene} ${sym}`)}</text>`;
    }

    const tooltip = `${m.displayName} (${m.relationshipDisplay}, ${m.sex})${vitalStr ? `, ${vitalStr}` : ""}${m.conditions.length ? ` — ${m.conditions.map((c) => c.label + (c.onsetAge != null ? ` @${c.onsetAge}y` : "")).join(", ")}` : ""}`;

    nodesSvg += `<g>
  <title>${esc(tooltip)}</title>
  ${fillSvg}
  ${carrierDot}
  ${borderSvg}
  ${adoptSvg}
  ${slashSvg}
  ${probandSvg}
  <text x="${x.toFixed(1)}" y="${(y + R + 14).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="${m.isProband ? "800" : "600"}" fill="#1F2933" font-family="var(--font-sans)">${esc(m.shortName)}</text>
  ${vitalStr ? `<text x="${x.toFixed(1)}" y="${(y + R + 26).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="#4B5563" font-family="var(--font-mono)">${esc(vitalStr)}</text>` : ""}
  ${varLine}
</g>`;
  }

  const affectedCnt = model.members.filter((m) => m.conditions.length > 0).length;
  const aria = `NSGC genetic pedigree diagram spanning ${layout.genCount} generations and ${model.members.length} family members (${affectedCnt} affected).`;

  return `<div class="ped-diagram">
  <div class="ped-scroll-hint">Swipe horizontally to inspect full pedigree diagram →</div>
  <div class="ped-scroll" tabindex="0" aria-label="Scrollable pedigree diagram">
    <svg viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" role="img" aria-label="${esc(aria)}">
      <defs>${defsSvg}</defs>
      <rect x="0" y="0" width="${layout.width}" height="${layout.height}" fill="#FFFFFF"/>
      ${genRailSvg}
      ${linesSvg}
      ${nodesSvg}
    </svg>
  </div>
</div>`;
}

/* ---------- Scoped Styles (.ped-*) ---------- */

const STYLE = `<style>
.ped-ident { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2); }
.ped-ident strong { color: var(--fg-1); }
.ped-alert { margin: var(--space-3) 0; padding: var(--space-3) var(--space-4); border: 1.5px solid #B42318; border-left: 6px double #B42318; border-radius: var(--radius-md); background: #FEF2F2; color: var(--fg-1); font-size: var(--fs-sm); }
.ped-alert strong { color: #8A1710; display: block; margin-bottom: 2px; }
.ped-diagram { margin: var(--space-4) 0; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); overflow: hidden; }
.ped-scroll-hint { display: none; padding: 6px 12px; font-size: var(--fs-xs); font-weight: 600; color: var(--brand-ink); background: var(--info-wash); border-bottom: 1px solid var(--border); }
@media (max-width: 44rem) { .ped-scroll-hint { display: block; } }
.ped-scroll { overflow-x: auto; max-width: 100%; padding: var(--space-3); background: #FFFFFF; }
.ped-scroll svg { display: block; min-width: 100%; height: auto; }
.ped-legend-box { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0 var(--space-4); padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-alt); }
.ped-legend-group h3 { margin: 0 0 var(--space-2); font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); }
.ped-legend-list { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--fs-xs); color: var(--fg-1); }
.ped-lg-item { display: inline-flex; align-items: center; gap: 6px; }
.ped-swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; border: 1.5px solid #1F2933; flex: none; }
.ped-sym { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; flex: none; }
.ped-pill { display: inline-flex; align-items: center; gap: 3px; padding: 1px 8px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 700; border: 1px solid var(--border-strong); background: var(--surface-alt); color: var(--fg-2); white-space: nowrap; }
.ped-pill-path { background: #FDECEB; border-color: #B42318; color: #8A1710; }
.ped-pill-vus { background: #FFF7E0; border-color: #B47B00; color: #6E4900; }
.ped-pill-neg { background: #E6F6EC; border-color: #2A7B4F; color: #165232; }
.ped-pill-proband { background: var(--brand-wash); border-color: var(--brand); color: var(--brand-ink); }
.ped-cond-line { display: flex; align-items: baseline; gap: 6px; margin-bottom: 2px; }
.ped-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; border: 1px solid #1F2933; flex: none; }
</style>`;

/* ---------- Main Renderer ---------- */

export const renderGeneticPedigree: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parsePedigreeBundle(ctx.bundle);
  const proband = m.members.find((x) => x.isProband) ?? m.members[0];
  const probandName = proband?.displayName || "";
  const title = probandName ? `Genetic Pedigree — ${probandName}` : "Family Health History & Genetic Pedigree";

  // Pre-compute layout once to get exact generation count (or compute inside buildPedigreeSvg)
  const svgHtml = buildPedigreeSvg(m);
  const genCount = m.members.length > 0 ? Math.max(...m.members.map((x) => x.generation)) + 1 : 0;
  const affectedCount = m.members.filter((x) => x.conditions.length > 0).length;
  const deceasedCount = m.members.filter((x) => x.deceased === "deceased").length;

  // Summarize pathogenic / likely-pathogenic / obligate-carrier variants
  const pathVars: { member: string; gene: string; variant: string; status: string }[] = [];
  const allTestedCount = m.members.filter((x) => x.variants.length > 0).length;
  for (const mem of m.members) {
    for (const v of mem.variants) {
      if (v.tone === "path" || v.tone === "carrier") {
        pathVars.push({ member: mem.displayName, gene: v.gene, variant: v.variant, status: v.status });
      }
    }
  }
  const uniquePathGenes = [...new Set(pathVars.map((v) => `${v.gene}${v.variant ? ` ${v.variant}` : ""}`))];

  // Header tags
  const tags: string[] = [
    `<span class="tag">Genetic Pedigree (NSGC)</span>`,
    `<span class="tag">${genCount} generation${genCount === 1 ? "" : "s"} · ${m.members.length} members</span>`,
  ];
  if (uniquePathGenes.length > 0) {
    tags.push(`<span class="ped-pill ped-pill-path">⚠ ${esc(uniquePathGenes[0]!)}</span>`);
  }

  // Identity strip
  const identParts: string[] = [];
  if (probandName) identParts.push(`<span><strong>Proband:</strong> ${esc(probandName)}</span>`);
  if (proband?.sex && proband.sex !== "unknown") identParts.push(`<span><strong>Sex:</strong> ${esc(proband.sex)}</span>`);
  if (proband?.ageYears != null) identParts.push(`<span><strong>Age:</strong> ${proband.ageYears} yr</span>`);
  if (m.recordedDate) identParts.push(`<span><strong>Recorded:</strong> <span class="mono">${esc(m.recordedDate)}</span></span>`);
  if (m.counselorName) identParts.push(`<span><strong>Counselor:</strong> ${esc(m.counselorName)}</span>`);
  if (m.clinicName) identParts.push(`<span><strong>Clinic:</strong> ${esc(m.clinicName)}</span>`);

  const headerHtml = `<header class="top">
<p class="codec-head-tags">${tags.join("")}</p>
<h1 tabindex="-1">${esc(title)}</h1>
<div class="ped-ident">${identParts.join("")}</div>
${m.indication ? `<p class="note" style="margin-bottom:4px;"><strong>Indication:</strong> ${esc(m.indication)}</p>` : ""}
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // Hereditary actionability safety alert
  const alertHtml =
    pathVars.length > 0
      ? `<div class="ped-alert" role="alert">
<strong>⚠ HEREDITARY PATHOGENIC VARIANT IDENTIFIED — ${esc(uniquePathGenes.join(", "))}</strong>
<span>Detected in ${pathVars.length} family member${pathVars.length === 1 ? "" : "s"} (${esc(pathVars.map((x) => `${x.member} [${x.status}]`).slice(0, 5).join("; "))}${pathVars.length > 5 ? "…" : ""}). Evaluate cascade genetic testing and enhanced surveillance for at-risk relatives.</span>
</div>`
      : "";

  // KPI strip
  const kpiHtml = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Family Members</span>
  <span class="v">${m.members.length}</span>
  <span class="d">${genCount} generation${genCount === 1 ? "" : "s"} · ${deceasedCount} deceased</span>
</div>
<div class="kpi-tile">
  <span class="k">Affected Relatives</span>
  <span class="v">${affectedCount}</span>
  <span class="d">${m.conditionCatalog.length} distinct condition${m.conditionCatalog.length === 1 ? "" : "s"}</span>
</div>
<div class="kpi-tile">
  <span class="k">Genetic Testing</span>
  <span class="v">${allTestedCount} <small style="font-size:0.65em;font-weight:500;">tested</small></span>
  <span class="d">${pathVars.length > 0 ? `${pathVars.length} positive / carrier` : "No pathogenic variant recorded"}</span>
</div>
${ctx.cardBytes != null ? `<div class="kpi-tile"><span class="k">QR card size</span><span class="v">${esc(fmtBytesShort(ctx.cardBytes))}</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L` : "Compact card"}</span></div>` : ""}
</div>`;

  // Condition color + NSGC symbol legend
  const condLegendItems =
    m.conditionCatalog.length > 0
      ? m.conditionCatalog
          .map(
            (c) =>
              `<span class="ped-lg-item"><i class="ped-swatch" style="background:${c.color};"></i>${esc(c.label)} (${c.count})</span>`,
          )
          .join("")
      : `<span class="note">No affected conditions recorded</span>`;

  const legendHtml = `<div class="ped-legend-box">
  <div class="ped-legend-group">
    <h3>Condition Shading (Solid or Multi-Quadrant Split)</h3>
    <div class="ped-legend-list">${condLegendItems}</div>
  </div>
  <div class="ped-legend-group">
    <h3>NSGC Pedigree Symbols</h3>
    <div class="ped-legend-list">
      <span class="ped-lg-item"><svg class="ped-sym" viewBox="0 0 18 18" aria-hidden="true"><rect x="2" y="2" width="14" height="14" fill="#fff" stroke="#1F2933" stroke-width="1.8"/></svg>Male</span>
      <span class="ped-lg-item"><svg class="ped-sym" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7" fill="#fff" stroke="#1F2933" stroke-width="1.8"/></svg>Female</span>
      <span class="ped-lg-item"><svg class="ped-sym" viewBox="0 0 18 18" aria-hidden="true"><polygon points="9,1 17,9 9,17 1,9" fill="#fff" stroke="#1F2933" stroke-width="1.8"/></svg>Unknown</span>
      <span class="ped-lg-item"><svg class="ped-sym" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7" fill="#fff" stroke="#1F2933" stroke-width="1.8"/><circle cx="9" cy="9" r="2.8" fill="#1F2933"/></svg>Carrier</span>
      <span class="ped-lg-item"><svg class="ped-sym" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6" fill="#fff" stroke="#1F2933" stroke-width="1.6"/><line x1="2" y1="16" x2="16" y2="2" stroke="#1F2933" stroke-width="1.8"/></svg>Deceased</span>
      <span class="ped-lg-item"><strong style="color:#094D80;">↗ P</strong> Proband</span>
      <span class="ped-lg-item"><strong>[ ]</strong> Adopted</span>
      <span class="ped-lg-item"><strong>⋀ / Å</strong> DZ / MZ Twins</span>
    </div>
  </div>
</div>`;

  // Structured Family Member & Pathogenic Variant Table (.tablewrap.stacks)
  const colorMap = new Map<string, string>();
  for (const c of m.conditionCatalog) colorMap.set(c.key, c.color);

  const memberRows = [...m.members]
    .sort((a, b) => (a.generation !== b.generation ? a.generation - b.generation : a.idx - b.idx))
    .map((mem) => {
      const genRoman = ROMAN[mem.generation] ?? `${mem.generation + 1}`;
      const vitalParts: string[] = [];
      if (mem.deceased === "deceased") {
        vitalParts.push(`Deceased${mem.ageYears != null ? ` (${mem.ageYears} yr)` : ""}${mem.deceasedYear ? ` · ${mem.deceasedYear}` : ""}`);
      } else if (mem.deceased === "living") {
        vitalParts.push(`Living${mem.ageYears != null ? ` (${mem.ageYears} yr)` : ""}`);
      } else {
        vitalParts.push(mem.ageYears != null ? `${mem.ageYears} yr` : "Not recorded");
      }
      if (mem.birthYear) vitalParts.push(`b. ${mem.birthYear}`);

      const condHtml =
        mem.conditions.length > 0
          ? mem.conditions
              .map((c) => {
                const col = colorMap.get(c.key) ?? COND_COLORS[0]!;
                return `<div class="ped-cond-line"><i class="ped-dot" style="background:${col};"></i><span>${esc(c.label)}${c.onsetAge != null ? ` <span class="mono">(${c.onsetAge}y)</span>` : ""}${c.contributedToDeath ? ` <strong title="Contributed to death">†</strong>` : ""}</span></div>`;
              })
              .join("")
          : `<span class="note">Unaffected / none recorded</span>`;

      const varHtml =
        mem.variants.length > 0
          ? mem.variants
              .map((v) => {
                const cls =
                  v.tone === "path" || v.tone === "carrier"
                    ? "ped-pill ped-pill-path"
                    : v.tone === "vus"
                      ? "ped-pill ped-pill-vus"
                      : "ped-pill ped-pill-neg";
                return `<div><span class="${cls}">${esc(v.gene)}${v.variant ? ` ${esc(v.variant)}` : ""} · ${esc(v.status)}</span>${v.hgnc ? ` <span class="mono note">${esc(v.hgnc)}</span>` : ""}</div>`;
              })
              .join("")
          : `<span class="note">—</span>`;

      const flags: string[] = [];
      if (mem.isProband) flags.push(`<span class="ped-pill ped-pill-proband">Proband</span>`);
      if (mem.twinGroup != null) flags.push(`<span class="ped-pill">${mem.monozygotic ? "MZ Twin" : "DZ Twin"}</span>`);
      if (mem.adopted) flags.push(`<span class="ped-pill">Adopted</span>`);
      if (mem.consanguineousPartnerIdx != null) flags.push(`<span class="ped-pill ped-pill-vus">Consanguineous</span>`);

      return `<tr>
  <th scope="row">${esc(mem.displayName)}${mem.memberId ? ` <span class="mono note">(${esc(mem.memberId)})</span>` : ""}</th>
  <td data-label="Gen &amp; Relation"><span class="mono">Gen ${esc(genRoman)}</span> · ${esc(mem.relationshipDisplay)}</td>
  <td data-label="Sex &amp; Vital">${esc(mem.sex)} · ${esc(vitalParts.join(" · "))}</td>
  <td data-label="Conditions">${condHtml}</td>
  <td data-label="Genetic Variants">${varHtml}</td>
  <td data-label="Flags">${flags.length > 0 ? flags.join(" ") : "—"}</td>
</tr>`;
    })
    .join("\n");

  const tableHtml = `<section id="ped-members">
<h2>Family Members &amp; Genetic Variants (${m.members.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr>
  <th>Member</th>
  <th>Gen &amp; Relation</th>
  <th>Sex &amp; Vital</th>
  <th>Conditions (Onset)</th>
  <th>Genetic Variants</th>
  <th>Flags</th>
</tr></thead>
<tbody>${memberRows || `<tr><th scope="row">Not recorded</th><td data-label="Gen &amp; Relation" colspan="5">No pedigree members recorded in Bundle</td></tr>`}</tbody>
</table></div>
<p class="note">† indicates condition recorded as contributing to death.</p>
</section>`;

  // Counseling context & provenance
  const facts: string[] = [];
  if (m.indication) facts.push(`<div><dt>Clinical Indication</dt><dd>${esc(m.indication)}</dd></div>`);
  if (m.ancestryNotes) facts.push(`<div><dt>Ancestry &amp; Background</dt><dd>${esc(m.ancestryNotes)}</dd></div>`);
  if (m.counselorName) facts.push(`<div><dt>Genetic Counselor</dt><dd>${esc(m.counselorName)}</dd></div>`);
  if (m.clinicName) facts.push(`<div><dt>Genetics Clinic</dt><dd>${esc(m.clinicName)}</dd></div>`);
  if (m.recordedDate) facts.push(`<div><dt>Recorded Date</dt><dd class="mono">${esc(m.recordedDate)}</dd></div>`);
  const factsHtml =
    facts.length > 0
      ? `<section id="ped-context"><h2>Genetic Counseling Context</h2><dl class="facts">${facts.join("")}</dl></section>`
      : "";

  return {
    html: `${STYLE}\n${headerHtml}\n${alertHtml}\n${kpiHtml}\n<section id="ped-tree"><h2>NSGC Family Pedigree Diagram</h2>${svgHtml}${legendHtml}</section>\n${tableHtml}\n${factsHtml}`,
    hasDayPanel: false,
    shareCaption: {
      caption: `${title} (${genCount} gen, ${m.members.length} members)`,
      filename: "genetic-pedigree-qr.png",
    },
    downloadName: "genetic-pedigree.fhir.json",
  };
};

export const geneticPedigreePlugin: ViewerPlugin = {
  id: "genetic-pedigree",
  label: "Genetic Pedigree",
  canRender: scoreGeneticPedigree,
  render: renderGeneticPedigree,
};
