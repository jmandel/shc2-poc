import type { QrCode } from "../../src/qr.ts";

export const FILE_NAME = "cycle-record-qr.png";
const QUIET = 4;
const MIN_MODULE = 8;
const MIN_SIDE = 1200;

/** Pixels per module and the side of the code's square, quiet zone included. */
export function pngGeometry(qrSize: number): { px: number; side: number } {
  const n = qrSize + 2 * QUIET;
  const px = Math.max(MIN_MODULE, Math.ceil(MIN_SIDE / n));
  return { px, side: n * px };
}

/** A file name a phone or desktop accepts: no path, no control or reserved characters, ending in .png. */
export function safeFileName(name: string): string {
  let n = String(name)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/^[.\s-]+|[.\s]+$/g, "")
    .slice(0, 120);
  if (!n) n = FILE_NAME;
  return /\.png$/i.test(n) ? n : `${n}.png`;
}

/** The QR code on a canvas: modules as whole pixel squares, quiet zone, then the caption lines below. */
export function qrCanvas(qr: QrCode, caption: string[] = []): HTMLCanvasElement {
  const { px, side } = pngGeometry(qr.size);
  const font = Math.round(side / 30);
  const line = Math.round(font * 1.35);
  const captionH = caption.length ? caption.length * line + Math.round(font * 0.9) : 0;
  const c = document.createElement("canvas");
  c.width = side;
  c.height = side + captionH;
  const g = c.getContext("2d")!;
  g.imageSmoothingEnabled = false;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#000";
  qr.modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) g.fillRect((x + QUIET) * px, (y + QUIET) * px, px, px);
    }),
  );
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  caption.forEach((t, i) => {
    let size = font;
    do {
      g.font = `${i === 0 ? 600 : 400} ${size}px Inter, system-ui, sans-serif`;
    } while (g.measureText(t).width > side - 2 * QUIET * px && --size > 10);
    g.fillText(t, side / 2, side + line * (i + 1) - Math.round(font * 0.2));
  });
  return c;
}

export function qrPng(qr: QrCode, caption: string[] = [], fileName = FILE_NAME): Promise<File> {
  return new Promise((resolve, reject) =>
    qrCanvas(qr, caption).toBlob(
      (b) =>
        b
          ? resolve(new File([b], safeFileName(fileName), { type: "image/png" }))
          : reject(new Error("the picture could not be made")),
      "image/png",
    ),
  );
}
