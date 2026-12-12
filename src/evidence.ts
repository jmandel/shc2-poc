// Scheduled full-issuer evidence. No transport, key discovery, or scan-triggered updates.
// See spec/evidence.md. A delta is only a transfer encoding of a signed snapshot.
import { ML_DSA_65_SIG_BYTES, verifyMlDsa65 } from "../verify/verifier.ts";
import type { HashBucketPayload } from "./auth.ts";
import { computeSaltedCardHash } from "./auth.ts";
import { parseEnvelope, validateWireIss } from "./card.ts";
import { asBufferSource, concatBytes, hex, hexToBytes } from "./encoding.ts";
import { sha256 } from "./host.ts";

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const FULL = "SHC2FUL1",
  DIFF = "SHC2DIF1";
const SIG = ML_DSA_65_SIG_BYTES;
const LIMIT = 64 * 1024 * 1024;

function requireValid(ok: boolean, reason: string): asserts ok {
  if (!ok) throw new Error("Evidence: " + reason);
}
function time(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}
function compare(a: Uint8Array, i: number, b: Uint8Array, j: number) {
  for (let k = 0; k < 32; k++) {
    const d = a[i + k]! - b[j + k]!;
    if (d) return d;
  }
  return 0;
}
function ordered(a: Uint8Array) {
  for (let i = 32; i < a.length; i += 32)
    requireValid(compare(a, i - 32, a, i) < 0, "duplicate or unsorted digest");
}
function contains(a: Uint8Array, digest: Uint8Array) {
  let lo = 0,
    hi = a.length / 32;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const d = compare(a, mid * 32, digest, 0);
    if (!d) return true;
    if (d < 0) lo = mid + 1;
    else hi = mid;
  }
  return false;
}

// Sorted symmetric difference is its own inverse. Never allocate from a wire count.
function toggle(a: Uint8Array, b: Uint8Array) {
  const out = new Uint8Array(a.length + b.length);
  let i = 0,
    j = 0,
    at = 0;
  while (i < a.length || j < b.length) {
    const d = i === a.length ? 1 : j === b.length ? -1 : compare(a, i, b, j);
    if (d < 0) out.set(a.subarray(i, i + 32), at);
    if (d > 0) out.set(b.subarray(j, j + 32), at);
    if (d !== 0) at += 32;
    if (d <= 0) i += 32;
    if (d >= 0) j += 32;
  }
  return out.subarray(0, at);
}

type Fields = { iss: string; iat: number; exp: number; active: Uint8Array; revoked: Uint8Array };
function encode(f: Fields, base?: Uint8Array) {
  const name = enc.encode(validateWireIss(f.iss));
  requireValid(name.length <= 255 && dec.decode(name) === f.iss, "issuer");
  requireValid(time(f.iat) && time(f.exp) && f.exp > f.iat, "timestamps");
  const header = new Uint8Array(33 + name.length);
  header.set(enc.encode(base ? DIFF : FULL));
  header[8] = name.length;
  header.set(name, 9);
  const view = new DataView(header.buffer, 9 + name.length);
  view.setBigUint64(0, BigInt(f.iat));
  view.setBigUint64(8, BigInt(f.exp));
  view.setUint32(16, f.active.length / 32);
  view.setUint32(20, f.revoked.length / 32);
  requireValid(
    header.length + (base?.length ?? 0) + f.active.length + f.revoked.length + SIG <= LIMIT,
    "size"
  );
  return concatBytes(header, base ?? new Uint8Array(), f.active, f.revoked);
}

function parse(bytes: Uint8Array) {
  requireValid(bytes.length <= LIMIT && bytes.length >= 34 + SIG, "size");
  const magic = dec.decode(bytes.subarray(0, 8));
  requireValid(magic === FULL || magic === DIFF, "format");
  const start = 9 + bytes[8]!;
  const at = start + 24;
  const first = at + (magic === DIFF ? 32 : 0);
  requireValid(first + SIG <= bytes.length, "truncated");
  const iss = validateWireIss(dec.decode(bytes.subarray(9, start)));
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, 24);
  const iat = Number(view.getBigUint64(0)),
    exp = Number(view.getBigUint64(8));
  requireValid(time(iat) && time(exp) && exp > iat, "timestamps");
  const split = first + view.getUint32(16) * 32;
  requireValid(split + view.getUint32(20) * 32 + SIG === bytes.length, "counts");
  const active = bytes.subarray(first, split),
    revoked = bytes.subarray(split, -SIG);
  ordered(active);
  ordered(revoked);
  return { iss, iat, exp, active, revoked, base: bytes.subarray(at, first), signature: bytes.subarray(-SIG) };
}

