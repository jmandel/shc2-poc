/**
 * main.ts — SHC vNext universal viewer boot & UI orchestration.
 *
 * Features:
 * - FHIR-native `canRender(bundle): priority` plugin dispatch (with multi-domain tabs)
 * - D1–D3 check-then-show trust banners (unsigned, hash-listed, signed, bound/unbound linked records)
 * - Prominent non-dismissible loud failure banners + untrusted record framing
 * - Live `Tamper 1 bit` demonstration (recomputes 2-byte outer check so ML-DSA-65 / hash-list catches it)
 * - Live embedded SMART Health Link resolution (direct GET & multi-file manifests)
 * - Landing page with Post-Quantum Auth Demos + hash-addressed codecs + registered codecs + universal FHIR paste
 */
import { sampleTitle as cleanTitle } from "../../site/shared/terms.ts";
import { analyse, type Analysis } from "./derive.ts";
import {
  BIND_TO_CARD,
  CardError,
  DEMO_CARDS,
  demoFetch,
  displayIssuer,
  EXTENSIONS,
  GENERIC_CARDS,
  loadRecord,
  NoSource,
  resolveAndVerifyShlink,
  SAMPLE_CARDS,
  SAMPLE_LIST,
  sourceFromLocation,
  UnknownLink,
  type AuthStatus,
  type CardInfo,
  type DemoCardKind,
  type EmbeddedLink,
  type HashListedAuthStatus,
  type ResolvedLinkedFile,
  type ResolvedShlinkResult,
  type SignedAuthStatus,
  type Source,
} from "./load.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { encodeQr, qrToSvg, type QrCode } from "../../src/qr.ts";
import { bytesToDigits, digitsToBytes, SCHEME, toLinkText } from "../../src/transport.ts";
import { sha256Sync } from "../../src/sha256.ts";
import type { ParsedEnvelope } from "../../src/card.ts";
import { bindShare, shareHtml } from "../../site/shared/share.ts";
import { fmtRange } from "./dates.ts";
import { esc, renderRecord, type Chart } from "./render.ts";
import { NotFromCodec } from "./contract.ts";
import { attachDayPanel, detachDayPanel, endPreview, isPinned, pin, pinnedDay, preview, remark, stepKey, unpin } from "./daypanel.ts";
import { transformBundle, type ViewModel } from "./transform.ts";
import {
  registerPlugin,
  resolvePlugins,
  scoreCgmAgp,
  scoreCycleLog,
  scoreDentalChart,
  scoreEcgStrip,
  scoreIps,
  scorePgxCpic,
  scoreVisionRx,
  type RenderContext,
  type RenderedView,
  type ResolvedPlugin,
} from "./renderers.ts";
import { renderEcgStrip } from "./plugins/ecg-strip.ts";
import { renderCgmAgp } from "./plugins/cgm-agp.ts";
import { renderVisionRx } from "./plugins/vision-rx.ts";
import { renderDentalChart } from "./plugins/dental-chart.ts";
import { renderPgxCpic } from "./plugins/pgx-cpic.ts";
import { renderIpsSummary } from "./plugins/ips-summary.ts";
import { bpSmbpPlugin } from "./plugins/bp-smbp.ts";
import { ciedImplantPlugin } from "./plugins/cied-implant.ts";
import { adiPolstPlugin } from "./plugins/adi-polst.ts";
import { insuranceCardPlugin } from "./plugins/insurance-card.ts";
import { eyeExamPlugin } from "./plugins/eye-exam.ts";
import { oncologyMcodePlugin } from "./plugins/oncology-mcode.ts";
import { growthChartPlugin } from "./plugins/growth-chart.ts";
import { geneticPedigreePlugin } from "./plugins/genetic-pedigree.ts";

const app = document.getElementById("app")!;
let current: { vm: ViewModel; a: Analysis; charts: Chart[] } | null = null;

interface ActiveRecordState {
  source: Source;
  offlineBundle: any | null;
  offlineText: string;
  shlink?: EmbeddedLink;
  card: CardInfo | null;
  envelope: ParsedEnvelope | null;
  auth: AuthStatus;
  resolvedShlink: ResolvedShlinkResult | null;
  viewMode: "offline" | "remote";
  activePluginId: string | null;
  shlLoading: boolean;
  shlError: string | null;
}

let activeState: ActiveRecordState | null = null;
let activeShc2BlobUrl: string | null = null;

function revokeShc2BlobUrl() {
  if (activeShc2BlobUrl) {
    URL.revokeObjectURL(activeShc2BlobUrl);
    activeShc2BlobUrl = null;
  }
}

const count = new Intl.NumberFormat("en-US");
const sampleTitle = (name: string) => cleanTitle(SAMPLE_LIST.find((s) => s.name === name)?.title ?? "");
const siteRoot = () => new URL("../", location.href).href.replace(/#.*$/, "");

function fmtWasmSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / 1000).toFixed(bytes >= 100_000 ? 0 : 1)} KB`;
}

function fmtExpDate(exp?: number): string {
  if (exp == null || !Number.isFinite(exp)) return "";
  try {
    return new Date(exp * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  } catch {
    return String(exp);
  }
}

function activeLinkedFile(resolved: ResolvedShlinkResult | null): ResolvedLinkedFile | null {
  if (!resolved || resolved.resolvedFiles.length === 0) return null;
  return resolved.resolvedFiles[resolved.activeIndex] ?? resolved.resolvedFiles[0] ?? null;
}

function isViewingLoud(state: ActiveRecordState): boolean {
  if (state.auth.loud) return true;
  if (state.viewMode === "remote") {
    const file = activeLinkedFile(state.resolvedShlink);
    if (file?.trust.loud) return true;
  }
  return false;
}

/* ---------- Register all 15 FHIR-native clinical visualization plugins ---------- */

registerPlugin({
  id: "cycle-log",
  label: "Cycle & Symptom Log",
  canRender: scoreCycleLog,
  render: (ctx: RenderContext): RenderedView => {
    const vm = transformBundle(ctx.bundle);
    const a = analyse(vm);
    const { html, charts } = renderRecord(vm, a, ctx.label, {
      origin: ctx.source.kind === "sample" ? "sample" : ctx.source.kind === "shc2" ? "card" : "pasted",
      hasCard: ctx.hasCard,
      cardBytes: ctx.cardBytes,
      bundleBytes: ctx.bundleBytes,
      qrVersion: ctx.qrVersion,
    });
    current = { vm, a, charts };
    const cap = vm.window.days > 0 ? `Cycle record, ${fmtRange(vm.window.start, vm.window.end)}` : "Cycle record";
    const file = vm.window.days > 0 ? `cycle-record-${vm.window.start}_${vm.window.end}-qr.png` : "cycle-record-qr.png";
    const downloadName = `cycle-log-${ctx.source.kind === "sample" ? ctx.source.name : ctx.source.kind === "shc2" ? "card" : "pasted"}.fhir.json`;
    return {
      html,
      hasDayPanel: true,
      shareCaption: { caption: cap, filename: file },
      downloadName,
      onMount: () => {
        drawCharts();
        attachDayPanel(vm, a);
      },
    };
  },
});

registerPlugin({ id: "ips-summary", label: "Patient Summary (IPS)", canRender: scoreIps, render: renderIpsSummary });
registerPlugin({ id: "vision-rx", label: "Vision Prescription", canRender: scoreVisionRx, render: renderVisionRx });
registerPlugin({ id: "ecg-strip", label: "ECG Rhythm Strip", canRender: scoreEcgStrip, render: renderEcgStrip });
registerPlugin({ id: "cgm-agp", label: "CGM / AGP", canRender: scoreCgmAgp, render: renderCgmAgp });
registerPlugin({ id: "pgx-cpic", label: "Pharmacogenomics (CPIC)", canRender: scorePgxCpic, render: renderPgxCpic });
registerPlugin({ id: "dental-chart", label: "Dental & Periodontal Chart", canRender: scoreDentalChart, render: renderDentalChart });
registerPlugin(bpSmbpPlugin);
registerPlugin(ciedImplantPlugin);
registerPlugin(adiPolstPlugin);
registerPlugin(insuranceCardPlugin);
registerPlugin(eyeExamPlugin);
registerPlugin(oncologyMcodePlugin);
registerPlugin(growthChartPlugin);
registerPlugin(geneticPedigreePlugin);

/* ---------- Cryptographic Wrapper & Signature Inspector ---------- */

function shc2DownloadFilename(shlink?: EmbeddedLink, card?: CardInfo | null, fileIndex = 0, totalFiles = 1): string {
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
  return label.replace(new RegExp(`\\s*\\(${algName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*·\\s*[^)]+\\)\\s*$`), "");
}

function algPostureBadgeHtml(algName: string, postQuantum: boolean): string {
  return postQuantum
    ? `<span class="crypto-badge crypto-badge-pq">${esc(algName)} · post-quantum</span>`
    : `<span class="crypto-badge crypto-badge-transitional">${esc(algName)} · classical transitional</span>`;
}

function signedCardInspectHtml(auth: SignedAuthStatus): string {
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

function hashListInspectBodyHtml(auth: HashListedAuthStatus, suppressPositive = false): string {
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
  ].filter(Boolean).join("");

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

function hashListInspectHtml(auth: HashListedAuthStatus, suppressPositive = false): string {
  return `<details class="crypto-inspect">
