import { describe, expect, test } from "bun:test";
import { toLinkText } from "../../../src/transport.ts";
import { buildRootRedirectScript, collectRootRedirectAliases, HOMEPAGE_SECTION_IDS } from "./alias-keys.ts";
import { listRootRedirectAliases, lookupSampleNameForBytes, resolveCardAlias } from "./aliases.ts";
import { CARDS, DEMO_CARDS, EXTENSIONS, GENERIC_CARDS } from "./data.ts";

describe("web/core/viewer/aliases.ts", () => {
  test("resolves <codec> to each codec's featured record", () => {
    const cl = resolveCardAlias("cycle-log");
    expect(cl).not.toBeNull();
    expect(cl!.canonicalKey).toBe("cycle-log/copper-iud");
    expect(cl!.codecName).toBe("cycle-log");
    expect(cl!.sampleName).toBe("copper-iud");
    const copperMeta = CARDS.find((c) => c.name === "copper-iud")!;
    expect(cl!.cardBytes.length).toBe(copperMeta.cardBytes);
    expect(cl!.compactHash).toBe(toLinkText(cl!.cardBytes, "#"));

    const fg = resolveCardAlias("fhir-generic");
    expect(fg).not.toBeNull();
    expect(fg!.canonicalKey).toBe("fhir-generic/childhood-immunizations-2020");
    expect(fg!.codecName).toBe("fhir-generic");
    expect(fg!.sampleName).toBe("childhood-immunizations-2020");

    for (const ext of EXTENSIONS) {
      const res = resolveCardAlias(ext.name);
      expect(res, `codec alias "${ext.name}"`).not.toBeNull();
      expect(res!.codecName).toBe(ext.name);
      expect(res!.sampleName).toBe(ext.featuredSample);
      expect(res!.canonicalKey).toBe(`${ext.name}/${ext.featuredSample}`);
      expect(res!.compactHash.startsWith("#shc2:/b/")).toBe(true);
    }

    // vision-rx convenience alias maps to eye-exam/glasses-and-contacts-rx
    const vrx = resolveCardAlias("vision-rx");
    expect(vrx).not.toBeNull();
    expect(vrx!.canonicalKey).toBe("eye-exam/glasses-and-contacts-rx");
    expect(vrx!.codecName).toBe("eye-exam");
    expect(vrx!.sampleName).toBe("glasses-and-contacts-rx");
  });

  test("resolves <codec>/<record>, demo/<id>, trust/<id>, and bare unique <record>", () => {
    const libre = resolveCardAlias("cgm-agp/libre-14d");
    expect(libre).not.toBeNull();
    expect(libre!.canonicalKey).toBe("cgm-agp/libre-14d");
    expect(libre!.codecName).toBe("cgm-agp");
    expect(libre!.sampleName).toBe("libre-14d");

    const pt = resolveCardAlias("cycle-log/power-tracker");
    expect(pt).not.toBeNull();
    const ptMeta = CARDS.find((c) => c.name === "power-tracker")!;
    expect(pt!.cardBytes.length).toBe(ptMeta.cardBytes);

    // Bare unique record names match their <codec>/<record> counterparts
    expect(resolveCardAlias("libre-14d")!.compactHash).toBe(libre!.compactHash);
    expect(resolveCardAlias("power-tracker")!.compactHash).toBe(pt!.compactHash);
    expect(resolveCardAlias("copper-iud")!.compactHash).toBe(resolveCardAlias("cycle-log")!.compactHash);

    // Every cycle-log, generic, extension, and demo card resolves cleanly
    for (const c of CARDS) {
      const r = resolveCardAlias(`cycle-log/${c.name}`);
      expect(r?.sampleName).toBe(c.name);
      expect(r?.cardBytes.length).toBe(c.cardBytes);
    }
    for (const g of GENERIC_CARDS) {
      const r = resolveCardAlias(`fhir-generic/${g.name}`);
      expect(r?.sampleName).toBe(g.name);
      expect(r?.cardBytes.length).toBe(g.cardBytes);
    }
    for (const ext of EXTENSIONS) {
      for (const s of ext.samples) {
        const r = resolveCardAlias(`${ext.name}/${s.name}`);
        expect(r?.canonicalKey).toBe(`${ext.name}/${s.name}`);
        expect(r?.cardBytes.length).toBe(s.cardBytes);
      }
    }
    for (const d of DEMO_CARDS) {
      const byId = resolveCardAlias(d.id);
      const byDemo = resolveCardAlias(`demo/${d.id}`);
      const byTrust = resolveCardAlias(`trust/${d.id}`);
      expect(byId).not.toBeNull();
      expect(byDemo?.compactHash).toBe(byId!.compactHash);
      expect(byTrust?.compactHash).toBe(byId!.compactHash);
      expect(byId!.cardBytes.length).toBe(d.cardBytes);
    }

    // ML-DSA-65 link-form demo card resolves via id, demo/, trust/, and bare slug
    const mldsa = resolveCardAlias("demo/ips-full/oncology-traveler-mldsa");
    expect(mldsa).not.toBeNull();
    expect(mldsa!.codecName).toBe("ips-full");
    expect(mldsa!.sampleName).toBe("oncology-traveler");
    expect(resolveCardAlias("oncology-traveler-mldsa")?.compactHash).toBe(mldsa!.compactHash);
    expect(resolveCardAlias("trust/oncology-traveler-mldsa")?.compactHash).toBe(mldsa!.compactHash);
  });

  test("normalizes leading #, /, trailing /, whitespace, and case; returns null for unknown or shc2:/", () => {
    const a = resolveCardAlias("  #/CGM-AGP/Libre-14D/  ");
    const b = resolveCardAlias("cgm-agp/libre-14d");
    expect(a?.compactHash).toBe(b!.compactHash);

    for (const bad of ["", "   ", "#", "/", "shc2:/1234", "how-it-works", "doors", "does-not-exist", "cgm-agp/nope"]) {
      expect(resolveCardAlias(bad), `expected null for "${bad}"`).toBeNull();
    }
  });

  test("listRootRedirectAliases has ZERO collisions with homepage section IDs and valid tokens", () => {
    const aliases = listRootRedirectAliases();
    expect(aliases.length).toBeGreaterThan(20);
    const aliasSet = new Set(aliases);

    for (const id of HOMEPAGE_SECTION_IDS) {
      expect(aliasSet.has(id), `root alias must NOT collide with homepage section ID "#${id}"`).toBe(false);
    }
    for (const alias of aliases) {
      expect(alias).toMatch(/^[a-z0-9_-]+$/);
    }

    // Must include key codecs, namespaces, and bare samples
    for (const expected of ["cycle-log", "fhir-generic", "cgm-agp", "ips-full", "vision-rx", "demo", "trust", "copper-iud", "power-tracker", "libre-14d"]) {
      expect(aliasSet.has(expected), `expected root alias "${expected}"`).toBe(true);
    }
  });

  test("collectRootRedirectAliases omits ambiguous bare sample names when two codecs share a sample name", () => {
    const aliases = collectRootRedirectAliases({
      cycleLogSamples: ["shared-name", "unique-cl"],
      genericSamples: ["shared-name", "unique-fg"],
      extensions: [{ name: "ext-a", samples: [{ name: "unique-ext" }] }],
      demoIds: [],
    });
    expect(aliases).toContain("unique-cl");
    expect(aliases).toContain("unique-fg");
    expect(aliases).toContain("unique-ext");
    expect(aliases).not.toContain("shared-name");
  });

  test("buildRootRedirectScript redirects shc2, sample=, and aliases, while leaving homepage anchors and prototype keys untouched", () => {
    const script = buildRootRedirectScript(listRootRedirectAliases());
    expect(script).toContain('location.replace("view/"+h)');

    const runScript = (hash: string): string | null => {
      let replaced: string | null = null;
      const fn = new Function("location", script);
      fn({
        hash,
        replace: (url: string) => {
          replaced = url;
        },
      });
      return replaced;
    };

    expect(runScript("#shc2:/123456")).toBe("view/#shc2:/123456");
    expect(runScript("#shc2:/b/abc")).toBe("view/#shc2:/b/abc");
    expect(runScript("#sample=copper-iud")).toBe("view/#sample=copper-iud");
    expect(runScript("#cgm-agp")).toBe("view/#cgm-agp");
    expect(runScript("#cgm-agp/libre-14d")).toBe("view/#cgm-agp/libre-14d");
    expect(runScript("#copper-iud")).toBe("view/#copper-iud");
    expect(runScript("#cycle-log/power-tracker")).toBe("view/#cycle-log/power-tracker");
    expect(runScript("#demo/ips-full/oncology-traveler-mldsa")).toBe("view/#demo/ips-full/oncology-traveler-mldsa");

    // Homepage anchors and Object.prototype keys must NEVER redirect
    for (const id of HOMEPAGE_SECTION_IDS) {
      expect(runScript(`#${id}`), `#${id} must stay on /`).toBeNull();
    }
    for (const nonAlias of ["", "#", "#toString", "#constructor", "#__proto__", "#unknown-section"]) {
      expect(runScript(nonAlias), `"${nonAlias}" must stay on /`).toBeNull();
    }
  });

  test("lookupSampleNameForBytes maps encoded card bytes back to their codec and sample preset", () => {
    const cgm = resolveCardAlias("cgm-agp/libre-14d")!;
    expect(lookupSampleNameForBytes(cgm.cardBytes)).toMatchObject({
      canonicalKey: "cgm-agp/libre-14d",
      codecName: "cgm-agp",
      sampleName: "libre-14d",
    });

    const cl = resolveCardAlias("cycle-log/power-tracker")!;
    expect(lookupSampleNameForBytes(cl.cardBytes)).toMatchObject({
      canonicalKey: "cycle-log/power-tracker",
      codecName: "cycle-log",
      sampleName: "power-tracker",
    });

    const mldsa = resolveCardAlias("demo/ips-full/oncology-traveler-mldsa")!;
    expect(lookupSampleNameForBytes(mldsa.cardBytes)).toMatchObject({
      canonicalKey: "ips-full/oncology-traveler-mldsa",
      codecName: "ips-full",
      sampleName: "oncology-traveler",
    });

    expect(lookupSampleNameForBytes(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
});
