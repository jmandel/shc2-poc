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

  test("Patient: age, US Core race/birthsex, MRN identifier table", () => {
    const d = find("demo-mcode-jenny-m-bundle", "Patient/cancer-patient-jenny-m");
    expect(d.summary.title).toBe("Jenny M");
    expect(d.summary.headline).toBe("Medical Record Number: MRN1234");
    expect(factText(d.facts, "Birth date")).toMatch(/^Jan 1, 1965 \(age \d+\)$/);
    expect(factText(d.facts, "Race")).toBe("White");
    expect(factText(d.facts, "Birth sex")).toBe("F");
    const ids = section(d, "Identifiers")!.table!;
    expect(ids.columns.slice(0, 2)).toEqual(["Type", "Value"]);
    expect(ids.rows[0]!.map(factValueText)).toContain("MRN1234");
  });

  test("Patient: pedigree extensions become a Pedigree section; partial DOB gives ~age", () => {
    const d = find("genetic-pedigree/examples/brca1-hboc-3gen", "Patient/0");
    expect(d.summary.headline).toBe("Proband · P0");
    expect(d.summary.subtitle).toMatch(/~\d+y · DOB 1989$/);
    const ped = section(d, "Pedigree")!;
    expect(factText(ped.facts!, "Pedigree label")).toBe("Proband");
    expect(factText(ped.facts!, "Mother index")).toBe("1");
    expect(d.extensions).toEqual([]);
  });

  test("Practitioner: NPI fact + qualification table", () => {
    const d = find("adi-polst/examples/dnr-comfort-polst", "Practitioner/17");
    expect(d.summary.headline).toBe("NPI 1487923451");
    expect(factText(d.facts, "NPI")).toBe("1487923451");
    const q = section(d, "Qualifications")!.table!;
    expect(q.rows.map((r) => factValueText(r[0]!))).toEqual(["MD/DO"]);
  });

  test("RelatedPerson: patient pill resolves; telecom values are tel: links", () => {
    const d = find("adi-polst/examples/dnr-comfort-polst", "RelatedPerson/2");
    const patient = d.facts.find((f) => f.label === "Patient")!;
    expect(patient.value.kind === "ref" && patient.value.ref.targetKey).toBeTruthy();
    const tel = section(d, "Contact points")!.table!;
    const valueCol = tel.columns.indexOf("Value");
    expect(tel.rows[0]![valueCol]).toEqual({ kind: "link", text: "+1-617-555-0142", href: "tel:+1-617-555-0142" });
  });

  test("Organization: contact table by purpose; Group: pedigree facts + member pills", () => {
    const org = find("insurance-card/examples/c4dic-hybrid-shl", "Organization/1");
    const contacts = section(org, "Contacts")!.table!;
    expect(contacts.columns[0]).toBe("Purpose");
    expect(contacts.rows.length).toBe(6);
    expect(factValueText(contacts.rows[0]![0]!)).toBe("Patient");
    const g = find("genetic-pedigree/examples/brca1-hboc-3gen", "Group/pedigree");
    expect(g.summary.headline).toBe("18 members");
    const proband = g.facts.find((f) => f.label === "Proband")!;
    expect(proband.value.kind === "ref" && proband.value.ref.targetKey).toBeTruthy();
    expect(section(g, "Members")!.table!.rows[0]![0]!.kind).toBe("ref");
  });
});
