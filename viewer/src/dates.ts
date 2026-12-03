/** Calendar-date helpers. Dates are "YYYY-MM-DD" strings, computed in UTC so no time zone shifts a day. */
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const t = (s: string) => Date.parse(s + "T00:00:00Z");
export const dayDiff = (a: string, b: string) => Math.round((t(b) - t(a)) / 86400000);
export function addDays(s: string, n: number): string {
  const d = new Date(t(s));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const weekday = (s: string) => new Date(t(s)).getUTCDay();
/** "Mar 18" */
export const fmtShort = (s: string) => `${MONTHS[+s.slice(5, 7) - 1]} ${+s.slice(8, 10)}`;
/** "Mar 18, 2026" */
export const fmtDate = (s: string) => `${fmtShort(s)}, ${s.slice(0, 4)}`;
/** "Mar 18 – Apr 2, 2026" or across years "Dec 1, 2025 – Nov 30, 2026" */
export function fmtRange(a: string, b: string): string {
  if (a === b) return fmtDate(a);
  if (a.slice(0, 4) === b.slice(0, 4)) return `${fmtShort(a)} – ${fmtDate(b)}`;
  return `${fmtDate(a)} – ${fmtDate(b)}`;
}
export const median = (a: number[]): number | null => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
