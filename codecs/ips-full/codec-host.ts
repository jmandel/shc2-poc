/**
 * Host helper for `ips-full.wasm` (CODEC-ABI v0.2: `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`).
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CodecInfo, IpsFullModel, ObservationEntry } from "./model.d.ts";

export const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;

const HERE = dirname(fileURLToPath(import.meta.url));
const WASM_PATH = join(HERE, "ips-full.wasm");

export function loadWasmBytes(): Uint8Array {
  return new Uint8Array(readFileSync(WASM_PATH));
}

export async function loadModule(): Promise<WebAssembly.Module> {
  return WebAssembly.compile(loadWasmBytes());
}

function readRecord(mem: WebAssembly.Memory, recPtr: number): { status: number; bytes: Uint8Array } {
  const u = recPtr >>> 0;
  const dv = new DataView(mem.buffer);
  const status = dv.getInt32(u, true);
  const outPtr = dv.getUint32(u + 4, true);
  const outLen = dv.getUint32(u + 8, true);
  const bytes = new Uint8Array(mem.buffer.slice(outPtr, outPtr + outLen));
  return { status, bytes };
}

export function getCodecInfo(mod: WebAssembly.Module): CodecInfo {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as Record<string, any>;
  const mem = ex.memory as WebAssembly.Memory;
  const infoFn = ex.shc_info as () => number;
  const rec = readRecord(mem, infoFn());
  if (rec.status !== ST.OK) {
    throw new Error(`shc_info failed with status ${rec.status}`);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rec.bytes));
}

export function encodeRaw(
  mod: WebAssembly.Module,
  jsonBytes: Uint8Array,
): { status: number; bytes: Uint8Array; text: string; ms: number } {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as Record<string, any>;
  const mem = ex.memory as WebAssembly.Memory;
  const alloc = ex.shc_alloc as (n: number) => number;
  const encode = ex.shc_encode as (p: number, n: number) => number;

  const t0 = performance.now();
  const ptr = alloc(jsonBytes.length) >>> 0;
  if (ptr === 0) return { status: ST.LIMIT, bytes: new Uint8Array(), text: "alloc failed", ms: 0 };
  new Uint8Array(mem.buffer, ptr, jsonBytes.length).set(jsonBytes);
  const rec = readRecord(mem, encode(ptr, jsonBytes.length));
  const ms = performance.now() - t0;
  const text = rec.status === ST.OK ? "" : new TextDecoder("utf-8").decode(rec.bytes);
  return { status: rec.status, bytes: rec.bytes, text, ms };
}

export function encodeModel(
  mod: WebAssembly.Module,
  model: IpsFullModel | Record<string, any>,
): { status: number; bytes: Uint8Array; text: string; ms: number } {
  return encodeRaw(mod, new TextEncoder().encode(JSON.stringify(model)));
}

export function decodePayload(
  mod: WebAssembly.Module,
  payload: Uint8Array,
): { status: number; json?: any; text: string; bytes: Uint8Array; ms: number; memoryBytes: number } {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as Record<string, any>;
  const mem = ex.memory as WebAssembly.Memory;
  const alloc = ex.shc_alloc as (n: number) => number;
  const decode = ex.shc_decode as (p: number, n: number) => number;

  const t0 = performance.now();
  const ptr = alloc(payload.length) >>> 0;
  if (ptr === 0) {
    return { status: ST.LIMIT, text: "alloc failed", bytes: new Uint8Array(), ms: 0, memoryBytes: mem.buffer.byteLength };
  }
  new Uint8Array(mem.buffer, ptr, payload.length).set(payload);
  const rec = readRecord(mem, decode(ptr, payload.length));
  const ms = performance.now() - t0;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(rec.bytes);
  const json = rec.status === ST.OK ? JSON.parse(text) : undefined;
  return { status: rec.status, json, text, bytes: rec.bytes, ms, memoryBytes: mem.buffer.byteLength };
}

/** Reconstruct the `IpsFullModel` from `shc_decode` JSON output (bare Bundle, `{bundle, shlink}`, or `{shlink}`). */
export function modelFromOutput(output: any): IpsFullModel {
  if (output?.resourceType === "Bundle") {
    return modelFromBundle(output);
  }
  const out: any = {};
  if (output?.bundle) {
    Object.assign(out, modelFromBundle(output.bundle));
  }
  if (output?.shlink) {
    out.shlink = output.shlink;
  }
  return out;
}

