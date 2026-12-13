import type { ReactNode } from "react";
import vaccination from "../../../tools/cards/example/core.json";
import { readFileSync } from "node:fs";
import registry from "../../../registry.json";
import { join } from "node:path";
import { toCardContents } from "../../../codecs/cycle-log/to-bundle.ts";
import { catalog } from "../../../src/pack-catalog.ts";
import { roundTripLocalMerkle } from "../../../src/merkle-local.ts";
import { bytesToDigits, toViewerQr, VIEWER } from "../../../src/transport.ts";
import { codeBlock } from "../../site/highlight.ts";
import { renderStaticPageHtml, REPO } from "../../components/SiteLayout.tsx";

const repo = join(import.meta.dir, "../../..");
const num = new Intl.NumberFormat("en-US");

/** The published teaching example: three months of bleeding days (codecs/cycle-log/examples). */
export const EXAMPLE_PATH = "codecs/cycle-log/examples/minimal-teaching.model.json";
export const EXAMPLE_CARD_PATH = "codecs/cycle-log/examples/minimal-teaching.card.json";
const exampleText = readFileSync(join(repo, EXAMPLE_PATH), "utf8");
export const EXAMPLE_MODEL = JSON.parse(exampleText);
export const EXAMPLE_CARD = toCardContents(EXAMPLE_MODEL);
const doseRule = vaccination.requires.find((rule) => rule.key === "recorded-dose")!;

export const CYCLE_LOG_SHA256 = catalog.packs.find((p) => p.name === "cycle-log")!.hash;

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

const SITE = new URL("${site}", location.href).href;
const CYCLE_LOG_MANIFEST = "${CYCLE_LOG_SHA256}";

// 1. Load the lab’s FHIR R4 Bundle inside its { bundle } envelope.
// Keep the JSON text so decimal precision survives.
const response = await fetch(SITE + "${EXAMPLE_CARD_PATH}");
if (!response.ok) throw Error("Example unavailable");
const cardContents = await response.text();

// 2. Use the pinned Base and the recommended cycle Pack.
const fetcher = new MerkleObjectFetcher({ mirrors: [SITE + "packs/"] });
const { bytes: payload } = await encodeMerkleCard(cardContents, CYCLE_LOG_MANIFEST, fetcher, {
  a0BaselineHash: "${catalog.base}",
  encoderOpts: { url: SITE + "wasm/shc2-merkle-encode.wasm", sha256: "${registry.merkle.encoderSha256}" },
});

// 3. Wrap the compressed payload with the codec ID and two-byte check.
const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: payload });

// 4. Keep the prefix and numeric card digits in separate QR segments.
const prefix = SITE + "#shc2:/";
const digits = bytesToDigits(card);
const qr = encodeQr([{ mode: "byte", data: prefix }, { mode: "numeric", data: digits }], { ecLevel: "L" });
const svg = qrToSvg(qr); // an <svg> string: dark modules on white, with the quiet zone

