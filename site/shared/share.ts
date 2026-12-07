// "Send this record": share the card's QR code as a picture, its link, or both, through the device's
// share sheet (Web Share API), with Save QR image, Copy QR image and Copy link where those work.
// Used by the viewer and the calendar import page.
//
//   shareHtml(id, link, digitsLength)        markup; every option starts hidden
//   bindShare(scope, id, qr, caption)        draws the PNG, then shows only what this device can do
//
// The picture is drawn on a canvas from the same modules as the QR code on the page: white, the full
// 4-module quiet zone, a whole number of pixels per module (at least 8, and at least 1200 px a side)
// with no smoothing, so a messaging app's recompression leaves it readable. Under the quiet zone there
// is a caption with the record's dates and how to open it; it never holds a name or birth date.
//
// Field choice: the link always goes in `text`, never in `url`. Android's share system has no URL
// field (Chrome's Web Share Target documentation: "the url field will be empty because it's not
// supported in Android's share system"), and on iOS a `url` sent to Messages has been reported
// replaced by the current page's address or stripped of its query (Apple Developer Forums thread
// 724641). No `title`: it adds nothing a chat app shows. Some apps may still keep only the picture, so
// the page says what to do then.
//
// Which option was last chosen is kept in sessionStorage for this tab; nothing of the record is stored.

import type { QrCode } from "../../src/qr.ts";
import { bindCopyLink } from "./copy-link.ts";

export type ShareChoice = "both" | "qr" | "link";
const CHOICES: [ShareChoice, string, string][] = [
  ["both", "QR + Link", "QR code and link"],
  ["qr", "QR only", "QR code only"],
  ["link", "Link", "Link only"],
];
const KEY = "shc2-share-choice";
export const FILE_NAME = "cycle-record-qr.png";
const QUIET = 4, MIN_MODULE = 8, MIN_SIDE = 1200;

const ICO_SHARE = `<svg class="share-ico" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v8M4.5 5.5 8 2l3.5 3.5"/><path d="M3 10.5v2a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5v-2"/></svg>`;
const ICO_SAVE = `<svg class="share-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v8.5M4.5 7 8 10.5 11.5 7"/><path d="M2.5 12.5v1a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1"/></svg>`;
const ICO_IMG = `<svg class="share-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><circle cx="6" cy="6.2" r="1.1"/><path d="m2.5 11.5 3.2-3 2.5 2.3 2.2-2.1 3.1 2.8"/></svg>`;
const ICO_LINK = `<svg class="share-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2L7.7 4.1"/><path d="M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1.1-1.1"/></svg>`;
const ICO_LOCK = `<svg class="share-ico share-ico-lock" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`;

const num = new Intl.NumberFormat("en-US");
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Pixels per module and the side of the code's square, quiet zone included. */
export function pngGeometry(qrSize: number): { px: number; side: number } {
  const n = qrSize + 2 * QUIET;
  const px = Math.max(MIN_MODULE, Math.ceil(MIN_SIDE / n));
  return { px, side: n * px };
}

/** The QR code on a canvas: modules as whole pixel squares, quiet zone, then the caption lines below. */
export function qrCanvas(qr: QrCode, caption: string[] = []): HTMLCanvasElement {
  const { px, side } = pngGeometry(qr.size);
  const font = Math.round(side / 30), line = Math.round(font * 1.35);
  const captionH = caption.length ? caption.length * line + Math.round(font * 0.9) : 0;
  const c = document.createElement("canvas");
  c.width = side; c.height = side + captionH;
  const g = c.getContext("2d")!;
  g.imageSmoothingEnabled = false;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#000";
  qr.modules.forEach((row, y) => row.forEach((dark, x) => { if (dark) g.fillRect((x + QUIET) * px, (y + QUIET) * px, px, px); }));
  // the caption starts below the quiet zone, so the code's surroundings stay blank
  g.textAlign = "center"; g.textBaseline = "alphabetic";
  caption.forEach((t, i) => {
    let size = font;
    do { g.font = `${i === 0 ? 600 : 400} ${size}px Inter, system-ui, sans-serif`; } while (g.measureText(t).width > side - 2 * QUIET * px && --size > 10);
    g.fillText(t, side / 2, side + line * (i + 1) - Math.round(font * 0.2));
  });
  return c;
}

/** A file name a phone or desktop accepts: no path, no control or reserved characters, ending in .png. */
export function safeFileName(name: string): string {
  let n = String(name).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/^[.\s-]+|[.\s]+$/g, "").slice(0, 120);
  if (!n) n = FILE_NAME;
  return /\.png$/i.test(n) ? n : `${n}.png`;
}

export function qrPng(qr: QrCode, caption: string[] = [], fileName = FILE_NAME): Promise<File> {
  return new Promise((resolve, reject) => qrCanvas(qr, caption).toBlob((b) => b ? resolve(new File([b], fileName, { type: "image/png" })) : reject(new Error("the picture could not be made")), "image/png"));
}

