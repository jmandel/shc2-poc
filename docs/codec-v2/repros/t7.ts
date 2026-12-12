import { mk, rt } from "./rt.ts";
const P = { fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0", name: [{ family: "X", given: ["A"] }], birthDate: "1970-01-01" } };
const O = (extra: any) => ({ fullUrl: "resource:1", resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] }, subject: { reference: "resource:0" }, effectiveDateTime: "2026-01-01T10:00:00Z", valueQuantity: { value: 72, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" }, ...extra } });
const cases: Record<string, any[]> = {
  identifierObject: [P, O({ identifier: { system: "urn:x", value: "1" } })],
  valueAsString: [P, O({ valueQuantity: { value: "72.0", unit: "/min" } })],
  boolAsString: [P, { fullUrl: "resource:1", resource: { resourceType: "Patient", active: "true" } }],
  nullMember: [P, O({ note: null })],
  nullInArray: [P, O({ category: [null, { text: "x" }] })],
  emptyArray: [P, O({ category: [] })],
  emptyObject: [P, O({ code: {} })],
  emptyString: [P, O({ issued: "" })],
  dualChoice: [P, O({ valueString: "seventy-two" })],
  unknownRT: [P, { fullUrl: "resource:1", resource: { resourceType: "FooResource", a: 1 } }],
  contained: [P, O({ contained: [{ resourceType: "Practitioner", id: "pr", name: [{ text: "Dr" }] }], performer: [{ reference: "#pr" }] })],
  primExtNullValue: [{ ...P, resource: { ...P.resource, name: [{ given: ["A", null], _given: [null, { extension: [{ url: "u", valueString: "v" }] }] }], _birthDate: { extension: [{ url: "http://hl7.org/fhir/StructureDefinition/patient-birthTime", valueDateTime: "1970-01-01T10:00:00-05:00" }] } } }, O({})],
  dateYearOnly: [{ ...P, resource: { ...P.resource, birthDate: "1970" } }, O({ effectiveDateTime: "2026-01" })],
  date60sec: [P, O({ effectiveDateTime: "2016-12-31T23:59:60Z" })],
  dateNonAscii: [P, O({ effectiveDateTime: "2026-01-0é" })],
  dateNonAscii2: [P, O({ effectiveDateTime: "2026-01-01T10:0éZ" })],
  hugeInt: [P, O({ valueInteger: 9223372036854775807 })],
  negZero: [P, O({ valueQuantity: { value: -0.0 } })],
  sevenDecimals: [P, O({ valueQuantity: { value: 1.1234567 } })],
  ctrl1F: [P, O({ note: [{ text: "a\u001fb" }] })],
  deepExt: [P, O({ extension: [{ url: "a", extension: [{ url: "b", extension: [{ url: "c", valueCode: "d" }] }] }] })],
  dollarKeys: [P, O({ note: [{ text: "x", "$set": 1 }] })],
  sentinelLike: [P, O({ "$d": ["status"] })],
};
for (const [n, entries] of Object.entries(cases)) {
  const enc = await mk();
  const doc = { resourceType: "Bundle", type: "collection", entry: entries };
  const r: any = rt(enc, doc, "ips");
  console.log(n.padEnd(18), r.ok ? `ok ${r.bytes}` : `FAIL ${r.err ?? JSON.stringify(r.diff).slice(0, 300)}`);
}
