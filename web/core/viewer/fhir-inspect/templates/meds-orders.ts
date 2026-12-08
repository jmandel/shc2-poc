/**
 * web/core/viewer/fhir-inspect/templates/meds-orders.ts — Resource-card templates for
 * medications, immunizations, orders, procedures, vision prescriptions and devices:
 * Medication, MedicationRequest, MedicationStatement, Immunization, ServiceRequest, Procedure,
 * VisionPrescription, Device, DeviceUseStatement (R4) / DeviceUsage (R5). R4 and R5 element
 * names are both handled (medication[x] vs medication CodeableReference, reasonCode/Reference
 * vs reason, …).
 *
 * Built on template-kit.ts, so all rendering is lossless: tables take their whole array path,
 * and row keys that have no column go to an "Other" column.
 *
 * Pure TS: ZERO React, ZERO DOM, ZERO HTML strings.
 */
import { ccText, dateOf, dosageText, isEmpty, isObj, quantityText, rangeText, statusVM } from "../datatypes.ts";
import {
  arr,
  choiceFacts,
  choiceOf,
  codeGroup,
  codeableRefFact,
  col,
  extFacts,
  fmtOpts,
  joinText,
  mergeValues,
  notesFact,
  objectFacts,
  push,
  statusFact,
  summary,
  tableSection,
  textStruct,
  type Col,
} from "../template-kit.ts";
import type { DetailCtx, Fact, FactValue, ResourceTemplate, SummaryCtx } from "../types.ts";

