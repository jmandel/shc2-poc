/**
 * web/core/viewer/fhir-inspect/templates/docs-coverage.ts — Resource templates for documents,
 * consent, provenance and insurance: Composition, Consent, Provenance, Coverage, InsurancePlan.
 *
 * Built on template-kit.ts (lossless tables with automatic "Other" column, status pills, choice
 * elements and extension helpers). Pure TS: ZERO React, ZERO DOM, ZERO HTML strings.
 */
import { ccText, dateOf, extensionFacts, factValueText, formatValue, isEmpty, isObj, statusVM } from "../datatypes.ts";
import {
  EMPTY_CELL, arr, buildTable, choiceFacts, choiceOf, col, extFact, fmt, joinText,
  mergeValues, objectFacts, push, statusFact, summary, tableSection, textStruct,
} from "../template-kit.ts";
import type { DetailCtx, Fact, FactValue, RefVM, ResourceTemplate, SectionVM, SummaryCtx, Tone } from "../types.ts";

/** Title of a resolved reference (summary-safe: no consumption). */
function refLabel(ctx: SummaryCtx, ref: any): string {
  if (!isObj(ref)) return "";
  const target = ctx.resolve(ref);
  const t = target ? ctx.titleOf(target) : "";
  return t && t !== target?.resourceType ? t : typeof ref.display === "string" ? ref.display : "";
}

const refOf = (ctx: DetailCtx, v: unknown): RefVM | null => {
  const f = fmt(ctx, v);
  return f?.kind === "ref" ? f.ref : null;
};

const labelled = (ctx: DetailCtx, label: string, v: unknown, key: string, path: string): Fact | null => {
  const fv = fmt(ctx, v, key);
  return fv ? { label, value: fv, path } : null;
};

/* ---------------------------------- Money / cost formatting --------------------------------- */

const ISO4217 = "urn:iso:std:iso:4217";
const COST_STRING_EXT = "C4DIC-BeneficiaryCostString-extension";

/** "$25", "$12.50", "25%", "60 visits/year" — friendly text for Money / cost Quantity. */
export function moneyText(q: any): string {
  if (!isObj(q) || typeof q.value !== "number") return "";
  const v = q.value;
  const currency =
    typeof q.currency === "string" ? q.currency
    : q.system === ISO4217 && typeof q.code === "string" ? q.code
    : /^[A-Z]{3}$/.test(String(q.unit ?? "")) && (q.system == null || q.system === ISO4217) ? String(q.unit)
    : "";
  if (currency) {
    try {
      const digits = Number.isInteger(v) ? 0 : 2;
      return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(v);
    } catch {
      return `${v} ${currency}`;
    }
  }
  const unit = typeof q.unit === "string" ? q.unit : typeof q.code === "string" ? q.code : "";
  const comp = typeof q.comparator === "string" ? q.comparator : "";
  return unit === "%" ? `${comp}${v}%` : `${comp}${v}${unit ? ` ${unit}` : ""}`;
}

/** Short summary-safe cost text: amount and/or C4DIC free-text cost string. */
function costText(q: any): string {
  const amount = moneyText(q);
  const ext = isObj(q) ? arr(q.extension).find((x) => isObj(x) && typeof x.url === "string" && x.url.endsWith(COST_STRING_EXT)) : null;
  const s = typeof ext?.valueString === "string" ? ext.valueString : "";
  return amount && s ? `${amount} (${s})` : amount || s || "";
}

/** Lossless cell for Money / Quantity costs with friendly `$` / `%` text. */
function costCell(ctx: DetailCtx, q: any, key = "value"): FactValue | null {
  const base = fmt(ctx, q, key);
  const text = costText(q);
  return base && text && (base.kind === "quantity" || base.kind === "struct") ? { ...base, text } : base;
}

function costLines(items: unknown, valueOf: (c: any) => any, typeOf: (c: any) => any, max = 3): string {
  const parts: string[] = [];
  for (const c of arr(items)) {
    if (!isObj(c)) continue;
    const label = ccText(typeOf(c));
    const val = costText(valueOf(c));
    if (val) parts.push(label ? `${label} ${val}` : val);
  }
  return parts.length > max ? `${parts.slice(0, max).join(" · ")} · +${parts.length - max} more` : parts.join(" · ");
}

/* ---------------------------------- Composition --------------------------------------------- */

