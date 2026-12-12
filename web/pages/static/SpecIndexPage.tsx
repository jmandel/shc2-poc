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
    title: "Spec: SMART Health Cards Lab",
    description:
      `All ${normativeSpecs.length} normative protocol specifications (including FHIR Codec & Packs), domain profiles, and executable test vectors.`,
    current: "spec",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Normative Specifications</p>
          <h1>Spec</h1>
          <p className="lede">
            {normativeSpecs.length} normative protocol specifications — led by the shared FHIR Codec
            &amp; Pack specs — paired with open and strict R4 profiles, executable test vectors, and
            domain schemas.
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
              Executable test vectors (GitHub)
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
          <h2>Codecs &amp; Packs ({sortedCodecRows.length})</h2>
          <p className="prose">
            The two registered codecs appear first (<code>raw</code> id <code>1</code> and{" "}
            <code>fhir</code> id <code>2</code>), followed by all clinical Packs in alphabetical
            order. All clinical Packs share the <a href="fhir-codec/">FHIR Codec wire format</a>.
            Browse the <a href="../profiles/">open and strict card profiles</a> for clinical
            requirements and the <a href="../packs/">Pack pieces</a> for compression data.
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
          <h2>Executable verification &amp; design notes</h2>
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
                <a href="../learn/decisions/">Design decisions</a>
              </dt>
              <dd>Goals, non-goals, settled architectural trade-offs, and open questions.</dd>
            </div>
          </dl>
        </section>
      </>
    ),
  });
}
