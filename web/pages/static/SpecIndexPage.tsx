import { REPO, renderStaticPageHtml } from "../../components/SiteLayout.tsx";
import { rel, type Doc } from "../../site/docs.ts";
import { PAGE_NAMES } from "../../site/shared/terms.ts";

export interface CodecSpecRow {
  name: string;
  addressing: string;
  hubHref?: string;
  formatHref?: string;
  formatLabel?: string;
  mappingHref?: string;
  mappingLabel?: string;
  modelHref?: string | null;
  modelLabel?: string;
}

function isBaselineCodec(c: CodecSpecRow): boolean {
  return (
    c.addressing.startsWith("Registered") ||
    c.name === "raw" ||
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
      `All ${normativeSpecs.length} normative protocol specifications (including Merkle v1 wire & MKV1 packs), domain profiles, and executable test vectors.`,
    current: "spec",
    root: "../",
    mainClass: "docpage",
    children: (
      <>
        <div className="pagehead">
          <p className="eyebrow">SMART Health Cards Lab · Normative Specifications</p>
          <h1>Spec</h1>
          <p className="lede">
            {normativeSpecs.length} normative protocol specifications — led by the unified Merkle v1
            engine &amp; MKV1 pure-data pack specs — paired with closed FHIR R4 profiles, executable
            test vectors, and domain schemas.
          </p>
          <p className="actions">
            <a className="button primary" href="merkle-v1/">
              Merkle v1 engine &amp; MKV1
            </a>{" "}
            <a className="button" href="merkle-v1/extending/">
              Authoring MKV1 packs
            </a>{" "}
            <a className="button" href="overview/">
              Protocol overview
            </a>{" "}
            <a className="button" href="../profiles/">
              {PAGE_NAMES.profiles}
            </a>{" "}
            <a className="button" href={`${REPO}/tree/main/spec/vectors`}>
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
          <h2>Engine &amp; clinical domain documents ({sortedCodecRows.length})</h2>
          <p className="prose">
            Registered engines appear first (<code>raw</code> id <code>1</code> and unified{" "}
            <code>shc2-merkle</code> id <code>2</code>), followed by all clinical domain profiles
            in alphabetical order. Each domain publishes its closed FHIR R4{" "}
            <a href="../profiles/">FSH profiles</a>, TypeScript card-contents contract (
            <code>model.d.ts</code>), and historical/reference <code>FORMAT.md</code> &amp;{" "}
            <code>MAPPING.md</code> specifications; live cards encode through unified{" "}
            <code>shc2-merkle</code> using pure-data <a href="../packs/">MKV1 packs</a>:
          </p>
          <div
            className="tablewrap stacks"
            tabIndex={0}
            role="region"
            aria-label="Engine and clinical domain normative documents"
          >
            <table>
              <thead>
                <tr>
                  <th>Codec / Domain</th>
                  <th>Addressing</th>
                  <th>Wire format</th>
                  <th>Mapping / Guide</th>
                  <th>Model</th>
                  <th>{PAGE_NAMES.profiles}</th>
                </tr>
              </thead>
              <tbody>
                {sortedCodecRows.map((c) => {
                  const baseline = isBaselineCodec(c);
                  const hubHref = c.hubHref ?? `../codecs/${c.name}/`;
                  const formatHref = c.formatHref ?? `../codecs/${c.name}/format/`;
                  const formatLabel = c.formatLabel ?? "FORMAT.md";
                  const mappingHref = c.mappingHref ?? `../codecs/${c.name}/mapping/`;
                  const mappingLabel = c.mappingLabel ?? "MAPPING.md";
                  const modelHref = c.modelHref === undefined ? `../codecs/${c.name}/model.d.ts.txt` : c.modelHref;
                  const modelLabel = c.modelLabel ?? "model.d.ts";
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
                      <td data-label="Mapping / Guide">
                        <a href={mappingHref}>
                          <code>{mappingLabel}</code>
                        </a>
                      </td>
                      <td data-label="Model">
                        {modelHref ? (
                          <a href={modelHref}>
                            <code>{modelLabel}</code>
                          </a>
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
          <dl className="facts">
            <div>
              <dt>
                <a href={`${REPO}/tree/main/spec/merkle-v1/check_vectors.py`}>
                  Merkle v1 vector verifier
                </a>
              </dt>
              <dd>
                Standalone Python verifier in <code>spec/merkle-v1/check_vectors.py</code> checking{" "}
                <code>SH2</code> wire framing, <code>MKV1</code> objects, and normative vectors from{" "}
                <code>spec/merkle-v1/VECTORS.md</code>.
              </dd>
            </div>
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
