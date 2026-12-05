/**
 * profiles.test.ts — the contract between the model and its closed FHIR profiles.
 *
 *   R4_DEFINITIONS=<dir> bun test codecs/cycle-log/profiles
 *
 * Skipped without R4_DEFINITIONS (profiles-resources.json and profiles-types.json from
 * the R4 definitions). The HL7 validator comparison is validate.ts (it needs a jar and,
 * for terminology, the network), not a test.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { BBT_RANGE, FLOW_VALUE, OBS, QUESTIONS, QUESTION_NAMES, SKIN_TEMP_RANGE, emptyModel, normalize, type CycleLog } from "../model.ts";
import { KEY_ORDER, PROFILE_URL, fromBundle, profileNameOf, toBundle } from "../to-bundle.ts";
import { emit, profiles, sources } from "./corpus.ts";
import { checkBundle, type Profiles } from "./check.ts";
import { INVARIANTS } from "./invariants.ts";
import { R4_DEFINITIONS, loadR4 } from "./r4.ts";
import { ADDRESSING, BASE_URL, PREFIX, RESTATED, SD_URL, SHAPES, VALUE_SETS } from "./shapes.ts";
import { GENERATED_DIR, outputs, vsConcepts } from "./make-profiles.ts";
import { readdirSync, readFileSync } from "node:fs";
import { publication } from "./publish.ts";
import { retiredTerms } from "../../../site/shared/terms.ts";
import { CROSS_FIELD_RULES } from "../make-schema.ts";
import { RESIDUAL } from "./residual.ts";

type Json = any;
const T = { timeout: 600_000 };
let p: Profiles, g: { structureDefinitions: Json[]; valueSets: Json[]; index: Json };

describe.skipIf(!R4_DEFINITIONS)("closed profiles", () => {
  beforeAll(async () => { ({ p, g } = await profiles()); }, 120_000);

  /* ---------------------------------------------------------------- */
  describe("generation and closure", () => {
    test("one profile per shape, under the project's canonical base, with differential and snapshot", () => {
      expect(g.structureDefinitions.map((s) => s.id)).toEqual(SHAPES.map((s) => s.name));
      for (const sd of g.structureDefinitions) {
        expect(sd.url.startsWith(`${BASE_URL}/StructureDefinition/${PREFIX}`)).toBe(true);
        expect(sd.snapshot.element.length).toBeGreaterThan(10);
        expect(sd.differential.element.length).toBeGreaterThan(5);
      }
      for (const v of g.valueSets) expect(v.url.startsWith(`${BASE_URL}/ValueSet/${PREFIX}`)).toBe(true);
      expect(g.index.profiles.length).toBe(SHAPES.length);
      const all = JSON.stringify([g.structureDefinitions, g.valueSets, g.index]);
      expect(all.includes("cycle.fhir.me/StructureDefinition")).toBe(false); // no dependency on the Period Tracking guide's profiles
    });

    test("generated/ is current (regenerate: bun codecs/cycle-log/profiles/make-profiles.ts --write)", async () => {
      const want = await outputs();
      const have = Object.fromEntries(readdirSync(GENERATED_DIR).map((f) => [f, readFileSync(`${GENERATED_DIR}/${f}`, "utf8")]));
      expect(Object.keys(have).sort()).toEqual(Object.keys(want).sort());
      expect(Object.keys(want).filter((f) => have[f] !== want[f])).toEqual([]);
    }, T);

    test("every element of every base resource is in the snapshot", async () => {
      const r4 = await loadR4();
      for (const sd of g.structureDefinitions) {
        const ids = new Set(sd.snapshot.element.map((e: Json) => e.id));
        const zero = new Set(sd.snapshot.element.filter((e: Json) => e.max === "0").map((e: Json) => e.id));
        // an element below a max-0 element is closed with it, and not repeated
        const underZero = (id: string) => id.split(".").some((_, i, a) => i > 0 && i < a.length - 1 && zero.has(a.slice(0, i + 1).join(".")));
        const missing = r4.sd.get(sd.type).element.map((e: Json) => e.id).filter((id: string) => !ids.has(id) && !underZero(id));
        expect({ profile: sd.id, missing }).toEqual({ profile: sd.id, missing: [] });
      }
    });

    test("closure: every element is max 0, fixed, or constrained; nothing is left open", () => {
      const open: string[] = [];
      for (const sd of g.structureDefinitions) {
        const diff = new Set(sd.differential.element.map((e: Json) => e.id));
        const byId = new Map<string, Json>(sd.snapshot.element.map((e: Json) => [e.id, e]));
        const kids = (id: string) => sd.snapshot.element.filter((e: Json) => e.id.startsWith(id + ".") && !e.id.slice(id.length + 1).includes(".") || e.id.startsWith(id + ":") && !e.id.slice(id.length + 1).includes("."));
        const closed = (e: Json): boolean => {
          if (e.max === "0" || Object.keys(e).some((k) => k.startsWith("fixed"))) return true;
          if (ADDRESSING.includes(`${sd.id} ${e.id}`)) return true; // Resource.id: open by decision (addressing carries no meaning)
          if (!e.id.includes(".")) return kids(e.id).every(closed);
          const own = diff.has(e.id) || e.id.startsWith("Bundle.entry:"); // entry slices inherit the base entry's constraints
          const ks = kids(e.id);
          if (ks.length) return ks.every(closed) && (own || e.max === "1");
          return own;
        };
        for (const e of sd.snapshot.element) if (!closed(e)) open.push(`${sd.id} ${e.id}`);
        void byId;
      }
      expect(open).toEqual([]);
    });

    test("modifier elements are fixed, forbidden, or bound (required) to the values the model holds", () => {
      const rows: string[] = [];
      for (const sd of g.structureDefinitions) for (const e of sd.snapshot.element) {
        if (!e.isModifier || e.max === "0") continue;
        const fixed = Object.keys(e).find((k) => k.startsWith("fixed"));
        if (fixed) continue;
        expect(e.binding?.strength).toBe("required");
        expect(e.binding.valueSet.startsWith(`${BASE_URL}/ValueSet/`)).toBe(true);
        rows.push(`${sd.id} ${e.id}`);
      }
      // the two modifiers with more than one allowed value
      expect(rows.sort()).toEqual([`${PREFIX}condition Condition.clinicalStatus`, `${PREFIX}medication MedicationStatement.status`]);
    });

    test("every cy- invariant has its TypeScript check, and every check is used", () => {
      const keys = new Set<string>();
      for (const sd of g.structureDefinitions) for (const c of sd.snapshot.element[0].constraint ?? []) if (c.key.startsWith("cy-")) { keys.add(c.key); expect(INVARIANTS.has(c.key)).toBe(true); expect(c.expression.length).toBeGreaterThan(10); }
      expect([...INVARIANTS.keys()].filter((k) => !keys.has(k))).toEqual([]);
    });
  });

  /* ---------------------------------------------------------------- */
  describe("derived from the model, not restated", () => {
    test("every built-in Observation code and every screening question has exactly one profile that fixes it", () => {
      const fixedCodes = g.structureDefinitions.map((sd) => {
        const e = new Map(sd.snapshot.element.map((x: Json) => [x.id, x]));
        const s = (e.get("Observation.code.coding.system") as Json)?.fixedUri, c = (e.get("Observation.code.coding.code") as Json)?.fixedCode;
        return s && c ? `${s}|${c}` : null;
      }).filter(Boolean);
      for (const c of Object.values(OBS)) expect(fixedCodes.filter((x) => x === `${c.system}|${c.code}`).length).toBe(1);
      for (const q of QUESTION_NAMES) expect(fixedCodes.filter((x) => x === QUESTIONS[q].code).length).toBe(1);
      expect(fixedCodes.length).toBe(Object.keys(OBS).length + QUESTION_NAMES.length);
    });

    test("value sets hold the model's tables", () => {
      const vs = (n: string) => vsConcepts(g.valueSets.find((v) => v.id === PREFIX + n));
      expect([...vs("flow")].sort()).toEqual(Object.values(FLOW_VALUE).sort());
      expect([...vs("temperature-unit")].map((k) => k.split("|")[1]).sort()).toEqual(Object.keys(BBT_RANGE).sort());
      for (const kind of Object.keys(SKIN_TEMP_RANGE)) expect(Object.keys((SKIN_TEMP_RANGE as any)[kind]).sort()).toEqual(Object.keys(BBT_RANGE).sort());
      expect(g.valueSets.length).toBe(VALUE_SETS.length);
    });

    test("the facts restated from to-bundle.ts agree with toBundle's output", () => {
      const m: CycleLog = emptyModel();
      m.source = { name: "App" };
      m.bleeding = [{ date: "2025-01-01", value: "light" }];
      m.pain = [{ date: "2025-01-01", value: 3 }];
      m.sleep = [{ date: "2025-01-01", value: 420 }];
      m.volume = [{ date: "2025-01-01", value: 20 }];
      m.medications = [
        { date: "2025-01-01", code: { system: "http://snomed.info/sct", code: "38268001" }, status: "taken" },
        { date: "2025-01-01", code: { system: "http://snomed.info/sct", code: "90332006" }, status: "not-taken" },
      ];
      m.procedures = [{ date: "2025-01-02", code: "iud-insertion" }];
      const b = toBundle(m);
      const rs = b.entry.map((e: Json) => e.resource);
      const obs = (c: { code: string }) => rs.find((r: Json) => r.code?.coding?.[0]?.code === c.code);
      expect(b.type).toBe(RESTATED.bundleType);
      expect(rs.filter((r: Json) => r.resourceType === "Observation").every((r: Json) => r.status === RESTATED.observationStatus)).toBe(true);
      expect(rs.find((r: Json) => r.resourceType === "Procedure").status).toBe(RESTATED.procedureStatus);
      expect(rs.filter((r: Json) => r.resourceType === "MedicationStatement").map((r: Json) => r.status)).toEqual([RESTATED.medicationStatus.taken, RESTATED.medicationStatus["not-taken"]]);
      expect(rs.find((r: Json) => r.resourceType === "Device").deviceName[0].type).toBe(RESTATED.deviceNameType);
      expect(obs(OBS.pain).valueQuantity.code).toBe(RESTATED.painUnit);
      expect(obs(OBS.sleep).valueQuantity.code).toBe(RESTATED.sleepUnit);
      expect(obs(OBS.volume).valueQuantity.code).toBe(RESTATED.volumeUnit);
      expect(rs.filter((r: Json) => r.resourceType === "Observation").every((r: Json) => r.device)).toBe(RESTATED.deviceOnEveryObservation);
      expect(b.entry.every((e: Json, i: number) => e.fullUrl === RESTATED.fullUrlPattern.replace("N", String(i)))).toBe(true);
      expect(toBundle(emptyModel()).entry[0].resource.id).toBe(RESTATED.patientIdWithoutIdentity);
    });

    test("PROFILES.md maps every rule the model's schema cannot express (CROSS_FIELD_RULES), and lists every residual rule", async () => {
      const md = await Bun.file(`${import.meta.dir}/PROFILES.md`).text();
      expect(CROSS_FIELD_RULES.map((r) => r.id).filter((id) => !md.includes(`\`${id}\``))).toEqual([]);
      expect(RESIDUAL.map((r) => r.id).filter((id) => !md.includes(`\`${id}\``))).toEqual([]);
    });

    test("the JSON keys the profiles allow are exactly the keys of the canonical form (KEY_ORDER)", () => {
      const keys = new Set<string>();
      for (const sd of g.structureDefinitions) for (const e of sd.snapshot.element) {
        if (e.max === "0" || !e.id.includes(".") || /\.(id|extension)$/.test(e.id) && e.id.split(".").length > 2) continue;
        const name = e.path.slice(e.path.lastIndexOf(".") + 1);
        if (name.endsWith("[x]")) for (const t of e.type) keys.add(name.slice(0, -3) + t.code[0].toUpperCase() + t.code.slice(1));
        else keys.add(name);
      }
      const canonical = new Set(KEY_ORDER.filter((k) => k !== "resourceType"));
      // meta.profile is allowed (naming the resource's own profile) but the decoder never writes it
      expect([...keys].filter((k) => !canonical.has(k)).sort()).toEqual(["profile"]);
      expect([...canonical].filter((k) => !keys.has(k)).sort()).toEqual([]);
    });
  });


  /* ---------------------------------------------------------------- */
  describe("(a) the decoder's output conforms", () => {
    test("15 personas, 120 random models, 6 at the limits; every allowed element is used by some output", () => {
      p.trace = { hits: new Map(), matched: new Map() };
      const failures: string[] = [];
      for (const s of sources(120)) {
        const issues = checkBundle(emit(s.model), p);
        if (issues.length) failures.push(`${s.name}: ${issues.slice(0, 3).map((i) => `${i.path} ${i.rule} ${i.message}`).join(" | ")}`);
      }
      const hits = p.trace.hits, matched = p.trace.matched;
      p.trace = undefined;
      expect(failures).toEqual([]);
      // to-bundle.ts names the same profile for every resource (profileNameOf, PROFILE_URL), which fromBundle checks meta.profile against
      const misnamed = [...matched].filter(([r, url]) => PROFILE_URL(profileNameOf(r) ?? "?") !== url).map(([r, url]) => `${r.resourceType} ${JSON.stringify(r.code?.coding?.[0] ?? "")}: ${profileNameOf(r)} vs ${url}`);
      expect([...new Set(misnamed)].slice(0, 10)).toEqual([]);
      expect(SHAPES.every((x) => PROFILE_URL(x.name.slice(PREFIX.length)) === SD_URL(x.name))).toBe(true);
      // allowed but never emitted: the profile would be looser than the decoder
      const unused: string[] = [];
      for (const sd of g.structureDefinitions) {
        const h = hits.get(sd.url) ?? new Set();
        for (const e of sd.snapshot.element) {
          if (e.max === "0" || !e.id.includes(".") || e.id.startsWith("Bundle.entry") || e.slicing && e.id.endsWith("[x]")) continue;
          if (ADDRESSING.includes(`${sd.id} ${e.id}`) || /^[A-Za-z]+\.meta(\.profile)?$/.test(e.id)) continue; // addressing the decoder does not write (it writes only the identity-free Patient's id)
          if (!h.has(e.id)) unused.push(`${sd.id} ${e.id}`);
        }
      }
      expect(unused).toEqual(UNUSED_ALLOWED);
    }, T);

    test("a breastfeeding interval: toBundle → conforms to cycle-log-breastfeeding-interval → with meta.profile claimed, still conforms and fromBundle gives the model back", () => {
      const m = emptyModel();
      m.bleeding = [{ date: "2025-03-01", value: "light" }];
      m.intervals = [{ kind: "breastfeeding", start: "2025-03-01", end: "2025-03-10" }];
      const b = emit(m);
      p.trace = { hits: new Map(), matched: new Map() };
      expect(checkBundle(b, p)).toEqual([]);
      const matched = p.trace.matched;
      p.trace = undefined;
      const iv = b.entry.map((e: Json) => e.resource).find((r: Json) => r.code?.coding?.[0]?.code === OBS.lactation.code);
      expect(matched.get(iv)).toBe(SD_URL(`${PREFIX}breastfeeding-interval`));
      expect(profileNameOf(iv)).toBe("breastfeeding-interval");
      for (const e of b.entry) e.resource.meta = { ...(e.resource.meta ?? {}), profile: [PROFILE_URL(profileNameOf(e.resource)!)] };
      b.meta = { ...(b.meta ?? {}), profile: [PROFILE_URL("bundle")] };
      expect(checkBundle(b, p)).toEqual([]);
      expect(JSON.stringify(fromBundle(b))).toBe(JSON.stringify(normalize(m)));
    });

    test("checking is fast enough for tests (the largest persona under 5 s)", () => {
      const t = performance.now();
      checkBundle(emit(sources(0).find((s) => s.name === "power-tracker")!.model), p);
      expect(performance.now() - t).toBeLessThan(5000);
    });
  });

});

