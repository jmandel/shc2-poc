// Independent validator check for the actual published R4 constraints.
// Each temporary copy names its tested profile in Bundle.meta.profile.
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { compileShape, profiles, type Shape } from "../../src/card-shape.ts";
import { TARGETS } from "../rigidity/samples.ts";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import assert from "node:assert/strict";

const jar = process.env.FHIR_VALIDATOR_JAR;
if (!jar) throw Error("Set FHIR_VALIDATOR_JAR to the installed HL7 Validator JAR");
const dir = mkdtempSync(join(tmpdir(), "issuer-pairs-"));
console.log("Local validator files", dir);
for (const sub of ["ig", "examples", "extensions"]) mkdirSync(join(dir, sub));
function write(file: string, payload: unknown) {
  writeFileSync(join(dir, file + ".json"), JSON.stringify(payload));
}
const rows = [];
for (const t of TARGETS) {
  if (t.pack !== t.source || t.pack === "a0-baseline") continue;
  const shape: Shape = JSON.parse(readFileSync(join(REPO_ROOT, "cards", t.source + ".json"), "utf8"));
  const assess = compileShape(shape);
  const pair = profiles(shape);
  const samples = (await t.samples()).filter((s) => s.bundle);
  const smallest = samples.sort(
    (a, b) => JSON.stringify(a.bundle).length - JSON.stringify(b.bundle).length,
  )[0]!;
  const selected = [smallest];
  // Keep the minimal C4DIC fixture, which declares a profile that requires
  // gender. Try an enriched copy and an independent HDHP fixture as well.
  if (t.pack === "insurance-card") {
    selected.push(samples.find((s) => s.name === "hdhp-hsa-individual")!);
    const control = structuredClone(smallest);
    control.bundle.entry.find((e: any) => e.resource.resourceType === "Patient")!.resource.gender = "unknown";
    selected.push({ ...control, name: "synthetic-gender" });
  }
  for (const sample of selected)
    for (const mode of ["open", "strict"] as const) {
      const sd = pair[mode];
      write("ig/" + sd.id, sd);
      for (const variant of ["original", "extension", "extra-patient"]) {
        const b = structuredClone(sample.bundle);
        b.meta = { ...b.meta, profile: [sd.url] };
        if (variant === "extension") {
          const patient = b.entry.find((e: any) => e.resource.resourceType === "Patient")!.resource;
          patient.extension = [
            ...(patient.extension ?? []),
            { url: "https://issuer.example/fhir/StructureDefinition/local-marker", valueString: "example" },
          ];
        }
        if (variant === "extra-patient")
          b.entry.push({
            fullUrl: "https://issuer.example/Patient/second",
            resource: { resourceType: "Patient", id: "second", name: [{ family: "Second" }] },
          });
        const match = assess(b).match;
        assert.equal(match, variant === "original" ? "strict" : variant === "extension" ? "open" : "neither");
        const file = t.pack + "-" + sample.name + "-" + mode + "-" + variant;
        write("examples/" + file, b);
        if (mode === "open" && variant === "extension") write("extensions/" + file, b);
        rows.push({
          file,
          pack: t.pack,
          sample: sample.name,
          mode,
          variant,
          expected: match === "strict" || match === mode,
        });
      }
    }
}
assert.equal(rows.length, 66);
for (const [folder, options] of [
  ["examples", ["-extension", "any"]],
  ["extensions", []],
] as const) {
  const log = join(dir, folder + ".log");
  const proc = Bun.spawn(
    [
      "java",
      "-Xmx2304m",
      "-jar",
      resolve(jar),
      folder,
      "-ig",
      "ig",
      "-version",
      "4.0.1",
      "-tx",
      "n/a",
      ...options,
      "-output",
      folder + "-out.json",
    ],
    { cwd: dir, stdout: Bun.file(log), stderr: "inherit" },
  );
  const status = await proc.exited;
  if (status !== 0 && status !== 1) throw Error("Validator failed, see " + log);
  const report = JSON.parse(readFileSync(join(dir, folder + "-out.json"), "utf8"));
  let count = 0,
    disagreement = 0;
  for (const { resource } of report.entry) {
    const path = resource.extension.find((e: any) => e.url.endsWith("operationoutcome-file")).valueString;
    const r = rows.find((r) => path.endsWith("/" + r.file + ".json") || path === r.file + ".json")!;
    const errors: string[] = resource.issue
      .filter((i: any) => i.severity === "error" || i.severity === "fatal")
      .map((i: any) => i.details?.text ?? i.diagnostics ?? "");
    const failed = errors.filter((s) => s.includes("Constraint failed: card-" + r.pack + "-"));
    const mismatch = r.expected
      ? failed.length > 0
      : !failed.some((s) =>
          s.includes("card-" + r.pack + (r.variant === "extra-patient" ? "-one-patient" : "-auto-extensions")),
        );
    count++;
    if (mismatch) disagreement++;
    const policyErrors = errors.filter((s) =>
      s.includes("issuer.example/fhir/StructureDefinition/local-marker"),
    );
    if (folder === "extensions" && !policyErrors.length)
      console.warn("Validator default allowed the local extension", r.file);
    console.log(
      folder,
      r.file,
      r.sample,
      "errors",
      errors.length,
      "profile",
      failed.length,
      mismatch ? "PROFILE MISMATCH" : "profile matched expectation",
    );
  }
  assert.equal(count, folder === "examples" ? 66 : 11);
  if (disagreement) process.exitCode = 1;
}
// A CGM validator report can exceed 150 MB. Keep raw output on request or failure.
if (!process.exitCode && !process.env.KEEP_VALIDATOR_FILES) rmSync(dir, { recursive: true, force: true });