function countSections(sections: unknown): { sections: number; entries: number } {
  let s = 0;
  let e = 0;
  for (const sec of arr(sections)) {
    if (!isObj(sec)) continue;
    const sub = countSections(sec.section);
    s += 1 + sub.sections;
    e += arr(sec.entry).length + sub.entries;
  }
  return { sections: s, entries: e };
}

const SECTION_SPEC: ReadonlyArray<readonly [string, string, Tone?]> = [
  ["Code", "code"], ["Author", "author"], ["Focus", "focus"],
  ["Mode", "mode"], ["Ordered by", "orderedBy"], ["Empty reason", "emptyReason", "warn"],
];

function compositionSections(ctx: DetailCtx, path: string, sections: any[]): SectionVM[] {
  const out: SectionVM[] = [];
  ctx.take(`${path}.title`, `${path}.entry`, `${path}.text`);
  for (const sec of sections) {
    if (!isObj(sec)) continue;
    const { title, entry, text, section: nested, ...rest } = sec;
    const facts = objectFacts(ctx, path, SECTION_SPEC, rest);
    if (typeof title !== "string" && !isEmpty(title)) push(facts, labelled(ctx, "Title", title, "title", `${path}.title`));
    const vm: SectionVM = { title: (typeof title === "string" && title) || ccText(sec.code) || "Section" };
    const refs: RefVM[] = [];
    for (const e of arr(entry)) {
      const r = refOf(ctx, e);
      if (r) refs.push(r);
      else push(facts, labelled(ctx, "Entry", e, "entry", `${path}.entry`));
    }
    if (refs.length) vm.refs = refs;
    if (isObj(text) && Object.keys(text).every((k) => k === "status" || k === "div") && typeof text.div === "string") {
      vm.narrative = { status: String(text.status ?? ""), xhtml: text.div };
    } else if (!isEmpty(text)) push(facts, labelled(ctx, "Narrative", text, "text", `${path}.text`));
    if (!isEmpty(sec.emptyReason)) vm.tone = "muted";
    if (facts.length) vm.facts = facts;
    const kids = arr(nested);
    if (kids.length) vm.children = compositionSections(ctx, `${path}.section`, kids);
    out.push(vm);
  }
  return out;
}

const compositionTemplate: ResourceTemplate = {
  id: "composition",
  types: ["Composition"],
  summarize(ctx) {
    const r = ctx.resource;
    const type = ccText(r.type);
    const title = (typeof r.title === "string" && r.title) || type || "Document";
    const n = countSections(r.section);
    return summary({
      title, subtitle: type !== title ? type : "", status: statusVM(r.status), date: dateOf(r.date),
      headline: n.sections ? `${n.sections} section${n.sections === 1 ? "" : "s"} · ${n.entries} entr${n.entries === 1 ? "y" : "ies"}` : "",
    });
  },
  detail(ctx) {
    const facts = push(
      ctx.facts([["Title", "title"], ["Type", "type"], ["Category", "category"]]),
      statusFact(ctx, "Status", "status"),
      ...ctx.facts([
        ["Date", "date"], ["Subject", "subject"], ["Author", "author"], ["Custodian", "custodian"],
        ["Encounter", "encounter"], ["Confidentiality", "confidentiality"], ["Identifier", "identifier"], ["Version", "version"],
      ]),
      extFact(ctx, "Version number", "composition-clinicaldocument-versionNumber"),
      ...ctx.facts([["Language", "language"], ["Relates to", "relatesTo"]]),
    );
    const secs = arr(ctx.peek("section"));
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "attester", "Attesters", [col("Mode", "mode"), col("Time", "time"), col("Party", "party")]),
      tableSection(ctx, "event", "Events", [col("Code", "code"), col("Period", "period"), col("Detail", "detail")]),
      secs.length ? { title: "Sections", children: compositionSections(ctx, "section", secs) } : null,
    );
    return { facts, sections };
  },
};

/* ---------------------------------- Consent (R4 + R5) --------------------------------------- */

const decisionTone = (code: unknown): Tone | undefined => (code === "permit" ? "ok" : code === "deny" ? "alert" : undefined);
const decisionLabel = (code: string): string => (code === "permit" ? "Permit" : code === "deny" ? "Deny" : code);
const decisionPill = (code: string): FactValue => ({ kind: "pill", text: decisionLabel(code), tone: decisionTone(code) ?? "neutral", raw: code });

const PROVISION_SPEC: ReadonlyArray<readonly [string, string]> = [
  ["Period", "period"], ["Action", "action"], ["Purpose", "purpose"], ["Class", "class"],
  ["Resource type", "resourceType"], ["Document type", "documentType"], ["Code", "code"],
  ["Security label", "securityLabel"], ["Data period", "dataPeriod"], ["Expression", "expression"],
];

