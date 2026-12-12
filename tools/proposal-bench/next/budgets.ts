// Determine envelope lengths using the actual packers. The signature fields
// are fixed-width sizing fixtures. They are never presented as authenticated.
import { pack, packAuthInline, packAuthHashCheck, AUTH_ALG } from "../../../src/card.ts";
import { qrVersionForBytes, VIEWER, SCHEME } from "../../../src/transport.ts";
const inner = { codec: { id: 1 }, input: new Uint8Array(8) };
const size = pack(inner).length;
const iss = "issuer.example.org/x";
const issuer = { kind: "iss-kid", iss, kidPrefix: new Uint8Array(8) } as const;
const hint = { kind: "key-hint", hint: new Uint8Array(8) } as const;
const signed = (algId: number, n: number, keyRef: typeof issuer | typeof hint, bound = false) =>
  packAuthInline({
    inner,
    keyRef,
    algId,
    sig: new Uint8Array(n),
    bindsSha256: bound ? new Uint8Array(32) : undefined,
  }).length - size;
const overhead = {
  unsigned: 0,
  listed: packAuthHashCheck({ inner, iss, salt: new Uint8Array(16) }).length - size,
  ed25519Hint: signed(AUTH_ALG.ED25519, 64, hint),
  es256Issuer: signed(AUTH_ALG.ES256, 64, issuer),
  es384Issuer: signed(AUTH_ALG.ES384, 96, issuer),
  es256Bound: signed(AUTH_ALG.ES256, 64, issuer, true),
  mlDsa65Hint: signed(AUTH_ALG.ML_DSA_65, 3309, hint),
};
const bytes: Record<string, number> = {};
let n = 0;
for (let v = 1; v <= 40; v++) {
  while ((qrVersionForBytes(n + 1) ?? 41) <= v) n++;
  bytes[v] = n;
}
if (overhead.listed !== 40 || bytes[40] !== 2879) throw Error("Historical QR policy changed");
console.log(JSON.stringify({ prefix: VIEWER + SCHEME, iss, overhead, bytes }));
