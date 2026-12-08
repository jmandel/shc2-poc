/**
 * web/core/viewer/fhir-inspect/templates/clinical.ts — Problem-list style resources:
 * Condition, AllergyIntolerance, FamilyMemberHistory, Flag, DetectedIssue, BodyStructure, Goal.
 *
 * R4 + R5 element names only. Shared table, choice[x], status, note and extension helpers live
 * in `../template-kit.ts`. ZERO React, ZERO DOM, ZERO HTML strings.
 */
import {
  ccText, dateOf, dateText, extensionLabel, humanizeKey, isObj, quantityText, rangeText, statusTone, statusVM,
} from "../datatypes.ts";
import {
  arr, choiceFacts, choiceOf, codeableRefFact, codeGroup, col, extFacts, joinText, notesFact, push,
  statusFact, summary, tableSection, textFact, type Col,
} from "../template-kit.ts";
import type { Fact, ResourceTemplate, SectionVM, StatusVM, Tone } from "../types.ts";

/* --- Clinical-slice helpers --- */

/** Short text for any choice[x] value (summary headlines/subtitles). */
function choiceText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return /^\d{4}(-\d{2})?/.test(v) ? dateText(v) : v;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (!isObj(v)) return "";
  if (v.start || v.end) return dateOf(v)?.text ?? "";
  if (v.low || v.high) return rangeText(v);
  if (v.value != null || v.comparator) return quantityText(v);
  if (v.numerator || v.denominator) return `${quantityText(v.numerator)} / ${quantityText(v.denominator)}`;
  return ccText(v);
}

function firstDate(r: any, prefixes: readonly string[]): { text: string; iso: string } | undefined {
  for (const p of prefixes) {
    const d = dateOf(choiceOf(r, p) ?? r[p]);
    if (d) return d;
  }
  return undefined;
}

/** Clinical status, demoted by a verification status that is refuted / entered-in-error / tentative. */
function clinicalStatusVM(clinical: unknown, verification: unknown): StatusVM | undefined {
  const clin = statusVM(clinical);
  const ver = statusVM(verification);
  if (!ver) return clin;
  if (!clin || ver.tone === "alert") return ver;
  if (ver.tone === "warn") return { text: `${clin.text} · ${ver.text}`, tone: "warn" };
  return clin;
}

/** SNOMED condition-severity value set codes + reaction-event-severity / issue-severity codes. */
function severityTone(v: unknown): Tone | undefined {
  const codes = new Set<string>();
  if (typeof v === "string") codes.add(v.toLowerCase());
  else if (isObj(v)) {
    for (const c of arr(v.coding)) if (isObj(c) && typeof c.code === "string") codes.add(c.code);
    const t = ccText(v).toLowerCase();
    if (t) codes.add(t);
  }
  if (codes.has("severe") || codes.has("24484000") || codes.has("high")) return "alert";
  if (codes.has("moderate") || codes.has("6736007")) return "warn";
  return undefined;
}

const criticalityTone = (v: unknown): Tone | undefined =>
  v === "high" ? "alert" : v === "unable-to-assess" ? "warn" : undefined;

const PARTICIPANT_COLS: readonly Col[] = [col("Function", "function"), col("Actor", "actor")];

const SEVERITY_COL: Col = {
  label: "Severity",
  keys: ["severity"],
  cell: (v) => (typeof v === "string" && v ? { kind: "pill", text: v, tone: severityTone(v) ?? "neutral", raw: v } : null),
};

/* --- Condition --- */

