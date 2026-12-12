// Sender-side budget steps for `ips-full` (`IpsFullModel`: `{ bundle?, shlink? }`).
// Pure, deterministic, and idempotent; never mutates input card contents.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  CodeableConcept,
  Coding,
  CompositionSection,
  ConditionClinicalStatus,
  IpsFullModel,
  MedicationRequestStatus,
  MedicationStatementStatus,
  Shc2IpsBundle,
  Shc2IpsBundleEntry,
  Shc2IpsComposition,
  Shc2IpsCondition,
  Shc2IpsConsent,
  Shc2IpsImmunization,
  Shc2IpsMedicationRequest,
  Shc2IpsMedicationStatement,
  Shc2IpsObservation,
  Shc2IpsResource,
} from "./types.ts";

const SHC2_IPS_BUNDLE_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle";
const LOINC_SYSTEM = "http://loinc.org";
const SNOMED_SYSTEM = "http://snomed.info/sct";
const ATC_SYSTEM = "http://www.whocc.no/atc";
const RXNORM_SYSTEM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const CVX_SYSTEM = "http://hl7.org/fhir/sid/cvx";
const UCUM_SYSTEM = "http://unitsofmeasure.org";
const ICD10CM_SYSTEM = "http://hl7.org/fhir/sid/icd-10-cm";
const EDQM_SYSTEM = "http://standardterms.edqm.eu";
const HCPCS_SYSTEM = "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets";
const IPS_ABSENT_SYSTEM = "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips";
const V3_INTERP_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
const V3_ACT_CODE_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ActCode";
const CONSENT_CAT_SYSTEM = "http://terminology.hl7.org/CodeSystem/consentcategorycodes";
const CONSENT_ACTION_SYSTEM = "http://terminology.hl7.org/CodeSystem/consentaction";
const OBS_CAT_SYSTEM = "http://terminology.hl7.org/CodeSystem/observation-category";
const OBS_VAL_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
const LIST_EMPTY_SYSTEM = "http://terminology.hl7.org/CodeSystem/list-empty-reason";
const DEFAULT_AD_POLICY_TEXT = "Advance directive on file";
const UUID_V5_RE =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CANONICAL_PRIORITY_CLINICAL: readonly string[] = [
  SNOMED_SYSTEM,
  LOINC_SYSTEM,
  ATC_SYSTEM,
  RXNORM_SYSTEM,
  CVX_SYSTEM,
  UCUM_SYSTEM,
  V3_INTERP_SYSTEM,
];

const CANONICAL_PRIORITY_OBS_CODE: readonly string[] = [
  LOINC_SYSTEM,
  SNOMED_SYSTEM,
  ATC_SYSTEM,
  RXNORM_SYSTEM,
  CVX_SYSTEM,
  UCUM_SYSTEM,
  V3_INTERP_SYSTEM,
];

const CANONICAL_INTERNATIONAL_SYSTEMS: ReadonlySet<string> = new Set([
  SNOMED_SYSTEM,
  LOINC_SYSTEM,
  RXNORM_SYSTEM,
  ICD10CM_SYSTEM,
  ATC_SYSTEM,
  EDQM_SYSTEM,
  UCUM_SYSTEM,
  CVX_SYSTEM,
  HCPCS_SYSTEM,
  IPS_ABSENT_SYSTEM,
  V3_INTERP_SYSTEM,
  V3_ACT_CODE_SYSTEM,
  CONSENT_CAT_SYSTEM,
  CONSENT_ACTION_SYSTEM,
]);

const ACTIVE_PROBLEM_STATUSES: ReadonlySet<ConditionClinicalStatus> = new Set([
  "active",
  "recurrence",
  "relapse",
]);

const EXCLUDED_PROBLEM_VERIFICATION_STATUSES: ReadonlySet<string> = new Set([
  "entered-in-error",
  "refuted",
]);

const ACTIVE_MEDICATION_STATUSES: ReadonlySet<MedicationStatementStatus | MedicationRequestStatus> = new Set([
  "active",
  "intended",
  "on-hold",
]);

function cloneModel(model: IpsFullModel): IpsFullModel {
  return structuredClone(model);
}

