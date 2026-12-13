/**
 * contract.ts — validates that a Bundle conforms to the shape written by the cycle-log codec:
 * a card's decode, a sample (built by the same code), or a pasted cycle-log Bundle. Anything else
 * fails loudly here rather than being drawn with ad-hoc rules of the viewer's own.
 *
 * The checks are the decoder's shape: only the keys it writes (to-bundle.ts KEY_ORDER), only the
 * resource types and statuses it writes, one Patient, at most one Device, and every reference to them
 * in the form the decoder uses.
 */

import { localAddressIssue } from "../../../src/local-address.ts";
/** to-bundle.ts KEY_ORDER, SUBJECT and DEVICE_REF, copied so the page does not load the codec's TypeScript model
 *  (viewer/test/transform.test.ts checks the copies are equal). */
export const CODEC_KEYS = [
  "resourceType", "id", "meta", "tag", "name", "type", "timestamp", "entry", "fullUrl", "resource", "deviceName", "version",
  "status", "clinicalStatus", "category", "coding", "text", "value", "unit", "system", "code", "display",
  "medicationCodeableConcept", "subject", "reference",
  "effectiveDateTime", "effectivePeriod", "start", "end", "dosage", "doseAndRate", "doseQuantity", "performedDateTime", "onsetDateTime",
  "valueBoolean", "valueCodeableConcept", "valueQuantity", "device", "component", "asserter",
  "family", "given", "birthDate",
];
export const SUBJECT = { reference: "resource:0" };
export const DEVICE_REF = { reference: "resource:1" };
const KEYS = new Set(CODEC_KEYS);
const TYPES = new Set(["Patient", "Device", "Observation", "Procedure", "MedicationStatement", "Condition"]);

export class NotFromCodec extends Error {}

function keysOf(v: unknown, path: string, bad: string[]): void {
  if (Array.isArray(v)) { v.forEach((x, i) => keysOf(x, `${path}[${i}]`, bad)); return; }
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    if (!KEYS.has(k)) bad.push(`${path}.${k}`);
    keysOf(x, `${path}.${k}`, bad);
  }
}

/** Throws NotFromCodec, naming the first few departures, when the Bundle is not one the codec could have written. */
export function assertFromCodec(bundle: any): void {
  const bad: string[] = [];
  if (bundle?.resourceType !== "Bundle" || bundle.type !== "collection") bad.push("not a collection Bundle");
  keysOf(bundle, "Bundle", bad);
  const tags = bundle?.meta?.tag ?? [];
  if (tags.length > 1 || tags.some((t: any) => t?.code !== "SUBSETTED")) bad.push("Bundle.meta.tag other than SUBSETTED");
  const resources: any[] = (Array.isArray(bundle?.entry) ? bundle.entry : []).map((e: any) => e?.resource);
  const count = (t: string) => resources.filter((r) => r?.resourceType === t).length;
  if (resources[0]?.resourceType !== "Patient" || count("Patient") !== 1) bad.push("not exactly one Patient, first");
  if (count("Device") > 1) bad.push("more than one Device");
  resources.forEach((r, i) => {
    const at = `entry[${i}]`;
    if (!TYPES.has(r?.resourceType)) { bad.push(`${at}: resource type ${r?.resourceType}`); return; }
    const issue = localAddressIssue(bundle.entry[i].fullUrl, r.id);
    if (issue) bad.push(`${at}: ${issue}`);
    if (r.subject && r.subject.reference !== SUBJECT.reference) bad.push(`${at}.subject ${r.subject.reference}`);
    if (r.asserter && r.asserter.reference !== SUBJECT.reference) bad.push(`${at}.asserter ${r.asserter.reference}`);
    if (r.device && r.device.reference !== DEVICE_REF.reference) bad.push(`${at}.device ${r.device.reference}`);
    if (r.resourceType === "Observation" && r.status !== "final") bad.push(`${at}: Observation status ${r.status}`);
    if (r.resourceType === "Procedure" && r.status !== "completed") bad.push(`${at}: Procedure status ${r.status}`);
    if (r.resourceType === "MedicationStatement" && r.status !== "completed" && r.status !== "not-taken") bad.push(`${at}: MedicationStatement status ${r.status}`);
    if (r.resourceType === "Condition" && r.clinicalStatus && !["active", "resolved"].includes(r.clinicalStatus.coding?.[0]?.code)) bad.push(`${at}: Condition clinicalStatus ${r.clinicalStatus.coding?.[0]?.code}`);
    if (r.resourceType === "Device" && r.status) bad.push(`${at}: Device status`);
  });
  if (bad.length) throw new NotFromCodec(`Not a Bundle the cycle-log codec writes: ${bad.slice(0, 5).join("; ")}${bad.length > 5 ? `; and ${bad.length - 5} more` : ""}.`);
}
