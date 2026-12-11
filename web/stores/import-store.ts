/**
 * web/stores/import-store.ts — Headless Zustand store for the Calendar Import app.
 *
 * Zero React mounting or DOM access required (`createImportStore()`).
 */
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { CALENDAR_YEAR_ICS } from "../../codecs/cycle-log/calendar-sample.ts";
import { importIcs, type ImportReport } from "../../codecs/cycle-log/import-ics.ts";
import { datedSpan, dayDiff, MAX_DAYS, type CycleLog } from "../../codecs/cycle-log/model-lib.ts";
import { CODEC_SHA256, encodeCard } from "../site/shared/runtime.ts";
import { MERKLE_CODEC_ID, pack } from "../../src/card.ts";
import { encodeQr, type QrCode } from "../../src/qr.ts";
import { bytesToDigits, SCHEME } from "../../src/transport.ts";
import {
  looksLikeCalendar,
  unmatchedTitles,
  watchingMatcher,
  type Unmatched,
} from "../core/import/ignored.ts";

export interface ImportWindow {
  start: string;
  days: number;
}

export interface ImportCurrent {
  model: CycleLog;
  report: ImportReport;
}

export interface ImportSeen {
  unmatched: Unmatched[];
  ticked: Unmatched[];
}

export interface EncodedCardResult {
  card: Uint8Array | null;
  digits: string | null;
  qr: QrCode | null;
  encodeError: string | null;
  readyCount: number;
}

export interface ImportStoreState {
  text: string;
  fileLabel: string;
  win: ImportWindow | null;
  /** The window was chosen (by the person, or by the sample); otherwise it follows the days found. */
  winChosen: boolean;
  /** Titles the person ticked as bleeding days, among those the title rule does not use. */
  ticked: string[];
  current: ImportCurrent | null;
  seen: ImportSeen;
  parseError: string | null;
  notCalendar: boolean;
  encodedCard: EncodedCardResult;

  /* Actions */
  loadText: (text: string, label: string) => void;
  loadSample: () => void;
  setWindow: (start: string, end: string) => void;
  toggleTick: (title: string) => void;
  encodeWithCodec: (codec: WebAssembly.Module, siteRootUrl?: string) => Promise<void>;
}

const EMPTY_SEEN: ImportSeen = { unmatched: [], ticked: [] };
const DEFAULT_SITE_ROOT = "https://lab.smarthealth.cards/";

function clearEncodedCard(prev: EncodedCardResult): EncodedCardResult {
  return {
    card: null,
    digits: null,
    qr: null,
    encodeError: null,
    readyCount: prev.readyCount,
  };
}

function parseCalendar(
  text: string,
  win: ImportWindow | null,
  winChosen: boolean,
  ticked: string[],
): Pick<ImportStoreState, "current" | "seen" | "parseError" | "notCalendar" | "win" | "winChosen"> {
  if (!text) {
    return {
      current: null,
      seen: EMPTY_SEEN,
      parseError: null,
      notCalendar: false,
      win,
      winChosen,
    };
  }
  if (!looksLikeCalendar(text)) {
    return {
      current: null,
      seen: EMPTY_SEEN,
      parseError: null,
      notCalendar: true,
      win,
      winChosen,
    };
  }
  try {
    const w = watchingMatcher(new Set(ticked));
    const current = importIcs(text, { ...(winChosen && win ? { window: win } : {}), match: w.match });
    const seen: ImportSeen = {
      unmatched: unmatchedTitles(current.report),
      ticked: w.ticked(),
    };
    const sp = datedSpan(current.model);
    const nextWin = winChosen ? win : sp ? { start: sp.start, days: sp.days } : null;
    return {
      current,
      seen,
      parseError: null,
      notCalendar: false,
      win: nextWin,
      winChosen,
    };
  } catch (e) {
    return {
      current: null,
      seen: EMPTY_SEEN,
      parseError: (e as Error).message,
      notCalendar: false,
      win,
      winChosen,
    };
  }
}

