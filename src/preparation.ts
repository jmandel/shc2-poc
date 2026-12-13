// Portable issuer host. Only published, pinned modules are accepted here.
// Cache compiled code, never an instance containing a previous issuer's input.
import index from "../preparation.json";
import { hex } from "./encoding.ts";
import { sha256Sync } from "./sha256.ts";
import { parseLex } from "../tools/rigidity/json-lex.ts";
import { writeLex } from "./bundle-json.ts";
import type { BudgetStep } from "./budget.ts";
import type { ThinningStep } from "./card-issuer.ts";

type Exports = {
  memory: WebAssembly.Memory;
  input(n: number): number;
  apply(): number;
  describe(): number;
  output_ptr(): number;
};
export type Definition = {
  abi: number;
  cardUse: string;
  operations: (Omit<BudgetStep<never>, "apply"> & { parameters?: Record<string, object> })[];
};
const compiled = new Map<string, WebAssembly.Module>();
const utf8 = new TextDecoder("utf-8", { fatal: true });
function pin(use: string) {
  if (!Object.hasOwn(index.modules, use)) throw Error("No preparation module for " + use);
  return index.modules[use as keyof typeof index.modules];
}

export function installPreparation(use: string, bytes: Uint8Array<ArrayBuffer>) {
  const expected = pin(use);
  if (bytes.length !== expected.bytes || hex(sha256Sync(bytes)) !== expected.sha256)
    throw Error("Preparation module digest mismatch for " + use);
  const module = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(module).length) throw Error("Unexpected preparation imports");
  compiled.set(use, module);
}

export async function loadPreparation(use: string) {
  if (compiled.has(use) || typeof Bun !== "undefined") return;
  const { file, sha256 } = pin(use);
  const response = await fetch("/wasm/prepare/" + file + "?v=" + sha256);
  if (!response.ok) throw Error("Unable to load preparation module for " + use);
  installPreparation(use, new Uint8Array(await response.arrayBuffer()));
}

function instance(use: string) {
  if (!compiled.has(use) && typeof Bun !== "undefined") {
    const file = new URL("../web/generated/wasm/prepare/" + pin(use).file, import.meta.url);
    installPreparation(use, new Uint8Array(require("node:fs").readFileSync(file)));
  }
  const module = compiled.get(use);
  if (!module) throw Error("Load the preparation module first for " + use);
  return new WebAssembly.Instance(module).exports as unknown as Exports;
}
function output(x: Exports, n: number) {
  return utf8.decode(new Uint8Array(x.memory.buffer, x.output_ptr(), n));
}
export function describePreparation(use: string): Definition {
  const x = instance(use);
  const description = JSON.parse(output(x, x.describe()));
  if (description.abi !== index.abi || description.cardUse !== use)
    throw Error("Incompatible preparation module");
  return description;
}

// The envelope, including any link or signing material, stays with the caller.
export function prepareBundle<R = string>(
  use: string,
  operation: string,
  text: string,
  parameters: object = {}
) {
  const bundle = parseLex(text);
  if (bundle.k !== "obj") throw Error("Expected a Bundle");
  const bytes = new TextEncoder().encode(
    '{"operation":' +
      JSON.stringify(operation) +
      ',"parameters":' +
      JSON.stringify(parameters) +
      ',"bundle":' +
      text +
      "}"
  );
  const x = instance(use);
  const start = x.input(bytes.length);
  if (!start) throw Error("Preparation input exceeds the 16 MiB limit");
  new Uint8Array(x.memory.buffer, start, bytes.length).set(bytes);
  const raw = output(x, x.apply());
  const result = JSON.parse(raw);
  if (result.error) throw Error(result.error);
  const doc = parseLex(raw);
  const node = doc.k === "obj" && doc.v.get("bundle");
  if (!node || node.k !== "obj" || result.bundle.resourceType !== "Bundle")
    throw Error("Invalid preparation result");
  return {
    text: result.changed ? writeLex(node) : text,
    changed: result.changed as boolean,
    receipt: result.receipt as R,
    warnings: result.warnings as string[],
  };
}

export function portableStep(use: string, operation: string, parameters = {}, id = operation): ThinningStep {
  const applyText = (text: string) => prepareBundle(use, operation, text, parameters);
  return {
    id,
    applyText,
    apply(bundle) {
      const result = applyText(JSON.stringify(bundle));
      return { bundle: JSON.parse(result.text), receipt: result.receipt };
    },
  };
}

// Compatibility with object-based research tools. Issuance uses exact JSON above.
export function budgetSteps<M>(use: string): readonly BudgetStep<M>[] {
  return describePreparation(use)
    .operations.filter((op) => !op.parameters)
    .map((op) => ({
      ...op,
      apply(model: M) {
        const bundle = (model as { bundle?: unknown }).bundle;
        if (!bundle) return { model, changed: false, receipt: "No Bundle" };
        const r = prepareBundle(use, op.id, JSON.stringify(bundle));
        return {
          model: r.changed ? { ...model, bundle: JSON.parse(r.text) } : model,
          changed: r.changed,
          receipt: r.receipt || "No changes",
        };
      },
    }));
}
