/**
 * web/core/viewer/fhir-inspect/templates/results.ts — Resource-card templates for results:
 * Observation, DiagnosticReport, ImagingStudy (R4 + R5 element names).
 *
 * Built on template-kit.ts so tables consume their full path and surface any unmapped row keys
 * in an "Other" column. Observation.summarize runs for 400k+ resources in large CGM bundles,
 * so it touches only top-level fields on the resource itself (no reference resolution).
 *
 * Pure TS view models: ZERO React, ZERO DOM, ZERO HTML strings.
 */
import { ccKey, ccText, codingsVM, dateOf, isObj, quantityText, rangeText, statusVM } from "../datatypes.ts";
import {
  arr, choiceFacts, choiceKeys, choiceOf, codeGroup, codeableRefFact, col, joinText,
  notesFact, objectFacts, push, refSection, statusFact, summary, tableSection, textFact, type Col,
} from "../template-kit.ts";
import type { DetailCtx, Fact, ResourceTemplate, SectionVM, SummaryCtx, SummaryParts, Tone } from "../types.ts";

/* ------------------------------------------------------------------------------------------ */
/* Observation value & interpretation helpers                                                   */
/* ------------------------------------------------------------------------------------------ */

/** Count whitespace-separated tokens without allocating (SampledData.data can be huge). */
function countTokens(s: string): number {
  let n = 0;
  let inTok = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ws = c === 32 || c === 9 || c === 10 || c === 13;
    if (!ws && !inTok) n++;
    inTok = !ws;
  }
  return n;
}

function sampledDataText(sd: any): string {
  if (!isObj(sd)) return "";
  return joinText(
    "Sampled data",
    typeof sd.data === "string" && `${countTokens(sd.data).toLocaleString("en-US")} samples`,
    typeof sd.period === "number" && sd.period > 0
      ? `every ${sd.period} ms`
      : typeof sd.interval === "number" && sd.interval > 0 && `every ${sd.interval} ${sd.intervalUnit ?? ""}`.trim(),
    typeof sd.dimensions === "number" && sd.dimensions > 1 && `${sd.dimensions} dimensions`,
  );
}

/** Cheap one-line text for any Observation / component value[x]. */
export function obsValueText(o: any): string {
  if (!isObj(o)) return "";
  const k = choiceKeys(o, "value")[0];
  if (!k) return "";
  const v = o[k];
  switch (k) {
    case "valueQuantity":
      return quantityText(v);
    case "valueCodeableConcept":
    case "valueCoding":
      return ccText(v);
    case "valueBoolean":
      return v ? "Yes" : "No";
    case "valueRange":
      return rangeText(v);
    case "valueRatio":
      return `${quantityText(v?.numerator) || "?"} / ${quantityText(v?.denominator) || "1"}`;
    case "valueSampledData":
      return sampledDataText(v);
    case "valuePeriod":
      return dateOf(v)?.text ?? "";
    case "valueDateTime":
    case "valueInstant":
    case "valueTime":
    case "valueDate":
      return typeof v === "string" ? (dateOf(v)?.text ?? v) : "";
    case "valueAttachment":
      return joinText(v?.title, v?.contentType) || "Attachment";
    case "valueReference":
      return String(v?.display ?? v?.reference ?? "");
    default:
      return typeof v === "string" || typeof v === "number" ? String(v) : ccText(v);
  }
}

/* HL7 v3 ObservationInterpretation codes (spec-universal). */
const INTERP_ALERT = new Set(["HH", "LL", "AA", "HU", "LU", "HX", "LX", "CRITICAL"]);
const INTERP_WARN = new Set(["H", "L", "A", ">", "<", "R", "I", "POS", "DET", "W", "IND", "E", "U", "D", "B"]);
const INTERP_OK = new Set(["N", "NEG", "ND", "S", "NR", "EXP"]);

export function interpretationTone(interp: unknown): Tone | undefined {
  let best: Tone | undefined;
  for (const cc of arr(interp)) {
    for (const c of codingsVM(cc)) {
      const code = c.code.toUpperCase();
      if (INTERP_ALERT.has(code)) return "alert";
      if (INTERP_WARN.has(code)) best = "warn";
      else if (INTERP_OK.has(code) && !best) best = "ok";
    }
    const t = typeof cc?.text === "string" ? cc.text.toLowerCase() : "";
    if (/critical|panic/.test(t)) return "alert";
    if (!best && /abnormal|high|low|positive|detected/.test(t) && !/not detected|negative/.test(t)) best = "warn";
  }
  return best;
}

