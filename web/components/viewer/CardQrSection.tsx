import { useEffect, useRef, useState } from "react";
import type { QrCode } from "../../../src/qr.ts";
import { bytesToDigits, SCHEME, toLinkText } from "../../../src/transport.ts";
import type { QrPhysicalLayout } from "../../core/qr-layout.ts";
import { FhirJsonActions } from "../FhirJsonActions.tsx";
import { QrSvg } from "../QrSvg.tsx";
import { ShareCardActions } from "../ShareCardActions.tsx";

export { FhirJsonActions };

const count = new Intl.NumberFormat("en-US");

const fmtKb = (b: number) => (b >= 10_000 ? `${(b / 1000).toFixed(1)} KB` : `${count.format(b)} B`);

/** Scannability grade by QR version, against the practical phone-screen guideline (~V33-L). */
function scanGrade(version: number): { label: string; tone: "ok" | "warn" | "fail"; zone: string } {
  if (version <= 22)
    return {
      label: "Scans on any phone",
      tone: "ok",
      zone: "fits comfortably within standard SMART Health Cards size and scans reliably on any phone",
    };
  if (version <= 25)
    return {
      label: "Phone-screen ready",
      tone: "ok",
      zone: "slightly denser than a classic card, and scans cleanly from a phone screen",
    };
  if (version <= 30)
    return {
      label: "High density",
      tone: "warn",
      zone: "high density; scans cleanly on contemporary phone displays and cameras in good lighting",
    };
  if (version <= 33)
    return {
      label: "Dense phone range",
      tone: "warn",
      zone: "dense phone range (around the practical ~Version 33-L guideline for modern phone screens and cameras)",
    };
  return {
    label: "Above phone guideline",
    tone: "fail",
    zone: "above the practical phone-scanning guideline (~Version 33-L); scanning gets pickier across phones — consider trimming the record or using a linked record instead",
  };
}

/** CARD PAYLOAD · DECODED FHIR · COMPRESSION, in one mono strip. */
function PayloadStats({ cardBytes, bundleBytes }: { cardBytes: number; bundleBytes: number }) {
  const ratio = bundleBytes > 0 && cardBytes > 0 ? Math.round(bundleBytes / cardBytes) : null;
  return (
    <dl className="cardqr-stats">
      <div>
        <dt>Card payload</dt>
        <dd>{count.format(cardBytes)} B</dd>
      </div>
      {bundleBytes > 0 && (
        <div>
          <dt>Decoded FHIR</dt>
          <dd>{fmtKb(bundleBytes)}</dd>
        </div>
      )}
      {ratio != null && ratio > 1 && (
        <div>
          <dt>Compression</dt>
          <dd>{count.format(ratio)}× smaller</dd>
        </div>
      )}
    </dl>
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
      <section className="cardqr cardqr-card cardqr-linkonly" id="card">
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

  const grade = scanGrade(qr.version);

  return (
    <section className="cardqr cardqr-card" id="card">
      <div className="cardqr-grid">
        <div className="cardqr-stage qr-pedestal">
          <div className="qr-pedestal-card">
            <div
              className="qr"
              role="img"
              aria-label={`QR code, Version ${qr.version}: a link to this site followed by this record as ${count.format(digits.length)} digits`}
            >
              <QrSvg qr={qr} border={4} onLayout={setQrLayout} />
            </div>
          </div>
          <p className="cardqr-caption qr-pedestal-meta">
            <span className={`qr-grade qr-grade-${grade.tone}`}>
              <span className="qr-grade-dot" aria-hidden="true" />
              {grade.label}
            </span>
            <span className="qr-pedestal-tele">
              V{qr.version}-L · {qr.size}×{qr.size} · {count.format(digits.length)} digits
              {qrLayout?.isIntegerSnapped ? ` · ${qrLayout.pxPerModule}×${qrLayout.pxPerModule} px/module` : ""}
            </span>
          </p>
        </div>
        <div className="cardqr-panel">
          <div className="cardqr-head">
            <h2>Scan or share this card</h2>
          </div>
          <p className="cardqr-lede">
            Self-contained record — decodes locally in any reader with zero server contact.
          </p>
          <PayloadStats cardBytes={cardBytes} bundleBytes={bundleBytes} />
          <ShareCardActions id="copy-link" link={linkText} digitsLength={digitsLen} qr={qr} caption={caption} fileName={fileName} />
          <details className="cardqr-details">
            <summary>QR Version {qr.version}-L details &amp; offline scanning</summary>
            <p className="note">
              QR Version {qr.version}-L ({qr.size}×{qr.size} modules, error correction L): {grade.zone}.
              Scanning opens this page with {count.format(digits.length)} digits after &quot;#&quot;,
              so the record decodes entirely on your device and never touches a server. {size}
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
  const grade = scanGrade(qr.version);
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
      <p className="note qr-big-note">
        <span className={`qr-grade qr-grade-${grade.tone}`}>
          <span className="qr-grade-dot" aria-hidden="true" />
          {grade.label}
        </span>{" "}
        Hold your phone&apos;s camera to this code. Version {qr.version}; {qr.size} modules a side
        {qrLayout?.isIntegerSnapped
          ? ` (${qrLayout.pxPerModule}×${qrLayout.pxPerModule} px/module)`
          : ""}
        .{" "}
        <a
          href="#card"
          onClick={(e) => {
            e.preventDefault();
            onClose();
            requestAnimationFrame(() =>
              document.getElementById("card")?.scrollIntoView({ block: "start" }),
            );
          }}
        >
          Share options ↓
        </a>
      </p>
    </dialog>
  );
}
