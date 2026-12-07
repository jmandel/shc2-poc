/**
 * trust-ui.ts — D2 trust banners, cryptographic wrapper & RemoteShc2Info inspection UI,
 * embedded SMART Health Link fetch/toggle panels, and multi-domain plugin tab strips.
 *
 * Security invariants:
 *  - Every untrusted string is escaped with canonical `esc()` from `site/shared/html.ts`.
 *  - Zero inline event-handler attributes (all actions use delegated `data-*` / `#id` hooks).
 *  - Loud failure states never display positive trust badges or wording.
 */
import { esc } from "../../site/shared/html.ts";
import { bundleResources, ccLabel, fmtDate } from "./plugins/shared.ts";
import type { EmbeddedLink } from "../../src/host.ts";
import {
  BIND_TO_CARD,
  displayIssuer,
  type AuthStatus,
  type HashListedAuthStatus,
  type SignedAuthStatus,
} from "./auth-check.ts";
import {
  isSyntheticPlaceholderShlink,
  type ResolvedLinkedFile,
  type ResolvedShlinkResult,
} from "./shl-resolve.ts";
import type { CardInfo, LoadedRecord, Source } from "./load.ts";
import type { ResolvedPlugin } from "./renderers.ts";

const count = new Intl.NumberFormat("en-US");

/** Viewer UI state wrapping the active `LoadedRecord` and any resolved embedded SHL state. */
export interface ActiveRecordState {
  source: Source;
  record: LoadedRecord;
  resolvedShlink: ResolvedShlinkResult | null;
  viewMode: "offline" | "remote";
  activePluginId: string | null;
  shlLoading: boolean;
  shlError: string | null;
}

export function activeLinkedFile(resolved: ResolvedShlinkResult | null): ResolvedLinkedFile | null {
  if (!resolved || resolved.resolvedFiles.length === 0) return null;
  return resolved.resolvedFiles[resolved.activeIndex] ?? resolved.resolvedFiles[0] ?? null;
}

const SUBSETTED_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";

/** Returns true when a FHIR Bundle carries the standard `SUBSETTED` meta.tag. */
export function isSubsettedBundle(bundle: any): boolean {
  const tags = bundle?.meta?.tag;
  if (!Array.isArray(tags)) return false;
  return tags.some(
    (t: any) => t?.code === "SUBSETTED" && (!t?.system || t.system === SUBSETTED_SYSTEM),
  );
}

/**
 * Generic viewer-shell notice rendered for any FHIR Bundle carrying `Bundle.meta.tag = SUBSETTED`
 * (works uniformly across all clinical plugins, generic FHIR view, and pasted Bundles).
 */
export function subsettedBannerHtml(bundle: any, opts: { hasLinkedRecord?: boolean } = {}): string {
  if (!isSubsettedBundle(bundle)) return "";
  const followUp = opts.hasLinkedRecord
    ? " Use the linked record above or the source EHR for the complete record."
    : " Check the source EHR for the complete record.";
  return `<div class="subsetted-banner" role="status">
  <span class="tag subsetted-pill">SUBSETTED</span>
  <span>This Bundle is marked <code>SUBSETTED</code>: some entries or details from the source record may have been omitted or summarized.${followUp}</span>
</div>`;
}

/**
 * Generic viewer-shell safety & privacy callouts extracted directly from FHIR `Flag`
 * and `Consent` (`provision.type === "deny"`) resources so active alerts and access
 * restrictions are never silently dropped in any clinical plugin or Universal FHIR view.
 */
export function bundleSafetyBannersHtml(
  bundle: any,
  opts: { skipFlags?: boolean; skipDenyConsents?: boolean; directivesHref?: string } = {},
): string {
  if (!bundle || typeof bundle !== "object") return "";
  const parts: string[] = [];

  if (!opts.skipFlags) {
    const activeFlags = bundleResources(bundle, "Flag").filter((f) => {
      const st = String(f.status ?? "").toLowerCase();
      return st !== "inactive" && st !== "entered-in-error";
    });
    if (activeFlags.length > 0) {
      const items = activeFlags
        .map((f) => {
          const text = ccLabel(f.code, "Clinical alert");
          const cat = Array.isArray(f.category) && f.category.length ? ccLabel(f.category[0]) : "";
          const period = f.period?.start ? fmtDate(f.period.start) : "";
          const suffix = [cat, period ? `since ${period}` : ""].filter(Boolean).join(" · ");
          return `<li><strong>${esc(text)}</strong>${suffix ? ` <span class="safety-meta">(${esc(suffix)})</span>` : ""}</li>`;
        })
        .join("");
      parts.push(`<div class="safety-flag-banner" role="alert">
  <div class="safety-banner-head"><span class="tag safety-flag-pill">CLINICAL ${activeFlags.length === 1 ? "FLAG" : `FLAGS (${activeFlags.length})`}</span></div>
  <ul class="safety-list">${items}</ul>
</div>`);
    }
  }

  if (!opts.skipDenyConsents) {
    const denyConsents = bundleResources(bundle, "Consent").filter((c) => {
      const st = String(c.status ?? "").toLowerCase();
      return (
        st !== "inactive" &&
        st !== "entered-in-error" &&
        String(c.provision?.type ?? "").toLowerCase() === "deny"
      );
    });
    if (denyConsents.length > 0) {
      const labels = denyConsents.map((c) => {
        const purposes = Array.isArray(c.provision?.purpose)
          ? c.provision.purpose.map((p: any) => String(p?.display || p?.code || "")).filter(Boolean)
          : [];
        const actions = Array.isArray(c.provision?.action)
          ? c.provision.action.map((a: any) => ccLabel(a)).filter(Boolean)
          : [];
        const cat = Array.isArray(c.category) && c.category.length ? ccLabel(c.category[0]) : "Consent restriction";
        return purposes.length ? purposes.join(", ") : actions.length ? actions.join(", ") : cat;
      });
      const link = opts.directivesHref ? ` — <a href="${esc(opts.directivesHref)}">see directives</a>` : "";
      parts.push(`<div class="safety-deny-banner" role="note">
  <span class="tag safety-deny-pill">⊘ RESTRICTIONS / DENY (${denyConsents.length})</span>
  <span>${labels.map(esc).join(" · ")}${link}</span>
</div>`);
    }
  }

  return parts.join("\n");
}