const conditionTemplate: ResourceTemplate = {
  id: "condition",
  types: ["Condition"],
  summarize(ctx) {
    const r = ctx.resource;
    const onset = choiceOf(r, "onset");
    const abatement = choiceOf(r, "abatement");
    return summary({
      title: ccText(r.code) || ccText(r.bodySite) || ccText(r.category) || "Condition (no code)",
      subtitle: joinText(ccText(r.category), ccText(r.bodySite)),
      status: clinicalStatusVM(r.clinicalStatus, r.verificationStatus),
      date: firstDate(r, ["onset", "recordedDate", "abatement"]),
      headline: joinText(
        ccText(r.severity),
        ccText(arr(r.stage)[0]?.summary),
        onset != null && !dateOf(onset) ? `onset ${choiceText(onset)}` : "",
        abatement != null ? `abated ${choiceText(abatement)}` : "",
      ),
      group: codeGroup(r.code),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const facts = push<Fact>(
      [],
      ctx.fact("Condition", "code"),
      statusFact(ctx, "Clinical status", "clinicalStatus"),
      statusFact(ctx, "Verification", "verificationStatus"),
      ctx.fact("Category", "category"),
      ctx.fact("Severity", "severity", severityTone(r.severity)),
      ctx.fact("Body site", "bodySite"),
      ...extFacts(ctx, "Histology / morphology", "mcode-histology-morphology-behavior"),
      ...choiceFacts(ctx, "Onset", "onset"),
      ...choiceFacts(ctx, "Abatement", "abatement"),
      ...extFacts(ctx, "Asserted", "condition-assertedDate"),
      ...ctx.facts([
        ["Recorded", "recordedDate"],
        ["Recorder", "recorder"],
        ["Asserter", "asserter"],
        ["Subject", "subject"],
        ["Encounter", "encounter"],
      ]),
      ...extFacts(ctx, "Related", "condition-related"),
      notesFact(ctx),
    );
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "stage", "Stage", [col("Summary", "summary"), col("Type", "type"), col("Assessment", "assessment")]),
      tableSection(ctx, "evidence", "Evidence", [
        col("Code", "code"), col("Concept", "concept"), col("Detail", "detail"), col("Reference", "reference"),
      ]),
      tableSection(ctx, "participant", "Participants", PARTICIPANT_COLS),
    );
    return { facts, sections };
  },
};

/* --- AllergyIntolerance --- */

const allergyTemplate: ResourceTemplate = {
  id: "allergy-intolerance",
  types: ["AllergyIntolerance"],
  summarize(ctx) {
    const r = ctx.resource;
    const reactions = arr(r.reaction);
    const manifestations = new Set<string>();
    for (const rx of reactions) {
      for (const m of arr(rx?.manifestation)) {
        const t = ccText(m);
        if (t) manifestations.add(t);
      }
    }
    return summary({
      title: ccText(r.code) || ccText(reactions[0]?.substance) || "Allergy / intolerance (no code)",
      subtitle: joinText(ccText(r.type), arr(r.category).map(ccText).filter(Boolean).join(", ")),
      status: clinicalStatusVM(r.clinicalStatus, r.verificationStatus),
      date: firstDate(r, ["onset", "recordedDate", "lastOccurrence"]),
      headline: joinText(
        typeof r.criticality === "string" ? `${r.criticality} criticality` : "",
        [...manifestations].join(", "),
      ),
      group: codeGroup(r.code),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const facts = push<Fact>(
      [],
      ctx.fact("Substance", "code"),
      statusFact(ctx, "Clinical status", "clinicalStatus"),
      statusFact(ctx, "Verification", "verificationStatus"),
      ctx.fact("Criticality", "criticality", criticalityTone(r.criticality)),
      ctx.fact("Type", "type"),
      ctx.fact("Category", "category"),
      ...choiceFacts(ctx, "Onset", "onset"),
      ...ctx.facts([
        ["Last occurrence", "lastOccurrence"],
        ["Recorded", "recordedDate"],
        ["Recorder", "recorder"],
        ["Asserter", "asserter"],
        ["Patient", "patient"],
        ["Encounter", "encounter"],
      ]),
      notesFact(ctx),
    );
    const reactionCols = [
      col("Substance", "substance"), col("Manifestation", "manifestation"), SEVERITY_COL,
      col("Onset", "onset"), col("Description", "description"), col("Exposure route", "exposureRoute"), col("Note", "note"),
    ];
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "reaction", "Reactions", reactionCols, {
        tone: arr(r.reaction).some((x) => x?.severity === "severe") ? "alert" : undefined,
      }),
      tableSection(ctx, "participant", "Participants", PARTICIPANT_COLS),
    );
    return { facts, sections };
  },
};