function getBundle(model: IpsFullModel): Shc2IpsBundle | undefined {
  return "bundle" in model ? model.bundle : undefined;
}

function normalizeText(s: string): string {
  return s.trim().toLowerCase();
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function conceptNarrativeLabel(cc: CodeableConcept | undefined): string {
  if (!cc) return "";
  if (typeof cc.text === "string" && cc.text.length > 0) return cc.text;
  const c0 = cc.coding?.[0];
  if (c0) {
    if (typeof c0.display === "string" && c0.display.length > 0) return c0.display;
    if (typeof c0.code === "string" && c0.code.length > 0) return c0.code;
  }
  return "";
}

function entryNarrativeLabel(entries: Shc2IpsBundleEntry[], refStr: string): string {
  const idx = resolveEntryIndex(entries, refStr);
  const r = idx >= 0 ? entries[idx]!.resource : undefined;
  if (!r) return "";
  switch (r.resourceType) {
    case "AllergyIntolerance":
    case "Condition":
    case "Procedure":
    case "Observation":
    case "Flag":
      return conceptNarrativeLabel(r.code);
    case "Immunization":
      return conceptNarrativeLabel(r.vaccineCode);
    case "MedicationStatement":
    case "MedicationRequest": {
      if (r.medicationCodeableConcept) return conceptNarrativeLabel(r.medicationCodeableConcept);
      const mref = r.medicationReference?.reference;
      if (mref) {
        const midx = resolveEntryIndex(entries, mref);
        const mr = midx >= 0 ? entries[midx]!.resource : undefined;
        if (mr && mr.resourceType === "Medication") return conceptNarrativeLabel(mr.code);
      }
      return "";
    }
    case "DeviceUseStatement": {
      const dref = r.device?.reference;
      if (dref) {
        const didx = resolveEntryIndex(entries, dref);
        const dr = didx >= 0 ? entries[didx]!.resource : undefined;
        if (dr && dr.resourceType === "Device") return conceptNarrativeLabel(dr.type);
      }
      return "";
    }
    case "Consent":
      return conceptNarrativeLabel(r.category?.[0]);
    default:
      return "";
  }
}

/**
 * Re-sync generated Composition.section[].text narratives with the current entries after a
 * budget step drops concepts or prunes resources, so narratives remain clinically truthful
 * (never retaining dropped items).
 */
function refreshGeneratedSectionNarratives(bundle: Shc2IpsBundle): void {
  const comp = findComposition(bundle);
  if (!comp || !Array.isArray(comp.section)) return;
  for (const sec of comp.section) {
    if (sec.text?.status !== "generated" || !Array.isArray(sec.entry) || sec.entry.length === 0) {
      continue;
    }
    let items = "";
    for (const ref of sec.entry) {
      items += `<li>${xmlEscape(entryNarrativeLabel(bundle.entry, ref.reference))}</li>`;
    }
    sec.text = {
      status: "generated",
      div: `<div xmlns="http://www.w3.org/1999/xhtml"><ul>${items}</ul></div>`,
    };
  }
}

function clearDerivedUuidV5Identifier(bundle: Shc2IpsBundle): void {
  if (
    bundle.identifier &&
    bundle.identifier.system === "urn:ietf:rfc:3986" &&
    UUID_V5_RE.test(bundle.identifier.value)
  ) {
    delete bundle.identifier;
  }
  refreshGeneratedSectionNarratives(bundle);
}

function stampSubsettedTag(bundle: Shc2IpsBundle): void {
  const tag = {
    system: OBS_VAL_SYSTEM as "http://terminology.hl7.org/CodeSystem/v3-ObservationValue",
    code: "SUBSETTED" as const,
    display: "subsetted" as const,
  };
  if (!bundle.meta) {
    bundle.meta = {
      profile: [SHC2_IPS_BUNDLE_PROFILE],
      tag: [tag],
    };
  } else {
    bundle.meta.tag = [tag];
  }
}

function resolveEntryIndex(entries: Shc2IpsBundleEntry[], ref: string): number {
  for (let i = 0; i < entries.length; i++) {
    if (entries[i]!.fullUrl === ref) return i;
  }
  const slash = ref.indexOf("/");
  if (slash > 0 && !ref.includes(":")) {
    const rt = ref.slice(0, slash);
    const id = ref.slice(slash + 1);
    for (let i = 0; i < entries.length; i++) {
      const r = entries[i]!.resource;
      if (r.resourceType === rt && r.id === id) return i;
    }
  }
  return -1;
}

function findComposition(bundle: Shc2IpsBundle): Shc2IpsComposition | undefined {
  const first = bundle.entry[0]?.resource;
  if (first && first.resourceType === "Composition") return first;
  for (const e of bundle.entry) {
    if (e.resource.resourceType === "Composition") return e.resource;
  }
  return undefined;
}

function findSection(comp: Shc2IpsComposition, loincCode: string): CompositionSection | undefined {
  return comp.section.find((sec) =>
    sec.code.coding?.some((c) => (!c.system || c.system === LOINC_SYSTEM) && c.code === loincCode),
  );
}

interface TaggedConcept {
  cc: CodeableConcept;
  isObsCode?: boolean;
}

function collectResourceConcepts(res: Shc2IpsResource): TaggedConcept[] {
  const out: TaggedConcept[] = [];
  switch (res.resourceType) {
    case "Condition":
      out.push({ cc: res.code });
      if (res.severity) out.push({ cc: res.severity });
      break;
    case "AllergyIntolerance":
      out.push({ cc: res.code });
      for (const rx of res.reaction ?? []) {
        for (const m of rx.manifestation ?? []) out.push({ cc: m });
      }
      break;
    case "MedicationStatement":
      if (res.medicationCodeableConcept) out.push({ cc: res.medicationCodeableConcept });
      for (const d of res.dosage ?? []) {
        if (d.route) out.push({ cc: d.route });
      }
      break;
    case "MedicationRequest":
      if (res.medicationCodeableConcept) out.push({ cc: res.medicationCodeableConcept });
      for (const d of res.dosageInstruction ?? []) {
        if (d.route) out.push({ cc: d.route });
      }
      break;
    case "Medication":
      out.push({ cc: res.code });
      if (res.form) out.push({ cc: res.form });
      break;
    case "Immunization":
      out.push({ cc: res.vaccineCode });
      break;
    case "Procedure":
      out.push({ cc: res.code });
      break;
    case "Observation":
      out.push({ cc: res.code, isObsCode: true });
      if (res.valueCodeableConcept) out.push({ cc: res.valueCodeableConcept });
      for (const interp of res.interpretation ?? []) out.push({ cc: interp });
      for (const comp of res.component ?? []) {
        out.push({ cc: comp.code, isObsCode: true });
        if (comp.valueCodeableConcept) out.push({ cc: comp.valueCodeableConcept });
        for (const interp of comp.interpretation ?? []) out.push({ cc: interp });
      }
      break;
    case "Device":
      out.push({ cc: res.type });
      break;
    case "Consent":
      for (const c of res.category ?? []) out.push({ cc: c });
      if (res.policyRule) out.push({ cc: res.policyRule });
      for (const act of res.provision?.action ?? []) out.push({ cc: act });
      for (const code of res.provision?.code ?? []) out.push({ cc: code });
      break;
    case "Flag":
      out.push({ cc: res.code });
      break;
    default:
      break;
  }
  return out;
}

function collectAllConcepts(bundle: Shc2IpsBundle): TaggedConcept[] {
  const concepts: TaggedConcept[] = [];
  for (const e of bundle.entry) {
    concepts.push(...collectResourceConcepts(e.resource));
  }
  return concepts;
}

function stripDuplicateConceptText(cc: CodeableConcept | undefined): boolean {
  if (!cc || typeof cc.text !== "string" || !Array.isArray(cc.coding) || cc.coding.length === 0) {
    return false;
  }
  const normText = normalizeText(cc.text);
  const duplicatesDisplay = cc.coding.some(
    (c) => typeof c.display === "string" && normalizeText(c.display) === normText,
  );
  if (!duplicatesDisplay) return false;
  delete cc.text;
  return true;
}

function pickCanonicalCoding(codings: Coding[], isObsCode: boolean): Coding {
  const priority = isObsCode ? CANONICAL_PRIORITY_OBS_CODE : CANONICAL_PRIORITY_CLINICAL;
  for (const sys of priority) {
    const match = codings.find((c) => c.system === sys && typeof c.code === "string" && c.code.length > 0);
    if (match) return match;
  }
  return codings[0]!;
}

function hasCanonicalInternationalCoding(cc: CodeableConcept): boolean {
  if (!Array.isArray(cc.coding) || cc.coding.length === 0) return false;
  return cc.coding.some(
    (c) =>
      typeof c.system === "string" &&
      CANONICAL_INTERNATIONAL_SYSTEMS.has(c.system) &&
      typeof c.code === "string" &&
      c.code.length > 0,
  );
}

function truncateDateTimeToDay(s: string | undefined): string | undefined {
  if (typeof s !== "string") return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})T.+$/.exec(s);
  return m ? m[1] : undefined;
}

