// One small human-readable index. Source documents are fetched only on selection.
export const examples = [
  [
    "bp-smbp",
    "Blood pressure",
    "minimal-7d",
    "Seven days, morning and evening",
    "controlled-30d",
    "stage2-90d",
  ],
  [
    "ips-full",
    "Patient summary",
    "ed-trauma-transfer",
    "Emergency transfer",
    "us-polypharmacy-ips",
    "oncology-traveler",
  ],
  ["insurance-card", "Insurance", "minimal-pharmacy-card", "Pharmacy coverage", "family-ppo-full"],
  ["dental-chart", "Dental chart", "healthy-adult", "Adult dental chart", "stage3-periodontitis"],
  ["cycle-log", "Cycle tracking", "calendar-only", "Period calendar", "power-tracker"],
  ["ecg-strip", "ECG", "nsr", "Single lead recording", "wearable-6lead-limb"],
  ["cgm-agp", "Glucose", "clinic-3d-compact", "Three days of sensor data", "libre-7d-exact"],
  ["growth-chart", "Growth", "minimal-newborn-6m", "First six months", "full-childhood-0-to-18y"],
  ["eye-exam", "Eye care", "minimal-screening", "Vision screening", "glasses-and-contacts-rx"],
] as const;

export function sourceUrl(type: string, sample: string) {
  return "codecs/" + type + "/examples/" + sample + ".card.json";
}

// Only supplied synthetic examples. Preserve every existing numeric token.
export function addCodings(text: string, count: number) {
  if (!Number.isInteger(count) || count < 0 || count > 10) throw Error("Choose 0–10 extra codings.");
  let changed = 0;
  const extra = Array.from({ length: count }, (_, index) =>
    JSON.stringify({ system: "https://example.org/local/" + index, code: "demo" })
  ).join(",");
  const json = count
    ? text.replace(/"coding"\s*:\s*\[\s*(?=\{)/g, (match) => {
        changed++;
        return match + extra + ",";
      })
    : text;
  return { json, changed };
}

// Build a new collection so changing the count never leaves stale averages or references.
// The PRNG restarts on every run. Longer series share the identical initial observations.
export function pressureSeries(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 730) throw Error("Choose 1–730 readings.");
  let seed = 117;
  const draw = (range: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed * range) / 4294967296);
  };
  const code = (code: string) => ({ coding: [{ system: "http://loinc.org", code }] });
  const quantity = (value: number) => ({
    system: "http://unitsofmeasure.org",
    code: "mm[Hg]",
    unit: "mm[Hg]",
    value,
  });
  const patient = {
    fullUrl: "resource:0",
    resource: { resourceType: "Patient", id: "0", name: [{ family: "Example" }] },
  };
  const readings = Array.from({ length: count }, (_, i) => ({
    fullUrl: "resource:" + (i + 1),
    resource: {
      resourceType: "Observation",
      id: String(i + 1),
      status: "final",
      code: code("85354-9"),
      subject: { reference: patient.fullUrl },
      effectiveDateTime: new Date(Date.UTC(2024, 0, 1, 7 + i * 12, draw(45)))
        .toISOString()
        .replace(".000Z", "Z"),
      component: [
        { code: code("8480-6"), valueQuantity: quantity(108 + draw(25)) },
        { code: code("8462-4"), valueQuantity: quantity(65 + draw(20)) },
      ],
    },
  }));
  return JSON.stringify({
    bundle: { resourceType: "Bundle", type: "collection", entry: [patient, ...readings] },
  });
}
