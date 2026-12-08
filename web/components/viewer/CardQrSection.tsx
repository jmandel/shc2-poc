import { useEffect, useRef } from "react";
import { bindFhirJson } from "../../../site/shared/fhir-json.ts";
import { bindShare, shareHtml } from "../../../site/shared/share.ts";
import type { QrCode } from "../../../src/qr.ts";
import { bytesToDigits, SCHEME, toLinkText } from "../../../src/transport.ts";
import { QrSvg } from "../QrSvg.tsx";

const count = new Intl.NumberFormat("en-US");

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
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const parent = wrapRef.current?.parentElement;
    if (parent) {
      bindFhirJson(parent, id, text, downloadName);
    }
  }, [id, text, downloadName]);

  return (
    <div className="fhirjson" id={id} data-fhirjson ref={wrapRef}>
      <button type="button" className="small" data-fhir-open aria-label="Open the FHIR Bundle (JSON)">
        FHIR JSON
      </button>
      <a
        className="button small"
        data-fhir-download
        href="#"
        download={downloadName}
        aria-label="Download FHIR Bundle JSON"
      >
        Download
      </a>
      <span className="size">
        {count.format(entries)} entries · {count.format(bytes)} B JSON
      </span>
    </div>
  );
}

export function CardQrSection({
  bytes,
  bundleBytes,
  opened,
  siteRootUrl,
  qr,
  shareCaption,
}: {
  bytes: Uint8Array;
  bundleBytes: number;
  opened: "" | "qr" | "link";
  siteRootUrl: string;
  qr: QrCode | null;
  shareCaption?: { caption: string; filename: string };
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const digits = bytesToDigits(bytes);
  const cardBytes = bytes.length;
  const text = siteRootUrl + "#" + SCHEME;
  const linkText = toLinkText(bytes, siteRootUrl + "#");
  const digitsLen = qr ? (text + digits).length : linkText.length;

  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    el.innerHTML = shareHtml("copy-link", linkText, digitsLen);
    void bindShare(
      el,
      "copy-link",
      qr,
      [shareCaption?.caption ?? "SMART Health Cards Lab Record", "Open with a phone camera"],
      shareCaption?.filename ?? "shc2-card-qr.png",
    );
  }, [linkText, digitsLen, qr, shareCaption?.caption, shareCaption?.filename]);

  const ratio = bundleBytes > 0 && cardBytes > 0 ? Math.round(bundleBytes / cardBytes) : null;
  const size =
    bundleBytes > 0
      ? `${count.format(cardBytes)} bytes as a card; ${count.format(bundleBytes)} bytes decoded JSON${ratio && ratio > 1 ? ` (${count.format(ratio)} times larger)` : ""}.`
      : `${count.format(cardBytes)} bytes as a card.`;

  if (!qr) {
    return (
      <section className="cardqr cardqr-card" id="card">
        <div className="cardqr-head">
          <h2>This record as a link</h2>
          <span className="tag mono">{count.format(cardBytes)} B · shareable link</span>
        </div>
        <p className="cardqr-summary">
          {size} This card is too large for a single QR code (for example, when carrying a full
          inline post-quantum signature), so share it as a direct link instead.
        </p>
        <div ref={panelRef} />
      </section>
    );
  }

  const zone =
    qr.version <= 22
      ? "fits comfortably within standard SMART Health Cards size and scans reliably on any phone"
      : qr.version <= 25
        ? "slightly denser than a classic card, and scans cleanly from a phone screen"
        : qr.version <= 30
          ? "high density; best scanned from a sharp screen or printed page"
          : qr.version <= 35
            ? "print-density range (best printed at 4–5″ on matte paper; too dense for most phone screens)"
            : "exceeds the recommended print target (Version 35-L); consider trimming the record or using a linked record instead";

  return (
    <section className="cardqr cardqr-card" id="card">
      <div className="cardqr-head">
        <h2>This record as a QR code</h2>
        <span className="tag mono">
          Version {qr.version}-L · {count.format(cardBytes)} B
        </span>
      </div>
      <div className="cardqr-grid">
        <div className="cardqr-stage">
          <div
            className="qr"
            role="img"
            aria-label={`QR code, Version ${qr.version}: a link to this site followed by this record as ${count.format(digits.length)} digits`}
          >
            <QrSvg qr={qr} border={4} />
          </div>
          <p className="cardqr-caption">
            Version {qr.version}-L · {qr.size}×{qr.size} modules · {count.format(digits.length)}{" "}
            digits
          </p>
        </div>
        <div className="cardqr-panel" ref={panelRef} />
      </div>
      <div className="cardqr-foot">
        <p className="cardqr-summary">{size}</p>
        <details className="cardqr-details">
          <summary>QR Version {qr.version}-L details &amp; offline scanning</summary>
          <p className="note">
            QR Version {qr.version}-L ({qr.size}×{qr.size} modules, error correction L): {zone}.
            Scanning opens this page with {count.format(digits.length)} digits after &quot;#&quot;,
            so the record decodes entirely on your device and never touches a server.
          </p>
          {opened === "qr" ? (
            <p>This page was opened by scanning this QR code.</p>
          ) : opened === "link" ? (
            <p>
              This page was opened from a shareable link; this QR code holds the exact same card.
            </p>
          ) : (
            <p>
              <a href={`../#${SCHEME}${digits}`} id="open-card">
                Open this record from its card
              </a>{" "}
              to decode all {count.format(cardBytes)} bytes locally in your browser.
            </p>
          )}
        </details>
      </div>
    </section>
  );
}

export function QrDialog({
  qr,
  open,
  onClose,
}: {
  qr: QrCode | null;
  open: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, qr]);

  if (!qr) return null;
  return (
    <dialog
      ref={ref}
      className="qr-big"
      id="qr-big"
      aria-labelledby="qr-big-h"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="qr-big-top">
        <h2 id="qr-big-h">This record as a QR code</h2>
        <button type="button" className="small" data-qr-close onClick={onClose}>
          Close
        </button>
      </div>
      <div
        className="qr"
        role="img"
        aria-label={`QR code, Version ${qr.version}: a link to this site followed by this record`}
      >
        <QrSvg qr={qr} border={4} />
      </div>
      <p className="note">
        Hold your phone&apos;s camera to this code. Version {qr.version}; {qr.size} modules a side.
      </p>
    </dialog>
  );
}
