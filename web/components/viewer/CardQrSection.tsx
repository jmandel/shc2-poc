import { useEffect, useRef, useState } from "react";
import type { QrCode } from "../../../src/qr.ts";
import { bytesToDigits, SCHEME, toLinkText } from "../../../src/transport.ts";
import type { QrPhysicalLayout } from "../../core/qr-layout.ts";
import { FhirJsonActions } from "../FhirJsonActions.tsx";
import { QrSvg } from "../QrSvg.tsx";
import { ShareCardActions } from "../ShareCardActions.tsx";

export { FhirJsonActions };

const count = new Intl.NumberFormat("en-US");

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
  const [qrLayout, setQrLayout] = useState<QrPhysicalLayout | null>(null);
  const digits = bytesToDigits(bytes);
  const cardBytes = bytes.length;
  const text = siteRootUrl + "#" + SCHEME;
  const linkText = toLinkText(bytes, siteRootUrl + "#");
  const digitsLen = qr ? (text + digits).length : linkText.length;
  const caption = [shareCaption?.caption ?? "SMART Health Cards Lab Record", "Open with a phone camera"];
  const fileName = shareCaption?.filename ?? "shc2-card-qr.png";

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
        <ShareCardActions id="copy-link" link={linkText} digitsLength={digitsLen} qr={null} caption={caption} fileName={fileName} />
      </section>
    );
  }

  const zone =
    qr.version <= 22
      ? "fits comfortably within standard SMART Health Cards size and scans reliably on any phone"
      : qr.version <= 25
        ? "slightly denser than a classic card, and scans cleanly from a phone screen"
        : qr.version <= 30
          ? "high density; scans cleanly on contemporary phone displays and cameras in good lighting"
          : qr.version <= 33
            ? "dense phone range (around the practical ~Version 33-L guideline for modern phone screens and cameras)"
            : "above the practical phone-scanning guideline (~Version 33-L); scanning gets pickier across phones — consider trimming the record or using a linked record instead";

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
            <QrSvg qr={qr} border={4} onLayout={setQrLayout} />
          </div>
          <p className="cardqr-caption">
            Version {qr.version}-L · {qr.size}×{qr.size} modules · {count.format(digits.length)}{" "}
            digits
            {qrLayout?.isIntegerSnapped ? ` · ${qrLayout.pxPerModule}×${qrLayout.pxPerModule} px/module` : ""}
          </p>
        </div>
        <div className="cardqr-panel">
          <ShareCardActions id="copy-link" link={linkText} digitsLength={digitsLen} qr={qr} caption={caption} fileName={fileName} />
        </div>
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
  const [qrLayout, setQrLayout] = useState<QrPhysicalLayout | null>(null);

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
        {open && (
          <QrSvg
            qr={qr}
            border={4}
            fitViewportHeight
            chromeHeightCss={148}
            onLayout={setQrLayout}
          />
        )}
      </div>
      <p className="note">
        Hold your phone&apos;s camera to this code. Version {qr.version}; {qr.size} modules a side
        {qrLayout?.isIntegerSnapped
          ? ` (${qrLayout.pxPerModule}×${qrLayout.pxPerModule} px/module)`
          : ""}
        .
      </p>
    </dialog>
  );
}
