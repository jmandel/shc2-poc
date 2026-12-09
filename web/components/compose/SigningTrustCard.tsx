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

  const siteRoot =
    typeof location !== "undefined"
      ? new URL("../", location.href).href.replace(/#.*$/, "")
      : "https://lab.smarthealth.cards/";
  const qrPrefix = siteRoot + "#" + SCHEME;

  const authOptions: {
    value: CardAuthType;
    label: string;
    cost: string;
    chipText: string;
    chipClass: string;
    desc: string;
  }[] = [
    {
      value: "unsigned",
      label: "Unsigned",
      cost: "+0 B",
      chipText: "Patient-held · CRC-16",
      chipClass: "crypto-chip is-neutral",
      desc: "Smallest possible QR payload with a 2-byte integrity check (no issuer signature).",
    },
    {
      value: "hash-listed",
      label: "Hash-Listed ML-DSA-65",
      cost: `+${countFmt.format(hashListBytes)} B`,
      chipText: "ML-DSA-65 · Post-Quantum",
      chipClass: "crypto-chip is-pq",
      desc: "Fits easily in a QR code with instant revocation — verifies against the issuer's post-quantum signed hash list.",
    },
    {
      value: "signed-es384",
      label: "Inline Classical",
      cost: `+${countFmt.format(signedEs384Bytes)} B`,
      chipText: "ES384 · Transitional",
      chipClass: "crypto-chip is-transitional",
      desc: "Verifies 100% offline from a single QR scan using a compact 96-byte P-384 ECDSA classical signature.",
    },
    {
      value: "signed",
      label: "Inline ML-DSA-65 File",
      cost: `+${countFmt.format(signedBytes)} B`,
      chipText: "ML-DSA-65 · Post-Quantum",
      chipClass: "crypto-chip is-pq",
      desc: "Verifies 100% offline with an inline 3,309-byte FIPS 204 signature — exceeds QR limit, share via #shc2 link, .shc2 file, or NFC.",
    },
  ];

  const activeOpt = authOptions.find((o) => o.value === state.authType) ?? authOptions[0]!;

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
      ? `${countFmt.format(totalBytes)} B · V${v}-L`
      : `${countFmt.format(totalBytes)} B · Link / .shc2`;
  };

  return (
    <div className="step3-signing">
      <div className="seg-track auth-seg-track" role="radiogroup" aria-label="Signing option">
        {authOptions.map((opt) => {
          const selected = state.authType === opt.value;
          return (
            <label
              key={opt.value}
              className={`seg-pill auth-seg-pill${selected ? " is-active" : ""}`}
              data-auth-card={opt.value}
            >
              <input
                type="radio"
                className="sr-radio"
                name="auth-type"
                value={opt.value}
                checked={selected}
                onChange={() => state.setAuthType(opt.value)}
              />
              <span className="auth-seg-label">{opt.label}</span>
              <span className="auth-seg-cost">{opt.cost}</span>
            </label>
          );
        })}
      </div>

      <div className="auth-active-meta">
        <span className={activeOpt.chipClass}>{activeOpt.chipText}</span>
        <span className="auth-active-desc">{activeOpt.desc}</span>
      </div>

      {state.signingError && (
        <div id="signing-error" className="inline-error" role="alert">
          {state.signingError}
        </div>
      )}

      {state.authType === "hash-listed" && (
        <div className="hash-list-box" id="hash-list-box">
          <div
            className={`tonal-well toggle-well revoke-well${state.hashListRevoked ? " is-revoked" : ""}`}
          >
            <label className="toggle-row" id="revoke-row">
              <input
                type="checkbox"
                id="revoke-toggle"
                className="toggle-switch is-danger"
                checked={state.hashListRevoked}
                onChange={(e) => state.setHashListRevoked(e.target.checked)}
              />
              <span className="toggle-copy">
                <strong className="toggle-title">
                  Revoke this card on the issuer&apos;s hash list
                </strong>
                <span className="toggle-telemetry is-muted">
                  Re-signs the bucket with <code>ML-DSA-65</code>{" "}
                  <strong>without changing the QR code</strong>
                </span>
              </span>
            </label>
          </div>

          {bucket && (
            <>
              <div className="bucket-actions" id="bucket-actions">
                <span
                  className={`bucket-status-chip${state.hashListRevoked ? " is-revoked" : ""}`}
                >
                  {state.hashListRevoked
                    ? bucket.publishedLocal
                      ? "Revoked · cached locally for Viewer test"
                      : "Revoked hash list signed"
                    : bucket.publishedLocal
                      ? "✓ Signed hash list cached for Viewer"
                      : `Signed hash list ready (${bucket.prefix}.json)`}
                </span>
                <div className="bucket-btn-group">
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
              </div>
              <details className="quiet-disclosure" id="bucket-details">
                <summary id="bucket-summary">
                  Inspect signed hash-list bucket ({bucket.prefix}.json ·{" "}
                  {countFmt.format(bucket.bucketJson.length)} B)
                </summary>
                <div className="disclosure-body" id="bucket-content">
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
        <details className="quiet-disclosure pq-budget-disclosure" id="pq-budget">
          <summary>
            Compare total size across all 4 signing modes ({countFmt.format(out.innerBody.length)} B
            card body)
          </summary>
          <div className="pq-budget-grid">
            {[
              { key: "unsigned", name: "Unsigned (+0 B)", val: fmtBudget(out.innerBody.length + 2) },
              {
                key: "hash-listed",
                name: `Hash-Listed ML-DSA-65 (+${hashListBytes} B)`,
                val: fmtBudget(out.innerBody.length + hashListBytes + 2),
              },
              {
                key: "signed-es384",
                name: `Inline Classical ES384 (+${signedEs384Bytes} B)`,
                val: fmtBudget(out.innerBody.length + signedEs384Bytes + 2),
              },
              {
                key: "signed",
                name: `Inline ML-DSA-65 File (+${countFmt.format(signedBytes)} B)`,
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
        </details>
      )}
    </div>
  );
}
