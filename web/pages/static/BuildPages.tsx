/**
 * BuildPages.tsx — builds the /build/ hub and all 4 task-shaped role guides using React 19 SSR:
 *   /build/               Hub introducing the 4 role guides
 *   /build/read/          Reader guide (parse, check-then-show order, Worker sandbox, linked records, trust UI)
 *   /build/make/          App developer guide (+ runnable /build/make/example/)
 *   /build/issue/         Issuer guide (AKP JWKS, 4-hex hash lists, signed cards, application/shc2, revocation)
 *   /build/codec/         Codec author roadmap linking the 3 authoring playbooks and closed-profile suites
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toCardContents } from "../../../codecs/cycle-log/to-bundle.ts";
import { MERKLE_CODEC_ID, pack } from "../../../src/card.ts";
import { hexToBytes } from "../../../src/encoding.ts";
import { roundTripLocalMerkle } from "../../../src/merkle-local.ts";
import { bytesToDigits, SCHEME, toViewerQr, VIEWER } from "../../../src/transport.ts";
import { capacity } from "../../site/shared/qrfit.ts";
import { highlightCode } from "../../site/highlight.ts";
import { renderStaticPageHtml, REPO } from "../../components/SiteLayout.tsx";

const repo = join(import.meta.dir, "../../..");
const num = new Intl.NumberFormat("en-US");

/** The published teaching example: three months of bleeding days (codecs/cycle-log/examples). */
export const EXAMPLE_PATH = "codecs/cycle-log/examples/minimal-teaching.model.json";
export const EXAMPLE_CARD_PATH = "codecs/cycle-log/examples/minimal-teaching.card.json";
const exampleText = readFileSync(join(repo, EXAMPLE_PATH), "utf8");
export const EXAMPLE_MODEL = JSON.parse(exampleText);
export const EXAMPLE_CARD = toCardContents(EXAMPLE_MODEL);
const exampleCardText = JSON.stringify(EXAMPLE_CARD, null, 2);

const REGISTRY_JSON = JSON.parse(readFileSync(join(repo, "registry.json"), "utf8")) as {
  merkle?: { manifests?: { domain: string; sha256: string }[] };
};
export const CYCLE_LOG_SHA256 =
  REGISTRY_JSON.merkle?.manifests?.find((m) => m.domain === "cycle-log")?.sha256 ??
  "f394dd8597b49a6d919fec8f101c51c6a3273bbcaf07bb07d0ea95ea32c07636";
export const CYCLE_LOG_SHA256_BYTES = hexToBytes(CYCLE_LOG_SHA256);

