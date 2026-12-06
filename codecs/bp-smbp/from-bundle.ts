// Sender-side HL7 FHIR R4 Blood Pressure / SMBP Bundle -> `BpSmbpRecord` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkResourceNarrative,
  checkResourceSubject,
  chooseDominantOffsetMinutes,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  extractIsoDate,
  formatLocalTimestamp,
  formatUtcOffset,
  hasCodecProvenanceTag,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  parseFhirTimestamp,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  validateSinglePatientScope,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
  type IndexedBundleEntry,
  type ParsedFhirTimestamp,
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  BpArm,
  BpCuffSize,
  BpDevice,
  BpPatient,
  BpPosture,
  BpReading,
  BpSmbpRecord,
  BpTarget,
  CodeableConcept,
} from "./model.d.ts";

const SNOMED_SYSTEM = "http://snomed.info/sct";
const BP_SMBP_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/bp-smbp";

const BP_PANEL_CODES = new Set(["85354-9", "55284-4", "85353-1"]);
const BP_SYSTOLIC_CODES = new Set(["8480-6"]);
const BP_DIASTOLIC_CODES = new Set(["8462-4"]);
const HR_CODES = new Set(["8867-4"]);
const POSTURE_COMP_CODES = new Set(["8361-8"]);
const CUFF_SIZE_COMP_CODES = new Set(["8358-4"]);
const IRREGULAR_PULSE_CODES = new Set(["irregular-pulse"]);

const DERIVED_BP_SUMMARY_CODES = new Set([
  "96607-7", // Blood pressure panel mean systolic and mean diastolic
  "96608-5", // Systolic blood pressure mean
  "96609-3", // Diastolic blood pressure mean
  "bp-category",
]);

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const MAX_READINGS = 512;

const BP_CC_OPTS = {
  maxCodings: 4,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 240,
  stripControlChars: true,
} as const;

const CUFF_CODE_TO_KW: Record<string, BpCuffSize> = {
  "cuff-pediatric": "pediatric",
  "cuff-small": "small",
  "cuff-standard": "standard",
  "cuff-large": "large",
  "cuff-xl": "xl",
};

function isDerivedBpSummary(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (hasCodecProvenanceTag(res, "codec-derived")) return true;
  if (hasCoding(res.code, DERIVED_BP_SUMMARY_CODES)) return true;

  // Also detect external average/summary BP Observations using derivedFrom + effectivePeriod
  // or mean systolic/diastolic components without a point-in-time effectiveDateTime.
  const hasDerivedFrom = Array.isArray(res.derivedFrom) && res.derivedFrom.length > 0;
  if (hasDerivedFrom && !res.effectiveDateTime && isRecord(res.effectivePeriod)) {
    return true;
  }
  if (
    hasDerivedFrom &&
    Array.isArray(res.component) &&
    res.component.some((c) => isRecord(c) && hasCoding(c.code, ["96608-5", "96609-3"]))
  ) {
    return true;
  }
  return false;
}

function findComponent(res: FhirResource, codes: ReadonlySet<string>): FhirResource | undefined {
  if (!Array.isArray(res.component)) return undefined;
  for (const item of res.component) {
    if (isRecord(item) && hasCoding(item.code, codes)) {
      return item;
    }
  }
  return undefined;
}

function isRawBpReading(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (isDerivedBpSummary(res)) return false;
  if (hasCoding(res.code, BP_PANEL_CODES)) {
    return findComponent(res, BP_SYSTOLIC_CODES) !== undefined && findComponent(res, BP_DIASTOLIC_CODES) !== undefined;
  }
  // Even without a standard panel code, recognize observations carrying both systolic (8480-6) and diastolic (8462-4).
  return findComponent(res, BP_SYSTOLIC_CODES) !== undefined && findComponent(res, BP_DIASTOLIC_CODES) !== undefined;
}

function isStandaloneHrObs(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (isDerivedBpSummary(res) || isRawBpReading(res)) return false;
  return hasCoding(res.code, HR_CODES) && isRecord(res.valueQuantity) && typeof res.valueQuantity.value === "number";
}

