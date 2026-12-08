import { describe, expect, test } from "bun:test";
import { HASH_CODEC_REF_BYTES } from "../site/shared/bytemap.ts";
import { loadModules } from "../site/shared/runtime.ts";
import { reconcile } from "../site/shared/trace.ts";
import {
  createLabStore,
  DEFAULT_PERSONA,
  formatLabHash,
  isEditedState,
  parseLabHash,
} from "./lab-store.ts";

describe("web/stores/lab-store.ts", () => {
  test("parseLabHash and formatLabHash handle defaults, filtering, and round-trips", () => {
    const empty = parseLabHash("");
    expect(empty).toEqual({
      persona: DEFAULT_PERSONA,
      span: "all",
      off: [],
      form: "viewer",
      times: "keep",
      oneEntry: false,
    });
    expect(formatLabHash(empty)).toBe(`#p=${DEFAULT_PERSONA}`);

    const parsed = parseLabHash("#p=copper-iud&span=3m&off=bbt,bogus,sleep,bbt&qr=bare&times=drop&one=1");
    expect(parsed).toEqual({
      persona: "copper-iud",
      span: "3m",
      off: ["bbt", "sleep"],
      form: "bare",
      times: "drop",
      oneEntry: true,
    });
    expect(formatLabHash(parsed)).toBe("#p=copper-iud&span=3m&off=bbt%2Csleep&qr=bare&times=drop&one=1");
    expect(parseLabHash(formatLabHash(parsed))).toEqual(parsed);

    const unknownPersona = parseLabHash("#p=does-not-exist&qr=other&times=other&one=0");
    expect(unknownPersona.persona).toBe(DEFAULT_PERSONA);
    expect(unknownPersona.form).toBe("viewer");
    expect(unknownPersona.times).toBe("keep");
    expect(unknownPersona.oneEntry).toBe(false);
  });

  test("pure state transitions work headlessly without WASM or DOM", async () => {
    const store = createLabStore({ personaNames: ["copper-iud"] });

    expect(store.getState().persona).toBe(DEFAULT_PERSONA);
    expect(store.getState().off).toEqual([]);
    expect(isEditedState(store.getState())).toBe(false);

    await store.getState().toggleCategory("bbt");
    expect(store.getState().off).toEqual(["bbt"]);
    expect(isEditedState(store.getState())).toBe(true);

    await store.getState().toggleCategory("sleep");
    expect(store.getState().off).toEqual(["bbt", "sleep"]);

    await store.getState().toggleCategory("bbt");
    expect(store.getState().off).toEqual(["sleep"]);

    await store.getState().setSpan("3m");
    expect(store.getState().span).toBe("3m");

    await store.getState().setForm("bare");
    expect(store.getState().form).toBe("bare");

    await store.getState().setTimes("drop");
    expect(store.getState().times).toBe("drop");

    await store.getState().setOneEntry(true);
    expect(store.getState().oneEntry).toBe(true);

    // Reset clears omission settings while keeping persona and QR form
    await store.getState().reset();
    expect(store.getState().span).toBe("all");
    expect(store.getState().off).toEqual([]);
    expect(store.getState().times).toBe("keep");
    expect(store.getState().oneEntry).toBe(false);
    expect(store.getState().form).toBe("bare");
    expect(isEditedState(store.getState())).toBe(false);
  });

  test("computes real card sizes, trace reconciliation, round-trip, and savings with cycle-log WASM", async () => {
    const mods = await loadModules();
    const store = createLabStore({ personaNames: ["copper-iud", "timestamped"] });

    await store.getState().setModulesAndCompute(mods, "#p=copper-iud");
    const initial = store.getState();

    expect(initial.loading).toBe(false);
    expect(initial.error).toBeNull();
    expect(initial.persona).toBe("copper-iud");
    expect(initial.references["copper-iud"]).toBeDefined();
    expect(initial.result).not.toBeNull();

    const r0 = initial.result!;
    expect(r0.refusal).toBeNull();
    expect(r0.decodeError).toBeNull();
    expect(r0.roundTripSame).toBe(true);
    expect(r0.cardBytes.length).toBe(initial.references["copper-iud"]!.cardBytes);
    expect(r0.digits.length).toBeGreaterThan(0);
    expect(r0.qr).not.toBeNull();
    expect(r0.bundleText).not.toBeNull();
    expect(r0.bundleBytes!).toBeGreaterThan(r0.cardBytes.length);
    expect(r0.entries!).toBeGreaterThan(10);
    expect(r0.deflatedBytes!).toBeGreaterThan(r0.cardBytes.length);
    expect(r0.trace).not.toBeNull();
    expect(r0.readyCount).toBeGreaterThan(0);

    const rec = reconcile(r0.trace!, r0.inputBytes.length, HASH_CODEC_REF_BYTES);
    expect(rec.ok).toBe(true);
    expect(rec.cardBytes).toBe(r0.cardBytes.length);

    // Turning off BBT shrinks the card
    await store.getState().toggleCategory("bbt");
    const rAfterBbt = store.getState().result!;
    expect(rAfterBbt.cardBytes.length).toBeLessThan(r0.cardBytes.length);
    expect(rAfterBbt.roundTripSame).toBe(true);
    expect(rAfterBbt.readyCount).toBeGreaterThan(r0.readyCount);

    // Shortening span to 3m shrinks it further
    await store.getState().setSpan("3m");
    const rAfterSpan = store.getState().result!;
    expect(rAfterSpan.cardBytes.length).toBeLessThan(rAfterBbt.cardBytes.length);
    expect(rAfterSpan.roundTripSame).toBe(true);

    // Switching QR form keeps card bytes the same and updates QR
    await store.getState().setForm("bare");
    const rBare = store.getState().result!;
    expect(rBare.cardBytes.length).toBe(rAfterSpan.cardBytes.length);
    expect(rBare.qr).not.toBeNull();
    expect(rBare.qr!.version).toBeLessThanOrEqual(rAfterSpan.qr!.version);

    // Resetting returns to exact unedited card size
    await store.getState().reset();
    const rReset = store.getState().result!;
    expect(rReset.cardBytes.length).toBe(r0.cardBytes.length);
    expect(store.getState().form).toBe("bare");

    // Switching to timestamped computes times-of-day savings and drops bytes when times="drop"
    await store.getState().selectPersona("timestamped");
    const rTs = store.getState().result!;
    expect(rTs.timesEffectText).toContain("Against this card:");
    expect(rTs.timesEffectText).toContain("dropped");

    await store.getState().setTimes("drop");
    const rTsDrop = store.getState().result!;
    expect(rTsDrop.cardBytes.length).toBeLessThan(rTs.cardBytes.length);
    expect(rTsDrop.roundTripSame).toBe(true);
  });
});