<summary>Inspect authentication wrapper</summary>
<div class="crypto-inspect-body">${hashListInspectBodyHtml(auth, suppressPositive)}</div>
</details>`;
}

function linkedFileInspectHtml(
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
  ].filter(Boolean).join("");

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
  ].filter(Boolean).join(" · ");

  const issKeyLine = [
    iss ? `<code>iss</code>: <code>${esc(iss)}</code>` : "",
    kid ? `<code>kid</code>: <code>${esc(kid)}</code>` : "",
  ].filter(Boolean).join(" · ");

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

function cardAuthBannerHtml(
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
    const bits = [
      `Claimed issuer: <code>${esc(displayIssuer(auth.issuer))}</code>`,
      esc(auth.reason),
    ];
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

function linkedFileBannerHtml(
  file: ResolvedLinkedFile,
  resolved: ResolvedShlinkResult,
  state: ActiveRecordState,
): string {
  const { auth, shlink, card } = state;
  const outerHashList =
    auth.kind === "hash-listed-ok" ||
    auth.kind === "hash-listed-offline" ||
    auth.kind === "hash-listed-unchecked" ||
    auth.kind === "hash-listed-failed" ||
    auth.kind === "hash-listed-revoked"
      ? auth
      : undefined;

  const overallLoud = state.auth.loud || file.trust.loud;
  const suppressPositive = overallLoud;

  // Build metadata bits
  const bits: string[] = [];
  if (file.remoteShc2?.issuer) bits.push(`Issuer: <code>${esc(displayIssuer(file.remoteShc2.issuer))}</code>`);
  else if (file.hashListAuth?.issuer) bits.push(`Issuer: <code>${esc(displayIssuer(file.hashListAuth.issuer))}</code>`);
  if (file.remoteShc2?.kid) bits.push(`kid <code>${esc(file.remoteShc2.kid.slice(0, 12))}…</code>`);
  if (file.engine) bits.push(`Engine: <strong>${esc(file.engine)}</strong>`);
  if (file.remoteCodecName) {
    const codecLabel =
      file.remoteCodecId != null
        ? `${file.remoteCodecName} (id ${file.remoteCodecId})`
        : file.remoteCodecName;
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
  if (state.auth.loud && !file.trust.loud) {
    return `<div class="trust-banner trust-failed trust-loud" role="alert" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✕</span>
  <div class="trust-text">
    <p class="trust-title">${esc(state.auth.label)}</p>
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

