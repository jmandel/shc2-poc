import { useRef } from "react";
import type { EmbeddedLink } from "../../../src/host.ts";
import {
  BIND_TO_CARD,
  displayIssuer,
  type AuthStatus,
  type HashListedAuthStatus,
  type SignedAuthStatus,
} from "../../core/viewer/auth-check.ts";
import type { CardInfo, Source } from "../../core/viewer/load.ts";
import type { ResolvedLinkedFile, ResolvedShlinkResult } from "../../core/viewer/shl-resolve.ts";
import {
  activeLinkedFile,
  shc2DownloadFilename,
  type ActiveRecordState,
} from "../../core/viewer/state.ts";

const count = new Intl.NumberFormat("en-US");

function stripPostureSuffix(label: string, algName?: string): string {
  if (!algName) return label;
  return label.replace(
    new RegExp(`\\s*\\(${algName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*·\\s*[^)]+\\)\\s*$`),
    "",
  );
}

function AlgPostureBadge({ algName, postQuantum }: { algName: string; postQuantum: boolean }) {
  return postQuantum ? (
    <span className="crypto-badge crypto-badge-pq" title={`${algName} · post-quantum signature`}>
      {algName}{"\u00a0·\u00a0"}<span className="pill-long">Post-Quantum</span>
      <span className="pill-short">PQ</span>
    </span>
  ) : (
    <span className="crypto-badge crypto-badge-transitional" title="Classical signature: not quantum-safe">
      {algName}{"\u00a0·\u00a0"}Classical<span className="pill-long">{"\u00a0·\u00a0"}not quantum-safe</span>
    </span>
  );
}

function CryptoPreBlock({
  title,
  obj,
  badge,
}: {
  title: string;
  obj: unknown;
  badge?: React.ReactNode;
}) {
  return (
    <div className="crypto-block">
      <div className="crypto-block-head">
        <span className="crypto-block-label">{title}</span>
        {badge}
      </div>
      <pre className="crypto-pre" tabIndex={0}>
        <code>{JSON.stringify(obj, null, 2)}</code>
      </pre>
    </div>
  );
}

