import { qrVersionForBytes, SCHEME } from "../../../src/transport.ts";
import { countFmt } from "../../core/compose/format.ts";
import { computeWrapperOverheads } from "../../core/compose/pipeline.ts";
import { DEMO_ISSUER_KID } from "../../core/compose/presets.ts";
import type { CardAuthType } from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";

export function SigningTrustCard() {
  const state = useComposeStore((s) => s);
  const { hashListBytes, signedEs384Bytes, signedBytes } = computeWrapperOverheads();
  const out = state.output;
  const bucket = out?.bucket ?? null;
  const counts = state.demoStorageCounts;

  const siteRoot =
    typeof location !== "undefined"
      ? new URL("../", location.href).href.replace(/#.*$/, "")
      : "https://lab.smarthealth.cards/";
  const qrPrefix = siteRoot + "#" + SCHEME;

  const authOptions: {
    value: CardAuthType;
    title: string;
    cost: string;
    desc: string;
  }[] = [
    {
      value: "unsigned",
      title: "Unsigned card",
      cost: "+0 B · fits in QR",
      desc: "No issuer signature. Keeps the QR code as small as possible with a 2-byte integrity check.",
    },
    {
      value: "hash-listed",
      title: "Hash-listed card (post-quantum)",
      cost: `+${countFmt.format(hashListBytes)} B · fits in QR`,
      desc: "Fits in a QR code and supports instant revocation. Verifies online against the issuer's post-quantum signed hash list.",
    },
    {
      value: "signed-es384",
      title: "Signed QR card (ES384)",
      cost: `+${countFmt.format(signedEs384Bytes)} B · fits in QR`,
      desc: "Verifies completely offline from a scanned QR code using a 96-byte classical (not quantum-safe) signature.",
    },
    {
      value: "signed",
      title: "Signed card (ML-DSA-65)",
      cost: `+${countFmt.format(signedBytes)} B · link / NFC only`,
      desc: "Verifies completely offline with a 3,309-byte post-quantum signature. Too large for a QR code — share as a link or via NFC.",
    },
  ];

  const downloadBucket = () => {
    if (!bucket) return;
    const blob = new Blob([bucket.bucketJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${bucket.prefix}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const fmtBudget = (totalBytes: number): string => {
    const v = qrVersionForBytes(totalBytes, { prefix: qrPrefix, ecLevel: "L" });
    return v !== null
      ? `${countFmt.format(totalBytes)} B · Version ${v}-L`
      : `${countFmt.format(totalBytes)} B · Link / NFC only`;
  };

  const storageDetail =
    counts.total === 0
      ? "No local demo data stored in this browser (clears after 2 hours)."
      : `Saved in this browser for Viewer testing: ${counts.total} ${counts.total === 1 ? "entry" : "entries"} (${counts.buckets} hash ${counts.buckets === 1 ? "list" : "lists"}, ${counts.shls} linked ${counts.shls === 1 ? "record" : "records"} · 2 h expiry).`;

  return (
    <section className="control-card" aria-labelledby="step3-h">
      <div className="control-card-head">
        <h2 id="step3-h">
          <span className="step-num">3</span>Signing &amp; Trust
        </h2>
        <span className="tag">Signed locally in browser</span>
      </div>

      <div className="auth-radios" role="radiogroup" aria-label="Signing option">
        {authOptions.map((opt) => {
          const selected = state.authType === opt.value;
          return (
            <label
              key={opt.value}
              className={`auth-card${selected ? " is-selected" : ""}`}
              data-auth-card={opt.value}
            >
              <input
                type="radio"
                name="auth-type"
                value={opt.value}
                checked={selected}
                onChange={() => state.setAuthType(opt.value)}
              />
              <span className="auth-card-body">
                <span className="auth-card-top">
                  <span className="auth-card-title">{opt.title}</span>
                  <span className="auth-card-cost">{opt.cost}</span>
                </span>
                <p className="auth-card-desc">{opt.desc}</p>
              </span>
            </label>
          );
        })}
      </div>

      {state.signingError && (
        <div id="signing-error" className="inline-error" role="alert">
          {state.signingError}
        </div>
      )}

      {state.authType === "hash-listed" && (
        <div className="hash-list-box" id="hash-list-box">
          <label
            className={`check-row revoke-row${state.hashListRevoked ? " is-revoked" : ""}`}
            id="revoke-row"
          >
            <input
              type="checkbox"
              id="revoke-toggle"
              checked={state.hashListRevoked}
              onChange={(e) => state.setHashListRevoked(e.target.checked)}
            />
            <span className="check-row-text">
              <strong>Revoke this card on the issuer&apos;s hash list</strong>
              <small>
                Marks the card revoked and re-signs the list{" "}
                <strong>without changing the QR code</strong>.
              </small>
            </span>
          </label>

          {bucket && (
            <>
              <div className="bucket-actions" id="bucket-actions">
                <span
                  className={`bucket-status-chip${state.hashListRevoked ? " is-revoked" : ""}`}
                >
                  {state.hashListRevoked
                    ? bucket.publishedLocal
                      ? "Revoked · saved in this browser for Viewer testing"
                      : "Revoked hash list signed (browser storage unavailable)"
                    : bucket.publishedLocal
                      ? "Signed hash list · saved in this browser for Viewer testing"
                      : `Signed hash list ready (${bucket.prefix}.json)`}
                </span>
                <button
                  type="button"
                  className="small"
                  id="download-bucket-btn"
                  onClick={downloadBucket}
                >
                  Download {bucket.prefix}.json
                </button>
                <button
                  type="button"
                  className="small"
                  id="new-salt-btn"
                  onClick={() => state.rotateHashListSalt()}
                >
                  Rotate salt
                </button>
              </div>
              <details id="bucket-details">
                <summary id="bucket-summary">
                  Inspect signed hash-list file: {bucket.prefix}.json (
                  {countFmt.format(bucket.bucketJson.length)} B)
                </summary>
                <div id="bucket-content">
                  <p className="note" style={{ margin: "0 0 0.4rem" }}>
                    Hash-list payload (<code>{bucket.payload.hashes.length}</code> active
                    {bucket.payload.revoked?.length ? (
                      <>
                        , <code>{bucket.payload.revoked.length}</code> revoked
                      </>
                    ) : null}
                    , key <code>{DEMO_ISSUER_KID.slice(0, 14)}…</code>):
                  </p>
                  <pre className="bucket-pre">
                    <code>{JSON.stringify(bucket.payload, null, 2)}</code>
                  </pre>
                  <p className="note" style={{ margin: "0.5rem 0 0.4rem" }}>
                    Signed hash-list file (
                    <code>.well-known/shc2-hashes/{bucket.prefix}.json</code>):
                  </p>
                  <pre className="bucket-pre">
                    <code>{bucket.bucketJson}</code>
                  </pre>
                </div>
              </details>
            </>
          )}
        </div>
      )}

      {out && (
        <div className="pq-budget" id="pq-budget">
          <p className="pq-budget-title">
            Size by signing option ({countFmt.format(out.innerBody.length)} B card body)
          </p>
          <div className="pq-budget-grid">
            {[
              { key: "unsigned", name: "Unsigned card", val: fmtBudget(out.innerBody.length + 2) },
              {
                key: "hash-listed",
                name: `Hash-listed (+${hashListBytes} B)`,
                val: fmtBudget(out.innerBody.length + hashListBytes + 2),
              },
              {
                key: "signed-es384",
                name: `Signed QR · ES384 (+${signedEs384Bytes} B)`,
                val: fmtBudget(out.innerBody.length + signedEs384Bytes + 2),
              },
              {
                key: "signed",
                name: `Signed · ML-DSA-65 (+${countFmt.format(signedBytes)} B)`,
                val: fmtBudget(out.innerBody.length + signedBytes + 2),
              },
            ].map((r) => (
              <div
                key={r.key}
                className={`pq-row${r.key === state.authType ? " is-current" : ""}`}
              >
                <span className="pq-row-name">{r.name}</span>
                <span className="pq-row-val">{r.val}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="demo-storage-bar" id="demo-storage-bar">
        <span className="demo-storage-meta">
          {storageDetail}
          {state.clearMessage ? ` ${state.clearMessage}` : ""}
        </span>
        <button
          type="button"
          className="small"
          id="clear-demo-storage-btn"
          disabled={counts.total === 0}
          onClick={() => state.clearLocalDemoStorage()}
        >
          Clear demo data ({counts.total})
        </button>
      </div>
    </section>
  );
}
