// Static build. Use the same unsigned cards visitors can open in the viewer.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import registry from "../../../registry.json";
import benchmark from "../../../measurements/bench/current-samples.json";
import timings from "../../../measurements/bench/current-samples-ms.json";
import { authAlgName, CHECK_BYTES, parseEnvelope } from "../../../src/card.ts";
import { cardBytesFromText, toLinkText } from "../../../src/transport.ts";
import { auditWasm } from "../../../src/wasm-audit.ts";
import {
  REPO_ROOT,
  type FhirGenericSampleRow,
  type MeasuredExtensionCodec,
} from "../../../tools/codec-catalog.ts";
import { REPO, renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import type { DemoIssuerBundle } from "../../site/demo-issuer.ts";
import { domainCodecRank } from "../../site/shared/codec-groups.ts";
import { capacity, modulesFor, prefixFor, versionFor } from "../../site/shared/qrfit.ts";
import { sampleTitle } from "../../site/shared/terms.ts";
import type { PersonaRow } from "./HomePage.tsx";

export interface EvidencePageOptions {
  cycleLogRows: PersonaRow[];
  fhirGenericSamples: FhirGenericSampleRow[];
  extensions: MeasuredExtensionCodec[];
  demo: DemoIssuerBundle;
  fontFiles: number;
  fontBytes: number;
}

const bytes = (n: number) => `${n.toLocaleString("en-US")} B`;
const versions = [22, 25, 33, 40].map((v) => ({ version: v, limit: capacity(v, "viewer") }));
const qr = (size: number) => versionFor(size, "viewer") ?? "Too large";
const source = (path: string) => `${REPO}/blob/main/${path}`;
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid]! + sorted[sorted.length - 1 - mid]!) / 2;
};

function sample(title: string, json: string, cardBytes: number, hash: string) {
  const input = new TextEncoder().encode(json);
  return {
    title: sampleTitle(title),
    json: input.length,
    deflate: Bun.deflateSync(input, { level: 9 }).length,
    size: cardBytes,
    href: "../view/" + hash,
  };
}

function groupsFor({ cycleLogRows, fhirGenericSamples, extensions }: EvidencePageOptions) {
  const groups = [
    {
      id: "cycle-log",
      title: "Cycle and symptom log",
      samples: cycleLogRows.map((s) =>
        sample(s.title, `{"bundle":${s.bundleText}}`, s.cardBytes, toLinkText(s.firstBytes, "#")),
      ),
    },
    ...extensions.map((e) => ({
      id: e.name,
      title: e.title,
      samples: e.samples.map((s) => sample(s.title, s.bundleText, s.cardBytes, toLinkText(s.cardRaw, "#"))),
    })),
  ].sort((a, b) => domainCodecRank(a.id) - domainCodecRank(b.id));
  groups.unshift({
    id: "fhir",
    title: "General FHIR · Base Pack",
    samples: fhirGenericSamples.map((s) => sample(s.title, s.decodedText, s.cardBytes, s.linkHash)),
  });
  return groups.filter((g) => g.samples.length);
}

type Group = ReturnType<typeof groupsFor>[number];