export function createImportStore() {
  let encodeSeq = 0;

  return createStore<ImportStoreState>((set, get) => ({
    text: "",
    fileLabel: "",
    win: null,
    winChosen: false,
    ticked: [],
    current: null,
    seen: EMPTY_SEEN,
    parseError: null,
    notCalendar: false,
    encodedCard: {
      card: null,
      digits: null,
      qr: null,
      encodeError: null,
      readyCount: 0,
    },

    loadText: (text, label) => {
      encodeSeq++;
      const parsed = parseCalendar(text, null, false, []);
      set((s) => ({
        text,
        fileLabel: label,
        ticked: [],
        ...parsed,
        encodedCard: clearEncodedCard(s.encodedCard),
      }));
    },

    loadSample: () => {
      encodeSeq++;
      const sampleWin: ImportWindow = { start: "2026-01-01", days: 365 };
      const parsed = parseCalendar(CALENDAR_YEAR_ICS, sampleWin, true, []);
      set((s) => ({
        text: CALENDAR_YEAR_ICS,
        fileLabel: "the sample calendar",
        ticked: [],
        ...parsed,
        encodedCard: clearEncodedCard(s.encodedCard),
      }));
    },

    setWindow: (start, end) => {
      if (!start || !end || end < start) return;
      const cur = get();
      if (!cur.text) return;
      encodeSeq++;
      const nextWin: ImportWindow = {
        start,
        days: Math.min(MAX_DAYS, dayDiff(start, end) + 1),
      };
      const parsed = parseCalendar(cur.text, nextWin, true, cur.ticked);
      set((s) => ({
        ...parsed,
        encodedCard: clearEncodedCard(s.encodedCard),
      }));
    },

    toggleTick: (title) => {
      const cur = get();
      if (!cur.text) return;
      encodeSeq++;
      const nextTicked = cur.ticked.includes(title)
        ? cur.ticked.filter((x) => x !== title)
        : [...cur.ticked, title];
      const parsed = parseCalendar(cur.text, cur.win, cur.winChosen, nextTicked);
      set((s) => ({
        ticked: nextTicked,
        ...parsed,
        encodedCard: clearEncodedCard(s.encodedCard),
      }));
    },

    encodeWithCodec: async (codec, siteRootUrl = DEFAULT_SITE_ROOT) => {
      const cur = get().current;
      if (!cur) return;
      const seq = ++encodeSeq;
      try {
        const enc = await encodeCard(codec, cur.model);
        if (seq !== encodeSeq) return;
        if (enc.status !== 0) {
          set((s) => ({
            encodedCard: {
              card: null,
              digits: null,
              qr: null,
              encodeError: `The codec could not make a card from this record (${enc.statusName}): ${enc.text}`,
              readyCount: s.encodedCard.readyCount,
            },
          }));
          return;
        }
        const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: enc.bytes });
        const digits = bytesToDigits(card);
        let qr: QrCode | null = null;
        try {
          qr = encodeQr(
            [
              { mode: "byte", data: `${siteRootUrl}#${SCHEME}` },
              { mode: "numeric", data: digits },
            ],
            { ecLevel: "L" },
          );
        } catch {
          /* too large for a QR code */
        }
        set((s) => ({
          encodedCard: {
            card,
            digits,
            qr,
            encodeError: null,
            readyCount: s.encodedCard.readyCount + 1,
          },
        }));
      } catch (e) {
        if (seq !== encodeSeq) return;
        set((s) => ({
          encodedCard: {
            card: null,
            digits: null,
            qr: null,
            encodeError: `The codec could not make a card from this record: ${(e as Error).message}`,
            readyCount: s.encodedCard.readyCount,
          },
        }));
      }
    },
  }));
}

export const importStore = createImportStore();

export function useImportStore<T>(selector: (state: ImportStoreState) => T): T {
  return useStore(importStore, selector);
}
