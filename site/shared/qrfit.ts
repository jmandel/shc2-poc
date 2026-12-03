// Where a card falls against the QR size lines. No DOM; tested in qrfit.test.ts.

import { qrDataCapacityBits, qrSegmentsBitLength, type QrCode, type QrSegment } from "../../src/qr.ts";
import { bytesToDigits, SCHEME, toQr, toViewerQr, VIEWER } from "../../src/transport.ts";

/**
 * Marked QR versions, all at error correction level L.
 *   22: what SMART Health Cards 1.x uses as its practical ceiling.
 *   25, 30: working "comfortable" and "stretch" lines for scanning from a phone screen. A separate
 *           experiment is measuring what is really scannable; change these two when it reports.
 *   40: the largest QR code there is.
 */
export const QR_LINES = [
  { version: 22, label: "SMART Health Cards 1.x" },
  { version: 25, label: "comfortable from a phone screen (working line)" },
  { version: 30, label: "stretch from a phone screen (working line)" },
  { version: 40, label: "largest QR code" },
] as const;

export type QrForm = "viewer" | "bare";
export const prefixFor = (form: QrForm) => (form === "viewer" ? VIEWER + SCHEME : SCHEME);

/** The QR symbol for card bytes in the given form, or null when no QR code holds them. */
export function qrFor(bytes: Uint8Array, form: QrForm): QrCode | null {
  try {
    return form === "viewer" ? toViewerQr(bytes, { ecLevel: "L", maxVersion: 40 }) : toQr(bytes, { ecLevel: "L", maxVersion: 40 });
  } catch (e) {
    if ((e as Error).message === "QR_TOO_LARGE") return null;
    throw e;
  }
}

/** Digits written for n bytes: 17 per 7-byte block, and a shorter tail (src/transport.ts). */
export const digitCount = (n: number) => bytesToDigits(new Uint8Array(n)).length;

function fits(n: number, version: number, form: QrForm): boolean {
  const segs: QrSegment[] = [{ mode: "byte", data: prefixFor(form) }, { mode: "numeric", data: "0".repeat(digitCount(n)) }];
  return qrSegmentsBitLength(segs, version) <= qrDataCapacityBits(version, "L");
}

/** The most bytes (codec reference included) a QR code of this version holds in this form, at level L. */
export function capacity(version: number, form: QrForm): number {
  let lo = 0, hi = 4096;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(mid, version, form)) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** The smallest version that holds n bytes in this form, or null. */
export function versionFor(n: number, form: QrForm): number | null {
  for (let v = 1; v <= 40; v++) if (fits(n, v, form)) return v;
  return null;
}

export const modulesFor = (version: number) => version * 4 + 17;