function trustBannerHtml(state: ActiveRecordState): string {
  const { auth, shlink, resolvedShlink, offlineBundle, viewMode, source } = state;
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

const LIVE_DEMO_SHL_PATHS = new Set(
  DEMO_CARDS.map((d) => d.shlPath).filter((p): p is string => typeof p === "string" && p.length > 0),
);

function isSyntheticPlaceholderShlink(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (/(^|\.)(example\.(com|net|org)|invalid|test)$/i.test(u.hostname)) return true;
    const rel = u.pathname.replace(/^\/+/, "");
    if (rel.startsWith("demo-shl/") && !rel.startsWith("demo-shl/local-") && !LIVE_DEMO_SHL_PATHS.has(rel)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/* ---------- Embedded SMART Health Link Panel & Multi-File Toggle Bar ---------- */

function shlinkPanelHtml(state: ActiveRecordState): string {
  const { shlink, resolvedShlink, viewMode, offlineBundle, shlLoading, shlError, card, auth } = state;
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
<p class="shl-desc">This sample carries a synthetic placeholder URL to demonstrate embedded <code>shlink</code> wire framing alongside the offline record below. To test live AES-256-GCM fetch, decryption, and <code>binds_sha256</code> verification, try the <a href="#pq-demos" onclick="location.hash='';return false;">Authentication &amp; Embedded Link Demos</a> or attach a live demo link in Card Composer.</p>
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
${offlineBundle
  ? `<p class="shl-desc">This summary with link already opened its offline summary below. Fetch the embedded SMART Health Link to decrypt the linked record, check its signature and binding (if signed) or hash list (if hash-listed), and view the full FHIR record.</p>`
  : `<p class="shl-desc">This link-only card carries no inline health data. Click below to fetch the encrypted JWE, decrypt the linked record locally with the embedded 256-bit key, and check any issuer signature or hash list.</p>`}
${needsPasscode ? `<p class="shl-passcode"><label for="shl-passcode">Passcode: </label><input id="shl-passcode" type="password" autocomplete="off" placeholder="Enter passcode"></p>` : ""}
<div class="shl-actions">
  <button type="button" class="${cardFailed ? "btn-warn-fetch" : "primary"}" id="shl-fetch"${shlLoading ? " disabled" : ""}>${esc(fetchButtonLabel)}</button>
</div>
${shlError ? `<div class="shl-error" role="alert"><p><strong>Could not resolve SMART Health Link:</strong> ${esc(shlError)}</p></div>` : ""}
</section>`;
}

/* ---------- Multi-Domain FHIR Plugin Tab Strip ---------- */

function pluginTabsHtml(matches: ResolvedPlugin[], activeId: string): string {
  const domainMatches = matches.filter((m) => !m.isGeneric);
  if (domainMatches.length <= 1) return "";
  const buttons = matches.map((m) => {
    const active = m.id === activeId;
    const scoreTitle = !m.isGeneric ? ` title="FHIR plugin match priority: ${m.priority}"` : "";
    return `<button type="button" role="tab" aria-selected="${active ? "true" : "false"}" class="plugin-tab${active ? " is-active" : ""}" data-plugin-tab="${esc(m.id)}"${scoreTitle}>${esc(m.label)}</button>`;
  }).join("");
  return `<div class="plugin-tabs" role="tablist" aria-label="Matching clinical views for this FHIR Bundle"><span class="plugin-tabs-label">Multi-domain FHIR Bundle:</span>${buttons}</div>`;
}

/* ---------- Navigation, QR section, Paste Form, and Landing Page ---------- */

const OTHER_EXTENSIONS = EXTENSIONS.filter((e) => e.name !== "cycle-log");
const HASH_CODEC_COUNT = OTHER_EXTENSIONS.length + 1; // +1 for bundled hash-addressed cycle-log
const TOTAL_CODEC_COUNT = HASH_CODEC_COUNT + 1; // +1 for registered baseline fhir-generic
const KNOWN_CODECS = new Set<string>(["fhir-generic", "cycle-log", ...EXTENSIONS.map((e) => e.name)]);

function sampleNav(active?: string, codecName?: string, activeDigits?: string): string {
  if (codecName === "fhir-generic") {
    const links = GENERIC_CARDS.map((g) => {
      const qr = g.qrL != null ? ` · V${g.qrL}-L` : "";
      const meta = ` (${count.format(g.cardBytes)} B${qr})`;
      return activeDigits === g.card
        ? `<li><b aria-current="page">${esc(g.name)}</b><span class="nav-meta">${esc(meta)}</span></li>`
        : `<li><a href="#${SCHEME}${g.card}">${esc(g.name)}</a><span class="nav-meta">${esc(meta)}</span></li>`;
    }).join("");
    return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other fhir-generic showcase cards</h2><ul class="inline">${links}</ul><p class="samples-hub-links"><a href="../compose/">Compose a custom card</a> · <a href="#">Browse all ${TOTAL_CODEC_COUNT} codecs &amp; demos</a></p></nav>`;
  }
  const ext = codecName && codecName !== "cycle-log" ? EXTENSIONS.find((e) => e.name === codecName) : undefined;
  if (ext) {
    const links = ext.samples.map((s) => {
      const qr = s.qrL != null ? ` · V${s.qrL}-L` : "";
      const meta = ` (${count.format(s.cardBytes)} B${qr})`;
      return activeDigits === s.card
        ? `<li><b aria-current="page">${esc(s.name)}</b><span class="nav-meta">${esc(meta)}</span></li>`
        : `<li><a href="#${SCHEME}${s.card}">${esc(s.name)}</a><span class="nav-meta">${esc(meta)}</span></li>`;
    }).join("");
    return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other sample records (${esc(ext.title)})</h2><ul class="inline">${links}</ul><p class="samples-hub-links"><a href="#">Browse all ${TOTAL_CODEC_COUNT} codecs &amp; demos</a> · <a href="../codecs/${encodeURIComponent(ext.name)}/">${esc(ext.name)} codec hub</a></p></nav>`;
  }
  if (codecName === "cycle-log") {
    const links = SAMPLE_LIST.map((s) => s.name === active ? `<li><b aria-current="page">${esc(s.name)}</b></li>` : `<li><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></li>`).join("");
    return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other sample records (Menstrual &amp; Cycle Log)</h2><ul class="inline">${links}</ul><p class="samples-hub-links"><a href="#">Browse all ${TOTAL_CODEC_COUNT} codecs &amp; demos</a> · <a href="../codecs/cycle-log/">cycle-log codec hub</a></p></nav>`;
  }
  return `<nav class="samples" aria-label="Viewer navigation"><p class="samples-hub-links"><a href="#">Browse all ${TOTAL_CODEC_COUNT} codecs &amp; demos</a> · <a href="../compose/">Compose a custom card</a> · <a href="../codecs/">Codec directory</a></p></nav>`;
}

let shownQr: QrCode | null = null;
function cardSection(bytes: Uint8Array, bundleBytes: number, opened: "" | "qr" | "link"): string {
  const digits = bytesToDigits(bytes), cardBytes = bytes.length;
  const text = siteRoot() + "#" + SCHEME;
  let qr;
  try { qr = encodeQr([{ mode: "byte", data: text }, { mode: "numeric", data: digits }], { ecLevel: "L" }); } catch { qr = null; }
  shownQr = qr;
  const ratio = bundleBytes > 0 && cardBytes > 0 ? Math.round(bundleBytes / cardBytes) : null;
  const size = bundleBytes > 0
    ? `${count.format(cardBytes)} bytes as a card; ${count.format(bundleBytes)} bytes decoded JSON${ratio && ratio > 1 ? ` (${count.format(ratio)} times larger)` : ""}.`
    : `${count.format(cardBytes)} bytes as a card.`;
  if (!qr) {
    return `<section class="cardqr" id="card"><h2>This record as a link</h2><p>${size} Because it carries an inline post-quantum signature or exceeds QR capacity with the site's address in front, share it as a <code>shc2:/b/</code> link.</p>` +
      shareHtml("copy-link", toLinkText(bytes, siteRoot() + "#"), toLinkText(bytes, siteRoot() + "#").length) + `</section>`;
  }
  const zone = qr.version <= 22 ? "within the size SMART Health Cards 1.x uses" : qr.version <= 25 ? "a little larger than SMART Health Cards 1.x allows; a phone reads it from a screen" : qr.version <= 30 ? "dense; read from a screen in an emulator test, not yet tried with a physical phone" : qr.version <= 35 ? "full-page print range (4–5″ at 600 DPI on matte paper; too dense for a phone screen)" : "exceeds the recommended full-page print target (V35-L); prefer an embedded SMART Health Link";
  const open = opened === "qr" ? `<p>This page was opened from this code.</p>` : opened === "link" ? `<p>This page was opened from a link to this card; the code holds the same card as digits.</p>` : `<p><a href="../#${SCHEME}${digits}" id="open-card">Open this record from its card</a>: the page decodes the ${count.format(cardBytes)} bytes with a WebAssembly codec and shows the result.</p>`;
  const alt = `QR code, version ${qr.version}: a link to this site followed by this record as ${count.format(digits.length)} digits`;
  return `<section class="cardqr" id="card"><h2>This record as a QR code</h2>` +
    `<div class="qr" role="img" aria-label="${esc(alt)}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>` +
    shareHtml("copy-link", toLinkText(bytes, siteRoot() + "#"), (text + digits).length) + `<p>${size}</p>` +
    `<p class="note">QR version ${qr.version}, ${qr.size} modules a side, error correction level L: ${zone}. The code is a link to this site followed by ${count.format(digits.length)} digits. A phone camera opens the page, which decodes the record on the device; the digits come after "#" in the link, so they are never sent to a server.</p>${open}</section>`;
}

function qrDialog(): string {
  if (!shownQr) return "";
  return `<dialog class="qr-big" id="qr-big" aria-labelledby="qr-big-h"><div class="qr-big-top"><h2 id="qr-big-h">This record as a QR code</h2><button type="button" class="small" data-qr-close>Close</button></div>
<div class="qr" role="img" aria-label="QR code, version ${shownQr.version}: a link to this site followed by this record">${qrToSvg(shownQr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>
<p class="note">Hold the phone's camera to this code. Version ${shownQr.version}; ${shownQr.size} modules a side.</p></dialog>`;
}

function openForm(): string {
  return `<section id="open"><h2>Open a card or FHIR Bundle</h2>
<p>Paste a card's link or <code>${SCHEME}</code> text (for any registered codec, hash-addressed codec, hash-listed card, or <code>ML-DSA-65</code> / <code>ES384</code> signed card), or paste / drop <strong>any FHIR R4 or R5 Bundle JSON</strong> (IPS, ECG, CGM, Eye Exam &amp; Vision Rx, Dental, PGx, Home BP, CIED, Advance Directives, Insurance Card, Oncology mCODE, Pediatric Growth, Genetic Pedigree, CycleLog, or generic FHIR) anywhere on this page. Everything runs locally in this browser.</p>
<textarea id="paste" rows="5" spellcheck="false" aria-label="Bundle JSON, or a card's link"></textarea>
<p class="actions"><button type="button" id="show">Show</button></p></section>`;
}

function demoKindClass(kind: DemoCardKind, isLinkForm = false): string {
  if (kind === "signed") return isLinkForm ? "demo-kind-signed" : "demo-kind-signed-es384";
  if (kind === "hash-listed") return "demo-kind-hash-listed";
  if (kind === "hash-listed-link") return "demo-kind-hash-listed-link";
  return "demo-kind-linked";
}

function landing(): string {
  const demoCardsHtml = DEMO_CARDS.map((d) => {
    const sizeInfo = d.qrL != null
      ? `${count.format(d.cardBytes)} B · Version ${d.qrL}-L QR`
      : `${count.format(d.cardBytes)} B · shc2:/b/ link`;
    const extraBits: string[] = [sizeInfo];
    if (d.hashPrefix) extraBits.push(`prefix 0x${d.hashPrefix}`);
    if (d.shlPath) extraBits.push(`AES-256-GCM embedded link`);
    if (d.kind === "signed" && !d.isLinkForm) extraBits.push("verifies offline · WebCrypto ECDSA P-384");
    return `<a class="demo-card" href="${esc(d.viewerHash)}">
  <div class="demo-card-top">
    <span class="tag demo-mode-tag ${demoKindClass(d.kind, d.isLinkForm)}">${esc(d.modeBadge)}</span>
    <span class="demo-card-codec">${esc(d.codecName)}</span>
  </div>
  <h3>${esc(d.title)}</h3>
  <p class="demo-card-sub">${esc(d.subtitle)}</p>
  <p class="demo-card-meta">${esc(extraBits.join(" · "))}</p>
</a>`;
  }).join("");

  const genericCardsHtml = GENERIC_CARDS.map((g) => {
    const qr = g.qrL != null ? `V${g.qrL}-L QR` : "shc2:/b/ link";
    const metaParts = [`${count.format(g.cardBytes)} B · ${qr}`];
    if (!g.shlinkOnly) {
      metaParts.push(`${count.format(g.origJsonBytes)} B FHIR`);
      if (g.savedBytes > 0) metaParts.push(`-${count.format(g.savedBytes)} B via resource:#`);
    } else {
      metaParts.push("Zero inline PHI");
    }
    return `<a class="generic-card" href="#${SCHEME}${g.card}">
  <div class="generic-card-top">
    <span class="tag generic-ver-tag">${esc(g.fhirVersion)}</span>
    <span class="demo-card-codec">${esc(g.name)}</span>
  </div>
  <h3>${esc(g.title)}</h3>
  <p class="demo-card-sub">${esc(g.subtitle)}</p>
  <p class="demo-card-meta">${esc(metaParts.join(" · "))}</p>
</a>`;
  }).join("");

  const extCards = OTHER_EXTENSIONS.map((ext) => {
    const sampleItems = ext.samples.map((s) => {
      const qr = s.qrL != null ? ` · V${s.qrL}-L` : "";
      const featured = s.name === ext.featuredSample ? " is-featured" : "";
      return `<li><a class="ext-sample-link${featured}" href="#${SCHEME}${s.card}"><span class="ext-sample-main"><strong class="ext-sample-name">${esc(s.name)}</strong><span class="ext-sample-title">${esc(s.title)}</span></span><span class="ext-sample-meta">${count.format(s.cardBytes)} B${qr}</span></a></li>`;
    }).join("");
    return `<article class="ext-card">
<div class="ext-card-head">
  <div class="ext-card-title-row"><h3>${esc(ext.title)}</h3><a class="ext-hub-link" href="../codecs/${encodeURIComponent(ext.name)}/">Codec hub</a></div>
  <div class="ext-card-badges"><span class="tag ext-paradigm">${esc(ext.paradigm)}</span><span class="tag ext-wasm">${esc(fmtWasmSize(ext.wasmBytes))} WASM</span></div>
  <p class="ext-summary">${esc(ext.summary)}</p>
</div>
<ul class="ext-samples">${sampleItems}</ul>
</article>`;
  }).join("");

  const cycleFeaturedNames = ["power-tracker", "copper-iud", "pcos", "minimal"];
  const cycleSampleItems = cycleFeaturedNames
    .map((name) => {
      const c = SAMPLE_CARDS.get(name);
      if (!c) return "";
      const featured = name === "power-tracker" ? " is-featured" : "";
      return `<li><a class="ext-sample-link${featured}" href="#sample=${encodeURIComponent(name)}"><span class="ext-sample-main"><strong class="ext-sample-name">${esc(name)}</strong><span class="ext-sample-title">${esc(sampleTitle(name))}</span></span><span class="ext-sample-meta">${count.format(c.cardBytes)} B</span></a></li>`;
    })
    .filter(Boolean)
    .join("");
  const cycleCard = `<article class="ext-card">
<div class="ext-card-head">
  <div class="ext-card-title-row"><h3>Menstrual &amp; Cycle Log</h3><a class="ext-hub-link" href="../codecs/cycle-log/">Codec hub</a></div>
  <div class="ext-card-badges"><span class="tag ext-paradigm">Daily sparse longitudinal events</span><span class="tag ext-wasm">bundled offline</span></div>
  <p class="ext-summary">Multi-year menstrual cycles, bleeding flow, basal temperature, fertility tests, symptoms, and contraception history.</p>
</div>
<ul class="ext-samples">${cycleSampleItems}</ul>
</article>`;

  const rows = SAMPLE_LIST.map((s) => {
    const c = SAMPLE_CARDS.get(s.name)!;
    return `<tr><th scope="row"><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></th><td>${esc(sampleTitle(s.name))}</td><td class="n">${count.format(c.cardBytes)}</td><td class="n">${count.format(c.bundleBytes)}</td></tr>`;
  }).join("");

  return `<div class="pagehead"><h1 tabindex="-1">Viewer</h1>
<p class="lede">Universal SMART Health Cards Lab viewer with FHIR-native clinical plugin dispatch, registered baseline codec (<code>fhir-generic</code>), hash-addressed WASM domain codecs (including <code>cycle-log</code>) in isolated Web Workers, embedded SMART Health Links, and live <code>ML-DSA-65</code> post-quantum &amp; <code>ES384</code> offline-QR signature verification.</p>
<p>Open any live authentication demo, <code>fhir-generic</code> card, or hash-addressed codec sample below, scan a <code>#${SCHEME}</code> QR code, or paste any FHIR R4/R5 Bundle. Everything decodes, decrypts, and verifies locally in this browser. Browse all ${TOTAL_CODEC_COUNT} codecs in the <a href="../codecs/">Codec directory</a>.</p></div>

<section id="pq-demos">
<div class="section-head-row">
  <h2>Authentication &amp; Embedded Link Demos</h2>
  <a class="button primary" href="../compose/">Open Interactive Card Composer →</a>
</div>
<p class="note">Includes live FIPS 204 <code>ML-DSA-65</code> post-quantum demos (hash lists, bound linked records, and <code>shc2:/b/</code> signed cards checked via WebCrypto or the policy-pinned 14 KB <code>verify/ml-dsa-65.wasm</code> fallback) plus an offline-verifiable <code>ES384</code> (ECDSA P-384, classical transitional) inline-signed QR card checked natively via WebCrypto. Try <strong>Tamper 1 bit</strong> inside any signed or hash-listed card to see the loud failure banner live, or build and sign your own cards in the <a href="../compose/">Card Composer</a>.</p>
<div class="demo-grid">${demoCardsHtml}</div>
</section>

<section id="generic-codec">
<h2>Registered baseline codec: <code>fhir-generic</code> (registry id <code>1</code>)</h2>
<p class="note">Universal multi-FHIR-version (R4/R4B/R5/R6) and embedded-link baseline codec backed by Zstd-19 with a trained 112 KiB multi-version FHIR dictionary and automatic deep <code>resource:#</code> reference rewriting. Embedded offline in this viewer — zero network fetches.</p>
<div class="generic-grid">${genericCardsHtml}</div>
</section>

<section id="extensions">
<h2>Hash-addressed codecs (${HASH_CODEC_COUNT} domains)</h2>
<p class="note">Each link opens a real <code>#${SCHEME}</code> QR card whose header names its codec by SHA-256 hash (<code>0x00 || sha256(wasm)</code>). The viewer resolves <code>cycle-log</code> offline from its bundle and fetches other domain codecs from <code>../codecs/sha256/&lt;hex&gt;.wasm</code> on first use, checks the SHA-256 digest, runs the module in a 2-second isolated Web Worker, and dispatches purely on the resulting FHIR Bundle.</p>
<div class="ext-grid">${extCards}${cycleCard}</div>
<details class="cycle-all-samples" id="samples">
<summary>All ${SAMPLE_LIST.length} synthetic <code>cycle-log</code> sample records</summary>
<div class="tablewrap"><table><thead><tr><th>Record</th><th>What it is</th><th class="n">Card, bytes</th><th class="n">FHIR JSON, bytes</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="note">Each record's input model, card, and FHIR Bundle are also published on the <a href="../codecs/cycle-log/#sample-files">cycle-log codec hub</a>.</p>
</details>
</section>${openForm()}`;
}

function drawCharts() {
  if (!current) return;
  const fontPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  for (const c of current.charts) {
    const el = app.querySelector<HTMLElement>(`[data-chart="${c.id}"]`);
    if (!el) continue;
    const w = Math.floor(el.clientWidth);
    if (w <= 0) continue;
    if (el.dataset.w === String(w)) continue;
    el.dataset.w = String(w);
    el.innerHTML = c.draw(w, fontPx);
  }
  remark();
}

function showError(msg: string, heading: string, advice = "", extraHtml = "") {
  app.innerHTML = `<div class="pagehead"><h1>Viewer</h1></div><div class="error" role="alert" tabindex="-1" id="error"><p><b>${esc(heading)}</b></p><p>${esc(msg)}</p>${advice ? `<p>${esc(advice)}</p>` : ""}${extraHtml}</div>${sampleNav()}${openForm()}`;
  const e = document.getElementById("error")!;
  window.scrollTo(0, 0);
  e.focus({ preventScroll: true });
}
const CARD_HEADING = "This code or link could not be opened.";
const CARD_ADVICE = "Ask the person to show the code again, or to send the link again.";

const savedY = () => (history.state && typeof history.state.y === "number" ? history.state.y as number : null);

/* ---------- Load & Dispatch ---------- */

async function show(source: Source, focusResult = false) {
  detachDayPanel();
  revokeShc2BlobUrl();
  document.body.classList.remove("has-day");
  const restoreY = savedY();

  let rec;
  try {
    rec = await loadRecord(source);
  } catch (e) {
    current = null;
    activeState = null;
    app.classList.remove("opening");
    if (e instanceof NoSource) {
      app.innerHTML = landing();
      if (focusResult) app.querySelector<HTMLElement>("h1")?.focus();
    } else if (e instanceof UnknownLink) {
      showError(e.message, "This link was not recognised.", "Check that the whole link was copied, or ask the person to send it again.");
    } else if (e instanceof CardError) {
      const authBanner =
        e.auth && e.auth.kind !== "unsigned"
          ? cardAuthBannerHtml(e.auth, undefined, null, "shc2")
          : "";
      const heading =
        e.auth?.loud
          ? e.auth.label
          : CARD_HEADING;
      showError(e.message, heading, CARD_ADVICE, authBanner);
    } else if (source.kind === "shc2") {
      showError(`Something unexpected went wrong while decoding it (${(e as Error).message}).`, CARD_HEADING, CARD_ADVICE);
    } else {
      showError((e as Error).message, "This Bundle could not be read.");
    }
    return;
  }

  // Rewrite scanned/linked numeric QR fragments (#shc2:/<digits>) to the compact
  // base64url link form (#shc2:/b/<base64url>) in-place without adding a history entry.
  if (source.kind === "shc2" && !source.digits.startsWith("b/") && rec.card?.bytes) {
    const compactHash = toLinkText(rec.card.bytes, "#");
    if (location.hash !== compactHash) {
      history.replaceState(history.state, "", compactHash);
    }
  }

  activeState = {
    source,
    offlineBundle: rec.bundle,
    offlineText: rec.text,
    shlink: rec.shlink,
    card: rec.card,
    envelope: rec.envelope,
    auth: rec.auth,
    resolvedShlink: null,
    viewMode: "offline",
    activePluginId: null,
    shlLoading: false,
    shlError: null,
  };
  renderActive(focusResult, source.kind === "json" ? null : restoreY);
}

/** Render the currently active record state (offline summary, link-only card, or resolved linked record). */
function renderActive(focusResult: boolean, restoreY: number | null) {
  if (!activeState) return;
  const state = activeState;
  detachDayPanel();
  document.body.classList.remove("has-day");

  try {
    current = null;
    const { source, card, shlink, resolvedShlink, viewMode } = state;
    const file = activeLinkedFile(resolvedShlink);
    const isRemote = viewMode === "remote" && Boolean(file);
    const activeBundle = isRemote ? file!.bundle : state.offlineBundle;
    const activeText = isRemote ? file!.text : state.offlineText;
    const isLoud = isViewingLoud(state);
    const recClass = isLoud ? "rec rec-untrusted" : "rec";
    const untrustedBar = isLoud
      ? `<div class="untrusted-bar" role="note">Untrusted record — shown for inspection only</div>`
      : "";

    const codecName = source.kind === "shc2" && card
      ? card.codecName
      : source.kind === "sample"
        ? "cycle-log"
        : undefined;
    const codecId = source.kind === "shc2" && card ? card.codecId ?? undefined : undefined;
    const codecSha256 = source.kind === "shc2" && card ? card.codecSha256 : undefined;

    const sampleCard = source.kind === "sample" ? SAMPLE_CARDS.get(source.name) : undefined;
    const cardHtml = sampleCard
      ? cardSection(digitsToBytes(sampleCard.digits), sampleCard.bundleBytes, "")
      : source.kind === "shc2" && card
        ? cardSection(card.bytes, card.bundleBytes, source.digits.startsWith("b/") ? "link" : "qr")
        : "";
    if (!cardHtml) shownQr = null;

    const cardBytes = sampleCard ? sampleCard.cardBytes : source.kind === "shc2" && card ? card.cardBytes : undefined;
    const bundleBytes = activeText ? new TextEncoder().encode(activeText).length : 0;
    const activeDigits = source.kind === "shc2"
      ? (source.digits.startsWith("b/") && card ? bytesToDigits(card.bytes) : source.digits)
      : undefined;
    const nav = sampleNav(source.kind === "sample" ? source.name : undefined, codecName, activeDigits);
    const trustHtml = trustBannerHtml(state);
    const shlHtml = shlinkPanelHtml(state);

    // Case 1: Link-only card (no offline Bundle yet) OR a linked file that failed to decode after a loud check
    if (!activeBundle && shlink) {
      const label = isRemote && file?.decodeError
        ? `Linked record could not be decoded: ${file.decodeError}`
        : card
          ? `Link-only card of ${count.format(card.cardBytes)} bytes, decoded on this device by ${card.codecName} (${card.codecSha256.slice(0, 12)}…) in ${Math.max(1, Math.round(card.milliseconds))} ms`
          : "Embedded SMART Health Link";
      const json = fhirJsonActions("fhir-json", 0, bundleBytes);
      const qrButton = shownQr ? `<p class="qr-open"><button type="button" class="small" data-qr-open aria-haspopup="dialog">Show QR code</button></p>` : "";
      const composeButton = `<button type="button" class="button small" id="pivot-compose">Open in Compose (sign / link) →</button>`;
      const headerHtml = `<header class="top">
<p class="codec-head-tags"><span class="tag">${isRemote ? "Linked Record" : "Link-Only Card"}</span>${codecName ? `<span class="tag">${esc(codecName)}</span>` : ""}</p>
<h1 tabindex="-1">${esc(shlink.label ?? "Embedded SMART Health Link")}</h1>
<p class="meta">${esc(label)}</p>
<div class="rec-actions">${json}${qrButton}${composeButton}</div>
</header>`;
      const decodeNotice = isRemote && file?.decodeError
        ? `<div class="error" role="alert"><p><strong>Linked record could not be decoded:</strong> ${esc(file.decodeError)}</p></div>`
        : "";
      app.classList.remove("opening");
      app.innerHTML = `<div class="${recClass}">${untrustedBar}${headerHtml}${trustHtml}${shlHtml}${decodeNotice}<div class="after">${cardHtml}${nav}${openForm()}</div></div>${qrDialog()}`;
      if (cardHtml) {
        void bindShare(app, "copy-link", shownQr, [shlink.label ?? "SMART Health Cards Lab Link", "Open with a phone camera"], "shlink-card-qr.png");
      }
      bindFhirJson(app, "fhir-json", activeText, `${codecName ?? "link-card"}.json`);
      window.scrollTo(0, 0);
      if (restoreY != null) window.scrollTo(0, restoreY);
      else if (focusResult) app.querySelector<HTMLElement>("header.top h1")?.focus({ preventScroll: true });
      return;
    }

    // Case 2: Render active FHIR Bundle via FHIR-native resolvePlugins()
    const title = source.kind === "sample" ? sampleTitle(source.name) : "";
    let label: string;
    if (isRemote && file) {
      const codecPart = file.remoteCodecName
        ? ` via ${file.remoteCodecId != null ? `${file.remoteCodecName} (id ${file.remoteCodecId})` : file.remoteCodecName}`
        : "";
      const trustPart =
        file.trust.trustLevel === "positive" && !state.auth.loud
          ? ` · ${file.trust.label}`
          : file.trust.loud || state.auth.loud
            ? ` · untrusted (${file.trust.loud ? file.trust.label : state.auth.label})`
            : ` · ${file.trust.label}`;
      label = `Linked FHIR Bundle (${count.format(bundleBytes)} bytes) decrypted from embedded SMART Health Link${codecPart}${trustPart}`;
    } else if (source.kind === "sample") {
      label = `synthetic sample "${source.name}"${title ? `: ${title}` : ""}`;
    } else if (source.kind === "shc2" && card) {
      label = card.codecId != null
        ? `Card of ${count.format(card.cardBytes)} bytes, decoded on this device by registered codec ${card.codecName} (id ${card.codecId}) in ${Math.max(1, Math.round(card.milliseconds))} ms`
        : `Card of ${count.format(card.cardBytes)} bytes, decoded on this device by hash-addressed codec ${card.codecName} (${card.codecSha256.slice(0, 12)}…) in ${Math.max(1, Math.round(card.milliseconds))} ms`;
    } else {
      label = "pasted or dropped FHIR Bundle, dispatched locally by FHIR-native plugin inspection";
    }

    const matches = resolvePlugins(activeBundle, isRemote ? undefined : codecName);
    let chosen =
      (state.activePluginId ? matches.find((m) => m.id === state.activePluginId) : undefined) ??
      matches[0]!;
    state.activePluginId = chosen.id;

    const renderCtx: RenderContext = {
      source,
      bundle: activeBundle,
      text: activeText,
      codecId: isRemote ? undefined : codecId,
      codecName: isRemote ? undefined : codecName,
      codecSha256: isRemote ? undefined : codecSha256,
      label,
      hasCard: !!cardHtml,
      cardBytes,
      bundleBytes,
      qrVersion: shownQr?.version ?? null,
    };
    let view: RenderedView;
    try {
      view = chosen.renderer(renderCtx);
    } catch (err) {
      const fallback = matches.find((m) => m.id !== chosen.id && m.isGeneric);
      if (err instanceof NotFromCodec && source.kind === "json" && fallback) {
        chosen = fallback;
        state.activePluginId = chosen.id;
        view = chosen.renderer(renderCtx);
      } else {
        throw err;
      }
    }

    const json = fhirJsonActions("fhir-json", (activeBundle.entry ?? []).length, bundleBytes);
    const qrButton = shownQr ? `<p class="qr-open"><button type="button" class="small" data-qr-open aria-haspopup="dialog">Show QR code</button></p>` : "";
    const composeButton = `<button type="button" class="button small" id="pivot-compose">Open in Compose (sign / link) →</button>`;
    const tabsHtml = pluginTabsHtml(matches, chosen.id);
    const injectedAfterHeader = `${trustHtml}${shlHtml}${tabsHtml}`;
    const bodyHtml = view.html.includes("</header>")
      ? view.html.replace("</header>", `<div class="rec-actions">${json}${qrButton}${composeButton}</div></header>${injectedAfterHeader}`)
      : `${injectedAfterHeader}<div class="rec-actions">${json}${qrButton}${composeButton}</div>${view.html}`;

    app.classList.remove("opening");
    if (view.hasDayPanel) {
      app.innerHTML = `<div class="vw"><div class="${recClass}">${untrustedBar}${bodyHtml}` +
        `<div class="after">${cardHtml}${nav}${openForm()}</div></div>` +
        `<aside id="day" class="daypanel" aria-label="One day" hidden></aside></div>${qrDialog()}`;
      document.body.classList.add("has-day");
    } else {
      app.innerHTML = `<div class="${recClass}">${untrustedBar}${bodyHtml}` +
        `<div class="after">${cardHtml}${nav}${openForm()}</div></div>${qrDialog()}`;
      document.body.classList.remove("has-day");
    }

    if (cardHtml && view.shareCaption) {
      void bindShare(app, "copy-link", shownQr, [view.shareCaption.caption, "Open with a phone camera"], view.shareCaption.filename);
    }
    bindFhirJson(app, "fhir-json", activeText, view.downloadName);
    window.scrollTo(0, 0);
    view.onMount?.(app);
    if (restoreY != null) window.scrollTo(0, restoreY);
    else if (focusResult) app.querySelector<HTMLElement>("header.top h1")?.focus({ preventScroll: true });
  } catch (e) {
    current = null;
    console.error(e);
    showError(`Could not display this Bundle: ${(e as Error).message}`, "This Bundle could not be shown.");
  }
}

/* ---------- Live Actions: Embedded Link Resolution & 1-Bit Tamper Demo ---------- */

async function handleFetchShlink() {
  if (!activeState?.shlink || activeState.shlLoading) return;
  const state = activeState;
  const passInput = document.getElementById("shl-passcode") as HTMLInputElement | null;
  const passcode = passInput?.value?.trim() || undefined;

  state.shlLoading = true;
  state.shlError = null;
  renderActive(false, null);

  try {
    const res = await resolveAndVerifyShlink(state.shlink!, {
      fetchFn: demoFetch,
      innerRawBody: state.envelope?.inner.rawBody ?? null,
      passcode,
    });
    if (res.resolvedFiles.length === 0) {
      state.shlError = "The SMART Health Link decrypted cleanly, but contained no readable FHIR Bundle or SHC2 card.";
      state.shlLoading = false;
      renderActive(false, null);
      return;
    }
    // D1/D2: NEVER hide linked records on signature, binding, or hash-list failure — display with loud/caution/positive treatment!
    state.resolvedShlink = res;
    state.viewMode = "remote";
    state.activePluginId = null; // re-score plugins on the resolved linked Bundle
    state.shlLoading = false;
    state.shlError = null;
    renderActive(true, null);
  } catch (e) {
    state.shlError = (e as Error).message;
    state.shlLoading = false;
    renderActive(false, null);
  }
}

/**
 * Flips 1 bit inside the signed/hashed region AND updates the trailing 2-byte SHA-256 check,
 * demonstrating that cryptographic ML-DSA-65 / hash-list checks detect alteration (not just the 2-byte check).
 */
function handleTamperOneBit() {
  if (!activeState?.card || !activeState.envelope) return;
  const { card, envelope, source } = activeState;
  const tampered = card.bytes.slice();
  if (tampered.length < 16) return;

  if (envelope.auth.kind === "inline-sig") {
    // Flip 1 bit inside the inline signature (ML-DSA-65 3,309 B or ES384 96 B, right before inner rawBody)
    const sigPos = Math.max(8, tampered.length - 2 - envelope.inner.rawBody.length - 10);
    tampered[sigPos] ^= 0x01;
  } else if (envelope.auth.kind === "hash-bucket") {
    // Flip 1 bit in the 16-byte salt (at offset 4 + issLen)
    const issLen = tampered[3] ?? 1;
    const saltPos = Math.min(4 + issLen, tampered.length - 3);
    tampered[saltPos] ^= 0x01;
  } else {
    tampered[Math.floor(tampered.length / 2)] ^= 0x01;
  }

  // Recompute trailing 2-byte check so the forged card reaches ML-DSA-65 / hash-list verification
  const body = tampered.subarray(0, tampered.length - 2);
  tampered.set(sha256Sync(body).subarray(0, 2), body.length);

  location.hash = toLinkText(tampered, "#").slice(1);
}

function handlePivotToCompose() {
  if (!activeState) {
    location.href = "../compose/?from=view";
    return;
  }
  const state = activeState;
  const file = activeLinkedFile(state.resolvedShlink);
  const isRemote = state.viewMode === "remote" && Boolean(file);
  const activeBundle = isRemote ? file!.bundle : state.offlineBundle;
  const activeText = isRemote ? file!.text : state.offlineText;

  const rawCodecName = isRemote
    ? file?.remoteCodecName
    : state.source.kind === "shc2" && state.card
      ? state.card.codecName
      : state.source.kind === "sample"
        ? "cycle-log"
        : undefined;
  const codecName = rawCodecName && KNOWN_CODECS.has(rawCodecName) ? rawCodecName : undefined;

  let activeSampleName: string | undefined;
  let title: string | undefined;

  if (!isRemote) {
    if (state.source.kind === "sample") {
      activeSampleName = state.source.name;
      title = sampleTitle(state.source.name) || state.source.name;
    } else if (state.source.kind === "shc2" && state.card) {
      const digits = bytesToDigits(state.card.bytes);
      let innerDigits: string | undefined;
      const innerRaw = state.envelope?.inner.rawBody;
      if (innerRaw && state.envelope?.auth.kind !== "none") {
        const innerCard = new Uint8Array(innerRaw.length + 2);
        innerCard.set(innerRaw, 0);
        innerCard.set(sha256Sync(innerRaw).subarray(0, 2), innerRaw.length);
        innerDigits = bytesToDigits(innerCard);
      }
      const matchesCard = (cardDigits: string) =>
        cardDigits === digits || (innerDigits != null && cardDigits === innerDigits);

      if (codecName === "fhir-generic") {
        const g = GENERIC_CARDS.find((x) => matchesCard(x.card));
        if (g) {
          activeSampleName = g.name;
          title = g.title;
        }
      } else if (codecName === "cycle-log") {
        const s = SAMPLE_LIST.find((x) => {
          const d = SAMPLE_CARDS.get(x.name)?.digits;
          return d != null && matchesCard(d);
        });
        if (s) {
          activeSampleName = s.name;
          title = sampleTitle(s.name) || s.name;
        }
      } else if (codecName) {
        const ext = EXTENSIONS.find((e) => e.name === codecName);
        const s = ext?.samples.find((x) => matchesCard(x.card));
        if (s) {
          activeSampleName = s.name;
          title = s.title;
        }
      }
      if (!title) {
        const demo = DEMO_CARDS.find((d) => d.cardBody === digits);
        if (demo) title = demo.title;
      }
    }
  } else if (state.shlink?.label) {
    title = state.shlink.label;
  }

  if (!title) {
    title = app.querySelector<HTMLElement>("header.top h1")?.textContent?.trim() || undefined;
  }

  const bundleJson = activeBundle
    ? JSON.stringify(activeBundle, null, 2)
    : activeText && activeText.trim().startsWith("{")
      ? activeText
      : undefined;

  const handoff = codecName
    ? {
        kind: codecName === "fhir-generic" ? ("fhir-bundle" as const) : ("codec-preset" as const),
        codec: codecName,
        ...(activeSampleName ? { sample: activeSampleName } : {}),
        ...(bundleJson ? { bundleJson } : {}),
        ...(title ? { title } : {}),
      }
    : {
        kind: "fhir-bundle" as const,
        ...(bundleJson ? { bundleJson } : {}),
        ...(title ? { title } : {}),
      };

  try {
    sessionStorage.setItem("shc2:compose-handoff", JSON.stringify(handoff));
  } catch {
    if (codecName) {
      try {
        sessionStorage.setItem(
          "shc2:compose-handoff",
          JSON.stringify({
            kind: handoff.kind,
            codec: codecName,
            ...(activeSampleName ? { sample: activeSampleName } : {}),
            ...(title ? { title } : {}),
          }),
        );
      } catch {
        // storage unavailable; URL query params still carry codec & sample
      }
    }
  }

  const target = codecName
    ? `../compose/?from=view&codec=${encodeURIComponent(codecName)}${activeSampleName ? `&sample=${encodeURIComponent(activeSampleName)}` : ""}`
    : "../compose/?from=view";
  location.href = target;
}

/* ---------- Global Events ---------- */

window.addEventListener("hashchange", () => show(sourceFromLocation(location)));
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = window.setTimeout(drawCharts, 120); });
document.addEventListener("toggle", () => drawCharts(), true);

