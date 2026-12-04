// The fit page's state in the address (the part after #), so a reload or a shared link comes back to
// the same starting point, target and rules. The Bundle itself is never put in the address: a pasted
// or dropped Bundle is recorded only as "pasted", and the page asks for it again. No DOM.
//
//   #from=sample:power-tracker&qr=22-L&form=viewer&pin=bbt&forbid=2&forbid=grid(sleep, 30)&order=…&max=4&prefer-window=1&allow=retracted&strict=1&steps=[…]&point=12
//
// The older form, #sample:power-tracker or #variant:<name>, is read as from=… with the defaults.

import type { Step } from "../../codecs/cycle-year/lift/steps.ts";

export type FitForm = "viewer" | "bare";
export type FitTarget = { kind: "qr"; version: number; level: "L" | "M" | "Q" | "H"; form: FitForm } | { kind: "bytes"; bytes: number; form: FitForm };
export interface FitUrlState {
  from: string;
  target: FitTarget;
  pin: string[];
  forbid: (string | number)[];
  order: string[] | null;
  maxLossClass: number;
  preferWindowOverSeries: boolean;
  allow: string[];
  strict: boolean;
  steps: Step[] | null;
  /** The frontier point shown, when it is not the planner's choice. */
  point: number | null;
}

export const DEFAULT_TARGET: FitTarget = { kind: "qr", version: 22, level: "L", form: "viewer" };

export function encodeState(s: FitUrlState): string {
  const q = new URLSearchParams();
  q.set("from", s.from);
  if (s.target.kind === "qr") q.set("qr", `${s.target.version}-${s.target.level}`); else q.set("bytes", String(s.target.bytes));
  if (s.target.form !== "viewer") q.set("form", s.target.form);
  for (const a of s.allow) q.append("allow", a);
  if (s.strict) q.set("strict", "1");
  for (const p of s.pin) q.append("pin", p);
  for (const f of s.forbid) q.append("forbid", String(f));
  for (const o of s.order ?? []) q.append("order", o);
  if (s.maxLossClass < 5) q.set("max", String(s.maxLossClass));
  if (s.preferWindowOverSeries) q.set("prefer-window", "1");
  if (s.steps) q.set("steps", JSON.stringify(s.steps));
  if (s.point != null) q.set("point", String(s.point));
  // keep the address readable: the characters URLSearchParams escapes but a fragment allows
  return q.toString().replace(/%3A/g, ":").replace(/%2C/g, ",").replace(/%28/g, "(").replace(/%29/g, ")").replace(/%7C/g, "|").replace(/%2F/g, "/");
}

/** The state in a fragment (without the leading #), or null when it holds none. Unknown or malformed parts fall back to the defaults. */
export function decodeState(hash: string): FitUrlState | null {
  const h = hash.replace(/^#/, "");
  if (!h) return null;
  const base: FitUrlState = { from: "", target: { ...DEFAULT_TARGET }, pin: [], forbid: [], order: null, maxLossClass: 5, preferWindowOverSeries: false, allow: [], strict: false, steps: null, point: null };
  if (!h.includes("=")) {
    const from = decodeURIComponent(h);
    return /^(sample|variant):/.test(from) ? { ...base, from } : null;
  }
  const q = new URLSearchParams(h);
  const from = q.get("from") ?? "";
  if (!/^(sample|variant):./.test(from) && from !== "pasted") return null;
  const form: FitForm = q.get("form") === "bare" ? "bare" : "viewer";
  const qr = /^(\d{1,2})-([LMQH])$/.exec(q.get("qr") ?? "");
  const bytes = Number(q.get("bytes"));
  const target: FitTarget = qr && +qr[1] >= 1 && +qr[1] <= 40 ? { kind: "qr", version: +qr[1], level: qr[2] as "L", form }
    : Number.isFinite(bytes) && bytes >= 8 && bytes <= 4000 ? { kind: "bytes", bytes: Math.round(bytes), form } : { ...DEFAULT_TARGET, form };
  const max = Number(q.get("max") ?? 5);
  let steps: Step[] | null = null;
  try {
    const j = JSON.parse(q.get("steps") ?? "null");
    if (Array.isArray(j) && j.length && j.every((s) => s && typeof s.kind === "string" && typeof s.scope === "string")) steps = j;
  } catch { /* not a plan: ignored */ }
  const point = q.get("point") == null ? null : Number(q.get("point"));
  return {
    from, target,
    pin: q.getAll("pin"),
    forbid: q.getAll("forbid").map((f) => (/^[0-5]$/.test(f) ? Number(f) : f)),
    order: q.getAll("order").length ? q.getAll("order") : null,
    maxLossClass: Number.isInteger(max) && max >= 0 && max <= 5 ? max : 5,
    preferWindowOverSeries: q.get("prefer-window") === "1",
    allow: q.getAll("allow"),
    strict: q.get("strict") === "1",
    steps,
    point: point != null && Number.isInteger(point) && point >= 0 ? point : null,
  };
}
