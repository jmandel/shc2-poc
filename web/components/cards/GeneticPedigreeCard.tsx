/**
 * web/components/cards/GeneticPedigreeCard.tsx — Declarative React 19 + inline SVG
 * Multi-Generation Family Health History & Genetic Pedigree (NSGC) card.
 */
import { useMemo } from "react";
import {
  extractGeneticPedigreeViewModel,
  PEDIGREE_NODE_RADIUS,
  scoreGeneticPedigree,
  type PedLayout,
  type PedNodeLayout,
} from "../../core/viewer/view-models/genetic-pedigree.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

const CSS = `
.ped-diagram { margin: var(--space-4) 0; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); overflow: hidden; }
.ped-scroll-hint { padding: 6px 12px; margin: 0; font-weight: 600; color: var(--brand-ink); background: var(--info-wash); border-bottom: 1px solid var(--border); }
.ped-scroll { max-width: 100%; padding: var(--space-3); background: #FFFFFF; }
.ped-scroll svg { display: block; min-width: 100%; height: auto; }
.ped-legend-box { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0 var(--space-4); padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-alt); }
.ped-legend-group h3 { margin: 0 0 var(--space-2); font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); }
.ped-legend-list { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--fs-xs); color: var(--fg-1); }
.ped-lg-item { display: inline-flex; align-items: center; gap: 6px; }
.ped-swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; border: 1.5px solid #1F2933; flex: none; }
.ped-sym { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; flex: none; }
.ped-cond-line { display: flex; align-items: baseline; gap: 6px; margin-bottom: 2px; }
.ped-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; border: 1px solid #1F2933; flex: none; }
`;

function PedShape({ sex, x, y }: { sex: PedNodeLayout["member"]["sex"]; x: number; y: number }) {
  const R = PEDIGREE_NODE_RADIUS;
  if (sex === "male") {
    return <rect x={x - R} y={y - R} width={2 * R} height={2 * R} />;
  }
  if (sex === "female") {
    return <circle cx={x} cy={y} r={R} />;
  }
  const pts = `${x.toFixed(1)},${(y - R - 2).toFixed(1)} ${(x + R + 2).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + R + 2).toFixed(1)} ${(x - R - 2).toFixed(1)},${y.toFixed(1)}`;
  return <polygon points={pts} />;
}