/* --- FamilyMemberHistory --- */

/** SMART Health Cards genetic-pedigree IG extensions (…/StructureDefinition/pedigree-*). */
const PEDIGREE = "/StructureDefinition/pedigree-";

function variantText(ext: any): string {
  const sub = (u: string) => {
    const e = arr(ext?.extension).find((x) => x?.url === u);
    return e ? String(e.valueString ?? e.valueCode ?? ccText(e.valueCodeableConcept) ?? "") : "";
  };
  return joinText([sub("gene"), sub("variant")].filter(Boolean).join(" "), sub("status"));
}

const familyHistoryTemplate: ResourceTemplate = {
  id: "family-member-history",
  types: ["FamilyMemberHistory"],
  summarize(ctx) {
    const r = ctx.resource;
    const rel = ccText(r.relationship);
    const name = typeof r.name === "string" ? r.name : "";
    const deceased = choiceOf(r, "deceased");
    return summary({
      title: name || rel || "Family member",
      subtitle: joinText(
        name && rel && name.toLowerCase() !== rel.toLowerCase() ? rel : "",
        ccText(r.sex),
        choiceOf(r, "born") != null ? `b. ${choiceText(choiceOf(r, "born"))}` : "",
        choiceOf(r, "age") != null ? `age ${choiceText(choiceOf(r, "age"))}` : "",
        deceased != null && deceased !== false ? (deceased === true ? "deceased" : `deceased ${choiceText(deceased)}`) : "",
      ),
      status: statusVM(r.status),
      date: dateOf(r.date),
      headline: arr(r.condition).map((c) => ccText(c?.code)).filter(Boolean).join(", "),
      group: codeGroup(r.relationship),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const deceased = choiceOf(r, "deceased");
    const facts = push<Fact>(
      [],
      ...ctx.facts([["Relationship", "relationship"], ["Name", "name"], ["Sex", "sex"]]),
      ...choiceFacts(ctx, "Born", "born"),
      ...choiceFacts(ctx, "Age", "age"),
      ...(choiceOf(r, "age") == null ? extFacts(ctx, "Age", `${PEDIGREE}age-years`) : []),
      ctx.fact("Estimated age", "estimatedAge"),
      ...choiceFacts(ctx, "Deceased", "deceased", deceased != null && deceased !== false ? "muted" : undefined),
      ...extFacts(ctx, "Deceased year", `${PEDIGREE}deceased-year`, "muted"),
      ...extFacts(ctx, "Genetic variant", `${PEDIGREE}genetic-variant`, { tone: "warn", text: variantText }),
      statusFact(ctx, "Status", "status"),
      ctx.fact("Data absent reason", "dataAbsentReason", "warn"),
      ctx.fact("Date", "date"),
      ctx.fact("Patient", "patient"),
      codeableRefFact(ctx, "Reason", "reason"),
      notesFact(ctx),
    );
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "condition", "Conditions", [
        col("Condition", "code"), col("Outcome", "outcome"), col("Onset", "onset*"),
        col("Contributed to death", "contributedToDeath"), col("Note", "note"),
      ]),
      tableSection(ctx, "procedure", "Procedures", [
        col("Procedure", "code"), col("Outcome", "outcome"), col("Performed", "performed*"),
        col("Contributed to death", "contributedToDeath"), col("Note", "note"),
      ]),
      tableSection(ctx, "participant", "Participants", PARTICIPANT_COLS),
    );
    const pedigreeUrls = new Set<string>();
    for (const e of arr(ctx.peek("extension"))) {
      if (!isObj(e) || typeof e.url !== "string" || !e.url.includes(PEDIGREE)) continue;
      if (!/pedigree-(genetic-variant|age-years|deceased-year)$/.test(e.url)) pedigreeUrls.add(e.url);
    }
    const pedigree: Fact[] = [];
    for (const url of pedigreeUrls) {
      const label = humanizeKey(extensionLabel(url).replace(/^pedigree-/, "").replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()));
      pedigree.push(...extFacts(ctx, label, url));
    }
    if (pedigree.length) sections.push({ title: "Pedigree", facts: pedigree });
    return { facts, sections };
  },
};

