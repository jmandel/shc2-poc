/**
 * web/core/viewer/fhir-inspect/templates/people.ts — Patient, Practitioner, RelatedPerson,
 * Organization and Group cards (R4 + R5).
 *
 * Pure view-model builders: ZERO React, ZERO DOM, ZERO HTML strings. Repeating backbone
 * elements (identifier, telecom, qualification, contact, member, characteristic…) render
 * through `template-kit.ts`'s lossless `tableSection`.
 */
import { computeAge, safeHttpUrl, safeTelHref } from "../../fhir-helpers.ts";
import { ccText, dateOf, dateText, humanNameText, humanizeKey, isObj, systemLabel } from "../datatypes.ts";
import { arr, choiceFacts, col, extFacts, joinText, push, summary, tableSection, textFact, type Col } from "../template-kit.ts";
import type { DetailCtx, Fact, FactValue, ResourceTemplate, SectionVM, StatusVM, SummaryCtx } from "../types.ts";

/* ------------------------------------------------------------------------------------------ */
/* Shared helpers                                                                               */
/* ------------------------------------------------------------------------------------------ */

/** ContactPoint.value as a clickable link when its system makes the scheme unambiguous. */
function contactValueCell(v: any, _key: string, row: Record<string, any>): FactValue | null {
  if (typeof v !== "string") return null;
  const system = row.system;
  if (system === "phone" || system === "sms") {
    const href = safeTelHref(v);
    return href ? { kind: "link", text: v, href } : null;
  }
  if (system === "email" && /^[^\s@:/]+@[^\s@/]+$/.test(v)) return { kind: "link", text: v, href: `mailto:${v}` };
  if (system === "url") {
    const href = safeHttpUrl(v);
    return href ? { kind: "link", text: v, href } : null;
  }
  return null;
}

const TELECOM_COLS: readonly Col[] = [
  col("System", "system"),
  { label: "Value", keys: ["value"], cell: contactValueCell },
  col("Use", "use"),
  col("Rank", "rank"),
  col("Period", "period"),
];

const IDENTIFIER_COLS: readonly Col[] = [
  col("Type", "type"), col("Value", "value"), col("System", "system"),
  col("Use", "use"), col("Period", "period"), col("Assigner", "assigner"),
];

const COMMUNICATION_COLS: readonly Col[] = [col("Language", "language"), col("Preferred", "preferred")];

const QUALIFICATION_COLS: readonly Col[] = [
  col("Qualification", "code"), col("Status", "status"), col("Identifier", "identifier"),
  col("Period", "period"), col("Issuer", "issuer"),
];

const telecomTable = (ctx: DetailCtx) => tableSection(ctx, "telecom", "Contact points", TELECOM_COLS);
const identifierTable = (ctx: DetailCtx) => tableSection(ctx, "identifier", "Identifiers", IDENTIFIER_COLS);
const communicationTable = (ctx: DetailCtx) => tableSection(ctx, "communication", "Communication", COMMUNICATION_COLS);

/** Boolean flag column rendered as a pill when true (raw boolean kept). */
const flagCell =
  (text: string, tone: "muted" | "warn"): Col["cell"] =>
  (v) =>
    v === true ? { kind: "pill", text, tone, raw: true } : null;

/** Preferred display name: official/usual HumanName first, else the first non-old one. */
function personName(r: any): string {
  const names = arr(r?.name);
  const pick =
    names.find((n) => isObj(n) && n.use === "official") ??
    names.find((n) => isObj(n) && n.use === "usual") ??
    names.find((n) => isObj(n) && n.use !== "old") ??
    names[0];
  return humanNameText(pick);
}

const stringName = (r: any): string => (typeof r?.name === "string" ? r.name : "");

function npiOf(r: any): string {
  const id = arr(r?.identifier).find(
    (x) => isObj(x) && typeof x.system === "string" && x.system.includes("us-npi") && x.value != null,
  );
  return id ? String(id.value) : "";
}