/** R4: each provision carries `type`; R5: provisions are untyped exceptions to `decision`. */
function provisionSections(ctx: DetailCtx, path: string, provisions: any[], parentType?: string, exceptionOf?: string): SectionVM[] {
  const out: SectionVM[] = [];
  ctx.take(`${path}.type`);
  let allActors = true;
  let allData = true;
  for (const p of provisions) {
    if (!isObj(p)) continue;
    const { type: rawType, actor, data, provision: nested, ...rest } = p;
    const type = typeof rawType === "string" ? rawType : undefined;
    const facts: Fact[] = [];
    if (type) facts.push({ label: "Decision", value: decisionPill(type), path: `${path}.type`, tone: decisionTone(type) });
    else if (!isEmpty(rawType)) push(facts, labelled(ctx, "Decision", rawType, "type", `${path}.type`));
    facts.push(...objectFacts(ctx, path, PROVISION_SPEC, rest));

    const inverse = exceptionOf === "permit" ? "deny" : exceptionOf === "deny" ? "permit" : undefined;
    const effective = type ?? inverse;
    const vm: SectionVM = {
      title: type ? `${decisionLabel(type)}${parentType ? " (exception)" : ""}` : inverse ? `Exception: ${decisionLabel(inverse)}` : "Provision",
    };
    const tone = decisionTone(effective);
    if (tone) vm.tone = tone;
    if (facts.length) vm.facts = facts;

    const actors = buildTable(ctx, `${path}.actor`, arr(actor), [col("Role", "role"), col("Actor", "reference")]);
    if (actors) vm.table = actors;
    else if (!isEmpty(actor)) allActors = false;

    const dataSec = tableSection(ctx, `${path}.data`, "Data", [col("Meaning", "meaning"), col("Data", "reference")], { rows: arr(data), consume: false });
    if (!dataSec && !isEmpty(data)) allData = false;
    const kids = push<SectionVM>([], dataSec, ...(arr(nested).length ? provisionSections(ctx, `${path}.provision`, arr(nested), effective, type ? undefined : effective) : []));
    if (kids.length) vm.children = kids;
    out.push(vm);
  }
  if (allActors) ctx.take(`${path}.actor`);
  if (allData) ctx.take(`${path}.data`);
  return out;
}

const consentTemplate: ResourceTemplate = {
  id: "consent",
  types: ["Consent"],
  summarize(ctx) {
    const r = ctx.resource;
    const category = ccText(arr(r.category)[0]);
    const scope = ccText(r.scope);
    const title = category || scope || "Consent";
    const p0 = Array.isArray(r.provision) ? r.provision[0] : r.provision;
    const decision = typeof r.decision === "string" ? r.decision : isObj(p0) && typeof p0.type === "string" ? p0.type : "";
    const purpose = ccText(arr(isObj(p0) ? p0.purpose : undefined)[0]) || ccText(arr(isObj(p0) ? p0.action : undefined)[0]);
    return summary({
      title, subtitle: scope !== title ? scope : "", status: statusVM(r.status),
      date: dateOf(r.dateTime ?? r.date ?? r.period), headline: joinText(decision && decisionLabel(decision), purpose || scope),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const decisionFact: Fact | null =
      typeof r.decision === "string"
        ? (ctx.take("decision"), { label: "Decision", value: decisionPill(r.decision), path: "decision", tone: decisionTone(r.decision) })
        : ctx.fact("Decision", "decision");
    const facts = push<Fact>(
      [],
      statusFact(ctx, "Status", "status"),
      decisionFact,
      ...ctx.facts([
        ["Scope", "scope"], ["Category", "category"], ["Patient", "patient"], ["Subject", "subject"],
        ["Date", "dateTime"], ["Date", "date"], ["Period", "period"], ["Performer", "performer"],
        ["Grantor", "grantor"], ["Grantee", "grantee"], ["Organization", "organization"], ["Manager", "manager"], ["Controller", "controller"],
      ]),
      ...choiceFacts(ctx, "Source", "source"),
      ...ctx.facts([["Policy rule", "policyRule"], ["Regulatory basis", "regulatoryBasis"], ["Policy basis", "policyBasis"], ["Identifier", "identifier"]]),
    );
    const provisions = arr(ctx.peek("provision"));
    const decision = typeof r.decision === "string" ? r.decision : undefined;
    const verCols = [col("Verified", "verified"), col("Type", "verificationType"), col("Verified by", "verifiedBy"), col("Verified with", "verifiedWith"), col("Date", "verificationDate")];
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "policy", "Policies", [col("Authority", "authority"), col("URI", "uri")]),
      tableSection(ctx, "verification", "Verification", verCols),
      ...(provisions.length ? provisionSections(ctx, "provision", provisions, undefined, decision) : []),
    );
    return { facts, sections };
  },
};

