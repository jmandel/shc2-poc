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

function DemoStorageFooter() {
  const counts = useComposeStore((s) => s.demoStorageCounts);
  const clearMessage = useComposeStore((s) => s.clearMessage);
  const clearLocalDemoStorage = useComposeStore((s) => s.clearLocalDemoStorage);

  const storageDetail =
    counts.total === 0
      ? "Zero server storage · local demo cache empty (2 h auto-expiry)"
      : `Local browser demo cache: ${counts.total} ${counts.total === 1 ? "item" : "items"} (${counts.buckets} hash ${counts.buckets === 1 ? "list" : "lists"}, ${counts.shls} linked ${counts.shls === 1 ? "record" : "records"} · 2 h expiry)`;

  return (
    <div className="demo-storage-bar" id="demo-storage-bar">
      <span className="demo-storage-meta">
        {storageDetail}
        {clearMessage ? ` · ${clearMessage}` : ""}
      </span>
      {counts.total > 0 ? (
        <button
          type="button"
          className="small quiet-btn"
          id="clear-demo-storage-btn"
          onClick={() => clearLocalDemoStorage()}
        >
          Clear ({counts.total})
        </button>
      ) : (
        <button
          type="button"
          className="small quiet-btn"
          id="clear-demo-storage-btn"
          disabled
          hidden
          onClick={() => clearLocalDemoStorage()}
        >
          Clear (0)
        </button>
      )}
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
    <SiteLayout app current="compose" root="../">
      <div id="app" className="compose-app">
        <header className="compose-head">
          <div className="compose-head-copy">
            <h1 tabIndex={-1}>Card Composer</h1>
            <p className="compose-subtitle">
              Encode, trim, link, and sign a SMART Health Card locally in your browser — zero server
              uploads.
            </p>
          </div>
          <span className="compose-trust-pill">
            <span className="emerald-dot" aria-hidden="true" />
            100% Client-Side WebAssembly &amp; WebCrypto
          </span>
        </header>

        <div className="compose-grid">
          <div className="compose-controls">
            <RecordCodecCard />
            <BudgetCard />
            <section className="control-card step3-card" aria-labelledby="step3-h">
              <div className="control-card-head">
                <h2 id="step3-h">
                  <span className="step-kicker">3 ·</span> Linked Record &amp; Post-Quantum Signature
                </h2>
              </div>
              <SigningTrustCard />
              <LinkedRecordCard />
              <DemoStorageFooter />
            </section>
          </div>
          <PreviewPanel />
        </div>

        <MobileOutputBar />
      </div>
    </SiteLayout>
  );
}