function PedigreeDiagramSvg({ layout }: { layout: PedLayout }) {
  if (layout.nodes.length === 0) return null;
  const R = PEDIGREE_NODE_RADIUS;

  return (
    <div className="ped-diagram">
      <div className="viz-scroll-hint ped-scroll-hint">
        Swipe horizontally to inspect full pedigree diagram →
      </div>
      <div className="viz-scroll ped-scroll" tabIndex={0} aria-label="Scrollable pedigree diagram">
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          width={layout.width}
          height={layout.height}
          role="img"
          aria-label={layout.ariaLabel}
        >
          <defs>
            {layout.nodes
              .filter((n) => n.condColors.length >= 2)
              .map((n) => (
                <clipPath key={n.clipId} id={n.clipId}>
                  <PedShape sex={n.member.sex} x={n.x} y={n.y} />
                </clipPath>
              ))}
          </defs>

          <rect x={0} y={0} width={layout.width} height={layout.height} fill="#FFFFFF" />

          {/* Generation Roman numeral rail */}
          {layout.genRails.map((rail) => (
            <g key={rail.roman}>
              <text
                x={16}
                y={rail.y + 5}
                fontSize={13}
                fontWeight={700}
                fill="#5B6675"
                fontFamily="var(--font-serif)"
              >
                {rail.roman}
              </text>
              <line
                x1={36}
                y1={rail.y}
                x2={layout.width - 16}
                y2={rail.y}
                stroke="#F1F5F9"
                strokeWidth={1}
              />
            </g>
          ))}

          {/* Marriage lines, descent stems, sibship bars, twin V-branches */}
          {layout.lines.map((ln, idx) => (
            <line
              key={idx}
              x1={ln.x1}
              y1={ln.y1}
              x2={ln.x2}
              y2={ln.y2}
              stroke="#1F2933"
              strokeWidth={ln.strokeWidth}
              strokeDasharray={ln.dashed ? "4 3" : undefined}
            />
          ))}

          {/* NSGC Individual symbols & labels */}
          {layout.nodes.map((node) => {
            const { member: m, x, y, condColors } = node;
            const adoptPath = `M${(x - R - 3).toFixed(1)},${(y - R - 2).toFixed(1)} h-4 v${2 * R + 4} h4 M${(x + R + 3).toFixed(1)},${(y - R - 2).toFixed(1)} h4 v${2 * R + 4} h-4`;
            const arrowPts = `${(x - R - 2).toFixed(1)},${(y + R + 1).toFixed(1)} ${(x - R - 10).toFixed(1)},${(y + R + 2).toFixed(1)} ${(x - R - 4).toFixed(1)},${(y + R + 9).toFixed(1)}`;

            return (
              <g key={m.idx}>
                <title>{node.tooltip}</title>

                {condColors.length === 0 && (
                  <g fill="#FFFFFF">
                    <PedShape sex={m.sex} x={x} y={y} />
                  </g>
                )}
                {condColors.length === 1 && (
                  <g fill={condColors[0]}>
                    <PedShape sex={m.sex} x={x} y={y} />
                  </g>
                )}
                {condColors.length === 2 && (
                  <g clipPath={`url(#${node.clipId})`}>
                    <rect x={x - R - 3} y={y - R - 3} width={R + 3} height={2 * R + 6} fill={condColors[0]} />
                    <rect x={x} y={y - R - 3} width={R + 3} height={2 * R + 6} fill={condColors[1]} />
                    <line x1={x} y1={y - R - 3} x2={x} y2={y + R + 3} stroke="#FFFFFF" strokeWidth={1.4} />
                  </g>
                )}
                {condColors.length >= 3 && (
                  <g clipPath={`url(#${node.clipId})`}>
                    <rect x={x - R - 3} y={y - R - 3} width={R + 3} height={R + 3} fill={condColors[0]} />
                    <rect x={x} y={y - R - 3} width={R + 3} height={R + 3} fill={condColors[1]} />
                    <rect x={x - R - 3} y={y} width={R + 3} height={R + 3} fill={condColors[2]} />
                    <rect x={x} y={y} width={R + 3} height={R + 3} fill={condColors[3] ?? "#FFFFFF"} />
                    <line x1={x} y1={y - R - 3} x2={x} y2={y + R + 3} stroke="#FFFFFF" strokeWidth={1.2} />
                    <line x1={x - R - 3} y1={y} x2={x + R + 3} y2={y} stroke="#FFFFFF" strokeWidth={1.2} />
                  </g>
                )}

                {node.isUnaffectedCarrier && <circle cx={x} cy={y} r={4.5} fill="#1F2933" />}

                <g fill="none" stroke="#1F2933" strokeWidth={m.isProband ? 2.4 : 1.8}>
                  <PedShape sex={m.sex} x={x} y={y} />
                </g>

                {m.adopted && (
                  <path d={adoptPath} fill="none" stroke="#1F2933" strokeWidth={1.6} />
                )}

                {m.deceased === "deceased" && (
                  <line
                    x1={x - R - 5}
                    y1={y + R + 5}
                    x2={x + R + 5}
                    y2={y - R - 5}
                    stroke="#1F2933"
                    strokeWidth={2}
                  />
                )}

                {m.isProband && (
                  <>
                    <line
                      x1={x - R - 18}
                      y1={y + R + 16}
                      x2={x - R - 3}
                      y2={y + R + 2}
                      stroke="#094D80"
                      strokeWidth={2.2}
                    />
                    <polygon points={arrowPts} fill="#094D80" />
                    <text
                      x={x - R - 23}
                      y={y + R + 21}
                      fontSize={10}
                      fontWeight={800}
                      fill="#094D80"
                      fontFamily="var(--font-sans)"
                    >
                      P
                    </text>
                  </>
                )}

                <text
                  x={x}
                  y={y + R + 14}
                  textAnchor="middle"
                  fontSize={10.5}
                  fontWeight={m.isProband ? 800 : 600}
                  fill="#1F2933"
                  fontFamily="var(--font-sans)"
                >
                  {m.shortName}
                </text>

                {node.vitalStr && (
                  <text
                    x={x}
                    y={y + R + 26}
                    textAnchor="middle"
                    fontSize={9.5}
                    fill="#4B5563"
                    fontFamily="var(--font-mono)"
                  >
                    {node.vitalStr}
                  </text>
                )}

                {node.primaryVar && (
                  <text
                    x={x}
                    y={y + R + 38}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={700}
                    fill={node.primaryVar.color}
                    fontFamily="var(--font-mono)"
                  >
                    {node.primaryVar.text}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function GeneticPedigreeCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = useMemo(() => extractGeneticPedigreeViewModel(ctx.bundle), [ctx.bundle]);

  const hasIdent = Boolean(
    vm.probandName ||
      vm.probandSex ||
      vm.probandAgeYears != null ||
      vm.recordedDate ||
      vm.counselorName ||
      vm.clinicName,
  );

  const subtitle =
    hasIdent || vm.indication ? (
      <>
        {hasIdent && (
          <div className="rec-ident">
            {vm.probandName && (
              <span>
                <strong>Proband:</strong> {vm.probandName}
              </span>
            )}
            {vm.probandSex && (
              <span>
                <strong>Sex:</strong> {vm.probandSex}
              </span>
            )}
            {vm.probandAgeYears != null && (
              <span>
                <strong>Age:</strong> {vm.probandAgeYears} yr
              </span>
            )}
            {vm.recordedDate && (
              <span>
                <strong>Recorded:</strong> <span className="mono">{vm.recordedDate}</span>
              </span>
            )}
            {vm.counselorName && (
              <span>
                <strong>Counselor:</strong> {vm.counselorName}
              </span>
            )}
            {vm.clinicName && (
              <span>
                <strong>Clinic:</strong> {vm.clinicName}
              </span>
            )}
          </div>
        )}
        {vm.indication && (
          <p className="note" style={{ marginBottom: "4px" }}>
            <strong>Indication:</strong> {vm.indication}
          </p>
        )}
      </>
    ) : undefined;

  const jumpItems = [
    { id: "ped-tree", label: "NSGC Family Pedigree Diagram" },
    { id: "ped-members", label: `Family Members (${vm.members.length})` },
    ...(vm.facts.length > 0 ? [{ id: "ped-context", label: "Genetic Counseling Context" }] : []),
  ];

  return (
    <>
      <RecordHeader
        tags={vm.tags}
        title={vm.title}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />

      {afterHeader}
      <JumpNav items={jumpItems} />

      {vm.pathVars.length > 0 && (
        <div className="callout-banner callout-danger" role="alert">
          <div>
            <strong>
              ⚠ HEREDITARY PATHOGENIC VARIANT IDENTIFIED — {vm.uniquePathGenes.join(", ")}
            </strong>
          </div>
          <span>
            Detected in {vm.pathVars.length} family member{vm.pathVars.length === 1 ? "" : "s"} (
            {vm.pathVars
              .slice(0, 5)
              .map((x) => `${x.member} [${x.status}]`)
              .join("; ")}
            {vm.pathVars.length > 5 ? "…" : ""}). Evaluate cascade genetic testing and enhanced
            surveillance for at-risk relatives.
          </span>
        </div>
      )}

      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">Family Members</span>
          <span className="v">{vm.members.length}</span>
          <span className="d">
            {vm.genCount} generation{vm.genCount === 1 ? "" : "s"} · {vm.deceasedCount} deceased
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Affected Relatives</span>
          <span className="v">{vm.affectedCount}</span>
          <span className="d">
            {vm.conditionCatalog.length} distinct condition
            {vm.conditionCatalog.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Genetic Testing</span>
          <span className="v">
            {vm.allTestedCount}{" "}
            <small style={{ fontSize: "0.65em", fontWeight: 500 }}>tested</small>
          </span>
          <span className="d">
            {vm.pathVars.length > 0
              ? `${vm.pathVars.length} positive / carrier`
              : "No pathogenic variant recorded"}
          </span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      <section id="ped-tree">
        <h2>NSGC Family Pedigree Diagram</h2>
        <PedigreeDiagramSvg layout={vm.layout} />
        <div className="ped-legend-box">
          <div className="ped-legend-group">
            <h3>Condition Shading (Solid or Multi-Quadrant Split)</h3>
            <div className="ped-legend-list">
              {vm.conditionCatalog.length > 0 ? (
                vm.conditionCatalog.map((c) => (
                  <span key={c.key} className="ped-lg-item">
                    <i className="ped-swatch" style={{ background: c.color }} />
                    {c.label} ({c.count})
                  </span>
                ))
              ) : (
                <span className="note">No affected conditions recorded</span>
              )}
            </div>
          </div>
          <div className="ped-legend-group">
            <h3>NSGC Pedigree Symbols</h3>
            <div className="ped-legend-list">
              <span className="ped-lg-item">
                <svg className="ped-sym" viewBox="0 0 18 18" aria-hidden="true">
                  <rect x={2} y={2} width={14} height={14} fill="#fff" stroke="#1F2933" strokeWidth={1.8} />
                </svg>
                Male
              </span>
              <span className="ped-lg-item">
                <svg className="ped-sym" viewBox="0 0 18 18" aria-hidden="true">
                  <circle cx={9} cy={9} r={7} fill="#fff" stroke="#1F2933" strokeWidth={1.8} />
                </svg>
                Female
              </span>
              <span className="ped-lg-item">
                <svg className="ped-sym" viewBox="0 0 18 18" aria-hidden="true">
                  <polygon points="9,1 17,9 9,17 1,9" fill="#fff" stroke="#1F2933" strokeWidth={1.8} />
                </svg>
                Unknown
              </span>
              <span className="ped-lg-item">
                <svg className="ped-sym" viewBox="0 0 18 18" aria-hidden="true">
                  <circle cx={9} cy={9} r={7} fill="#fff" stroke="#1F2933" strokeWidth={1.8} />
                  <circle cx={9} cy={9} r={2.8} fill="#1F2933" />
                </svg>
                Carrier
              </span>
              <span className="ped-lg-item">
                <svg className="ped-sym" viewBox="0 0 18 18" aria-hidden="true">
                  <circle cx={9} cy={9} r={6} fill="#fff" stroke="#1F2933" strokeWidth={1.6} />
                  <line x1={2} y1={16} x2={16} y2={2} stroke="#1F2933" strokeWidth={1.8} />
                </svg>
                Deceased
              </span>
              <span className="ped-lg-item">
                <strong style={{ color: "#094D80" }}>↗ P</strong> Proband
              </span>
              <span className="ped-lg-item">
                <strong>[ ]</strong> Adopted
              </span>
              <span className="ped-lg-item">
                <strong>⋀ / Å</strong> DZ / MZ Twins
              </span>
            </div>
          </div>
        </div>
      </section>

      <section id="ped-members">
        <h2>Family Members &amp; Genetic Variants ({vm.members.length})</h2>
        <div className="tablewrap stacks">
          <table>
            <thead>
              <tr>
                <th>Member</th>
                <th>Gen &amp; Relation</th>
                <th>Sex &amp; Vital</th>
                <th>Conditions (Onset)</th>
                <th>Genetic Variants</th>
                <th>Flags</th>
              </tr>
            </thead>
            <tbody>
              {vm.memberRows.length > 0 ? (
                vm.memberRows.map((row) => (
                  <tr key={row.member.idx}>
                    <th scope="row">
                      {row.member.displayName}
                      {row.member.memberId && (
                        <>
                          {" "}
                          <span className="mono note">({row.member.memberId})</span>
                        </>
                      )}
                    </th>
                    <td data-label="Gen & Relation">
                      <span className="mono">Gen {row.genRoman}</span> ·{" "}
                      {row.member.relationshipDisplay}
                    </td>
                    <td data-label="Sex & Vital">{row.vitalText}</td>
                    <td data-label="Conditions">
                      {row.conditions.length > 0 ? (
                        row.conditions.map((c, ci) => (
                          <div key={`${c.key}-${ci}`} className="ped-cond-line">
                            <i className="ped-dot" style={{ background: c.color }} />
                            <span>
                              {c.label}
                              {c.onsetAge != null && (
                                <>
                                  {" "}
                                  <span className="mono">({c.onsetAge}y)</span>
                                </>
                              )}
                              {c.contributedToDeath && (
                                <>
                                  {" "}
                                  <strong title="Contributed to death">†</strong>
                                </>
                              )}
                            </span>
                          </div>
                        ))
                      ) : (
                        <span className="note">Unaffected / none recorded</span>
                      )}
                    </td>
                    <td data-label="Genetic Variants">
                      {row.variants.length > 0 ? (
                        row.variants.map((v, vi) => (
                          <div key={`${v.gene}-${vi}`}>
                            <span className={v.pillClass}>
                              {v.gene}
                              {v.variant ? ` ${v.variant}` : ""} · {v.status}
                            </span>
                            {v.hgnc && (
                              <>
                                {" "}
                                <span className="mono note">{v.hgnc}</span>
                              </>
                            )}
                          </div>
                        ))
                      ) : (
                        <span className="note">—</span>
                      )}
                    </td>
                    <td data-label="Flags">
                      {row.flags.length > 0
                        ? row.flags.map((f, fi) => (
                            <span key={f.label}>
                              {fi > 0 ? " " : ""}
                              <span className={f.pillClass}>{f.label}</span>
                            </span>
                          ))
                        : "—"}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <th scope="row">Not recorded</th>
                  <td data-label="Gen & Relation" colSpan={5}>
                    No pedigree members recorded in Bundle
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="note">† indicates condition recorded as contributing to death.</p>
      </section>

      {vm.facts.length > 0 && (
        <section id="ped-context">
          <h2>Genetic Counseling Context</h2>
          <dl className="facts">
            {vm.facts.map((f) => (
              <div key={f.label}>
                <dt>{f.label}</dt>
                <dd className={f.mono ? "mono" : undefined}>{f.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

export const geneticPedigreeCard: ReactCardPlugin = {
  id: "genetic-pedigree",
  label: "Genetic Pedigree",
  canRender: scoreGeneticPedigree,
  handlesFlags: false,
  handlesDenyConsents: false,
  hasDayPanel: false,
  css: CSS,
  downloadName: () => "genetic-pedigree.fhir.json",
  shareCaption: (ctx) => {
    const vm = extractGeneticPedigreeViewModel(ctx.bundle);
    return {
      caption: `${vm.title} (${vm.genCount} gen, ${vm.members.length} members)`,
      filename: "genetic-pedigree-qr.png",
    };
  },
  Component: GeneticPedigreeCard,
};
