/**
 * BuildPages.tsx — builds the /build/ hub and all 4 task-shaped role guides using React 19 SSR:
 *   /build/               Hub introducing the 4 role guides
 *   /build/read/          Reader guide (parse, check-then-show order, Worker sandbox, linked records, trust UI)
 *   /build/make/          App developer guide (+ runnable /build/make/example/)
 *   /build/issue/         Issuer guide (AKP JWKS, 4-hex hash lists, signed cards, application/shc2, revocation)
 *   /build/codec/         Codec author roadmap linking the 3 authoring playbooks and closed-profile suites
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toCardContents } from "../../../codecs/cycle-log/to-bundle.ts";
import { pack } from "../../../src/card.ts";
import { callCodecExport, encodeCodec, runCodec, STATUS } from "../../../src/host.ts";
import { bytesToDigits, SCHEME, toViewerQr, VIEWER } from "../../../src/transport.ts";
import { capacity } from "../../site/shared/qrfit.ts";
import { highlightCode } from "../../site/highlight.ts";
import { renderStaticPageHtml, REPO } from "../../components/SiteLayout.tsx";

const repo = join(import.meta.dir, "../../..");
const num = new Intl.NumberFormat("en-US");
const CYCLE_LOG_WASM_PATH = join(repo, "codecs/cycle-log/cycle-log.wasm");

/** The published teaching example: three months of bleeding days (codecs/cycle-log/examples). */
export const EXAMPLE_PATH = "codecs/cycle-log/examples/minimal-teaching.model.json";
export const EXAMPLE_CARD_PATH = "codecs/cycle-log/examples/minimal-teaching.card.json";
const exampleText = readFileSync(join(repo, EXAMPLE_PATH), "utf8");
export const EXAMPLE_MODEL = JSON.parse(exampleText);
export const EXAMPLE_CARD = toCardContents(EXAMPLE_MODEL);
const exampleCardText = JSON.stringify(EXAMPLE_CARD, null, 2);

export const CYCLE_LOG_SHA256_BYTES = new Uint8Array(
  createHash("sha256").update(readFileSync(CYCLE_LOG_WASM_PATH)).digest(),
);
export const CYCLE_LOG_SHA256 = Buffer.from(CYCLE_LOG_SHA256_BYTES).toString("hex");

/** The example's code, with the site's address and the library's address filled in. */
export function exampleCode(site: string, lib: string): string {
  return `import { bytesToDigits, digitsToBytes, encodeQr, qrToSvg, pack, parse, runCodec } from "${lib}";

const SITE = "${site}";
const CYCLE_LOG_SHA256 = "${CYCLE_LOG_SHA256}";
const hexToBytes = (h) => Uint8Array.from(h.match(/../g), (b) => parseInt(b, 16));

// 1. Card contents: a closed FHIR R4 Bundle wrapped in { bundle?, shlink? } conforming to
//    codecs/cycle-log/model.d.ts and the shc2-cycle-log-bundle closed profile.
const cardContents = await (await fetch(SITE + "${EXAMPLE_CARD_PATH}")).json();

// 2. Load the hash-addressed cycle-log codec by its SHA-256 digest and encode the closed FHIR Bundle.
const wasm = new Uint8Array(await (await fetch(SITE + "codecs/sha256/" + CYCLE_LOG_SHA256 + ".wasm")).arrayBuffer());
const { instance } = await WebAssembly.instantiate(wasm, {}); // no imports: it can only compute
const { memory, shc_alloc, shc_encode } = instance.exports;
const json = new TextEncoder().encode(JSON.stringify(cardContents));
const ptr = shc_alloc(json.length);
new Uint8Array(memory.buffer, ptr, json.length).set(json);
const at = shc_encode(ptr, json.length); // a 12-byte record: status, output pointer, output length
const rec = new DataView(memory.buffer, at, 12);
const status = rec.getInt32(0, true);
const output = new Uint8Array(memory.buffer, rec.getUint32(4, true), rec.getUint32(8, true)).slice();
if (status !== 0) {
  // 1 MALFORMED, 2 UNSUPPORTED, 3 LIMIT; the message names the closed-profile rule violated
  throw new Error(\`refused (\${status}): \${new TextDecoder().decode(output)}\`);
}

// 3. The card: the 33-byte hash-addressed codec reference (0x00 || sha256), the codec's input, and a
//    2-byte check (the first 2 bytes of the SHA-256 of the rest), which pack() appends.
const card = pack({ codec: { sha256: hexToBytes(CYCLE_LOG_SHA256) }, input: output });

// 4. The QR text: the site's address, "#shc2:/", then 17 digits for every 7 bytes.
const prefix = SITE + "#shc2:/";
const digits = bytesToDigits(card);
const qr = encodeQr([{ mode: "byte", data: prefix }, { mode: "numeric", data: digits }], { ecLevel: "L" });
const svg = qrToSvg(qr); // an <svg> string: dark modules on white, with the quiet zone

// Receiving: digits -> card -> codec by SHA-256 -> identical closed FHIR Bundle.
const received = parse(digitsToBytes(digits)); // checks the check, then { codec: { sha256 }, input }
const { bundle } = await runCodec(wasm, received.input); // checks the module, runs a fresh instance
console.log(\`card \${card.length} bytes, \${digits.length} digits, QR Version \${qr.version}; read back: \${bundle.entry.length} entries\`);
`;
}

export interface DevFacts {
  cardBytes: number;
  digits: string;
  entries: number;
  bundleBytes: number;
  qrVersion: number;
  refusals: { change: string; message: string }[];
}

