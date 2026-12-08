import { useEffect, useMemo, useRef, useState } from "react";

const count = new Intl.NumberFormat("en-US");

const escHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function jsonTabDocument(prettyText: string, file: string, rawUrl: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escHtml(file)}</title>
<style>body{margin:0;padding:12px;font:14px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#1d2733;background:#fff}p{font-family:system-ui,sans-serif;margin:0 0 10px}pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}</style></head>
<body><p>The FHIR Bundle, pretty-printed. <a href="${escHtml(rawUrl)}">The same JSON as a file</a>.</p><pre id="json">${escHtml(prettyText)}</pre></body></html>`;
}

export function FhirJsonActions({
  id = "fhir-json",
  entries,
  bytes,
  text,
  downloadName,
}: {
  id?: string;
  entries: number;
  bytes: number;
  text: string;
  downloadName: string;
}) {
  const [downloadUrl, setDownloadUrl] = useState<string>("#");
  const [fallbackPretty, setFallbackPretty] = useState<string | null>(null);
  const [openedUrls, setOpenedUrls] = useState<{ raw?: string; page?: string }>({});
  const fallbackRef = useRef<HTMLDetailsElement>(null);

  const prettyText = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }, [text]);

  useEffect(() => {
    setFallbackPretty(null);
    return () => {
      if (downloadUrl.startsWith("blob:")) URL.revokeObjectURL(downloadUrl);
    };
  }, [text, downloadName]);

  const handleDownloadClick = () => {
    if (downloadUrl.startsWith("blob:")) URL.revokeObjectURL(downloadUrl);
    const url = URL.createObjectURL(new Blob([text], { type: "application/fhir+json" }));
    setDownloadUrl(url);
  };

  const handleOpen = () => {
    const rawUrl = URL.createObjectURL(new Blob([prettyText], { type: "application/json" }));
    const pageUrl = URL.createObjectURL(
      new Blob([jsonTabDocument(prettyText, downloadName, rawUrl)], { type: "text/html" }),
    );
    const win = window.open(pageUrl, "_blank");
    setOpenedUrls({ raw: rawUrl, page: pageUrl });
    setTimeout(() => {
      URL.revokeObjectURL(rawUrl);
      URL.revokeObjectURL(pageUrl);
    }, 5 * 60_000);
    if (!win) {
      setFallbackPretty(prettyText);
      requestAnimationFrame(() => fallbackRef.current?.scrollIntoView({ block: "nearest" }));
    }
  };

  return (
    <>
      <div
        className="fhirjson"
        id={id}
        data-fhirjson=""
        data-opened={openedUrls.raw}
        data-opened-page={openedUrls.page}
      >
        <button
          type="button"
          className="small"
          data-fhir-open=""
          aria-label="Open the FHIR Bundle (JSON)"
          onClick={handleOpen}
        >
          FHIR JSON
        </button>
        <a
          className="button small"
          data-fhir-download=""
          href={downloadUrl}
          download={downloadName}
          aria-label="Download FHIR Bundle JSON"
          onClick={handleDownloadClick}
        >
          Download
        </a>
        <span className="size">
          {count.format(entries)} entries · {count.format(bytes)} B JSON
        </span>
      </div>
      {fallbackPretty !== null && (
        <details className="fhirjson-view" open ref={fallbackRef}>
          <summary>The FHIR Bundle, pretty-printed (this browser blocked the new tab)</summary>
          <pre tabIndex={0}>{fallbackPretty}</pre>
        </details>
      )}
    </>
  );
}
