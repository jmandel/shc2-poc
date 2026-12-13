/**
 * BuildPages.tsx — builds the /build/ hub and all 4 task-shaped role guides using React 19 SSR:
 *   /build/               Hub introducing the 4 role guides
 *   /build/read/          Reader guide (parse, check-then-show order, Worker sandbox, linked records, trust UI)
 *   /build/make/          App developer guide (+ runnable /build/make/example/)
 *   /build/issue/         Issuer guide (AKP JWKS, signed lists, signed cards, application/shc2, revocation)
 *   /build/codec/         Codec author roadmap linking the 3 authoring playbooks and closed-profile suites
 */
import { readFileSync } from "node:fs";
import registry from "../../../registry.json";
import { join } from "node:path";
import { toCardContents } from "../../../codecs/cycle-log/to-bundle.ts";
import { catalog, release } from "../../../src/pack-catalog.ts";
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

export const CYCLE_LOG_SHA256 = catalog.packs.find((p) => p.name === "cycle-log")!.hash;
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
// Keep the JSON text so decimal precision survives.
const cardContents = await (await fetch(SITE + "${EXAMPLE_CARD_PATH}")).text();

// 2. Fetch SHA-256-verified read-only Packs and encode with unified fhir (id 2).
const fetcher = new MerkleObjectFetcher({ mirrors: [SITE + "packs/"] });
const { bytes: payload } = await encodeMerkleCard(cardContents, CYCLE_LOG_MANIFEST, fetcher, {
  encoderOpts: { url: SITE + "wasm/shc2-merkle-encode.wasm", sha256: "${registry.merkle.encoderSha256}" },
});

// 3. The card: 1-byte registered codec ID (0x02 = fhir), the SH2 payload, and a
//    2-byte check (first 2 bytes of SHA-256 of the rest), which pack() appends.
const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: payload });

// 4. The QR text: the site's address, "#shc2:/", then 17 digits for every 7 bytes.
const prefix = SITE + "#shc2:/";
const digits = bytesToDigits(card);
const qr = encodeQr([{ mode: "byte", data: prefix }, { mode: "numeric", data: digits }], { ecLevel: "L" });
const svg = qrToSvg(qr); // an <svg> string: dark modules on white, with the quiet zone

