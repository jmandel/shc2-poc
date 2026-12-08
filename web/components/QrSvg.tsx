import type { QrCode } from "../../src/qr.ts";

/** Pure declarative React SVG renderer for an encoded QR code (zero innerHTML / string concat). */
export function QrSvg({
  qr,
  border = 4,
  className,
  ariaHidden = true,
}: {
  qr: QrCode;
  border?: number;
  className?: string;
  ariaHidden?: boolean;
}) {
  const n = qr.size;
  const parts: string[] = [];
  for (let y = 0; y < n; y++) {
    const row = qr.modules[y]!;
    let x = 0;
    while (x < n) {
      if (!row[x]) {
        x++;
        continue;
      }
      const x0 = x;
      while (x < n && row[x]) x++;
      parts.push(`M${x0 + border},${y + border}h${x - x0}v1h${x0 - x}z`);
    }
  }
  const s = n + 2 * border;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${s} ${s}`}
      shapeRendering="crispEdges"
      className={className}
      aria-hidden={ariaHidden || undefined}
    >
      <rect width="100%" height="100%" fill="#fff" />
      <path d={parts.join("")} fill="#000" />
    </svg>
  );
}