/* ---------------------------------- Provenance ---------------------------------------------- */

function signatureData(ctx: DetailCtx, data: any, row: Record<string, any>): FactValue | null {
  if (typeof data !== "string") return fmt(ctx, data, "data");
  const ct = typeof row.sigFormat === "string" ? row.sigFormat : "";
  const bytes = Math.floor((data.length * 3) / 4);
  return data.length > 512
    ? { kind: "binary", text: `${ct || "signature"} · ${bytes.toLocaleString("en-US")} bytes`, contentType: ct, bytes }
    : { kind: "text", text: data, mono: true };
}

const provenanceTemplate: ResourceTemplate = {
  id: "provenance",
  types: ["Provenance"],
  summarize(ctx) {
    const r = ctx.resource;
    const targets = arr(r.target);
    const agents = arr(r.agent);
    const sigs = arr(r.signature).length;
    const firstTarget = refLabel(ctx, targets[0]);
    const who = agents.map((a) => refLabel(ctx, a?.who)).filter(Boolean);
    return summary({
      title: ccText(r.activity) || (firstTarget ? `Provenance of ${firstTarget}` : `Provenance (${targets.length} target${targets.length === 1 ? "" : "s"})`),
      subtitle: who.length ? who.slice(0, 2).join(", ") + (who.length > 2 ? ` +${who.length - 2}` : "") : "",
      date: dateOf(r.recorded ?? choiceOf(r, "occurred")),
      headline: joinText(
        `${targets.length} target${targets.length === 1 ? "" : "s"}`,
        `${agents.length} agent${agents.length === 1 ? "" : "s"}`,
        sigs > 0 && `${sigs} signature${sigs === 1 ? "" : "s"}`,
      ),
    });
  },
  detail(ctx) {
    const facts = push(
      ctx.facts([["Activity", "activity"], ["Recorded", "recorded"]]),
      ...choiceFacts(ctx, "Occurred", "occurred"),
      ...ctx.facts([
        ["Reason", "reason"], ["Authorization", "authorization"], ["Location", "location"], ["Patient", "patient"],
        ["Encounter", "encounter"], ["Policy", "policy"], ["Based on", "basedOn"], ["Targets", "target"],
      ]),
    );
    const sigCols = [
      col("Type", "type"), col("When", "when"), col("Who", "who"), col("On behalf of", "onBehalfOf"),
      col("Target format", "targetFormat"), col("Signature format", "sigFormat"),
      { label: "Data", keys: ["data"], cell: (v: any, _k: string, row: Record<string, any>) => signatureData(ctx, v, row) },
    ];
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "agent", "Agents", [col("Type", "type"), col("Role", "role"), col("Who", "who"), col("On behalf of", "onBehalfOf")]),
      tableSection(ctx, "entity", "Entities", [col("Role", "role"), col("What", "what"), col("Agent", "agent")]),
      tableSection(ctx, "signature", "Signatures", sigCols),
    );
    return { facts, sections };
  },
};

/* ---------------------------------- Coverage ------------------------------------------------ */

const coverageClass = (r: any, code: string): any =>
  arr(r.class).find((c) => isObj(c) && arr(c.type?.coding).some((x: any) => x?.code === code));