function extractArm(raw: unknown): BpArm | CodeableConcept | undefined {
  const cc = extractCodeableConcept(raw, BP_CC_OPTS);
  if (!cc) return undefined;
  if (cc.coding?.length === 1 && !cc.text) {
    const c0 = cc.coding[0]!;
    if (c0.system === SNOMED_SYSTEM || !c0.system) {
      if (c0.code === "368208006") return "left";
      if (c0.code === "368209003") return "right";
    }
  }
  // Also recognize unambiguous single-coding with matching text ("Left upper arm" / "Left arm")
  if (cc.coding?.some((c) => c.code === "368208006") && cc.coding.length === 1) {
    const t = cc.text?.toLowerCase();
    if (!t || t === "left upper arm" || t === "left upper arm structure" || t === "left arm" || t === "left") {
      return "left";
    }
  }
  if (cc.coding?.some((c) => c.code === "368209003") && cc.coding.length === 1) {
    const t = cc.text?.toLowerCase();
    if (!t || t === "right upper arm" || t === "right upper arm structure" || t === "right arm" || t === "right") {
      return "right";
    }
  }
  return cc;
}

function extractPosture(raw: unknown): BpPosture | CodeableConcept | undefined {
  const cc = extractCodeableConcept(raw, BP_CC_OPTS);
  if (!cc) return undefined;
  const matchSnomed = (code: string, aliases: string[]): boolean => {
    if (cc.coding?.length !== 1) return false;
    const c0 = cc.coding[0]!;
    if (c0.code !== code) return false;
    if (c0.system && c0.system !== SNOMED_SYSTEM) return false;
    if (!cc.text) return true;
    return aliases.includes(cc.text.toLowerCase());
  };
  if (matchSnomed("33586001", ["sitting", "sitting position", "seated"])) return "sitting";
  if (matchSnomed("10904000", ["standing", "standing position", "orthostatic body position"])) return "standing";
  if (matchSnomed("40199007", ["supine", "supine position", "supine body position", "lying"])) return "supine";
  return cc;
}

function extractCuffSize(raw: unknown): BpCuffSize | CodeableConcept | undefined {
  const cc = extractCodeableConcept(raw, BP_CC_OPTS);
  if (!cc) return undefined;
  if (cc.coding?.length === 1 && !cc.text) {
    const c0 = cc.coding[0]!;
    if ((c0.system === BP_SMBP_SYSTEM || !c0.system) && c0.code && c0.code in CUFF_CODE_TO_KW) {
      return CUFF_CODE_TO_KW[c0.code]!;
    }
  }
  return cc;
}

function conceptKey(val: string | CodeableConcept | undefined): string | undefined {
  if (val === undefined) return undefined;
  if (typeof val === "string") return `kw:${val}`;
  return `cc:${JSON.stringify(val)}`;
}

function extractDevice(res: FhirResource): BpDevice | undefined {
  let name: string | undefined;
  if (Array.isArray(res.deviceName)) {
    for (const dn of res.deviceName) {
      if (isRecord(dn)) {
        name = sanitizeText(dn.name, { maxBytes: 80, stripControlChars: true });
        if (name) break;
      }
    }
  }
  const manufacturer = sanitizeText(res.manufacturer, { maxBytes: 64, stripControlChars: true });
  const modelNumber = sanitizeText(res.modelNumber, { maxBytes: 64, stripControlChars: true });
  const serialNumber = sanitizeText(res.serialNumber, { maxBytes: 64, stripControlChars: true });
  let udiCarrier: string | undefined;
  if (Array.isArray(res.udiCarrier)) {
    for (const u of res.udiCarrier) {
      if (isRecord(u)) {
        udiCarrier = sanitizeText(u.carrierHRF, { maxBytes: 128, stripControlChars: true });
        if (udiCarrier) break;
      }
    }
  }
  if (!name) {
    name = sanitizeText(
      [manufacturer, modelNumber].filter(Boolean).join(" ") || codeableConceptLabel(res.type),
      { maxBytes: 80, stripControlChars: true },
    );
  }
  if (!name) return undefined;
  return {
    name,
    ...(manufacturer ? { manufacturer } : {}),
    ...(modelNumber ? { modelNumber } : {}),
    ...(serialNumber ? { serialNumber } : {}),
    ...(udiCarrier ? { udiCarrier } : {}),
  };
}

