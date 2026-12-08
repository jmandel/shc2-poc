import { useEffect } from "react";
import { readComposeHandoff } from "../../../site/shared/demo-store.ts";
import { composeStore } from "../../stores/compose-store.ts";
import { SiteLayout } from "../SiteLayout.tsx";
import { BudgetCard } from "./BudgetCard.tsx";
import { LinkedRecordCard } from "./LinkedRecordCard.tsx";
import { PreviewPanel } from "./PreviewPanel.tsx";
import { RecordCodecCard } from "./RecordCodecCard.tsx";
import { SigningTrustCard } from "./SigningTrustCard.tsx";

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
      </div>
    </SiteLayout>
  );
}
