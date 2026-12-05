// Isolated Web Worker host for CODEC-ABI v0.2 with hard timeout termination.
//
// In environments supporting Web Workers + Blob URLs (browsers and Bun), executes
// the WASM codec inside a dedicated Worker so a runaway/infinite-loop module can
// be forcibly terminated after `timeoutMs` (default: LIMITS.timeoutMs = 2000 ms).
// Falls back cleanly to direct `runCodec` when Worker/Blob is unavailable.

import { auditWasm } from "./wasm-audit.ts";
import {
  CodecError,
  hasStartSection,
  INFO_MAX_BYTES,
  LIMITS,
  parseDecodedOutput,
  runCodec,
  STATUS,
  type CodecInfo,
  type CodecRun,
  type RunCodecOptions,
  type Status,
} from "./host.ts";

export interface IsolatedCodecOptions extends RunCodecOptions {
  /** Hard execution time budget in milliseconds (default: LIMITS.timeoutMs = 2000). */
  timeoutMs?: number;
}

const WORKER_SCRIPT = `
const STATUS = ${JSON.stringify(STATUS)};
const MAX_MEM = ${LIMITS.memoryBytes};
const MAX_OUT = ${LIMITS.outputBytes};
const MAX_INFO = ${INFO_MAX_BYTES};

self.onmessage = async (ev) => {
  try {
    const { wasm, input, readInfo } = ev.data;
    const mod = await WebAssembly.compile(wasm);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length) {
      self.postMessage({ ok: false, status: "HOST", message: "codec declares imports" });
      return;
    }
    const { exports } = await WebAssembly.instantiate(mod, {});
    const memory = exports.memory;
    const alloc = exports.shc_alloc;
    const decode = exports.shc_decode;
    if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== "function" || typeof decode !== "function") {
      self.postMessage({ ok: false, status: "HOST", message: "codec does not export memory, shc_alloc and shc_decode" });
      return;
    }
    const started = performance.now();
    const ptr = alloc(input.length) >>> 0;
    if (ptr === 0) {
      self.postMessage({ ok: false, status: "LIMIT", message: "codec could not allocate space for the input" });
      return;
    }
    if (ptr + input.length > memory.buffer.byteLength) {
      self.postMessage({ ok: false, status: "HOST", message: "codec returned a bad allocation" });
      return;
    }
    new Uint8Array(memory.buffer, ptr, input.length).set(input);
    const record = decode(ptr, input.length) >>> 0;
    const milliseconds = performance.now() - started;

    const memoryBytes = memory.buffer.byteLength;
    if (memoryBytes > MAX_MEM) {
      self.postMessage({ ok: false, status: "HOST", message: "codec exceeded the memory limit" });
      return;
    }
    if (record + 12 > memoryBytes) {
      self.postMessage({ ok: false, status: "HOST", message: "codec returned a bad result record" });
      return;
    }
    const view = new DataView(memory.buffer);
    const status = view.getInt32(record, true);
    const outPtr = view.getUint32(record + 4, true);
    const outLen = view.getUint32(record + 8, true);
    if (outLen > MAX_OUT || outPtr + outLen > memoryBytes) {
      self.postMessage({ ok: false, status: "HOST", message: "codec returned a bad output range" });
      return;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(memory.buffer, outPtr, outLen));
    if (status !== 0) {
      const st = STATUS[status] && status > 0 ? STATUS[status] : "HOST";
      self.postMessage({ ok: false, status: st, message: text });
      return;
    }

    let infoText = null;
    if (readInfo && typeof exports.shc_info === "function") {
      const inst2 = await WebAssembly.instantiate(mod, {});
      const mem2 = inst2.exports.memory;
      const infoFn = inst2.exports.shc_info;
      const rec2 = infoFn() >>> 0;
      const mb2 = mem2.buffer.byteLength;
      if (mb2 > MAX_MEM || rec2 + 12 > mb2) {
        self.postMessage({ ok: false, status: "HOST", message: "shc_info returned a bad result record" });
        return;
      }
      const v2 = new DataView(mem2.buffer);
      const st2 = v2.getInt32(rec2, true);
      const p2 = v2.getUint32(rec2 + 4, true);
      const l2 = v2.getUint32(rec2 + 8, true);
      if (st2 !== 0 || l2 > MAX_INFO || p2 + l2 > mb2) {
        self.postMessage({ ok: false, status: "HOST", message: "shc_info returned a bad or oversized output range" });
        return;
      }
      infoText = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(mem2.buffer, p2, l2));
    }

    self.postMessage({ ok: true, text, outputBytes: outLen, memoryBytes, milliseconds, infoText });
  } catch (err) {
    self.postMessage({ ok: false, status: "MALFORMED", message: err && err.message ? String(err.message) : "codec trapped" });
  }
};
`;