// Needs no R4 definitions: what the site build runs.
describe("publication from the committed files", () => {
  test("the published index and summaries use none of the site's retired terms (site/shared/terms.ts)", () => {
    const p = publication();
    const hits = retiredTerms(JSON.stringify(p.index) + "\n" + JSON.stringify(p.summaries));
    expect(hits.map((h) => `${h.found} → ${h.use}: …${h.context}…`)).toEqual([]);
  });

  test("every profile and value set at its canonical path and with .json, with the index and summaries", () => {
    const p = publication();
    for (const f of p.files.filter((f) => /^(StructureDefinition|ValueSet)\//.test(f.path))) {
      const r = JSON.parse(f.text);
      expect(`${BASE_URL}/${f.path.replace(/\.json$/, "")}`).toBe(r.url);
      expect(r.snapshot).toBeUndefined();
    }
    expect(p.files.filter((f) => f.path.startsWith("StructureDefinition/")).length).toBe(2 * SHAPES.length);
    expect(p.files.filter((f) => f.path.startsWith("ValueSet/")).length).toBe(2 * VALUE_SETS.length);
    expect(p.summaries.map((x) => x.name)).toEqual(SHAPES.map((x) => x.name));
    expect(p.residual.length).toBeGreaterThan(0);
  });
});

/* ------------------------------------------------------------------ */
/* Findings, pinned (PROFILES.md explains each)                        */
/* ------------------------------------------------------------------ */

/** Elements the profiles allow that no decoder output in the test set uses. */
const UNUSED_ALLOWED: string[] = [];
void normalize;
