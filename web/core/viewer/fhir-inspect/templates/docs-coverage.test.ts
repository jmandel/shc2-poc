import { describe, expect, test } from "bun:test";
import { factValueText } from "../datatypes.ts";
import { detailFor, inspectBundle } from "../index.ts";
import { corpusResources, hiddenLeavesFor } from "../test-utils.ts";
import type { ResourceDetail, SectionVM } from "../types.ts";
import { moneyText } from "./docs-coverage.ts";

const TYPES = ["Composition", "Consent", "Provenance", "Coverage", "InsurancePlan"] as const;
const all = corpusResources(TYPES);

function find(fileSub: string, type: string) {
  const hit = all.find((x) => x.file.includes(fileSub) && x.resource.resourceType === type);
  if (!hit) throw new Error(`no ${type} in ${fileSub}`);
  return { ...hit, detail: detailFor(hit.model, hit.key)!, summary: hit.model.byKey.get(hit.key)! };
}

const factText = (d: ResourceDetail, label: string) => {
  const f = d.facts.find((x) => x.label === label);
  return f ? factValueText(f.value) : undefined;
};
const section = (secs: SectionVM[], title: string): SectionVM | undefined => {
  for (const s of secs) {
    if (s.title === title) return s;
    const hit = section(s.children ?? [], title);
    if (hit) return hit;
  }
  return undefined;
};

