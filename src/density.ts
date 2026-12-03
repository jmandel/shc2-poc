// Prints how many payload bytes each way of writing bytes into a QR code can carry.
import { encodeQr } from "./qr.ts";
import { qrDataCapacityBits } from "./qr.ts";
import { SCHEME, bigintDigits, bytesToDigits, shc1Digits } from "./transport.ts";

type Carrier = [string, (bytes: Uint8Array) => Parameters<typeof encodeQr>[0]];
const latin1 = (bytes: Uint8Array) => String.fromCharCode(...bytes); // qr.ts UTF-8 encodes, so only use bytes < 0x80 for the byte-mode probe
const carriers: Carrier[] = [
  ["Health Cards 1.x (base64url, 2 digits per character)", (b) => [{ mode: "byte", data: SCHEME }, { mode: "numeric", data: shc1Digits(b) }]],
  ["7 bytes to 17 digits (this exploration)", (b) => [{ mode: "byte", data: SCHEME }, { mode: "numeric", data: bytesToDigits(b) }]],
  ["one big decimal integer", (b) => [{ mode: "byte", data: SCHEME }, { mode: "numeric", data: bigintDigits(b) }]],
  ["raw bytes in byte mode", (b) => [{ mode: "byte", data: SCHEME + latin1(b) }]],
];

function capacity(make: Carrier[1], version: number, ecLevel: "L" | "M"): number | undefined {
  let lo = 0, hi = 3000;
  const fits = (n: number) => { try { encodeQr(make(new Uint8Array(n).fill(0x55)), { ecLevel, minVersion: version, maxVersion: version }); return true; } catch { return false; } };
  try { fits(1); } catch { return undefined; }
  if (!fits(1)) return undefined;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(mid)) lo = mid; else hi = mid - 1; }
  return lo;
}

/** base45 needs alphanumeric mode, which qr.ts does not implement; its capacity is computed from the bit budget. */
function base45Capacity(version: number, ecLevel: "L" | "M"): number {
  const tier = version < 10 ? 0 : version < 27 ? 1 : 2;
  const bits = qrDataCapacityBits(version, ecLevel) - (4 + [8, 16, 16][tier]! + 8 * SCHEME.length) - (4 + [9, 11, 13][tier]!);
  const chars = Math.floor(bits / 11) * 2 + (bits % 11 >= 6 ? 1 : 0);
  return Math.floor(chars / 3) * 2 + (chars % 3 === 2 ? 1 : 0);
}

const columns: [number, "L" | "M"][] = [[10, "L"], [15, "L"], [22, "L"], [22, "M"], [30, "L"], [40, "L"]];
console.log(["Carrier", ...columns.map(([v, e]) => `V${v}-${e}`)].join(" | "));
console.log(["base45 in alphanumeric mode (EU DCC; computed)", ...columns.map(([v, e]) => base45Capacity(v, e))].join(" | "));
for (const [name, make] of carriers) {
  const cells = columns.map(([v, e]) => { try { return String(capacity(make, v, e) ?? "n/a"); } catch { return "n/a"; } });
  console.log([name, ...cells].join(" | "));
}