function canUseBlobWorker(): boolean {
  return (
    typeof Worker !== "undefined" &&
    typeof Blob !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  );
}

/**
 * Runs a codec inside an isolated Worker with a hard wall-clock timeout.
 * Falls back to direct `runCodec` when Worker/Blob APIs are unavailable.
 */
export async function runCodecIsolated(
  wasm: Uint8Array,
  input: Uint8Array,
  opts?: IsolatedCodecOptions,
): Promise<CodecRun> {
  const timeoutMs = opts?.timeoutMs ?? LIMITS.timeoutMs;
  const refuse = (message: string): never => { throw new CodecError("HOST", message); };

  // Pre-validate synchronously on host before spawning a worker.
  if (wasm.length > LIMITS.moduleBytes) refuse("codec module is too large");
  if (input.length > LIMITS.inputBytes) refuse("input is larger than any QR code holds");
  if (!opts?.skipAudit) {
    let audit;
    try {
      audit = auditWasm(wasm, { mode: "codec", maxModuleBytes: LIMITS.moduleBytes });
    } catch (e) {
      refuse(`codec module is malformed: ${(e as Error).message}`);
    }
    if (audit.violations.length > 0) {
      refuse(`codec failed static audit: ${audit.violations[0]}`);
    }
  }
  if (hasStartSection(wasm)) refuse("codec has a start function");

  if (!canUseBlobWorker()) {
    return runCodec(wasm, input, opts);
  }

  const blobUrl = URL.createObjectURL(new Blob([WORKER_SCRIPT], { type: "text/javascript" }));
  const worker = new Worker(blobUrl, { type: "module" });

  return new Promise<CodecRun>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { worker.terminate(); } catch { /* ignore */ }
      try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new CodecError("LIMIT", `codec exceeded time budget (${timeoutMs} ms)`));
    }, timeoutMs);

    worker.onmessage = (ev: MessageEvent) => {
      cleanup();
      const data = ev.data as
        | { ok: true; text: string; outputBytes: number; memoryBytes: number; milliseconds: number; infoText: string | null }
        | { ok: false; status: Exclude<Status, "OK"> | "HOST"; message: string };
      if (!data || !data.ok) {
        reject(new CodecError(data?.status ?? "HOST", data?.message ?? "codec worker failed"));
        return;
      }
      try {
        const { bundle, shlink } = parseDecodedOutput(data.text);
        let info: CodecInfo | null | undefined;
        if (data.infoText !== null) {
          const parsedInfo = JSON.parse(data.infoText);
          if (
            !parsedInfo || typeof parsedInfo !== "object" ||
            typeof parsedInfo.abi !== "string" || typeof parsedInfo.name !== "string" ||
            typeof parsedInfo.version !== "string" || typeof parsedInfo.fhirVersion !== "string"
          ) {
            throw new CodecError("HOST", "shc_info missing required fields");
          }
          info = parsedInfo as CodecInfo;
        }
        const result: CodecRun = {
          bundle,
          shlink,
          text: data.text,
          outputBytes: data.outputBytes,
          memoryBytes: data.memoryBytes,
          milliseconds: data.milliseconds,
        };
        if (info !== undefined) result.info = info;
        resolve(result);
      } catch (e) {
        reject(e instanceof CodecError ? e : new CodecError("HOST", (e as Error).message));
      }
    };

    worker.onerror = (ev: ErrorEvent) => {
      cleanup();
      reject(new CodecError("MALFORMED", ev.message || "codec worker error"));
    };

    worker.postMessage({
      wasm: wasm.slice(),
      input: input.slice(),
      readInfo: opts?.readInfo !== false,
    });
  });
}
