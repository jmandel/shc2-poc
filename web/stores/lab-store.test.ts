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

  test("loads unified Merkle v1 WASM modules cleanly via loadModules()", async () => {
    const mods = await loadModules();
    expect(mods.codecBytes).toBeGreaterThan(0);
    expect(mods.toolsBytes).toBeGreaterThan(0);
    expect(mods.codecImports).toBe(0);
  });
});