function stripDateMidnight(ts: string): string {
  return ts.endsWith("T00:00:00Z") ? ts.slice(0, -10) : ts;
}

const FAST_INTERP: Record<string, string> = {
  N: "Normal",
  H: "High",
  L: "Low",
  HH: "Critical high",
  LL: "Critical low",
  A: "Abnormal",
};

const FAST_PROBLEM_SEV: Record<string, { kw: "mild" | "moderate" | "severe"; disp: string }> = {
  "255604002": { kw: "mild", disp: "Mild" },
  "6736007": { kw: "moderate", disp: "Moderate" },
  "24484000": { kw: "severe", disp: "Severe" },
};

function extractObs(r: any, isResult: boolean): ObservationEntry {
  const o: ObservationEntry = {
    code: r.code,
    date: r.effectiveDateTime,
  };
  if (r.valueQuantity) {
    o.valueQuantity = { value: r.valueQuantity.value, unit: r.valueQuantity.code ?? r.valueQuantity.unit };
  } else if (r.valueCodeableConcept) {
    o.valueCodeableConcept = r.valueCodeableConcept;
  } else if (typeof r.valueString === "string") {
    o.valueString = r.valueString;
  }
  const interpCc = r.interpretation?.[0];
  if (interpCc) {
    const c0 = !interpCc.text && interpCc.coding?.length === 1 ? interpCc.coding[0] : undefined;
    const official =
      c0 && c0.system === "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation"
        ? FAST_INTERP[c0.code]
        : undefined;
    if (official && (!c0.display || c0.display === official)) {
      o.interpretation = c0.code;
    } else {
      o.interpretation = interpCc;
    }
  }
  if (isResult) {
    const catCc = r.category?.[0];
    if (catCc) {
      const c0 = !catCc.text && catCc.coding?.length === 1 ? catCc.coding[0] : undefined;
      const isObsCat = c0?.system === "http://terminology.hl7.org/CodeSystem/observation-category";
      if (isObsCat && c0.code === "laboratory" && (!c0.display || c0.display === "Laboratory")) {
        // default laboratory category -> omitted
      } else if (isObsCat && c0.code === "imaging" && (!c0.display || c0.display === "Imaging")) {
        o.category = "imaging";
      } else {
        o.category = catCc;
      }
    }
  }
  return o;
}

