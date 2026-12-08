import { useEffect, useRef, useState } from "react";
import type { QrCode } from "../../src/qr.ts";
import { FILE_NAME, qrPng, safeFileName } from "../core/share-png.ts";

export type ShareChoice = "both" | "qr" | "link";

const CHOICES: [ShareChoice, string, string][] = [
  ["both", "QR + Link", "QR code and link"],
  ["qr", "QR only", "QR code only"],
  ["link", "Link", "Link only"],
];
const KEY = "shc2-share-choice";
const num = new Intl.NumberFormat("en-US");

function readChoice(): ShareChoice {
  try {
    const v = sessionStorage.getItem(KEY);
    if (v === "both" || v === "qr" || v === "link") return v;
  } catch {
    /* storage off */
  }
  return "both";
}

function saveChoice(v: ShareChoice): void {
  try {
    sessionStorage.setItem(KEY, v);
  } catch {
    /* storage off */
  }
}

export function ShareCardActions({
  id = "copy-link",
  link,
  digitsLength,
  qr,
  caption,
  fileName = FILE_NAME,
}: {
  id?: string;
  link: string;
  digitsLength: number;
  qr: QrCode | null;
  caption: string[];
  fileName?: string;
}) {
  const safeName = safeFileName(fileName);
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState("");
  const [choice, setChoice] = useState<ShareChoice>(() => readChoice());
  const [canShare, setCanShare] = useState(false);
  const [canShareFiles, setCanShareFiles] = useState(false);
  const [canCopyImage, setCanCopyImage] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);

  const captionKey = caption.join("\n");

  useEffect(() => {
    let cancelled = false;
    setFile(null);
    setCanShare(false);
    setCanShareFiles(false);
    setCanCopyImage(false);

    (async () => {
      let generated: File | null = null;
      if (qr) {
        try {
          generated = await qrPng(qr, caption, safeName);
        } catch (e) {
          if (!cancelled) setStatus(`The QR picture could not be made: ${(e as Error).message}`);
        }
      }
      if (cancelled) return;

      const hasShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
      let filesOk = false;
      if (hasShare && generated && typeof navigator.canShare === "function") {
        try {
          filesOk = navigator.canShare({ files: [generated] });
        } catch {
          filesOk = false;
        }
      }
      const copyImgOk =
        !!generated &&
        typeof ClipboardItem !== "undefined" &&
        typeof navigator !== "undefined" &&
        typeof navigator.clipboard?.write === "function" &&
        (typeof (ClipboardItem as any).supports !== "function" || (ClipboardItem as any).supports("image/png"));

      setFile(generated);
      setCanShare(hasShare);
      setCanShareFiles(filesOk);
      setCanCopyImage(copyImgOk);
      if (!filesOk) setChoice("link");
    })();

    return () => {
      cancelled = true;
    };
  }, [qr, captionKey, safeName]);

  const effectiveChoice: ShareChoice = canShareFiles ? choice : "link";
  const shareMode = canShareFiles ? "files" : canShare ? "link" : "none";
  const shareBtnLabel = !canShareFiles
    ? "Share link"
    : effectiveChoice === "both"
      ? "Share QR + link"
      : effectiveChoice === "qr"
        ? "Share QR image"
        : "Share link";

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setStatus("Copied.");
    } catch {
      if (detailsRef.current) detailsRef.current.open = true;
      textareaRef.current?.focus();
      textareaRef.current?.select();
      setStatus("Selected: copy it with your device's copy command.");
    }
  };

  const handleSave = () => {
    if (!file) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = safeName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    setStatus(`Saved as ${safeName}.`);
  };

  const handleCopyImage = async () => {
    if (!file) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": file })]);
      setStatus("Copied the QR image.");
    } catch (e) {
      setStatus(`The QR image could not be copied: ${(e as Error).message}`);
    }
  };

  const handleNativeShare = () => {
    const data: ShareData =
      effectiveChoice === "link"
        ? { text: link }
        : effectiveChoice === "qr"
          ? { files: [file!] }
          : { files: [file!], text: link };
    setStatus("");
    navigator.share(data).then(
      () => setStatus(effectiveChoice === "link" ? "Link shared." : "Shared."),
      (e: unknown) => {
        if ((e as DOMException)?.name === "AbortError") return;
        setStatus(`Could not share: ${(e as Error)?.message || String(e)}`);
      },
    );
  };

  return (
    <div className="share copylink" id={id} aria-label="Send this record" role="group" data-share-mode={shareMode}>
      <div className="share-native" data-share-native="" hidden={!canShare}>
        <fieldset data-share-choices="" hidden={!canShareFiles}>
          <legend>Send this record as</legend>
          <div className="choices">
            {CHOICES.map(([v, label, aria]) => (
              <label key={v} data-choice={v} title={aria}>
                <input
                  type="radio"
                  name={`${id}-what`}
                  value={v}
                  checked={effectiveChoice === v}
                  onChange={() => {
                    setChoice(v);
                    saveChoice(v);
                  }}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <button type="button" className="primary share-go" data-share="" onClick={handleNativeShare}>
          <svg
            className="share-ico"
            width={15}
            height={15}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M8 2v8M4.5 5.5 8 2l3.5 3.5" />
            <path d="M3 10.5v2a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5v-2" />
          </svg>
          <span data-share-label="">{shareBtnLabel}</span>
        </button>
        <p className="note share-hint" data-share-both-note="" hidden={effectiveChoice !== "both"}>
          Tip: if a messaging app keeps only the image, tap <strong>Copy link</strong> below.
        </p>
      </div>

      <div className="actions share-actions">
        <button type="button" className="small" data-save="" aria-label="Save QR image" hidden={!file} onClick={handleSave}>
          <svg
            className="share-ico"
            width={14}
            height={14}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M8 2v8.5M4.5 7 8 10.5 11.5 7" />
            <path d="M2.5 12.5v1a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1" />
          </svg>
          <span>Save QR</span>
        </button>
        <button
          type="button"
          className="small"
          data-copy-img=""
          aria-label="Copy QR image"
          hidden={!canCopyImage}
          onClick={handleCopyImage}
        >
          <svg
            className="share-ico"
            width={14}
            height={14}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x={2} y={2.5} width={12} height={11} rx={1.5} />
            <circle cx={6} cy={6.2} r={1.1} />
            <path d="m2.5 11.5 3.2-3 2.5 2.3 2.2-2.1 3.1 2.8" />
          </svg>
          <span>Copy QR</span>
        </button>
        <button type="button" className="small" data-copy="" aria-label="Copy link" onClick={handleCopyLink}>
          <svg
            className="share-ico"
            width={14}
            height={14}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2L7.7 4.1" />
            <path d="M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1.1-1.1" />
          </svg>
          <span>Copy link</span>
        </button>
      </div>

      <p className="note share-status" role="status" aria-live="polite" data-copy-status="">
        {status}
      </p>

      <details className="share-link-drawer" ref={detailsRef}>
        <summary>
          Inspect link{" "}
          <span className="share-link-meta">
            {num.format(link.length)} chars · {num.format(digitsLength)} QR digits
          </span>
        </summary>
        <label className="sr" htmlFor={`${id}-text`}>
          The link: {num.format(link.length)} characters, against {num.format(digitsLength)} for the QR code's text,
          which always uses digits.
        </label>
        <textarea id={`${id}-text`} ref={textareaRef} readOnly rows={3} spellCheck={false} data-copy-text="" value={link} />
      </details>

      <p className="note share-privacy">
        <svg
          className="share-ico share-ico-lock"
          width={13}
          height={13}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x={3.5} y={7} width={9} height={6.5} rx={1.2} />
          <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
        </svg>
        <span>
          Shared images or links stay wherever they are sent and cannot be taken back; anyone with them can read this
          record.
        </span>
      </p>
    </div>
  );
}

export function CopyLinkBox({
  id = "copy-link",
  link,
  digitsLength,
}: {
  id?: string;
  link: string;
  digitsLength: number;
}) {
  const [status, setStatus] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setStatus("Copied.");
    } catch {
      textareaRef.current?.focus();
      textareaRef.current?.select();
      setStatus("Selected: copy it with your device's copy command.");
    }
  };

  return (
    <div className="copylink" id={id}>
      <div className="actions">
        <button type="button" className="small" data-copy="" onClick={handleCopy}>
          Copy link
        </button>
        <span className="note" role="status" data-copy-status="">
          {status}
        </span>
      </div>
      <label className="note" htmlFor={`${id}-text`}>
        The record as a link for email or a message: {num.format(link.length)} characters, against{" "}
        {num.format(digitsLength)} for the QR code's text, which always uses digits.
      </label>
      <textarea id={`${id}-text`} ref={textareaRef} readOnly rows={3} spellCheck={false} data-copy-text="" value={link} />
      <p className="note">
        A link sent by email or message stays wherever it is stored and cannot be taken back, and mail-scanning or
        link-preview systems may read it.
      </p>
    </div>
  );
}