function parseSortableDate(s: string): number {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(s);
  if (!m) return -Infinity;
  const y = Number(m[1]);
  const mo = m[2] ? Number(m[2]) : 1;
  const d = m[3] ? Number(m[3]) : 1;
  return Date.UTC(y, mo - 1, d);
}

function vaccineGroupKey(cc: CodeableConcept): string {
  const codings = cc.coding ?? [];
  if (codings.length > 0) {
    const best = pickCanonicalCoding(codings, false);
    if (best.system && best.code) return `${best.system}|${best.code}`;
    if (best.code) return `|${best.code}`;
    if (best.display) return `disp:${normalizeText(best.display)}`;
  }
  return `text:${normalizeText(cc.text ?? "")}`;
}

function isLaboratoryObservation(obs: Shc2IpsObservation): boolean {
  return (
    obs.category?.some((cat) =>
      cat.coding?.some((c) => (!c.system || c.system === OBS_CAT_SYSTEM) && c.code === "laboratory"),
    ) ?? false
  );
}

function setEmptyMandatorySection(section: CompositionSection, kindPlural: string): void {
  delete section.entry;
  section.text = {
    status: "generated",
    div: `<div xmlns="http://www.w3.org/1999/xhtml">No known ${kindPlural}</div>`,
  };
  section.emptyReason = {
    coding: [{ system: LIST_EMPTY_SYSTEM, code: "nilknown", display: "Nil Known" }],
  };
}