export function shareHtml(id: string, link: string, digitsLength: number): string {
  const radios = CHOICES.map(
    ([v, label, aria]) =>
      `<label data-choice="${v}" title="${esc(aria)}"><input type="radio" name="${id}-what" value="${v}"><span>${label}</span></label>`,
  ).join("");
  return `<div class="share copylink" id="${id}" aria-label="Send this record" role="group">
<div class="share-native" data-share-native hidden>
<fieldset data-share-choices><legend>Send this record as</legend><div class="choices">${radios}</div></fieldset>
<button type="button" class="primary share-go" data-share>${ICO_SHARE}<span data-share-label>Share</span></button>
<p class="note share-hint" data-share-both-note>Tip: if a messaging app keeps only the image, tap <strong>Copy link</strong> below.</p>
</div>
<div class="actions share-actions">
<button type="button" class="small" data-save aria-label="Save QR image" hidden>${ICO_SAVE}<span>Save QR</span></button>
<button type="button" class="small" data-copy-img aria-label="Copy QR image" hidden>${ICO_IMG}<span>Copy QR</span></button>
<button type="button" class="small" data-copy aria-label="Copy link">${ICO_LINK}<span>Copy link</span></button>
</div>
<p class="note share-status" role="status" aria-live="polite" data-copy-status></p>
<details class="share-link-drawer">
<summary>Inspect link <span class="share-link-meta">${num.format(link.length)} chars · ${num.format(digitsLength)} QR digits</span></summary>
<label class="sr" for="${id}-text">The link: ${num.format(link.length)} characters, against ${num.format(digitsLength)} for the QR code's text, which always uses digits.</label>
<textarea id="${id}-text" readonly rows="3" spellcheck="false" data-copy-text>${esc(link)}</textarea>
</details>
<p class="note share-privacy">${ICO_LOCK}<span>Shared images or links stay wherever they are sent and cannot be taken back; anyone with them can read this record.</span></p>
</div>`;
}

function readChoice(): ShareChoice {
  try { const v = sessionStorage.getItem(KEY); if (v === "both" || v === "qr" || v === "link") return v; } catch { /* storage off */ }
  return "both";
}
function saveChoice(v: ShareChoice) { try { sessionStorage.setItem(KEY, v); } catch { /* storage off */ } }

/**
 * Draw the picture, then show the controls this device supports. Resolves once they are shown.
 * `fileName` names the picture for Save and Share, e.g. "cycle-record-2025-12-08_2026-12-07-qr.png";
 * without it, FILE_NAME. A path or characters a file system refuses are replaced by "-".
 */
export async function bindShare(scope: ParentNode, id: string, qr: QrCode | null, caption: string[], fileName: string = FILE_NAME): Promise<void> {
  fileName = safeFileName(fileName);
  const el = scope.querySelector<HTMLElement>(`#${id}`);
  if (!el || el.dataset.shareWired) return;
  el.dataset.shareWired = "1";
  bindCopyLink(scope, id);
  const status = el.querySelector<HTMLElement>("[data-copy-status]")!;
  const link = el.querySelector<HTMLTextAreaElement>("[data-copy-text]")!.value;
  let file: File | null = null;
  if (qr) {
    try { file = await qrPng(qr, caption, fileName); } catch (e) { status.textContent = `The QR picture could not be made: ${(e as Error).message}`; }
  }

  const canShare = typeof navigator.share === "function";
  let canShareFiles = false;
  if (canShare && file && typeof navigator.canShare === "function") {
    try { canShareFiles = navigator.canShare({ files: [file] }); } catch { canShareFiles = false; }
  }
  const canCopyImage = !!file && typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function"
    && (typeof (ClipboardItem as any).supports !== "function" || (ClipboardItem as any).supports("image/png"));

  const save = el.querySelector<HTMLButtonElement>("[data-save]")!;
  const copyImg = el.querySelector<HTMLButtonElement>("[data-copy-img]")!;
  save.hidden = !file;
  copyImg.hidden = !canCopyImage;
  el.dataset.shareMode = canShareFiles ? "files" : canShare ? "link" : "none";

  save.addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file!);
    a.download = fileName;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    status.textContent = `Saved as ${fileName}.`;
  });
  copyImg.addEventListener("click", async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": file! })]);
      status.textContent = "Copied the QR image.";
    } catch (e) { status.textContent = `The QR image could not be copied: ${(e as Error).message}`; }
  });

  if (!canShare) return;
  const native = el.querySelector<HTMLElement>("[data-share-native]")!;
  const choices = el.querySelector<HTMLElement>("[data-share-choices]")!;
  const go = el.querySelector<HTMLButtonElement>("[data-share]")!;
  const goLabel = go.querySelector<HTMLElement>("[data-share-label]") ?? go;
  const bothNote = el.querySelector<HTMLElement>("[data-share-both-note]")!;
  native.hidden = false;
  let choice: ShareChoice = canShareFiles ? readChoice() : "link";
  const show = () => {
    goLabel.textContent = !canShareFiles
      ? "Share link"
      : choice === "both"
        ? "Share QR + link"
        : choice === "qr"
          ? "Share QR image"
          : "Share link";
    bothNote.hidden = choice !== "both";
  };
  if (canShareFiles) {
    for (const r of choices.querySelectorAll<HTMLInputElement>("input[type=radio]")) {
      r.checked = r.value === choice;
      r.addEventListener("change", () => { if (r.checked) { choice = r.value as ShareChoice; saveChoice(choice); show(); } });
    }
  } else choices.hidden = true;
  show();

  go.addEventListener("click", () => {
    const data: ShareData = choice === "link" ? { text: link } : choice === "qr" ? { files: [file!] } : { files: [file!], text: link };
    status.textContent = "";
    // called straight from the click, with the picture already made, so the browser still counts it as the person's action
    navigator.share(data).then(
      () => { status.textContent = choice === "link" ? "Link shared." : "Shared."; },
      (e: unknown) => {
        if ((e as DOMException)?.name === "AbortError") return; // the person closed the share sheet
        status.textContent = `Could not share: ${(e as Error)?.message || String(e)}`;
      },
    );
  });
}
