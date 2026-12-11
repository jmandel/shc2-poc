import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bytesToDigits } from "../../src/transport.ts";
import { createImportStore } from "./import-store.ts";

const MY_CALENDAR = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//review//test//EN",
  ...[
    ["1", "20260105", "20260110", "Period"],
    ["2", "20260202", "20260207", "period (heavy)"],
    ["3", "20260215", "", "Spotting"],
    ["4", "20260302", "20260306", "🩸 Menstruation"],
    ["6", "20260330", "20260403", "Regel"],
  ].flatMap(([uid, s, e, t]) => [
    "BEGIN:VEVENT",
    `UID:${uid}@review`,
    `DTSTART;VALUE=DATE:${s}`,
    ...(e ? [`DTEND;VALUE=DATE:${e}`] : []),
    `SUMMARY:${t}`,
    "END:VEVENT",
  ]),
  "BEGIN:VEVENT",
  "UID:5@review",
  "DTSTART:20260310T150000Z",
  "DTEND:20260310T160000Z",
  "SUMMARY:Dentist",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("web/stores/import-store.ts (headless Zustand store)", () => {
  test("flags non-calendar text with notCalendar and clears current/settings", () => {
    const store = createImportStore();
    store.getState().loadText("hello this is not a calendar", "the pasted text");

    const s = store.getState();
    expect(s.notCalendar).toBe(true);
    expect(s.current).toBeNull();
    expect(s.parseError).toBeNull();
    expect(s.fileLabel).toBe("the pasted text");
    expect(s.seen.unmatched).toEqual([]);
    expect(s.seen.ticked).toEqual([]);
  });

  test("loads the bundled sample calendar with its 365-day 2026 window", () => {
    const store = createImportStore();
    store.getState().loadSample();

    const s = store.getState();
    expect(s.notCalendar).toBe(false);
    expect(s.parseError).toBeNull();
    expect(s.fileLabel).toBe("the sample calendar");
    expect(s.win).toEqual({ start: "2026-01-01", days: 365 });
    expect(s.winChosen).toBe(true);
    expect(s.current).not.toBeNull();
    expect(s.current!.report.matchedEvents).toBeGreaterThan(0);
    expect(s.current!.report.bleedingDays).toBeGreaterThan(0);
  });

  test("ticking an unmatched title counts its events as bleeding days and expands an unchosen window", () => {
    const store = createImportStore();
    store.getState().loadText(MY_CALENDAR, "the pasted text");

    const before = store.getState();
    expect(before.notCalendar).toBe(false);
    expect(before.current!.report.matchedEvents).toBe(4);
    expect(before.current!.report.bleedingDays).toBe(15);
    expect(before.seen.unmatched.map((u) => u.title).sort()).toEqual(["Dentist", "Regel"]);
    expect(before.seen.ticked).toEqual([]);
    expect(before.win).toEqual({ start: "2026-01-05", days: 60 });
    expect(before.winChosen).toBe(false);

    store.getState().toggleTick("Regel");
    const afterTick = store.getState();
    expect(afterTick.ticked).toEqual(["Regel"]);
    expect(afterTick.current!.report.matchedEvents).toBe(5);
    expect(afterTick.current!.report.bleedingDays).toBe(19);
    expect(afterTick.current!.report.outsideWindow).toBe(0);
    expect(afterTick.seen.ticked.map((u) => u.title)).toEqual(["Regel"]);
    expect(afterTick.seen.unmatched.map((u) => u.title)).toEqual(["Dentist"]);
    expect(afterTick.win).toEqual({ start: "2026-01-05", days: 88 });

    store.getState().toggleTick("Regel");
    const afterUntick = store.getState();
    expect(afterUntick.ticked).toEqual([]);
    expect(afterUntick.current!.report.matchedEvents).toBe(4);
    expect(afterUntick.current!.report.bleedingDays).toBe(15);
    expect(afterUntick.win).toEqual({ start: "2026-01-05", days: 60 });
  });

  test("setWindow updates win, pins winChosen, excludes days outside window, and ignores invalid ranges", () => {
    const store = createImportStore();
    store.getState().loadText(MY_CALENDAR, "the pasted text");

    store.getState().setWindow("2026-02-01", "2026-02-28");
    const narrowed = store.getState();
    expect(narrowed.win).toEqual({ start: "2026-02-01", days: 28 });
    expect(narrowed.winChosen).toBe(true);
    expect(narrowed.current!.report.outsideWindow).toBeGreaterThan(0);

    // Invalid range (end < start) must be ignored
    store.getState().setWindow("2026-03-10", "2026-02-01");
    expect(store.getState().win).toEqual({ start: "2026-02-01", days: 28 });
  });

  test("encodes a parsed calendar into a packed card + QR using real shc2-merkle-encode.wasm", async () => {
    const wasmBytes = new Uint8Array(
      readFileSync(join(import.meta.dir, "../../web/generated/wasm/shc2-merkle-encode.wasm")),
    );
    const codec = await WebAssembly.compile(wasmBytes);

    const store = createImportStore();
    store.getState().loadSample();
    expect(store.getState().encodedCard.readyCount).toBe(0);

    await store.getState().encodeWithCodec(codec, "https://lab.smarthealth.cards/");
    const res = store.getState().encodedCard;
    expect(res.encodeError).toBeNull();
    expect(res.card).not.toBeNull();
    expect(res.card!.length).toBeGreaterThan(0);
    expect(res.digits).toBe(bytesToDigits(res.card!));
    expect(res.qr).not.toBeNull();
    expect(res.qr!.version).toBeGreaterThanOrEqual(1);
    expect(res.readyCount).toBe(1);

    // Changing the window clears the displayed card while preserving readyCount
    store.getState().setWindow("2026-01-01", "2026-06-30");
    expect(store.getState().encodedCard.card).toBeNull();
    expect(store.getState().encodedCard.digits).toBeNull();
    expect(store.getState().encodedCard.readyCount).toBe(1);

    // Encoding again increments readyCount
    await store.getState().encodeWithCodec(codec, "https://lab.smarthealth.cards/");
    expect(store.getState().encodedCard.readyCount).toBe(2);
    expect(store.getState().encodedCard.card).not.toBeNull();
  });
});