export function modelFromBundle(bundle: any): any {
  const byUrl = new Map<string, any>();
  for (const e of bundle.entry ?? []) {
    byUrl.set(e.fullUrl, e.resource);
  }
  const comp = bundle.entry[0].resource;
  const pat = byUrl.get(comp.subject.reference);
  const auth = byUrl.get(comp.author[0].reference);
  const cust =
    comp.custodian?.reference && comp.custodian.reference !== comp.author[0].reference
      ? byUrl.get(comp.custodian.reference)
      : undefined;

  const model: any = {
    patient: {
      family: pat.name[0].family,
      given: pat.name[0].given,
      birthDate: pat.birthDate,
      gender: pat.gender,
      ...(pat.identifier?.[0]?.value ? { identifier: pat.identifier[0].value } : {}),
    },
    author: {
      name: auth.name,
      ...(auth.address?.[0]?.country ? { country: auth.address[0].country } : {}),
    },
    ...(cust
      ? {
          custodian: {
            name: cust.name,
            ...(cust.address?.[0]?.country ? { country: cust.address[0].country } : {}),
          },
        }
      : {}),
    date: stripDateMidnight(comp.date),
  };

  const secByCode = new Map<string, any[]>();
  for (const sec of comp.section ?? []) {
    const code = sec.code?.coding?.[0]?.code;
    if (code && Array.isArray(sec.entry)) {
      secByCode.set(
        code,
        sec.entry.map((ref: any) => byUrl.get(ref.reference)).filter(Boolean),
      );
    }
  }

  const probs = secByCode.get("11450-4");
  if (probs?.length) {
    model.problems = probs.map((c: any) => {
      let sev: any;
      if (c.severity) {
        const c0 = !c.severity.text && c.severity.coding?.length === 1 ? c.severity.coding[0] : undefined;
        const fast = c0 && c0.system === "http://snomed.info/sct" ? FAST_PROBLEM_SEV[c0.code] : undefined;
        if (fast && (!c0.display || c0.display === fast.disp)) {
          sev = fast.kw;
        } else {
          sev = c.severity;
        }
      }
      return {
        code: c.code,
        ...(c.clinicalStatus?.coding?.[0]?.code ? { clinicalStatus: c.clinicalStatus.coding[0].code } : {}),
        ...(c.verificationStatus?.coding?.[0]?.code ? { verificationStatus: c.verificationStatus.coding[0].code } : {}),
        ...(sev ? { severity: sev } : {}),
        ...(c.onsetDateTime ? { onset: c.onsetDateTime } : {}),
      };
    });
  }

  const alls = secByCode.get("48765-2");
  if (alls?.length) {
    model.allergies = alls.map((a: any) => ({
      code: a.code,
      ...(a.clinicalStatus?.coding?.[0]?.code ? { clinicalStatus: a.clinicalStatus.coding[0].code } : {}),
      ...(a.category?.[0] ? { category: a.category[0] } : {}),
      ...(a.criticality ? { criticality: a.criticality } : {}),
      ...(a.reaction?.[0]?.manifestation?.[0] ? { reaction: a.reaction[0].manifestation[0] } : {}),
      ...(a.reaction?.[0]?.severity ? { severity: a.reaction[0].severity } : {}),
      ...(a.onsetDateTime ? { onset: a.onsetDateTime } : {}),
    }));
  }

  const meds = secByCode.get("10160-0");
  if (meds?.length) {
    model.medications = meds.map((m: any) => {
      const containedMed = m.contained?.[0];
      const code = containedMed ? containedMed.code : m.medicationCodeableConcept;
      const doseForm = containedMed?.form;
      const dosage = m.dosage?.[0];
      const dq = dosage?.doseAndRate?.[0]?.doseQuantity;
      return {
        code,
        status: m.status,
        ...(dq ? { dose: { value: dq.value, unit: dq.code ?? dq.unit } } : {}),
        ...(dosage?.route ? { route: dosage.route } : {}),
        ...(doseForm ? { doseForm } : {}),
        ...(dosage?.text ? { frequency: dosage.text } : {}),
        ...(m.effectivePeriod?.start ? { start: m.effectivePeriod.start } : {}),
        ...(m.note?.[0]?.text ? { note: m.note[0].text } : {}),
      };
    });
  }

  const imms = secByCode.get("11369-6");
  if (imms?.length) {
    model.immunizations = imms.map((im: any) => ({
      vaccine: im.vaccineCode,
      date: im.occurrenceDateTime,
      status: im.status,
      ...(im.lotNumber ? { lotNumber: im.lotNumber } : {}),
    }));
  }

  const procs = secByCode.get("47519-4");
  if (procs?.length) {
    model.procedures = procs.map((pr: any) => ({
      code: pr.code,
      date: pr.performedDateTime,
      status: pr.status,
    }));
  }

  const res = secByCode.get("30954-2");
  if (res?.length) model.results = res.map((r: any) => extractObs(r, true));

  const vit = secByCode.get("8716-3");
  if (vit?.length) model.vitalSigns = vit.map((r: any) => extractObs(r, false));

  const devs = secByCode.get("46264-8");
  if (devs?.length) {
    model.devices = devs.map((dus: any) => {
      const dev = byUrl.get(dus.device.reference);
      return {
        code: dev.type,
        status: dus.status,
        ...(dus.timingPeriod?.start ? { start: dus.timingPeriod.start } : {}),
      };
    });
  }

  const soc = secByCode.get("29762-2");
  if (soc?.length) model.socialHistory = soc.map((r: any) => extractObs(r, false));

  const preg = secByCode.get("10162-6");
  if (preg?.length) model.pregnancy = preg.map((r: any) => extractObs(r, false));

  const ads = secByCode.get("42348-3");
  if (ads?.length) {
    model.advanceDirectives = ads.map((c: any) => ({
      code: c.category[0],
      status: c.status,
      ...(c.dateTime ? { date: c.dateTime } : {}),
      ...(c.policyRule?.text ? { note: c.policyRule.text } : {}),
    }));
  }

  const alerts = secByCode.get("104605-1");
  if (alerts?.length) {
    model.alerts = alerts.map((f: any) => ({
      code: f.code,
      status: f.status,
      ...(f.period?.start ? { start: f.period.start } : {}),
    }));
  }

  return model;
}
