import { describe, expect, test } from "bun:test";
import { factValueText } from "../datatypes.ts";
import { detailFor } from "../index.ts";
import { corpusResources, hiddenLeavesFor } from "../test-utils.ts";
import type { Fact, ResourceDetail } from "../types.ts";
import { peopleTemplates } from "./people.ts";

const TYPES = ["Patient", "Practitioner", "RelatedPerson", "Organization", "Group"] as const;
const all = corpusResources(TYPES);

const factText = (facts: Fact[], label: string) => {
  const f = facts.find((x) => x.label === label);
  return f ? factValueText(f.value) : undefined;
};
const section = (d: ResourceDetail, title: string) => d.sections.find((s) => s.title === title);

describe("people templates", () => {
  test("registers every people type", () => {
    expect(peopleTemplates.flatMap((t) => [...t.types]).sort()).toEqual([...TYPES].sort());
  });

  test("corpus covers every people type", () => {
    for (const t of TYPES) expect(all.some((x) => x.resource.resourceType === t)).toBe(true);
  });

  test("nothing hidden, ≥1 fact, meaningful title for every corpus resource", () => {
    const failures: string[] = [];
    for (const { file, model, key, resource } of all) {
      const missing = hiddenLeavesFor(model, key);
      if (missing.length) failures.push(`${file} ${key}: hidden ${missing.slice(0, 3).join("; ")}`);
      const d = detailFor(model, key)!;
      if (d.facts.length === 0) failures.push(`${file} ${key}: no facts`);
      if (d.sections.some((s) => s.title === "Template error")) failures.push(`${file} ${key}: template error`);
      if (!d.summary.title || d.summary.title === resource.resourceType) failures.push(`${file} ${key}: title "${d.summary.title}"`);
    }
    expect(failures.slice(0, 20)).toEqual([]);
  }, 120_000);

  test("templates consume their core fields (little left in Other fields)", () => {
    const leftovers: string[] = [];
    for (const { file, model, key } of all) {
      const d = detailFor(model, key)!;
      for (const f of d.other) if (!["meta", "language", "implicitRules"].includes(f.path ?? "")) leftovers.push(`${file} ${key}: ${f.path}`);
    }
    expect(leftovers.slice(0, 20)).toEqual([]);
  }, 120_000);

  const find = (fileSub: string, key: string) => {
    const x = all.find((r) => r.file.includes(fileSub) && r.key === key);
    if (!x) throw new Error(`missing ${fileSub} ${key}`);
    return detailFor(x.model, x.key)!;
  };

  test("Organization: contact table by purpose", () => {
    const org = find("insurance-card/examples/c4dic-hybrid-shl", "Organization/1");
    const contacts = section(org, "Contacts")!.table!;
    expect(contacts.columns[0]).toBe("Purpose");
    expect(contacts.rows.length).toBe(6);
    expect(factValueText(contacts.rows[0]![0]!)).toBe("Patient");
  });
});
