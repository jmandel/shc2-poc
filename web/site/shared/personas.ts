// Persona metadata and on-demand model loader for lab/ and explain/ (never imported by import/).
// Full persona models are published at /codecs/cycle-log/examples/<name>.model.json and fetched
// on demand instead of being base64-inlined into app.js.

import { normalize, type CycleLog } from "../../../codecs/cycle-log/model-lib.ts";
import cycleLogData from "../../generated/cycle-log-data.json" with { type: "json" };

export const PERSONA_LIST: { name: string; title: string; outOfVocabulary: boolean }[] = cycleLogData.personas;
const PERSONAS = PERSONA_LIST;

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

const modelCache = new Map<string, CycleLog>();

export function clearPersonaCache(): void {
  modelCache.clear();
}

export async function personaModel(name: string, fetchFn?: typeof fetch): Promise<CycleLog> {
  if (!fetchFn) {
    const hit = modelCache.get(name);
    if (hit) return structuredClone(hit);
  }
  const p = PERSONAS.find((x) => x.name === name);
  if (!p) throw new Error(`unknown persona ${name}`);
  let raw: unknown;
  if (fetchFn || isBrowserHttp()) {
    const base = isBrowserHttp() ? location.href : "https://lab.smarthealth.cards/codecs/cycle-log/lab/";
    const url = new URL(`../examples/${name}.model.json`, base).href;
    const res = await (fetchFn ?? fetch)(url, { method: "GET" });
    if (!res.ok) throw new Error(`Could not load persona model ${name} (${url}): HTTP ${res.status}`);
    raw = await res.json();
  } else {
    const bunRuntime = (globalThis as { Bun?: { file: (path: string) => { json: () => Promise<unknown> } } }).Bun;
    if (!bunRuntime) throw new Error(`Cannot load persona model ${name} in this environment`);
    raw = await bunRuntime.file(`codecs/cycle-log/examples/${name}.model.json`).json();
  }
  const m = normalize(raw as CycleLog);
  if (!fetchFn) modelCache.set(name, m);
  return structuredClone(m);
}