function extractGoalTarget(res: FhirResource): { target?: BpTarget; outOfRangeReason?: string } {
  if (!Array.isArray(res.target)) return {};
  let sys: number | undefined;
  let dia: number | undefined;
  for (const t of res.target) {
    if (!isRecord(t)) continue;
    const rawVal = isRecord(t.detailQuantity)
      ? t.detailQuantity.value
      : isRecord(t.detailRange) && isRecord(t.detailRange.high)
        ? t.detailRange.high.value
        : undefined;
    if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) continue;
    if (hasCoding(t.measure, BP_SYSTOLIC_CODES)) {
      sys = Math.round(rawVal);
    } else if (hasCoding(t.measure, BP_DIASTOLIC_CODES)) {
      dia = Math.round(rawVal);
    }
  }
  if (sys === undefined || dia === undefined) return {};
  if (sys < 80 || sys > 200 || dia < 40 || dia > 120 || dia >= sys) {
    return {
      outOfRangeReason: `Target BP ${sys}/${dia} mmHg is outside bp-smbp bounds (systolic 80..200, diastolic 40..120, dia < sys)`,
    };
  }
  return { target: { systolicMmHg: sys, diastolicMmHg: dia } };
}

export function canProjectBpBundle(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let bpReadings = 0;
  let derivedBp = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    if (e.resourceType === "Composition" && hasCoding(e.resource.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "Observation") {
      if (isRawBpReading(e.resource)) {
        if (e.resource.status === "final" && isResourceSubjectValid(e.resource, refMap, scope)) {
          bpReadings++;
        }
      } else if (isDerivedBpSummary(e.resource)) derivedBp++;
      else if (!isStandaloneHrObs(e.resource)) otherClinical++;
    } else if (
      e.resourceType !== "Patient" &&
      e.resourceType !== "Device" &&
      e.resourceType !== "Goal" &&
      e.resourceType !== "Organization" &&
      e.resourceType !== "Practitioner"
    ) {
      otherClinical++;
    }
  }

  if (bpReadings === 0) return 0;
  if (hasIpsComp) return 15;
  if (derivedBp > 0 && otherClinical === 0) return 95;
  if (otherClinical === 0) return 90;
  return 75;
}

interface ExtractedReading {
  entryIndex: number;
  resource: FhirResource;
  parsedTs: ParsedFhirTimestamp;
  minuteUtc: number;
  systolicMmHg: number;
  diastolicMmHg: number;
  heartRateBpm?: number;
  arm?: BpArm | CodeableConcept;
  posture?: BpPosture | CodeableConcept;
  cuffSize?: BpCuffSize | CodeableConcept;
  irregularPulse?: boolean;
  note?: string;
}

