/** Public walkthroughs, measured from the same demo cards as the Viewer. */
import type { ReactNode } from "react";
import { AUTH_ALG, CHECK_BYTES, pack, packAuthHashCheck, packAuthInline, parseEnvelope } from "../../../src/card.ts";
import { definitions } from "../../../src/definitions.ts";
import { hex } from "../../../src/host.ts";
import { cardBytesFromText, SCHEME, toLinkText, toViewerQr } from "../../../src/transport.ts";
import type { MeasuredExtensionCodec } from "../../../tools/codec-catalog.ts";
import { QrSvg } from "../../components/QrSvg.tsx";
import { renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import type { DemoIssuerBundle } from "../../site/demo-issuer.ts";
import { DOMAIN_CODECS_ORDERED } from "../../site/shared/codec-groups.ts";
import { ListPrivacy } from "../privacy/ListPrivacy.tsx";

export interface LearnPagesOutput {
  index: string;
  anatomy: string;
  trust: string;
  codecs: string;
}

const style = `
.learn-page .arch-glossary{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:1rem;margin:1rem 0}
.learn-page .arch-glossary>div,.learn-page .svg-scroll{border:1px solid var(--border);border-radius:6px;padding:1rem;background:var(--surface,#fff);min-width:0}
.learn-page .arch-glossary h3{font-size:1.06rem;margin:0 0 .45rem}
.learn-page .arch-glossary p{margin:0;font-size:.95rem}
.learn-page .arch-glossary p+p{margin-top:.75rem}
.learn-page .learn-flow{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));padding:0;list-style:none;gap:.6rem;margin:1.5rem 0}
.learn-page .learn-flow li{border-top:3px solid #187477;padding:.75rem .75rem 1rem;background:#f2f7f8;color:#19364c;font-size:.94rem;margin:0}
.learn-page .learn-flow strong,.learn-page .learn-flow small{display:block}
.learn-page .learn-flow strong{margin:.2rem 0 .4rem;font-size:1.04rem}
.learn-page .learn-flow small{color:#146263;font-weight:650}
.learn-page .learn-scan{display:grid;grid-template-columns:minmax(14rem,19rem) minmax(0,1fr);align-items:center;gap:1.5rem}
.learn-page .learn-scan svg{display:block;max-width:100%;height:auto;margin:auto}
.learn-page .learn-scan figure{margin:0;text-align:center;width:100%}
.learn-page .learn-scan figure a{display:block;background:#fff}
.learn-page .learn-scan figcaption{font-size:.9rem;margin:.5rem 0}
.learn-page .learn-readout{font:600 1.4rem/1.4 var(--font-mono,monospace);color:#146263}
.learn-page .learn-actions{display:flex;gap:.75rem;flex-wrap:wrap;margin:1.25rem 0}
.learn-page .svg-scroll{overflow-x:auto}
.learn-page .svg-scroll svg{display:block;width:100%;min-width:34rem}
.learn-page .learn-lines{list-style:none;padding:0;margin:1rem 0}
.learn-page .learn-lines li{display:grid;grid-template-columns:12rem minmax(0,1fr);gap:1rem;border-top:1px solid var(--border);margin:0;padding:.85rem 0}
.learn-page .learn-lines p{margin:0}
@media(max-width:54rem){.learn-page .learn-flow{grid-template-columns:1fr 1fr}}
@media(max-width:39rem){.learn-page .learn-flow,.learn-page .learn-scan,.learn-page .learn-lines li{grid-template-columns:1fr;gap:.35rem}
.learn-page .learn-flow li{border-top:0;border-left:3px solid #187477;padding:.65rem .85rem}
.learn-page .learn-flow small,.learn-page .learn-flow strong{display:inline-block;margin:0 .5rem 0 0}
.learn-page .learn-flow span{display:block}
.learn-page .learn-scan figure{max-width:19rem;justify-self:center}}
`;

function page(title: string, lead: string, content: ReactNode, hub = false) {
  return renderStaticPageHtml({
    title: `${title} · SMART Health Cards Lab`,
    description: lead,
    current: "learn",
    root: hub ? "../" : "../../",
    mainClass: "docpage learn-page",
    headExtra: <style>{style}</style>,
    children: <>
      {!hub && <nav className="crumbs" aria-label="Breadcrumb">
        <ol><li><a href="../">Learn</a></li><li aria-current="page">{title}</li></ol>
      </nav>}
      <header className="pagehead">
        <p className="eyebrow">SMART Health Cards Lab · Proposed format</p>
        <h1>{title}</h1>
        <p className="lede">{lead}</p>
      </header>
      {content}
    </>,
  });
}

function issuerFlow() {
  return <ol className="learn-flow" aria-label="Issuer decisions">
    <li><small>01 · Contents</small><strong>What to share?</strong>
      <span>Choose a Bundle, a SMART Health Link or both. A named card type adds clinical requirements.</span></li>
    <li><small>02 · Optional</small><strong>Prepare a copy</strong>
      <span>Review any proposed omissions or changes. Check the final Bundle against the chosen requirements.</span></li>
    <li><small>03 · Compression</small><strong>Encode exactly</strong>
      <span>Use Base or the recommended Pack. The codec preserves the selected FHIR content.</span></li>
    <li><small>04 · Optional</small><strong>Vouch for it</strong>
      <span>Sign the card or include its salted digest in a signed list. Unsigned cards work too.</span></li>
    <li><small>05 · Transport</small><strong>Check the fit</strong>
      <span>Measure the finished card. Share it as a QR code, file or text link.</span></li>
  </ol>;
}

function hub(demo: DemoIssuerBundle, bpLink: string) {
  const viewer = (id: string) => {
    const card = demo.cards.find(c => c.id === id);
    if (!card) throw new Error(`Missing Learn example ${id}`);
    return `../view/${card.viewerHash}`;
  };
  return page("How health cards work",
    "A patient can hand over a record that opens offline, a link to a record held elsewhere, or a single card with both. Try each kind in the reader.",
    <>
      <section id="walkthroughs">
        <h2>What opens when you scan?</h2>
        <div className="arch-glossary">
          <div><h3><a href={`../view/${bpLink}`}>A week of blood pressure readings</a></h3>
            <p>The measurements travel in the QR itself. A reader with the right Pack installed can draw the chart without contacting the issuer.</p></div>
          <div><h3><a href={viewer("fhir-generic/shlink-only")}>A link to a transfer summary</a></h3>
            <p>The reader recovers a SMART Health Link. There is no local FHIR Bundle to inspect. Opening the record requires a separate request.</p></div>
          <div><h3><a href={viewer("ips-full/hybrid-ips-with-shlink")}>A summary with a longer record</a></h3>
            <p>Read the patient summary immediately. Choose whether to retrieve the additional record, then check its source and contents separately.</p></div>
        </div>
      </section>
      <section id="explanations">
        <h2>Five decisions for the issuer</h2>
        {issuerFlow()}
        <p>Suppose a clinic wants to share 90 days of readings. If the finished card is too large for the
          intended QR, the issuer can choose a shorter interval, keep the full record in a file, or include
          a link. A size limit never authorizes the encoder to remove content.</p>
        <div className="learn-actions">
          <a className="button primary" href="../compose/?codec=bp-smbp">Try a blood pressure card</a>
          <a className="button" href="../explore/?type=bp-smbp&sample=stage2-90d">Explore QR capacity</a>
        </div>
      </section>
      <section id="next">
        <h2>Follow a card from either side</h2>
        <ul className="learn-lines">
          <li><a href="anatomy/">Inside a QR code</a><p>Follow real bytes through a reader, from the scanned text to the clinical view.</p></li>
          <li><a href="../cards/">Card types</a><p>Compare the required content, optional preparation steps and example records for each use case.</p></li>
          <li><a href="codecs/">Requirements and Packs</a><p>See how a new card type can keep extra FHIR data and still compress common content.</p></li>
          <li><a href="trust/">Trust and privacy</a><p>Compare signatures and signed lists, try altered cards and estimate what a lookup reveals.</p></li>
          <li><a href="../build/">Build an application</a><p>Set up an issuer or reader, or <a href="../author/">define a card</a> with your own test Bundles.</p></li>
        </ul>
        <p><a href="capacity/">Capacity study</a> · <a href="../evidence/">Benchmarks</a> · <a href="../spec/">Protocol specifications</a></p>
      </section>
    </>, true);
}

const number = (n: number) => n.toLocaleString("en-US");

function anatomy(bp: MeasuredExtensionCodec["samples"][number], bpLink: string) {
  const raw = bp.cardRaw;
  const { inner, auth } = parseEnvelope(raw);
  if (auth.kind !== "none") throw new Error("Card anatomy expects the unsigned BP example");
  const qr = toViewerQr(raw);
  const check = hex(raw.slice(-CHECK_BYTES));
  const version = `Version ${qr.version}-${qr.ecLevel}`;
  const refBytes = inner.rawBody.length - inner.input.length;
  return page("Inside a QR code",
    "Follow a week of home blood pressure readings through the reader. This example is unsigned, so the reader can show the measurements without making a claim about who issued them.",
    <>
      <section id="walkthrough">
        <div className="learn-scan">
          <figure>
            <a href={`../../view/${bpLink}`} aria-label={`Open blood pressure example, ${version}, in Viewer`}>
              <QrSvg qr={qr} border={4} ariaHidden maxCssPx={304} />
            </a>
            <figcaption>{version} · {number(raw.length)} card bytes</figcaption>
          </figure>
          <div>
            <h2>Scan or open the example</h2>
            <p>The QR contains a viewer address and a fragment starting with <code>#{SCHEME}</code>.
              The {number(bp.digits.length)} digits that follow carry the card bytes. They do not point to a patient record on a server.</p>
            <p>The fragment stays out of the HTTP request for the viewer page. The page itself can read it, so only open a real card with a reader you trust.</p>
            <a className="button primary" href={`../../view/${bpLink}`}>Open this card</a>
          </div>
        </div>
      </section>
      <section id="end-to-end">
        <h2>Where the bytes go</h2>
        <div className="svg-scroll" role="region" tabIndex={0} aria-label="Unsigned card layout">
          <svg viewBox="0 0 650 82" role="img" aria-label={`Unsigned card. ${refBytes} codec reference byte, ${inner.input.length} bytes of compressed input, ${CHECK_BYTES} check bytes.`}>
            <rect width="126" height="82" fill="#19364c" rx="5" />
            <rect x="130" width="390" height="82" fill="#126867" rx="5" />
            <rect x="524" width="126" height="82" fill="#385875" rx="5" />
            {[[63, "Codec", refBytes], [325, "Compressed FHIR and Pack reference", inner.input.length], [587, "Check", CHECK_BYTES]].map(([x, title, n]) =>
              <g key={title} fill="white" textAnchor="middle" fontSize="15">
                <text x={x} y="33">{title}</text><text x={x} y="58" fontWeight="700">{n} {n === 1 ? "byte" : "bytes"}</text>
              </g>)}
          </svg>
        </div>
        <p>Fields shown in order, with widths enlarged for readability. A <a href="../trust/">signed or hash-listed card</a> adds
          authentication information before the codec reference. The final check covers that information too.</p>
      </section>
      <section id="stages">
        <h2>How the reader opens the card</h2>
        <ol className="learn-lines">
          <li><strong>1. Recover bytes</strong><p>Decode the digits and check the last two bytes (<code>{check}</code> here).
            A mismatch stops the scan. Anyone can recompute this check, so it only helps detect damage.</p></li>
          <li><strong>2. Check the source</strong><p>Look for authentication evidence. This example has none.
            The reader labels it unsigned and makes no issuer lookup.</p></li>
          <li><strong>3. Find the Pack</strong><p>The FHIR codec identifies the blood pressure Pack by the SHA-256 digest
            of its manifest. The offline reader needs that exact Pack. If it is missing, the reader reports what it needs.</p></li>
          <li><strong>4. Decode locally</strong><p>Expand the record with the installed decoder under local resource limits.
            This card yields a FHIR Bundle with {number(bp.entries)} entries. A link-only card would stop at the link until you choose to open it.</p></li>
          <li><strong>5. Check the content</strong><p>Look for blood pressure panels and evaluate supported requirements.
            The reader can also show the full record in its generic FHIR view. A chart alone cannot establish conformance.</p></li>
        </ol>
      </section>
      <section id="glossary">
        <h2>Three different kinds of link</h2>
        <div className="arch-glossary">
          <div><h3>Card link</h3><p>A URL can carry all the card bytes in its fragment.
            The compact text form starts with <code>{SCHEME}b/</code> and uses base64url.</p></div>
          <div><h3>SMART Health Link</h3><p>A pointer inside the card that lets a reader retrieve a separate record.
            Treat it as sensitive, since it may grant access.</p></div>
          <div><h3>FHIR reference</h3><p>A connection between resources. Here, the observations refer to the patient already in the Bundle.</p></div>
        </div>
      </section>
      <section id="inside-codec">
        <h2>What the Pack predicts</h2>
        <p>Many readings refer to the same patient, use the same codes and report the same units.
          A shared Pack helps encode these patterns cheaply. An unexpected code or extra extension travels with the record.
          Compare <a href="../../view/#fhir-generic/lab-bmp-cbc">a generic lab report</a> encoded with Base alone.</p>
        <p><a href="../../packs/inspector/#bp-smbp">Inspect the blood pressure Pack</a> · <a href="../codecs/">How definitions and Packs work together</a></p>
      </section>
      <section id="sizes">
        <h2>What determines QR size?</h2>
        <div className="arch-glossary">
          <div><h3>FHIR Bundle</h3><span className="learn-readout">{number(bp.bundleBytes)} B</span><p>JSON before compression</p></div>
          <div><h3>Unsigned card</h3><span className="learn-readout">{number(raw.length)} B</span><p>Complete card including the check</p></div>
          <div><h3>Displayed QR</h3><span className="learn-readout">{version}</span><p>{qr.size} × {qr.size} modules, excluding the quiet zone</p></div>
        </div>
        <p>The carrier prefix, authentication and error correction level all affect the final fit.
          <a href="../../explore/?type=bp-smbp&sample=minimal-7d"> Compare these choices</a> or <a href="../../scan-test/">try a camera scan</a>.</p>
        <p><a href="../../spec/transport/">Transport</a> · <a href="../../spec/card/">Card framing</a> · <a href="../../spec/reader/">Reader behavior</a></p>
      </section>
    </>);
}

function trust(demo: DemoIssuerBundle, unsigned: Uint8Array) {
  const cards = demo.cards.map(card => {
    const bytes = cardBytesFromText(card.viewerHash);
    const { inner, auth } = parseEnvelope(bytes);
    return { ...card, bytes, auth, inner, overhead: bytes.length - pack(inner).length };
  });
  const inline = (alg: number) => cards.find(c => c.auth.kind === "inline-sig" && c.auth.algId === alg);
  const es = inline(AUTH_ALG.ES384);
  const pq = inline(AUTH_ALG.ML_DSA_65);
  const listed = cards.find(c => c.kind === "hash-listed" && c.auth.kind === "hash-bucket");
  const linked = cards.find(c => c.kind === "linked");
  if (!es || !pq || !linked || listed?.auth.kind !== "hash-bucket" || es.auth.kind !== "inline-sig") {
    throw new Error("Trust walkthrough requires signed, hash-listed and linked demo examples");
  }
  // Preserve the framing check so this exercises signature verification. For
  // the list test, preserve the issuer and content but change the demo salt.
  const sig = es.auth.sig.slice();
  sig[0] = sig[0]! ^ 1;
  const altered = packAuthInline({ ...es.auth, sig, inner: es.inner });
  const salt = listed.auth.salt.slice();
  salt[0] = salt[0]! ^ 1;
  const unlisted = packAuthHashCheck({ iss: listed.auth.iss, salt, inner: listed.inner });
  const viewer = (bytes: Uint8Array) => `../../view/${toLinkText(bytes, "#")}`;

  return page("Trust and privacy",
    "A reader can open a card without knowing who issued it. When the issuer supplies evidence, the reader checks it and decides whether it trusts that issuer for this use.",
    <>
      <section id="auth-patterns">
        <h2>What does authentication add?</h2>
        <p>Each example below compares a finished demo card with the same contents encoded unsigned.
          The difference includes the complete authentication wrapper. Issuer names and key references affect the cost.</p>
        <div className="arch-glossary">
          <div><h3><a href={viewer(unsigned)}>Unsigned QR</a></h3>
            <span className="learn-readout">+0 B</span>
            <p>A patient can share a personal log. The reader checks for damage and labels the source unverified.</p></div>
          <div><h3><a href={viewer(es.bytes)}><span>Inline signed QR (<code>ES384</code>)</span></a></h3>
            <span className="learn-readout">+{number(es.overhead)} B</span>
            <p>A classical P-384 signature travels with the card. A reader that has the issuer key and supports the algorithm can verify it offline.</p></div>
          <div><h3><a href={viewer(listed.bytes)}>Signed hash list</a></h3>
            <span className="learn-readout">+{number(listed.overhead)} B</span>
            <p>The card carries an issuer and a random salt. The issuer signs a list of digests with ML-DSA-65.
              The reader can check a current local copy offline.</p></div>
          <div><h3><a href={viewer(pq.bytes)}>Inline ML-DSA-65</a></h3>
            <span className="learn-readout">+{number(pq.overhead)} B</span>
            <p>The post-quantum signature travels with the record. This example exceeds the size of one QR and opens as a card link.</p></div>
        </div>
        <p id="nist-pq-guidance">A reader may require post-quantum evidence. It should identify a classical signature it cannot accept
          and explain the policy. <a href="../../spec/auth/">Check algorithm identifiers and verification rules</a>.</p>
      </section>
      <section id="live-demos">
        <h2>See what a failed check looks like</h2>
        <p>These links use the lab’s demo issuer. Compare the warning in the Viewer with the original card above.</p>
        <ul className="learn-lines">
          <li><a href={viewer(altered)}>Altered signature</a><p>One bit of the ES384 signature changed.
            The two-byte check is valid. With the demo key available, the reader should warn
            “Signature does not match. This card may have been altered or forged.”</p></li>
          <li><a href={viewer(unlisted)}>Missing from the list</a><p>Changing the salt produces a different digest.
            A successful list lookup will find no entry for this demo. An unavailable list leaves the result unknown.</p></li>
          <li><a href={viewer(unsigned.slice(0, -1))}>Truncated card</a><p>The final byte is missing.
            The reader should refuse this card before presenting any record.</p></li>
          <li><a href={viewer(linked.bytes)}>Separate linked record</a><p>Open the preview, then follow the SMART Health Link.
            The signed record includes a digest binding it to the preview. Check both the signature and that binding.</p></li>
        </ul>
      </section>
      <ListPrivacy />
      <section id="trust-states">
        <h2>What can the reader conclude?</h2>
        <ul className="learn-lines">
          <li><strong>Unsigned</strong><p>The issuer supplied no authentication. Keep that visible when showing the card.</p></li>
          <li><strong>Checked</strong><p>Explain which signature or list was verified and which issuer the reader trusts.
            Clinical accuracy and the identity of the presenter still need separate assessment.</p></li>
          <li><strong>Could not check</strong><p>An unavailable key, declined lookup, missing list or unsupported algorithm
            leaves a gap in the evidence. Explain the missing check.</p></li>
          <li><strong>Prominent warning</strong><p>Make a bad signature, failed list verification, revocation or mismatched
            linked record unmistakable beside the data.</p></li>
          <li><strong>Cannot open</strong><p>Stop on corrupt framing, an unavailable required Pack or failed decoding.
            Show the reason and avoid displaying a partial reconstruction.</p></li>
        </ul>
        <p><a href="../../spec/reader/">Full reader behavior and labels</a> · <a href="../../spec/linked-records/">Linked record verification</a></p>
      </section>
      <section id="check-order">
        <h2>When does the reader go online?</h2>
        <p>Check the framing and look for installed keys, lists and Packs first. Explain any needed network request
          before making it. Keep opening an embedded link a separate decision. A signed link can authenticate
          the pointer while the record behind it changes.</p>
        <p>Signatures leave the card contents readable. Anyone who receives a copy may be able to read the
          embedded data or use a link. <a href="../security/">Review the privacy model</a>.</p>
      </section>
    </>);
}

function codecs() {
  const domains = DOMAIN_CODECS_ORDERED.map(id => {
    const shape = definitions.find(d => d.id === id);
    if (!shape) throw new Error(`Missing definition for ${id}`);
    return shape;
  });
  return page("Card requirements and compression",
    "A card definition tells an issuer what the record needs to contain. A Pack helps the codec compress it. The reader can check the definition even if the issuer used a different Pack.",
    <>
      <section id="two-classes">
        <h2>Start with the clinical question</h2>
        <p>For a home blood pressure card, can the reader find the patient and both numbers in a pressure measurement?
          The <a href="../../cards/bp-smbp.json">published definition</a> specifies the required FHIR evidence.
          Authors model one core and add rules for a stricter version.</p>
        <div className="arch-glossary">
          <div><h3>Open profile</h3><p>Require the core. A panel can also carry a local coding, an extension or other FHIR detail.
            The issuer can keep these additions.</p></div>
          <div><h3>Strict profile</h3><p>Require the same core and restrict extra fields, systems and extensions.
            The narrower choices make common data more predictable. A long note can still exceed a QR budget.</p></div>
          <div><h3>Generic FHIR</h3><p>If the only panel lacks a diastolic value, the Bundle fails both blood pressure profiles.
            An issuer may separately share valid FHIR without claiming a blood pressure card.</p></div>
        </div>
        <p>Declaring a profile in <code>Bundle.meta.profile</code> is optional. A reader can use it as a hint and check
          supported definitions locally. A clinical view can still be useful when the full set of requirements is unmet.
          <a href="../../build/recognition/"> See how the Viewer chooses a view</a>.</p>
      </section>
      <section id="why-closed-profiles">
        <h2>Which choices change the data?</h2>
        <ul className="learn-lines">
          <li><strong>Checking</strong><p>Evaluate a Bundle against the selected definition. A failed rule tells the issuer
            what is missing or outside the permitted shape. Checking leaves the record intact.</p></li>
          <li><strong>Preparing</strong><p>An issuer may choose a named step such as keeping the most recent readings.
            Review the proposed Bundle, what was omitted or changed, and the resulting size. Check the resulting references and
            clinical requirements again before issuing.</p></li>
          <li><strong>Compressing</strong><p>Encode the selected Bundle losslessly. The codec can predict familiar patterns,
            including repeated codes and references. When a prediction misses, the actual value travels on the card.</p></li>
        </ul>
        <p>For example, an issuer can use <code>resource:7</code> as an entry’s <code>fullUrl</code> and{" "}
          <code>"7"</code> as its resource’s <code>id</code>. The FHIR codec stores the number once.
          Changing identifiers in a source Bundle requires updating the references that use them.</p>
      </section>
      <section id="all-codecs">
        <h2>What a reader installs</h2>
        <p>The built-in <code>raw</code> codec carries opaque bytes. Clinical cards use one <code>fhir</code> codec.
          Its pinned version includes an implicit Base Pack. Readers can <a href="../../view/#fhir-generic/lab-bmp-cbc">open generic FHIR</a>{" "}
          with Base and install extra compression data for the card types they support.</p>
        <p>Choose a <a href="../../packs/">catalog release</a> before scanning. An issuer can go straight to the recommended Pack.
          A specialty card using that Pack carries the full SHA-256 digest of its manifest. Readers verify the manifest and
          its dependencies and use that exact set. The European IPS Pack is an optional additional installation.</p>
        <div className="tablewrap stacks" role="region" aria-label="Card definitions and recommended Packs" tabIndex={0}>
          <table className="stacks">
            <thead><tr><th scope="col">Card type</th><th scope="col">Definition</th><th scope="col">Compression data</th></tr></thead>
            <tbody>{domains.map(({ id, title, packs }) =>
              <tr key={id}>
                <th scope="row"><a href={`../../cards/#${id}`}>{title}</a></th>
                <td data-label="Definition"><a href={`../../profiles/#${id}`}><code>{id}</code></a></td>
                <td data-label="Compression data">Specialty domain ·{" "}
                  {(packs ?? []).map((name, i) => <a key={name} href={`../../packs/inspector/#${name}`}>
                    {i ? " + optional " : "Inspect "}{name}
                  </a>)}
                </td>
              </tr>
            )}</tbody>
          </table>
        </div>
        <div className="learn-actions">
          <a className="button primary" href="../../view/?offline=bp-smbp">Preload blood pressure support</a>
          <a className="button" href="../../spec/fhir-codec/">Read the codec specification</a>
        </div>
      </section>
      <section>
        <h2>Proposing a new card type</h2>
        <p>Start with representative Bundles, including extra codings, uncommon values and examples that should fail.
          Publish a reviewable core and its open and strict profiles. Test them locally using Base.
          Measure which patterns cost space across the whole collection before proposing a shared Pack.</p>
        <p><a href="../../author/">Try the authoring tool</a> · <a href="../../build/define/">Define a card type</a> · <a href="../../build/vaccination/">Follow the vaccination exercise</a> ·{" "}
          <a href="../../build/codec/">Author a Pack</a></p>
      </section>
    </>);
}

export async function learnPages(opts: {
  extensions: MeasuredExtensionCodec[];
  demo: DemoIssuerBundle;
}): Promise<LearnPagesOutput> {
  const bp = opts.extensions.find(c => c.name === "bp-smbp")?.samples.find(s => s.name === "minimal-7d");
  if (!bp) throw new Error("Missing blood pressure walkthrough sample");
  const link = toLinkText(bp.cardRaw, "#");
  return {
    index: hub(opts.demo, link),
    anatomy: anatomy(bp, link),
    trust: trust(opts.demo, bp.cardRaw),
    codecs: codecs(),
  };
}