document.addEventListener("click", (ev) => {
  const t = ev.target as Element;

  const shc2Dl = t.closest<HTMLAnchorElement>("[data-shc2-download]");
  if (shc2Dl) {
    const file = activeLinkedFile(activeState?.resolvedShlink ?? null);
    const raw = file?.shc2RawBytes;
    if (raw) {
      revokeShc2BlobUrl();
      activeShc2BlobUrl = URL.createObjectURL(new Blob([raw], { type: "application/shc2" }));
      shc2Dl.href = activeShc2BlobUrl;
    } else {
      ev.preventDefault();
    }
    return;
  }

  if (t.closest("#shl-fetch")) {
    void handleFetchShlink();
    return;
  }

  const fileBtn = t.closest<HTMLElement>("[data-shl-file]");
  if (fileBtn && activeState?.resolvedShlink) {
    const idx = Number(fileBtn.dataset.shlFile);
    if (Number.isInteger(idx) && idx >= 0 && idx < activeState.resolvedShlink.resolvedFiles.length) {
      activeState.resolvedShlink.activeIndex = idx;
      activeState.viewMode = "remote";
      activeState.activePluginId = null;
      renderActive(false, null);
    }
    return;
  }

  const modeBtn = t.closest<HTMLElement>("[data-shl-mode]");
  if (modeBtn && activeState) {
    const nextMode = modeBtn.dataset.shlMode === "remote" ? "remote" : "offline";
    if (activeState.viewMode !== nextMode) {
      activeState.viewMode = nextMode;
      activeState.activePluginId = null;
      renderActive(false, null);
    }
    return;
  }

  const tabBtn = t.closest<HTMLElement>("[data-plugin-tab]");
  if (tabBtn && activeState) {
    const nextId = tabBtn.dataset.pluginTab!;
    if (activeState.activePluginId !== nextId) {
      activeState.activePluginId = nextId;
      renderActive(false, null);
    }
    return;
  }
  if (t.closest("#pivot-compose, [data-pivot-compose]")) {
    handlePivotToCompose();
    return;
  }
  if (t.closest("[data-tamper-card]")) {
    handleTamperOneBit();
    return;
  }
  if (t.closest("[data-history-back]")) {
    history.back();
    return;
  }

  const dp = t.closest<HTMLElement>("[data-dp]");
  if (dp) {
    const k = dp.dataset.dp;
    if (k === "close") unpin();
    else {
      const key = k === "prev" ? "ArrowLeft" : k === "next" ? "ArrowRight" : k === "prevcycle" ? "ArrowUp" : "ArrowDown";
      const n = stepKey(key);
      if (n != null && n !== pinnedDay()) pin(n);
    }
    return;
  }

  const jump = t.closest<HTMLAnchorElement>("a[data-jump]");
  if (jump) {
    const target = document.getElementById(jump.dataset.jump!);
    if (target) {
      ev.preventDefault();
      target.scrollIntoView({ block: "start" });
      const h = target.querySelector<HTMLElement>("h2") ?? target;
      h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
    }
    return;
  }

  const hashAnchor = t.closest<HTMLAnchorElement>('a[href^="#"]');
  if (hashAnchor) {
    const frag = hashAnchor.getAttribute("href")!.slice(1);
    if (frag && !frag.startsWith(SCHEME) && !frag.startsWith("sample=")) {
      const target = document.getElementById(frag);
      if (target) {
        ev.preventDefault();
        target.scrollIntoView({ block: "start" });
        const h = target.querySelector<HTMLElement>("h2") ?? target;
        h.setAttribute("tabindex", "-1");
        h.focus({ preventScroll: true });
        return;
      }
    }
  }

  if (t.closest("[data-qr-open]")) { (document.getElementById("qr-big") as HTMLDialogElement | null)?.showModal(); return; }
  if (t.closest("[data-qr-close]")) { (document.getElementById("qr-big") as HTMLDialogElement | null)?.close(); return; }
  if (t instanceof HTMLDialogElement && t.id === "qr-big") { t.close(); return; }

  const a = t.closest<HTMLAnchorElement>('a[href^="#"]');
  if (a && current) history.replaceState({ ...(history.state ?? {}), y: Math.round(scrollY) }, "");

  if (t.closest("#show")) {
    const text = (document.getElementById("paste") as HTMLTextAreaElement).value.trim();
    const at = text.indexOf(SCHEME);
    if (at >= 0 && !text.startsWith("{")) { location.hash = SCHEME + text.slice(at + SCHEME.length).replace(/\s+/g, ""); return; }
    history.replaceState(null, "", location.pathname + location.search);
    show({ kind: "json", text }, true);
    return;
  }

  const hit = t.closest<HTMLElement>("[data-i]");
  if (hit && current && !hit.closest("#day")) pin(+hit.getAttribute("data-i")!, hit);
});