/** Prefer an MRN-typed identifier (v2-0203 "MR"), else official/usual, else the first with a value. */
function primaryIdentifier(r: any): string {
  const ids = arr(r?.identifier).filter((x) => isObj(x) && x.value != null);
  const mrn = ids.find((x) => arr(x.type?.coding).some((c: any) => c?.code === "MR"));
  const id = mrn ?? ids.find((x) => x.use === "official" || x.use === "usual") ?? ids[0];
  if (!id) return "";
  const sys = String(id.system ?? "");
  const sl = systemLabel(sys);
  // Only well-known system labels (NPI, …): OIDs / URL tails add noise to a one-line headline.
  const known = sl && !sl.startsWith("OID ") && !sys.endsWith(sl) ? sl : "";
  const label = ccText(id.type) || known;
  return label ? `${label}: ${id.value}` : String(id.value);
}

const activeStatus = (r: any): StatusVM | undefined =>
  r?.active === false ? { text: "inactive", tone: "muted" } : undefined;

const activeFact = (ctx: DetailCtx): Fact | null =>
  ctx.fact("Active", "active", ctx.peek("active") === false ? "warn" : undefined);

/** Minimal / anonymised records (e.g. profile-only Patients) still get an explicit fact. */
function orPlaceholder(facts: Fact[]): Fact[] {
  return facts.length ? facts : [{ label: "Demographics", value: { kind: "text", text: "None recorded" }, tone: "muted" }];
}

/** US Core race / ethnicity: text sub-extension, else ombCategory/detailed displays. */
function usCoreCategoryText(ext: any): string {
  const subs = arr(ext?.extension);
  const t = subs.find((s) => s?.url === "text")?.valueString;
  if (typeof t === "string" && t) return t;
  return subs
    .filter((s) => s?.url === "ombCategory" || s?.url === "detailed")
    .map((s) => ccText(s.valueCoding))
    .filter(Boolean)
    .join(", ");
}

function usCoreFacts(ctx: DetailCtx): Fact[] {
  return [
    ...extFacts(ctx, "Race", "/StructureDefinition/us-core-race", { text: usCoreCategoryText }),
    ...extFacts(ctx, "Ethnicity", "/StructureDefinition/us-core-ethnicity", { text: usCoreCategoryText }),
    ...extFacts(ctx, "Birth sex", "/StructureDefinition/us-core-birthsex"),
    ...extFacts(ctx, "Gender identity", "/StructureDefinition/us-core-genderIdentity"),
  ];
}

/** SMART Health Cards genetic-pedigree extensions (lab.smarthealth.cards/StructureDefinition/pedigree-*). */
const PEDIGREE_BASE = "/StructureDefinition/pedigree-";
const PEDIGREE_LABELS: Record<string, string> = {
  "member-id": "Member ID", "display-label": "Pedigree label", "member-index": "Member index",
  "mother-index": "Mother index", "father-index": "Father index", "twin-group": "Twin group",
  monozygotic: "Monozygotic twin", "age-years": "Age", "recorded-date": "Recorded",
  proband: "Proband", counselor: "Counselor", indication: "Indication", "ancestry-notes": "Ancestry",
};