const coverageTemplate: ResourceTemplate = {
  id: "coverage",
  types: ["Coverage"],
  summarize(ctx) {
    const r = ctx.resource;
    const plan = coverageClass(r, "plan");
    const type = ccText(r.type);
    const payor = refLabel(ctx, arr(r.payor)[0] ?? r.insurer);
    const planName = (typeof plan?.name === "string" && plan.name) || (typeof plan?.value === "string" && plan.value) || "";
    const title = planName || (payor && type ? `${payor} · ${type}` : payor || type || "Coverage");
    const memberId = (typeof r.subscriberId === "string" && r.subscriberId) || arr(r.identifier).find((i) => typeof i?.value === "string")?.value || "";
    const costs = costLines(r.costToBeneficiary, (c) => choiceOf(c, "value"), (c) => c.type);
    const group = coverageClass(r, "group");
    return summary({
      title, status: statusVM(r.status), date: dateOf(r.period), headline: costs || (group?.value ? `Group ${group.value}` : ""),
      subtitle: joinText(payor !== title && payor, type && !title.includes(type) && type, memberId && `ID ${memberId}`),
    });
  },
  detail(ctx) {
    const facts = push<Fact>(
      [],
      statusFact(ctx, "Status", "status"),
      ...ctx.facts([
        ["Type", "type"], ["Kind", "kind"], ["Subscriber ID", "subscriberId"], ["Identifier", "identifier"],
        ["Beneficiary", "beneficiary"], ["Subscriber", "subscriber"], ["Relationship", "relationship"],
        ["Dependent", "dependent"], ["Payor", "payor"], ["Insurer", "insurer"], ["Policy holder", "policyHolder"],
        ["Period", "period"], ["Network", "network"], ["Order", "order"], ["Subrogation", "subrogation"],
        ["Contract", "contract"], ["Insurance plan", "insurancePlan"],
      ]),
      extFact(ctx, "Card issued", "C4DIC-CardIssueDate-extension"),
      extFact(ctx, "Pharmacy benefit manager", "insurance-pbm-name"),
      extFact(ctx, "Additional card information", "C4DIC-AdditionalCardInformation-extension"),
    );
    const costCols = [
      col("Type", "type"), col("Category", "category"), col("Network", "network"), col("Unit", "unit"), col("Term", "term"),
      { label: "Value", keys: ["value*"], cell: (v: any, k: string) => costCell(ctx, v, k) },
      col("Exceptions", "exception"),
    ];
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "class", "Plan identifiers", [col("Type", "type"), col("Value", "value"), col("Name", "name")]),
      tableSection(ctx, "costToBeneficiary", "Cost to beneficiary", costCols),
    );
    const benes = ctx.exts("C4DIC-PlanBeneficiaries-extension");
    if (benes.length) {
      const rows: FactValue[][] = [];
      for (const b of benes) {
        const full = extensionFacts([b], { refVM: (x) => ctx.refVM(x) })[0];
        if (!full) continue;
        const sub = (u: string) => arr(b.extension).find((x) => isObj(x) && x.url === u);
        const name = sub("name");
        const nameText = name ? factValueText(formatValue(name.valueHumanName ?? name.valueString, {}, "name") ?? EMPTY_CELL) : "";
        const memberId = sub("memberId");
        const idCell = memberId ? (formatValue(memberId.valueString ?? memberId.valueIdentifier, {}, "memberId") ?? EMPTY_CELL) : EMPTY_CELL;
        rows.push([{ kind: "struct", text: nameText || factValueText(full.value), facts: [full] }, idCell]);
      }
      sections.push({ title: "Plan beneficiaries", table: { columns: ["Name", "Member ID"], rows } });
    }
    return { facts, sections };
  },
};

/* ---------------------------------- InsurancePlan ------------------------------------------- */

function planHeadline(r: any): string {
  const plan = arr(r.plan)[0];
  if (!isObj(plan)) return "";
  const flat: any[] = arr(plan.generalCost).map((c) => ({ type: c?.type, value: c?.cost }));
  for (const sc of arr(plan.specificCost))
    for (const b of arr(sc?.benefit))
      for (const c of arr(b?.cost)) flat.push({ type: b.type, value: c?.value });
  return costLines(flat, (c) => c.value, (c) => c.type, 3);
}

const PLAN_SPEC: ReadonlyArray<readonly [string, string]> = [
  ["Plan type", "type"], ["Plan identifier", "identifier"], ["Coverage area", "coverageArea"], ["Network", "network"],
];

