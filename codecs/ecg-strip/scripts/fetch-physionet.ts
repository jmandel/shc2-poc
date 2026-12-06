#!/usr/bin/env bun
/**
 * Fetches 8 real open-access human ECG rhythm strips from PhysioNet (ODC-By 1.0):
 *  - MIT-BIH Arrhythmia Database (https://physionet.org/content/mitdb/1.0.0/)
 *  - European ST-T Database (https://physionet.org/content/edb/1.0.0/)
 *
 * Verifies every selected 10-second window against the database's cardiologist
 * `.atr` annotations and writes closed FHIR R4 `EcgStripBundleCard` JSON examples into `../examples/`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildEcgStripCard, validateEcgStripCard, type LeadName } from "../test-helpers.ts";

const MITDB_BASE = "https://physionet.org/files/mitdb/1.0.0/";
const EDB_BASE = "https://physionet.org/files/edb/1.0.0/";

const BEAT_CODES: Record<number, string> = {
  1: "N", 2: "L", 3: "R", 4: "a", 5: "V", 6: "F", 7: "J", 8: "A", 9: "S",
  10: "E", 11: "j", 12: "/", 13: "Q", 14: "~", 16: "|", 18: "s", 19: "T",
  22: "\"", 28: "+", 31: "!", 32: "[", 33: "!", 34: "]", 38: "f",
};

interface AtrAnn {
  sample: number;
  sym: string;
  aux?: string;
}

function parseAtr(buf: Uint8Array): AtrAnn[] {
  const out: AtrAnn[] = [];
  let t = 0;
  let i = 0;
  while (i + 1 < buf.length) {
    const w = buf[i]! | (buf[i + 1]! << 8);
    i += 2;
    const code = w >> 10;
    const interval = w & 0x3ff;
    if (code === 0 && interval === 0) break;
    if (code === 59) {
      const hi = buf[i]! | (buf[i + 1]! << 8);
      const lo = buf[i + 2]! | (buf[i + 3]! << 8);
      i += 4;
      t += ((hi << 16) | lo) | 0;
    } else if (code === 60 || code === 61 || code === 62) {
      // NUM, SUB, CHN metadata for preceding annotation
    } else if (code === 63) {
      const aux = new TextDecoder("ascii").decode(buf.subarray(i, i + interval)).replace(/\0+$/, "");
      i += interval + (interval & 1);
      if (out.length > 0) out[out.length - 1]!.aux = aux;
    } else {
      t += interval;
      out.push({ sample: t, sym: BEAT_CODES[code] ?? `#${code}` });
    }
  }
  return out;
}

/** Decodes WFDB format 212 (3 bytes per 2-channel 12-bit signed sample pair). */
function decodeFormat212(buf: Uint8Array, adcZero0: number, adcZero1: number): [number[], number[]] {
  const n = Math.floor(buf.length / 3);
  const c0: number[] = new Array(n);
  const c1: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b0 = buf[3 * i]!;
    const b1 = buf[3 * i + 1]!;
    const b2 = buf[3 * i + 2]!;
    let s0 = b0 | ((b1 & 0x0f) << 8);
    if (s0 & 0x800) s0 -= 4096;
    let s1 = b2 | ((b1 & 0xf0) << 4);
    if (s1 & 0x800) s1 -= 4096;
    c0[i] = s0 - adcZero0;
    c1[i] = s1 - adcZero1;
  }
  return [c0, c1];
}