/**
 * Automatically builds a `<nav class="jump">` bar when a rendered view contains `>= 4`
 * top-level `<section id="..."><h2>...</h2>` blocks and does not already render its own jump nav.
 */
export function autoSectionJumpNavHtml(html: string): string {
  if (html.includes('<nav class="jump"') || html.includes("class=\"jump ")) return "";
  const re = /<section\b[^>]*\bid="([^"]+)"[^>]*>\s*<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  const items: { id: string; label: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const id = m[1]!;
    const label = m[2]!.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (id && label) items.push({ id, label });
  }
  if (items.length < 4) return "";
  const links = items.map((it) => `<a href="#${esc(it.id)}" data-jump>${esc(it.label)}</a>`).join("");
  return `<nav class="jump" aria-label="Jump to section">${links}</nav>`;
}

export function isViewingLoud(state: ActiveRecordState): boolean {
  if (state.record.auth.loud) return true;
  if (state.viewMode === "remote") {
    const file = activeLinkedFile(state.resolvedShlink);
    if (file?.trust.loud) return true;
  }
  return false;
}

function fmtExpDate(exp?: number): string {
  if (exp == null || !Number.isFinite(exp)) return "";
  try {
    return new Date(exp * 1000).toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return String(exp);
  }
}

/* ---------- Cryptographic Wrapper & Signature Inspector ---------- */