const PROD = VIEWER.replace(/#$/, "");
const registryCodecs = JSON.parse(readFileSync(join(repo, "registry.json"), "utf8")).codecs as {
  id: number;
  name: string;
}[];
const FHIR_GENERIC_ID = registryCodecs.find((c) => c.name === "fhir-generic")!.id;
const hexByte = (n: number) => `0x${n.toString(16).padStart(2, "0")}`;

export interface BuildPagesOutput {
  index: string;
  read: string;
  make: string;
  makeExample: string;
  issue: string;
  codec: string;
  facts: DevFacts;
}

function HighlightedCode({
  code,
  lang,
  filename,
  className,
  copyable = true,
}: {
  code: string;
  lang?: string;
  filename?: string;
  className?: string;
  copyable?: boolean;
}) {
  const { html, lang: resolvedLang, label } = highlightCode(code, lang);
  const trimmedFilename = filename?.trim() ?? "";
  const extraClass = className ? ` ${className.trim()}` : "";
  const hasLabel = Boolean(trimmedFilename || label);
  const plainClass = !hasLabel ? " code-plain" : "";
  const codeClass = resolvedLang && resolvedLang !== "text" ? `language-${resolvedLang}` : undefined;

  return (
    <div className={`codeblock lang-${resolvedLang}${plainClass}${extraClass}`}>
      {(hasLabel || copyable) && (
        <div className={`code-head${!hasLabel ? " code-head-plain" : ""}`}>
          {hasLabel && (
            <span className="code-label">
              {trimmedFilename && <span className="code-file">{trimmedFilename}</span>}
              {label && <span className={trimmedFilename ? "code-lang" : "code-lang code-lang-only"}>{label}</span>}
            </span>
          )}
          {copyable && (
            <button type="button" className="code-copy" aria-label="Copy code">
              <svg
                className="ico-copy"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
              </svg>
              <span className="code-copy-lbl">Copy</span>
            </button>
          )}
        </div>
      )}
      <pre tabIndex={0}>
        <code className={codeClass} dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}

export async function buildPages(opts?: { codecCount?: number }): Promise<BuildPagesOutput> {
  const codecCountLabel = opts?.codecCount ? `all ${opts.codecCount}` : "all";
  /* ---- Live measurements for /build/make/ ---- */
  const mod = await WebAssembly.compile(new Uint8Array(readFileSync(CYCLE_LOG_WASM_PATH)));
  const enc = await encodeCodec(mod, EXAMPLE_CARD);
  const dec = await runCodec(mod, enc.bytes);
  const card = pack({ codec: { sha256: CYCLE_LOG_SHA256_BYTES }, input: enc.bytes });
  const digits = bytesToDigits(card);
  const qr = toViewerQr(card, { ecLevel: "L" });
  const badStatusCard = structuredClone(EXAMPLE_CARD);
  badStatusCard.bundle.entry[1].resource.status = "entered-in-error";
  const badDateCard = structuredClone(EXAMPLE_CARD);
  badDateCard.bundle.entry[1].resource.effectiveDateTime = "2026-02-30";
  const bareBundle = structuredClone(EXAMPLE_CARD.bundle);
  const refusals = await Promise.all(
    [
      { change: `entry[1].resource.status = "entered-in-error"`, model: badStatusCard },
      { change: `entry[1].resource.effectiveDateTime = "2026-02-30"`, model: badDateCard },
      { change: `bare Bundle (missing { bundle } wrapper)`, model: bareBundle },
    ].map(async (r) => {
      const out = await callCodecExport(mod, "shc_encode", JSON.stringify(r.model));
      if (out.status === 0) throw new Error(`expected the codec to refuse ${r.change}`);
      return { change: r.change, message: `${STATUS[out.status]}: ${out.text}` };
    }),
  );
  const facts: DevFacts = {
    cardBytes: card.length,
    digits,
    entries: dec.bundle.entry.length,
    bundleBytes: Buffer.byteLength(JSON.stringify(dec.bundle), "utf8"),
    qrVersion: qr.version,
    refusals,
  };

  const cap40Viewer = capacity(40, "viewer");

  /* ---- /build/ (hub) ---- */
  const index = renderStaticPageHtml({
    title: "Build: SMART Health Cards Lab",
    description: "Task-shaped implementation guides for readers, app developers, issuers, and codec authors.",
    current: "build",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Build</p>
          <h1>Build</h1>
          <p className="lede">
            Pick the guide that matches what you are building — reading cards, creating cards in an app, issuing signed
            records, or authoring a new codec. Each guide links directly to the{" "}
            <a href="../spec/">normative specifications</a> for exact wire details.
          </p>
        </div>

        <section id="roles">
          <h2>Choose your role</h2>
          <div className="card-grid card-grid-2">
            <article className="card-tile">
              <h3>
                <a href="read/">Read a card</a> <span className="tag">Reader</span>
              </h3>
              <p>
                Scan or open a card, verify integrity and issuer signatures before decoding, run codecs inside a
                sandboxed Web Worker, fetch linked records safely, and display clear trust states.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="read/">
                  Reader guide
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="make/">Make a card</a> <span className="tag">App developer</span>
              </h3>
              <p>
                Turn clinical data into a scannable QR card using <code>fhir-generic</code> for any FHIR Bundle or a
                specialty domain codec for tighter packing, trim to fit a target QR size, and run the live browser
                example.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="make/">
                  App developer guide
                </a>{" "}
                <a className="button small" href="make/example/">
                  Run live example
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="issue/">Issue signed cards</a> <span className="tag">Issuer</span>
              </h3>
              <p>
                Publish issuer signing keys, choose between post-quantum hash lists, inline QR signatures, and inline
                file/URL signatures, host card-bound linked records, and revoke cards when needed.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="issue/">
                  Issuer guide
                </a>{" "}
                <a className="button small" href="../compose/">
                  Try in Compose
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="codec/">Write a codec</a> <span className="tag">Codec author</span>
              </h3>
              <p>
                Define closed FHIR R4 profiles, benchmark against <code>fhir-generic</code> first, then build a
                sandboxed, deterministic WebAssembly codec and a FHIR-native viewer plugin.
              </p>
              <p className="note" style={{ margin: "0 0 var(--space-2)" }}>
                <b>Authoring guides:</b> <a href="codec/making-a-codec/">Making a codec</a> ·{" "}
                <a href="codec/schema-guide/">
                  Schema guide (<code>model.d.ts</code>)
                </a>{" "}
                · <a href="codec/visualization-guide/">Visualization guide</a>
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="codec/">
                  Codec author guide
                </a>
              </p>
            </article>
          </div>
        </section>

        <section id="agents">
          <h2>Building with a coding agent?</h2>
          <p className="prose">
            Machine-readable guides and bundled specifications are generated directly from the live specs and codec
            manifests:
          </p>
          <p className="actions">
            <a className="button" href="../llms.txt">
              llms.txt
            </a>{" "}
            <a className="button" href="../llms-full.txt">
              llms-full.txt
            </a>{" "}
            <a className="button" href="../registry.json">
              registry.json
            </a>{" "}
            <a className="button" href="../lib/shc2.js">
              lib/shc2.js
            </a>
          </p>
        </section>
      </>
    ),
  });

  /* ---- /build/read/ ---- */
  const read = renderStaticPageHtml({
    title: "Read a card: SMART Health Cards Lab",
    description:
      "Reader implementation guide: check-then-show parse order, verification and outright refusals, Web Worker sandbox, linked records, and trust UI.",
    current: "build",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">Build</a>
            </li>
            <li aria-current="page">Read a card</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Guide · Reader</p>
          <h1>Read a card</h1>
          <p className="lede">
            Verify cards safely before decoding them, run WebAssembly codecs inside an isolated Worker, resolve linked
            records, and show accurate trust states to users.
          </p>
        </div>

        <section id="check-order">
          <h2>1. Follow the fixed check-then-show order</h2>
          <ol className="dense prose">
            <li>
              <b>Transport decode:</b> extract text after <code>{SCHEME}</code> and convert numeric digits or{" "}
              <code>{SCHEME}b/</code> base64url to raw bytes (
              <a href="../../spec/transport/">
                <code>spec/transport.md</code>
              </a>
              ). Refuse invalid text outright.
            </li>
            <li>
              <b>Integrity check &amp; wrapper parse:</b> verify the trailing 2-byte SHA-256 check, dispatch the
              optional <code>0x80 0x00</code> authentication wrapper, and parse the inner card body (
              <a href="../../spec/card/">
                <code>spec/card.md</code>
              </a>
              ). Refuse damaged cards and reserved tags outright.
            </li>
            <li>
              <b>Authenticate before running any codec:</b>
              <ul>
                <li>
                  <b>Unsigned:</b> record neutral unsigned state.
                </li>
                <li>
                  <b>
                    Hash-listed (<code>0x80 0x00 0x01</code>):
                  </b>{" "}
                  compute salted hash, fetch 4-hex bucket (<code>/.well-known/shc2-hashes/&lt;4-hex&gt;.json</code>) and
                  issuer JWKS, verify <code>ML-DSA-65</code> signature, required claims, expiry, revocation, and
                  membership (
                  <a href="../../spec/auth/">
                    <code>spec/auth.md</code>
                  </a>
                  ).
                </li>
                <li>
                  <b>
                    Signed (<code>0x80 0x00 0x02</code>):
                  </b>{" "}
                  Enforce your reader&apos;s <code>allowedAlgs</code> policy first (pass{" "}
                  <code>[AUTH_ALG.ML_DSA_65]</code> to require post-quantum signatures; disallowed algorithms return{" "}
                  <code>unsupported-alg</code>). Then match the issuer key strictly by <code>alg_id</code> and verify
                  the signature — <code>ML-DSA-65</code> (<code>alg_id = 1</code>, post-quantum) via WebCrypto or the
                  built-in <code>verify/ml-dsa-65.wasm</code> verifier, or <code>ES384</code> (<code>alg_id = 4</code>,
                  classical, not quantum-safe) via native WebCrypto. For linked records, also require{" "}
                  <code>bind_kind === 0x01</code> matching <code>SHA-256(scanned_card_body)</code>.
                </li>
              </ul>
            </li>
            <li>
              <b>Pin check &amp; static audit:</b> fetch registered codec (verifying mandatory{" "}
              <code>registry.json</code> <code>sha256</code> pin) or hash-addressed codec (verifying exact 32-byte{" "}
              <code>sha256</code>), then run <code>auditWasm</code> (
              <a href="../../spec/registry/">
                <code>spec/registry.md</code>
              </a>
              ,{" "}
              <a href="../../spec/codec-abi/">
                <code>spec/codec-abi.md</code>
              </a>
              ).
            </li>
            <li>
              <b>Sandboxed execution:</b> run the codec in a fresh isolated Web Worker (<code>src/worker-host.ts</code>)
              with host policy limits (recommended mobile web defaults: 16 MiB module, 4 KiB QR input / 16 MiB linked
              input, 64 MiB / 1,024 pages memory, 32 MiB output, 2,000 ms timeout).
            </li>
            <li>
              <b>Show with exact trust wording:</b> never hide a failed auth check behind a generic error, never use the
              word &quot;verified&quot; unless every applicable check passed, and clearly label derived clinical outputs
              and <code>SUBSETTED</code> bundles (
              <a href="../../spec/reader/">
                <code>spec/reader.md</code>
              </a>
              ).
            </li>
          </ol>
        </section>

        <section id="minimal-code">
          <h2>
            2. Minimal decode flow with <code>lib/shc2.js</code>
          </h2>
          <HighlightedCode
            code={`import { cardBytesFromText, parse, runCodec } from "${PROD}lib/shc2.js";

export async function readUnsignedCard(scannedText, fetchCodecWasm) {
  const raw = cardBytesFromText(scannedText);      // Step 1: digits or shc2:/b/
  const { codec, input } = parse(raw);             // Step 2: 2-byte SHA-256 check + codec ref
  const wasm = await fetchCodecWasm(codec);        // Step 4: verify sha256 pin before running
  const { bundle, shlink, info } = await runCodec(wasm, input); // Step 5: audit + fresh instance
  const isReduced = bundle?.meta?.tag?.some((t) => t.code === "SUBSETTED") ?? false;
  return { bundle, shlink, info, isReduced };
}`}
            lang="js"
            filename="read-card.mjs"
          />
          <p className="prose">
            For full browser production readers with authentication wrappers, Web Worker isolation, and linked-record
            resolution, see the reference implementation in{" "}
            <a href={`${REPO}/blob/main/src/worker-host.ts`}>
              <code>src/worker-host.ts</code>
            </a>
            ,{" "}
            <a href={`${REPO}/blob/main/src/auth.ts`}>
              <code>src/auth.ts</code>
            </a>
            ,{" "}
            <a href={`${REPO}/blob/main/src/shl.ts`}>
              <code>src/shl.ts</code>
            </a>
            , and{" "}
            <a href={`${REPO}/blob/main/viewer/src/load.ts`}>
              <code>viewer/src/load.ts</code>
            </a>
            .
          </p>
        </section>

        <section id="linked">
          <h2>3. Resolving linked records safely</h2>
          <ul className="dense prose">
            <li>
              <b>Never auto-fetch on loud failures:</b> if the scanned card failed hash-list or signature verification
              loudly, require an explicit warned user click before fetching <code>shlink.url</code> (
              <a href="../../spec/reader/">
                <code>spec/reader.md</code> §3.1
              </a>
              ).
            </li>
            <li>
              <b>Direct &amp; Manifest modes:</b> support direct <code>flag: &quot;U&quot;</code> static{" "}
              <code>GET</code> and manifest <code>POST</code> (with optional passcode <code>P</code> and multi-file
              manifests). Reject <code>zip: &quot;DEF&quot;</code> on <code>application/shc2</code> and enforce a
              bounded streaming inflate cap (<code>maxInflateBytes</code>) on deflate-compressed JSON payloads (
              <a href="../../spec/linked-records/">
                <code>spec/linked-records.md</code>
              </a>
              ).
            </li>
            <li>
              <b>Verify card binding:</b> when a linked <code>application/shc2</code> file is signed, check that{" "}
              <code>bind_kind === 0x01</code> and <code>binds_sha256</code> equals{" "}
              <code>SHA-256(scanned_card_body)</code>; otherwise show loud untrusted treatment:{" "}
              <em>&quot;Signed by &lt;iss&gt;, but not issued for this card&quot;</em>.
            </li>
          </ul>
          <p className="actions">
            <a className="button primary" href="../../learn/trust/">
              Test all 11 trust states live
            </a>{" "}
            <a className="button" href="../../spec/reader/">
              Read spec/reader.md
            </a>
          </p>
        </section>
      </>
    ),
  });

  /* ---- /build/make/ ---- */
  const make = renderStaticPageHtml({
    title: "Make a card: SMART Health Cards Lab",
    description:
      "App developer guide: pick a codec, encode a closed or open FHIR Bundle inside { bundle?, shlink? }, draw the QR code, handle refusals, and run the live browser example.",
    current: "build",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">Build</a>
            </li>
            <li aria-current="page">Make a card</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Guide · App developer</p>
          <h1>Make a card</h1>
          <p className="lede">
            Pack clinical data into a scannable QR card — using <code>fhir-generic</code> for any FHIR Bundle or a
            specialty domain codec for tighter compression — and test your output live in the browser.
          </p>
          <aside className="notice" aria-label="Universal FHIR Bundle codec">
            <p>
              <b>Have any FHIR R4–R6 Bundle or need a link-only card?</b> Start with{" "}
              <a href="../../codecs/fhir-generic/">
                <code>fhir-generic</code>
              </a>{" "}
              (registry ID {FHIR_GENERIC_ID}, <code>{hexByte(FHIR_GENERIC_ID)}</code>) — it compresses any FHIR R4–R6
              Bundle with pure-spec schema and terminology tables (no domain profile needed) and supports embedded SMART
              Health Links out of the box.{" "}
              <a href="../../compose/">Try it in Compose →</a>
            </p>
          </aside>
        </div>

        <section id="model">
          <h2>1. Assemble or project the closed FHIR Bundle</h2>
          <div className="prose">
            <p>
              Every codec in the platform — the registered baselines (<code>raw-json</code> and{" "}
              <code>fhir-generic</code>) and all 14 hash-addressed domain codecs, including{" "}
              <a href="../../codecs/cycle-log/">
                <code>cycle-log</code>
              </a>{" "}
              — speaks one exact JSON card-contents contract on both <code>shc_encode</code> and <code>shc_decode</code>
              : <code>{'{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }'}</code> (at least one present; bare
              top-level <code>Bundle</code> objects are rejected).
            </p>
            <p>
              The walkthrough below uses{" "}
              <a href="../../codecs/cycle-log/">
                <code>cycle-log</code>
              </a>{" "}
              (hash-addressed, <code>0x00 || sha256</code>,{" "}
              <a href={`../../codecs/sha256/${CYCLE_LOG_SHA256}.wasm`}>
                <code>codecs/sha256/{CYCLE_LOG_SHA256.slice(0, 12)}….wasm</code>
              </a>
              ): the sending app passes a pure closed FHIR R4 <code>Bundle</code> inside <code>{'{ "bundle": ... }'}</code>{" "}
              to <code>shc_encode</code>, and the receiving app runs the exact same WebAssembly module to decode the
              identical closed FHIR R4 <code>Bundle</code> (<code>shc_encode(shc_decode(wire)) === wire</code>{" "}
              bit-for-bit idempotent, at zero extra QR wire bytes).
            </p>
            <aside className="notice" aria-label="Ways to produce closed FHIR card contents">
              <p>
                <b>
                  How to build <code>{"{ bundle }"}</code> for a domain codec:
                </b>
              </p>
              <ul className="dense">
                <li>
                  <b>Build the closed FHIR R4 Bundle directly</b> from <code>model.d.ts</code> and the codec&apos;s
                  closed FSH profiles. Optional <code>codec-derived</code> summaries can be omitted or supplied for
                  verification inside WASM.
                </li>
                <li>
                  <b>Project an existing EHR FHIR Bundle</b> with a codec&apos;s <code>fromBundle(bundle)</code> helper
                  (available on{" "}
                  <a href="../../codecs/ips-full/">
                    <code>ips-full</code>
                  </a>
                  ,{" "}
                  <a href="../../codecs/bp-smbp/">
                    <code>bp-smbp</code>
                  </a>
                  , and{" "}
                  <a href="../../codecs/cgm-agp/">
                    <code>cgm-agp</code>
                  </a>
                  ). It returns <code>clinicalUnmapped[]</code> so unmapped clinical items are never silently dropped,
                  and enforces strict mode whenever the closed Bundle profile URL is declared.
                </li>
              </ul>
              <p>
                For arbitrary open FHIR Bundles without a domain codec, use{" "}
                <a href="../../codecs/fhir-generic/">
                  <code>fhir-generic</code>
                </a>{" "}
                instead.
              </p>
            </aside>
            <p>
              The card-contents contract is defined by{" "}
              <a href="../../codecs/cycle-log/model.d.ts" download>
                <code>model.d.ts</code>
              </a>{" "}
              (<a href="../../codecs/cycle-log/model.d.ts.txt">view as text</a>), derived{" "}
              <a href="../../codecs/cycle-log/model.schema.json">JSON Schema</a>, and closed{" "}
              <a href="../../codecs/cycle-log/profiles/">FSH FHIR R4 profiles</a>, mirroring each closed{" "}
              <code>StructureDefinition</code> 1:1. The smallest teaching card (
              <a href={`../../${EXAMPLE_CARD_PATH}`}>
                <code>minimal-teaching.card.json</code>
              </a>
              ):
            </p>
          </div>
          <HighlightedCode
            code={`${exampleCardText.split("\n").slice(0, 48).join("\n")}\n  ...\n}`}
            lang="json"
            filename="minimal-teaching.card.json (excerpt)"
          />
          <p className="prose">
            Encoded by <code>cycle-log</code>, this becomes a card of <b>{num.format(facts.cardBytes)} bytes</b> (
            {num.format(digits.length)} digits, QR Version {facts.qrVersion}-L with viewer URL prefix) that expands to a
            FHIR Bundle of {num.format(facts.entries)} entries ({num.format(facts.bundleBytes)} bytes). See all sample
            records on the <a href="../../codecs/cycle-log/#sample-files">cycle-log hub</a>.
          </p>
        </section>

        <section id="budget">
          <h2>
            2. Fit to a QR target{" "}
            <em>
              (optional: <code>fitToBudget</code>)
            </em>
          </h2>
          <div className="prose">
            <p>
              Codecs are lossless serializers; when a longitudinal record (such as a 14-day CGM trace or 10-second ECG
              strip) exceeds your QR scan target (e.g., Version 25-L for phone screens), call <code>fitToBudget</code>{" "}
              from{" "}
              <a href="../../lib/shc2.js">
                <code>lib/shc2.js</code>
              </a>{" "}
              with the codec&apos;s ordered <code>BUDGET_STEPS</code> (<code>codecs/&lt;name&gt;/budget.ts</code>).
              Whenever a step subsets clinical data (<code>setsSubsetted: true</code>), reserve <code>shlink</code>{" "}
              bytes (<code>reserveShlinkBytes: 110</code>) and attach an embedded SMART Health Link to the full record.
            </p>
          </div>
          <HighlightedCode
            code={`import { fitToBudget, pack } from "./shc2.mjs";
import { BUDGET_STEPS } from "./codecs/cgm-agp/budget.ts";

// cgmCard is a closed FHIR card-contents envelope: { bundle: Shc2CgmAgpBundle }
const result = await fitToBudget(
  cgmCard,
  BUDGET_STEPS,
  (card) => pack({ codec: { sha256: cgmSha256 }, input: encodeCgm(card) }),
  { targetQrVersion: 25, reserveShlinkBytes: 110 },
);
if (result.shlinkRecommended) {
  result.model.shlink = await publishFullRecordShl(cgmCard);
}`}
            lang="js"
            filename="fit-to-budget.mjs"
          />
          <p className="actions">
            <a className="button" href="../../compose/?codec=cgm-agp&sample=libre-14d">
              Try fitToBudget live in Compose (14-day CGM) →
            </a>
          </p>
        </section>

        <section id="encode">
          <h2>3. Encode it and draw the QR code</h2>
          <p className="prose">
            This script fetches the example closed FHIR card contents, loads the hash-addressed <code>cycle-log</code>{" "}
            module (<code>codecs/sha256/{CYCLE_LOG_SHA256.slice(0, 12)}….wasm</code>) and{" "}
            <a href="../../lib/shc2.js">
              <code>lib/shc2.js</code>
            </a>
            , encodes the closed FHIR Bundle, draws an SVG QR code, and decodes it back. It runs as shown in Bun or
            Node:
          </p>
          <HighlightedCode
            code={`curl -o shc2.mjs ${PROD}lib/shc2.js
# save the code below as example.mjs, then:
node example.mjs      # or: bun example.mjs`}
            lang="bash"
            filename="Terminal"
          />
          <p className="prose">
            In a browser, a <code>&lt;script type=&quot;module&quot;&gt;</code> can import{" "}
            <code>{PROD}lib/shc2.js</code> directly.
          </p>
          <HighlightedCode code={exampleCode(PROD, "./shc2.mjs")} lang="js" filename="example.mjs" />
          <p className="prose">
            For text messaging or clipboard sharing (never QR codes), <code>toLinkText(card, SITE + &quot;#&quot;)</code>{" "}
            writes the same card as an inline <code>#{SCHEME}b/</code> URL (~45% shorter than decimal digits). Remember
            that a URL pasted into a message persists wherever that message is stored.
          </p>
          <p className="actions">
            <a className="button primary" href="example/">
              Run this example in the browser
            </a>{" "}
            <a className="button" href="../../compose/">
              Try Compose
            </a>
          </p>
        </section>

        <section id="refusals">
          <h2>4. Handle encoder refusals</h2>
          <div className="prose">
            <p>
              A canonical encoder refuses any input that violates its closed FHIR R4 profiles or cannot be represented
              verbatim; it never silently drops or rounds a clinical value. The status code classifies the refusal (
              <code>1 MALFORMED</code>, <code>2 UNSUPPORTED</code>, <code>3 LIMIT</code>) and the UTF-8 message names
              the rule or field at fault:
            </p>
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Change to the card contents</th>
                  <th>
                    What <code>shc_encode</code> returns
                  </th>
                </tr>
              </thead>
              <tbody>
                {refusals.map((r) => (
                  <tr key={r.change}>
                    <td>
                      <code>{r.change}</code>
                    </td>
                    <td>
                      <code>{r.message}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="prose">
            <code>LIMIT</code> means the data is valid but exceeds one card&apos;s size or work budget (at most{" "}
            {num.format(cap40Viewer)} bytes with this site&apos;s viewer prefix at Version 40-L). To stay within a
            smaller QR target, run{" "}
            <a href="#budget">
              <code>fitToBudget</code>
            </a>{" "}
            (or trim older entries and add the FHIR <code>v3-ObservationValue#SUBSETTED</code> tag on{" "}
            <code>bundle.meta.tag</code> so readers mark the card <code>SUBSETTED</code>), or carry the full record via
            an embedded SMART Health Link (
            <a href="../../spec/linked-records/">
              <code>spec/linked-records.md</code>
            </a>
            ).
          </p>
        </section>

        <section id="next">
          <h2>Next steps</h2>
          <p className="actions">
            <a className="button" href="../read/">
              Read a card
            </a>{" "}
            <a className="button" href="../issue/">
              Add issuer signing
            </a>{" "}
            <a className="button" href="../../spec/transport/">
              Transport spec
            </a>
          </p>
        </section>
      </>
    ),
  });

  /* ---- /build/make/example/ ---- */
  const makeExampleScript = `
import { toLinkText } from "../../../lib/shc2.js";
${exampleCode("../../../", "../../../lib/shc2.js").replace(`const SITE = "../../../";`, `const SITE = new URL("../../../", location.href).href;`)}
const fmt = new Intl.NumberFormat("en-US");
const bundleJson = JSON.stringify(bundle);
const bundleBytes = new TextEncoder().encode(bundleJson).length;
const ratio = card.length > 0 ? Math.round(bundleBytes / card.length) : 1;
const viewBase = new URL("../../../view/", location.href).href;
const compactLink = toLinkText(card, viewBase + "#");
const relativeViewHref = toLinkText(card, "../../../view/#");
const qrText = prefix + digits;

window.example = { cardBytes: card.length, digits, version: qr.version, entries: bundle.entry.length, firstEntry: bundle.entry[0].resource.resourceType };

document.getElementById("qr").innerHTML = svg.replace("<svg ", '<svg aria-hidden="true" ');
const qrLink = document.getElementById("qr-link");
qrLink.href = relativeViewHref;
qrLink.setAttribute("aria-label", \`Open this Version \${qr.version}-L card (\${card.length} bytes) in Viewer\`);

document.getElementById("card-ver-badge").textContent = \`Version \${qr.version}-L · Unsigned\`;
document.getElementById("qr-caption").textContent = \`Version \${qr.version}-L · \${qr.size}×\${qr.size} modules · \${fmt.format(digits.length)} digits — click QR or scan with a phone camera\`;
document.getElementById("kpi-qr").textContent = \`Version \${qr.version}-L\`;
document.getElementById("kpi-qr-sub").textContent = \`\${qr.size}×\${qr.size} modules · fits any screen\`;
document.getElementById("kpi-bytes").textContent = \`\${fmt.format(card.length)} B\`;
document.getElementById("kpi-bytes-sub").textContent = \`\${fmt.format(digits.length)} digits · 0-import WASM\`;
document.getElementById("kpi-fhir").textContent = bundleBytes >= 1024 ? \`\${(bundleBytes / 1024).toFixed(1)} KB\` : \`\${fmt.format(bundleBytes)} B\`;
document.getElementById("kpi-fhir-sub").textContent = \`\${fmt.format(bundle.entry.length)} entries · \${fmt.format(ratio)}× smaller\`;

const openBtn = document.getElementById("open-viewer-btn");
openBtn.href = relativeViewHref;

const linkAnchor = document.getElementById("card-link-anchor");
linkAnchor.href = relativeViewHref;
linkAnchor.textContent = compactLink;

document.getElementById("digits").textContent = qrText;
document.getElementById("fhir-details-summary").textContent = \`Inspect round-tripped FHIR R4 Bundle (\${fmt.format(bundle.entry.length)} entries · \${fmt.format(bundleBytes)} B)\`;
document.getElementById("fhir-preview").textContent = JSON.stringify(bundle, null, 2);

const copyStatus = document.getElementById("copy-status");
const copyLinkBtn = document.getElementById("copy-link-btn");
const copyDigitsBtn = document.getElementById("copy-digits-btn");
copyLinkBtn.disabled = false;
copyDigitsBtn.disabled = false;

async function copyText(text, label) {
  copyStatus.hidden = false;
  try {
    await navigator.clipboard.writeText(text);
    copyStatus.textContent = \`Copied \${label} (\${fmt.format(text.length)} chars).\`;
  } catch {
    copyStatus.textContent = \`Clipboard blocked — copy directly from the link box below.\`;
  }
}
copyLinkBtn.addEventListener("click", () => copyText(compactLink, "#shc2:/b/ URL"));
copyDigitsBtn.addEventListener("click", () => copyText(qrText, "shc2:/ QR digits"));

document.getElementById("status").textContent = \`Encoded \${fmt.format(card.length)} B (QR Version \${qr.version}-L) and decoded back \${fmt.format(bundle.entry.length)} FHIR R4 entries locally in this browser.\`;
document.body.dataset.ready = "1";
`;

  const makeExample = renderStaticPageHtml({
    title: "Live app developer example: SMART Health Cards Lab",
    description:
      "The app developer guide's example running live against this site's published codec module and browser library.",
    current: "build",
    root: "../../../",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../../">Build</a>
            </li>
            <li>
              <a href="../">Make a card</a>
            </li>
            <li aria-current="page">Live example</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Guide · App developer · Live browser execution</p>
          <h1>The app developer example, running</h1>
          <p className="prose">
            This page executes the exact script from <a href="../">Make a card</a> directly in your browser against this
            site&apos;s published hash-addressed <code>cycle-log</code> module (
            <code>codecs/sha256/{CYCLE_LOG_SHA256.slice(0, 12)}….wasm</code>) and <code>lib/shc2.js</code>.
          </p>
        </div>
        <p id="status" className="note" role="status">
          Running…
        </p>
        <noscript>
          <p className="error">
            This example is JavaScript, and JavaScript is turned off or not available here, so it cannot run. Its code
            is on <a href="../">Make a card</a>.
          </p>
          <style dangerouslySetInnerHTML={{ __html: "#status, #example-card { display: none; }" }} />
        </noscript>

        <section className="shc-card-widget" id="example-card" aria-labelledby="example-card-h">
          <div className="shc-card-head">
            <h2 id="example-card-h">Live Card &amp; QR Output</h2>
            <span className="tag mono" id="card-ver-badge">
              Encoding…
            </span>
          </div>
          <div className="shc-card-stage">
            <a
              id="qr-link"
              className="shc-card-qr-link"
              href="../../../view/"
              aria-label="Open this generated card in Viewer"
            >
              <div id="qr" className="qr" />
            </a>
            <p className="shc-card-caption" id="qr-caption">
              Generating QR code in browser…
            </p>
          </div>
          <ol className="shc-card-kpis" aria-label="Card measurements">
            <li>
              <span className="k">QR code</span>
              <span className="v" id="kpi-qr">
                —
              </span>
              <span className="d" id="kpi-qr-sub">
                Error correction L
              </span>
            </li>
            <li>
              <span className="k">Card bytes</span>
              <span className="v" id="kpi-bytes">
                —
              </span>
              <span className="d" id="kpi-bytes-sub">
                0-import WASM
              </span>
            </li>
            <li>
              <span className="k">FHIR R4 output</span>
              <span className="v" id="kpi-fhir">
                —
              </span>
              <span className="d" id="kpi-fhir-sub">
                Round-trip decoded
              </span>
            </li>
          </ol>
          <div className="shc-card-actions">
            <a className="button primary shc-card-open" id="open-viewer-btn" href="../../../view/">
              Open this card in Viewer →
            </a>
            <div className="shc-card-copy-row">
              <button type="button" className="small" id="copy-link-btn" disabled>
                Copy #shc2:/b/ URL
              </button>
              <button type="button" className="small" id="copy-digits-btn" disabled>
                Copy shc2:/ digits
              </button>
            </div>
          </div>
          <p className="shc-card-copy-status" id="copy-status" role="status" aria-live="polite" hidden />
          <div className="shc-card-link-box">
            <span className="shc-card-link-k">
              Inline card URL (<code>#shc2:/b/</code>)
            </span>
            <a id="card-link-anchor" className="shc-card-link-url" href="../../../view/">
              …
            </a>
          </div>
          <details className="shc-card-details">
            <summary>
              Inspect numeric QR payload (<code>shc2:/</code> digits)
            </summary>
            <p className="digits" id="digits" />
          </details>
          <details className="shc-card-details">
            <summary id="fhir-details-summary">Inspect round-tripped FHIR R4 Bundle</summary>
            <pre className="shc-card-pre">
              <code id="fhir-preview" />
            </pre>
          </details>
        </section>

        <p className="actions" style={{ marginTop: "var(--space-5)" }}>
          <a className="button" href="../">
            ← Back to Make a card
          </a>{" "}
          <a className="button" href="../../../compose/?codec=cycle-log">
            Open in Card Composer →
          </a>
        </p>

        <script type="module" dangerouslySetInnerHTML={{ __html: makeExampleScript }} />
      </>
    ),
  });

  /* ---- /build/issue/ ---- */
  const issue = renderStaticPageHtml({
    title: "Issue signed cards: SMART Health Cards Lab",
    description:
      "Issuer guide: mixed AKP (ML-DSA-65) and EC P-384 (ES384) JWKS, 4-hex ML-DSA-65 hash lists, inline signed QR cards and files/URLs, self-hosted application/shc2 linked records, and revocation.",
    current: "build",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">Build</a>
            </li>
            <li aria-current="page">Issue signed cards</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Guide · Issuer</p>
          <h1>Issue signed cards &amp; bound linked records</h1>
          <p className="lede">
            Publish issuer signing keys, sign cards with post-quantum <code>ML-DSA-65</code> or classical{" "}
            <code>ES384</code>, host encrypted linked records bound to a QR summary, and revoke cards cleanly.
          </p>
        </div>

        <section id="jwks">
          <h2>1. Publish your issuer signing keys (JWKS)</h2>
          <div className="prose">
            <p>
              Publish your public keys at <code>https://&lt;your-issuer&gt;/.well-known/jwks.json</code>:
            </p>
            <ul className="dense">
              <li>
                <b>
                  Post-quantum primary key (<code>ML-DSA-65</code>):
                </b>{" "}
                Generate a FIPS 204 keypair and publish it in RFC 9964 Algorithm Key Pair format (
                <code>kty: &quot;AKP&quot;</code>, <code>alg: &quot;ML-DSA-65&quot;</code>,{" "}
                <code>use: &quot;sig&quot;</code>, thumbprint <code>kid</code>). Use it for hash-list buckets, signed
                files/URLs, and bound linked records.
              </li>
              <li>
                <b>
                  Optional offline QR key (<code>ES384</code>):
                </b>{" "}
                If you need air-gapped offline QR signatures today, add a classical ECDSA P-384 key in the same{" "}
                <code>keys</code> array (<code>kty: &quot;EC&quot;</code>, <code>crv: &quot;P-384&quot;</code>,{" "}
                <code>alg: &quot;ES384&quot;</code>, <code>use: &quot;sig&quot;</code>).
              </li>
            </ul>
            <p>
              Readers match keys strictly by algorithm ID (<code>alg_id = 1</code> → <code>AKP</code>{" "}
              <code>ML-DSA-65</code>; <code>alg_id = 4</code> → <code>EC</code> P-384). See the live demo keys at{" "}
              <a href="../../.well-known/jwks.json">
                <code>.well-known/jwks.json</code>
              </a>{" "}
              and full requirements in{" "}
              <a href="../../spec/auth/">
                <code>spec/auth.md</code>
              </a>
              .
            </p>
          </div>
        </section>

        <section id="patterns">
          <h2>2. Choose an authentication pattern</h2>
          <div className="tablewrap stacks" tabIndex={0} role="region" aria-label="Issuer authentication patterns">
            <table>
              <thead>
                <tr>
                  <th>Pattern</th>
                  <th>Card overhead</th>
                  <th>Offline?</th>
                  <th>Revocable?</th>
                  <th>Best for</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">
                    Hash-listed card (<code>0x80 0x00 0x01</code>, <code>ML-DSA-65</code> PQ)
                  </th>
                  <td data-label="Overhead">~41 bytes</td>
                  <td data-label="Offline?">No (bucket lookup)</td>
                  <td data-label="Revocable?">Yes</td>
                  <td data-label="Best for">
                    Post-quantum QR-sized authenticated cards with instant revocation and no linked-record server.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Summary with bound linked record (<code>ML-DSA-65</code> PQ)
                  </th>
                  <td data-label="Overhead">Embedded link only</td>
                  <td data-label="Offline?">Summary offline; proof online</td>
                  <td data-label="Revocable?">Yes (drop/expire link)</td>
                  <td data-label="Best for">
                    Offline QR summary linked to a full signed <code>application/shc2</code> EHR record.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Inline signed QR (<code>0x80 0x00 0x02</code>, <code>alg_id = 4</code>, <code>ES384</code>)
                  </th>
                  <td data-label="Overhead">
                    ~134 bytes (96 B raw <code>r || s</code>)
                  </td>
                  <td data-label="Offline?">Yes (after key cache)</td>
                  <td data-label="Revocable?">No</td>
                  <td data-label="Best for">
                    Classical (not quantum-safe) offline QR verification today (native WebCrypto; PQ-only readers can
                    reject via <code>allowedAlgs</code>).
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Inline signed file / URL (<code>0x80 0x00 0x02</code>, <code>alg_id = 1</code>,{" "}
                    <code>ML-DSA-65</code> PQ)
                  </th>
                  <td data-label="Overhead">~3,347 bytes (3,309 B sig)</td>
                  <td data-label="Offline?">Yes (after key cache)</td>
                  <td data-label="Revocable?">No</td>
                  <td data-label="Best for">
                    Post-quantum air-gapped <code>.shc2</code> files, <code>#shc2:/b/</code> inline URLs, and remote{" "}
                    <code>application/shc2</code> files.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Hash-listed link-only card (<code>ML-DSA-65</code> PQ)
                  </th>
                  <td data-label="Overhead">~41 bytes + link</td>
                  <td data-label="Offline?">No</td>
                  <td data-label="Revocable?">Yes (hash list &amp; link)</td>
                  <td data-label="Best for">
                    Zero-PHI QR codes whose link URL and key are authenticated before any HTTP fetch.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="note prose">
            <b>Post-quantum policy note:</b> <code>ES384</code> (<code>alg_id = 4</code>) uses raw 96-byte IEEE P1363{" "}
            <code>r || s</code> signatures (never ASN.1 DER) and is explicitly labeled classical (not quantum-safe) so
            readers never confuse it with post-quantum <code>ML-DSA-65</code>. Post-quantum-only readers enforce{" "}
            <code>allowedAlgs: [AUTH_ALG.ML_DSA_65]</code>.
          </p>
        </section>

        <section id="hash-lists">
          <h2>3. Maintain 4-hex prefix hash lists &amp; revocation</h2>
          <div className="prose">
            <p>
              For each hash-listed card, pick a fresh random 16-byte <code>salt</code>, compute{" "}
              <code>{'SHA-256("shc2-hash-v1\\0" || salt || card_body)'}</code>, and add the lowercase hex digest to the
              signed bucket file at <code>/.well-known/shc2-hashes/&lt;4-hex&gt;.json</code> (with{" "}
              <code>typ: &quot;shc2-hash-bucket+jwt&quot;</code> and required claims <code>iss</code>,{" "}
              <code>prefix</code>, <code>iat</code>, <code>hashes</code>). Issuers with smaller active card populations
              may choose a shorter prefix (such as 2 hex characters = 256 buckets) to widen per-bucket anonymity sets (
              <a href="../../learn/security/">Security &amp; privacy model</a>).
            </p>
            <p>
              To revoke a card, remove its hash from <code>hashes</code> (or place it in the bucket&apos;s{" "}
              <code>revoked</code> array for an explicit <em>&quot;Revoked by issuer &lt;iss&gt;&quot;</em> banner) and
              re-sign the bucket.
            </p>
          </div>
        </section>

        <section id="linked-records">
          <h2>
            4. Host bound <code>application/shc2</code> linked records
          </h2>
          <div className="prose">
            <p>
              Encrypt a signed <code>application/shc2</code> card inside a standard AES-256-GCM SMART Health Link JWE (
              <code>alg: &quot;dir&quot;</code>, <code>enc: &quot;A256GCM&quot;</code>,{" "}
              <code>cty: &quot;application/shc2&quot;</code> — never set <code>zip: &quot;DEF&quot;</code> on
              already-compressed <code>application/shc2</code> payloads). Set <code>bind_kind = 0x01</code> (
              <code>BIND_TO_CARD</code>) with <code>SHA-256(qr_card_body)</code> so the remote signature cryptographically
              binds to the exact offline QR summary.
            </p>
            <ul className="dense">
              <li>
                <b>
                  Direct mode (<code>flag: &quot;U&quot;</code>):
                </b>{" "}
                host the static JWE at <code>shlink.url</code> over HTTPS <code>GET</code> — works on static CDNs and
                GitHub Pages with zero backend compute.
              </li>
              <li>
                <b>
                  Manifest mode (<code>POST</code>):
                </b>{" "}
                return <code>{'{ files: [{ contentType: "application/shc2", location | embedded }, ...] }'}</code> to
                support passcodes (<code>flag: &quot;P&quot;</code>), long-term updates (
                <code>flag: &quot;L&quot;</code>), multi-file bundles, or optional sibling{" "}
                <code>application/fhir+json</code> files for FHIR-JSON-only readers.
              </li>
            </ul>
            <p className="actions">
              <a className="button primary" href="../../compose/">
                Sign &amp; bind live cards in Compose
              </a>{" "}
              <a className="button" href="../../spec/auth/">
                spec/auth.md
              </a>{" "}
              <a className="button" href="../../spec/linked-records/">
                spec/linked-records.md
              </a>
            </p>
          </div>
        </section>
      </>
    ),
  });

  /* ---- /build/codec/ ---- */
  const codec = renderStaticPageHtml({
    title: "Write a codec: SMART Health Cards Lab",
    description:
      "Codec author roadmap linking the making-a-codec playbook, model.d.ts schema guide, FHIR-native visualization guide, closed FHIR profiles, and normative ABI specs.",
    current: "build",
    root: "../../",
    mainClass: "docpage",
    children: (
      <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <a href="../">Build</a>
            </li>
            <li aria-current="page">Write a codec</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Guide · Codec author</p>
          <h1>Write a codec</h1>
          <p className="lede">
            Define closed FHIR R4 profiles and benchmark against <code>fhir-generic</code> first — then build, test, and
            visualize a sandboxed, deterministic WebAssembly codec.
          </p>
        </div>

        <section id="authoring-guides">
          <h2>Authoring playbooks</h2>
          <p className="prose">
            Each stage of codec development has one authoritative playbook rather than scattered checklists:
          </p>
          <div className="card-grid">
            <article className="card-tile">
              <h3>
                <a href="making-a-codec/">Making a new codec</a> <span className="tag">Playbook</span>
              </h3>
              <p>
                From idea to shipping codec: define closed FHIR profiles, benchmark representative samples against{" "}
                <code>fhir-generic</code>, build the sandboxed WASM module, and pass every verification gate.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="making-a-codec/">
                  Read playbook
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="schema-guide/">
                  TypeScript <code>model.d.ts</code> guide
                </a>{" "}
                <span className="tag">Schema</span>
              </h3>
              <p>
                Write a 1:1 TypeScript contract for <code>{"{ bundle?, shlink? }"}</code> with clear bounds, UCUM units,
                code bindings, and verified derived summaries.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="schema-guide/">
                  Read schema guide
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="visualization-guide/">FHIR-native visualization guide</a> <span className="tag">Viewer</span>
              </h3>
              <p>
                Build a decoupled <code>canRender(bundle)</code> viewer plugin with clinical safety alerts, clear
                provenance, inline SVGs, strict escaping, and mobile-friendly layouts.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="visualization-guide/">
                  Read visualization guide
                </a>
              </p>
            </article>
          </div>
        </section>

        <section id="closed-profiles">
          <h2>Authoring workflow</h2>
          <ol className="dense prose">
            <li>
              <b>
                Define closed FHIR R4 profiles &amp; mirror 1:1 in <code>model.d.ts</code>:
              </b>{" "}
              Derive closed FSH/SUSHI profiles in <code>codecs/&lt;name&gt;/profiles/</code> (from a pinned upstream HL7
              IG where one exists, or base FHIR R4) and mirror them 1:1 in <code>model.d.ts</code> inside the universal{" "}
              <code>{'{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }'}</code> contract. Browse all 14
              published suites on <a href="../../profiles/">Closed FHIR profiles</a>.
            </li>
            <li>
              <b>
                Benchmark <code>fhir-generic</code> (<code>id: 2</code>) first:
              </b>{" "}
              Pack representative closed FHIR Bundles (minimal, typical, complex, hybrid with <code>shlink</code>)
              through{" "}
              <a href="../../codecs/fhir-generic/">
                <code>fhir-generic</code>
              </a>
              . If it already fits your QR target (e.g. Version 25-L on phone screens), stop there and ship a
              FHIR-native viewer plugin directly.
            </li>
            <li>
              <b>
                Build sandboxed WASM on <code>shc2-codec-kit</code>:
              </b>{" "}
              Implement a <code>#![no_std]</code>, integer-only, zero-import WebAssembly module using{" "}
              <a href={`${REPO}/tree/main/crates/shc2-codec-kit`}>
                <code>crates/shc2-codec-kit</code>
              </a>{" "}
              (<code>fhir_bundle</code>, <code>strpool</code>, <code>shlink</code>, <code>bits</code>, <code>date</code>
              , <code>json</code>). Canonical codecs guarantee bit-for-bit round-trips, compact <code>resource:N</code>{" "}
              references, and verified derived summaries (
              <a href="../../spec/codec-abi/">
                <code>spec/codec-abi.md</code>
              </a>
              ,{" "}
              <a href="../../spec/codec-kit/">
                <code>spec/codec-kit.md</code>
              </a>
              ).
            </li>
            <li>
              <b>Verify all gates:</b> Run <code>bun run docs:gen &amp;&amp; bun run docs:check</code> (static{" "}
              <code>auditWasm</code>, <code>shc_info()</code>, enum lint, live <code>shlink</code> smoke test, JSON
              Schema freshness, test vectors) and <code>bun tools/check-profiles.ts &lt;name&gt; --compile --tx online</code>{" "}
              (5-stage SUSHI + HL7 FHIR Validator 7.0.5 + WASM round-trip check).
            </li>
            <li>
              <b>Deploy permissionlessly by SHA-256:</b> Wrap cards with <code>0x00 || sha256(wasm)</code> and publish
              the verified module at <code>codecs/sha256/&lt;hex&gt;.wasm</code> — no central registry approval required
              (
              <a href="../../spec/registry/">
                <code>spec/registry.md</code>
              </a>
              ).
            </li>
          </ol>
          <p className="actions">
            <a className="button primary" href="making-a-codec/">
              Start with Making a new codec
            </a>{" "}
            <a className="button" href="../../profiles/">
              Browse all 14 closed profile suites
            </a>{" "}
            <a className="button" href="../../spec/codec-abi/">
              Codec ABI spec
            </a>{" "}
            <a className="button" href="../../codecs/">
              Browse {codecCountLabel} reference codecs
            </a>
          </p>
        </section>
      </>
    ),
  });

  return { index, read, make, makeExample, issue, codec, facts };
}