const insurancePlanTemplate: ResourceTemplate = {
  id: "insurance-plan",
  types: ["InsurancePlan"],
  summarize(ctx) {
    const r = ctx.resource;
    const type = ccText(arr(r.type)[0]);
    const name = (typeof r.name === "string" && r.name) || arr(r.alias).find((a) => typeof a === "string") || "";
    const owner = refLabel(ctx, r.ownedBy);
    const title = name || type || owner || "Insurance plan";
    return summary({
      title, subtitle: joinText(owner !== title && owner, type !== title && type),
      status: statusVM(r.status), date: dateOf(r.period), headline: planHeadline(r),
    });
  },
  detail(ctx) {
    const facts = push(
      ctx.facts([["Name", "name"], ["Alias", "alias"], ["Type", "type"]]),
      statusFact(ctx, "Status", "status"),
      ...ctx.facts([
        ["Period", "period"], ["Owned by", "ownedBy"], ["Administered by", "administeredBy"],
        ["Identifier", "identifier"], ["Coverage area", "coverageArea"], ["Network", "network"], ["Endpoint", "endpoint"],
      ]),
    );
    const sections: SectionVM[] = [];
    let allGeneral = true;
    let allSpecific = true;
    const genCols = [col("Cost type", "type"), { label: "Value", keys: ["cost"], cell: (v: any, k: string) => costCell(ctx, v, k) }, col("Group size", "groupSize"), col("Comment", "comment")];
    const specCols = [
      col("Category", "_category"), col("Benefit", "_benefit"), col("Cost type", "type"),
      { label: "Value", keys: ["value"], cell: (v: any, k: string) => costCell(ctx, v, k) },
      col("Applicability", "applicability"), col("Qualifiers", "qualifiers"),
    ];
    for (const plan of arr(ctx.peek("plan"))) {
      if (!isObj(plan)) continue;
      const { generalCost, specificCost, ...planRest } = plan;
      const pf = objectFacts(ctx, "plan", PLAN_SPEC, planRest);
      const general = tableSection(ctx, "plan.generalCost", "Deductibles & out-of-pocket limits", genCols, { rows: arr(generalCost), consume: false });
      if (!general && !isEmpty(generalCost)) allGeneral = false;

      const costRows: Record<string, any>[] = [];
      for (const sc of arr(specificCost)) {
        if (!isObj(sc)) { allSpecific = false; continue; }
        const bs = arr(sc.benefit);
        if (!bs.length) costRows.push({ _category: sc.category });
        for (const b of bs) {
          if (!isObj(b)) { allSpecific = false; continue; }
          const cs = arr(b.cost);
          if (!cs.length) costRows.push({ _category: sc.category, _benefit: b.type });
          for (const c of cs) isObj(c) ? costRows.push({ _category: sc.category, _benefit: b.type, ...c }) : (allSpecific = false);
        }
      }
      const specific = tableSection(ctx, "plan.specificCost.benefit.cost", "Benefit costs", specCols, { rows: costRows, consume: false });
      if (!specific && costRows.some((r) => !isEmpty(r))) allSpecific = false;

      const planTitle = ccText(plan.type) || arr(plan.identifier).map((i) => i?.value).filter(Boolean).join(", ") || "Plan";
      const vm: SectionVM = { title: `Plan: ${planTitle}` };
      if (pf.length) vm.facts = pf;
      const children = push<SectionVM>([], general, specific);
      if (children.length) vm.children = children;
      sections.push(vm);
    }
    if (allGeneral) ctx.take("plan.generalCost");
    if (allSpecific) ctx.take("plan.specificCost.category", "plan.specificCost.benefit.type", "plan.specificCost.benefit.cost");

    const benefitRows: Record<string, any>[] = [];
    let allCov = true;
    for (const cov of arr(ctx.peek("coverage"))) {
      if (!isObj(cov)) { allCov = false; continue; }
      const bs = arr(cov.benefit);
      if (!bs.length) benefitRows.push({ _coverage: cov.type, _network: cov.network });
      for (const b of bs) isObj(b) ? benefitRows.push({ _coverage: cov.type, _network: cov.network, ...b }) : (allCov = false);
    }
    const covCols = [
      col("Coverage", "_coverage"), col("Network", "_network"), col("Benefit", "type"), col("Requirement", "requirement"),
      { label: "Limit", keys: ["limit"], cell: (v: any, _k: string, _r: any, o: any) => mergeValues(arr(v).map((l) => textStruct(l, joinText(moneyText(l?.value), ccText(l?.code)), o, "limit"))) },
    ];
    const covSec = benefitRows.length ? tableSection(ctx, "coverage.benefit", "Coverage & benefits", covCols, { rows: benefitRows, consume: false }) : null;
    if (covSec) {
      sections.push(covSec);
      if (allCov) ctx.take("coverage.type", "coverage.network", "coverage.benefit");
    }
    push(sections, tableSection(ctx, "contact", "Contacts", [col("Purpose", "purpose"), col("Name", "name"), col("Telecom", "telecom"), col("Address", "address")]));
    return { facts, sections };
  },
};

export const docsCoverageTemplates: ResourceTemplate[] = [
  compositionTemplate, consentTemplate, provenanceTemplate, coverageTemplate, insurancePlanTemplate,
];