/** Short label of the first interpretation, for headlines. */
function interpretationShort(interp: unknown): string {
  const first = arr(interp)[0];
  if (!isObj(first)) return "";
  const c = codingsVM(first);
  const t =
    (typeof first.text === "string" && first.text) ||
    c.find((x) => x.display)?.display ||
    c.find((x) => x.code)?.code ||
    "";
  return t.length > 40 ? `${t.slice(0, 39)}…` : t;
}

/* ------------------------------------------------------------------------------------------ */
/* Observation                                                                                  */
/* ------------------------------------------------------------------------------------------ */

const COMPONENT_COLS: readonly Col[] = [
  col("Code", "code"), col("Value", "value*"), col("Absent reason", "dataAbsentReason"),
  col("Interpretation", "interpretation"), col("Reference range", "referenceRange"),
];

const RANGE_COLS: readonly Col[] = [
  col("Low", "low"), col("High", "high"), col("Normal value", "normalValue"),
  col("Type", "type"), col("Applies to", "appliesTo"), col("Age", "age"), col("Text", "text"),
];

const SAMPLED_DATA_SPEC = [
  ["Origin", "origin"], ["Period (ms)", "period"], ["Interval", "interval"], ["Interval unit", "intervalUnit"],
  ["Factor", "factor"], ["Lower limit", "lowerLimit"], ["Upper limit", "upperLimit"], ["Dimensions", "dimensions"],
  ["Code map", "codeMap"], ["Offsets", "offsets"], ["Data", "data"],
] as const;

function observationSummary(ctx: SummaryCtx): SummaryParts {
  const r = ctx.resource;
  const title = ccText(r.code) || "Observation";
  let headline = obsValueText(r);
  if (!headline && Array.isArray(r.component) && r.component.length) {
    const parts: string[] = [];
    for (const c of r.component) {
      const v = obsValueText(c);
      if (!v) continue;
      const lbl = ccText(c?.code);
      parts.push(lbl ? `${lbl}: ${v}` : v);
      if (parts.length >= 4) break;
    }
    headline = parts.join("; ");
    if (r.component.length > parts.length && parts.length) headline += "; …";
  }
  if (!headline && r.dataAbsentReason) headline = `No value: ${ccText(r.dataAbsentReason)}`;
  const interp = interpretationShort(r.interpretation);
  if (headline && interp) headline += ` · ${interp}`;

  const key = ccKey(r.code);
  const q = r.valueQuantity;
  const numeric =
    isObj(q) && typeof q.value === "number"
      ? { value: q.value, unit: String(q.unit ?? q.code ?? "") }
      : typeof r.valueInteger === "number"
        ? { value: r.valueInteger, unit: "" }
        : undefined;

  return summary({
    title,
    subtitle: ccText(arr(r.category)[0]),
    status: statusVM(r.status),
    date:
      dateOf(r.effectiveDateTime) ??
      dateOf(r.effectivePeriod) ??
      dateOf(r.effectiveInstant) ??
      dateOf(r.effectiveTiming?.event?.[0]) ??
      dateOf(r.issued),
    headline,
    group: key ? { key, label: title } : undefined,
    numeric,
  });
}

function sampledDataSection(ctx: DetailCtx, sd: any): SectionVM {
  const facts: Fact[] = [];
  if (typeof sd.data === "string") {
    const n = countTokens(sd.data);
    facts.push({ label: "Samples", value: { kind: "number", text: n.toLocaleString("en-US"), value: n } });
  }
  if (typeof sd.period === "number" && sd.period > 0) {
    const hz = 1000 / sd.period;
    facts.push({ label: "Rate", value: { kind: "text", text: `${Number(hz.toPrecision(4))} Hz` } });
  }
  facts.push(...objectFacts(ctx, "valueSampledData", SAMPLED_DATA_SPEC, sd));
  return { title: "Sampled data", facts };
}