export function fromBundle(bundle: unknown): FromBundleResult<BpSmbpRecord> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();

  // 1. Patient (optional; omit when empty)
  let patient: BpPatient | undefined;
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);

    const hn = extractHumanName(pRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
    const birthDate = extractIsoDate(pRes.birthDate, 1900, 2099);
    const gender =
      typeof pRes.gender === "string" && VALID_GENDERS.has(pRes.gender as AdministrativeGender)
        ? (pRes.gender as AdministrativeGender)
        : undefined;

    if (hn.family || (hn.given && hn.given.length > 0) || birthDate || gender) {
      patient = {
        ...(hn.family ? { family: hn.family } : {}),
        ...(hn.given && hn.given.length > 0 ? { given: hn.given } : {}),
        ...(birthDate ? { birthDate } : {}),
        ...(gender ? { gender } : {}),
      };
    }
  }

  // 2. Scan Observations: separate derived BP summaries, raw BP readings, standalone HR observations
  const rawReadings: ExtractedReading[] = [];
  const hrObsByMinute = new Map<number, { bpm: number; entry: IndexedBundleEntry }[]>();
  const referencedDeviceEntries = new Set<number>();

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;

    if (isDerivedBpSummary(res)) {
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: "Derived BP summary observation ignored (re-synthesized by bp-smbp codec)",
      });
      continue;
    }

    if (isStandaloneHrObs(res)) {
      const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
      const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "bp-smbp", clinicalUnmapped);
      if (!subjectOk || !statusOk) {
        skippedEntries.add(e.entryIndex);
        continue;
      }
      const parsedTs = parseFhirTimestamp(res.effectiveDateTime);
      const val = isRecord(res.valueQuantity) && typeof res.valueQuantity.value === "number"
        ? Math.round(res.valueQuantity.value)
        : undefined;
      if (parsedTs && val !== undefined && val >= 30 && val <= 250) {
        const minuteUtc = Math.floor(parsedTs.utcSeconds / 60);
        const list = hrObsByMinute.get(minuteUtc) ?? [];
        list.push({ bpm: val, entry: e });
        hrObsByMinute.set(minuteUtc, list);
      }
      continue;
    }

    if (!isRawBpReading(res)) continue;

    const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "bp-smbp", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    const parsedTs = parseFhirTimestamp(res.effectiveDateTime);
    if (!parsedTs) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: "Blood pressure observation missing valid ISO timestamp (1970..2099); skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    const sysComp = findComponent(res, BP_SYSTOLIC_CODES);
    const diaComp = findComponent(res, BP_DIASTOLIC_CODES);
    const rawSys = isRecord(sysComp?.valueQuantity) ? sysComp.valueQuantity.value : undefined;
    const rawDia = isRecord(diaComp?.valueQuantity) ? diaComp.valueQuantity.value : undefined;

    if (typeof rawSys !== "number" || !Number.isFinite(rawSys) || typeof rawDia !== "number" || !Number.isFinite(rawDia)) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: "Blood pressure observation missing numeric systolic/diastolic values; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    const systolicMmHg = Math.round(rawSys);
    const diastolicMmHg = Math.round(rawDia);
    if (systolicMmHg < 50 || systolicMmHg > 300 || diastolicMmHg < 30 || diastolicMmHg > 200 || diastolicMmHg >= systolicMmHg) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: `BP reading ${systolicMmHg}/${diastolicMmHg} mmHg outside bp-smbp bounds (sys 50..300, dia 30..200, dia < sys); skipped`,
        summary: summarizeResource(res),
      });
      continue;
    }

    // Track referenced device
    if (res.device) {
      const devTarget = refMap.resolve(res.device, res);
      if (devTarget && devTarget.resourceType === "Device" && devTarget.entryIndex >= 0) {
        referencedDeviceEntries.add(devTarget.entryIndex);
      }
    }

    // Optional HR component
    let heartRateBpm: number | undefined;
    const hrComp = findComponent(res, HR_CODES);
    if (hrComp && isRecord(hrComp.valueQuantity) && typeof hrComp.valueQuantity.value === "number") {
      const hr = Math.round(hrComp.valueQuantity.value);
      if (hr >= 30 && hr <= 250) {
        heartRateBpm = hr;
      } else {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component[8867-4]",
          reason: `Heart rate ${hr} bpm outside bp-smbp bounds (30..250); omitted`,
        });
      }
    }

    const arm = extractArm(res.bodySite);
    const postureComp = findComponent(res, POSTURE_COMP_CODES);
    const posture = postureComp ? extractPosture(postureComp.valueCodeableConcept) : undefined;
    const cuffComp = findComponent(res, CUFF_SIZE_COMP_CODES);
    const cuffSize = cuffComp ? extractCuffSize(cuffComp.valueCodeableConcept) : undefined;
    const irregComp = findComponent(res, IRREGULAR_PULSE_CODES);
    const irregularPulse = irregComp && irregComp.valueBoolean === true ? true : undefined;

    let note: string | undefined;
    if (Array.isArray(res.note) && isRecord(res.note[0])) {
      note = sanitizeText(res.note[0].text, { maxBytes: 160, stripControlChars: true });
    }

    rawReadings.push({
      entryIndex: e.entryIndex,
      resource: res,
      parsedTs,
      minuteUtc: Math.floor(parsedTs.utcSeconds / 60),
      systolicMmHg,
      diastolicMmHg,
      heartRateBpm,
      arm,
      posture,
      cuffSize,
      irregularPulse,
      note,
    });
  }

  if (rawReadings.length === 0) {
    throw new Error("Bundle contains no valid finalized blood pressure readings for bp-smbp");
  }

  // 3. Attach matching-timestamp standalone HR Observations to BP readings lacking an HR component
  for (const r of rawReadings) {
    if (r.heartRateBpm !== undefined) continue;
    const matches = hrObsByMinute.get(r.minuteUtc);
    if (matches && matches.length > 0) {
      const match = matches.shift()!;
      r.heartRateBpm = match.bpm;
      mappedEntries.add(match.entry.entryIndex);
      checkResourceNarrative(match.entry.resource, match.entry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(match.entry.resource, match.entry.entryIndex, structuralIgnored);
    }
  }

  // 4. Device (optional; prefer one referenced by readings)
  let device: BpDevice | undefined;
  const devEntry =
    refMap.entries.find((e) => e.resourceType === "Device" && referencedDeviceEntries.has(e.entryIndex)) ??
    refMap.entries.find((e) => e.resourceType === "Device");
  if (devEntry) {
    const extracted = extractDevice(devEntry.resource);
    if (extracted) {
      device = extracted;
      mappedEntries.add(devEntry.entryIndex);
      checkResourceNarrative(devEntry.resource, devEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(devEntry.resource, devEntry.entryIndex, structuralIgnored);
    }
  }

  // 5. Target BP Goal (optional)
  let targetBp: BpTarget | undefined;
  for (const e of refMap.entries) {
    if (e.resourceType !== "Goal") continue;
    const subjectOk = checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(e.resource, e.entryIndex, "lifecycleStatus", "active", "bp-smbp", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }
    const extracted = extractGoalTarget(e.resource);
    if (extracted.target) {
      if (!targetBp) {
        targetBp = extracted.target;
        mappedEntries.add(e.entryIndex);
        checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(e.resource, e.entryIndex, structuralIgnored);
      } else {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Goal",
          reason: "Additional BP target Goal ignored (bp-smbp carries one targetBp)",
          summary: summarizeResource(e.resource),
        });
      }
    } else if (extracted.outOfRangeReason) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "target",
        reason: extracted.outOfRangeReason,
        summary: summarizeResource(e.resource),
      });
    }
  }

  // 6. Sort readings chronologically, convert to dominant UTC offset, deduplicate same-minute timestamps, cap to 512
  const offsetMinutes = chooseDominantOffsetMinutes(rawReadings.map((r) => r.parsedTs));
  const utcOffset = formatUtcOffset(offsetMinutes);

  rawReadings.sort((a, b) => a.minuteUtc - b.minuteUtc || a.entryIndex - b.entryIndex);

  const deduped: Array<ExtractedReading & { formattedTime: string }> = [];
  for (const r of rawReadings) {
    const formattedTime = formatLocalTimestamp(r.minuteUtc * 60, offsetMinutes, "minute");
    if (!formattedTime) {
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: "Timestamp falls outside bp-smbp range (1970..2099) after UTC offset conversion; skipped",
        summary: summarizeResource(r.resource),
      });
      continue;
    }
    const prev = deduped[deduped.length - 1];
    if (prev && prev.formattedTime === formattedTime) {
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `Duplicate minute timestamp ${formattedTime} dropped (bp-smbp requires strictly increasing minute timestamps)`,
        summary: `${r.systolicMmHg}/${r.diastolicMmHg} mmHg at ${formattedTime}`,
      });
      continue;
    }
    deduped.push({ ...r, formattedTime });
  }

  let kept = deduped;
  if (deduped.length > MAX_READINGS) {
    const overflow = deduped.slice(0, deduped.length - MAX_READINGS);
    for (const o of overflow) {
      clinicalUnmapped.push({
        entryIndex: o.entryIndex,
        resourceType: "Observation",
        reason: `Oldest reading trimmed to satisfy bp-smbp maximum of ${MAX_READINGS} readings`,
        summary: `${o.systolicMmHg}/${o.diastolicMmHg} mmHg at ${o.formattedTime}`,
      });
    }
    kept = deduped.slice(deduped.length - MAX_READINGS);
  }

  for (const r of kept) {
    mappedEntries.add(r.entryIndex);
    checkResourceNarrative(r.resource, r.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(r.resource, r.entryIndex, structuralIgnored);
  }

  // 7. Hoist defaultArm / defaultPosture / defaultCuffSize safely ONLY when every reading specifies that field
  const pickUniformDefault = <T extends string | CodeableConcept>(
    values: Array<T | undefined>,
  ): T | undefined => {
    if (values.length === 0 || values.some((v) => v === undefined)) return undefined;
    const counts = new Map<string, { val: T; count: number }>();
    for (const v of values) {
      const key = conceptKey(v)!;
      const cur = counts.get(key);
      if (cur) cur.count++;
      else counts.set(key, { val: v!, count: 1 });
    }
    let best: { val: T; count: number } | undefined;
    for (const entry of counts.values()) {
      if (!best || entry.count > best.count) best = entry;
    }
    return best?.val;
  };

  const defaultArm = pickUniformDefault(kept.map((r) => r.arm));
  const defaultPosture = pickUniformDefault(kept.map((r) => r.posture));
  const defaultCuffSize = pickUniformDefault(kept.map((r) => r.cuffSize));

  const defaultArmKey = conceptKey(defaultArm);
  const defaultPostureKey = conceptKey(defaultPosture);
  const defaultCuffKey = conceptKey(defaultCuffSize);

  const readings: BpReading[] = kept.map((r) => {
    const out: BpReading = {
      time: r.formattedTime,
      systolicMmHg: r.systolicMmHg,
      diastolicMmHg: r.diastolicMmHg,
    };
    if (r.heartRateBpm !== undefined) out.heartRateBpm = r.heartRateBpm;
    if (r.arm !== undefined && conceptKey(r.arm) !== defaultArmKey) out.arm = r.arm;
    if (r.posture !== undefined && conceptKey(r.posture) !== defaultPostureKey) out.posture = r.posture;
    if (r.cuffSize !== undefined && conceptKey(r.cuffSize) !== defaultCuffKey) out.cuffSize = r.cuffSize;
    if (r.irregularPulse === true) out.irregularPulse = true;
    if (r.note !== undefined) out.note = r.note;
    return out;
  });

  // 8. Sweep remaining unmapped entries (ignoring already-recorded derived summaries or skipped readings)
  const ignoredEntryIndices = new Set(
    structuralIgnored.filter((i) => i.entryIndex !== undefined && !i.path).map((i) => i.entryIndex!),
  );
  const reportedUnmappedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );

  for (const e of refMap.entries) {
    if (
      mappedEntries.has(e.entryIndex) ||
      skippedEntries.has(e.entryIndex) ||
      ignoredEntryIndices.has(e.entryIndex) ||
      reportedUnmappedIndices.has(e.entryIndex)
    ) {
      continue;
    }
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by bp-smbp compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  const model: BpSmbpRecord = {
    ...(patient ? { patient } : {}),
    ...(device ? { device } : {}),
    ...(targetBp ? { targetBp } : {}),
    ...(defaultArm !== undefined ? { defaultArm } : {}),
    ...(defaultPosture !== undefined ? { defaultPosture } : {}),
    ...(defaultCuffSize !== undefined ? { defaultCuffSize } : {}),
    utcOffset,
    readings,
  };

  return {
    codecName: "bp-smbp",
    igLabel: "HL7 FHIR R4 Home / Self-Measured Blood Pressure (US Core / CardX HTN)",
    model,
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const BP_SMBP_FROM_BUNDLE: FromBundleProcessor<BpSmbpRecord> = {
  codecName: "bp-smbp",
  igLabel: "HL7 FHIR R4 Home / Self-Measured Blood Pressure (US Core / CardX HTN)",
  canProject: canProjectBpBundle,
  fromBundle,
};