export const BUDGET_STEPS: readonly BudgetStep<IpsFullModel>[] = [
  {
    id: "drop-redundant-notes-and-custom-displays",
    label: "Drop duplicate text and notes",
    description:
      "Remove CodeableConcept.text that repeats a coding display (ignoring case) and medication notes that repeat the dosage instructions. The removed strings are not restored on decode; the wording that remains says the same thing.",
    lossKind: "omission-only",
    clinicalRisk: "none",
    setsSubsetted: false,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "Link-only IPS card has no redundant text or notes" };
      }

      let droppedTexts = 0;
      for (const { cc } of collectAllConcepts(bundle)) {
        if (stripDuplicateConceptText(cc)) {
          droppedTexts++;
        }
      }

      let droppedNotes = 0;
      for (const entry of bundle.entry) {
        if (entry.resource.resourceType === "MedicationStatement") {
          const med = entry.resource as Shc2IpsMedicationStatement;
          const noteText = med.note?.[0]?.text;
          const dosageText = med.dosage?.[0]?.text;
          if (
            typeof noteText === "string" &&
            typeof dosageText === "string" &&
            normalizeText(noteText) === normalizeText(dosageText)
          ) {
            delete med.note;
            droppedNotes++;
          }
        } else if (entry.resource.resourceType === "MedicationRequest") {
          const med = entry.resource as Shc2IpsMedicationRequest;
          const noteText = med.note?.[0]?.text;
          const dosageText = med.dosageInstruction?.[0]?.text;
          if (
            typeof noteText === "string" &&
            typeof dosageText === "string" &&
            normalizeText(noteText) === normalizeText(dosageText)
          ) {
            delete med.note;
            droppedNotes++;
          }
        }
      }

      const total = droppedTexts + droppedNotes;
      if (total === 0) {
        return {
          model: next,
          changed: false,
          receipt: "No redundant duplicate concept text or duplicate medication notes present",
        };
      }
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Removed ${droppedTexts} duplicate concept text field(s) and ${droppedNotes} duplicate medication note(s)`,
      };
    },
  },
  {
    id: "deduplicate-codings",
    label: "Keep one coding per concept",
    description:
      "When a CodeableConcept carries several codings, keep one international coding (SNOMED CT, LOINC, ATC, RxNorm, CVX, UCUM, or HL7 interpretation) and drop the other translations. The dropped codings are not restored on decode.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: false,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "Link-only IPS card has no multi-coding concepts" };
      }

      let conceptsTrimmed = 0;
      let codingsDropped = 0;
      for (const { cc, isObsCode } of collectAllConcepts(bundle)) {
        if (Array.isArray(cc.coding) && cc.coding.length > 1) {
          const best = pickCanonicalCoding(cc.coding, Boolean(isObsCode));
          codingsDropped += cc.coding.length - 1;
          cc.coding = [best];
          conceptsTrimmed++;
        }
      }

      if (codingsDropped === 0) {
        return { model: next, changed: false, receipt: "No multi-coding concepts to deduplicate" };
      }
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Deduplicated ${codingsDropped} redundant coding(s) across ${conceptsTrimmed} concept(s)`,
      };
    },
  },
  {
    id: "drop-coded-concept-text",
    label: "Drop text on coded concepts",
    description:
      "Remove CodeableConcept.text whenever an international code is present. The text is not restored on decode: readers show the coding's display, or the bare code when the coding has none.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: false,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "Link-only IPS card has no coded concept text" };
      }

      let dropped = 0;
      for (const { cc } of collectAllConcepts(bundle)) {
        if (typeof cc.text === "string" && hasCanonicalInternationalCoding(cc)) {
          delete cc.text;
          dropped++;
        }
      }

      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No coded CodeableConcept.text fields present" };
      }
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Removed ${dropped} CodeableConcept.text field(s) covered by canonical international codes`,
      };
    },
  },
  {
    id: "drop-reference-range-text",
    label: "Drop reference-range prose text",
    description:
      "Remove prose Observation.referenceRange[].text when structured numeric low or high bounds are present. The prose is not restored on decode.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: false,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No structured reference range prose text present" };
      }

      let dropped = 0;
      for (const entry of bundle.entry) {
        if (entry.resource.resourceType !== "Observation") continue;
        const obs = entry.resource as Shc2IpsObservation;
        for (const rr of obs.referenceRange ?? []) {
          if (rr.text !== undefined && (rr.low !== undefined || rr.high !== undefined)) {
            delete rr.text;
            dropped++;
          }
        }
      }

      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No redundant referenceRange.text fields present" };
      }
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Removed ${dropped} referenceRange prose text field(s) with structured low/high bounds`,
      };
    },
  },
  {
    id: "drop-medication-notes",
    label: "Drop free-text clinical notes",
    description:
      "Remove optional free-text .note entries across clinical resources (medications, problems, allergies, immunizations, procedures, devices, observations) while keeping all structured codes, doses, and values.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No free-text clinical notes present" };
      }
      let dropped = 0;
      for (const entry of bundle.entry) {
        const res = entry.resource;
        switch (res.resourceType) {
          case "Condition":
          case "AllergyIntolerance":
          case "MedicationStatement":
          case "MedicationRequest":
          case "Immunization":
          case "Procedure":
          case "DeviceUseStatement":
          case "Observation":
            if (res.note !== undefined) {
              delete res.note;
              dropped++;
            }
            break;
          default:
            break;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No free-text clinical notes present" };
      }
      stampSubsettedTag(bundle);
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} free-text clinical note(s)`,
      };
    },
  },
  {
    id: "drop-reference-range",
    label: "Drop lab reference ranges",
    description:
      "Remove Observation.referenceRange bounds while preserving exact numeric result values, UCUM units, and H/N/L interpretation flags.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No Observation reference ranges present" };
      }
      let dropped = 0;
      for (const entry of bundle.entry) {
        if (entry.resource.resourceType !== "Observation") continue;
        const obs = entry.resource as Shc2IpsObservation;
        if (obs.referenceRange !== undefined) {
          delete obs.referenceRange;
          dropped++;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No Observation reference ranges present" };
      }
      stampSubsettedTag(bundle);
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Dropped referenceRange on ${dropped} observation(s)`,
      };
    },
  },
  {
    id: "compact-metadata-and-dates",
    label: "Compact dates, lot numbers & policy URIs",
    description:
      "Truncate Observation.effectiveDateTime and Consent.dateTime to calendar day (YYYY-MM-DD), drop Immunization.lotNumber, and fold Consent.policy URIs (preserving FHIR R4 ppc-1 via policyRule).",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "Link-only IPS card has no metadata or timestamps to compact" };
      }
      let datesTrimmed = 0;
      let lotsDropped = 0;
      let policiesFolded = 0;

      for (const entry of bundle.entry) {
        const res = entry.resource;
        if (res.resourceType === "Observation") {
          const day = truncateDateTimeToDay(res.effectiveDateTime);
          if (day) {
            res.effectiveDateTime = day;
            datesTrimmed++;
          }
        } else if (res.resourceType === "Immunization") {
          const imm = res as Shc2IpsImmunization;
          if (imm.lotNumber !== undefined) {
            delete imm.lotNumber;
            lotsDropped++;
          }
        } else if (res.resourceType === "Consent") {
          const cons = res as Shc2IpsConsent;
          const day = truncateDateTimeToDay(cons.dateTime);
          if (day) {
            cons.dateTime = day;
            datesTrimmed++;
          }
          if (cons.policy !== undefined) {
            delete cons.policy;
            if (!cons.policyRule) {
              cons.policyRule = { text: DEFAULT_AD_POLICY_TEXT };
            }
            policiesFolded++;
          }
        }
      }

      const total = datesTrimmed + lotsDropped + policiesFolded;
      if (total === 0) {
        return { model: next, changed: false, receipt: "No timestamps, lot numbers, or policy URIs to compact" };
      }
      stampSubsettedTag(bundle);
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Compacted ${datesTrimmed} date(s), dropped ${lotsDropped} lot number(s), and folded ${policiesFolded} Consent policy URI(s)`,
      };
    },
  },
  {
    id: "keep-latest-per-vaccine",
    label: "Keep latest dose per vaccine",
    description:
      "Retain only the most recent dose for each distinct vaccine code, preserving full vaccine breadth while dropping earlier booster/series duplicates.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No duplicate vaccine series doses present" };
      }
      const comp = findComposition(bundle);
      const sec = comp ? findSection(comp, "11369-6") : undefined;
      if (!sec || !sec.entry || sec.entry.length <= 1) {
        return { model: next, changed: false, receipt: "No duplicate vaccine series doses present" };
      }

      // Determine latest dose per vaccine key
      const bestByKey = new Map<string, { secPos: number; ts: number }>();
      const resolved = sec.entry.map((ref, secPos) => {
        const idx = resolveEntryIndex(bundle.entry, ref.reference);
        const res = idx >= 0 ? bundle.entry[idx]!.resource : undefined;
        if (!res || res.resourceType !== "Immunization") {
          return { ref, idx, key: null as string | null, ts: -Infinity };
        }
        const key = vaccineGroupKey(res.vaccineCode);
        const ts = parseSortableDate(res.occurrenceDateTime);
        const cur = bestByKey.get(key);
        if (!cur || ts > cur.ts || (ts === cur.ts && secPos > cur.secPos)) {
          bestByKey.set(key, { secPos, ts });
        }
        return { ref, idx, key, ts };
      });

      const dropEntryIndices = new Set<number>();
      const keptRefs = [];
      for (let secPos = 0; secPos < resolved.length; secPos++) {
        const item = resolved[secPos]!;
        if (item.key === null || bestByKey.get(item.key)!.secPos === secPos) {
          keptRefs.push(item.ref);
        } else if (item.idx >= 0) {
          dropEntryIndices.add(item.idx);
        }
      }

      const dropped = dropEntryIndices.size;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "All immunizations are already distinct latest doses" };
      }

      sec.entry = keptRefs;
      bundle.entry = bundle.entry.filter((_, i) => !dropEntryIndices.has(i));
      stampSubsettedTag(bundle);
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Kept ${keptRefs.length} latest vaccine dose(s), dropped ${dropped} earlier repeat dose(s)`,
      };
    },
  },
  labWindow(false),
  {
    id: "keep-active-problems-only",
    label: "Keep active problems only",
    description:
      "Retain problems with clinicalStatus omitted, active, recurrence, or relapse (excluding verificationStatus refuted or entered-in-error); omit resolved, inactive, remission, and refuted conditions.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No inactive or resolved problems present" };
      }
      const comp = findComposition(bundle);
      const sec = comp ? findSection(comp, "11450-4") : undefined;
      if (!sec || !sec.entry || sec.entry.length === 0) {
        return { model: next, changed: false, receipt: "No inactive or resolved problems present" };
      }

      const dropEntryIndices = new Set<number>();
      const keptRefs = [];
      for (const ref of sec.entry) {
        const idx = resolveEntryIndex(bundle.entry, ref.reference);
        if (idx < 0 || bundle.entry[idx]!.resource.resourceType !== "Condition") {
          keptRefs.push(ref);
          continue;
        }
        const cond = bundle.entry[idx]!.resource as Shc2IpsCondition;
        const clin = cond.clinicalStatus?.coding?.[0]?.code;
        const ver = cond.verificationStatus?.coding?.[0]?.code as string | undefined;
        const keep =
          !(ver !== undefined && EXCLUDED_PROBLEM_VERIFICATION_STATUSES.has(ver)) &&
          (clin === undefined || ACTIVE_PROBLEM_STATUSES.has(clin));
        if (keep) {
          keptRefs.push(ref);
        } else {
          dropEntryIndices.add(idx);
        }
      }

      const dropped = dropEntryIndices.size;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No inactive or resolved problems present" };
      }

      if (keptRefs.length === 0) {
        setEmptyMandatorySection(sec, "problems");
      } else {
        sec.entry = keptRefs;
      }
      bundle.entry = bundle.entry.filter((_, i) => !dropEntryIndices.has(i));
      stampSubsettedTag(bundle);
      clearDerivedUuidV5Identifier(bundle);

      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} non-active problem(s) (${keptRefs.length} active/unspecified retained)`,
      };
    },
  },
  {
    id: "keep-active-medications-only",
    label: "Keep active medications only",
    description:
      "Retain medications with status omitted, active, intended, or on-hold; omit completed, stopped, not-taken, and unknown entries.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No inactive or completed medications present" };
      }
      const comp = findComposition(bundle);
      const sec = comp ? findSection(comp, "10160-0") : undefined;
      if (!sec || !sec.entry || sec.entry.length === 0) {
        return { model: next, changed: false, receipt: "No inactive or completed medications present" };
      }

      const dropEntryIndices = new Set<number>();
      const keptRefs = [];
      const referencedMedIndices = new Set<number>();

      for (const ref of sec.entry) {
        const idx = resolveEntryIndex(bundle.entry, ref.reference);
        const res = idx >= 0 ? bundle.entry[idx]!.resource : undefined;
        if (
          !res ||
          (res.resourceType !== "MedicationStatement" && res.resourceType !== "MedicationRequest")
        ) {
          keptRefs.push(ref);
          continue;
        }
        const med = res as Shc2IpsMedicationStatement | Shc2IpsMedicationRequest;
        const keep = med.status === undefined || ACTIVE_MEDICATION_STATUSES.has(med.status);
        if (keep) {
          keptRefs.push(ref);
          if (med.medicationReference?.reference) {
            const medIdx = resolveEntryIndex(bundle.entry, med.medicationReference.reference);
            if (medIdx >= 0) referencedMedIndices.add(medIdx);
          }
        } else {
          dropEntryIndices.add(idx);
        }
      }

      const dropped = dropEntryIndices.size;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No inactive or completed medications present" };
      }

      // Drop unreferenced Medication resources orphaned by pruned statements/requests
      for (let i = 0; i < bundle.entry.length; i++) {
        if (bundle.entry[i]!.resource.resourceType === "Medication" && !referencedMedIndices.has(i)) {
          dropEntryIndices.add(i);
        }
      }

      if (keptRefs.length === 0) {
        setEmptyMandatorySection(sec, "medications");
      } else {
        sec.entry = keptRefs;
      }
      bundle.entry = bundle.entry.filter((_, i) => !dropEntryIndices.has(i));
      stampSubsettedTag(bundle);
      clearDerivedUuidV5Identifier(bundle);

      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} non-active medication(s) (${keptRefs.length} active/intended/on-hold retained)`,
      };
    },
  },
];