function pedigreeFacts(ctx: DetailCtx): Fact[] {
  const urls = [
    ...new Set(
      arr(ctx.resource?.extension)
        .filter((e) => isObj(e) && typeof e.url === "string" && e.url.includes(PEDIGREE_BASE))
        .map((e) => e.url as string),
    ),
  ];
  const order = Object.keys(PEDIGREE_LABELS);
  const suffix = (u: string) => u.slice(u.indexOf(PEDIGREE_BASE) + PEDIGREE_BASE.length);
  urls.sort((a, b) => {
    const ia = order.indexOf(suffix(a));
    const ib = order.indexOf(suffix(b));
    return (ia < 0 ? order.length : ia) - (ib < 0 ? order.length : ib);
  });
  const out: Fact[] = [];
  for (const url of urls) {
    const s = suffix(url);
    const label = PEDIGREE_LABELS[s] ?? humanizeKey(s.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
    out.push(...extFacts(ctx, label, url));
  }
  return out;
}

function pedigreeSection(ctx: DetailCtx): SectionVM | null {
  const facts = pedigreeFacts(ctx);
  return facts.length ? { title: "Pedigree", facts } : null;
}

/* ------------------------------------------------------------------------------------------ */
/* Patient                                                                                      */
/* ------------------------------------------------------------------------------------------ */

/**
 * Age in years at `deceasedDateTime` or today. Partial birth dates (YYYY / YYYY-MM) give "~N".
 * Omitted when deceased without a death date so a living age is never implied.
 */
function ageText(r: any): string {
  const birth = r?.birthDate;
  if (typeof birth !== "string") return "";
  const ref = typeof r.deceasedDateTime === "string" ? r.deceasedDateTime : undefined;
  if (!ref && r.deceasedBoolean === true) return "";
  const exact = computeAge(birth, ref);
  if (exact != null) return String(exact);
  const m = /^(\d{4})(-\d{2})?$/.exec(birth);
  if (!m) return "";
  const refYear = ref && /^\d{4}/.test(ref) ? Number(ref.slice(0, 4)) : new Date().getUTCFullYear();
  const approx = refYear - Number(m[1]);
  return approx >= 0 && approx <= 130 ? `~${approx}` : "";
}

/** Short label for a pedigree member (SHC genetic-pedigree), cheap for summaries. */
function pedigreeLabel(r: any): string {
  const exts = arr(r?.extension);
  const val = (s: string) => exts.find((e) => typeof e?.url === "string" && e.url.endsWith(PEDIGREE_BASE + s))?.valueString;
  return joinText(
    typeof val("display-label") === "string" && val("display-label"),
    typeof val("member-id") === "string" && val("member-id"),
  );
}

const patientTemplate: ResourceTemplate = {
  id: "patient",
  types: ["Patient"],
  summarize(ctx: SummaryCtx) {
    const r = ctx.resource;
    const title = personName(r) || primaryIdentifier(r) || "Unnamed patient";
    const deceased = r.deceasedBoolean === true || typeof r.deceasedDateTime === "string";
    const age = ageText(r);
    const headline = primaryIdentifier(r) || pedigreeLabel(r);
    return summary({
      title,
      subtitle: joinText(
        typeof r.gender === "string" && r.gender,
        age && `${age}y`,
        typeof r.birthDate === "string" && r.birthDate && `DOB ${r.birthDate}`,
      ),
      status: deceased
        ? {
            text: typeof r.deceasedDateTime === "string" ? `deceased ${dateText(r.deceasedDateTime)}` : "deceased",
            tone: "alert",
          }
        : activeStatus(r),
      headline: headline !== title ? headline : "",
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const facts: Fact[] = [];
    push(facts, ctx.fact("Name", "name"));
    if (typeof r.birthDate === "string" && r.birthDate) {
      ctx.take("birthDate");
      const age = ageText(r);
      const ageLabel = !age ? "" : typeof r.deceasedDateTime === "string" ? ` (died aged ${age})` : ` (age ${age})`;
      facts.push({
        label: "Birth date",
        value: { kind: "date", text: `${dateText(r.birthDate)}${ageLabel}`, iso: r.birthDate },
        path: "birthDate",
      });
    } else push(facts, ctx.fact("Birth date", "birthDate"));
    const deceasedTone = r.deceasedBoolean === true || r.deceasedDateTime ? "alert" : undefined;
    push(
      facts,
      ctx.fact("Gender", "gender"),
      ...usCoreFacts(ctx),
      ...choiceFacts(ctx, "Deceased", "deceased", deceasedTone),
      activeFact(ctx),
      ctx.fact("General practitioner", "generalPractitioner"),
      ctx.fact("Managing organization", "managingOrganization"),
      ctx.fact("Marital status", "maritalStatus"),
      ...choiceFacts(ctx, "Multiple birth", "multipleBirth"),
      ctx.fact("Address", "address"),
      ctx.fact("Photo", "photo"),
    );
    const sections = push<SectionVM>(
      [],
      pedigreeSection(ctx),
      identifierTable(ctx),
      telecomTable(ctx),
      communicationTable(ctx),
      tableSection(ctx, "contact", "Contacts", [
        col("Relationship", "relationship"),
        col("Name", "name", "additionalName"),
        col("Telecom", "telecom"),
        col("Address", "address", "additionalAddress"),
        col("Gender", "gender"),
        col("Organization", "organization"),
        col("Period", "period"),
      ]),
      tableSection(ctx, "link", "Links", [col("Linked record", "other"), col("Type", "type")]),
    );
    return { facts: orPlaceholder(facts), sections };
  },
};

/* ------------------------------------------------------------------------------------------ */
/* Practitioner                                                                                 */
/* ------------------------------------------------------------------------------------------ */

const practitionerTemplate: ResourceTemplate = {
  id: "practitioner",
  types: ["Practitioner"],
  summarize(ctx: SummaryCtx) {
    const r = ctx.resource;
    const npi = npiOf(r);
    return summary({
      title: personName(r) || (npi ? `NPI ${npi}` : "") || "Unnamed practitioner",
      subtitle: arr(r.qualification)
        .map((q) => ccText(q?.code))
        .filter(Boolean)
        .join(", "),
      status: activeStatus(r),
      headline: npi && `NPI ${npi}`,
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const npi = npiOf(r);
    const deceasedTone = r.deceasedBoolean === true || r.deceasedDateTime ? "alert" : undefined;
    const facts = push<Fact>(
      [],
      ctx.fact("Name", "name"),
      // NPI is surfaced as a top-line fact; the full identifier list is in the table below.
      npi ? { label: "NPI", value: { kind: "text", text: npi, mono: true }, path: "identifier" } : null,
      ctx.fact("Gender", "gender"),
      ctx.fact("Birth date", "birthDate"),
      activeFact(ctx),
      ...choiceFacts(ctx, "Deceased", "deceased", deceasedTone),
      ctx.fact("Address", "address"),
      ctx.fact("Photo", "photo"),
    );
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "qualification", "Qualifications", QUALIFICATION_COLS),
      telecomTable(ctx),
      identifierTable(ctx),
      communicationTable(ctx),
    );
    return { facts: orPlaceholder(facts), sections };
  },
};

/* ------------------------------------------------------------------------------------------ */
/* RelatedPerson                                                                                */
/* ------------------------------------------------------------------------------------------ */

const relatedPersonTemplate: ResourceTemplate = {
  id: "related-person",
  types: ["RelatedPerson"],
  summarize(ctx: SummaryCtx) {
    const r = ctx.resource;
    const rel = arr(r.relationship).map(ccText).filter(Boolean).join(", ");
    const title = personName(r) || rel || "Unnamed related person";
    const patient = r.patient ? ctx.resolve(r.patient) : null;
    const patientTitle = patient ? ctx.titleOf(patient) : typeof r.patient?.display === "string" ? r.patient.display : "";
    return summary({
      title,
      subtitle: rel !== title ? rel : "",
      status: activeStatus(r),
      date: dateOf(r.period),
      headline: patientTitle && `Related to ${patientTitle}`,
    });
  },
  detail(ctx) {
    const facts = push<Fact>(
      [],
      ctx.fact("Name", "name"),
      ctx.fact("Relationship", "relationship"),
      ctx.fact("Patient", "patient"),
      activeFact(ctx),
      ctx.fact("Period", "period"),
      ctx.fact("Gender", "gender"),
      ctx.fact("Birth date", "birthDate"),
      ctx.fact("Address", "address"),
      ctx.fact("Photo", "photo"),
    );
    const sections = push<SectionVM>([], telecomTable(ctx), identifierTable(ctx), communicationTable(ctx));
    return { facts: orPlaceholder(facts), sections };
  },
};

/* ------------------------------------------------------------------------------------------ */
/* Organization                                                                                 */
/* ------------------------------------------------------------------------------------------ */

const organizationTemplate: ResourceTemplate = {
  id: "organization",
  types: ["Organization"],
  summarize(ctx: SummaryCtx) {
    const r = ctx.resource;
    const type = arr(r.type).map(ccText).filter(Boolean).join(", ");
    const id = primaryIdentifier(r);
    const title = stringName(r) || id || type || "Unnamed organization";
    const alias = arr(r.alias).filter((a) => typeof a === "string" && a);
    return summary({
      title,
      subtitle: type !== title ? type : "",
      status: activeStatus(r),
      headline: alias.length ? alias.join(", ") : id !== title ? id : "",
    });
  },
  detail(ctx) {
    const facts = push<Fact>(
      [],
      ctx.fact("Name", "name"),
      ctx.fact("Alias", "alias"),
      ctx.fact("Type", "type"),
      activeFact(ctx),
      ctx.fact("Part of", "partOf"),
      textFact(ctx, "Description", "description"),
      ctx.fact("Address", "address"),
      ctx.fact("Endpoints", "endpoint"),
    );
    const sections = push<SectionVM>(
      [],
      identifierTable(ctx),
      telecomTable(ctx),
      tableSection(ctx, "contact", "Contacts", [
        col("Purpose", "purpose"),
        col("Name", "name"),
        col("Telecom", "telecom"),
        col("Address", "address"),
        col("Organization", "organization"),
        col("Period", "period"),
      ]),
      tableSection(ctx, "qualification", "Qualifications", QUALIFICATION_COLS),
    );
    return { facts: orPlaceholder(facts), sections };
  },
};

/* ------------------------------------------------------------------------------------------ */
/* Group                                                                                        */
/* ------------------------------------------------------------------------------------------ */

const groupTemplate: ResourceTemplate = {
  id: "group",
  types: ["Group"],
  summarize(ctx: SummaryCtx) {
    const r = ctx.resource;
    const type = typeof r.type === "string" ? r.type : "";
    const code = ccText(r.code);
    const title = stringName(r) || code || (type ? `${type} group` : "Unnamed group");
    const kind = r.actual === true ? "actual" : r.actual === false ? "definitional" : "";
    const membership = typeof r.membership === "string" ? r.membership : kind; // R5: membership
    const n = typeof r.quantity === "number" ? r.quantity : Array.isArray(r.member) ? r.member.length : null;
    return summary({
      title,
      subtitle: joinText(type, membership, code !== title && code),
      status: activeStatus(r),
      headline: n != null ? `${n} member${n === 1 ? "" : "s"}` : "",
    });
  },
  detail(ctx) {
    const facts = push<Fact>(
      [],
      ctx.fact("Name", "name"),
      ctx.fact("Type", "type"),
      ctx.fact("Actual", "actual"),
      ctx.fact("Membership", "membership"),
      ctx.fact("Code", "code"),
      ctx.fact("Quantity", "quantity"),
      ctx.fact("Managing entity", "managingEntity"),
      activeFact(ctx),
      textFact(ctx, "Description", "description"),
      ...pedigreeFacts(ctx),
    );
    const sections = push<SectionVM>(
      [],
      tableSection(ctx, "member", "Members", [
        col("Entity", "entity"),
        col("Period", "period"),
        { label: "Inactive", keys: ["inactive"], cell: flagCell("inactive", "muted") },
      ]),
      tableSection(ctx, "characteristic", "Characteristics", [
        col("Characteristic", "code"),
        col("Value", "value*"),
        { label: "Exclude", keys: ["exclude"], cell: flagCell("exclude", "warn") },
        col("Period", "period"),
      ]),
      identifierTable(ctx),
    );
    return { facts: orPlaceholder(facts), sections };
  },
};

export const peopleTemplates: ResourceTemplate[] = [
  patientTemplate,
  practitionerTemplate,
  relatedPersonTemplate,
  organizationTemplate,
  groupTemplate,
];