describe("docs-coverage templates", () => {
  test("corpus covers every type", () => {
    for (const t of TYPES) expect(all.some((x) => x.resource.resourceType === t)).toBe(true);
  });

  test("nothing hidden, ≥1 fact, real title for every corpus resource", () => {
    const failures: string[] = [];
    for (const { file, model, key, resource } of all) {
      const missing = hiddenLeavesFor(model, key);
      if (missing.length) failures.push(`${file} ${key}: hidden ${missing.slice(0, 4).join("; ")}`);
      const d = detailFor(model, key)!;
      if (d.facts.length === 0) failures.push(`${file} ${key}: no facts`);
      if (d.sections.some((s) => s.title === "Template error")) failures.push(`${file} ${key}: template error ${d.sections[0]?.text}`);
      const s = model.byKey.get(key)!;
      if (!s.title || s.title === resource.resourceType) failures.push(`${file} ${key}: title "${s.title}"`);
    }
    expect(failures.slice(0, 20)).toEqual([]);
  }, 120_000);

  test("money formatting", () => {
    expect(moneyText({ value: 25, currency: "USD" })).toBe("$25");
    expect(moneyText({ value: 12.5, currency: "USD" })).toBe("$12.50");
    expect(moneyText({ value: 0, unit: "USD", system: "urn:iso:std:iso:4217", code: "USD" })).toBe("$0");
    expect(moneyText({ value: 25, unit: "%", system: "http://unitsofmeasure.org", code: "%" })).toBe("25%");
  });

  test("Coverage (family PPO): copays are a table and in the headline", () => {
    const { detail, summary } = find("insurance-card/examples/family-ppo-full", "Coverage");
    expect(summary.title).toBe("BluePeak Choice PPO 1500");
    expect(summary.headline).toContain("$25");
    const costs = section(detail.sections, "Cost to beneficiary")!;
    expect(costs.table!.columns).toContain("Value");
    const vi = costs.table!.columns.indexOf("Value");
    const ti = costs.table!.columns.indexOf("Type");
    const er = costs.table!.rows.find((r) => factValueText(r[ti]!) === "Emergency Room")!;
    expect(factValueText(er[vi]!)).toBe("$250 copay; Waived if admitted");
    const classes = section(detail.sections, "Plan identifiers")!;
    expect(classes.table!.rows.some((r) => r.map(factValueText).includes("610014"))).toBe(true);
    expect(factText(detail, "Subscriber ID")).toBe("BPK-90218442-01");
  });

  test("InsurancePlan: deductibles and benefit costs are tabulated with $ values", () => {
    const { detail, summary } = find("insurance-card/examples/family-ppo-full", "InsurancePlan");
    expect(summary.headline ?? "").toMatch(/\$/);
    const ben = section(detail.sections, "Benefit costs")!;
    expect(ben.table!.columns.slice(0, 4)).toEqual(["Category", "Benefit", "Cost type", "Value"]);
    const generic = ben.table!.rows.find((r) => factValueText(r[1]!) === "Generic Rx")!;
    expect(factValueText(generic[3]!)).toBe("$10");
    const specialty = ben.table!.rows.find((r) => factValueText(r[1]!) === "Specialty Rx")!;
    expect(factValueText(specialty[3]!)).toBe("25%");
  });

  test("Consent: provision tree with permit tone and actor table", () => {
    const { detail, summary } = find("adi-polst/examples/dnr-comfort-polst", "Consent");
    expect(summary.headline).toContain("Permit");
    const prov = detail.sections.find((s) => s.title === "Permit")!;
    expect(prov.tone).toBe("ok");
    expect(prov.table!.columns).toEqual(["Role", "Actor"]);
    expect(prov.table!.rows.length).toBe(2);
  });

  test("Provenance: agent + signature tables", () => {
    const { detail } = find("adi-polst/examples/dnr-comfort-polst", "Provenance");
    expect(section(detail.sections, "Agents")!.table!.columns).toEqual(["Type", "Who"]);
    expect(section(detail.sections, "Signatures")!.table!.rows.length).toBe(2);
  });

  test("Composition: section outline with entry pills", () => {
    const { detail } = find("ips-full/examples/us-polypharmacy-ips", "Composition");
    const outline = section(detail.sections, "Sections")!;
    expect(outline.children!.length).toBeGreaterThan(2);
    expect(outline.children!.some((c) => (c.refs ?? []).length > 0)).toBe(true);
  });

  test("synthetic R5 Consent + binary Provenance signature + table Other leftovers keep nothing hidden", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:c1",
          resource: {
            resourceType: "Consent",
            id: "c1",
            status: "active",
            decision: "permit",
            category: [{ text: "Research consent" }],
            subject: { display: "Alex Doe" },
            date: "2026-06-01",
            provision: [
              {
                purpose: [{ code: "HMARKT", display: "Healthcare marketing" }],
                actor: [{ role: { text: "Sponsor" }, reference: { display: "Acme Pharma" }, id: "actor-1" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:p1",
          resource: {
            resourceType: "Provenance",
            id: "p1",
            target: [{ reference: "urn:uuid:c1" }],
            recorded: "2026-06-01T12:00:00Z",
            agent: [{ who: { display: "Notary Jane" } }],
            entity: [{ role: "source", what: { display: "Paper form" }, id: "ent-1" }],
            signature: [
              {
                type: [{ code: "1.2.840.10065.1.12.1.1", display: "Author's Signature" }],
                when: "2026-06-01T12:00:00Z",
                who: { display: "Alex Doe" },
                sigFormat: "application/jose",
                data: "A".repeat(600),
              },
            ],
          },
        },
      ],
    };
    const model = inspectBundle(bundle);
    for (const e of model.index.entries) expect(hiddenLeavesFor(model, e.key)).toEqual([]);

    const consentDetail = detailFor(model, model.index.entries[0]!.key)!;
    const exc = consentDetail.sections.find((s) => s.title === "Exception: Deny")!;
    expect(exc.tone).toBe("alert");
    expect(exc.table!.columns).toEqual(["Role", "Actor", "Other"]);

    const provDetail = detailFor(model, model.index.entries[1]!.key)!;
    const sigTable = section(provDetail.sections, "Signatures")!.table!;
    const dataCol = sigTable.columns.indexOf("Data");
    expect(sigTable.rows[0]![dataCol]!.kind).toBe("binary");
  });
});
