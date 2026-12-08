/**
 * web/stores/lab-store.ts — Headless Zustand store for the Squeeze lab.
 *
 * Pure URL hash parsing/formatting and reactive state transitions with zero DOM manipulation,
 * so the entire lab pipeline can be exercised headlessly in unit tests.
 */
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import type { CycleLog } from "../../codecs/cycle-log/model-lib.ts";
import { stringifyCardContents } from "../../codecs/cycle-log/to-bundle.ts";
import { pack } from "../../src/card.ts";
import { bytesToDigits } from "../../src/transport.ts";
import type { QrCode } from "../../src/qr.ts";
import { decodeInput, traceInput } from "../site/shared/codec.ts";
import {
  editModel,
  hasTimes,
  multiEntryDays,
  spans,
  TOGGLES,
  type LabSettings,
  type TimesSetting,
  type ToggleId,
} from "../site/shared/model-edit.ts";
import { qrFor, type QrForm } from "../site/shared/qrfit.ts";
import { categoryRows, parseTrace, type Trace } from "../site/shared/trace.ts";
import { TERMS } from "../site/shared/terms.ts";
import {
  CODEC_SHA256,
  deflateRaw,
  encodeCard,
  num,
  unwrapDecodedBundleText,
  type Modules,
} from "../site/shared/runtime.ts";
import { PERSONA_LIST, personaModel } from "../site/shared/personas.ts";

const utf8 = new TextEncoder();

export const DEFAULT_PERSONA = "power-tracker";

export const TIMES_OPTIONS: readonly [TimesSetting, string][] = [
  ["keep", "as recorded"],
  ["drop", "dropped (each entry keeps its day)"],
];

export interface LabUrlState {
  persona: string;
  span: string;
  off: ToggleId[];
  form: QrForm;
  times: TimesSetting;
  oneEntry: boolean;
}

export interface PersonaReference {
  input: Uint8Array;
  cardBytes: number;
  cats: Record<string, number>;
  declarations: number;
  declSymbols: number;
}

export interface LabResult {
  editedModel: CycleLog;
  modelJsonBytes: number;
  inputBytes: Uint8Array;
  cardBytes: Uint8Array;
  digits: string;
  qr: QrCode | null;
  encodeMs: number;
  decodeMs: number | null;
  roundTripSame: boolean | null;
  decodeError: { statusName: string; message: string } | null;
  bundleText: string | null;
  bundleBytes: number | null;
  entries: number | null;
  deflatedBytes: number | null;
  trace: Trace | null;
  refusal: { statusName: string; message: string } | null;
  timesEffectText: string | null;
  oneEffectText: string | null;
  readyCount: number;
}

export interface LabStoreDeps {
  loadPersonaModel?: (name: string) => Promise<CycleLog>;
  deflateRawImpl?: (bytes: Uint8Array) => Promise<Uint8Array>;
  personaNames?: string[];
}

export interface LabStoreState extends LabUrlState {
  loading: boolean;
  error: string | null;
  baseModel: CycleLog | null;
  references: Record<string, PersonaReference>;
  result: LabResult | null;

  setError: (error: string | null) => void;
  selectPersona: (name: string, keepSettings?: boolean) => Promise<void>;
  setSpan: (span: string) => Promise<void>;
  toggleCategory: (id: ToggleId) => Promise<void>;
  setTimes: (times: TimesSetting) => Promise<void>;
  setOneEntry: (oneEntry: boolean) => Promise<void>;
  setForm: (form: QrForm) => Promise<void>;
  reset: () => Promise<void>;
  setModulesAndCompute: (mods: Modules, initialHash?: string) => Promise<void>;
}

const VALID_TOGGLE_IDS = new Set<string>(TOGGLES.map((t) => t.id));

