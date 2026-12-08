import { REPO, renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import { rel, type Doc } from "../../../site/docs.ts";

export interface CodecSpecRow {
  name: string;
  addressing: string;
}

export function renderSpecIndexHtml({
  normativeSpecs,
  codecRows,
}: {
  normativeSpecs: Doc[];
  codecRows: CodecSpecRow[];
}): string {
  return renderStaticPageHtml({
    title: "Spec: SMART Health Cards Lab",
    description:
      "All nine normative protocol specifications, per-codec FORMAT and MAPPING specs, and executable test vectors.",
    current: "spec",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Normative Specifications</p>
          <h1>Spec</h1>
          <p className="lede">
            Nine normative protocol specifications — one authoritative home per protocol area —
            paired with executable test vectors and per-codec wire formats.
          </p>
          <p className="actions">
            <a className="button primary" href="overview/">
              Start with Overview
            </a>{" "}
            <a className="button" href={`${REPO}/tree/main/spec/vectors`}>
              Executable test vectors (GitHub)
            </a>
          </p>
        </div>

        <section id="protocol-specs">
          <h2>Protocol specifications ({normativeSpecs.length})</h2>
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
                  <th>Standing</th>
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
                    <td data-label="Standing">
                      <span className="tag">{d.standing ?? "Normative"}</span>
                    </td>
                    <td data-label="Scope">{d.line}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section id="codec-specs">
          <h2>Per-codec normative documents ({codecRows.length} codecs)</h2>
          <p className="prose">
            Every codec publishes its normative wire format (<code>FORMAT.md</code>), FHIR mapping (
            <code>MAPPING.md</code>), and TypeScript card-contents contract (<code>model.d.ts</code>
            ) under its hub:
          </p>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Per-codec normative documents"
          >
            <table>
              <thead>
                <tr>
                  <th>Codec</th>
                  <th>Addressing</th>
                  <th>Wire format</th>
                  <th>FHIR mapping</th>
                  <th>Model</th>
                </tr>
              </thead>
              <tbody>
                {codecRows.map((c) => (
                  <tr key={c.name}>
                    <th scope="row">
                      <a href={`../codecs/${c.name}/`}>
                        <code>{c.name}</code>
                      </a>
                    </th>
                    <td data-label="Addressing">{c.addressing}</td>
                    <td data-label="Wire format">
                      <a href={`../codecs/${c.name}/format/`}>
                        <code>FORMAT.md</code>
                      </a>
                    </td>
                    <td data-label="FHIR mapping">
                      <a href={`../codecs/${c.name}/mapping/`}>
                        <code>MAPPING.md</code>
                      </a>
                    </td>
                    <td data-label="Model">
                      <a href={`../codecs/${c.name}/model.d.ts.txt`}>
                        <code>model.d.ts</code>
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section id="verification">
          <h2>Executable verification &amp; design notes</h2>
          <dl className="facts">
            <div>
              <dt>
                <a href={`${REPO}/tree/main/spec/vectors`}>Protocol test vectors</a>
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