const observationTemplate: ResourceTemplate = {
  id: "observation",
  types: ["Observation"],
  summarize: observationSummary,
  detail(ctx) {
    const r = ctx.resource;
    const facts: Fact[] = [];
    const sections: SectionVM[] = [];
    const tone = interpretationTone(r.interpretation);

    for (const k of choiceKeys(r, "value")) {
      if (k === "valueSampledData" && isObj(r.valueSampledData)) {
        facts.push({ label: "Value", value: { kind: "text", text: sampledDataText(r.valueSampledData) }, path: k });
        sections.push(sampledDataSection(ctx, r.valueSampledData));
      } else {
        push(facts, ctx.fact("Value", k, tone));
      }
    }
    push(
      facts,
      ctx.fact("Data absent", "dataAbsentReason", "warn"),
      ctx.fact("Interpretation", "interpretation", tone),
      ctx.fact("Code", "code"),
      statusFact(ctx, "Status", "status"),
      ...choiceFacts(ctx, "Effective", "effective"),
      ...ctx.facts([
        ["Issued", "issued"],
        ["Category", "category"],
        ["Method", "method"],
        ["Body site", "bodySite"],
        ["Body structure", "bodyStructure"],
        ["Specimen", "specimen"],
        ["Device", "device"],
        ["Performer", "performer"],
        ["Focus", "focus"],
        ["Encounter", "encounter"],
        ["Based on", "basedOn"],
        ["Part of", "partOf"],
      ]),
      notesFact(ctx),
    );

    const comps = arr(r.component);
    push(
      sections,
      tableSection(ctx, "component", `Components (${comps.length})`, COMPONENT_COLS),
      tableSection(ctx, "referenceRange", "Reference range", RANGE_COLS),
      tableSection(ctx, "triggeredBy", "Triggered by", [
        col("Observation", "observation"),
        col("Type", "type"),
        col("Reason", "reason"),
      ]),
      refSection(ctx, "Members", "hasMember"),
      refSection(ctx, "Derived from", "derivedFrom"),
    );
    return { facts, sections };
  },
};

/* ------------------------------------------------------------------------------------------ */
/* DiagnosticReport                                                                             */
/* ------------------------------------------------------------------------------------------ */