/** Pure parser for the squeeze lab's URL fragment (e.g. `#p=copper-iud&span=3m&off=bbt,sleep&qr=bare`). */
export function parseLabHash(hash: string): LabUrlState {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const rawPersona = q.get("p");
  const persona = PERSONA_LIST.some((p) => p.name === rawPersona) ? rawPersona! : DEFAULT_PERSONA;
  const offSeen = new Set<ToggleId>();
  const off: ToggleId[] = [];
  for (const item of (q.get("off") ?? "").split(",")) {
    if (VALID_TOGGLE_IDS.has(item)) {
      const id = item as ToggleId;
      if (!offSeen.has(id)) {
        offSeen.add(id);
        off.push(id);
      }
    }
  }
  return {
    persona,
    span: q.get("span") ?? "all",
    off,
    form: q.get("qr") === "bare" ? "bare" : "viewer",
    times: q.get("times") === "drop" ? "drop" : "keep",
    oneEntry: q.get("one") === "1",
  };
}

/** Pure serializer for the squeeze lab's URL fragment. */
export function formatLabHash(s: LabUrlState): string {
  const q = new URLSearchParams({ p: s.persona });
  if (s.span !== "all") q.set("span", s.span);
  if (s.off.length > 0) q.set("off", s.off.join(","));
  if (s.form === "bare") q.set("qr", "bare");
  if (s.times !== "keep") q.set("times", String(s.times));
  if (s.oneEntry) q.set("one", "1");
  return "#" + q.toString();
}

/** True when any omission setting diverges from the unedited sample record. */
export function isEditedState(
  s: Pick<LabUrlState, "span" | "off" | "times" | "oneEntry">,
): boolean {
  return !(s.span === "all" && s.off.length === 0 && s.times === "keep" && !s.oneEntry);
}

/** Resolves the store's span key and toggles into `LabSettings` for `editModel()`. */
export function settingsForModel(
  base: CycleLog,
  s: Pick<LabUrlState, "span" | "off" | "times" | "oneEntry">,
): LabSettings {
  const spList = spans(base);
  const chosen = spList.find((item) => item.key === s.span) ?? spList[spList.length - 1]!;
  return {
    spanDays: chosen.days,
    off: [...s.off],
    times: s.times,
    oneEntry: s.oneEntry,
  };
}

const cardLength = (input: Uint8Array) =>
  pack({ codec: { sha256: CODEC_SHA256 }, input }).length;

