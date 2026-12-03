// Anchored mode: verifying a card that carries no signature.
//
// The issuer keeps a list of the SHA-256 hash of every card it has issued, and publishes it as
// static files, split into buckets by the first byte of the hash. Each bucket file is a JWS signed
// with a post-quantum algorithm; its size does not matter, because it is fetched, not scanned.
// A verifier hashes the scanned bytes, fetches (or has cached) the one bucket that hash falls in,
// checks the bucket's signature, and looks for the hash.
//
// What this rests on: SHA-256 second-preimage resistance, and the signature on the bucket. Both are
// outside the set NIST is retiring. What it costs in the QR: a 16-byte salt, so that the public list
// reveals nothing about cards whose content could be guessed. What it costs the issuer: issuance
// becomes stateful. What it costs in privacy: the bucket request tells the issuer's host that some
// card in that 1/256 slice was checked, unless the verifier has synced all buckets ahead of time.
// Revoking a card is deleting its hash.

import * as shc from "../../specs/smart-health-cards-and-links/reference-implementation/src/index.ts";

export const cardHash = async (card: Uint8Array) => shc.b64u(await shc.sha256(card));
export const bucketOf = (hashB64u: string) => shc.b64uDecode(hashB64u)[0]!.toString(16).padStart(2, "0");
export const bucketUrl = (iss: string, bucket: string) => `${iss}/.well-known/shc-issued/${bucket}.jws`;

export async function signBucket(iss: string, bucket: string, hashes: string[], key: shc.Jwk, issuedAt: number, lifetimeSeconds = 86400): Promise<string> {
  const payload = { iss, bucket, iat: issuedAt, exp: issuedAt + lifetimeSeconds, hashes: [...hashes].sort() };
  return shc.signCompact({ alg: shc.algOfKey(key), kid: key.kid!, typ: "shc-issued+jwt" }, shc.utf8(JSON.stringify(payload)), key);
}

export interface AnchorCheck { ok: boolean; detail: string }

export async function checkAnchored(card: Uint8Array, iss: string, fetchBucket: (url: string) => Promise<string>, keys: shc.Jwk[], now: Date): Promise<AnchorCheck> {
  const hash = await cardHash(card);
  const bucket = bucketOf(hash);
  let jws: shc.ParsedJws;
  try { jws = shc.parseCompact(await fetchBucket(bucketUrl(iss, bucket))); } catch (e) { return { ok: false, detail: `issuance list unavailable: ${(e as Error).message}` }; }
  const key = keys.find((k) => k.kid === jws.header.kid);
  if (jws.header.typ !== "shc-issued+jwt" || !key || shc.algOfKey(key) !== jws.header.alg || !shc.ALGS[shc.algOfKey(key)].postQuantum) return { ok: false, detail: "issuance list is not signed by a post-quantum key of this issuer" };
  if (!(await shc.verifyBytes(key, jws.signature, jws.signingInput))) return { ok: false, detail: "issuance list signature does not verify" };
  const list = JSON.parse(shc.fromUtf8(jws.payloadBytes));
  const seconds = now.getTime() / 1000;
  if (list.iss !== iss || list.bucket !== bucket || !(list.iat <= seconds && seconds < list.exp)) return { ok: false, detail: "issuance list is for another issuer or bucket, or is stale" };
  return list.hashes.includes(hash) ? { ok: true, detail: `card hash is in the issuer's list (bucket ${bucket}, ${list.hashes.length} hashes, signed with ${jws.header.alg})` } : { ok: false, detail: "card hash is not in the issuer's list" };
}