// The latest-day option is an explicit extra recipe outside the default budget.
export function labWindow(latestOnly: boolean): BudgetStep<IpsFullModel> {
  return {
    id: latestOnly ? "keep-latest-lab-day" : "keep-recent-labs-12m",
    label: latestOnly ? "Keep only the latest calendar lab day" : "Keep labs within 12 months",
    description: latestOnly ? "Keep dated labs from the latest calendar day, undated labs and non-lab results." :
      "Retain laboratory observations within 12 months of the latest lab date while preserving all imaging/radiology observations.",
    lossKind: "omission-only",
    clinicalRisk: latestOnly ? "high" : "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: latestOnly ? "No earlier lab day" : "No older laboratory results (>12 months) present" };
      }
      const comp = findComposition(bundle);
      const sec = comp ? findSection(comp, "30954-2") : undefined;
      if (!sec || !sec.entry || sec.entry.length <= 1) {
        return { model: next, changed: false, receipt: latestOnly ? "No earlier lab day" : "No older laboratory results (>12 months) present" };
      }

      let latestLabTs = -Infinity;
      for (const ref of sec.entry) {
        const idx = resolveEntryIndex(bundle.entry, ref.reference);
        const res = idx >= 0 ? bundle.entry[idx]!.resource : undefined;
        if (res && res.resourceType === "Observation" && isLaboratoryObservation(res)) {
          const ts = latestOnly && !/^\d{4}-\d{2}-\d{2}/.test(res.effectiveDateTime) ? -Infinity : parseSortableDate(res.effectiveDateTime);
          if (ts > latestLabTs) latestLabTs = ts;
        }
      }
      if (!Number.isFinite(latestLabTs)) {
        return { model: next, changed: false, receipt: "No dated laboratory observations present" };
      }

      const latestDate = new Date(latestLabTs);
      const cutoffTs = Date.UTC(
        latestDate.getUTCFullYear() - (latestOnly ? 0 : 1),
        latestDate.getUTCMonth(),
        latestDate.getUTCDate(),
      );

      const dropEntryIndices = new Set<number>();
      const keptRefs = [];
      for (const ref of sec.entry) {
        const idx = resolveEntryIndex(bundle.entry, ref.reference);
        const res = idx >= 0 ? bundle.entry[idx]!.resource : undefined;
        if (!res || res.resourceType !== "Observation" || !isLaboratoryObservation(res)) {
          keptRefs.push(ref);
          continue;
        }
        const ts = latestOnly && !/^\d{4}-\d{2}-\d{2}/.test(res.effectiveDateTime) ? -Infinity : parseSortableDate(res.effectiveDateTime);
        if (!Number.isFinite(ts) || ts >= cutoffTs) {
          keptRefs.push(ref);
        } else {
          dropEntryIndices.add(idx);
        }
      }

      const dropped = dropEntryIndices.size;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: latestOnly ? "No earlier lab day" : "All laboratory results are already within 12 months" };
      }

      sec.entry = keptRefs;
      bundle.entry = bundle.entry.filter((_, i) => !dropEntryIndices.has(i));
      stampSubsettedTag(bundle);
      clearDerivedUuidV5Identifier(bundle);
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} laboratory result(s) older than ${latestOnly ? "the latest calendar day" : "12 months"} (${keptRefs.length} recent/non-lab retained)`,
      };
    },
  };
}