async function fetchBytes(url: string, range?: [number, number]): Promise<Uint8Array> {
  const headers: Record<string, string> = {};
  if (range) headers.Range = `bytes=${range[0]}-${range[1] - 1}`;
  const resp = await fetch(url, { headers });
  if (!resp.ok && resp.status !== 206) throw new Error(`HTTP ${resp.status} fetching ${url}`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (range && resp.status === 200) return buf.subarray(range[0], range[1]);
  return buf;
}

interface StripSpec {
  id: string;
  db: "mitdb" | "edb";
  record: string;
  startSec: number;
  durSec: number;
  channel: 0 | 1;
  patient: { family: string; given: string[]; birthDate: string };
  recordedAt: string;
  interpretation: { system: string; code: string; display: string; text: string };
  verify: (anns: AtrAnn[], fs: number) => string;
}

const STRIPS: StripSpec[] = [
  {
    id: "nsr",
    db: "mitdb",
    record: "100",
    startSec: 10,
    durSec: 10,
    channel: 0,
    patient: { family: "Alvarez", given: ["Elena"], birthDate: "1974-03-19" },
    recordedAt: "2026-04-12T08:15:00Z",
    interpretation: {
      system: "http://snomed.info/sct",
      code: "426783006",
      display: "ECG: sinus rhythm",
      text: "Normal sinus rhythm (~74 bpm)",
    },
    verify: (anns) => {
      const beats = anns.filter((a) => a.sym === "N");
      if (beats.length < 10) throw new Error(`nsr: expected >=10 N beats, got ${beats.length}`);
      return `${beats.length} consecutive Normal (N) beats`;
    },
  },
  {
    id: "afib",
    db: "mitdb",
    record: "201",
    startSec: 10,
    durSec: 10,
    channel: 0,
    patient: { family: "Okafor", given: ["Samuel"], birthDate: "1956-11-04" },
    recordedAt: "2026-04-12T09:40:00Z",
    interpretation: {
      system: "http://snomed.info/sct",
      code: "49436004",
      display: "Atrial fibrillation",
      text: "Atrial fibrillation with irregularly irregular R-R intervals",
    },
    verify: (anns, fs) => {
      const beats = anns.filter((a) => a.sym === "N");
      const rrs: number[] = [];
      for (let i = 1; i < beats.length; i++) rrs.push(Math.round(((beats[i]!.sample - beats[i - 1]!.sample) / fs) * 1000));
      const spread = Math.max(...rrs) - Math.min(...rrs);
      if (spread < 300) throw new Error(`afib: expected RR spread >= 300 ms, got ${spread} ms`);
      return `${beats.length} beats in (AFIB, R-R range ${Math.min(...rrs)}-${Math.max(...rrs)} ms (spread ${spread} ms)`;
    },
  },
  {
    id: "bigeminy",
    db: "mitdb",
    record: "106",
    startSec: 750,
    durSec: 10,
    channel: 0,
    patient: { family: "Kowalski", given: ["Marta"], birthDate: "1962-07-28" },
    recordedAt: "2026-04-12T10:25:00Z",
    interpretation: {
      system: "http://snomed.info/sct",
      code: "11157007",
      display: "Ventricular bigeminy",
      text: "Ventricular bigeminy (alternating normal sinus beats and PVCs)",
    },
    verify: (anns) => {
      const seq = anns.filter((a) => a.sym === "N" || a.sym === "V").map((a) => a.sym);
      const vs = seq.filter((s) => s === "V").length;
      if (vs < 6) throw new Error(`bigeminy: expected >=6 PVCs, got ${vs}`);
      for (let i = 1; i < seq.length; i++) {
        if (seq[i] === seq[i - 1]) throw new Error(`bigeminy: non-alternating sequence ${seq.join("")}`);
      }
      return `alternating ${seq.join("-")} (${vs} PVCs)`;
    },
  },
  {
    id: "lbbb",
    db: "mitdb",
    record: "109",
    startSec: 0,
    durSec: 10,
    channel: 0,
    patient: { family: "Chen", given: ["Robert"], birthDate: "1951-09-12" },
    recordedAt: "2026-04-12T11:05:00Z",
    interpretation: {
      system: "http://snomed.info/sct",
      code: "164909002",
      display: "Electrocardiogram: left bundle branch block",
      text: "Complete left bundle branch block (wide notched QRS)",
    },
    verify: (anns) => {
      const lBeats = anns.filter((a) => a.sym === "L");
      if (lBeats.length < 12) throw new Error(`lbbb: expected >=12 L beats, got ${lBeats.length}`);
      return `${lBeats.length} consecutive LBBB (L) beats`;
    },
  },
  {
    id: "paced",
    db: "mitdb",
    record: "107",
    startSec: 0,
    durSec: 10,
    channel: 0,
    patient: { family: "Lindqvist", given: ["Henrik"], birthDate: "1945-01-30" },
    recordedAt: "2026-04-12T12:10:00Z",
    interpretation: {
      system: "http://snomed.info/sct",
      code: "10370003",
      display: "Rhythm from artificial pacing",
      text: "Ventricular paced rhythm with pacemaker spikes",
    },
    verify: (anns) => {
      const paced = anns.filter((a) => a.sym === "/");
      if (paced.length < 10) throw new Error(`paced: expected >=10 paced beats, got ${paced.length}`);
      return `${paced.length} consecutive ventricular paced (/) beats`;
    },
  },
  {
    id: "vtach",
    db: "mitdb",
    record: "207",
    startSec: 38,
    durSec: 10,
    channel: 0,
    patient: { family: "Patel", given: ["Vikram"], birthDate: "1958-06-05" },
    recordedAt: "2026-04-12T13:45:00Z",
    interpretation: {
      system: "http://snomed.info/sct",
      code: "25569003",
      display: "Ventricular tachycardia",
      text: "Ventricular tachycardia degenerating into ventricular flutter",
    },
    verify: (anns) => {
      const hasVt = anns.some((a) => a.aux === "(VT");
      const hasVfl = anns.some((a) => a.aux === "(VFL");
      const waves = anns.filter((a) => a.sym === "!").length;
      if (!hasVt || !hasVfl || waves < 15) {
        throw new Error(`vtach: expected (VT + (VFL + >=15 flutter waves, got vt=${hasVt} vfl=${hasVfl} waves=${waves}`);
      }
      return `(VT onset -> (VFL with ${waves} ventricular flutter waves`;
    },
  },
  {
    id: "av-block",
    db: "mitdb",
    record: "231",
    startSec: 98,
    durSec: 10,
    channel: 0,
    patient: { family: "Moreau", given: ["Claire"], birthDate: "1948-12-17" },
    recordedAt: "2026-04-12T14:20:00Z",
    interpretation: {
      system: "http://snomed.info/sct",
      code: "28189009",
      display: "Mobitz type II atrioventricular block",
      text: "2nd-degree AV block (Mobitz II, 2:1 conduction with dropped beats)",
    },
    verify: (anns) => {
      const dropped = anns.filter((a) => a.aux === "MISSB").length;
      if (dropped < 4) throw new Error(`av-block: expected >=4 MISSB dropped beats, got ${dropped}`);
      return `${dropped} dropped beats (MISSB) during (BII 2:1 AV block`;
    },
  },
  {
    id: "stemi",
    db: "edb",
    record: "e0103",
    startSec: 975,
    durSec: 10,
    channel: 1,
    patient: { family: "Conti", given: ["Marco"], birthDate: "1964-08-22" },
    recordedAt: "2026-04-12T15:05:00Z",
    interpretation: {
      system: "http://snomed.info/sct",
      code: "164931005",
      display: "ST elevation",
      text: "Acute ST-segment elevation (+0.20 mV inferior myocardial ischemia, RCA)",
    },
    verify: (anns) => {
      const st = anns.find((a) => a.aux?.includes("AST1+200"));
      if (!st) throw new Error("stemi: expected AST1+200 peak ST-elevation marker");
      return `confirmed ${st.aux} ST-elevation peak (+200 uV)`;
    },
  },
];

function fmtOffset(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const examplesDir = fileURLToPath(new URL("../examples/", import.meta.url));
mkdirSync(examplesDir, { recursive: true });

for (const spec of STRIPS) {
  const base = spec.db === "mitdb" ? MITDB_BASE : EDB_BASE;
  const heaText = new TextDecoder().decode(await fetchBytes(`${base}${spec.record}.hea`));
  const lines = heaText.trim().split(/\r?\n/);
  const fs = Number(lines[0]!.split(/\s+/)[2]);
  const s0 = lines[1]!.split(/\s+/);
  const s1 = lines[2]!.split(/\s+/);
  const z0 = Number(s0[4]);
  const z1 = Number(s1[4]);
  const sig = spec.channel === 0 ? s0 : s1;
  const gainAduPerMv = Number(sig[2]!.split("(")[0]);
  const microvoltsPerUnit = Math.round(1000 / gainAduPerMv);
  if (microvoltsPerUnit * gainAduPerMv !== 1000) {
    throw new Error(`${spec.record}: non-integer microvoltsPerUnit for gain ${gainAduPerMv}`);
  }
  const lead = sig[8]! as LeadName;

  const startSample = Math.round(spec.startSec * fs);
  const numSamples = Math.round(spec.durSec * fs);
  const endSample = startSample + numSamples;

  const atr = parseAtr(await fetchBytes(`${base}${spec.record}.atr`));
  const winAnns = atr.filter((a) => a.sample >= startSample && a.sample < endSample);
  const summary = spec.verify(winAnns, fs);

  const datSlice = await fetchBytes(`${base}${spec.record}.dat`, [startSample * 3, endSample * 3]);
  const [c0, c1] = decodeFormat212(datSlice, z0, z1);
  const samples = spec.channel === 0 ? c0 : c1;

  const dbLabel = spec.db === "mitdb" ? "PhysioNet MIT-BIH Arrhythmia DB" : "PhysioNet European ST-T DB";
  const card = buildEcgStripCard({
    patient: spec.patient,
    source: { name: dbLabel, version: `${spec.db}/${spec.record}` },
    recordedAt: spec.recordedAt,
    sampleRateHz: fs,
    microvoltsPerUnit,
    interpretation: spec.interpretation,
    note: `${dbLabel} ${spec.record} (${lead}) @ ${fmtOffset(spec.startSec)} (${spec.durSec}s, ODC-By 1.0)`,
    leads: [{ lead, samples }],
  });

  const errs = validateEcgStripCard(card);
  if (errs.length) throw new Error(`${spec.id} validation failed: ${errs.join("; ")}`);

  const outPath = `${examplesDir}${spec.id}.json`;
  writeFileSync(outPath, JSON.stringify(card) + "\n", "utf8");
  console.log(`✓ ${spec.id.padEnd(9)} ${spec.db}/${spec.record.padEnd(5)} ${lead.padEnd(5)} ${fs}Hz ${numSamples} smp | ${summary}`);
}