function Measurements({ group, scale }: { group: Group; scale: number }) {
  const { id, title, samples } = group;
  const sizes = samples.map((s) => s.size);
  const min = Math.min(...sizes),
    max = Math.max(...sizes);
  return (
    <details data-sample-group={id}>
      <summary>
        {title} ·{" "}
        <span style={{ whiteSpace: "nowrap" }}>
          {samples.length} {samples.length === 1 ? "sample" : "samples"}
        </span>
        <span className="note" style={{ float: "right", textIndent: 0 }}>
          {min === max ? bytes(min) : `${min.toLocaleString("en-US")}–${bytes(max)}`}
        </span>
        <svg aria-hidden="true" width="100%" height="20" style={{ display: "block", clear: "both" }}>
          <rect y="6" height="8" width="100%" fill="var(--bg-alt)" />
          <rect
            y="6"
            height="8"
            width={`${(100 * capacity(25, "viewer")) / scale}%`}
            fill="var(--brand-wash)"
          />
          {[25, 40].map((v) => {
            const x = (100 * capacity(v, "viewer")) / scale + "%";
            return <line key={v} x1={x} x2={x} y1="2" y2="18" stroke="var(--fg-3)" />;
          })}
          {samples.map((s) => (
            <circle
              key={s.title}
              cx={(100 * s.size) / scale + "%"}
              cy="10"
              r="5"
              fill="var(--brand)"
              stroke="var(--surface)"
            />
          ))}
        </svg>
      </summary>
      <div className="tablewrap stacks" tabIndex={0} role="region" aria-label={title}>
        <table>
          <thead>
            <tr>
              <th>Open sample</th>
              <th className="n">JSON</th>
              <th className="n">DEFLATE</th>
              <th className="n">Card</th>
              <th className="n">JSON / card</th>
              <th className="n">QR version</th>
            </tr>
          </thead>
          <tbody>
            {samples.map((s) => (
              <tr key={s.title} data-card-bytes={s.size}>
                <th scope="row">
                  <a href={s.href}>{s.title}</a>
                </th>
                <td className="n" data-label="JSON">
                  {bytes(s.json)}
                </td>
                <td className="n" data-label="DEFLATE">
                  {bytes(s.deflate)}
                </td>
                <td className="n" data-label="Card">
                  {bytes(s.size)}
                </td>
                <td className="n" data-label="JSON / card">
                  {(s.json / s.size).toFixed(1)}×
                </td>
                <td className="n" data-label="QR version">
                  {qr(s.size)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Authentication({ demo }: { demo: DemoIssuerBundle }) {
  const examples = new Map<string, { hash: string; unsigned: number; total: number }>();
  for (const card of demo.cards) {
    const raw = cardBytesFromText(card.viewerHash);
    const { auth, inner } = parseEnvelope(raw);
    const method =
      auth.kind === "inline-sig"
        ? authAlgName(auth.algId) + " inline"
        : auth.kind === "hash-bucket"
          ? "Hash list"
          : null;
    if (method && !examples.has(method)) {
      examples.set(method, {
        hash: card.viewerHash,
        unsigned: inner.rawBody.length + CHECK_BYTES,
        total: raw.length,
      });
    }
  }
  return (
    <section id="auth-budget">
      <h2>How much does authentication add?</h2>
      <p className="prose">
        Signing is optional. Each row compares a different demo card with its own unsigned contents. The extra
        bytes include issuer and key information where present. Issuer names and key references can change the
        cost.
      </p>
      <div className="tablewrap stacks">
        <table>
          <thead>
            <tr>
              <th>Open example</th>
              <th className="n">Unsigned</th>
              <th className="n">Added</th>
              <th className="n">Total</th>
              <th className="n">QR version</th>
            </tr>
          </thead>
          <tbody>
            {[...examples].map(([method, s]) => (
              <tr key={method}>
                <th scope="row">
                  <a href={"../view/" + s.hash}>{method}</a>
                </th>
                <td className="n" data-label="Unsigned">
                  {bytes(s.unsigned)}
                </td>
                <td className="n" data-label="Added">
                  +{bytes(s.total - s.unsigned)}
                </td>
                <td className="n" data-label="Total">
                  {bytes(s.total)}
                </td>
                <td className="n" data-label="QR version">
                  {qr(s.total)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="prose">
        The hash list keeps the ML-DSA-65 signature outside the QR. An online lookup reveals a salted hash
        prefix and request metadata to the issuer. Inline verification can work offline with trusted keys
        already available.
      </p>
    </section>
  );
}

function ModuleChecks() {
  const { decoderModule, decoderSha256, encoderModule, encoderSha256 } = registry.merkle;
  const modules = [
    ["Decoder", decoderModule, decoderSha256],
    ["Encoder", encoderModule, encoderSha256],
  ] as const;
  return (
    <section id="sandbox">
      <h2>WebAssembly checks</h2>
      <p className="prose">
        The site build compares each FHIR module’s SHA-256 with the{" "}
        <a href={source("registry.json")}>registry</a>, compiles the module and runs the{" "}
        <a href={source("src/wasm-audit.ts")}>static checks</a>. These checks inspect imports, memory
        declarations and instructions. They do not measure runtime memory use or establish that all inputs
        decode correctly.
      </p>
      <div className="tablewrap stacks">
        <table>
          <thead>
            <tr>
              <th>Download</th>
              <th className="n">File size</th>
              <th className="n">Imports</th>
              <th>Declared memory maximum</th>
              <th>Static checks</th>
            </tr>
          </thead>
          <tbody>
            {modules.map(([name, file, hash]) => {
              const wasm = readFileSync(join(REPO_ROOT, file));
              if (createHash("sha256").update(wasm).digest("hex") !== hash)
                throw Error(`Registry digest mismatch for ${file}`);
              const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm));
              const audit = auditWasm(wasm, { mode: "merkle" });
              return (
                <tr key={file}>
                  <th scope="row">
                    <a href={"../wasm/" + basename(file)}>{name}</a>
                  </th>
                  <td className="n" data-label="File size">
                    {bytes(wasm.length)}
                  </td>
                  <td className="n" data-label="Imports">
                    {imports.length}
                  </td>
                  <td data-label="Declared memory maximum">
                    {audit.memoryMaxPages === undefined ? "Unspecified" : bytes(audit.memoryMaxPages * 65536)}
                  </td>
                  <td data-label="Static checks">
                    {audit.violations.length ? audit.violations.join(", ") : "Passed"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export async function evidencePage(opts: EvidencePageOptions): Promise<string> {
  const groups = groupsFor(opts);
  const samples = groups.flatMap((g) => g.samples);
  const fhir = registry.codecs.find((c) => c.name === "fhir")!;
  const scale = Math.max(capacity(40, "viewer"), ...samples.map((s) => s.size)) * 1.025;
  const fits = (limit: number) => samples.filter((s) => s.size <= limit).length;
  return renderStaticPageHtml({
    title: "Evidence · SMART Health Cards Lab",
    description:
      "Compare card sizes, QR capacity, authentication overhead and measured FHIR encoding and decoding times.",
    current: "evidence",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <header className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab</p>
          <h1>Evidence</h1>
          <p className="lede">
            How much health data fits in one QR code? Explore {samples.length} unsigned examples, then see how
            authentication changes the answer.
          </p>
          <nav className="ev-jump" aria-label="Evidence sections">
            <a href="#samples">Sample sizes</a>
            <a href="#scan-density">QR limits</a>
            <a href="#auth-budget">Authentication</a>
            <a href="../learn/capacity/">Compare prepared records</a>
            <a href="#measurements">Reproduce</a>
            <a href="#sandbox">WebAssembly</a>
          </nav>
        </header>
        <section id="compression">
          <h2>How the samples fit</h2>
          <div className="ev-kpis">
            {versions.map(({ version: v, limit }) => (
              <div key={v} className="ev-kpi" data-qr-version={v}>
                <span className="ev-kpi-label">Version {v} or smaller</span>
                <span className="ev-kpi-value">
                  {fits(limit)} / {samples.length}
                </span>
                <span className="ev-kpi-sub">Up to {bytes(limit)}</span>
              </div>
            ))}
          </div>
          <p className="prose">
            All examples use the <a href="../spec/fhir-codec/">FHIR codec</a> (registry ID {fhir.id}). Readers
            preload the Base Pack and any shared <a href="../packs/">Packs</a> they support. Card size
            includes framing and any Pack reference. It excludes preloaded files and the contents of any
            linked record. The counts describe this collection only.
          </p>
        </section>
        <section id="samples">
          <h2 id="all-samples">Compare samples</h2>
          <p className="prose">
            Each dot is one card on the same scale, starting at zero bytes. The marks show Versions 25 and 40
            at error correction level L. Open a group to inspect the numbers or view a card.
          </p>
          {groups.map((g) => (
            <Measurements key={g.id} group={g} scale={scale} />
          ))}
          <p className="note">
            JSON is the decoded card contents in UTF-8, including any Health Link. DEFLATE uses the same JSON
            at level 9 without card framing. The ratio divides JSON bytes by card bytes.
          </p>
        </section>
        <section id="scan-density">
          <h2>QR capacity and scanning</h2>
          <p className="prose">
            Each version shown is the smallest that holds the card at level L with the viewer prefix{" "}
            <code>{prefixFor("viewer")}</code>. A shorter prefix leaves more room. Version 40 is the largest
            symbol. A card can exceed this limit and still travel as a file or link.
          </p>
          <div className="ev-bands">
            {versions.map(({ version: v, limit }, i) => (
              <div key={v} className={`ev-band ev-band-${i + 1}`}>
                <strong className="ev-band-ver">Version {v}</strong>
                <p className="ev-band-note">
                  {modulesFor(v)} × {modulesFor(v)} modules
                </p>
                <p className="ev-band-note">{bytes(limit)} with viewer</p>
                <p className="ev-band-note">{bytes(capacity(v, "bare"))} without viewer</p>
              </div>
            ))}
          </div>
          <p className="prose">
            At a fixed print size, a larger version makes each square smaller. Try the{" "}
            <a href="../scan-test/">scan test</a> with your own screen or printer and camera.
          </p>
        </section>
        <Authentication demo={opts.demo} />
        <section id="measurements">
          <h2>Reproduce the measurements</h2>
          <p className="prose">
            <code>bun run build</code> regenerates the cards above. The separate{" "}
            <a href={source("measurements/bench/current-samples.json")}>size benchmark</a> covers{" "}
            {benchmark.rows.length} encoding runs. It includes a second IPS run with the optional EU Pack and
            excludes link-only examples. The{" "}
            <a href={source("tools/bench/run.ts")}>benchmark script</a> compares decoded JSON with
            the input and checks for repeatable bytes.
          </p>
          <pre>
            <code>SHC2_BENCH_OUTPUT=./results bun tools/bench/run.ts current</code>
          </pre>
          <p className="prose">
            The <a href={source("measurements/bench/current-samples-ms.json")}>timing run</a> used{" "}
            Bun {timings.bun} on {timings.cpu}. Taking the fastest of three warm calls per example, the median
            across examples was <strong>{median(timings.timing.map((t) => t.enc)).toFixed(2)} ms</strong> to
            encode and <strong>{median(timings.timing.map((t) => t.dec)).toFixed(2)} ms</strong> to decode.
            This excludes Pack loading, scanning and verification. Results depend on the device.
          </p>
        </section>
        <ModuleChecks />
        <section id="research">
          <h2>Will it scan?</h2>
          <p>Fitting a matrix only answers the capacity question. See the
            {" "}<a href="research/scan-density/">camera and display measurements</a> for practical limits
            and the <a href="research/qr-interop-and-prior-art/">scanner interoperability review</a> for transport choices.</p>
        </section>
        <section id="fonts">
          <h2>Fonts and licenses</h2>
          <p className="prose">
            The site serves {opts.fontFiles} local font files ({bytes(opts.fontBytes)}) under the SIL Open
            Font License 1.1. Read the licenses for <a href="../fonts/LICENSE-Inter.txt">Inter</a>,{" "}
            <a href="../fonts/LICENSE-SourceSerif4.txt">Source Serif 4</a> and{" "}
            <a href="../fonts/LICENSE-JetBrainsMono.txt">JetBrains Mono</a>.
          </p>
        </section>
      </>
    ),
  });
}
