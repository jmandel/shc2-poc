import { test, expect } from "bun:test";
import { compactIps } from "./compact-ips.ts";
import example from "../../codecs/ips-full/examples/us-polypharmacy-ips.json";

const narrative = { status: "generated", div: '<div xmlns="http://www.w3.org/1999/xhtml">Review</div>' };
function fixture() {
  return {
    resourceType: "Bundle",
    type: "document",
    entry: [
      {
        fullUrl: "https://a/fhir/Composition/1",
        resource: {
          resourceType: "Composition",
          id: "1",
          type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
          subject: { reference: "Patient/2" },
          section: [
            { text: narrative, entry: [{ reference: "urn:uuid:3" }] },
            { text: narrative, emptyReason: { text: "No data" } },
            { text: { ...narrative, status: "additional" }, entry: [{ reference: "urn:uuid:3" }] },
          ],
        },
      },
      {
        fullUrl: "https://a/fhir/Patient/2",
        resource: { resourceType: "Patient", id: "2", text: narrative, name: [{ text: "A" }] },
      },
      {
        fullUrl: "urn:uuid:3",
        resource: {
          resourceType: "Organization",
          id: "3",
          extension: [{ url: "urn:local", valueDecimal: 1.5 }],
        },
      },
    ],
  };
}
const source = () => JSON.stringify(fixture()).replace("1.5", "1.50");

test("IPS preparation keeps order, link, number tokens, prose-only and additional narratives", () => {
  const input = '{"bundle":' + source() + ',"shlink":{"url":"https://example.invalid"}}';
  const { text, report } = compactIps(input, "both");
  const doc = JSON.parse(text);
  expect(doc.shlink.url).toEqual("https://example.invalid");
  expect(text).toContain("1.50");
  const [c, p, o] = doc.bundle.entry.map((e: any) => e.resource);
  expect(c.subject.reference).toBe("resource:1");
  expect(c.section[0].entry[0].reference).toBe("resource:2");
  expect(c.section[0].text).toBeUndefined();
  expect(c.section[1].text).toEqual(narrative);
  expect(c.section[2].text.status).toBe("additional");
  expect(p.text).toBeUndefined();
  expect([c.id, p.id, o.id]).toEqual(["0", "1", "2"]);
  expect(report.changes.filter(({ operation }) => operation === "assign local resource ID")).toHaveLength(3);
  expect(report.changes).toHaveLength(11);
  expect(report.entries).toBe(3);
  expect(compactIps(text, "both").report.changes).toEqual([]);
});
test("local preparation supplies a missing ID and preserves already matching IDs", () => {
  const b = fixture();
  Reflect.deleteProperty(b.entry[2]!.resource, "id");
  b.entry[0]!.fullUrl = "resource:0";
  b.entry[0]!.resource.id = "0";
  b.entry[0]!.resource.subject!.reference = b.entry[1]!.fullUrl;
  const { text, report } = compactIps(JSON.stringify(b), "local");
  expect(JSON.parse(text).entry[2].resource.id).toBe("2");
  expect(report.changes.some(({ path }) => path === "/entry/0/resource/id")).toBe(false);
});

test("generated-only preparation keeps sparse local addresses and explicit relabeling repairs references", () => {
  const b = JSON.parse(compactIps(source(), "local").text);
  b.entry[1].fullUrl = b.entry[0].resource.subject.reference = "resource:55";
  b.entry[1].resource.id = "55";
  const generated = compactIps(JSON.stringify(b), "generated").text;
  expect(JSON.parse(generated).entry[1].resource.id).toBe("55");
  const { entry } = JSON.parse(compactIps(generated, "local").text);
  expect(entry[1].resource.id).toBe("1");
  expect(entry[0].resource.subject.reference).toBe("resource:1");
});

test("independent operations preserve unselected fields", () => {
  const g = JSON.parse(compactIps(source(), "generated").text);
  expect(g.entry[0].resource.subject.reference).toBe("Patient/2");
  expect(g.entry[1].resource.id).toBe("2");
  const l = JSON.parse(compactIps(source(), "local").text);
  expect(l.entry[1].resource.text).toEqual(narrative);
});
test("lab example requires explicit withdrawal of source declarations", () => {
  const input = JSON.stringify(example);
  expect(() => compactIps(input, "both")).toThrow("--clear-profiles");
  const { text, report } = compactIps(input, "both", true);
  expect(report.before?.match).toBe("strict");
  expect(report.after?.match).toBe("strict");
  expect(report.entries).toBe(39);
  expect(JSON.parse(text).bundle.meta).toBeUndefined();
});
test("unresolved or ambiguous references and unsafe source fields fail closed", () => {
  expect(() =>
    compactIps(source().replace("https://a/fhir/Patient", "https://b/fhir/Patient"), "both")
  ).toThrow("Unresolved");
  for (const step of ["both", "generated", "local"])
    expect(() => compactIps(source().replace("Patient/2", "urn:uuid:3"), step)).toThrow("subject");
  expect(() => compactIps(source().replace('"id":"2"', '"id":"2","_id":{}'), "both")).toThrow(
    "extended identity"
  );
  expect(() => compactIps(source().replace("Review", "href="), "local")).toThrow("embedded links");
  expect(() =>
    compactIps(source().replace('"type":"document"', '"type":"document","signature":{}'), "generated")
  ).toThrow("signature");
  expect(() => compactIps(source().replace("60591-5", "0"), "generated")).toThrow("Cannot issue");
  expect(() => compactIps(source(), "auto")).toThrow("Choose");
});