/* --- Flag --- */

const flagTemplate: ResourceTemplate = {
  id: "flag",
  types: ["Flag"],
  summarize(ctx) {
    const r = ctx.resource;
    const title = ccText(r.code) || ccText(r.category) || "Flag (no code)";
    const sub = ccText(r.category);
    const status = statusVM(r.status);
    return summary({
      title,
      subtitle: sub !== title ? sub : "",
      status: status?.text === "active" ? { text: "active", tone: "warn" } : status,
      date: dateOf(r.period),
      group: codeGroup(r.code),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    return {
      facts: push<Fact>(
        [],
        ctx.fact("Flag", "code", r.status === "active" ? "warn" : undefined),
        ctx.fact("Category", "category"),
        statusFact(ctx, "Status", "status"),
        ...ctx.facts([["Period", "period"], ["Author", "author"], ["Subject", "subject"], ["Encounter", "encounter"]]),
      ),
    };
  },
};

/* --- DetectedIssue --- */

const detectedIssueTemplate: ResourceTemplate = {
  id: "detected-issue",
  types: ["DetectedIssue"],
  summarize(ctx) {
    const r = ctx.resource;
    const detail = typeof r.detail === "string" ? r.detail : "";
    const title =
      ccText(r.code) || ccText(r.category) || (detail.length > 80 ? `${detail.slice(0, 77)}…` : detail) || "Detected issue";
    const implicated = arr(r.implicated).length;
    return summary({
      title,
      subtitle: joinText(
        typeof r.severity === "string" ? `${r.severity} severity` : "",
        ccText(r.category) !== title ? ccText(r.category) : "",
      ),
      status: statusVM(r.status),
      date: firstDate(r, ["identified", "date"]),
      headline: implicated ? `${implicated} implicated resource${implicated === 1 ? "" : "s"}` : "",
      group: codeGroup(r.code),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const facts = push<Fact>(
      [],
      ctx.fact("Issue", "code"),
      ctx.fact("Severity", "severity", severityTone(r.severity)),
      statusFact(ctx, "Status", "status"),
      ctx.fact("Category", "category"),
      textFact(ctx, "Detail", "detail"),
      ctx.fact("Implicated", "implicated"),
      ...choiceFacts(ctx, "Identified", "identified"),
      ...ctx.facts([
        ["Date", "date"],
        ["Author", "author"],
        ["Patient", "patient"],
        ["Subject", "subject"],
        ["Encounter", "encounter"],
        ["Reference", "reference"],
      ]),
    );
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "evidence", "Evidence", [col("Code", "code"), col("Detail", "detail")]),
      tableSection(ctx, "mitigation", "Mitigation", [
        col("Action", "action"), col("Date", "date"), col("Author", "author"), col("Note", "note"),
      ]),
    );
    return { facts, sections };
  },
};

/* --- BodyStructure --- */

const STRUCTURE_COLS: readonly Col[] = [
  col("Structure", "structure"), col("Laterality", "laterality"), col("Qualifier", "qualifier"),
  col("Landmark orientation", "bodyLandmarkOrientation"), col("Spatial reference", "spatialReference"),
];

const bodyStructureTemplate: ResourceTemplate = {
  id: "body-structure",
  types: ["BodyStructure"],
  summarize(ctx) {
    const r = ctx.resource;
    const included = arr(r.includedStructure).map((s) => ccText(s?.structure)).filter(Boolean).join(", ");
    const loc = ccText(r.location) || included;
    const desc = typeof r.description === "string" ? r.description : "";
    const title = desc || loc || ccText(r.morphology) || "Body structure";
    return summary({
      title,
      subtitle: joinText(
        loc !== title ? loc : "",
        arr(r.locationQualifier).map(ccText).filter(Boolean).join(", "),
        ccText(r.morphology) !== title ? ccText(r.morphology) : "",
      ),
      status: r.active === false ? { text: "inactive", tone: "muted" } : undefined,
      group: codeGroup(r.location ?? r.morphology),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const facts = push<Fact>(
      [],
      ...ctx.facts([["Location", "location"], ["Qualifiers", "locationQualifier"], ["Morphology", "morphology"]]),
      textFact(ctx, "Description", "description"),
      ctx.fact("Active", "active", r.active === false ? "muted" : undefined),
      ...ctx.facts([["Patient", "patient"], ["Identifier", "identifier"], ["Image", "image"]]),
    );
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "includedStructure", "Included structures", STRUCTURE_COLS),
      tableSection(ctx, "excludedStructure", "Excluded structures", STRUCTURE_COLS),
    );
    return { facts, sections };
  },
};

/* --- Goal --- */

const ACHIEVEMENT_TONES: Record<string, Tone> = {
  achieved: "ok", improving: "ok", sustaining: "ok", "in-progress": "ok",
  worsening: "warn", "not-achieved": "warn", "no-progress": "warn", "not-attainable": "muted",
};

function achievementTone(v: unknown): Tone | undefined {
  const code = arr(isObj(v) ? v.coding : undefined).find((c) => typeof c?.code === "string")?.code;
  return code ? ACHIEVEMENT_TONES[code] ?? statusTone(code) : undefined;
}

function targetText(t: any): string {
  if (!isObj(t)) return "";
  return joinText([ccText(t.measure), choiceText(choiceOf(t, "detail"))].filter(Boolean).join(" "), choiceOf(t, "due") != null ? `by ${choiceText(choiceOf(t, "due"))}` : "");
}

const goalTemplate: ResourceTemplate = {
  id: "goal",
  types: ["Goal"],
  summarize(ctx) {
    const r = ctx.resource;
    const targets = arr(r.target);
    return summary({
      title: ccText(r.description) || ccText(targets[0]?.measure) || "Goal (no description)",
      subtitle: joinText(ccText(r.achievementStatus), ccText(r.category), ccText(r.priority)),
      status: statusVM(r.lifecycleStatus),
      date: firstDate(r, ["start", "statusDate"]) ?? dateOf(choiceOf(targets[0], "due")),
      headline: targets.map(targetText).filter(Boolean).join("; "),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const facts = push<Fact>(
      [],
      ctx.fact("Goal", "description"),
      statusFact(ctx, "Lifecycle status", "lifecycleStatus"),
      statusFact(ctx, "Achievement", "achievementStatus", achievementTone(r.achievementStatus)),
      ...ctx.facts([["Priority", "priority"], ["Category", "category"], ["Continuous", "continuous"]]),
      ...choiceFacts(ctx, "Start", "start"),
      ...ctx.facts([
        ["Status date", "statusDate"],
        ["Status reason", "statusReason"],
        ["Expressed by", "expressedBy"],
        ["Source", "source"],
        ["Addresses", "addresses"],
        ["Subject", "subject"],
      ]),
      codeableRefFact(ctx, "Outcome", "outcome"),
      notesFact(ctx),
    );
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "target", "Targets", [col("Measure", "measure"), col("Target", "detail*"), col("Due", "due*")]),
    );
    return { facts, sections };
  },
};

export const clinicalTemplates: ResourceTemplate[] = [
  conditionTemplate,
  allergyTemplate,
  familyHistoryTemplate,
  flagTemplate,
  detectedIssueTemplate,
  bodyStructureTemplate,
  goalTemplate,
];
