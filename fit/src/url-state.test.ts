import { expect, test } from "bun:test";
import { decodeState, encodeState, type FitUrlState } from "./url-state.ts";

const full: FitUrlState = {
  from: "variant:entered-in-error rows", target: { kind: "bytes", bytes: 300, form: "bare" },
  pin: ["bbt", "custom:http://loinc.org|85354-9"], forbid: [2, "grid(sleep, 30)"], order: ["mood", "bbt"], maxLossClass: 4,
  preferWindowOverSeries: true, allow: ["retracted"], strict: true, guide: true, steps: [{ kind: "omit", scope: "sleep" }, { kind: "grid", scope: "bbt", param: 10 }], point: 7, rules: [{ key: "times", rung: "5", on: true }, { key: "omit:sleep", rung: "", on: false, more: true }],
};

test("every part of the state survives the address", () => {
  expect(decodeState("#" + encodeState(full))).toEqual(full);
  const qr: FitUrlState = { ...full, target: { kind: "qr", version: 25, level: "M", form: "viewer" }, steps: null, point: null, order: null, forbid: [] };
  expect(decodeState(encodeState(qr))).toEqual(qr);
});

test("the older #sample:name form is read with the defaults", () => {
  const s = decodeState("#sample:power-tracker")!;
  expect(s.from).toBe("sample:power-tracker");
  expect(s.target).toEqual({ kind: "qr", version: 22, level: "L", form: "viewer" });
});

test("a pasted Bundle is recorded only as pasted; the address never holds a Bundle", () => {
  const s = { ...full, from: "pasted" };
  const h = encodeState(s);
  expect(h.length).toBeLessThan(600);
  expect(decodeState(h)!.from).toBe("pasted");
});

test("unknown starting points and malformed values fall back", () => {
  expect(decodeState("#from=file:/etc/passwd")).toBeNull();
  expect(decodeState("")).toBeNull();
  const s = decodeState("from=sample:wearable&qr=99-L&max=9&steps={bad&point=-1")!;
  expect(s.target).toEqual({ kind: "qr", version: 22, level: "L", form: "viewer" });
  expect(s.maxLossClass).toBe(6); // the highest loss class
  expect(s.steps).toBeNull();
  expect(s.point).toBeNull();
});