const first = (v: unknown): any => (Array.isArray(v) ? v[0] : v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const status = (ctx: DetailCtx) => statusFact(ctx, "Status", "status");
const facts = (ctx: DetailCtx, pairs: ReadonlyArray<readonly [string, string]>) => ctx.facts(pairs);

/** doNotPerform: true → prominent alert pill (raw kept); false → plain boolean fact. */
function doNotPerformFact(ctx: DetailCtx): Fact | null {
  if (ctx.peek("doNotPerform") !== true) return ctx.fact("Do not perform", "doNotPerform");
  ctx.take("doNotPerform");
  const value: FactValue = { kind: "pill", text: "Do not perform", tone: "alert", raw: true };
  return { label: "Do not perform", value, path: "doNotPerform", tone: "alert" };
}

/** Title of a referenced resource (summary-safe), falling back to Reference.display. */
function refTitle(ctx: SummaryCtx, ref: unknown, container: any): string {
  if (!isObj(ref)) return "";
  const target = ctx.resolve(ref, container);
  const t = target ? ctx.titleOf(target) : "";
  return t && t !== target?.resourceType ? t : str(ref.display);
}

/** R5 CodeableReference ({concept, reference}) vs R4 CodeableConcept / Reference. */
const isCodeableRef = (v: unknown): v is { concept?: any; reference?: any } => isObj(v) && (isObj(v.concept) || isObj(v.reference));

/** One fact for a CodeableReference element (R5) or a plain value (R4). */
function codeableRefOrValue(ctx: DetailCtx, label: string, path: string): Fact[] {
  if (!isCodeableRef(ctx.peek(path))) return push([], ctx.fact(label, path));
  return push([], ctx.fact(label, `${path}.concept`), ctx.fact(label, `${path}.reference`));
}

/* ---------------------------------- medication helpers ---------------------------------- */

const medConcept = (r: any) => r?.medicationCodeableConcept ?? (isCodeableRef(r?.medication) ? r.medication.concept : undefined);
const medReference = (r: any) => r?.medicationReference ?? (isCodeableRef(r?.medication) ? r.medication.reference : undefined);
const medName = (ctx: SummaryCtx, r: any) => ccText(medConcept(r)) || refTitle(ctx, medReference(r), r);
/** Group by the medication code (inline concept, else the referenced Medication.code). */
const medGroup = (ctx: SummaryCtx, r: any) =>
  codeGroup(medConcept(r) ?? (isObj(medReference(r)) ? ctx.resolve(medReference(r), r)?.code : undefined));

function medicationFacts(ctx: DetailCtx): Fact[] {
  const out = facts(ctx, [["Medication", "medicationCodeableConcept"], ["Medication", "medicationReference"]]);
  return [...out, ...codeableRefOrValue(ctx, "Medication", "medication")];
}

const ratioText = (r: any): string =>
  isObj(r) && (r.numerator || r.denominator)
    ? `${quantityText(r.numerator) || "?"}${r.denominator ? ` / ${quantityText(r.denominator)}` : ""}`
    : "";

/** Text for a doseAndRate item: "1 tablet · rate 5 mL/h". */
function doseRateText(dr: any): string {
  if (!isObj(dr)) return "";
  const rate = quantityText(dr.rateQuantity) || rangeText(dr.rateRange) || ratioText(dr.rateRatio);
  return joinText(ccText(dr.type), quantityText(dr.doseQuantity) || rangeText(dr.doseRange), rate && `rate ${rate}`);
}

const DOSAGE_COLS: Col[] = [
  col("#", "sequence"),
  col("Instructions", "text"),
  { label: "Dose / rate", keys: ["doseAndRate"], cell: (v, _k, _r, o) => mergeValues(arr(v).map((dr) => textStruct(dr, doseRateText(dr), o))) },
  col("Timing", "timing"),
  col("As needed", "asNeeded*"),
  col("Route", "route"),
  col("Site", "site"),
  col("Method", "method"),
  col("Max / period", "maxDosePerPeriod"),
  col("Max / administration", "maxDosePerAdministration"),
  col("Max / lifetime", "maxDosePerLifetime"),
  col("Additional instruction", "additionalInstruction"),
  col("Patient instruction", "patientInstruction"),
];

function dosageHeadline(list: unknown): string {
  const ds = arr(list);
  const t = ds.length ? dosageText(ds[0]) : "";
  return t && ds.length > 1 ? `${t} (+${ds.length - 1} more)` : t;
}

/** mCODE procedure-intent (on MedicationRequest / MedicationStatement / Procedure). */
const MCODE_INTENT = "mcode-procedure-intent";
const PERFORMER_COLS = [col("Function", "function"), col("Actor", "actor"), col("On behalf of", "onBehalfOf"), col("Period", "period")];

/* ---------------------------------- Medication ------------------------------------------ */

const medicationTemplate: ResourceTemplate = {
  id: "medication",
  types: ["Medication"],
  summarize(ctx) {
    const r = ctx.resource;
    const ings = arr(r.ingredient).map((i) =>
      [ccText(i?.itemCodeableConcept ?? i?.item), ratioText(i?.strength ?? i?.strengthRatio) || quantityText(i?.strengthQuantity)]
        .filter(Boolean)
        .join(" "),
    );
    return summary({
      title: ccText(r.code) || str(first(r.identifier)?.value) || "Medication product",
      subtitle: ccText(r.form ?? r.doseForm),
      headline: ings.filter(Boolean).join(" + "),
      status: statusVM(r.status),
      date: dateOf(r.batch?.expirationDate),
      group: codeGroup(r.code),
    });
  },
  detail(ctx) {
    const out = push(facts(ctx, [["Medication", "code"], ["Form", "form"], ["Dose form", "doseForm"]]), status(ctx));
    out.push(...facts(ctx, [["Amount", "amount"], ["Total volume", "totalVolume"], ["Manufacturer", "manufacturer"], ["Marketing authorization holder", "marketingAuthorizationHolder"]]));
    out.push(...objectFacts(ctx, "batch", [["Lot", "lotNumber"], ["Expires", "expirationDate"]]));
    const ing = tableSection(ctx, "ingredient", "Ingredients", [col("Ingredient", "item*"), col("Strength", "strength*"), col("Active", "isActive")]);
    return { facts: out, sections: push([], ing) };
  },
};

/* ---------------------------------- MedicationRequest ----------------------------------- */

const medicationRequestTemplate: ResourceTemplate = {
  id: "medication-request",
  types: ["MedicationRequest"],
  summarize(ctx) {
    const r = ctx.resource;
    return summary({
      title: medName(ctx, r) || "Medication request",
      subtitle: joinText(r.doNotPerform === true && "Do not perform", str(r.intent), ccText(first(r.category))),
      status: statusVM(r.status),
      date: dateOf(r.authoredOn),
      headline: dosageHeadline(r.dosageInstruction),
      group: medGroup(ctx, r),
    });
  },
  detail(ctx) {
    const out = push([], doNotPerformFact(ctx), ...medicationFacts(ctx), status(ctx));
    out.push(...facts(ctx, [["Status reason", "statusReason"], ["Intent", "intent"], ["Priority", "priority"], ["Category", "category"], ["Authored", "authoredOn"], ["Requester", "requester"]]));
    push(out, codeableRefFact(ctx, "Reason", "reason"), ...extFacts(ctx, "Intent (mCODE)", MCODE_INTENT));
    out.push(...facts(ctx, [["Course of therapy", "courseOfTherapyType"], ["Performer", "performer"], ["Performer type", "performerType"]]));
    out.push(...choiceFacts(ctx, "Reported", "reported"), ...facts(ctx, [["Recorder", "recorder"], ["Substitution", "substitution"]]));
    push(out, notesFact(ctx));
    const dispense = objectFacts(ctx, "dispenseRequest", [
      ["Quantity", "quantity"], ["Expected supply", "expectedSupplyDuration"], ["Refills allowed", "numberOfRepeatsAllowed"],
      ["Valid", "validityPeriod"], ["Initial fill", "initialFill"], ["Interval", "dispenseInterval"],
      ["Dispenser", "performer"], ["Dispenser", "dispenser"],
    ]);
    return {
      facts: out,
      sections: push(
        [],
        tableSection(ctx, "dosageInstruction", "Dosage instructions", DOSAGE_COLS),
        dispense.length ? { title: "Dispense request", facts: dispense } : null,
      ),
    };
  },
};

/* ---------------------------------- MedicationStatement --------------------------------- */

const medicationStatementTemplate: ResourceTemplate = {
  id: "medication-statement",
  types: ["MedicationStatement"],
  summarize(ctx) {
    const r = ctx.resource;
    return summary({
      title: medName(ctx, r) || "Medication statement",
      subtitle: ccText(first(r.category)),
      status: statusVM(r.status),
      date: dateOf(choiceOf(r, "effective")) ?? dateOf(r.dateAsserted),
      headline: dosageHeadline(r.dosage),
      group: medGroup(ctx, r),
    });
  },
  detail(ctx) {
    const out = push([], ...medicationFacts(ctx), status(ctx), ctx.fact("Status reason", "statusReason"));
    out.push(...choiceFacts(ctx, "Effective", "effective"), ...facts(ctx, [["Adherence", "adherence"]]));
    push(out, codeableRefFact(ctx, "Reason", "reason"), ...extFacts(ctx, "Intent (mCODE)", MCODE_INTENT));
    out.push(...facts(ctx, [["Category", "category"], ["Asserted", "dateAsserted"], ["Information source", "informationSource"], ["Based on", "basedOn"], ["Part of", "partOf"], ["Dosage (rendered)", "renderedDosageInstruction"]]));
    push(out, notesFact(ctx));
    return { facts: out, sections: push([], tableSection(ctx, "dosage", "Dosage", DOSAGE_COLS)) };
  },
};

/* ---------------------------------- Immunization ---------------------------------------- */

function doseOf(pa: any): string {
  const n = choiceOf(pa, "doseNumber");
  const of = choiceOf(pa, "seriesDoses");
  return n == null ? "" : of != null ? `Dose ${n} of ${of}` : `Dose ${n}`;
}

const immunizationTemplate: ResourceTemplate = {
  id: "immunization",
  types: ["Immunization"],
  summarize(ctx) {
    const r = ctx.resource;
    const s = statusVM(r.status);
    const occ = choiceOf(r, "occurrence");
    const d = dateOf(occ) ?? dateOf(r.recorded);
    return summary({
      title: ccText(r.vaccineCode) || "Vaccination",
      subtitle: ccText(first(first(r.protocolApplied)?.targetDisease)),
      status: s?.text === "not-done" ? { ...s, tone: "warn" } : s,
      date: d,
      headline: joinText(doseOf(first(r.protocolApplied)), r.lotNumber && `Lot ${r.lotNumber}`, typeof occ === "string" && !d && occ),
      group: codeGroup(r.vaccineCode),
    });
  },
  detail(ctx) {
    const r = ctx.resource;
    const out = push([], ctx.fact("Vaccine", "vaccineCode"), status(ctx), ctx.fact("Status reason", "statusReason", r.status === "not-done" ? "warn" : undefined));
    out.push(...choiceFacts(ctx, "Given", "occurrence"));
    out.push(...facts(ctx, [["Dose", "doseQuantity"], ["Lot", "lotNumber"], ["Expires", "expirationDate"], ["Manufacturer", "manufacturer"], ["Site", "site"], ["Route", "route"]]));
    push(out, ctx.fact("Subpotent", "isSubpotent", r.isSubpotent === true ? "warn" : undefined), ctx.fact("Subpotent reason", "subpotentReason"));
    push(out, codeableRefFact(ctx, "Reason", "reason"), ctx.fact("Location", "location"), ctx.fact("Primary source", "primarySource"));
    out.push(...choiceFacts(ctx, "Information source", "informationSource"), ...choiceFacts(ctx, "Report origin", "reportOrigin"));
    out.push(...facts(ctx, [["Recorded", "recorded"], ["Funding source", "fundingSource"], ["Program eligibility", "programEligibility"]]));
    push(out, notesFact(ctx));
    const sections = push(
      [],
      tableSection(ctx, "performer", "Performers", PERFORMER_COLS),
      tableSection(ctx, "protocolApplied", "Protocol applied", [
        col("Series", "series"), col("Dose #", "doseNumber*"), col("Series doses", "seriesDoses*"),
        col("Target disease", "targetDisease"), col("Authority", "authority"),
      ]),
      tableSection(ctx, "reaction", "Reactions", [col("Date", "date"), col("Reaction", "detail", "manifestation"), col("Reported", "reported")], { tone: "warn" }),
    );
    return { facts: out, sections };
  },
};

/* ---------------------------------- ServiceRequest -------------------------------------- */

const serviceRequestTemplate: ResourceTemplate = {
  id: "service-request",
  types: ["ServiceRequest"],
  summarize(ctx) {
    const r = ctx.resource;
    const detail = arr(r.orderDetail)
      .map((o) => ccText(o) || arr(o?.parameter).map((p) => ccText(p?.code)).filter(Boolean).join(", "))
      .filter(Boolean)
      .join(", ");
    return summary({
      title: ccText(r.code) || ccText(first(r.category)) || "Service request",
      subtitle: joinText(ccText(first(r.category)), str(r.intent)),
      status: statusVM(r.status),
      date: dateOf(choiceOf(r, "occurrence")) ?? dateOf(r.authoredOn),
      headline: joinText(r.doNotPerform === true && "Do not perform", detail),
      group: codeGroup(r.code),
    });
  },
  detail(ctx) {
    const out = push([], doNotPerformFact(ctx), ctx.fact("Order", "code"), status(ctx));
    out.push(...facts(ctx, [["Intent", "intent"], ["Priority", "priority"], ["Category", "category"], ["Order detail", "orderDetail"]]));
    out.push(...choiceFacts(ctx, "Quantity", "quantity"), ...choiceFacts(ctx, "Occurrence", "occurrence"), ...choiceFacts(ctx, "As needed", "asNeeded"));
    out.push(...facts(ctx, [["Authored", "authoredOn"], ["Requester", "requester"], ["Performer type", "performerType"], ["Performer", "performer"]]));
    push(out, codeableRefFact(ctx, "Reason", "reason"));
    out.push(...facts(ctx, [["Body site", "bodySite"], ["Body structure", "bodyStructure"]]), ...choiceFacts(ctx, "Location", "location"));
    out.push(...facts(ctx, [["Specimen", "specimen"], ["Supporting info", "supportingInfo"], ["Based on", "basedOn"], ["Replaces", "replaces"]]));
    push(out, notesFact(ctx), ctx.fact("Patient instruction", "patientInstruction"));
    return { facts: out, sections: [] };
  },
};

/* ---------------------------------- Procedure ------------------------------------------- */

const procedureTemplate: ResourceTemplate = {
  id: "procedure",
  types: ["Procedure"],
  summarize(ctx) {
    const r = ctx.resource;
    const when = choiceOf(r, "performed") ?? choiceOf(r, "occurrence");
    const d = dateOf(when) ?? dateOf(r.recorded);
    return summary({
      title: ccText(r.code) || ccText(first(r.category)) || "Procedure (uncoded)",
      subtitle: joinText(ccText(first(r.category)), ccText(first(r.bodySite))),
      status: statusVM(r.status),
      date: d,
      headline: ccText(r.outcome) || (typeof when === "string" && !d ? when : ""),
      group: codeGroup(r.code),
    });
  },
  detail(ctx) {
    const out = push([], ctx.fact("Procedure", "code"), status(ctx), ctx.fact("Status reason", "statusReason"));
    out.push(...choiceFacts(ctx, "Performed", "performed"), ...choiceFacts(ctx, "Performed", "occurrence"));
    out.push(...facts(ctx, [["Category", "category"], ["Body site", "bodySite"], ["Outcome", "outcome"]]));
    push(out, codeableRefFact(ctx, "Reason", "reason"), ...extFacts(ctx, "Intent (mCODE)", MCODE_INTENT));
    out.push(...facts(ctx, [["Location", "location"], ["Recorder", "recorder"], ["Asserter", "asserter"]]), ...choiceFacts(ctx, "Reported", "reported"));
    out.push(...facts(ctx, [["Recorded", "recorded"], ["Complication", "complication"], ["Complication", "complicationDetail"], ["Follow-up", "followUp"], ["Report", "report"], ["Focal device", "focalDevice"]]));
    out.push(...facts(ctx, [["Used", "usedCode"], ["Used", "usedReference"], ["Used", "used"], ["Based on", "basedOn"], ["Part of", "partOf"]]));
    push(out, notesFact(ctx));
    const radiotherapy = [
      ...extFacts(ctx, "Sessions", "mcode-radiotherapy-sessions"),
      ...extFacts(ctx, "Modality & technique", "mcode-radiotherapy-modality-and-technique", {
        subLabels: { "mcode-radiotherapy-modality": "Modality", "mcode-radiotherapy-technique": "Technique" },
      }),
      ...extFacts(ctx, "Dose delivered", "mcode-radiotherapy-dose-delivered-to-volume", {
        subLabels: { volume: "Volume", totalDoseDelivered: "Total dose", fractionsDelivered: "Fractions" },
      }),
    ];
    const sections = push(
      [],
      tableSection(ctx, "performer", "Performers", PERFORMER_COLS),
      radiotherapy.length ? { title: "Radiotherapy (mCODE)", facts: radiotherapy } : null,
    );
    return { facts: out, sections };
  },
};

/* ---------------------------------- VisionPrescription ---------------------------------- */

const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}`;

/** Optical power column: explicit sign and 2 decimals (+1.25 / -2.00); raw number kept. */
const dioptersCol = (label: string, key: string): Col => ({
  label,
  keys: [key],
  cell: (v) => (typeof v === "number" ? { kind: "number", text: signed(v), value: v } : null),
});

const LENS_COLS: Col[] = [
  col("Product", "product"),
  col("Eye", "eye"),
  dioptersCol("Sphere", "sphere"),
  dioptersCol("Cylinder", "cylinder"),
  { label: "Axis", keys: ["axis"], cell: (v) => (typeof v === "number" ? { kind: "number", text: `${v}°`, value: v } : null) },
  {
    label: "Prism",
    keys: ["prism"],
    cell: (v, _k, _r, o) => mergeValues(arr(v).map((p) => textStruct(p, isObj(p) && p.amount != null ? `${p.amount}Δ ${str(p.base)}`.trim() : "", o))),
  },
  dioptersCol("Add", "add"),
  dioptersCol("Power", "power"),
  col("Back curve", "backCurve"),
  col("Diameter", "diameter"),
  col("Duration", "duration"),
  col("Color", "color"),
  col("Brand", "brand"),
  { label: "Note", keys: ["note"], cell: (v, _k, _r, o) => mergeValues(arr(v).map((n) => textStruct(n, str(n?.text), o, "note"))) },
];

const visionPrescriptionTemplate: ResourceTemplate = {
  id: "vision-prescription",
  types: ["VisionPrescription"],
  summarize(ctx) {
    const r = ctx.resource;
    const lenses = arr(r.lensSpecification).filter(isObj);
    const product = ccText(first(lenses)?.product);
    const eyeLine = (l: any) =>
      `${(str(l.eye) || "?").charAt(0).toUpperCase()}: ${typeof l.sphere === "number" ? signed(l.sphere) : ""}` +
      `${typeof l.cylinder === "number" ? ` ${signed(l.cylinder)}` : ""}${l.axis != null ? ` × ${l.axis}°` : ""}`;
    return summary({
      title: product ? `Vision prescription · ${product}` : "Vision prescription",
      status: statusVM(r.status),
      date: dateOf(r.dateWritten) ?? dateOf(r.created),
      headline: lenses.map(eyeLine).join(" · "),
    });
  },
  detail(ctx) {
    const out = push([], status(ctx), ctx.fact("Written", "dateWritten"));
    out.push(...extFacts(ctx, "Expires", "visionprescription-expirationDate"), ...extFacts(ctx, "Expires", "rx-expiration"));
    out.push(...facts(ctx, [["Prescriber", "prescriber"], ["Created", "created"], ["Encounter", "encounter"]]));
    return { facts: out, sections: push([], tableSection(ctx, "lensSpecification", "Lens specification", LENS_COLS)) };
  },
};

/* ---------------------------------- Device ---------------------------------------------- */

/** Best device name: R4 deviceName[].name / R5 name[].value, else type, model or UDI. */
function deviceName(r: any): string {
  for (const n of arr(r?.deviceName)) if (str(n?.name)) return n.name;
  for (const n of arr(r?.name)) if (str(n?.value)) return n.value;
  return str(r?.name) || ccText(first(r?.type)) || str(r?.modelNumber) || str(first(r?.udiCarrier)?.carrierHRF);
}

/** Fact over a repeating element whose items render as `text` + full struct facts. */
function textListFact(ctx: DetailCtx, label: string, path: string, text: (o: any) => string): Fact | null {
  const items = arr(ctx.peek(path)).filter((x) => !isEmpty(x));
  if (items.length === 0 || !items.every(isObj)) return ctx.fact(label, path);
  ctx.take(path);
  const value = mergeValues(items.map((o) => textStruct(o, text(o), fmtOpts(ctx, path))));
  return value ? { label, value, path } : null;
}

const deviceTemplate: ResourceTemplate = {
  id: "device",
  types: ["Device"],
  summarize(ctx) {
    const r = ctx.resource;
    const title = deviceName(r) || "Device (unnamed)";
    const type = ccText(first(r.type));
    return summary({
      title,
      subtitle: joinText(type !== title && type, str(r.manufacturer) || str(r.manufacturer?.display)),
      status: statusVM(r.status),
      date: dateOf(r.manufactureDate),
      headline: joinText(r.modelNumber && `Model ${r.modelNumber}`, r.serialNumber && `SN ${r.serialNumber}`),
      group: codeGroup(first(r.type)),
    });
  },
  detail(ctx) {
    const out = push(
      [],
      textListFact(ctx, "Name", "deviceName", (n) => joinText(str(n.name), n.type && `(${n.type})`)),
      textListFact(ctx, "Name", "name", (n) => joinText(str(n.value), n.type && `(${ccText(n.type) || n.type})`)),
      ctx.fact("Type", "type"),
      status(ctx),
    );
    out.push(...facts(ctx, [["Status reason", "statusReason"], ["Availability", "availabilityStatus"], ["Manufacturer", "manufacturer"], ["Model", "modelNumber"], ["Part number", "partNumber"], ["Serial number", "serialNumber"]]));
    push(out, textListFact(ctx, "UDI", "udiCarrier", (u) => str(u.carrierHRF) || str(u.deviceIdentifier)));
    out.push(...facts(ctx, [["Lot", "lotNumber"], ["Manufactured", "manufactureDate"], ["Expires", "expirationDate"], ["Distinct identifier", "distinctIdentifier"]]));
    out.push(...facts(ctx, [["Patient", "patient"], ["Owner", "owner"], ["Location", "location"], ["Parent", "parent"], ["Safety", "safety"], ["URL", "url"]]));
    push(out, notesFact(ctx));
    const sections = push(
      [],
      tableSection(ctx, "version", "Versions", [col("Type", "type"), col("Component", "component"), col("Value", "value"), col("Installed", "installDate")]),
      tableSection(ctx, "property", "Properties", [col("Property", "type"), col("Value", "value*")]),
      tableSection(ctx, "specialization", "Specializations", [col("System", "systemType"), col("Version", "version")]),
    );
    return { facts: out, sections };
  },
};

/* ---------------------------------- DeviceUseStatement / DeviceUsage -------------------- */

const deviceUseTemplate: ResourceTemplate = {
  id: "device-use",
  types: ["DeviceUseStatement", "DeviceUsage"],
  summarize(ctx) {
    const r = ctx.resource;
    const dev = r.device;
    const title = isCodeableRef(dev) ? ccText(dev.concept) || refTitle(ctx, dev.reference, r) : refTitle(ctx, dev, r);
    return summary({
      title: title || "Device use",
      subtitle: "Device use",
      status: statusVM(r.status),
      date: dateOf(choiceOf(r, "timing")) ?? dateOf(r.recordedOn) ?? dateOf(r.dateAsserted),
      headline: ccText(r.bodySite) || ccText(first(r.reasonCode ?? r.reason)),
    });
  },
  detail(ctx) {
    const out = push([], ...codeableRefOrValue(ctx, "Device", "device"), status(ctx), ...choiceFacts(ctx, "Timing", "timing"));
    push(out, ctx.fact("Body site", "bodySite"), codeableRefFact(ctx, "Reason", "reason"));
    out.push(...facts(ctx, [["Usage status", "usageStatus"], ["Usage reason", "usageReason"], ["Adherence", "adherence"], ["Recorded", "recordedOn"], ["Asserted", "dateAsserted"]]));
    out.push(...facts(ctx, [["Source", "source"], ["Information source", "informationSource"], ["Derived from", "derivedFrom"], ["Based on", "basedOn"]]));
    push(out, notesFact(ctx));
    return { facts: out, sections: [] };
  },
};

export const medsOrdersTemplates: ResourceTemplate[] = [
  medicationTemplate,
  medicationRequestTemplate,
  medicationStatementTemplate,
  immunizationTemplate,
  serviceRequestTemplate,
  procedureTemplate,
  visionPrescriptionTemplate,
  deviceTemplate,
  deviceUseTemplate,
];