export function shc2DownloadFilename(
  shlink?: EmbeddedLink,
  card?: CardInfo | null,
  fileIndex = 0,
  totalFiles = 1,
): string {
  const suffix = totalFiles > 1 ? `-${fileIndex + 1}` : "";
  if (shlink?.url) {
    try {
      const path = new URL(shlink.url).pathname;
      const seg = path.split("/").filter(Boolean).pop() ?? "";
      const stem = seg.replace(/\.(jwe|json|shc2)$/i, "");
      const clean = stem.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
      if (clean) return `${clean}${suffix}.shc2`;
    } catch {
      // fall through to label/codec slug
    }
  }
  const fallback = (shlink?.label ?? card?.codecName ?? "record")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${fallback || "record"}${suffix}.shc2`;
}

function cryptoPreBlock(title: string, obj: unknown, badgeHtml = ""): string {
  return `<div class="crypto-block">
<div class="crypto-block-head">
  <span class="crypto-block-label">${esc(title)}</span>
  ${badgeHtml}
</div>
<pre class="crypto-pre" tabindex="0"><code>${esc(JSON.stringify(obj, null, 2))}</code></pre>
</div>`;
}

function stripPostureSuffix(label: string, algName?: string): string {
  if (!algName) return label;
  return label.replace(
    new RegExp(`\\s*\\(${algName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*·\\s*[^)]+\\)\\s*$`),
    "",
  );
}

function algPostureBadgeHtml(algName: string, postQuantum: boolean): string {
  return postQuantum
    ? `<span class="crypto-badge crypto-badge-pq">${esc(algName)} · post-quantum</span>`
    : `<span class="crypto-badge crypto-badge-transitional">${esc(algName)} · classical transitional</span>`;
}

export function signedCardInspectHtml(auth: SignedAuthStatus): string {
  const posture = auth.postQuantum ? "post-quantum" : "classical transitional";
  const keyRefDesc =
    auth.keyRefKind === "iss-kid"
      ? `<code>iss-kid</code> (<code>0x00</code>) · issuer <code>${esc(auth.issuer)}</code> · 8-byte kidPrefix <code>0x${esc(auth.kidPrefixHex)}</code>`
      : `<code>key-hint</code> (<code>0x01</code>) · 8-byte keyHint <code>0x${esc(auth.kidPrefixHex)}</code>`;
  const bindDesc =
    auth.bindKind === BIND_TO_CARD && auth.bindsSha256Hex
      ? `<code>0x01</code> (bound to card) · <code>binds_sha256</code> <code>${esc(auth.bindsSha256Hex)}</code>`
      : `<code>0x00</code> (standalone)`;
  const statusBadge =
    auth.kind === "signed-ok"
      ? `<span class="crypto-badge crypto-badge-ok">✓ signature valid</span>`
      : auth.kind === "signed-invalid"
        ? `<span class="crypto-badge crypto-badge-fail">✕ ${esc(auth.reason)}</span>`
        : `<span class="crypto-badge crypto-badge-warn">! ${esc(auth.reason)}</span>`;

  return `<details class="crypto-inspect">
<summary>Inspect authentication wrapper</summary>
<div class="crypto-inspect-body">
  <dl class="crypto-dl">
    <div><dt>Authentication wrapper</dt><dd><code>0x80 0x00 0x02</code> · Signed card (checked before codec decode) ${statusBadge}</dd></div>
    <div><dt>Algorithm</dt><dd><code>${esc(auth.algName)}</code> (<code>alg_id ${auth.algId}</code> · ${posture} · ${count.format(auth.sigBytes)} B)${auth.engine ? ` · Engine: <strong>${esc(auth.engine)}</strong>` : ""}</dd></div>
    <div><dt>Key reference</dt><dd>${keyRefDesc}${auth.kid ? `<br>Matched JWKS <code>kid</code>: <code>${esc(auth.kid)}</code>` : ""}</dd></div>
    <div><dt>Card binding</dt><dd>${bindDesc}</dd></div>
    <div><dt>Signature</dt><dd><strong>${count.format(auth.sigBytes)} B</strong> · <code>${esc(auth.sigHexPreview)}</code></dd></div>
    <div><dt>Signed input</dt><dd><code>"shc2-sig-v1\\0" || alg_id || key_ref || bind || inner</code> (${count.format(auth.sigInputBytes)} B total; ${count.format(auth.innerBodyBytes)} B inner card body)</dd></div>
    <div><dt>Specification</dt><dd><a href="../reference/signing/">Authentication specification →</a></dd></div>
  </dl>
</div>
</details>`;
}

export function hashListInspectBodyHtml(auth: HashListedAuthStatus, suppressPositive = false): string {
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

  let hashBadge = "";
  if (auth.kind === "hash-listed-offline") {
    hashBadge = `<span class="crypto-badge crypto-badge-warn">offline</span>`;
  } else if (auth.kind === "hash-listed-unchecked") {
    hashBadge = `<span class="crypto-badge crypto-badge-warn">! ${esc(auth.reason)}</span>`;
  } else if (inRevoked || auth.kind === "hash-listed-revoked") {
    hashBadge = `<span class="crypto-badge crypto-badge-fail">✕ listed in revoked[]</span>`;
  } else if (inHashes && auth.kind === "hash-listed-ok" && !suppressPositive) {
    hashBadge = `<span class="crypto-badge crypto-badge-ok">✓ listed in hashes[]</span>`;
  } else if (inHashes) {
    hashBadge = `<span class="crypto-badge crypto-badge-warn">in hashes[]${auth.kind === "hash-listed-failed" ? ` (${esc(auth.reason)})` : ""}</span>`;
  } else {
    hashBadge = `<span class="crypto-badge crypto-badge-fail">✕ absent from hashes[]</span>`;
  }

  const prefixPart = auth.hashHex.slice(0, auth.prefix.length);
  const restPart = auth.hashHex.slice(auth.prefix.length);
  const algStr = typeof jwsHeader?.alg === "string" ? jwsHeader.alg : auth.algName;
  const algDetail = [
    `<code>${esc(algStr)}</code>${sigBytes ? ` (${count.format(sigBytes)} B sig)` : ""}`,
    ...(kid ? [`<code>kid</code>: <code>${esc(kid)}</code>`] : []),
    ...(engine ? [`Engine: <strong>${esc(engine)}</strong>`] : []),
  ].join(" · ");

  let payloadNote = "";
  if (payload) {
    if (auth.kind === "hash-listed-unchecked") {
      payloadNote = `<span class="crypto-badge crypto-badge-warn">bucket signature unchecked (${count.format(hashes.length)} in bucket)</span>`;
    } else if (inRevoked || auth.kind === "hash-listed-revoked") {
      payloadNote = `<span class="crypto-badge crypto-badge-fail">✕ card hash in revoked[] (${count.format(revoked.length)} revoked)</span>`;
    } else if (inHashes && auth.kind === "hash-listed-ok" && !suppressPositive) {
      payloadNote = `<span class="crypto-badge crypto-badge-ok">✓ card hash listed (${count.format(hashes.length)} in bucket)</span>`;
    } else if (inHashes) {
      payloadNote = `<span class="crypto-badge crypto-badge-warn">card hash present (${count.format(hashes.length)} in bucket)</span>`;
    } else {
      payloadNote = `<span class="crypto-badge crypto-badge-fail">✕ card hash absent (${count.format(hashes.length)} in bucket)</span>`;
    }
  }

  const blocks = [
    jwsHeader ? cryptoPreBlock("Bucket JWS Protected Header", jwsHeader) : "",
    payload ? cryptoPreBlock("Bucket Payload", payload, payloadNote) : "",
  ]
    .filter(Boolean)
    .join("");

  return `<dl class="crypto-dl">
  <div><dt>Authentication wrapper</dt><dd><code>0x80 0x00 0x01</code> · Hash-listed card${localDemo ? ` <span class="crypto-badge crypto-badge-muted">local browser demo bucket</span>` : ""}</dd></div>
  <div><dt>Issuer</dt><dd><code>${esc(auth.issuer)}</code></dd></div>
  <div><dt>Algorithm &amp; Key</dt><dd>${algDetail}</dd></div>
  <div><dt>16-byte salt</dt><dd><code>${esc(auth.saltHex)}</code></dd></div>
  <div><dt>Hash calculation</dt><dd><code>SHA-256("shc2-hash-v1\\0" || salt || inner)</code></dd></div>
  <div><dt>Salted card hash</dt><dd><code><mark class="crypto-prefix">${esc(prefixPart)}</mark>${esc(restPart)}</code> ${hashBadge}</dd></div>
  <div><dt>Bucket URL</dt><dd><code>${esc(auth.bucketUrl)}</code> (prefix <code>0x${esc(auth.prefix)}</code>)</dd></div>
  <div><dt>Specification</dt><dd><a href="../reference/signing/">Authentication specification →</a></dd></div>
</dl>${blocks}`;
}

export function hashListInspectHtml(auth: HashListedAuthStatus, suppressPositive = false): string {
  return `<details class="crypto-inspect">
<summary>Inspect authentication wrapper</summary>
<div class="crypto-inspect-body">${hashListInspectBodyHtml(auth, suppressPositive)}</div>
</details>`;
}

export function linkedFileInspectHtml(
  file: ResolvedLinkedFile,
  resolved: ResolvedShlinkResult,
  shlink?: EmbeddedLink,
  card?: CardInfo | null,
  outerHashList?: HashListedAuthStatus,
  suppressPositive = false,
): string {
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

  const innerCodecHtml = file.remoteCodecName
    ? file.remoteCodecId != null
      ? `<code>${esc(file.remoteCodecName)}</code> (registered id <code>${file.remoteCodecId}</code>)`
      : `<code>${esc(file.remoteCodecName)}</code> (hash-addressed${file.remoteCodecSha256 ? ` · <code>${esc(file.remoteCodecSha256.slice(0, 12))}…</code>` : ""})`
    : "";

  const algStr = shc2
    ? `${shc2.algName} (alg_id ${shc2.algId} · ${shc2.postQuantum ? "post-quantum" : "classical transitional"} · ${count.format(shc2.sigBytes)} B)`
    : "";
  const engine = file.engine ?? shc2?.engine ?? null;
  const iss = shc2?.issuer;
  const kid = shc2?.kid;
  const noPositive = suppressPositive || file.trust.loud;

  const sigBadge = shc2
    ? shc2.sigValid
      ? noPositive
        ? `<span class="crypto-badge crypto-badge-muted">signature matched issuer key</span>`
        : `<span class="crypto-badge crypto-badge-ok">✓ signature valid</span>`
      : shc2.status === "bad-sig"
        ? `<span class="crypto-badge crypto-badge-fail">✕ ${esc(shc2.reason ?? "signature mismatch")}</span>`
        : `<span class="crypto-badge crypto-badge-warn">! ${esc(shc2.reason ?? "signature unchecked")}</span>`
    : "";

  const signedBinds = shc2?.bindsSha256Hex;
  const expectedBinds = shc2?.expectedBindsSha256Hex;

  let bindingBadge = `<span class="crypto-badge crypto-badge-muted">standalone (bind_kind 0x00)</span>`;
  if (shc2?.previewBound === true && !noPositive) {
    bindingBadge = `<span class="crypto-badge crypto-badge-ok">✓ bound to this card</span>`;
  } else if (shc2?.previewBound === true) {
    bindingBadge = `<span class="crypto-badge crypto-badge-muted">matches scanned card hash</span>`;
  } else if (shc2?.previewBound === false) {
    bindingBadge = signedBinds
      ? `<span class="crypto-badge crypto-badge-fail">✕ bound to a different card</span>`
      : `<span class="crypto-badge crypto-badge-fail">✕ not bound (missing binds_sha256)</span>`;
  } else if (signedBinds) {
    bindingBadge = `<span class="crypto-badge crypto-badge-muted">bind_kind 0x01</span>`;
  }

  const bindingHtml = `<div class="crypto-binding">
  <div class="crypto-binding-row"><span class="crypto-binding-k">Signed <code>binds_sha256</code></span><span class="crypto-binding-v">${signedBinds ? `<code>${esc(signedBinds)}</code>` : "<em>absent (bind_kind 0x00)</em>"}</span></div>
  <div class="crypto-binding-row"><span class="crypto-binding-k">Scanned card body hash</span><span class="crypto-binding-v">${expectedBinds ? `<code>${esc(expectedBinds)}</code>` : "<em>n/a (no scanned card)</em>"}</span></div>
  <div class="crypto-binding-status">${bindingBadge}</div>
</div>`;

  const downloadFilename = shc2DownloadFilename(shlink, card, file.index, resolved.resolvedFiles.length);
  const shc2BytesLen = file.shc2RawBytes?.length ?? 0;
  const downloadRow = file.shc2RawBytes
    ? `<div class="crypto-actions">
  <a class="button small crypto-download-btn" data-shc2-download href="#" download="${esc(downloadFilename)}">Download .shc2</a>
  <span class="crypto-download-meta">${count.format(shc2BytesLen)} B · <code>${esc(downloadFilename)}</code></span>
</div>`
    : "";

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

  const blocks = [
    file.jweHeader ? cryptoPreBlock("SHL JWE Protected Header", file.jweHeader) : "",
    envelopeSummary ? cryptoPreBlock("Signed Card Wrapper Summary", envelopeSummary, sigBadge) : "",
  ]
    .filter(Boolean)
    .join("");

  const linkedHashListSection = file.hashListAuth
    ? `<div class="crypto-subsection">
  <h3 class="crypto-sub-h">Linked Card Hash List</h3>
  ${hashListInspectBodyHtml(file.hashListAuth, noPositive)}
</div>`
    : "";

  const outerHashListSection = outerHashList
    ? `<div class="crypto-subsection">
  <h3 class="crypto-sub-h">Scanned Card Hash List</h3>
  ${hashListInspectBodyHtml(outerHashList, noPositive)}
</div>`
    : "";

  const algKeyDetails = [
    algStr ? `<code>${esc(algStr)}</code>` : "",
    engine ? `Engine: <strong>${esc(engine)}</strong>` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const issKeyLine = [
    iss ? `<code>iss</code>: <code>${esc(iss)}</code>` : "",
    kid ? `<code>kid</code>: <code>${esc(kid)}</code>` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return `<details class="crypto-inspect">
<summary>Inspect linked record &amp; wrapper</summary>
<div class="crypto-inspect-body">
  ${downloadRow}
  <dl class="crypto-dl">
    <div><dt>Format</dt><dd><code>${esc(formatText)}</code>${resolved.localDemoShl ? ` <span class="crypto-badge crypto-badge-muted">local browser demo link</span>` : ""}</dd></div>
    ${innerCodecHtml ? `<div><dt>Inner codec</dt><dd>${innerCodecHtml}</dd></div>` : ""}
    ${shc2 ? `<div><dt>Algorithm &amp; Key</dt><dd>${algKeyDetails}${sigBadge ? ` ${sigBadge}` : ""}${issKeyLine ? `<br>${issKeyLine}` : ""}</dd></div>` : ""}
    ${shc2 ? `<div><dt>Card binding (<code>binds_sha256</code>)</dt><dd>${bindingHtml}</dd></div>` : ""}
    <div><dt>Specification</dt><dd><a href="../reference/signing/">Authentication &amp; linked records specification →</a></dd></div>
  </dl>
  ${blocks}
  ${linkedHashListSection}
  ${outerHashListSection}
</div>
</details>`;
}

/* ---------- D2 Trust Banner (exact wording, loud non-dismissible treatment) ---------- */

export function cardAuthBannerHtml(
  auth: AuthStatus,
  shlink: EmbeddedLink | undefined,
  offlineBundle: any | null,
  sourceKind: Source["kind"],
): string {
  // Signed card: valid
  if (auth.kind === "signed-ok") {
    const posture = auth.postQuantum ? "post-quantum" : "classical transitional";
    const postureBadge = algPostureBadgeHtml(auth.algName, auth.postQuantum);
    const cleanTitle = stripPostureSuffix(auth.label, auth.algName);
    const bits = [
      `Algorithm: <code>${esc(auth.algName)}</code> (<code>alg_id ${auth.algId}</code> · ${posture} · ${count.format(auth.sigBytes)} B)`,
      ...(auth.kid ? [`kid <code>${esc(auth.kid.slice(0, 16))}…</code>`] : []),
      `Engine: <strong>${esc(auth.engine)}</strong>`,
      `Verified before codec decode`,
    ];
    return `<div class="trust-banner trust-verified" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✓</span>
  <div class="trust-text">
    <p class="trust-title">${esc(cleanTitle)} ${postureBadge}</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
    ${auth.detail ? `<p class="trust-note">${esc(auth.detail)}</p>` : ""}
  </div>
  <div class="trust-actions">
    <button type="button" class="small tamper-btn" data-tamper-card>Tamper 1 bit</button>
  </div>
</div>
${signedCardInspectHtml(auth)}
</div>`;
  }

  // Signed card: signature invalid (LOUD, non-dismissible)
  if (auth.kind === "signed-invalid") {
    const bits = [
      `Claimed issuer: <code>${esc(displayIssuer(auth.issuer))}</code>`,
      ...(auth.engine ? [`Engine: <strong>${esc(auth.engine)}</strong>`] : []),
      esc(auth.reason),
      `Checked before codec decode`,
    ];
    return `<div class="trust-banner trust-failed trust-loud" role="alert" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✕</span>
  <div class="trust-text">
    <p class="trust-title">${esc(auth.label)}</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
    <p class="trust-note">The decoded contents are shown below as untrusted for inspection only.</p>
  </div>
  <div class="trust-actions">
    <button type="button" class="small" data-history-back>← Back to previous card</button>
  </div>
</div>
${signedCardInspectHtml(auth)}
</div>`;
  }

  // Signed card: key not found / unsupported alg / unreachable (caution)
  if (auth.kind === "signed-unchecked") {
    const bits = [`Claimed issuer: <code>${esc(displayIssuer(auth.issuer))}</code>`, esc(auth.reason)];
    return `<div class="trust-banner trust-warn" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">!</span>
  <div class="trust-text">
    <p class="trust-title">${esc(auth.label)}</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
  </div>
</div>
${signedCardInspectHtml(auth)}
</div>`;
  }

  // Hash-listed card: on issuer's list (positive)
  if (auth.kind === "hash-listed-ok") {
    const isLinkOnly = Boolean(shlink && !offlineBundle);
    const postureBadge = algPostureBadgeHtml(auth.algName, auth.postQuantum);
    const bits = [
      `4-hex prefix <code>0x${esc(auth.prefix)}</code>`,
      ...(auth.kid ? [`kid <code>${esc(auth.kid.slice(0, 12))}…</code>`] : []),
      `Engine: <strong>${esc(auth.engine)}</strong>`,
      ...(auth.localDemoBucket ? [`local browser demo bucket`] : []),
    ];
    return `<div class="trust-banner trust-verified" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✓</span>
  <div class="trust-text">
    <p class="trust-title">${esc(auth.label)} ${postureBadge}</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
    ${isLinkOnly ? `<p class="trust-note">The embedded link URL, key, and label are listed in the issuer's signed hash list.</p>` : ""}
  </div>
  <div class="trust-actions">
    <button type="button" class="small tamper-btn" data-tamper-card>Tamper 1 bit</button>
  </div>
</div>
${hashListInspectHtml(auth)}
</div>`;
  }

  // Hash-listed card: unreachable / offline or unsupported bucket algorithm (caution)
  if (auth.kind === "hash-listed-offline" || auth.kind === "hash-listed-unchecked") {
    return `<div class="trust-banner trust-warn" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">!</span>
  <div class="trust-text">
    <p class="trust-title">${esc(auth.label)}</p>
    <p class="trust-meta">Issuer: <code>${esc(displayIssuer(auth.issuer))}</code> · prefix <code>0x${esc(auth.prefix)}</code> · ${esc(auth.reason)}</p>
  </div>
</div>
${hashListInspectHtml(auth)}
</div>`;
  }

  // Hash-listed card: revoked or not listed / bad list signature (LOUD, non-dismissible)
  if (auth.kind === "hash-listed-revoked" || auth.kind === "hash-listed-failed") {
    const bits = [
      `Issuer: <code>${esc(displayIssuer(auth.issuer))}</code>`,
      `prefix <code>0x${esc(auth.prefix)}</code>`,
      esc(auth.reason),
      ...(auth.localDemoBucket ? [`local browser demo bucket`] : []),
    ];
    const note =
      auth.kind === "hash-listed-revoked"
        ? "This card has been revoked by the issuer. The contents below are shown as untrusted for inspection only."
        : "The issuer's hash list does not vouch for this card. The contents below are shown as untrusted for inspection only.";
    return `<div class="trust-banner trust-failed trust-loud" role="alert" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✕</span>
  <div class="trust-text">
    <p class="trust-title">${esc(auth.label)}</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
    <p class="trust-note">${esc(note)}</p>
  </div>
</div>
${hashListInspectHtml(auth, true)}
</div>`;
  }

  // Unsigned card (neutral)
  if (sourceKind === "shc2") {
    const extra = shlink ? ` Follow the embedded link below to check the linked record.` : "";
    return `<div class="trust-pill" id="trust-banner"><span class="trust-dot" aria-hidden="true"></span><span>${esc(auth.label)}${extra}</span></div>`;
  }

  return "";
}

export function linkedFileBannerHtml(
  file: ResolvedLinkedFile,
  resolved: ResolvedShlinkResult,
  state: ActiveRecordState,
): string {
  const { auth, shlink, card } = state.record;
  const outerHashList =
    auth.kind === "hash-listed-ok" ||
    auth.kind === "hash-listed-offline" ||
    auth.kind === "hash-listed-unchecked" ||
    auth.kind === "hash-listed-failed" ||
    auth.kind === "hash-listed-revoked"
      ? auth
      : undefined;

  const overallLoud = auth.loud || file.trust.loud;
  const suppressPositive = overallLoud;

  const bits: string[] = [];
  if (file.remoteShc2?.issuer) bits.push(`Issuer: <code>${esc(displayIssuer(file.remoteShc2.issuer))}</code>`);
  else if (file.hashListAuth?.issuer) bits.push(`Issuer: <code>${esc(displayIssuer(file.hashListAuth.issuer))}</code>`);
  if (file.remoteShc2?.kid) bits.push(`kid <code>${esc(file.remoteShc2.kid.slice(0, 12))}…</code>`);
  if (file.engine) bits.push(`Engine: <strong>${esc(file.engine)}</strong>`);
  if (file.remoteCodecName) {
    const codecLabel =
      file.remoteCodecId != null ? `${file.remoteCodecName} (id ${file.remoteCodecId})` : file.remoteCodecName;
    bits.push(`Codec: <code>${esc(codecLabel)}</code>`);
  }
  if (file.remoteShc2?.previewBound && file.remoteShc2.bindsSha256Hex && !overallLoud) {
    bits.push(`Bound to this card: <code>binds_sha256=${esc(file.remoteShc2.bindsSha256Hex.slice(0, 14))}…</code>`);
  }
  if (resolved.localDemoShl) {
    bits.push(`local browser demo link`);
  }
  if (file.trust.reason && file.trust.trustLevel !== "positive") {
    bits.push(esc(file.trust.reason));
  }

  const inspectHtml = linkedFileInspectHtml(file, resolved, shlink, card, outerHashList, suppressPositive);

  // If the scanned card ITSELF failed loudly (e.g. revoked), NEVER show a positive banner even if the linked file is signed!
  if (auth.loud && !file.trust.loud) {
    return `<div class="trust-banner trust-failed trust-loud" role="alert" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✕</span>
  <div class="trust-text">
    <p class="trust-title">${esc(auth.label)}</p>
    <p class="trust-meta">The scanned card that carried this link failed its issuer check. Linked record status: ${esc(file.trust.label)}${bits.length ? ` · ${bits.join(" · ")}` : ""}</p>
    <p class="trust-note">Because the scanned card check failed, this record is displayed as untrusted for inspection only.</p>
  </div>
</div>
${inspectHtml}
</div>`;
  }

  if (file.trust.loud) {
    return `<div class="trust-banner trust-failed trust-loud" role="alert" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✕</span>
  <div class="trust-text">
    <p class="trust-title">${esc(file.trust.label)}</p>
    ${bits.length ? `<p class="trust-meta">${bits.join(" · ")}</p>` : ""}
    <p class="trust-note">The linked record below is shown as untrusted for inspection only.</p>
  </div>
</div>
${inspectHtml}
</div>`;
  }

  if (file.trust.trustLevel === "positive") {
    const postureBadge =
      file.trust.algName !== undefined && file.trust.postQuantum !== undefined
        ? ` ${algPostureBadgeHtml(file.trust.algName, file.trust.postQuantum)}`
        : "";
    const boundNote =
      file.trust.kind === "linked-signed-bound"
        ? `<p class="trust-note">The linked <code>application/shc2</code> card's signature commits to this card's exact bytes via <code>binds_sha256</code>.${file.trust.detail && file.trust.postQuantum === false ? ` ${esc(file.trust.detail)}` : ""}</p>`
        : "";
    const cleanTitle = stripPostureSuffix(file.trust.label, file.trust.algName);
    return `<div class="trust-banner trust-verified" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✓</span>
  <div class="trust-text">
    <p class="trust-title">${esc(cleanTitle)}${postureBadge}</p>
    ${bits.length ? `<p class="trust-meta">${bits.join(" · ")}</p>` : ""}
    ${boundNote}
  </div>
</div>
${inspectHtml}
</div>`;
  }

  // Caution / neutral (linked-unsigned, linked-signed-unchecked, linked-hash-listed-offline)
  return `<div class="trust-banner trust-warn" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">!</span>
  <div class="trust-text">
    <p class="trust-title">${esc(file.trust.label)}</p>
    ${bits.length ? `<p class="trust-meta">${bits.join(" · ")}</p>` : ""}
  </div>
</div>
${inspectHtml}
</div>`;
}

export function trustBannerHtml(state: ActiveRecordState): string {
  const { auth, shlink, bundle: offlineBundle } = state.record;
  const { resolvedShlink, viewMode, source } = state;
  const file = activeLinkedFile(resolvedShlink);

  // When viewing a resolved linked record, show the linked record's D2 trust banner.
  if (viewMode === "remote" && resolvedShlink && file) {
    return linkedFileBannerHtml(file, resolvedShlink, state);
  }

  // When viewing the offline summary AFTER a bound linked record verified (and outer card did not fail),
  // reflect that the issuer signed and bound this card via the linked record.
  if (
    viewMode === "offline" &&
    resolvedShlink &&
    file?.trust.kind === "linked-signed-bound" &&
    !auth.loud
  ) {
    return linkedFileBannerHtml(file, resolvedShlink, state);
  }

  return cardAuthBannerHtml(auth, shlink, offlineBundle, source.kind);
}

/* ---------- Embedded SMART Health Link Panel & Multi-File Toggle Bar ---------- */

export function shlinkPanelHtml(state: ActiveRecordState): string {
  const { shlink, bundle: offlineBundle, card, auth } = state.record;
  const { resolvedShlink, viewMode, shlLoading, shlError } = state;
  if (!shlink) return "";

  const file = activeLinkedFile(resolvedShlink);
  if (resolvedShlink && file) {
    const isRemote = viewMode === "remote";
    const overallLoud = isViewingLoud(state);
    const remoteBytes = file.text ? new TextEncoder().encode(file.text).length : 0;
    const remoteEntries = Array.isArray(file.bundle?.entry) ? file.bundle.entry.length : 0;

    let viewingLabel: string;
    if (isRemote) {
      if (overallLoud) {
        viewingLabel = "Viewing: Untrusted linked record";
      } else if (file.trust.kind === "linked-signed-bound" || file.trust.kind === "linked-hash-listed-ok") {
        viewingLabel = `Viewing: Linked record (${file.trust.label})`;
      } else if (file.trust.kind === "linked-unsigned") {
        viewingLabel = "Viewing: Unsigned linked record";
      } else {
        viewingLabel = "Viewing: Linked record (unchecked)";
      }
    } else {
      viewingLabel = auth.loud ? "Viewing: Untrusted offline summary" : "Viewing: Offline summary";
    }

    const badgeClass = overallLoud ? "tag shl-badge shl-badge-untrusted" : "tag shl-badge";
    const toggleBtn = offlineBundle
      ? isRemote
        ? `<button type="button" class="small" data-shl-mode="offline">Switch to Offline Summary</button>`
        : `<button type="button" class="small${overallLoud ? "" : " primary"}" data-shl-mode="remote">Switch to Linked Record</button>`
      : "";
    const shc2DownloadBtn = file.shc2RawBytes
      ? `<a class="button small crypto-download-btn" data-shc2-download href="#" download="${esc(shc2DownloadFilename(shlink, card, file.index, resolvedShlink.resolvedFiles.length))}">Download .shc2</a>`
      : "";
    const actionsHtml = [shc2DownloadBtn, toggleBtn].filter(Boolean).join("");

    const switcherHtml =
      resolvedShlink.resolvedFiles.length > 1
        ? `<div class="shl-file-switcher" role="tablist" aria-label="Linked records in manifest">
  <span class="shl-switcher-label">Manifest records (${resolvedShlink.resolvedFiles.length}):</span>
  ${resolvedShlink.resolvedFiles
    .map((f, i) => {
      const active = i === resolvedShlink.activeIndex && isRemote;
      const codecHint = f.remoteCodecName ? ` · ${f.remoteCodecName}` : f.sourceKind === "fhir" ? " · FHIR" : "";
      return `<button type="button" role="tab" aria-selected="${active ? "true" : "false"}" class="shl-file-pill${active ? " is-active" : ""}${f.trust.loud ? " is-loud" : ""}" data-shl-file="${i}">Record ${i + 1} of ${resolvedShlink.resolvedFiles.length}${esc(codecHint)}${f.trust.loud ? " !" : ""}</button>`;
    })
    .join("")}
</div>`
        : "";

    const metaParts = [
      esc(shlink.label ?? "Linked record"),
      ...(remoteEntries > 0 ? [`${count.format(remoteEntries)} resources (${count.format(remoteBytes)} B)`] : []),
      ...(resolvedShlink.localDemoShl ? [`local browser demo link`] : []),
    ];

    return `<div class="shl-toggle-bar${overallLoud ? " shl-toggle-untrusted" : ""}" id="shl-panel" role="region" aria-label="Linked record switch">
<div class="shl-toggle-info">
  <span class="${badgeClass}">${esc(viewingLabel)}</span>
  <span class="shl-toggle-meta">${metaParts.join(" · ")}</span>
</div>
${actionsHtml ? `<div class="shl-toggle-actions">${actionsHtml}</div>` : ""}
${switcherHtml}
</div>`;
  }

  const flags = shlink.flag ?? "";
  const needsPasscode = flags.includes("P");
  const modeLabel = flags.includes("U") ? "Direct GET (flag U)" : "Manifest POST";
  const expStr = fmtExpDate(shlink.exp);
  const cardFailed = auth.loud;
  const isSyntheticLink = isSyntheticPlaceholderShlink(shlink.url);

  if (isSyntheticLink) {
    return `<section class="shl-panel shl-panel-synthetic" id="shl-panel" aria-labelledby="shl-panel-h">
<div class="shl-panel-head">
  <div>
    <p class="shl-kicker">Embedded SMART Health Link</p>
    <h2 id="shl-panel-h">${esc(shlink.label ?? "Linked Full Health Record")}</h2>
  </div>
  <div class="shl-badges">
    <span class="tag shl-enc-tag">AES-256-GCM</span>
    <span class="tag">${esc(modeLabel)}</span>
    ${expStr ? `<span class="tag">Expires ${esc(expStr)}</span>` : ""}
    <span class="tag">Synthetic placeholder URL</span>
  </div>
</div>
<p class="shl-url"><code>${esc(shlink.url)}</code></p>
<p class="shl-desc">This sample carries a synthetic placeholder URL to demonstrate embedded <code>shlink</code> wire framing alongside the offline record below. To test live AES-256-GCM fetch, decryption, and <code>binds_sha256</code> verification, try the <a href="#pq-demos" data-clear-hash>Authentication &amp; Embedded Link Demos</a> or attach a live demo link in Card Composer.</p>
<div class="shl-actions">
  <button type="button" class="small" data-pivot-compose>Attach a live link in Compose →</button>
</div>
</section>`;
  }

  const fetchButtonLabel = shlLoading
    ? "Fetching & decrypting AES-256-GCM JWE…"
    : cardFailed
      ? auth.kind === "hash-listed-revoked"
        ? "Fetch linked record anyway — card was revoked"
        : "Fetch linked record anyway — card check failed"
      : "Fetch & decrypt linked record";

  const warnedNotice = cardFailed
    ? `<div class="shl-warn-gate" role="alert"><p><strong>Warning: ${esc(auth.label)}</strong></p><p>This link will not be followed automatically because the scanned card failed its issuer check. You may still fetch the linked record manually below.</p></div>`
    : "";

  return `<section class="shl-panel${cardFailed ? " shl-panel-warned" : ""}" id="shl-panel" aria-labelledby="shl-panel-h">
<div class="shl-panel-head">
  <div>
    <p class="shl-kicker">Embedded SMART Health Link</p>
    <h2 id="shl-panel-h">${esc(shlink.label ?? "Linked Full Health Record")}</h2>
  </div>
  <div class="shl-badges">
    <span class="tag shl-enc-tag">AES-256-GCM</span>
    <span class="tag">${esc(modeLabel)}</span>
    ${expStr ? `<span class="tag">Expires ${esc(expStr)}</span>` : ""}
  </div>
</div>
<p class="shl-url"><code>${esc(shlink.url)}</code></p>
${warnedNotice}
${
  offlineBundle
    ? `<p class="shl-desc">This summary with link already opened its offline summary below. Fetch the embedded SMART Health Link to decrypt the linked record, check its signature and binding (if signed) or hash list (if hash-listed), and view the full FHIR record.</p>`
    : `<p class="shl-desc">This link-only card carries no inline health data. Click below to fetch the encrypted JWE, decrypt the linked record locally with the embedded 256-bit key, and check any issuer signature or hash list.</p>`
}
${needsPasscode ? `<p class="shl-passcode"><label for="shl-passcode">Passcode: </label><input id="shl-passcode" type="password" autocomplete="off" placeholder="Enter passcode"></p>` : ""}
<div class="shl-actions">
  <button type="button" class="${cardFailed ? "btn-warn-fetch" : "primary"}" id="shl-fetch"${shlLoading ? " disabled" : ""}>${esc(fetchButtonLabel)}</button>
</div>
${shlError ? `<div class="shl-error" role="alert"><p><strong>Could not resolve SMART Health Link:</strong> ${esc(shlError)}</p></div>` : ""}
</section>`;
}

/* ---------- FHIR Plugin View Switcher Tab Strip ---------- */

export function pluginTabsHtml(matches: ResolvedPlugin[], activeId: string): string {
  if (matches.length <= 1) return "";
  const domainMatches = matches.filter((m) => !m.isGeneric);
  const labelText = domainMatches.length > 1 ? "Multi-domain FHIR Bundle:" : "View:";
  const buttons = matches
    .map((m) => {
      const active = m.id === activeId;
      const scoreTitle = !m.isGeneric ? ` title="FHIR plugin match priority: ${m.priority}"` : "";
      return `<button type="button" role="tab" aria-selected="${active ? "true" : "false"}" class="plugin-tab${active ? " is-active" : ""}" data-plugin-tab="${esc(m.id)}"${scoreTitle}>${esc(m.label)}</button>`;
    })
    .join("");
  return `<div class="plugin-tabs" role="tablist" aria-label="Available views for this FHIR Bundle"><span class="plugin-tabs-label">${labelText}</span>${buttons}</div>`;
}