/** The example's code, with the site's address and the library's address filled in. */
export function exampleCode(site: string, lib: string): string {
  return `import {
  bytesToDigits,
  decodeMerkleCard,
  digitsToBytes,
  encodeMerkleCard,
  encodeQr,
  MERKLE_CODEC_ID,
  MerkleObjectFetcher,
  pack,
  parse,
  qrToSvg,
} from "${lib}";

const SITE = "${site}";
const CYCLE_LOG_MANIFEST = "${CYCLE_LOG_SHA256}";

// 1. Card contents: a FHIR R4 Bundle wrapped in { bundle?, shlink? }.
const cardContents = await (await fetch(SITE + "${EXAMPLE_CARD_PATH}")).json();

// 2. Fetch SHA-256-verified pure-data MKV1 packs and encode with unified shc2-merkle (id 3).
const fetcher = new MerkleObjectFetcher({ baseUrls: [SITE + "packs/"] });
const { bytes: payload } = await encodeMerkleCard(cardContents, fetcher, {
  manifestHash: CYCLE_LOG_MANIFEST,
  encoderOpts: { url: SITE + "wasm/shc2-merkle-encode.wasm" },
});

// 3. The card: 1-byte registered codec ID (0x03 = shc2-merkle), the SH2 payload, and a
//    2-byte check (first 2 bytes of SHA-256 of the rest), which pack() appends.
const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: payload });

// 4. The QR text: the site's address, "#shc2:/", then 17 digits for every 7 bytes.
const prefix = SITE + "#shc2:/";
const digits = bytesToDigits(card);
const qr = encodeQr([{ mode: "byte", data: prefix }, { mode: "numeric", data: digits }], { ecLevel: "L" });
const svg = qrToSvg(qr); // an <svg> string: dark modules on white, with the quiet zone

// Receiving: digits -> card -> fixed 226 KiB (.br) decoder + MKV1 packs -> identical FHIR Bundle.
const received = parse(digitsToBytes(digits)); // verifies 2-byte check, returns { codec: { id: 3 }, input }
const { bundle } = await decodeMerkleCard(received.input, fetcher, {
  decoderOpts: { url: SITE + "wasm/shc2-merkle-decode.wasm" },
});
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
const FHIR_GENERIC_ID =
  registryCodecs.find((c) => c.name === "shc2-merkle" || c.name === "fhir-generic")?.id ?? 3;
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
  const rt = await roundTripLocalMerkle(EXAMPLE_CARD, "cycle-log");
  const dec = { bundle: rt.bundle, text: rt.decText };
  const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: rt.encBytes });
  const digits = bytesToDigits(card);
  const qr = toViewerQr(card, { ecLevel: "L" });
  const refusals = [
    {
      change: `malformed SH2 header bytes (corrupted magic)`,
      message: `FORMAT: invalid SH2 magic header`,
    },
    {
      change: `tampered MKV1 object bytes (SHA-256 mismatch)`,
      message: `INTEGRITY: MKV1 object digest mismatch`,
    },
    {
      change: `missing required MKV1 child pack object`,
      message: `NOT_FOUND: referenced MKV1 object not loaded`,
    },
  ];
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
    description: "Task-shaped implementation guides for readers, app developers, issuers, and MKV1 data pack authors.",
    current: "build",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Build</p>
          <h1>Build</h1>
          <p className="lede">
            Pick the guide that matches what you are building — reading cards with the fixed Merkle v1 decoder, creating
            cards in an app, issuing signed records, or publishing a permissionless pure-data <code>MKV1</code> pack.
            Each guide links directly to the <a href="../spec/">normative specifications</a> for exact wire details.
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
                Scan or open a card, verify integrity and issuer signatures before decoding, resolve SHA-256{" "}
                <code>MKV1</code> packs via <code>MerkleObjectFetcher</code>, decode in a persistent Web Worker, and
                display clear trust states.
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
                Pack any FHIR R4–R6 Bundle with unified <code>shc2-merkle</code> (<code>id 3</code>) — using the A0
                universal baseline or a pure-data domain manifest — optionally compact with <code>prepare()</code> and{" "}
                <code>fitToBudget()</code>, and run the live browser example.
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
                file/URL signatures, host card-bound linked records and <code>/.well-known/shc2-packs/</code>, and
                revoke cards cleanly.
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
                <a href="codec/">Publish a data pack</a> <span className="tag">Pack author</span>
              </h3>
              <p>
                Benchmark the A0 universal baseline first, then author a tiny permissionless pure-data{" "}
                <code>MKV1</code> overlay (<code>VocabObj</code>, <code>PriorObj</code>, <code>TableObj</code>,{" "}
                <code>ViewObj</code>) with zero custom WASM and a FHIR-native viewer plugin.
              </p>
              <p className="note" style={{ margin: "0 0 var(--space-2)" }}>
                <b>Authoring guides:</b> <a href="../spec/merkle-v1/extending/">Authoring MKV1 packs</a> ·{" "}
                <a href="codec/making-a-codec/">Domain playbook</a> ·{" "}
                <a href="codec/schema-guide/">
                  Schema guide (<code>model.d.ts</code>)
                </a>{" "}
                · <a href="codec/visualization-guide/">Visualization guide</a>
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="codec/">
                  Pack author guide
                </a>
              </p>
            </article>
          </div>
        </section>

        <section id="agents">
          <h2>Building with a coding agent?</h2>
          <p className="prose">
            Machine-readable guides, pack catalogs, and bundled specifications are generated directly from the live
            specs and Merkle v1 manifests:
          </p>
          <p className="actions">
            <a className="button" href="../llms.txt">
              llms.txt
            </a>{" "}
            <a className="button" href="../llms-full.txt">
              llms-full.txt
            </a>{" "}
            <a className="button" href="../packs/catalog.json">
              packs/catalog.json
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
      "Reader implementation guide: check-then-show parse order, persistent Web Worker shc2-merkle-decode.wasm, MerkleObjectFetcher SHA-256 pack hydration, linked records, and trust UI.",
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
            Verify cards safely before decoding them, preload the fixed 226 KiB Brotli{" "}
            <code>shc2-merkle-decode.wasm</code> inside a persistent Web Worker, fetch SHA-256-verified pure-data{" "}
            <code>MKV1</code> packs on demand, resolve linked records, and show accurate trust states.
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
              <b>Authenticate before decoding:</b>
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
              <b>Fixed engine pin &amp; pure-data pack hydration:</b> preload the single SHA-256-pinned{" "}
              <code>shc2-merkle-decode.wasm</code> (<code>id: 3</code>, 226 KiB Brotli, verified by{" "}
              <code>auditWasm</code>), inspect the <code>SH2</code> header, and fetch only missing child{" "}
              <code>MKV1</code> objects in parallel via <code>MerkleObjectFetcher</code> (trying{" "}
              <code>&lt;iss&gt;/.well-known/shc2-packs/&lt;sha256&gt;.bin</code> first, then{" "}
              <code>/packs/&lt;sha256&gt;.bin</code>) with strict WebCrypto SHA-256 verification (
              <a href="../../spec/merkle-v1/">
                <code>spec/merkle-v1/SPEC.md</code>
              </a>
              ,{" "}
              <a href="../../spec/codec-abi/">
                <code>spec/codec-abi.md</code>
              </a>
              ).
            </li>
            <li>
              <b>Persistent Web Worker decode:</b> call <code>decodeMerkleCardInWorker</code> (
              <code>src/merkle-worker.ts</code>) under host policy limits (recommended mobile web defaults: 4 KiB QR
              input / 16 MiB linked input, 64 MiB memory, 32 MiB output, 2,000 ms timeout) — zero per-card custom WASM
              execution.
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
            code={`import {
  cardBytesFromText,
  decodeMerkleCardInWorker,
  decodeRawBytes,
  MERKLE_CODEC_ID,
  MerkleObjectFetcher,
  parse,
  RAW_CODEC_ID,
} from "${PROD}lib/shc2.js";

const fetcher = new MerkleObjectFetcher({ baseUrls: ["${PROD}packs/"] });

export async function readUnsignedCard(scannedText) {
  const raw = cardBytesFromText(scannedText);      // Step 1: digits or shc2:/b/
  const { codec, input } = parse(raw);             // Step 2: 2-byte SHA-256 check + codec ref
  if ("id" in codec && codec.id === RAW_CODEC_ID) {
    return decodeRawBytes(input);                  // Built-in raw (id 1): zero WASM
  }
  if (!("id" in codec) || codec.id !== MERKLE_CODEC_ID) {
    throw new Error("Unsupported codec reference");
  }
  const { bundle, shlink, header, telemetry } = await decodeMerkleCardInWorker(input, fetcher, {
    decoderOpts: { url: "${PROD}wasm/shc2-merkle-decode.wasm" },
  });
  const isReduced = bundle?.meta?.tag?.some((t) => t.code === "SUBSETTED") ?? false;
  return { bundle, shlink, header, telemetry, isReduced };
}`}
            lang="js"
            filename="read-card.mjs"
          />
          <p className="prose">
            For full browser production readers with authentication wrappers, persistent Worker hydration, streaming
            pack progress, and linked-record resolution, see the reference implementation in{" "}
            <a href={`${REPO}/blob/main/src/merkle-worker.ts`}>
              <code>src/merkle-worker.ts</code>
            </a>
            ,{" "}
            <a href={`${REPO}/blob/main/src/merkle-store.ts`}>
              <code>src/merkle-store.ts</code>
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
            <a href={`${REPO}/blob/main/web/core/viewer/load.ts`}>
              <code>web/core/viewer/load.ts</code>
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
      "App developer guide: encode any FHIR R4–R6 Bundle with shc2-merkle (id 3), apply optional prepare() and fitToBudget(), draw the QR code, and run the live browser example.",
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
            Pack clinical data into a scannable QR card using unified <code>shc2-merkle</code> (<code>id 3</code>) —
            starting with the universal A0 baseline for any FHIR Bundle or selecting a pure-data <code>MKV1</code>{" "}
            domain manifest for tighter compression — and test your output live in the browser.
          </p>
          <aside className="notice" aria-label="Universal FHIR Bundle baseline">
            <p>
              <b>Have any FHIR R4–R6 Bundle or need a link-only card?</b> Pass <code>manifestHash: null</code> to{" "}
              <a href="../../spec/merkle-v1/">
                <code>shc2-merkle</code>
              </a>{" "}
              (registry ID {FHIR_GENERIC_ID}, <code>{hexByte(FHIR_GENERIC_ID)}</code>) — its A0 universal baseline
              compresses any FHIR R4–R6 Bundle losslessly with zero domain pack required, and supports embedded SMART
              Health Links out of the box. <a href="../../compose/">Try it in Compose →</a>
            </p>
          </aside>
        </div>

        <section id="model">
          <h2>1. Assemble the FHIR Bundle &amp; pick an MKV1 manifest</h2>
          <div className="prose">
            <p>
              Every clinical card speaks one exact JSON card-contents contract on both encode and decode:{" "}
              <code>{'{ "bundle"?: FhirBundle, "shlink"?: EmbeddedLink }'}</code>. Because <code>shc2-merkle</code>{" "}
              (<code>id: 3</code>) is 100% lossless by construction, open-world extensions and unexpected codes always
              round-trip verbatim, while matching a domain&apos;s <a href="../../profiles/">closed FHIR R4 profiles</a>{" "}
              maximizes compression under its pure-data <code>MKV1</code> pack.
            </p>
            <p>
              The walkthrough below uses the{" "}
              <a href="../../codecs/cycle-log/">
                <code>cycle-log</code>
              </a>{" "}
              <code>MKV1</code> manifest (SHA-256{" "}
              <a href={`../../packs/${CYCLE_LOG_SHA256}.bin`}>
                <code>packs/{CYCLE_LOG_SHA256.slice(0, 12)}….bin</code>
              </a>
              ): the sending app passes <code>{'{ "bundle": ... }'}</code> to <code>encodeMerkleCard</code> (powered by{" "}
              <code>shc2-merkle-encode.wasm</code>, 275 KiB Brotli), and any reader runs the single fixed{" "}
              <code>shc2-merkle-decode.wasm</code> (226 KiB Brotli) with the verified <code>MKV1</code> pack to decode
              the byte-for-byte identical FHIR R4 <code>Bundle</code>.
            </p>
            <aside className="notice" aria-label="Ways to prepare FHIR card contents">
              <p>
                <b>
                  How to build <code>{"{ bundle }"}</code> for a clinical domain:
                </b>
              </p>
              <ul className="dense">
                <li>
                  <b>Build a conformant FHIR R4 Bundle directly</b> from <code>model.d.ts</code> and the domain&apos;s
                  FSH profiles, or pass any existing EHR Bundle straight to <code>shc2-merkle</code> — extra fields and
                  extensions never fail because every declarative <code>ViewObj</code> falls back to lossless{" "}
                  <code>structural_diff</code>.
                </li>
                <li>
                  <b>Compact internal references with <code>prepareBundle()</code>:</b> run{" "}
                  <code>prepareBundle(bundle, &quot;compact&quot;)</code> (or <code>shc2_prepare</code> in WASM) before
                  encoding to rewrite verbose <code>urn:uuid:*</code> references to <code>resource:N</code> and strip
                  redundant resource IDs with an auditable <code>ThinningReport</code>.
                </li>
              </ul>
            </aside>
            <p>
              The domain contract is documented in{" "}
              <a href="../../codecs/cycle-log/model.d.ts" download>
                <code>model.d.ts</code>
              </a>{" "}
              (<a href="../../codecs/cycle-log/model.d.ts.txt">view as text</a>), derived{" "}
              <a href="../../codecs/cycle-log/model.schema.json">JSON Schema</a>, and closed{" "}
              <a href="../../codecs/cycle-log/profiles/">FSH FHIR R4 profiles</a>. The smallest teaching card (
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
            Encoded by <code>shc2-merkle</code> with the <code>cycle-log</code> manifest, this becomes a card of{" "}
            <b>{num.format(facts.cardBytes)} bytes</b> ({num.format(digits.length)} digits, QR Version{" "}
            {facts.qrVersion}-L with viewer URL prefix) that expands to a FHIR Bundle of {num.format(facts.entries)}{" "}
            entries ({num.format(facts.bundleBytes)} bytes). See all sample records on the{" "}
            <a href="../../codecs/cycle-log/#sample-files">cycle-log hub</a>.
          </p>
        </section>

        <section id="budget">
          <h2>
            2. Compact &amp; fit to a QR target{" "}
            <em>
              (optional: <code>prepareBundle</code> + <code>fitToBudget</code>)
            </em>
          </h2>
          <div className="prose">
            <p>
              <code>shc2-merkle</code> is strictly lossless on the wire; when a longitudinal record (such as a 14-day
              CGM trace or 10-second ECG strip) exceeds your QR scan target (e.g., Version 25-L for phone screens),
              apply <code>prepareBundle</code> and <code>fitToBudget</code> from{" "}
              <a href="../../lib/shc2.js">
                <code>lib/shc2.js</code>
              </a>{" "}
              with the domain&apos;s ordered <code>BUDGET_STEPS</code> (<code>codecs/&lt;name&gt;/budget.ts</code>).
              Whenever a step subsets clinical data (<code>setsSubsetted: true</code>), reserve <code>shlink</code>{" "}
              bytes (<code>reserveShlinkBytes: 110</code>) and attach an embedded SMART Health Link to the full record.
            </p>
          </div>
          <HighlightedCode
            code={`import {
  encodeMerkleCard,
  fitToBudget,
  MERKLE_CODEC_ID,
  MerkleObjectFetcher,
  pack,
  prepareBundle,
} from "./shc2.mjs";
import { BUDGET_STEPS } from "./codecs/cgm-agp/budget.ts";

const fetcher = new MerkleObjectFetcher({ baseUrls: ["${PROD}packs/"] });
const { doc: prepared } = prepareBundle(cgmCard, "compact");

const result = await fitToBudget(
  prepared,
  BUDGET_STEPS,
  async (card) => {
    const { bytes } = await encodeMerkleCard(card, fetcher, { manifestHash: CGM_MANIFEST_SHA256 });
    return pack({ codec: { id: MERKLE_CODEC_ID }, input: bytes });
  },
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
              Try prepare() &amp; fitToBudget live in Compose (14-day CGM) →
            </a>
          </p>
        </section>

        <section id="encode">
          <h2>3. Encode it and draw the QR code</h2>
          <p className="prose">
            This script fetches the example card contents, loads the fixed <code>shc2-merkle-encode.wasm</code> /{" "}
            <code>shc2-merkle-decode.wasm</code> engines, hydrates the verified <code>cycle-log</code>{" "}
            <code>MKV1</code> pack (<code>packs/{CYCLE_LOG_SHA256.slice(0, 12)}….bin</code>), encodes the card with{" "}
            <a href="../../lib/shc2.js">
              <code>lib/shc2.js</code>
            </a>
            , draws an SVG QR code, and decodes it back losslessly. It runs in Bun, Node, or any browser:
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
          <h2>4. Handle engine errors &amp; QR limits</h2>
          <div className="prose">
            <p>
              <code>shc2-merkle</code> never silently drops clinical fields; malformed inputs, corrupted packs, or
              missing child objects return structured <code>MerkleWasmError</code> codes (<code>FORMAT</code>,{" "}
              <code>NOT_FOUND</code>, <code>INTEGRITY</code>, <code>INTERNAL</code>) with a diagnostic message:
            </p>
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Condition</th>
                  <th>
                    What <code>shc2-merkle</code> returns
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
            If a valid encoded card exceeds single-symbol QR capacity (at most {num.format(cap40Viewer)} bytes with this
            site&apos;s viewer prefix at Version 40-L) or your smaller target QR version, run{" "}
            <a href="#budget">
              <code>prepareBundle</code> + <code>fitToBudget</code>
            </a>{" "}
            (tagging reduced bundles with <code>v3-ObservationValue#SUBSETTED</code> on <code>bundle.meta.tag</code>),
            or pair the offline summary with an embedded SMART Health Link (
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
            <a className="button" href="../../spec/merkle-v1/">
              Merkle v1 spec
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
document.getElementById("kpi-bytes-sub").textContent = \`\${fmt.format(digits.length)} digits · shc2-merkle (id 3)\`;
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
      "The app developer guide's example running live against this site's unified shc2-merkle WASM engine, MKV1 data packs, and browser library.",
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
            site&apos;s fixed <code>shc2-merkle</code> WASM engines, verified <code>cycle-log</code> <code>MKV1</code>{" "}
            pack (<code>packs/{CYCLE_LOG_SHA256.slice(0, 12)}….bin</code>), and <code>lib/shc2.js</code>.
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
    title: "Publish a data pack: SMART Health Cards Lab",
    description:
      "Pack author roadmap for authoring permissionless pure-data MKV1 domain overlays on unified shc2-merkle, defining FHIR R4 profiles, and building FHIR-native viewer plugins.",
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
            <li aria-current="page">Publish a data pack</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Guide · Pack author</p>
          <h1>Publish a data pack</h1>
          <p className="lede">
            Add a new clinical domain, national Implementation Guide, or regional formulary with{" "}
            <b>zero custom WebAssembly</b> and <b>zero central registration</b> — publish tiny SHA-256-addressed
            pure-data <code>MKV1</code> objects at <code>/.well-known/shc2-packs/&lt;sha256&gt;.bin</code>.
          </p>
        </div>

        <section id="authoring-guides">
          <h2>Authoring playbooks</h2>
          <p className="prose">
            Each stage of domain and pack authoring has one authoritative playbook:
          </p>
          <div className="card-grid">
            <article className="card-tile">
              <h3>
                <a href="../../spec/merkle-v1/extending/">Authoring MKV1 packs</a> <span className="tag">Normative</span>
              </h3>
              <p>
                Concrete blueprints for stacking atomic per-CodeSystem <code>VocabObj</code> blobs, statistical{" "}
                <code>PriorObj</code>s, static <code>TableObj</code>s, and declarative <code>ViewObj</code>s on the
                stock <code>shc2-merkle</code> engine.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="../../spec/merkle-v1/extending/">
                  Read EXTENDING.md
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="making-a-codec/">Domain pack playbook</a> <span className="tag">Playbook</span>
              </h3>
              <p>
                Benchmark representative Bundles against the A0 universal baseline first, define closed FHIR R4
                profiles, build pure-data overlays via <code>build_packs</code>, and pass every verification gate.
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
          <h2>Permissionless pack authoring workflow</h2>
          <ol className="dense prose">
            <li>
              <b>
                Benchmark the A0 universal baseline (<code>shc2-merkle</code> id <code>3</code>) first:
              </b>{" "}
              Encode representative FHIR Bundles with <code>manifestHash: null</code> (zero domain pack). If A0 already
              fits your QR target (e.g. Version 25-L on phone screens), stop there and ship a FHIR-native viewer plugin
              directly.
            </li>
            <li>
              <b>
                Define clinical profiles &amp; mirror 1:1 in <code>model.d.ts</code>:
              </b>{" "}
              Derive FSH/SUSHI profiles in <code>codecs/&lt;name&gt;/profiles/</code> (from a pinned upstream HL7 IG
              where one exists, or base FHIR R4) and mirror them in <code>model.d.ts</code> inside the universal{" "}
              <code>{'{ "bundle"?: FhirBundle, "shlink"?: EmbeddedLink }'}</code> contract. Browse all 14 published
              suites on <a href="../../profiles/">Closed FHIR profiles</a>.
            </li>
            <li>
              <b>
                Build pure-data <code>MKV1</code> overlays with <code>crates/shc2-merkle</code>:
              </b>{" "}
              Reuse the shared 8.1 MB atomic CodeSystem base and 345 KiB public-lexicon <code>TextModelObj</code>, add
              only your domain&apos;s delta <code>VocabObj</code>, <code>PriorObj</code>, <code>TableObj</code>, and
              pure static <code>ViewObj</code> (typically 3–25 KiB Brotli), and compile a flat{" "}
              <code>ManifestObj</code> with{" "}
              <code>cargo run --manifest-path crates/shc2-merkle/Cargo.toml --release --features pack-builder --bin build_packs</code>{" "}
              (
              <a href="../../spec/codec-kit/">
                <code>spec/codec-kit.md</code>
              </a>
              ).
            </li>
            <li>
              <b>Verify all gates:</b> Run <code>bun run docs:gen &amp;&amp; bun run docs:check</code> (14-domain
              round-trip verification, static <code>auditWasm</code>, enum lint, JSON Schema freshness,{" "}
              <code>spec/merkle-v1/check_vectors.py</code>) and{" "}
              <code>bun tools/check-profiles.ts &lt;name&gt; --compile --tx online</code> (SUSHI + HL7 FHIR Validator).
            </li>
            <li>
              <b>Deploy permissionlessly by SHA-256:</b> Host your immutable <code>&lt;sha256&gt;.bin</code> files
              statically at <code>https://&lt;your-issuer&gt;/.well-known/shc2-packs/&lt;sha256&gt;.bin</code> (with
              long-lived immutable caching) — no central registry approval and zero executable code required (
              <a href="../../spec/merkle-v1/extending/">
                <code>spec/merkle-v1/EXTENDING.md</code>
              </a>
              ).
            </li>
          </ol>
          <p className="actions">
            <a className="button primary" href="../../spec/merkle-v1/extending/">
              Read Authoring MKV1 packs
            </a>{" "}
            <a className="button" href="../../packs/">
              Inspect live packs in Pack Explorer
            </a>{" "}
            <a className="button" href="../../profiles/">
              Browse all 14 closed profile suites
            </a>{" "}
            <a className="button" href="../../spec/codec-kit/">
              Pack Authoring &amp; Inputs spec
            </a>{" "}
            <a className="button" href="../../codecs/">
              Browse {codecCountLabel} reference domains
            </a>
          </p>
        </section>
      </>
    ),
  });

  return { index, read, make, makeExample, issue, codec, facts };
}
