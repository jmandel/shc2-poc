import { execFileSync } from "node:child_process";
import type { QrCode } from "../../src/qr.ts";

export function scan(qr: QrCode) {
  const scale = 6;
  const width = (qr.size + 8) * scale;
  const pixels = Buffer.alloc(width * width, 255);
  qr.modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let n = 0; n < scale; n++) {
        const offset = ((y + 4) * scale + n) * width + (x + 4) * scale;
        pixels.fill(0, offset, offset + scale);
      }
    }),
  );
  const input = Buffer.concat([Buffer.from(`P5\n${width} ${width}\n255\n`), pixels]);
  return execFileSync(
    "zbarimg",
    ["--nodbus", "-q", "--raw", "--set", "*.disable", "--set", "qrcode.enable", "-"],
    { input, encoding: "utf8" },
  ).trim();
}
