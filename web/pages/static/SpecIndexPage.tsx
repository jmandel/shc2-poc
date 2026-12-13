import { REPO, renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import { rel, type Doc } from "../../site/docs.ts";
import { PAGE_NAMES } from "../../site/shared/terms.ts";

export interface CodecSpecRow {
  name: string;
  addressing: string;
  hubHref?: string;
  formatHref?: string;
  formatLabel?: string;
  /** About page or guide; defaults to the Pack page's README section. */
  aboutHref?: string;
  aboutLabel?: string;
  /** Where the pieces can be inspected; defaults to the Pack inspector, null for none. */
  piecesHref?: string | null;
  piecesLabel?: string;
}

function isBaselineCodec(c: CodecSpecRow): boolean {
  return (
    c.addressing.startsWith("Registered") ||
    c.name === "raw" ||
    c.name === "fhir" ||
    c.name === "shc2-merkle" ||
    c.name === "fhir-generic"
  );
}

export function renderSpecIndexHtml({
  normativeSpecs,
  codecRows,
}: {
  normativeSpecs: Doc[];
  codecRows: CodecSpecRow[];
}): string {
  const sortedCodecRows = [
    ...codecRows.filter(isBaselineCodec),
    ...codecRows.filter((c) => !isBaselineCodec(c)).sort((a, b) => a.name.localeCompare(b.name)),
  ];

  return renderStaticPageHtml({
    title: "Specification · SMART Health Cards Lab",
    description:
      `All ${normativeSpecs.length} normative protocol specifications (including FHIR Codec & Packs), domain profiles, and executable test vectors.`,
    current: "spec",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <h1>Specification</h1>
          <p className="lede">
            Start with the protocol overview for the complete path from an issuer to a reader.
            The specifications below define how to encode, transport and check a card.
            Clinical requirements are published separately for each card type.
          </p>
          <p className="actions">
            <a className="button primary" href="fhir-codec/">
              FHIR Codec &amp; Packs
            </a>{" "}
            <a className="button" href="fhir-codec/extending/">
              Authoring Packs
            </a>{" "}
            <a className="button" href="overview/">
              Protocol overview
            </a>{" "}
            <a className="button" href="../profiles/">
              {PAGE_NAMES.profiles}
            </a>{" "}
            <a className="button" href="protocol-vectors/">
              Executable test vectors
            </a>
          </p>
        </div>

        <section id="protocol-specs">
          <h2>Normative protocol specifications ({normativeSpecs.length})</h2>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Normative protocol specifications"
          >
            <table>
              <thead>
                <tr>
                  <th>Specification</th>
                  <th>Scope</th>
                </tr>
              </thead>
              <tbody>
                {normativeSpecs.map((d) => (
                  <tr key={d.src}>
                    <th scope="row">
                      <a href={rel("spec/", d.out)}>{d.label}</a>
                      <span className="note" style={{ display: "block", fontWeight: 400 }}>
                        <code>{d.src}</code>
                      </span>
                    </th>
                    <td data-label="Scope">{d.line}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section id="codec-specs">
          <h2>Registered codecs and shared Packs</h2>
          <p className="prose">
            The registry assigns numeric IDs to codecs. All clinical Packs use the same
            {" "}<a href="fhir-codec/">FHIR wire format</a>. The table lists the default Pack for each
            {" "}<a href="../cards/">card type</a>. The optional <a href="../packs/inspector/#ips-eu">European IPS Pack</a>
            {" "}requires a separate installation alongside the default IPS Pack.
          </p>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Codec and Pack normative documents"
          >
            <table>
              <thead>
                <tr>
                  <th>Codec / Pack</th>
                  <th>Addressing</th>
                  <th>Wire format</th>
                  <th>About / Guide</th>
                  <th>Pieces</th>
                  <th>{PAGE_NAMES.profiles}</th>
                </tr>
              </thead>
              <tbody>
                {sortedCodecRows.map((c) => {
                  const baseline = isBaselineCodec(c);
                  const hubHref = c.hubHref ?? `../codecs/${c.name}/`;
                  const formatHref =
                    c.formatHref ?? (c.name === "raw" ? "../codecs/raw/format/" : "fhir-codec/");
                  const formatLabel =
                    c.formatLabel ?? (c.name === "raw" ? "FORMAT.md" : "fhir (SPEC.md)");
                  const aboutHref = c.aboutHref ?? `../codecs/${c.name}/#about`;
                  const aboutLabel = c.aboutLabel ?? "README.md";
                  const piecesHref =
                    c.piecesHref === undefined ? `../packs/inspector/#${c.name}` : c.piecesHref;
                  const piecesLabel = c.piecesLabel ?? PAGE_NAMES.inspector;
                  return (
                    <tr key={c.name}>
                      <th scope="row">
                        <a href={hubHref}>
                          <code>{c.name}</code>
                        </a>
                      </th>
                      <td data-label="Addressing">{c.addressing}</td>
                      <td data-label="Wire format">
                        <a href={formatHref}>
                          <code>{formatLabel}</code>
                        </a>
                      </td>
                      <td data-label="About / Guide">
                        <a href={aboutHref}>
                          <code>{aboutLabel}</code>
                        </a>
                      </td>
                      <td data-label="Pieces">
                        {piecesHref ? (
                          <a href={piecesHref}>{piecesLabel}</a>
                        ) : (
                          <span className="note">—</span>
                        )}
                      </td>
                      <td data-label={PAGE_NAMES.profiles}>
                        {baseline ? (
                          <span className="note">—</span>
                        ) : (
                          <a href={`../codecs/${c.name}/profiles/`}>
                            <code>profiles/</code>
                          </a>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section id="verification">
          <h2>Implementation checks</h2>
          <p><a href="conformance/">Trace each requirement to its tests</a> and see where independent coverage ends.</p>
          <dl className="facts">
            <div>
              <dt>
                <a href={`${REPO}/blob/main/spec/fhir-codec/check_vectors.py`}>
                  FHIR Codec vector verifier
                </a>
              </dt>
              <dd>
                Standalone Python verifier in <code>spec/fhir-codec/check_vectors.py</code> checking{" "}
                <code>SH2</code> wire framing, <code>MKV1</code> objects, and normative vectors from{" "}
                <code>spec/fhir-codec/VECTORS.md</code>.
              </dd>
            </div>
            <div>
              <dt>
                <a href="protocol-vectors/">Protocol test vectors</a>
              </dt>
              <dd>
                Executable JSON vectors in <code>spec/vectors/</code> verified against the real
                implementation by <code>bun run docs:check</code>.
              </dd>
            </div>
            <div>
              <dt>
                <a href="../build/ecosystem/">Publishing and installation</a>
              </dt>
              <dd>How authors publish definitions and readers install compatible Packs.</dd>
            </div>
          </dl>
        </section>
      </>
    ),
  });
}