export function createLabStore(deps: LabStoreDeps = {}) {
  const loadModel = deps.loadPersonaModel ?? ((name: string) => personaModel(name));
  const deflateFn = deps.deflateRawImpl ?? deflateRaw;
  const preloadNames = deps.personaNames ?? PERSONA_LIST.map((p) => p.name);

  let mods: Modules | null = null;
  let generation = 0;

  async function computeReference(
    activeMods: Modules,
    name: string,
    existing: Record<string, PersonaReference>,
  ): Promise<PersonaReference> {
    const hit = existing[name];
    if (hit) return hit;
    const model = await loadModel(name);
    const enc = await encodeCard(activeMods.codec, model);
    if (enc.status !== 0) {
      throw new Error(`${name}: the codec refused the unedited ${TERMS.sample}: ${enc.text}`);
    }
    const traceRes = await traceInput(activeMods.tools, enc.bytes);
    const trace = parseTrace(traceRes.text);
    const cats: Record<string, number> = {};
    for (const row of categoryRows(trace)) {
      cats[row.cat] = row.cost;
    }
    const declSymbols = trace.symbols.filter((sym) => sym.cat === "declarations").length;
    return {
      input: enc.bytes,
      cardBytes: cardLength(enc.bytes),
      cats,
      declarations: cats.declarations ?? 0,
      declSymbols,
    };
  }

  return createStore<LabStoreState>((set, get) => {
    async function compute(): Promise<void> {
      const activeMods = mods;
      const base = get().baseModel;
      if (!activeMods || !base) return;

      const gen = ++generation;
      const s = get();
      const currentSettings = settingsForModel(base, s);
      const editedModel = editModel(base, currentSettings);
      const enc = await encodeCard(activeMods.codec, editedModel);
      if (gen !== generation) return;

      if (enc.status !== 0) {
        set({
          result: {
            editedModel,
            modelJsonBytes: utf8.encode(JSON.stringify(editedModel)).length,
            inputBytes: new Uint8Array(),
            cardBytes: new Uint8Array(),
            digits: "",
            qr: null,
            encodeMs: enc.ms,
            decodeMs: null,
            roundTripSame: null,
            decodeError: null,
            bundleText: null,
            bundleBytes: null,
            entries: null,
            deflatedBytes: null,
            trace: null,
            refusal: { statusName: enc.statusName, message: enc.text },
            timesEffectText: null,
            oneEffectText: null,
            readyCount: 0,
          },
        });
        return;
      }

      const cardBytes = pack({ codec: { sha256: CODEC_SHA256 }, input: enc.bytes });
      const digits = bytesToDigits(cardBytes);
      const qr = qrFor(cardBytes, s.form);
      const modelJsonBytes = utf8.encode(JSON.stringify(editedModel)).length;

      const baseResult: LabResult = {
        editedModel,
        modelJsonBytes,
        inputBytes: enc.bytes,
        cardBytes,
        digits,
        qr,
        encodeMs: enc.ms,
        decodeMs: null,
        roundTripSame: null,
        decodeError: null,
        bundleText: null,
        bundleBytes: null,
        entries: null,
        deflatedBytes: null,
        trace: null,
        refusal: null,
        timesEffectText: null,
        oneEffectText: null,
        readyCount: 0,
      };
      set({ result: baseResult });

      const traceRes = await traceInput(activeMods.tools, enc.bytes);
      if (gen !== generation) return;
      const trace = parseTrace(traceRes.text);
      set((cur) => (cur.result ? { result: { ...cur.result, trace } } : cur));

      const dec = await decodeInput(activeMods.codec, enc.bytes);
      if (gen !== generation) return;
      if (dec.status !== 0) {
        set((cur) =>
          cur.result
            ? {
                result: {
                  ...cur.result,
                  decodeError: { statusName: dec.statusName, message: dec.text },
                },
              }
            : cur,
        );
        return;
      }

      const expected = stringifyCardContents(editedModel);
      const roundTripSame = dec.text === expected;
      const bundleText = unwrapDecodedBundleText(dec.text);
      const bundleUtf8 = utf8.encode(bundleText);
      const entries = (JSON.parse(bundleText).entry as unknown[]).length;
      const deflated = await deflateFn(bundleUtf8);
      if (gen !== generation) return;

      set((cur) =>
        cur.result
          ? {
              result: {
                ...cur.result,
                decodeMs: dec.ms,
                roundTripSame,
                bundleText,
                bundleBytes: bundleUtf8.length,
                entries,
                deflatedBytes: deflated.length,
              },
            }
          : cur,
      );

      let timesEffectText: string | null = null;
      let oneEffectText: string | null = null;
      const timed = hasTimes(base);
      const multi = multiEntryDays(base);
      if (timed || multi > 0) {
        const currentLen = cardBytes.length;
        const sizeFor = async (next: LabSettings): Promise<number | null> => {
          const e = await encodeCard(activeMods.codec, editModel(base, next));
          return e.status === 0 ? cardLength(e.bytes) : null;
        };
        const delta = (n: number | null) =>
          n == null
            ? "refused"
            : `${n - currentLen > 0 ? "+" : n - currentLen < 0 ? "−" : "±"}${num.format(Math.abs(n - currentLen))} B`;

        if (timed) {
          const parts: string[] = [];
          for (const [v, label] of TIMES_OPTIONS) {
            if (v === s.times) continue;
            const n = await sizeFor({ ...currentSettings, times: v });
            if (gen !== generation) return;
            parts.push(`${label.replace(/ \(.*\)$/, "")} ${delta(n)}`);
          }
          timesEffectText = `Against this card: ${parts.join("; ")}.`;
        }
        if (multi > 0) {
          const n = await sizeFor({ ...currentSettings, oneEntry: !s.oneEntry });
          if (gen !== generation) return;
          oneEffectText = s.oneEntry
            ? `Keeping every entry: ${delta(n)}.`
            : `Saves: ${delta(n)}.`;
        }
      }

      if (gen !== generation) return;
      set((cur) =>
        cur.result
          ? {
              result: {
                ...cur.result,
                timesEffectText,
                oneEffectText,
                readyCount: gen,
              },
            }
          : cur,
      );
    }

    return {
      persona: DEFAULT_PERSONA,
      span: "all",
      off: [],
      form: "viewer",
      times: "keep",
      oneEntry: false,
      loading: true,
      error: null,
      baseModel: null,
      references: {},
      result: null,

      setError: (error) => set({ error, loading: false }),

      selectPersona: async (name, keepSettings = false) => {
        const selectGen = ++generation;
        const prev = get();
        const nextSpan = keepSettings ? prev.span : "all";
        const nextOff = keepSettings ? prev.off : [];
        const nextTimes = keepSettings ? prev.times : "keep";
        const nextOneEntry = keepSettings ? prev.oneEntry : false;

        set({
          persona: name,
          span: nextSpan,
          off: nextOff,
          times: nextTimes,
          oneEntry: nextOneEntry,
        });

        const base = await loadModel(name);
        if (selectGen !== generation) return;

        const validSpan = spans(base).some((sp) => sp.key === nextSpan) ? nextSpan : "all";

        if (mods && !get().references[name]) {
          const ref = await computeReference(mods, name, get().references);
          if (selectGen !== generation) return;
          set((cur) => ({
            baseModel: base,
            span: validSpan,
            references: { ...cur.references, [name]: ref },
          }));
        } else {
          set({ baseModel: base, span: validSpan });
        }

        await compute();
      },

      setSpan: async (span) => {
        set({ span });
        await compute();
      },

      toggleCategory: async (id) => {
        const cur = get().off;
        const off = cur.includes(id) ? cur.filter((item) => item !== id) : [...cur, id];
        set({ off });
        await compute();
      },

      setTimes: async (times) => {
        set({ times });
        await compute();
      },

      setOneEntry: async (oneEntry) => {
        set({ oneEntry });
        await compute();
      },

      setForm: async (form) => {
        set({ form });
        await compute();
      },

      reset: async () => {
        set({
          span: "all",
          off: [],
          times: "keep",
          oneEntry: false,
        });
        if (get().baseModel) {
          await compute();
        }
      },

      setModulesAndCompute: async (loadedMods, initialHash) => {
        const bootGen = ++generation;
        mods = loadedMods;

        if (initialHash !== undefined) {
          const parsed = parseLabHash(initialHash);
          set({
            ...parsed,
            loading: true,
            error: null,
          });
        } else {
          set({ loading: true, error: null });
        }

        try {
          const targetPersona = get().persona;
          const namesToPreload = preloadNames.includes(targetPersona)
            ? preloadNames
            : [...preloadNames, targetPersona];

          await Promise.all(namesToPreload.map((name) => loadModel(name)));
          if (bootGen !== generation) return;

          const refs: Record<string, PersonaReference> = { ...get().references };
          for (const name of namesToPreload) {
            refs[name] = await computeReference(loadedMods, name, refs);
            if (bootGen !== generation) return;
          }

          const base = await loadModel(targetPersona);
          if (bootGen !== generation) return;

          const curSpan = get().span;
          const validSpan = spans(base).some((sp) => sp.key === curSpan) ? curSpan : "all";

          set({
            references: refs,
            baseModel: base,
            span: validSpan,
            loading: false,
            error: null,
          });

          await compute();
        } catch (e) {
          if (bootGen !== generation) return;
          set({
            loading: false,
            error: `The lab could not start: ${(e as Error).message}`,
          });
        }
      },
    };
  });
}

export const labStore = createLabStore();

export function useLabStore<T>(selector: (state: LabStoreState) => T): T {
  return useStore(labStore, selector);
}