const canHover = matchMedia("(hover: hover)").matches;
document.addEventListener("mouseover", (ev) => {
  if (!canHover || !current) return;
  const t = ev.target as Element;
  if (t.closest("#day")) return;
  const hit = t.closest<HTMLElement>("[data-i]");
  if (hit) preview(+hit.getAttribute("data-i")!);
  else endPreview();
});

document.addEventListener("keydown", (ev) => {
  if (!current) return;
  const t = ev.target as HTMLElement;
  const onCell = !!t.closest?.("[data-i]") && !t.closest("#day");
  if (ev.key === "Escape" && isPinned()) { ev.preventDefault(); unpin(); return; }
  if ((ev.key === "Enter" || ev.key === " ") && onCell) { ev.preventDefault(); pin(+t.closest<HTMLElement>("[data-i]")!.getAttribute("data-i")!, t); return; }
  if (!isPinned() || (!onCell && !t.closest("#day"))) return;
  const n = stepKey(ev.key);
  if (n != null) { ev.preventDefault(); pin(n, onCell ? t : null); }
});

document.addEventListener("dragover", (ev) => ev.preventDefault());
document.addEventListener("drop", async (ev) => {
  ev.preventDefault();
  const f = ev.dataTransfer?.files?.[0];
  const text = f ? await f.text() : ev.dataTransfer?.getData("text/plain");
  if (text) { history.replaceState(null, "", location.pathname + location.search); show({ kind: "json", text }, true); }
});

show(sourceFromLocation(location));
