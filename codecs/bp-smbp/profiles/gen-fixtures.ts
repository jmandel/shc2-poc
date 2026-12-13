#!/usr/bin/env bun
// Positive Bundles are maintained as FHIR sources. Derive each negative case
// from the comprehensive fixture by changing one feature at a time.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const POS_DIR = join(import.meta.dir, "fixtures", "positive");
const NEG_DIR = join(import.meta.dir, "fixtures", "negative");
mkdirSync(NEG_DIR, { recursive: true });
const posComprehensive = JSON.parse(readFileSync(join(POS_DIR, "pos-comprehensive-resource-n.json"), "utf8"));

const P_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-patient";

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

// Build 10 targeted negative mutations from posComprehensive
function firstReadingEntry(bundle: any): any {
  const e = bundle.entry.find(
    (x: any) =>
      x.resource?.resourceType === "Observation" &&
      x.resource?.code?.coding?.some((c: any) => c.code === "85354-9"),
  );
  if (!e) throw new Error("missing reading entry");
  return e;
}

// 1. Two patients
{
  const b = structuredClone(posComprehensive);
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "Patient",
      id: "99",
      meta: { profile: [P_PATIENT] },
      name: [{ family: "Duplicate", given: ["Patient"] }],
    },
  });
  writeJson(join(NEG_DIR, "neg-two-patients.json"), b);
}

// 2. Entered-in-error BP reading
{
  const b = structuredClone(posComprehensive);
  firstReadingEntry(b).resource.status = "entered-in-error";
  writeJson(join(NEG_DIR, "neg-entered-in-error-reading.json"), b);
}

// 3. Unsupported Patient.telecom
{
  const b = structuredClone(posComprehensive);
  b.entry[0].resource.telecom = [{ system: "phone", value: "555-0199" }];
  writeJson(join(NEG_DIR, "neg-patient-telecom.json"), b);
}

// 4. Contained resource
{
  const b = structuredClone(posComprehensive);
  firstReadingEntry(b).resource.contained = [
    {
      resourceType: "Device",
      id: "cdev",
      deviceName: [{ name: "Contained Cuff", type: "user-friendly-name" }],
    },
  ];
  writeJson(join(NEG_DIR, "neg-contained-resource.json"), b);
}

// 5. Unsupported entry resource (Condition)
{
  const b = structuredClone(posComprehensive);
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "Condition",
      id: "99",
      subject: { reference: "resource:0" },
      code: { text: "Essential hypertension" },
    },
  });
  writeJson(join(NEG_DIR, "neg-unsupported-condition.json"), b);
}

// 6. Primitive extension on Patient._birthDate
{
  const b = structuredClone(posComprehensive);
  b.entry[0].resource._birthDate = {
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
        valueCode: "masked",
      },
    ],
  };
  writeJson(join(NEG_DIR, "neg-primitive-extension.json"), b);
}

// 7. Dangling reference
{
  const b = structuredClone(posComprehensive);
  firstReadingEntry(b).resource.device = { reference: "resource:999" };
  writeJson(join(NEG_DIR, "neg-dangling-reference.json"), b);
}

// 8. BP comparator on systolic reading
{
  const b = structuredClone(posComprehensive);
  firstReadingEntry(b).resource.component[0].valueQuantity.comparator = ">";
  writeJson(join(NEG_DIR, "neg-bp-comparator.json"), b);
}

// 9. Wrong UCUM unit on systolic reading
{
  const b = structuredClone(posComprehensive);
  firstReadingEntry(b).resource.component[0].valueQuantity.code = "kPa";
  firstReadingEntry(b).resource.component[0].valueQuantity.unit = "kPa";
  writeJson(join(NEG_DIR, "neg-wrong-unit.json"), b);
}

// 10. Cancelled Goal lifecycleStatus
{
  const b = structuredClone(posComprehensive);
  const goal = b.entry.find((e: any) => e.resource?.resourceType === "Goal");
  goal.resource.lifecycleStatus = "cancelled";
  writeJson(join(NEG_DIR, "neg-goal-cancelled.json"), b);
}

console.log("Generated 10 negative bp-smbp profile fixtures.");