function SignedCardInspect({ auth }: { auth: SignedAuthStatus }) {
  const posture = auth.postQuantum ? "post-quantum" : "classical (not quantum-safe)";
  const statusBadge =
    auth.kind === "signed-ok" ? (
      <span className="crypto-badge crypto-badge-ok">✓ signature valid</span>
    ) : auth.kind === "signed-invalid" ? (
      <span className="crypto-badge crypto-badge-fail">✕ {auth.reason}</span>
    ) : (
      <span className="crypto-badge crypto-badge-warn">! {auth.reason}</span>
    );

  return (
    <details className="crypto-inspect">
      <summary>
        Crypto<span className="pill-long"> details</span>
      </summary>
      <div className="crypto-inspect-body">
        {auth.kind === "signed-ok" && auth.detail && <p>{auth.detail}</p>}
        <dl className="crypto-dl">
          <div>
            <dt>Authentication wrapper</dt>
            <dd>
              <code>0x80 0x00 0x02</code> · Signed card (checked before codec decode) {statusBadge}
            </dd>
          </div>
          <div>
            <dt>Algorithm</dt>
            <dd>
              <code>{auth.algName}</code> (<code>alg_id {auth.algId}</code> · {posture} ·{" "}
              {count.format(auth.sigBytes)} B)
              {auth.engine && (
                <>
                  {" "}
                  · Engine: <strong>{auth.engine}</strong>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Key reference</dt>
            <dd>
              {auth.keyRefKind === "iss-kid" ? (
                <>
                  <code>iss-kid</code> (<code>0x00</code>) · issuer <code>{auth.issuer}</code> ·
                  8-byte kidPrefix <code>0x{auth.kidPrefixHex}</code>
                </>
              ) : (
                <>
                  <code>key-hint</code> (<code>0x01</code>) · 8-byte keyHint{" "}
                  <code>0x{auth.kidPrefixHex}</code>
                </>
              )}
              {auth.kid && (
                <>
                  <br />
                  Matched JWKS <code>kid</code>: <code>{auth.kid}</code>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Card binding</dt>
            <dd>
              {auth.bindKind === BIND_TO_CARD && auth.bindsSha256Hex ? (
                <>
                  <code>0x01</code> (bound to card) · <code>binds_sha256</code>{" "}
                  <code>{auth.bindsSha256Hex}</code>
                </>
              ) : (
                <>
                  <code>0x00</code> (standalone)
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Signature</dt>
            <dd>
              <strong>{count.format(auth.sigBytes)} B</strong> · <code>{auth.sigHexPreview}</code>
            </dd>
          </div>
          <div>
            <dt>Signed input</dt>
            <dd>
              <code>&quot;shc2-sig-v1\0&quot; || alg_id || key_ref || bind || inner</code> (
              {count.format(auth.sigInputBytes)} B total; {count.format(auth.innerBodyBytes)} B
              inner card body)
            </dd>
          </div>
          <div>
            <dt>Specification</dt>
            <dd>
              <a href="../spec/auth/">Authentication specification →</a>
            </dd>
          </div>
        </dl>
      </div>
    </details>
  );
}

function HashListInspectBody({
  auth,
  suppressPositive = false,
}: {
  auth: HashListedAuthStatus;
  suppressPositive?: boolean;
}) {
  const hashLower = auth.hashHex.toLowerCase();
  const payload = auth.bucketPayload;
  const jwsHeader = auth.bucketJwsHeader;
  const sigBytes = auth.bucketSigBytes;
  const kid = auth.kid;
  const engine = "engine" in auth ? auth.engine : undefined;
  const localDemo = Boolean(auth.localDemoBucket);

  const hashes = Array.isArray(payload?.hashes) ? payload.hashes.map((h) => h.toLowerCase()) : [];
  const revoked = Array.isArray(payload?.revoked) ? payload.revoked.map((h) => h.toLowerCase()) : [];
  const inHashes = hashes.includes(hashLower);
  const inRevoked = revoked.includes(hashLower);

  const hashBadge = (() => {
    if (auth.kind === "hash-listed-offline") {
      return <span className="crypto-badge crypto-badge-warn">offline</span>;
    }
    if (auth.kind === "hash-listed-unchecked") {
      return <span className="crypto-badge crypto-badge-warn">! {auth.reason}</span>;
    }
    if (inRevoked || auth.kind === "hash-listed-revoked") {
      return <span className="crypto-badge crypto-badge-fail">✕ listed in revoked[]</span>;
    }
    if (inHashes && auth.kind === "hash-listed-ok" && !suppressPositive) {
      return <span className="crypto-badge crypto-badge-ok">✓ listed in hashes[]</span>;
    }
    if (inHashes) {
      return (
        <span className="crypto-badge crypto-badge-warn">
          in hashes[]{auth.kind === "hash-listed-failed" ? ` (${auth.reason})` : ""}
        </span>
      );
    }
    return <span className="crypto-badge crypto-badge-fail">✕ absent from hashes[]</span>;
  })();

  const payloadBadge = payload ? (
    auth.kind === "hash-listed-unchecked" ? (
      <span className="crypto-badge crypto-badge-warn">
        bucket signature unchecked ({count.format(hashes.length)} in bucket)
      </span>
    ) : inRevoked || auth.kind === "hash-listed-revoked" ? (
      <span className="crypto-badge crypto-badge-fail">
        ✕ card hash in revoked[] ({count.format(revoked.length)} revoked)
      </span>
    ) : inHashes && auth.kind === "hash-listed-ok" && !suppressPositive ? (
      <span className="crypto-badge crypto-badge-ok">
        ✓ card hash listed ({count.format(hashes.length)} in bucket)
      </span>
    ) : inHashes ? (
      <span className="crypto-badge crypto-badge-warn">
        card hash present ({count.format(hashes.length)} in bucket)
      </span>
    ) : (
      <span className="crypto-badge crypto-badge-fail">
        ✕ card hash absent ({count.format(hashes.length)} in bucket)
      </span>
    )
  ) : null;

  const prefixPart = auth.hashHex.slice(0, auth.prefix.length);
  const restPart = auth.hashHex.slice(auth.prefix.length);
  const algStr = typeof jwsHeader?.alg === "string" ? jwsHeader.alg : auth.algName;

  return (
    <>
      <dl className="crypto-dl">
        <div>
          <dt>Authentication wrapper</dt>
          <dd>
            <code>0x80 0x00 0x01</code> · Hash-listed card
            {localDemo && (
              <>
                {" "}
                <span className="crypto-badge crypto-badge-muted">local browser demo bucket</span>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Issuer</dt>
          <dd>
            <code>{auth.issuer}</code>
          </dd>
        </div>
        <div>
          <dt>Algorithm &amp; Key</dt>
          <dd>
            <code>{algStr}</code>
            {sigBytes ? ` (${count.format(sigBytes)} B sig)` : ""}
            {kid && (
              <>
                {" "}
                · <code>kid</code>: <code>{kid}</code>
              </>
            )}
            {engine && (
              <>
                {" "}
                · Engine: <strong>{engine}</strong>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>16-byte salt</dt>
          <dd>
            <code>{auth.saltHex}</code>
          </dd>
        </div>
        <div>
          <dt>Hash calculation</dt>
          <dd>
            <code>SHA-256(&quot;shc2-hash-v1\0&quot; || salt || inner)</code>
          </dd>
        </div>
        <div>
          <dt>Salted card hash</dt>
          <dd>
            <code>
              <mark className="crypto-prefix">{prefixPart}</mark>
              {restPart}
            </code>{" "}
            {hashBadge}
          </dd>
        </div>
        <div>
          <dt>Bucket URL</dt>
          <dd>
            <code>{auth.bucketUrl}</code> {auth.prefix ? "(prefix 0x" + auth.prefix + ")" : "(full list)"}
          </dd>
        </div>
        <div>
          <dt>Specification</dt>
          <dd>
            <a href="../spec/auth/">Authentication specification →</a>
          </dd>
        </div>
      </dl>
      {jwsHeader && <CryptoPreBlock title="Bucket JWS Protected Header" obj={jwsHeader} />}
      {payload && <CryptoPreBlock title="Bucket Payload" obj={payload} badge={payloadBadge} />}
    </>
  );
}

function HashListInspect({
  auth,
  suppressPositive = false,
}: {
  auth: HashListedAuthStatus;
  suppressPositive?: boolean;
}) {
  return (
    <details className="crypto-inspect">
      <summary>
        Crypto<span className="pill-long"> details</span>
      </summary>
      <div className="crypto-inspect-body">
        <HashListInspectBody auth={auth} suppressPositive={suppressPositive} />
      </div>
    </details>
  );
}

export function Shc2DownloadLink({
  rawBytes,
  filename,
}: {
  rawBytes: Uint8Array;
  filename: string;
}) {
  const blobUrlRef = useRef<string | null>(null);
  return (
    <a
      className="button small crypto-download-btn"
      data-shc2-download
      href="#"
      download={filename}
      onClick={(e) => {
        if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
        const url = URL.createObjectURL(
          new Blob([new Uint8Array(rawBytes)], { type: "application/shc2" }),
        );
        blobUrlRef.current = url;
        e.currentTarget.href = url;
      }}
    >
      Download .shc2
    </a>
  );
}

function LinkedFileInspect({
  file,
  resolved,
  shlink,
  card,
  outerHashList,
  suppressPositive = false,
}: {
  file: ResolvedLinkedFile;
  resolved: ResolvedShlinkResult;
  shlink?: EmbeddedLink;
  card?: CardInfo | null;
  outerHashList?: HashListedAuthStatus;
  suppressPositive?: boolean;
}) {
  const shc2 = file.remoteShc2;
  const jweEnc = typeof file.jweHeader?.enc === "string" ? file.jweHeader.enc : "A256GCM";
  const jweZip = typeof file.jweHeader?.zip === "string" ? file.jweHeader.zip : undefined;
  const jweTransport = jweZip ? `${jweEnc}/${jweZip}` : jweEnc;
  const formatText = shc2
    ? `SHL JWE (${jweTransport}) → Signed application/shc2`
    : file.hashListAuth
      ? `SHL JWE (${jweTransport}) → Hash-listed application/shc2`
      : file.sourceKind === "shc2"
        ? `SHL JWE (${jweTransport}) → Unsigned application/shc2`
        : `SHL JWE (${jweTransport}) → ${file.contentType}`;

  const algStr = shc2
    ? `${shc2.algName} (alg_id ${shc2.algId} · ${shc2.postQuantum ? "post-quantum" : "classical (not quantum-safe)"} · ${count.format(shc2.sigBytes)} B)`
    : "";
  const engine = file.engine ?? shc2?.engine ?? null;
  const noPositive = suppressPositive || file.trust.loud;

  const sigBadge = shc2 ? (
    shc2.sigValid ? (
      noPositive ? (
        <span className="crypto-badge crypto-badge-muted">signature matched issuer key</span>
      ) : (
        <span className="crypto-badge crypto-badge-ok">✓ signature valid</span>
      )
    ) : shc2.status === "bad-sig" ? (
      <span className="crypto-badge crypto-badge-fail">
        ✕ {shc2.reason ?? "signature mismatch"}
      </span>
    ) : (
      <span className="crypto-badge crypto-badge-warn">
        ! {shc2.reason ?? "signature unchecked"}
      </span>
    )
  ) : null;

  const signedBinds = shc2?.bindsSha256Hex;
  const expectedBinds = shc2?.expectedBindsSha256Hex;

  const bindingBadge =
    shc2?.previewBound === true && !noPositive ? (
      <span className="crypto-badge crypto-badge-ok">✓ bound to this card</span>
    ) : shc2?.previewBound === true ? (
      <span className="crypto-badge crypto-badge-muted">matches scanned card hash</span>
    ) : shc2?.previewBound === false ? (
      <span className="crypto-badge crypto-badge-fail">
        {signedBinds ? "✕ bound to a different card" : "✕ not bound (missing binds_sha256)"}
      </span>
    ) : signedBinds ? (
      <span className="crypto-badge crypto-badge-muted">bind_kind 0x01</span>
    ) : (
      <span className="crypto-badge crypto-badge-muted">standalone (bind_kind 0x00)</span>
    );

  const downloadFilename = shc2DownloadFilename(
    shlink,
    card,
    file.index,
    resolved.resolvedFiles.length,
  );

  const envelopeSummary = shc2
    ? {
        wrapper: "0x80 0x00 0x02 (signed card)",
        algId: shc2.algId,
        alg: shc2.algName,
        postQuantum: shc2.postQuantum,
        keyRef:
          shc2.keyRefKind === "iss-kid"
            ? { kind: "iss-kid", iss: shc2.issuer, kidPrefix: shc2.kidPrefixHex }
            : { kind: "key-hint", hint: shc2.kidPrefixHex },
        bindKind: shc2.bindKind === BIND_TO_CARD ? "0x01 (bound to card)" : "0x00 (standalone)",
        ...(shc2.bindsSha256Hex ? { binds_sha256: shc2.bindsSha256Hex } : {}),
        signatureBytes: shc2.sigBytes,
        signaturePreview: shc2.sigHexPreview,
        innerBodyBytes: shc2.innerBodyBytes,
        totalCardBytes: shc2.cardBytes,
        ...(file.remoteCodecName
          ? {
              innerCodec:
                file.remoteCodecId != null
                  ? `${file.remoteCodecName} (registered id ${file.remoteCodecId})`
                  : `${file.remoteCodecName} (hash-addressed)`,
            }
          : {}),
      }
    : null;

  return (
    <details className="crypto-inspect">
      <summary>
        Crypto<span className="pill-long"> &amp; link details</span>
      </summary>
      <div className="crypto-inspect-body">
        {file.shc2RawBytes && (
          <div className="crypto-actions">
            <Shc2DownloadLink rawBytes={file.shc2RawBytes} filename={downloadFilename} />
            <span className="crypto-download-meta">
              {count.format(file.shc2RawBytes.length)} B · <code>{downloadFilename}</code>
            </span>
          </div>
        )}
        <dl className="crypto-dl">
          <div>
            <dt>Format</dt>
            <dd>
              <code>{formatText}</code>
              {resolved.localDemoShl && (
                <>
                  {" "}
                  <span className="crypto-badge crypto-badge-muted">local browser demo link</span>
                </>
              )}
            </dd>
          </div>
          {file.remoteCodecName && (
            <div>
              <dt>Inner codec</dt>
              <dd>
                <code>{file.remoteCodecName}</code>{" "}
                {file.remoteCodecId != null ? (
                  <>
                    (registered id <code>{file.remoteCodecId}</code>)
                  </>
                ) : (
                  <>
                    (hash-addressed
                    {file.remoteCodecSha256 && (
                      <>
                        {" "}
                        · <code>{file.remoteCodecSha256.slice(0, 12)}…</code>
                      </>
                    )}
                    )
                  </>
                )}
              </dd>
            </div>
          )}
          {shc2 && (
            <div>
              <dt>Algorithm &amp; Key</dt>
              <dd>
                <code>{algStr}</code>
                {engine && (
                  <>
                    {" "}
                    · Engine: <strong>{engine}</strong>
                  </>
                )}
                {sigBadge && <> {sigBadge}</>}
                {(shc2.issuer || shc2.kid) && (
                  <>
                    <br />
                    {shc2.issuer && (
                      <>
                        <code>iss</code>: <code>{shc2.issuer}</code>
                      </>
                    )}
                    {shc2.issuer && shc2.kid && " · "}
                    {shc2.kid && (
                      <>
                        <code>kid</code>: <code>{shc2.kid}</code>
                      </>
                    )}
                  </>
                )}
              </dd>
            </div>
          )}
          {shc2 && (
            <div>
              <dt>
                Card binding (<code>binds_sha256</code>)
              </dt>
              <dd>
                <div className="crypto-binding">
                  <div className="crypto-binding-row">
                    <span className="crypto-binding-k">
                      Signed <code>binds_sha256</code>
                    </span>
                    <span className="crypto-binding-v">
                      {signedBinds ? <code>{signedBinds}</code> : <em>absent (bind_kind 0x00)</em>}
                    </span>
                  </div>
                  <div className="crypto-binding-row">
                    <span className="crypto-binding-k">Scanned card body hash</span>
                    <span className="crypto-binding-v">
                      {expectedBinds ? (
                        <code>{expectedBinds}</code>
                      ) : (
                        <em>n/a (no scanned card)</em>
                      )}
                    </span>
                  </div>
                  <div className="crypto-binding-status">{bindingBadge}</div>
                </div>
              </dd>
            </div>
          )}
          <div>
            <dt>Specification</dt>
            <dd>
              <a href="../spec/auth/">Authentication &amp; linked records specification →</a>
            </dd>
          </div>
        </dl>
        {file.jweHeader && (
          <CryptoPreBlock title="SHL JWE Protected Header" obj={file.jweHeader} />
        )}
        {envelopeSummary && (
          <CryptoPreBlock
            title="Signed Card Wrapper Summary"
            obj={envelopeSummary}
            badge={sigBadge}
          />
        )}
        {file.hashListAuth && (
          <div className="crypto-subsection">
            <h3 className="crypto-sub-h">Linked Card Hash List</h3>
            <HashListInspectBody auth={file.hashListAuth} suppressPositive={noPositive} />
          </div>
        )}
        {outerHashList && (
          <div className="crypto-subsection">
            <h3 className="crypto-sub-h">Scanned Card Hash List</h3>
            <HashListInspectBody auth={outerHashList} suppressPositive={noPositive} />
          </div>
        )}
      </div>
    </details>
  );
}

/* ---------- Provenance row (row 1 of the unified provenance & linked-chart bar) ---------- */

type TrustTone = "verified" | "warn" | "failed";

const PILL_CLASS: Record<TrustTone, string> = {
  verified: "prov-pill prov-pill-ok",
  warn: "prov-pill prov-pill-warn",
  failed: "prov-pill prov-pill-fail",
};
const PILL_GLYPH: Record<TrustTone, string> = { verified: "✓", warn: "!", failed: "✕" };

/**
 * One compact provenance row: status pill, issuer, algorithm chip and engine on one line, the
 * `Crypto details` disclosure and lab actions at the right, an optional note below. Failures keep
 * `role="alert"` and the loud classes; everything else is a calm `role="status"`.
 */
function TrustRow({
  tone,
  pill,
  pillShort,
  title,
  srTitle,
  issuer,
  chip,
  meta,
  note,
  actions,
  inspect,
}: {
  tone: TrustTone;
  pill: string;
  /** Shorter pill wording for a phone (e.g. "Verified" for "Verified issuer"). */
  pillShort?: string;
  /** Visible plain-language headline (failures and cautions). */
  title?: React.ReactNode;
  /** The full status sentence for assistive tech when the row shows only the compact form. */
  srTitle?: string;
  issuer?: string;
  chip?: React.ReactNode;
  meta?: React.ReactNode;
  note?: React.ReactNode;
  actions?: React.ReactNode;
  inspect?: React.ReactNode;
}) {
  const loud = tone === "failed";
  return (
    <div
      className={`trust-banner trust-${tone}${loud ? " trust-loud" : ""}`}
      role={loud ? "alert" : "status"}
      id="trust-banner"
    >
      <div className="trust-main">
        <span className={PILL_CLASS[tone]}>
          <span aria-hidden="true">{PILL_GLYPH[tone]}</span>{" "}
          {pillShort ? (
            <>
              <span className="pill-long">{pill}</span>
              <span className="pill-short">{pillShort}</span>
            </>
          ) : (
            pill
          )}
        </span>
        {srTitle && <span className="sr">{srTitle}</span>}
        {title && <span className="trust-title">{title}</span>}
        {issuer && <span className="prov-issuer">{issuer}</span>}
        {chip}
        {meta && <span className="trust-meta">{meta}</span>}
      </div>
      {inspect}
      {actions && <div className="trust-actions">{actions}</div>}
      {note && <p className="trust-note">{note}</p>}
    </div>
  );
}

function TamperButton({ onTamper }: { onTamper?: () => void }) {
  if (!onTamper) return null;
  return (
    <button
      type="button"
      className="small tamper-btn"
      onClick={onTamper}
      title="Flip one bit of this card and re-open it, to watch verification fail"
    >
      Tamper 1 bit
    </button>
  );
}

function ResetTamperButton() {
  return (
    <button
      type="button"
      className="small reset-tamper-btn"
      title="Go back to the previous card"
      aria-label="Reset tamper: go back to the previous card"
      onClick={() => history.back()}
    >
      ↺ Reset tamper
    </button>
  );
}

const NOT_RELIABLE = "Do not rely on this record. Its contents are shown below for inspection only.";

export function CardAuthBanner({
  auth,
  shlink,
  offlineBundle,
  sourceKind,
  onTamper,
}: {
  auth: AuthStatus;
  shlink?: EmbeddedLink;
  offlineBundle: any | null;
  sourceKind: Source["kind"];
  onTamper?: () => void;
}) {
  if (auth.kind === "signed-ok") {
    return (
      <TrustRow
        tone="verified"
        pill="Signature verified"
        pillShort="Verified"
        srTitle={stripPostureSuffix(auth.label, auth.algName)}
        issuer={displayIssuer(auth.issuer)}
        chip={<AlgPostureBadge algName={auth.algName} postQuantum={auth.postQuantum} />}
        meta={<>Signed inline · Check issuer trust separately</>}
        inspect={<SignedCardInspect auth={auth} />}
        actions={<TamperButton onTamper={onTamper} />}
      />
    );
  }

  if (auth.kind === "signed-invalid") {
    return (
      <TrustRow
        tone="failed"
        pill="Verification failed"
        title={auth.label}
        chip={<AlgPostureBadge algName={auth.algName} postQuantum={auth.postQuantum} />}
        meta={
          <>
            Claimed issuer: <code>{displayIssuer(auth.issuer)}</code> · {auth.reason}
          </>
        }
        note={NOT_RELIABLE}
        inspect={<SignedCardInspect auth={auth} />}
        actions={<ResetTamperButton />}
      />
    );
  }

  if (auth.kind === "signed-unchecked") {
    return (
      <TrustRow
        tone="warn"
        pill="Not verified"
        title={auth.label}
        meta={
          <>
            Claimed issuer: <code>{displayIssuer(auth.issuer)}</code> · {auth.reason}
          </>
        }
        inspect={<SignedCardInspect auth={auth} />}
      />
    );
  }

  if (auth.kind === "hash-listed-ok") {
    const isLinkOnly = Boolean(shlink && !offlineBundle);
    return (
      <TrustRow
        tone="verified"
        pill="Signature verified"
        pillShort="Verified"
        srTitle={auth.label}
        issuer={displayIssuer(auth.issuer)}
        chip={<AlgPostureBadge algName={auth.algName} postQuantum={auth.postQuantum} />}
        meta={
          <>
            Hash-listed · Check issuer trust separately
            {auth.localDemoBucket ? " · local browser demo list" : ""}
            {auth.bucketPayload && (
              <span className="trust-snapshot">
                Snapshot {new Date(auth.bucketPayload.iat * 1000).toUTCString()}. Later revocations may be missing.
              </span>
            )}
          </>
        }
        note={
          isLinkOnly
            ? "The embedded link address and decryption key were verified on the issuer's signed list before fetching."
            : undefined
        }
        inspect={<HashListInspect auth={auth} />}
        actions={<TamperButton onTamper={onTamper} />}
      />
    );
  }

  if (auth.kind === "hash-listed-offline" || auth.kind === "hash-listed-unchecked") {
    return (
      <TrustRow
        tone="warn"
        pill="Not verified"
        title={auth.label}
        meta={
          <>
            Issuer: <code>{displayIssuer(auth.issuer)}</code> · {auth.reason}
          </>
        }
        inspect={<HashListInspect auth={auth} />}
      />
    );
  }

  if (auth.kind === "hash-listed-revoked" || auth.kind === "hash-listed-failed") {
    const revoked = auth.kind === "hash-listed-revoked";
    return (
      <TrustRow
        tone="failed"
        pill={revoked ? "Revoked by issuer" : "Verification failed"}
        title={auth.label}
        meta={
          <>
            Issuer: <code>{displayIssuer(auth.issuer)}</code> · {auth.reason}
            {auth.localDemoBucket ? " · local browser demo list" : ""}
          </>
        }
        note={
          revoked
            ? `This card has been revoked by its issuer. ${NOT_RELIABLE}`
            : `The issuer does not vouch for this card. ${NOT_RELIABLE}`
        }
        inspect={<HashListInspect auth={auth} suppressPositive />}
        actions={revoked ? undefined : <ResetTamperButton />}
      />
    );
  }

  if (sourceKind === "shc2" || sourceKind === "alias" || sourceKind === "sample") {
    const baseLabel = auth.label.replace(/\.$/, "");
    return (
      <div className="trust-pill" id="trust-banner">
        <span className="trust-dot" aria-hidden="true" />
        <span>
          {shlink
            ? `${baseLabel}. Open the linked record below to check if the full record is signed.`
            : auth.label}
        </span>
      </div>
    );
  }

  return null;
}

export function TrustBanner({
  state,
  onTamper,
}: {
  state: ActiveRecordState;
  onTamper: () => void;
}) {
  const { auth, shlink, bundle: offlineBundle, card } = state.record;
  const { resolvedShlink, viewMode, source } = state;
  const file = activeLinkedFile(resolvedShlink);

  const showLinked =
    (viewMode === "remote" && resolvedShlink && file) ||
    (viewMode === "offline" &&
      resolvedShlink &&
      file?.trust.kind === "linked-signed-bound" &&
      !auth.loud);

  if (!showLinked || !resolvedShlink || !file) {
    return (
      <CardAuthBanner
        auth={auth}
        shlink={shlink}
        offlineBundle={offlineBundle}
        sourceKind={source.kind}
        onTamper={onTamper}
      />
    );
  }

  const outerHashList =
    auth.kind === "hash-listed-ok" ||
    auth.kind === "hash-listed-offline" ||
    auth.kind === "hash-listed-unchecked" ||
    auth.kind === "hash-listed-failed" ||
    auth.kind === "hash-listed-revoked"
      ? auth
      : undefined;
  const overallLoud = auth.loud || file.trust.loud;
  const issuer = file.remoteShc2?.issuer ?? file.hashListAuth?.issuer;

  const metaBits = (
    <>
      {file.engine && <>Verified via {file.engine}</>}
      {file.remoteCodecName && (
        <>
          {file.engine ? " · " : ""}Codec <code>{file.remoteCodecName}</code>
        </>
      )}
      {resolvedShlink.localDemoShl && " · local browser demo link"}
      {file.trust.reason && file.trust.trustLevel !== "positive" && ` · ${file.trust.reason}`}
    </>
  );

  const inspect = (
    <LinkedFileInspect
      file={file}
      resolved={resolvedShlink}
      shlink={shlink}
      card={card}
      outerHashList={outerHashList}
      suppressPositive={overallLoud}
    />
  );

  const chip =
    file.trust.algName !== undefined && file.trust.postQuantum !== undefined ? (
      <AlgPostureBadge algName={file.trust.algName} postQuantum={file.trust.postQuantum} />
    ) : undefined;

  if (auth.loud && !file.trust.loud) {
    return (
      <TrustRow
        tone="failed"
        pill="Scanned card failed"
        title={auth.label}
        meta={
          <>
            The QR card that carried this link failed verification. Linked record: {file.trust.label}
            {issuer ? (
              <>
                {" "}
                · Issuer <code>{displayIssuer(issuer)}</code>
              </>
            ) : null}
          </>
        }
        note={NOT_RELIABLE}
        inspect={inspect}
      />
    );
  }

  if (file.trust.loud) {
    return (
      <TrustRow
        tone="failed"
        pill="Linked record failed"
        title={file.trust.label}
        issuer={issuer ? displayIssuer(issuer) : undefined}
        meta={metaBits}
        note={NOT_RELIABLE}
        inspect={inspect}
      />
    );
  }

  if (file.trust.trustLevel === "positive") {
    return (
      <TrustRow
        tone="verified"
        pill="Verified linked record"
        pillShort="Verified"
        srTitle={stripPostureSuffix(file.trust.label, file.trust.algName)}
        issuer={issuer ? displayIssuer(issuer) : undefined}
        chip={chip}
        meta={metaBits}
        note={
          file.trust.kind === "linked-signed-bound"
            ? `Its signature ties it to this exact QR card, so both came from the same issuer.${
                file.trust.detail && file.trust.postQuantum === false ? ` ${file.trust.detail}` : ""
              }`
            : undefined
        }
        inspect={inspect}
      />
    );
  }

  return (
    <TrustRow
      tone="warn"
      pill="Linked record not verified"
      title={file.trust.label}
      issuer={issuer ? displayIssuer(issuer) : undefined}
      meta={metaBits}
      inspect={inspect}
    />
  );
}