function firstLine(s: unknown, max = 120): string {
  if (typeof s !== "string") return "";
  const nl = s.indexOf("\n");
  const line = (nl >= 0 ? s.slice(0, nl) : s).trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const diagnosticReportTemplate: ResourceTemplate = {
  id: "diagnostic-report",
  types: ["DiagnosticReport"],
  summarize(ctx) {
    const r = ctx.resource;
    const n = Array.isArray(r.result) ? r.result.length : 0;
    const concl = firstLine(r.conclusion) || ccText(arr(r.conclusionCode)[0]);
    return summary({
      title: ccText(r.code) || "Diagnostic report",
      subtitle: arr(r.category).map(ccText).filter(Boolean).join(", "),
      status: statusVM(r.status),
      date: dateOf(choiceOf(r, "effective")) ?? dateOf(r.issued),
      headline: joinText(concl, n > 0 && `${n} result${n === 1 ? "" : "s"}`),
      group: codeGroup(r.code),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const facts = push(
      [],
      ctx.fact("Code", "code"),
      statusFact(ctx, "Status", "status"),
      ...choiceFacts(ctx, "Effective", "effective"),
      ...ctx.facts([
        ["Issued", "issued"],
        ["Category", "category"],
        ["Performer", "performer"],
        ["Results interpreter", "resultsInterpreter"],
        ["Specimen", "specimen"],
        ["Based on", "basedOn"],
        ["Encounter", "encounter"],
        ["Study", "study"],
        ["Imaging study", "imagingStudy"],
      ]),
      notesFact(ctx),
    );

    const conclFacts = push([], textFact(ctx, "Conclusion", "conclusion"), ctx.fact("Conclusion code", "conclusionCode"));
    const media = arr(r.media);
    const forms = arr(r.presentedForm);
    const formFact = forms.length ? ctx.fact(forms.length === 1 ? "Attachment" : "Attachments", "presentedForm") : null;

    const sections = push<SectionVM>(
      [],
      conclFacts.length ? { title: "Conclusion", facts: conclFacts } : null,
      refSection(ctx, "Results", "result"),
      tableSection(ctx, "media", `Media (${media.length})`, [col("Image", "link"), col("Comment", "comment")]),
      tableSection(ctx, "supportingInfo", "Supporting info", [col("Type", "type"), col("Reference", "reference")]),
      formFact ? { title: "Presented form", facts: [formFact] } : null,
    );
    return { facts, sections };
  },
};

/* ------------------------------------------------------------------------------------------ */
/* ImagingStudy                                                                                 */
/* ------------------------------------------------------------------------------------------ */

function modalityText(m: unknown): string {
  const codes: string[] = [];
  for (const x of arr(m)) {
    const c = codingsVM(x)[0];
    const t = c?.code || ccText(x);
    if (t && !codes.includes(t)) codes.push(t);
  }
  return codes.join(", ");
}

const SERIES_COLS: readonly Col[] = [
  col("#", "number"), col("Modality", "modality"), col("Body site", "bodySite"), col("Laterality", "laterality"),
  col("Description", "description"), col("Instances", "numberOfInstances"), col("Started", "started"),
  col("Performer", "performer"), col("Specimen", "specimen"), col("Endpoint", "endpoint"), col("UID", "uid"),
];

const INSTANCE_COLS: readonly Col[] = [
  col("#", "number"), col("SOP class", "sopClass"), col("Title", "title"), col("UID", "uid"),
];

const imagingStudyTemplate: ResourceTemplate = {
  id: "imaging-study",
  types: ["ImagingStudy"],
  summarize(ctx) {
    const r = ctx.resource;
    const series = arr(r.series);
    const mod = modalityText(r.modality) || modalityText(series.map((s) => s?.modality));
    const proc = ccText(arr(r.procedureCode ?? r.procedure)[0]);
    const desc = typeof r.description === "string" ? r.description : "";
    const title = desc || proc || (mod ? `${mod} imaging study` : "Imaging study");
    const ns = typeof r.numberOfSeries === "number" ? r.numberOfSeries : series.length;
    const ni = typeof r.numberOfInstances === "number" ? r.numberOfInstances : undefined;
    return summary({
      title,
      subtitle: joinText(mod && title !== `${mod} imaging study` && mod, desc && proc && proc),
      status: statusVM(r.status),
      date: dateOf(r.started),
      headline: joinText(ns > 0 && `${ns} series`, ni != null && `${ni} instance${ni === 1 ? "" : "s"}`),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const facts = push(
      [],
      statusFact(ctx, "Status", "status"),
      ...ctx.facts([
        ["Modality", "modality"],
        ["Started", "started"],
        ["Series", "numberOfSeries"],
        ["Instances", "numberOfInstances"],
        ["Description", "description"],
      ]),
      codeableRefFact(ctx, "Procedure", "procedure"),
      codeableRefFact(ctx, "Reason", "reason"),
      ...ctx.facts([
        ["Referrer", "referrer"],
        ["Interpreter", "interpreter"],
        ["Location", "location"],
        ["Based on", "basedOn"],
        ["Part of", "partOf"],
        ["Encounter", "encounter"],
        ["Identifier", "identifier"],
        ["Endpoint", "endpoint"],
        ["Subject", "subject"],
      ]),
      notesFact(ctx),
    );

    const sections: SectionVM[] = [];
    const series = arr(r.series);
    if (series.some(isObj)) {
      const seriesRows = series.map((s) => {
        if (!isObj(s) || !("instance" in s)) return s;
        const { instance: _i, ...rest } = s;
        return rest;
      });
      const parent = tableSection(ctx, "series", `Series (${series.length})`, SERIES_COLS, {
        rows: seriesRows,
        consume: false,
      });
      const children: SectionVM[] = [];
      let allInstancesRendered = true;
      series.forEach((s, i) => {
        const inst = isObj(s) ? arr(s.instance).filter((x) => isObj(x) || x != null) : [];
        if (inst.length === 0 || !inst.some(isObj)) {
          if (inst.length > 0) allInstancesRendered = false;
          return;
        }
        const label = s.number != null ? `Series ${s.number}` : `Series ${i + 1}`;
        const child = tableSection(ctx, "series.instance", `${label} · ${inst.length} instances`, INSTANCE_COLS, {
          rows: inst,
          consume: false,
        });
        if (child) children.push(child);
        else allInstancesRendered = false;
      });
      if ((parent || children.length) && allInstancesRendered) {
        ctx.take("series");
        sections.push({
          title: `Series (${series.length})`,
          ...(parent?.table ? { table: parent.table } : {}),
          ...(children.length ? { children } : {}),
        });
      }
    }
    return { facts, sections };
  },
};

export const resultsTemplates: ResourceTemplate[] = [
  observationTemplate,
  diagnosticReportTemplate,
  imagingStudyTemplate,
];
