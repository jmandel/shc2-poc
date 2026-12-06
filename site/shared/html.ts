// Canonical HTML escaping utility shared across site pages, Viewer, and Composer.

const ESC_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes `&`, `<`, `>`, `"`, and `'` (`&#39;`) for safe HTML text and attribute interpolation. */
export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ESC_MAP[c]!);
}
