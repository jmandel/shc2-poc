import { useEffect } from "react";
import { countFmt } from "../../core/compose/format.ts";
import { readComposeHandoff } from "../../site/shared/demo-store.ts";
import { composeStore, useComposeStore } from "../../stores/compose-store.ts";
import { SiteLayout } from "../SiteLayout.tsx";
import { BudgetCard } from "./BudgetCard.tsx";
import { LinkedRecordCard } from "./LinkedRecordCard.tsx";
import { PreviewPanel } from "./PreviewPanel.tsx";
import { RecordCodecCard } from "./RecordCodecCard.tsx";
import { SigningTrustCard } from "./SigningTrustCard.tsx";

function MobileOutputBar() {
  const out = useComposeStore((s) => s.output);
  const authType = useComposeStore((s) => s.authType);
  const hashListRevoked = useComposeStore((s) => s.hashListRevoked);
  const codecBusy = useComposeStore((s) => s.codecBusy);
  const jsonError = useComposeStore((s) => s.jsonError);

  const jumpToOutput = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const el = document.getElementById("preview-panel");
    if (el) {
      e.preventDefault();
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const authShort =
    authType === "signed-es384"
      ? "ES384"
      : authType === "signed"
        ? "ML-DSA-65"
        : authType === "hash-listed"
          ? hashListRevoked
            ? "Revoked"
            : "Hash-listed"
          : "Unsigned";

  return (
    <div className="compose-mobile-bar" role="region" aria-label="Live card output summary">
      <div className="compose-mobile-metrics">
        {out ? (
          <>
            <strong className="compose-mobile-bytes">
              {countFmt.format(out.cardBytes.length)} B
            </strong>
            <span className="compose-mobile-sep" aria-hidden="true">
              ·
            </span>
            <span className="compose-mobile-qr">
              {out.qrL !== null ? `Version ${out.qrL}-L` : "Link only"}
            </span>
            <span className="compose-mobile-sep" aria-hidden="true">
              ·
            </span>
            <span className="compose-mobile-auth">{authShort}</span>
          </>
        ) : jsonError ? (
          <span className="compose-mobile-err">JSON error — check input</span>
        ) : (
          <span className="compose-mobile-busy">{codecBusy || "Encoding card…"}</span>
        )}
      </div>
      <a
        href="#preview-panel"
        className="button small primary compose-mobile-jump"
        onClick={jumpToOutput}
      >
        {out?.qr ? "View QR ↓" : "Output ↓"}
      </a>
    </div>
  );
}

export function ComposeApp() {
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const fromParam = params.get("from");
    const handoff = fromParam === "view" ? readComposeHandoff() : null;
    void composeStore.getState().initFromParams({
      fromParam,
      codecParam: params.get("codec") ?? undefined,
      sampleParam: params.get("sample") ?? undefined,
      handoff,
    });
  }, []);

  return (
    <SiteLayout current="compose" root="../">
      <div id="app" className="compose-app">
        <div className="pagehead">
          <h1 tabIndex={-1}>Card Composer</h1>
          <p className="lede">
            Build, trim, link, and sign a SMART Health Card right in your browser — nothing leaves
            your device. Start with a sample record or paste any FHIR R4–R6 Bundle, fit it to a
            target QR size, optionally link a full online record, and sign with{" "}
            <code>ML-DSA-65</code> or <code>ES384</code>.
          </p>
        </div>

        <div className="compose-grid">
          <div className="compose-controls">
            <RecordCodecCard />
            <BudgetCard />
            <LinkedRecordCard />
            <SigningTrustCard />
          </div>
          <PreviewPanel />
        </div>

        <MobileOutputBar />
      </div>
    </SiteLayout>
  );
}
