import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { TARGETS } from "../rigidity/samples.ts";

interface Case {
  family: string;
  name: string;
  text: string;
}

function external(): Case[] {
  const cache = process.env.FHIR_PACKAGES ?? join(homedir(), ".fhir/packages");
  const out: Case[] = [];
  for (const [pkg, family] of [
    ["hl7.fhir.r4.examples#4.0.1", "a0-baseline"],
    ["hl7.fhir.uv.ips#2.0.1", "ips-full"],
    ["ch.fhir.ig.ch-ips#2.0.0", "ips-full"],
    ["hl7.fhir.us.dental-data-exchange#1.0.0", "dental-chart"],
    ["hl7.fhir.uv.cgm#1.0.0", "cgm-agp"],
  ]) {
    const path = join(cache, pkg, "package", family === "a0-baseline" ? "" : "example");
    for (const file of readdirSync(path).sort()) {
      if (!/^Bundle-.*\.json$/.test(file) || statSync(join(path, file)).size > 128 * 1024) continue;
      const raw = readFileSync(join(path, file), "utf8").trim();
      out.push({ family, name: pkg + "/" + file, text: '{"bundle":' + raw + "}" });
    }
  }
  // Two guides publish related resources separately. Add only a collection wrapper
  // and absolute fullUrls, preserving source number spelling in every resource.
  function collection(pkg: string, family: string, refs: string[]) {
    const path = join(cache, pkg, "package", "example");
    const entries = refs.map((ref) => {
      const raw = readFileSync(join(path, ref.replace("/", "-") + ".json"), "utf8").trim();
      const obj = JSON.parse(raw);
      if (obj.resourceType + "/" + obj.id !== ref) throw Error("Incorrect package resource " + ref);
      return '{"fullUrl":"https://example.org/fhir/' + ref + '","resource":' + raw + "}";
    });
    out.push({
      family,
      name: pkg + "/collection",
      text: '{"bundle":{"resourceType":"Bundle","type":"collection","entry":[' + entries.join(",") + "]}}",
    });
  }
  const bp = "hl7.fhir.uv.cardx-htn-mng#1.0.0";
  const summary = "Observation-AverageSMBP-Protocol-example.json";
  const protocol = JSON.parse(readFileSync(join(cache, bp, "package", "example", summary), "utf8"));
  const readings = protocol.derivedFrom.map((v: { reference: string }) => v.reference);
  if (readings.length !== 28) throw Error("Unexpected number of CardX measurements");
  collection(bp, "bp-smbp", [
    protocol.subject.reference,
    protocol.device.reference,
    "Observation/" + protocol.id,
    ...readings,
  ]);
  collection("hl7.fhir.us.insurance-card#1.1.0", "insurance-card", [
    "Patient/Example-Patient1",
    "Patient/Example-Patient2",
    "Organization/Example-PayerOrganization1",
    "Coverage/Example-Coverage1",
  ]);
  return out;
}

function mixed(examples: Case[]): Case[] {
  // Preserve separate patients and shift every local URL and reference in each batch.
  const out: Case[] = [];
  for (const families of [
    ["bp-smbp", "ecg-strip"],
    ["eye-exam", "insurance-card"],
    ["growth-chart", "dental-chart", "bp-smbp"],
  ]) {
    const entry: unknown[] = [];
    for (const source of families) {
      const entries = JSON.parse(examples.find((r) => r.family === source)!.text).bundle.entry;
      const offset = entry.length;
      const shifted = JSON.parse(
        JSON.stringify(entries, (_, v) => {
          if (typeof v !== "string" || !/^resource:\d+$/.test(v)) return v;
          const n = Number(v.slice(9));
          if (entries[n]?.fullUrl !== v) throw Error("Unexpected reference " + v);
          return "resource:" + (offset + n);
        })
      );
      for (const e of shifted) e.resource.id = e.fullUrl.slice("resource:".length);
      entry.push(...shifted);
    }
    const text = JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry } });
    for (const family of ["a0-baseline", ...families]) out.push({ family, name: families.join("+"), text });
  }
  return out;
}

export async function corpus(mode: string): Promise<Case[]> {
  if (mode === "independent") return external();
  const examples: Case[] = [];
  for (const target of TARGETS) {
    for (const { name, bundle, shlink } of await target.samples()) {
      examples.push({ family: target.pack, name, text: JSON.stringify({ bundle, shlink }) });
    }
  }
  if (examples.length !== 69) throw Error("Unexpected sample count " + examples.length);
  if (mode === "mixed") return mixed(examples);
  if (mode === "samples") return examples;
  throw Error("Unknown mode " + mode);
}