// 5. Read back the unsigned card we just made.
const received = parse(digitsToBytes(digits));
const { bundle } = await decodeMerkleCard(received.input, fetcher, {
  a0BaselineHash: "${catalog.base}",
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

export interface BuildPagesOutput {
  index: string;
  read: string;
  make: string;
  makeExample: string;
  define: string;
  issue: string;
  codec: string;
  facts: DevFacts;
}

function HighlightedCode({ code, lang, filename }: { code: string; lang: string; filename?: string }) {
  return <div dangerouslySetInnerHTML={{ __html: codeBlock(code, lang, { filename }) }} />;
}

export async function buildPages(_opts?: { codecCount?: number }): Promise<BuildPagesOutput> {
  /* ---- Live measurements for /build/make/ ---- */
  const rt = await roundTripLocalMerkle(EXAMPLE_CARD, "cycle-log");
  const card = rt.cardRaw;
  const digits = bytesToDigits(card);
  const qr = toViewerQr(card, { ecLevel: "L" });
  const refusals = [
    { change: "Damaged card", message: "Reject a failed check before decoding. Request another scan." },
    { change: "Incorrect Pack digest", message: "Discard the mismatched object. Get a verified copy from a trusted distributor." },
    { change: "Missing Pack", message: "Report that the card needs this Pack. Do not guess a replacement." },
  ];
  const facts: DevFacts = {
    cardBytes: card.length,
    digits,
    entries: rt.bundle.entry.length,
    bundleBytes: Buffer.byteLength(JSON.stringify(rt.bundle), "utf8"),
    qrVersion: qr.version,
    refusals,
  };

  const index = renderStaticPageHtml({
    title: "Build with SMART Health Cards",
    description: "Read or issue a card, define a clinical use case, or publish compression data for readers.",
    current: "build",
    root: "../",
    mainClass: "docpage",
    children: <>
      <div className="pagehead">
        <p className="eyebrow">Developer guides</p>
        <h1>Build with SMART Health Cards</h1>
        <p className="lede">
          A card carries a FHIR record, a Health Link, or both. Readers can install support before a scan.
          Issuers choose what to share and whether to sign it.
        </p>
        <p className="actions">
          <a className="button primary" href="quickstart/">Issue and read a first card</a>{" "}
          <a className="button" href="make/example/">Run the browser example</a>
        </p>
      </div>
      <section id="roles">
        <h2>Choose your task</h2>
        <div className="card-grid">
          {[
            ["read/", "Read a card", "Install a reader, check a scan offline and show what the record actually contains.", "journey/", "Follow a signed scan"],
            ["issue/", "Issue a card", "Check the record, review optional changes and measure a QR with or without authentication.", "compose/", "Try the composer"],
            ["define/", "Define a card type", "Start with the facts a recipient needs. Publish open and strict FHIR profiles together.", "vaccination/", "Try vaccination history"],
            ["codec/", "Publish a Pack", "Measure what a shared vocabulary or prediction saves on records from different producers.", "../packs/", "Inspect shared Packs"],
          ].map(([href, title, line, more, label]) =>
            <article className="card-tile" key={href}>
              <h3><a href={href}>{title}</a></h3>
              <p>{line}</p>
              <a href={more}>{label} →</a>
            </article>
          )}
        </div>
      </section>
      <section id="agents">
        <h2>Implementation references</h2>
        <p className="prose">
          Use the <a href="../spec/">protocol specifications</a> for exact bytes and reader behavior.
          The <a href="ecosystem/">publication guide</a> explains how clinical definitions and compression
          data can evolve independently.
        </p>
        <p className="actions">
          <a className="button" href="../lib/shc2.js">Browser library</a>{" "}
          <a className="button" href="../packs/catalog.json">Pack catalog</a>{" "}
          <a className="button" href="../registry.json">Codec registry</a>{" "}
          <a className="button" href="../llms.txt">llms.txt</a>{" "}
          <a className="button" href="../llms-full.txt">llms-full.txt</a>
        </p>
      </section>
    </>,
  });

  function guide(title: string, description: string, children: ReactNode) {
    return renderStaticPageHtml({
      title: title + " · SMART Health Cards",
      description,
      current: "build",
      root: "../../",
      mainClass: "docpage",
      children: <>
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol><li><a href="../">Build</a></li><li aria-current="page">{title}</li></ol>
        </nav>
        <div className="pagehead"><h1>{title}</h1><p className="lede">{description}</p></div>
        {children}
      </>,
    });
  }

  const read = guide("Read a card",
    "Start with a reader that works offline. A successful scan tells you what bytes arrived. Check who issued them and which clinical requirements they meet separately.",
    <>
      <p className="actions">
        <a className="button primary" href="../../view/">Open the reader</a>{" "}
        <a className="button" href="../journey/">Verify a signed scan</a>
      </p>
      <section id="check-order">
        <h2>Before the first scan</h2>
        <p className="prose">
          Get a trusted release digest from your distributor. Install the decoder, Base and the
          <a href="../../packs/catalog.json"> catalog</a> recommendations for your card types.
          A clinic planning to read blood pressure cards needs the BP Pack. An IPS reader can add the
          optional European Pack. Cache issuer keys and verification evidence separately.
        </p>
        <h2>Check the bytes before decoding</h2>
        <ol className="prose">
          <li>Recover the bytes from <a href="../../spec/transport/">QR digits, a card URL or a file</a>.
            Verify the two-byte corruption check and parse the envelope. Stop on damaged or invalid framing.</li>
          <li>Record an unsigned card as unsigned. Otherwise verify the signature or look for the card in a signed list.
            Check local evidence first. Apply your disclosure policy before any network request.
            Show failed checks distinctly from checks you could not complete.</li>
          <li>Resolve the codec. For FHIR, use Base and any exact Pack digest on the card.
            Check each object by SHA-256 and run the pinned decoder in a worker with resource limits.
            If the Pack is missing, report which dependency is unavailable. Base alone cannot decode that card.</li>
          <li>For a Bundle, <a href="../recognition/">check supported definitions locally</a>.
            A profile declaration gives you a candidate to test. The Pack only selects compression data.
            Show the result alongside issuer status, any subset warning and a way to inspect the full record.</li>
        </ol>
        <p><a href="../../spec/reader/">Reader requirements and trust states →</a></p>
      </section>
      <section id="minimal-code">
        <h2>Try an unsigned card offline</h2>
        <p className="prose">
          After <a href={REPO + "#quick-start"}>local setup</a>, run this in the checkout.
          Install BP support, create a synthetic card and decode it from local files.
        </p>
        <HighlightedCode lang="bash" code={`mkdir -p .scratch/tmp
work=$(mktemp -d .scratch/tmp/reader.XXXXXX)
bun run card:offline install "$work/reader" bp-smbp
bun run card encode cards/bp-smbp.json strict codecs/bp-smbp/examples/minimal-7d.json "$work/bp.bin"
bun run card:offline decode "$work/reader" "$work/bp.bin"`} />
        <p>Try the <a href="../quickstart/">full exercise</a> with a profile declaration and a link-only card.</p>
      </section>
      <section id="linked">
        <h2>When the card contains a Health Link</h2>
        <p className="prose">
          A link alone gives access details. A hybrid card also has an inline record that can be read offline.
          Ask before retrieving anything. Keep URLs and decryption keys out of logs. Check a returned card
          independently and verify any required binding to the scanned card body before presenting the two together.
        </p>
        <a href="../../spec/linked-records/">Open and verify a linked record →</a>
      </section>
    </>
  );

  const make = guide("Make a card",
    "Turn a synthetic cycle log into an unsigned QR and decode it again with the browser library.",
    <>
      <p className="actions">
        <a className="button primary" href="example/">Run this example</a>{" "}
        <a className="button" href="../../compose/?codec=cycle-log&sample=minimal-teaching">Open in composer</a>
      </p>
      <section id="model">
        <h2>Start with the record</h2>
        <p className="prose">
          The <a href={"../../" + EXAMPLE_PATH}>source log</a> records bleeding days across three months.
          The <a href={"../../" + EXAMPLE_CARD_PATH}>mapped FHIR example</a> has {num.format(facts.entries)} entries.
          Keep JSON text through encoding so decimal precision survives. For a local entry addressed as
          <code> resource:7</code>, the resource must have the string ID <code>"7"</code>.
          Its position in the array can differ.
        </p>
      </section>
      <section id="budget">
        <h2>Choose what to share</h2>
        <p className="prose">
          This example carries every entry. For a shorter report, choose an explicit
          <a href="../compose/"> preparation step</a> on a copy and review what changed.
          Check the final Bundle against the intended definition before encoding.
        </p>
      </section>
      <section id="encode">
        <h2>Compress, draw and read back</h2>
        <p className="prose">
          The example loads the published cycle Pack and Base from the lab. This build measured
          {" "}{num.format(facts.bundleBytes)} bytes of compact Bundle JSON and a {num.format(facts.cardBytes)}-byte
          unsigned card. The viewer QR uses {num.format(digits.length)} digits and fits V{facts.qrVersion}-L.
          The QR version can change with the length of the URL prefix.
        </p>
        <p>Run this as a JavaScript module on the lab site, or save the <a href="../../lib/shc2.js">library</a> beside your own module and adjust the import.</p>
        <HighlightedCode code={exampleCode(PROD, PROD + "lib/shc2.js")} lang="js" filename="example.mjs" />
      </section>
      <section id="refusals">
        <h2>Handle failures explicitly</h2>
        <ul className="prose">{facts.refusals.map(({change,message}) =>
          <li key={change}><strong>{change}.</strong> {message}</li>
        )}</ul>
        <p className="prose">
          If a symbol cannot fit the card, keep the encoded bytes. Offer a file, a larger QR if available,
          or a separately selected record. The <a href="../../explore/">capacity lab</a> lets you measure the effect.
        </p>
      </section>
      <section id="next">
        <h2>Use it in an application</h2>
        <p>Follow the <a href="../issue/">issuer guide</a> to choose authentication. For input from other systems,
          use the <a href="../read/">reader checks</a> before decoding.</p>
      </section>
    </>
  );

  const issue = guide("Issue a card",
    "Choose a record, check it, then decide how the recipient will verify and open it. A card can carry an inline Bundle, a Health Link or both.",
    <>
      <p className="actions">
        <a className="button primary" href="../../compose/">Open the composer</a>{" "}
        <a className="button" href="../quickstart/">Issue from the command line</a>
      </p>
      <section id="prepare">
        <h2>Select the exact record</h2>
        <ol className="prose">
          <li>Choose a <a href="../define/">clinical definition</a> and check valid FHIR R4 against it.
            Use strict mode for the compact form or open mode for a complete core with extra content.
            If a required fact is missing, stop the specialty claim. Generic FHIR is a separate choice.</li>
          <li>Keep the full record by default. If the issuer chooses a shorter history or a different order,
            run <a href="../../spec/preparation/">preparation</a> on a copy. Inspect the private receipt,
            dates, references and any subset warnings. Recheck the selected Bundle before signing.</li>
          <li>Use the shared Pack recommended for this card type in the recipient’s catalog release,
            or Base for generic FHIR. The codec compresses the selected content without further edits.
            A link-only card skips the clinical check.</li>
        </ol>
        <p><a href="../compose/">Compare two preparation choices →</a></p>
      </section>
      <section id="patterns">
        <h2>Choose how the recipient can verify it</h2>
        <dl className="prose">
          <dt><strong>Unsigned</strong></dt>
          <dd>For information the recipient can use without an issuer claim. The card check detects accidental corruption.</dd>
          <dt><strong>Inline ES384</strong></dt>
          <dd>A compact classical signature for QR use. An offline reader can verify it with an installed, trusted issuer key.</dd>
          <dt><strong>Inline ML-DSA-65</strong></dt>
          <dd>A post-quantum signature for a file or linked response. The signature alone exceeds one QR symbol.</dd>
          <dt><strong>Signed hash list</strong></dt>
          <dd>The issuer signs a set of salted card digests with ML-DSA-65. The card stays small.
            Readers need current list evidence to confirm membership.</dd>
        </dl>
        <p>Use the <a href="../journey/">signed scan exercise</a> to compare the actual signed and unsigned bytes.</p>
      </section>
      <section id="jwks">
        <h2>Provision verification keys</h2>
        <p className="prose">Keep private keys with the issuer. Publish the public keys for your issuer at
          {" "}<code>/.well-known/jwks.json</code> and arrange for readers to trust the issuer and keys independently.
          Test key rotation with a reader that has been offline. Anyone can sign with the lab’s demo keys. Use them only for tests.</p>
        <a href="../../spec/auth/">Signature formats, key selection and verification →</a>
      </section>
      <section id="hash-lists">
        <h2>Plan for privacy and revocation</h2>
        <p className="prose">
          A lookup for a digest prefix can disclose the reader’s network address, timing and a group of possible cards.
          Distributing <a href="../../spec/evidence/">signed evidence</a> ahead of scans can avoid that contact.
          Publish updates, expiry times and revocations. If verification is unavailable, the reader must say so.
        </p>
        <a href="../../learn/security/">Compare the privacy trade-offs →</a>
      </section>
      <section id="linked-records">
        <h2>Measure the final delivery format</h2>
        <p className="prose">
          Include authentication and the actual viewer prefix when checking <a href="../../spec/transport/">QR fit</a>.
          If the card is too large, offer a file or a Health Link. Keep access keys private.
          For a signed linked response, bind it to the exact scanned card body so the reader can detect a substituted record.
        </p>
        <a href="../../spec/linked-records/">Deliver and bind a linked response →</a>
      </section>
    </>
  );

  const define = guide("Define a card type",
    "A society can publish a clinical definition independently. Start with the smallest set of facts that makes the card useful to a recipient.",
    <>
      <p className="actions">
        <a className="button primary" href="../../author/">Open the author workshop</a>{" "}
        <a className="button" href="../vaccination/">Run the vaccination exercise</a>
      </p>
      <section id="core">
        <h2>Write the clinical requirements once</h2>
        <p className="prose">
          Imagine a society publishing vaccination histories. It requires one named patient and at least one completed dose.
          Each dose needs a date, a reference to that patient and a coded vaccine. Repeat doses are expected.
          A local coding can precede the national code.
        </p>
        <p>Express each requirement as a FHIRPath check with a stable key and a message. This one checks for recorded doses.</p>
        <HighlightedCode lang="json" filename="One rule from core.json" code={JSON.stringify(doseRule, null, 2)} />
        <p className="prose">
          Author the requirements directly or generate them from your own model. The lab accepts the same
          <a href="../codec/card-shapes/"> definition format</a> either way. Validate underlying FHIR and
          terminology separately.
        </p>
      </section>
      <section id="profiles">
        <h2>Review both generated profiles</h2>
        <p className="prose">
          The open profile requires the core. Strict inherits those rules and limits fields, coding systems
          and extensions. Start from representative examples, then review the proposed restrictions.
          If repeated translations are expensive, add an explicit limit for strict mode.
        </p>
        <ul className="prose">
          <li>A compact history with repeated doses should pass both profiles.</li>
          <li>An extra extension outside the strict rules should pass open and survive decoding.</li>
          <li>A missing required dose date should fail both, even with a declared profile.</li>
        </ul>
        <p className="prose">
          Test long histories and mixed terminology from different producers. Check QR size separately.
          Every strict record still has its own length.
        </p>
      </section>
      <section id="publish">
        <h2>Give issuers and readers the same examples</h2>
        <p className="prose">
          Publish the versioned definition, both FHIR StructureDefinitions, sample Bundles and expected results.
          Include <a href="../recognition/">recognition signals</a> so readers know when to try a definition.
          An issuer can optionally add a profile declaration to the Bundle.
        </p>
        <p className="prose">
          Try Base first. You can distribute <a href="../../spec/preparation/">preparation steps</a>,
          a <a href="../codec/visualization-guide/">clinical view</a> or
          a <a href="../codec/">Pack</a> independently as a need emerges.
        </p>
      </section>
    </>
  );

  const codec = guide("Publish a Pack",
    "A Pack is shared compression data. Readers install it before a scan, and the issuer can use it for a whole class of records.",
    <>
      <p className="actions">
        <a className="button primary" href="../vaccination/">Build a trial release</a>{" "}
        <a className="button" href="../../packs/">Inspect a published Pack</a>
      </p>
      <section id="authoring-guides">
        <h2>Find a pattern that repeats across producers</h2>
        <ol className="prose">
          <li>Encode a collection of records with Base. Include small and dense records, less common codes,
            extensions and records outside your development set. Keep the FHIR content fixed.</li>
          <li>Inspect <a href="../../explore/">field costs</a>. A recurring code, unit or relationship
            may be predictable from a <a href="../define/">card definition</a> or terminology.
            A patient name or one example’s free text does not belong in shared compression data.</li>
          <li>Review the suggested predictions. Test exceptions and unknown values.
            Every decoded record must retain the original data, array order and decimal spelling.</li>
        </ol>
        <p>Run the vaccination trial after <a href={REPO + "#quick-start"}>local setup</a>. Compare the measurements in the generated report.</p>
        <HighlightedCode lang="bash" code={`mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
work=$(mktemp -d)
bun run card:example "$work/demo"
cat "$work/demo/report.json"`} />
        <p><a href="../../spec/fhir-codec/extending/">Pack format and prediction rules</a> · <a href="making-a-codec/">Authoring guide</a></p>
      </section>
      <section id="closed-profiles">
        <h2>Decide whether to recommend it</h2>
        <p className="prose">
          Measure the complete card against Base, including the Pack’s 32-byte SHA-256 digest.
          Count how often the change brings a useful record under a real QR target.
          Aim for a reliable default that an issuer can choose without trying every Pack.
          Keep clinical checks independent. A Pack digest carries no profile claim.
        </p>
        <h2>Publish a release readers can install</h2>
        <p className="prose">
          Publish the immutable manifest and all referenced objects. A trial distribution requires prior
          agreement with readers. For shared use, include the recommendation in a pinned catalog release.
          Keep earlier objects available so readers can still open existing cards.
        </p>
        <a href="../ecosystem/">Publication, updates and retention →</a>
      </section>
    </>
  );

  const makeExampleScript = `
import { toLinkText } from "../../../lib/shc2.js";
${exampleCode("../../../", "../../../lib/shc2.js")}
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
document.getElementById("kpi-qr-sub").textContent = \`\${qr.size}×\${qr.size} modules · error correction L\`;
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
    title: "Run the cycle log example · SMART Health Cards",
    description:
      "Encode a cycle log, draw the QR and read back the FHIR Bundle in this browser.",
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
          <p className="eyebrow">Browser example</p>
          <h1>Make a cycle log card</h1>
          <p className="prose">
            The <a href="../">example script</a> encodes three months of fictional observations
            with the cycle Pack. Open the result in the reader or inspect the recovered Bundle below.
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
            <h2 id="example-card-h">Your unsigned card</h2>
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
                Unsigned card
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
                Copy card URL
              </button>
              <button type="button" className="small" id="copy-digits-btn" disabled>
                Copy QR text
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
          <a className="button" href="../../../compose/?codec=cycle-log&sample=minimal-teaching">
            Open in Card Composer →
          </a>
        </p>

        <script type="module" dangerouslySetInnerHTML={{ __html: makeExampleScript }} />
      </>
    ),
  });

  return { index, read, make, makeExample, issue, define, codec, facts };
}
