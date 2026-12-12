/**
 * Small pieces shared by the Pack inspector's piece views: number and size formatting, a pager, a
 * proportion bar, compact rendering of decoded values, and a JSON-safe copy of a decoded object.
 */
import type { ReactNode } from "react";

export const num = new Intl.NumberFormat("en-US");

export function fmtBytes(n: number): string {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  if (n >= 1_024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${num.format(n)} B`;
}

export const pct = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;

/** A decoded object with byte strings replaced by a note of their length, for the raw JSON view. */
export function jsonSafe(v: unknown): unknown {
  if (v instanceof Uint8Array) return `<${num.format(v.length)} bytes>`;
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  return v;
}

/** One compact line for any decoded value: strings as-is, everything else as JSON. */
export function compact(v: unknown, max = 160): string {
  const s = typeof v === "string" ? v : JSON.stringify(jsonSafe(v));
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** A section of a piece view: heading, a sentence on what it is, then its rows. */
export function PieceSection({
  title,
  count,
  note,
  children,
}: {
  title: string;
  count?: number;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="pv-section">
      <h3>
        {title}
        {count != null && <span className="pi-muted"> · {num.format(count)}</span>}
      </h3>
      {note && <p className="pv-note">{note}</p>}
      {children}
    </section>
  );
}

/** A horizontal bar for a share between 0 and 1 (one colour; the number beside it carries the value). */
export function ShareBar({ value, label }: { value: number; label?: string }) {
  const w = Math.max(0, Math.min(1, value));
  return (
    <span className="pv-share" title={label ?? pct(w, 1)}>
      <span className="pv-share-track" aria-hidden="true">
        <span className="pv-share-fill" style={{ width: pct(w, 2) }} />
      </span>
      <span className="pv-share-num">{label ?? pct(w)}</span>
    </span>
  );
}

/** "1–50 of 395,171" with previous and next. */
export function Pager({
  offset,
  limit,
  total,
  onChange,
}: {
  offset: number;
  limit: number;
  total: number;
  onChange: (offset: number) => void;
}) {
  if (total <= limit) return null;
  const end = Math.min(total, offset + limit);
  return (
    <div className="pv-pager">
      <button type="button" className="small" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
        ← Previous
      </button>
      <span className="pi-muted">
        {num.format(offset + 1)}–{num.format(end)} of {num.format(total)}
      </span>
      <button type="button" className="small" disabled={end >= total} onClick={() => onChange(offset + limit)}>
        Next →
      </button>
    </div>
  );
}

/** A filter box for long lists. */
export function FilterBox({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <input
      type="search"
      className="pv-filter"
      value={value}
      placeholder={placeholder}
      aria-label={label}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