function digestSet(values: string[]) {
  const bytes = new Uint8Array(values.length * 32);
  [...values].sort().forEach((s, i) => {
    requireValid(typeof s === "string" && /^[0-9a-f]{64}$/.test(s), "digest");
    bytes.set(hexToBytes(s), i * 32);
  });
  ordered(bytes);
  return bytes;
}

// Bound the message passed to the pinned WASM verifier even for large lists.
async function signatureInput(body: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-512", asBufferSource(body));
  return concatBytes(enc.encode("shc2-evidence-v1\0"), new Uint8Array(hash));
}

export async function signSnapshot(list: HashBucketPayload & { exp: number }, key: CryptoKey) {
  requireValid(list.prefix === "" && key.algorithm.name === "ML-DSA-65", "expected full list and ML-DSA-65");
  requireValid((list.hashes.length + (list.revoked?.length ?? 0)) * 32 <= LIMIT, "size");
  const body = encode({
    iss: list.iss,
    iat: list.iat,
    exp: list.exp,
    active: digestSet(list.hashes),
    revoked: digestSet(list.revoked ?? []),
  });
  const sig = await crypto.subtle.sign("ML-DSA-65", key, asBufferSource(await signatureInput(body)));
  return concatBytes(body, new Uint8Array(sig));
}

function difference(a: Fields, b: Fields) {
  requireValid(a.iss === b.iss && a.iat < b.iat, "wrong issuer or rollback");
  return { ...b, active: toggle(a.active, b.active), revoked: toggle(a.revoked, b.revoked) };
}

// Mirrors can derive this without an issuer key.
export async function snapshotDelta(before: Uint8Array, after: Uint8Array) {
  const a = parse(before),
    b = parse(after);
  requireValid(!a.base.length && !b.base.length, "expected full snapshots");
  const diff = difference(a, b);
  return concatBytes(encode(diff, await sha256(before.subarray(0, -SIG))), b.signature);
}

export type EvidencePolicy = {
  iss: string;
  publicKey: Uint8Array;
  maxAgeSeconds: number;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  // Persist this high-water mark with the last accepted snapshot across restarts.
  checkpoint?: { iat: number; digest: string };
};

export async function installEvidence(
  input: Uint8Array,
  policy: EvidencePolicy,
  now = Math.floor(Date.now() / 1000),
  previous?: Uint8Array
) {
  requireValid(input.length <= LIMIT, "size");
  let bytes: Uint8Array = new Uint8Array(input);
  let f = parse(bytes);
  const { iss, maxAgeSeconds, checkpoint } = policy;
  requireValid(f.iss === iss && time(maxAgeSeconds), "issuer or age policy");
  const { iat, exp } = f;
  const fresh = (t: number) => time(t) && t >= iat && t < exp && t - iat <= maxAgeSeconds;
  requireValid(fresh(now), "expired, stale or future snapshot");
  if (f.base.length) {
    requireValid(!!previous && previous.length <= LIMIT && !!checkpoint, "missing base or checkpoint");
    const base = new Uint8Array(previous);
    const a = parse(base);
    requireValid(
      !a.base.length &&
        checkpoint.iat === a.iat &&
        checkpoint.digest === hex(f.base) &&
        hex(await sha256(base.subarray(0, -SIG))) === checkpoint.digest,
      "wrong base"
    );
    bytes = concatBytes(encode(difference(a, f)), f.signature);
    f = parse(bytes);
  }
  const body = bytes.subarray(0, -SIG);
  const digest = hex(await sha256(body));
  if (checkpoint)
    requireValid(
      iat > checkpoint.iat || (iat === checkpoint.iat && digest === checkpoint.digest),
      "rollback or conflicting snapshot"
    );
  requireValid(
    await verifyMlDsa65(policy.publicKey, await signatureInput(body), f.signature, policy.wasmBytes, {
      forceWasm: policy.forceWasm,
    }),
    "invalid signature"
  );
  return {
    checkpoint: { iat, digest },
    exp,
    exportSnapshot: () => new Uint8Array(bytes),
    async check(card: Uint8Array, at = Math.floor(Date.now() / 1000)) {
      const { auth, inner } = parseEnvelope(new Uint8Array(card));
      requireValid(auth.kind === "hash-bucket" && auth.iss === iss, "wrong card or issuer");
      const hash = await computeSaltedCardHash(auth.salt, inner.rawBody);
      const status = !fresh(at)
        ? "stale"
        : contains(f.revoked, hash)
        ? "revoked"
        : contains(f.active, hash)
        ? "ok"
        : "not-listed";
      return { iss, iat, exp, valid: status === "ok", status } as const;
    },
  };
}
