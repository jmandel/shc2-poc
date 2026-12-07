// "Open the FHIR Bundle (JSON)" and "Download", shared by the viewer, the lab and the explainer.
//
// The page keeps the exact minified Bundle text it rendered (for a card, the codec's own output).
// Open shows it pretty-printed in a new tab (a small HTML page with a viewport, holding the JSON in a
// <pre>) through a Blob URL, so nothing goes to a server; if the
// browser blocks the new tab, the same text appears in an expandable box on the page. Download
// saves the minified text unchanged.
//
//   fhirJsonActions(id, entries, bytes)   markup, placed where the page states the Bundle's size
//   bindFhirJson(root, id, text, file)    wire it up once the text is known; call again to replace

const num = new Intl.NumberFormat("en-US");

export function fhirJsonActions(id: string, entries: number, bytes: number): string {
  return `<div class="fhirjson" id="${id}" data-fhirjson>
<button type="button" class="small" data-fhir-open aria-label="Open the FHIR Bundle (JSON)">FHIR JSON</button>
<a class="button small" data-fhir-download href="#" download aria-label="Download FHIR Bundle JSON">Download</a>
<span class="size">${num.format(entries)} entries · ${num.format(bytes)} B JSON</span>
</div>`;
}

interface Bound { text: () => string; file: string; url?: string; pretty?: string }
const bound = new WeakMap<HTMLElement, Bound>();

function pretty(b: Bound): string {
  b.pretty ??= JSON.stringify(JSON.parse(b.text()), null, 2);
  return b.pretty;
}

/** `text` may be a function so that a large Bundle is only produced when someone asks for it. */
export function bindFhirJson(scope: ParentNode, id: string, text: string | (() => string), file: string): void {
  const el = scope.querySelector<HTMLElement>(`#${id}`);
  if (!el) return;
  const old = bound.get(el);
  if (old?.url) URL.revokeObjectURL(old.url);
  const b: Bound = { text: typeof text === "string" ? () => text : text, file };
  bound.set(el, b);
  const dl = el.querySelector<HTMLAnchorElement>("[data-fhir-download]")!;
  dl.setAttribute("download", file);
  if (el.dataset.wired) return;
  el.dataset.wired = "1";
  dl.addEventListener("click", () => {
    const cur = bound.get(el)!;
    cur.url ??= URL.createObjectURL(new Blob([cur.text()], { type: "application/fhir+json" }));
    dl.href = cur.url;
  });
  el.querySelector("[data-fhir-open]")!.addEventListener("click", () => {
    const cur = bound.get(el)!;
    const text = pretty(cur);
    // The tab is a small HTML page around the pretty-printed JSON, so a phone shows it at a readable
    // size and wraps long lines; it links the raw JSON as well. Neither has any script.
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const page = URL.createObjectURL(new Blob([jsonPage(text, cur.file, url)], { type: "text/html" }));
    const win = window.open(page, "_blank");
    el.dataset.opened = url;
    el.dataset.openedPage = page;
    setTimeout(() => { URL.revokeObjectURL(url); URL.revokeObjectURL(page); }, 5 * 60_000);
    if (!win) showInPage(el, cur);
  });
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** The page the new tab shows: the JSON in a <pre>, with a viewport so phones do not shrink it. */
function jsonPage(text: string, file: string, rawUrl: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escHtml(file)}</title>
<style>body{margin:0;padding:12px;font:14px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#1d2733;background:#fff}p{font-family:system-ui,sans-serif;margin:0 0 10px}pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}</style></head>
<body><p>The FHIR Bundle, pretty-printed. <a href="${escHtml(rawUrl)}">The same JSON as a file</a>.</p><pre id="json">${escHtml(text)}</pre></body></html>`;
}

function showInPage(el: HTMLElement, b: Bound): void {
  let view = el.nextElementSibling as HTMLElement | null;
  if (!view?.classList.contains("fhirjson-view")) {
    view = document.createElement("details");
    view.className = "fhirjson-view";
    view.innerHTML = `<summary>The FHIR Bundle, pretty-printed (this browser blocked the new tab)</summary><pre tabindex="0"></pre>`;
    el.after(view);
  }
  view.querySelector("pre")!.textContent = pretty(b);
  (view as HTMLDetailsElement).open = true;
  view.scrollIntoView({ block: "nearest" });
}