// Receiving: digits -> card -> shared decoder + MKV1 packs -> identical FHIR Bundle.
const received = parse(digitsToBytes(digits)); // verifies 2-byte check, returns { codec: { id: 2 }, input }
const { bundle } = await decodeMerkleCard(received.input, fetcher, {
  decoderOpts: { url: SITE + "wasm/shc2-merkle-decode.wasm", sha256: "${catalog.decoder}" },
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
const FHIR_GENERIC_ID = MERKLE_CODEC_ID;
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
    description: "Task-shaped implementation guides for reading cards, creating and signing cards, and authoring Packs.",
    current: "build",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Build</p>
          <h1>Build</h1>
          <p className="lede">
            Pick the guide that matches what you are building — reading cards with the shared FHIR Codec, creating
            and signing cards in an app or EHR, or authoring a read-only Pack without writing WebAssembly. Each guide
            links directly to the <a href="../spec/">normative specifications</a> for exact wire details.
          </p>
        </div>

        <section id="roles">
          <h2>Choose your task</h2>
          <div className="card-grid">
            <article className="card-tile">
              <h3>
                <a href="read/">Read &amp; verify cards</a> <span className="tag">Reader</span>
              </h3>
              <p>
                Scan or open a card, verify integrity and issuer signatures before decoding, fetch SHA-256-verified
                Packs on demand, decode locally in a Web Worker, and display clear trust states.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="read/">
                  Reader guide
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="make/">Create &amp; sign cards</a> <span className="tag">App &amp; Issuer</span>
              </h3>
              <p>
                Encode any FHIR R4–R6 Bundle with <code>fhir</code> (using the Base Pack or a clinical Pack),
                optionally choose a thinning recipe, add post-quantum or ES384 signatures, and attach card-bound linked
                records.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="make/">
                  Create cards
                </a>{" "}
                <a className="button small" href="issue/">
                  Signing &amp; issuing
                </a>{" "}
                <a className="button small" href="make/example/">
                  Live example
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="codec/">Author a Pack</a> <span className="tag">Pack author</span>
              </h3>
              <p>
                Start with a clinical definition and{" "}
                <a href="recognition/">content signals</a>. Benchmark against Base before adding a shared Pack.
                A dedicated viewer plugin is optional.
              </p>
              <p className="note" style={{ margin: "0 0 var(--space-2)" }}>
                <b>Guides:</b> <a href="../spec/fhir-codec/extending/">Authoring Packs</a> ·{" "}
                <a href="codec/making-a-codec/">Pack playbook</a> ·{" "}
                <a href="codec/visualization-guide/">Visualization guide</a>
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
            specifications and shared Pack manifests.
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
            Verify cards safely before decoding them, preload the shared{" "}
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
                  compute the salted hash locally. Check installed evidence first. <a href="../../learn/trust/#list-privacy">Compare list sizes and disclosure</a>. Before any issuer contact,
                  explain the disclosure and apply reader policy. Verify the <code>ML-DSA-65</code> signature, required claims, expiry, revocation, and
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
                  <code>[AUTH_ALG.ML_DSA_65]</code> to require post-quantum signatures. Disallowed algorithms return{" "}
                  <code>unsupported-alg</code>). Then match the issuer key strictly by <code>alg_id</code> and verify
                  the signature — <code>ML-DSA-65</code> (<code>alg_id = 1</code>, post-quantum) via WebCrypto or the
                  built-in <code>verify/ml-dsa-65.wasm</code> verifier, or <code>ES384</code> (<code>alg_id = 4</code>,
                  classical, not quantum-safe) via native WebCrypto. For linked records, also require{" "}
                  <code>bind_kind === 0x01</code> matching <code>SHA-256(scanned_card_body)</code>.
                </li>
              </ul>
            </li>
            <li>
              <b>Install a catalog release.</b> Pin the decoder and Base Pack plus the shared Packs
              for each supported use. For blood pressure, preload Base and <code>bp-smbp</code>.
              Check every object against its SHA-256 digest. The same
              <code>shc2-merkle-decode.wasm</code> (ID 2) reads every type.
              <a href="../../view/?offline=bp-smbp">Try offline decoding</a> or inspect the{" "}
              <a href={"../../packs/releases/" + release + ".json"}>catalog release</a> (
              <a href="../../spec/fhir-codec/">
                <code>spec/fhir-codec/SPEC.md</code>
              </a>
              ,{" "}
              <a href="../../spec/codec-abi/">
                <code>spec/codec-abi.md</code>
              </a>
              ).
            </li>
            <li>
              <b>Persistent Web Worker decode:</b> call <code>decodeMerkleCardInWorker</code> (
              <code>src/merkle-worker.ts</code>). The lab sets a 30-second deadline on worker decode. It has no hard
              linear memory ceiling. Test memory use, timeouts and recovery on your target devices.
            </li>
            <li>
              <b>Recognize each available Bundle.</b> Use{" "}
              <a href="../recognition/">content signals and local definitions</a> to find possible
              views. Check the clinical rules for those candidates and for known profile declarations.
              A record can contain useful readings even if required facts are missing. A link alone
              has no inline Bundle to check.
            </li>
            <li>
              <b>Show the trust state:</b> never hide a failed auth check behind a generic error, never use the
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

const fetcher = new MerkleObjectFetcher({ mirrors: ["${PROD}packs/"] });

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
    a0BaselineHash: "${catalog.base}",
    decoderOpts: { url: "${PROD}wasm/shc2-merkle-decode.wasm", sha256: "${catalog.decoder}" },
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
      "App developer guide: encode any FHIR R4–R6 Bundle with fhir (id 2), choose a shape and Pack, draw the QR code, and run the live browser example.",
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
            Pack clinical data into a scannable QR card using unified <code>fhir</code> (<code>id 2</code>) —
            starting with the universal Base Pack for any FHIR Bundle or selecting a pure-data <code>MKV1</code>{" "}
            domain manifest for tighter compression — and test your output live in the browser.
          </p>
          <aside className="notice" aria-label="Universal FHIR Bundle baseline">
            <p>
              <b>Have any FHIR R4–R6 Bundle or need a link-only card?</b> Pass <code>manifestHash: null</code> to{" "}
              <a href="../../spec/fhir-codec/">
                <code>fhir</code>
              </a>{" "}
              (registry ID {FHIR_GENERIC_ID}, <code>{hexByte(FHIR_GENERIC_ID)}</code>) — its A0 universal baseline
              compresses any FHIR R4–R6 Bundle losslessly with zero Pack required, and supports embedded SMART
              Health Links out of the box. <a href="../../compose/">Try it in Compose →</a>
            </p>
          </aside>
        </div>

        <section id="model">
          <h2>1. Assemble the FHIR Bundle &amp; pick an MKV1 manifest</h2>
          <div className="prose">
            <p>
              Choose a clinical shape if you plan to issue a named card. Open mode requires
              the core and accepts additional content. Strict mode adds the author’s closure rules.
              Missing core content blocks both. Generic FHIR issuance is a separate choice.
              The catalog recommends a Pack based on card type. No search is required.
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
              ). Pass the original JSON text to <code>encodeMerkleCard</code> to preserve
              decimal spelling, including trailing zeroes. The shared codec preserves values
              and array order. Whitespace and object key order may change.
            </p>
            <p>
              The <a href="../../codecs/cycle-log/#about">Pack page</a> describes the
              records used in the examples. The smallest
              teaching card (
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
            Encoded by <code>fhir</code> with the <code>cycle-log</code> manifest, this becomes a card of{" "}
            <b>{num.format(facts.cardBytes)} bytes</b> ({num.format(digits.length)} digits, QR Version{" "}
            {facts.qrVersion}-L with viewer URL prefix) that expands to a FHIR Bundle of {num.format(facts.entries)}{" "}
            entries ({num.format(facts.bundleBytes)} bytes). See all sample records on the{" "}
            <a href="../../codecs/cycle-log/#sample-files">cycle-log hub</a>.
          </p>
        </section>

        <section id="budget">
          <h2>2. Select content explicitly</h2>
          <p className="prose">
            An oversized QR does not invalidate a conformant record. Keep the content and send a
            file or link, or choose a named recipe before rechecking the shape. A recipe may
            remove or change clinical information. Inspect the receipt and the resulting Bundle,
            including references and any subset tags, before issuing.
          </p>
          <p className="prose">
            The demo recipes run in <a href="../../spec/preparation/">issuer-side WASM modules</a> and expect strict input.
            Issuers can define other steps for open records.
            This example changes the cadence of synthetic glucose readings. Run it from the project root.
          </p>
          <pre><code>{`work=$(mktemp -d)
input=codecs/cgm-agp/examples/libre-14d.json
bun run card thin cards/cgm-agp.json "$input" "$work/selected.json" thin-15m-uniform
bun run card check cards/cgm-agp.json strict "$work/selected.json"`}</code></pre>
          <p className="actions">
            <a className="button" href="../../compose/?codec=cgm-agp&sample=libre-14d">
              Inspect a 14-day CGM thinning recipe in Compose →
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
              <code>fhir</code> never silently drops clinical fields; malformed inputs, corrupted packs, or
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
                    What <code>fhir</code> returns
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
            site&apos;s viewer prefix at Version 40-L) or your smaller target QR version, keep it as a file,
            <a href="#budget"> choose an explicit thinning recipe</a>,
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
            <a className="button" href="../../spec/fhir-codec/">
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
document.getElementById("kpi-bytes-sub").textContent = \`\${fmt.format(digits.length)} digits · fhir (id 2)\`;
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
  try {
    await navigator.clipboard.writeText(text);
    copyStatus.textContent = \`Copied \${label} (\${fmt.format(text.length)} chars).\`;
  } catch {
    copyStatus.textContent = \`Clipboard blocked — copy directly from the link box below.\`;
  }
}
copyLinkBtn.addEventListener("click", () => copyText(compactLink, "#shc2:/b/ URL"));
copyDigitsBtn.addEventListener("click", () => copyText(qrText, "shc2:/ QR digits"));

document.getElementById("status").textContent = \`Encoded \${fmt.format(card.length)} B and decoded back \${fmt.format(bundle.entry.length)} entries, in this browser.\`;
document.body.dataset.ready = "1";
`;

  const makeExample = renderStaticPageHtml({
    title: "Live app developer example: SMART Health Cards Lab",
    description:
      "The app developer guide's example running live against this site's unified shc2-merkle WASM engine, Packs, and browser library.",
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
            site&apos;s fixed <code>fhir</code> WASM engines, verified <code>cycle-log</code> <code>MKV1</code>{" "}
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
          <p className="shc-card-copy-status" id="copy-status" role="status" aria-live="polite" />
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
      "Issuer guide: mixed AKP (ML-DSA-65) and EC P-384 (ES384) JWKS, ML-DSA-65 hash lists, inline signed QR cards and files/URLs, self-hosted application/shc2 linked records, and revocation.",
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
          <p>Signing is optional. The sizes below assume a 20-byte issuer name and, for inline signatures,
            an eight-byte key ID prefix. Each extra issuer byte adds one byte to the card.</p>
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
                  <td data-label="Overhead">40 bytes</td>
                  <td data-label="Offline?">Yes, with fresh evidence</td>
                  <td data-label="Revocable?">Yes</td>
                  <td data-label="Best for">
                    Post-quantum QR-sized authenticated cards with signed revocation updates and no linked-record server.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    Summary with bound linked record (<code>ML-DSA-65</code> PQ)
                  </th>
                  <td data-label="Overhead">Embedded link only</td>
                  <td data-label="Offline?">Read the summary offline. Fetch the signed record to verify its binding.</td>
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
                    132 bytes (96 B raw <code>r || s</code>)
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
                  <td data-label="Overhead">3,346 bytes (3,309 B sig)</td>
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
                  <td data-label="Overhead">40 bytes + link</td>
                  <td data-label="Offline?">Verify offline with fresh evidence, connect to open</td>
                  <td data-label="Revocable?">Yes (hash list &amp; link)</td>
                  <td data-label="Best for">
                    Authenticate the link and its key before contacting the record host.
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
          <h2>3. Maintain signed lists &amp; revocation</h2>
          <div className="prose">
            <p>
              For each hash-listed card, pick a fresh random 16-byte <code>salt</code>, compute{" "}
              <code>{'SHA-256("shc2-hash-v1\\0" || salt || card_body)'}</code>, and publish it in a
              <a href="../../spec/evidence/"> signed binary snapshot</a>. Readers can download a snapshot
              before use and receive updates on a schedule. A mirror can distribute the same signed evidence.
            </p>
            <p>
              For JSON delivery, add the lowercase hex digest to the signed list under <code>/.well-known/shc2-hashes/</code> (with{" "}
              <code>typ: &quot;shc2-hash-bucket+jwt&quot;</code> and required claims <code>iss</code>,{" "}
              <code>prefix</code>, <code>iat</code>, <code>hashes</code>). The JSON API defaults to <code>all.json</code>. Agree on a two- or four-digit prefix in advance for partitioned lists. Requests for small lists may identify individual cards (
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
    title: "Publish a Pack: SMART Health Cards Lab",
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
            <li aria-current="page">Publish a Pack</li>
          </ol>
        </nav>
        <div className="pagehead">
          <p className="eyebrow">Guide · Pack author</p>
          <h1>Publish a Pack</h1>
          <p className="lede">
            A society can define and publish a new card independently. Start with its FHIR requirements
            and the Base Pack. Add shared compression data only when measurements justify it.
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
                <a href="../../spec/fhir-codec/extending/">Authoring MKV1 packs</a> <span className="tag">Normative</span>
              </h3>
              <p>
                Concrete blueprints for stacking atomic per-CodeSystem <code>VocabObj</code> blobs, statistical{" "}
                <code>PriorObj</code>s, static <code>TableObj</code>s, and declarative <code>ViewObj</code>s on the
                stock <code>fhir</code> engine.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="../../spec/fhir-codec/extending/">
                  Read EXTENDING.md
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="making-a-codec/">Domain pack playbook</a> <span className="tag">Playbook</span>
              </h3>
              <p>
                Define the clinical core and review its strict closure. Compare a proposed Pack with Base
                on representative Bundles, including unseen data.
              </p>
              <p className="actions" style={{ margin: "var(--space-2) 0 0" }}>
                <a className="button small primary" href="making-a-codec/">
                  Read playbook
                </a>
              </p>
            </article>
            <article className="card-tile">
              <h3>
                <a href="visualization-guide/">FHIR-native visualization guide</a> <span className="tag">Viewer</span>
              </h3>
              <p>
                Connect a plugin to a clinical definition using <code>definitionId</code>. Add an{" "}
                <code>eligible</code> guard if this view needs additional evidence. Keep source entries
                and clinical warnings accessible.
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
          <h2>From an independent card type to a shared Pack</h2>
          <ol className="dense prose">
            <li>
              Define core requirements over an R4 Bundle. Use examples to draft closure rules and review
              both generated profiles. Try the <a href="../../author/">vaccination workshop</a> and the <a href="card-shapes/">publication example</a>
              {" "}from drafting through publication and encoding.
              <pre><code>{`work=$(mktemp -d)
sample=tools/cards/example/doses.json
bun run card draft tools/cards/example/core.json "$sample" > "$work/shape.json"
bun run card check "$work/shape.json" strict "$sample"
bun run card publish "$work/shape.json" "$work/profiles"`}</code></pre>
            </li>
            <li>
              Test examples that satisfy strict mode, add unfamiliar content, and omit a required fact.
              Publish the open and strict StructureDefinitions together. Test{" "}
              <a href="../recognition/">recognition</a> with and without a profile declaration.
              Keep optional Bundle thinning
              recipes separate from the shape and the Pack.
            </li>
            <li>
              Measure the same content with Base and a proposed Pack. Start with known coding systems,
              declared constants and predictable references. See <code>packs/bp-smbp.json</code>
              for a working example. Compile with <code>bun run packs:build</code>.
            </li>
            <li>
              Verify round trips and size on independent examples. Publish the immutable manifest and
              dependencies. A private distribution needs prior reader agreement. Inclusion in a shared
              catalog release lets readers preload the Pack by use, before seeing any cards.
            </li>
          </ol>
          <p className="actions">
            <a className="button primary" href="../../spec/fhir-codec/extending/">
              Read Authoring MKV1 packs
            </a>{" "}
            <a className="button" href="../../packs/">
              Packs and their pieces
            </a>{" "}
            <a className="button" href="../../profiles/">
              Compare open and strict profiles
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
