// "Copy link": the card as a link for text that is pasted or sent, not scanned (shc2:/b/<base64url>,
// src/transport.ts toLinkText). Shared by the viewer and the lab. The link is shown in a read-only
// field as well, so it can be selected by hand where the Clipboard API is not available.
//
//   copyLinkHtml(id, link)   markup
//   bindCopyLink(scope, id)  wire up the button (once per element)

const num = new Intl.NumberFormat("en-US");
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function copyLinkHtml(id: string, link: string, digitsLength: number): string {
  return `<div class="copylink" id="${id}">
<div class="actions"><button type="button" class="small" data-copy>Copy link</button><span class="note" role="status" data-copy-status></span></div>
<label class="note" for="${id}-text">The record as a link for email or a message: ${num.format(link.length)} characters, against ${num.format(digitsLength)} for the QR code's text, which always uses digits.</label>
<textarea id="${id}-text" readonly rows="3" spellcheck="false" data-copy-text>${esc(link)}</textarea>
<p class="note">A link sent by email or message stays wherever it is stored and cannot be taken back, and mail-scanning or link-preview systems may read it.</p>
</div>`;
}

export function bindCopyLink(scope: ParentNode, id: string): void {
  const el = scope.querySelector<HTMLElement>(`#${id}`);
  if (!el || el.dataset.wired) return;
  el.dataset.wired = "1";
  const field = el.querySelector<HTMLTextAreaElement>("[data-copy-text]")!;
  const status = el.querySelector<HTMLElement>("[data-copy-status]")!;
  el.querySelector("[data-copy]")!.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = "Copied.";
    } catch {
      field.closest("details")?.setAttribute("open", "");
      field.focus();
      field.select();
      status.textContent = "Selected: copy it with your device's copy command.";
    }
  });
}
