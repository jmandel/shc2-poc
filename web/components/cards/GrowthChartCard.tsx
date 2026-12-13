/**
 * web/components/cards/GrowthChartCard.tsx — Declarative React 19 + inline SVG
 * Pediatric Growth Curve (WHO 0–24 mo / CDC 2–18 yr) card.
 */
import { useMemo } from "react";
import {
  extractGrowthChartViewModel,
  fmtAgeMonths,
  fmtGestationalAge,
  fmtNum,
  type GrowthCurveGeometry,
} from "../../core/viewer/view-models/growth-chart.ts";
import { JumpNav, QrCardKpiTile, RecordHeader, useInRecordViewer } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

const CSS = `
.grw-ctx-k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); margin-bottom: 3px; }
.grw-ctx-v { font-size: var(--fs-md); font-weight: 750; color: var(--fg-1); font-variant-numeric: tabular-nums; }
.grw-ctx-d { font-size: var(--fs-xs); color: var(--fg-2); margin-top: 2px; }
.grw-muted { color: var(--fg-3); font-weight: 500; }
.grw-charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 28rem), 1fr)); gap: 10px; margin: 10px 0; }
.grw-chart { margin: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: 6px; background: var(--surface); min-width: 0; }
.grw-chart figcaption { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-2); font-size: var(--fs-sm); color: var(--fg-1); }
.grw-chart svg { display: block; width: 100%; height: auto; min-width: 560px; }
.grw-chart .viz-scroll:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
.grw-context { display: flex; flex-wrap: wrap; gap: 8px 18px; margin: 12px 0; }
.grw-context > div { flex: 1 1 12rem; border-left: 2px solid var(--border); padding-left: 10px; }
.grw-date { display: block; font-variant-numeric: tabular-nums; }
@media print { .grw-chart svg { min-width: 0; } }
.grw-lg-item { display: inline-flex; align-items: center; gap: 5px; }
.grw-lg-line { display: inline-block; width: 14px; height: 3px; background: #094D80; border-radius: 2px; }
.grw-lg-corr { display: inline-block; width: 14px; height: 0; border-top: 2px dashed #B45309; }
.grw-lg-band { display: inline-block; width: 14px; height: 10px; background: #D6EAF7; border: 1px dashed #64748B; }
.grw-posture { font-size: 0.72rem; color: var(--fg-3); margin-left: 4px; }
@media (max-width: 36rem) {
  .grw-chart { padding: var(--space-3) var(--space-2); }
}
`;

function GrowthCurveSvg({ curve }: { curve: GrowthCurveGeometry }) {
  const { width: W, height: H, pad, plotW, plotH } = curve;
  const rx = W - pad.r;
  const clipId = `${curve.idPrefix}-clip`;

  return (
    <figure className="grw-chart">
      <figcaption>
        <strong>
          {curve.title} <span className="grw-muted">({curve.sexLabel})</span>
        </strong>
        <span className="pill pill-brand">{curve.bandLabel}</span>
      </figcaption>
      <div className="viz-scroll" role="region" aria-label={curve.title} tabIndex={0}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={curve.ariaLabel}>
        <defs>
          <clipPath id={clipId}>
            <rect x={pad.l} y={pad.t} width={plotW} height={plotH} />
          </clipPath>
        </defs>
        <rect x={0} y={0} width={W} height={H} fill="#FFFFFF" />

        {/* Horizontal gridlines & Y ticks */}
        {curve.yTicks.map((t) => (
          <g key={`y-${t.val}`}>
            <line x1={pad.l} y1={t.y} x2={rx} y2={t.y} stroke="#EEF1F4" strokeWidth={1} />
            <text
              x={pad.l - 8}
              y={t.y + 3.5}
              textAnchor="end"
              fontSize={10.5}
              fill="#4B5563"
              fontFamily="var(--font-mono)"
            >
              {t.val}
            </text>
          </g>
        ))}

        {/* Vertical gridlines & X ticks */}
        {curve.xTicks.map((t) => (
          <g key={`x-${t.ageMo}`}>
            <line x1={t.x} y1={pad.t} x2={t.x} y2={pad.t + plotH} stroke="#EEF1F4" strokeWidth={1} />
            <text
              x={t.x}
              y={pad.t + plotH + 17}
              textAnchor="middle"
              fontSize={10.5}
              fill="#4B5563"
              fontFamily="var(--font-sans)"
            >
              {t.label}
            </text>
          </g>
        ))}

        {/* Clipped curves & points */}
        <g clipPath={`url(#${clipId})`}>
          <path d={curve.band3to97Path} fill="#D6EAF7" opacity={0.38} />
          <path d={curve.band15to85Path} fill="#D6EAF7" opacity={0.52} />
          <path d={curve.p97Path} fill="none" stroke="#94A3B8" strokeWidth={1.1} strokeDasharray="3 3" />
          <path d={curve.p85Path} fill="none" stroke="#64748B" strokeWidth={1} strokeDasharray="2 3" />
          <path d={curve.p50Path} fill="none" stroke="#0E6FB8" strokeWidth={1.6} strokeDasharray="6 3" />
          <path d={curve.p15Path} fill="none" stroke="#64748B" strokeWidth={1} strokeDasharray="2 3" />
          <path d={curve.p3Path} fill="none" stroke="#94A3B8" strokeWidth={1.1} strokeDasharray="3 3" />

          {curve.whoCdcTransitionX != null && (
            <>
              <line
                x1={curve.whoCdcTransitionX}
                y1={pad.t}
                x2={curve.whoCdcTransitionX}
                y2={pad.t + plotH}
                stroke="#CBD2D9"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              <text
                x={curve.whoCdcTransitionX + 4}
                y={pad.t + 12}
                fontSize={9}
                fill="#5B6675"
                fontFamily="var(--font-sans)"
              >
                24m WHO→CDC
              </text>
            </>
          )}

          {curve.midParentalMarker && (
            <>
              <line
                x1={pad.l}
                y1={curve.midParentalMarker.y}
                x2={rx}
                y2={curve.midParentalMarker.y}
                stroke="#6E4FA2"
                strokeWidth={1.3}
                strokeDasharray="4 4"
                opacity={0.8}
              />
              <polygon
                points={`${(rx - 2).toFixed(1)},${curve.midParentalMarker.y.toFixed(1)} ${(rx - 9).toFixed(1)},${(curve.midParentalMarker.y - 4).toFixed(1)} ${(rx - 9).toFixed(1)},${(curve.midParentalMarker.y + 4).toFixed(1)}`}
                fill="#6E4FA2"
              />
              <text
                x={pad.l + 6}
                y={curve.midParentalMarker.labelY}
                textAnchor="start"
                fontSize={9.5}
                fontWeight={700}
                fill="#6E4FA2"
                fontFamily="var(--font-sans)"
              >
                {curve.midParentalMarker.text}
              </text>
            </>
          )}

          {curve.correctedPath && (
            <>
              <path
                d={curve.correctedPath}
                fill="none"
                stroke="#B45309"
                strokeWidth={1.7}
                strokeDasharray="4 3"
                opacity={0.9}
              />
              {curve.correctedDots.map((d, i) => (
                <circle
                  key={`corr-${i}`}
                  cx={d.cx}
                  cy={d.cy}
                  r={2.8}
                  fill="#FFFFFF"
                  stroke="#B45309"
                  strokeWidth={1.5}
                >
                  <title>{d.title}</title>
                </circle>
              ))}
            </>
          )}

          <path
            d={curve.patientPath}
            fill="none"
            stroke="#094D80"
            strokeWidth={2.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {curve.patientDots.map((d, i) =>
            d.recumbent ? (
              <rect
                key={`pt-${i}`}
                x={d.x - 3.6}
                y={d.y - 3.6}
                width={7.2}
                height={7.2}
                fill="#094D80"
                stroke="#FFFFFF"
                strokeWidth={1.2}
              >
                <title>{d.title}</title>
              </rect>
            ) : (
              <circle
                key={`pt-${i}`}
                cx={d.x}
                cy={d.y}
                r={4}
                fill="#094D80"
                stroke="#FFFFFF"
                strokeWidth={1.3}
              >
                <title>{d.title}</title>
              </circle>
            ),
          )}
        </g>

        {/* Axes */}
        <line x1={pad.l} y1={pad.t} x2={pad.l} y2={pad.t + plotH} stroke="#94A3B8" strokeWidth={1.2} />
        <line x1={pad.l} y1={pad.t + plotH} x2={rx} y2={pad.t + plotH} stroke="#94A3B8" strokeWidth={1.2} />

        {/* Axis labels */}
        <text
          x={15}
          y={pad.t + plotH / 2}
          textAnchor="middle"
          fontSize={11}
          fontWeight={600}
          fill="#4B5563"
          transform={`rotate(-90 15 ${(pad.t + plotH / 2).toFixed(1)})`}
          fontFamily="var(--font-sans)"
        >
          {curve.unit}
        </text>
        <text
          x={pad.l + plotW / 2}
          y={H - 8}
          textAnchor="middle"
          fontSize={11}
          fill="#4B5563"
          fontFamily="var(--font-sans)"
        >
          Age ({curve.useYears ? "years" : "months"})
        </text>

        {/* Right-edge percentile labels */}
        {curve.centileLabels.map((c) => (
          <text
            key={c.lbl}
            x={rx + 6}
            y={c.y + 3.5}
            fontSize={10}
            fontWeight={c.bold ? 700 : 500}
            fill={c.bold ? "#094D80" : "#5B6675"}
            fontFamily="var(--font-sans)"
          >
            {c.lbl}
          </text>
        ))}

        {/* Latest value direct label */}
        <text
          x={curve.latestLabel.x}
          y={curve.latestLabel.y}
          textAnchor={curve.latestLabel.anchor}
          fontSize={11}
          fontWeight={800}
          fill="#094D80"
          fontFamily="var(--font-mono)"
        >
          {curve.latestLabel.text}
        </text>
        </svg>
      </div>
    </figure>
  );
}

export function GrowthChartCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const hosted = useInRecordViewer();
  const vm = useMemo(() => extractGrowthChartViewModel(ctx.bundle), [ctx.bundle]);

  const hasIdent = Boolean(
    vm.visits.length ||
      vm.patient.birthDate ||
      vm.latestAgeLabel ||
      vm.patient.sex !== "unknown" ||
      vm.provider.name ||
      vm.provider.clinic,
  );

  const subtitle = hasIdent ? (
    <div className="rec-ident">
      {vm.visitsDescending[0] && <span>Last visit {vm.visitsDescending[0].date}</span>}
      {!hosted && vm.patient.birthDate && (
        <span>
          <strong>DOB:</strong> <span className="mono">{vm.patient.birthDate}</span>
        </span>
      )}
      {vm.latestAgeLabel && (
        <span>
          <strong>Latest Age:</strong> {vm.latestAgeLabel}
        </span>
      )}
      {vm.patient.sex !== "unknown" && (
        <span>
          <strong>Sex:</strong> {vm.patient.sex}
        </span>
      )}
      {vm.provider.name && (
        <span>
          <strong>Provider:</strong> {vm.provider.name}
        </span>
      )}
      {vm.provider.clinic && (
        <span>
          <strong>Clinic:</strong> {vm.provider.clinic}
        </span>
      )}
    </div>
  ) : undefined;

  // A visit need not contain every measurement. Date each latest value independently.
  const dateFor = (key: "heightCm" | "weightKg" | "bmi" | "headCircCm" | "boneAgeMonths") => {
    const date = vm.visitsDescending.find((visit) => visit[key] != null)?.date;
    return date && <time className="grw-date" dateTime={date}>{date}</time>;
  };

  const hasCtxStrip =
    vm.gestationalAgeDays != null || vm.midParentalHeightCm != null || vm.latestBoneAge != null;

  const jumpItems = [
    ...(vm.curves.length > 0 ? [{ id: "grw-curves", label: "Growth curves" }] : []),
    { id: "grw-visits", label: "Visits", count: vm.visits.length },
    ...(vm.facts.length > 0 ? [{ id: "grw-provenance", label: "Care context" }] : []),
  ];

  return (
    <>
      <RecordHeader
        tags={vm.tags}
        title={vm.patient.name || vm.title}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />

      {afterHeader}
      <JumpNav items={jumpItems} />

      {vm.isPreterm && vm.gestationalAgeDays != null && vm.pretermWeeksPremature != null && (
        <div className="callout-banner callout-info" role="status">
          <strong>Preterm Birth Recorded — {fmtGestationalAge(vm.gestationalAgeDays)}</strong> (
          {vm.pretermWeeksPremature} weeks premature): Corrected age dashed line is plotted through
          24 months alongside chronological age.
        </div>
      )}

      {vm.patient.sex === "unknown" && vm.curves.length > 0 && (
        <p className="notice">Sex unavailable. The displayed curves use the boys’ reference as a fallback.</p>
      )}

      {vm.extremeFlags.length > 0 && (
        <div className="callout-banner callout-warn" role="alert">
          <div>
            <strong>
              ⚠ Growth Measurement Outside 3rd–97th Reference Band (Viewer-Estimated)
            </strong>
          </div>
          <span>
            {vm.extremeFlags.join(" · ")}. Evaluate growth velocity, mid-parental target, and bone
            age.
          </span>
        </div>
      )}

      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">Latest Height / Length</span>
          <span className="v">
            {vm.latestHeight ? `${fmtNum(vm.latestHeight.val, 1)} cm` : "Not recorded"}
          </span>
          <span className="d">
            {vm.latestHeight?.band?.label ?? vm.latestHeight?.posture ?? "—"}
            {dateFor("heightCm")}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Latest Weight</span>
          <span className="v">
            {vm.latestWeight ? `${fmtNum(vm.latestWeight.val, 2)} kg` : "Not recorded"}
          </span>
          <span className="d">{vm.latestWeight?.band?.label ?? "—"}{dateFor("weightKg")}</span>
        </div>
        {vm.latestBmi ? (
          <div className="kpi-tile">
            <span className="k">Latest BMI</span>
            <span className="v">
              {fmtNum(vm.latestBmi.val, 1)}{" "}
              <small style={{ fontSize: "0.62em", fontWeight: 500 }}>kg/m²</small>
            </span>
            <span className="d">
              {dateFor("bmi")}
              {vm.latestBmi.derived ? (
                <span className="pill pill-derived">codec-derived</span>
              ) : (
                "Recorded BMI"
              )}
            </span>
          </div>
        ) : vm.latestHeadCirc ? (
          <div className="kpi-tile">
            <span className="k">Head Circumference</span>
            <span className="v">{fmtNum(vm.latestHeadCirc.val, 1)} cm</span>
            <span className="d">{vm.latestHeadCirc.band?.label ?? "LOINC 9843-4"}{dateFor("headCircCm")}</span>
          </div>
        ) : null}
        <div className="kpi-tile">
          <span className="k">Well-Child Visits</span>
          <span className="v">{vm.visits.length}</span>
          <span className="d">{vm.visitSpanLabel}</span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      {hasCtxStrip && (
        <div className="grw-context">
          {vm.gestationalAgeDays != null && (
            <div>
              <span className="grw-ctx-k">Gestational Age at Birth</span>
              <div className="grw-ctx-v">{fmtGestationalAge(vm.gestationalAgeDays)}</div>
              <div className="grw-ctx-d">
                {vm.isPreterm ? "Preterm (<37 wk)" : "Term (≥37 wk)"} · LOINC 76516-4
              </div>
            </div>
          )}
          {vm.midParentalHeightCm != null && vm.midParentalCorridor && (
            <div>
              <span className="grw-ctx-k">Mid-Parental Target Height</span>
              <div className="grw-ctx-v">{fmtNum(vm.midParentalHeightCm, 1)} cm</div>
              <div className="grw-ctx-d">
                Genetic target corridor: {vm.midParentalCorridor.lo}–{vm.midParentalCorridor.hi} cm
                (±8.5 cm)
              </div>
            </div>
          )}
          {vm.latestBoneAge && (
            <div>
              <span className="grw-ctx-k">Radiographic Bone Age</span>
              <div className="grw-ctx-v">
                {fmtAgeMonths(vm.latestBoneAge.months)}{" "}
                <small style={{ fontSize: "0.7em", color: "var(--fg-2)" }}>
                  ({vm.latestBoneAge.months} mo)
                </small>
              </div>
              <div className="grw-ctx-d">{vm.latestBoneAge.diffText} · LOINC 85151-9{dateFor("boneAgeMonths")}</div>
            </div>
          )}
        </div>
      )}

      {vm.curves.length > 0 && (
        <section id="grw-curves">
          <h2>WHO / CDC Percentile Growth Curves</h2>
          <div className="viz-legend">
            <span className="grw-lg-item">
              <i className="grw-lg-line" />
              Patient chronological (■ recumbent · ● standing)
            </span>
            {vm.pretermOffsetMo != null && vm.pretermOffsetMo > 0.25 && (
              <span className="grw-lg-item">
                <i className="grw-lg-corr" />
                Preterm corrected age (&lt;24 mo)
              </span>
            )}
            <span className="grw-lg-item">
              <i className="grw-lg-band" />
              3rd–97th &amp; 15th–85th WHO/CDC bands (viewer-estimated reference)
            </span>
          </div>
          <p className="viz-scroll-hint">Scroll each chart horizontally to see the full age range.</p>
          <div className="grw-charts">
            {vm.curves.map((curve) => (
              <GrowthCurveSvg key={curve.idPrefix} curve={curve} />
            ))}
          </div>
          <p className="note">
            Reference curves combine WHO Child Growth Standards (0–24 mo) and CDC 2000 reference
            data (2–18 yr). Displayed percentile bands are viewer-estimated for visual orientation
            and are non-diagnostic.
          </p>
        </section>
      )}

      <section id="grw-visits">
        <h2>Well-Child Anthropometric Visits ({vm.visits.length})</h2>
        {vm.derivedBmiCount > 0 && (
          <div className="notice">
            <strong>Derived BMI Disclosure:</strong> {vm.derivedBmiCount} BMI observation
            {vm.derivedBmiCount === 1 ? "" : "s"} carry the{" "}
            <span className="pill pill-derived">codec-derived</span> provenance tag (
            <span className="mono">LOINC 39156-5</span>), deterministically computed from recorded
            height and weight for visits at age ≥ 24 months (linked via{" "}
            <span className="mono">derivedFrom</span>).
          </div>
        )}
        <div className="tablewrap clinical-compare grw-log">
          <table>
            <thead>
              <tr>
                <th>Date &amp; Age</th>
                <th>Height / Length</th>
                <th>Weight</th>
                {vm.hasBmiCol && <th>BMI</th>}
                {vm.hasHcCol && <th>Head Circ.</th>}
                {vm.hasBoneCol && <th>Bone Age</th>}
                {vm.hasNotesCol && <th>Note</th>}
              </tr>
            </thead>
            <tbody>
              {vm.visitsDescending.length > 0 ? (
                vm.visitsDescending.map((v) => (
                  <tr key={v.date}>
                    <th scope="row" className="mono">
                      {v.date}
                      {v.ageMonths != null && (
                        <div className="note">{fmtAgeMonths(v.ageMonths)}</div>
                      )}
                    </th>
                    <td data-label="Height / Length" className="mono">
                      {v.heightCm != null ? (
                        <>
                          {fmtNum(v.heightCm, 1)} cm
                          {v.heightPosture && (
                            <span className="grw-posture">
                              ({v.heightPosture === "recumbent" ? "lying" : "standing"})
                            </span>
                          )}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-label="Weight" className="mono">
                      {v.weightKg != null ? `${fmtNum(v.weightKg, 2)} kg` : "—"}
                    </td>
                    {vm.hasBmiCol && (
                      <td data-label="BMI" className="mono">
                        {v.bmi != null ? (
                          <>
                            {fmtNum(v.bmi, 1)} kg/m²
                            {v.bmiDerived && (
                              <>
                                {" "}
                                <span className="pill pill-derived">derived</span>
                              </>
                            )}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                    )}
                    {vm.hasHcCol && (
                      <td data-label="Head circ." className="clinical-extra mono" data-empty={v.headCircCm == null}>
                        {v.headCircCm != null ? `${fmtNum(v.headCircCm, 1)} cm` : "—"}
                      </td>
                    )}
                    {vm.hasBoneCol && (
                      <td data-label="Bone age" className="clinical-extra mono" data-empty={v.boneAgeMonths == null}>
                        {v.boneAgeMonths != null
                          ? `${fmtAgeMonths(v.boneAgeMonths)} (${v.boneAgeMonths} mo)`
                          : "—"}
                      </td>
                    )}
                    {vm.hasNotesCol && (
                      <td className="clinical-extra" data-label="Note" data-empty={!v.notes.length}>
                        {v.notes.length > 0 ? v.notes.join("; ") : "—"}
                      </td>
                    )}
                  </tr>
                ))
              ) : (
                <tr>
                  <th scope="row">Not recorded</th>
                  <td data-label="Height / Length" colSpan={2}>
                    No growth visits recorded in Bundle
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {vm.extraFindings.length > 0 && (
        <details>
          <summary>Additional recorded observations ({vm.extraFindings.length})</summary>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Observation</th>
                  <th>Value</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {vm.extraFindings.map((f, i) => (
                  <tr key={`${f.label}-${i}`}>
                    <th scope="row">{f.label}</th>
                    <td data-label="Value" className="mono">
                      {f.value}
                    </td>
                    <td data-label="Date" className="mono">
                      {f.date}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {vm.facts.length > 0 && (
        <section id="grw-provenance">
          <h2>Pediatric Care Context</h2>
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

export const growthChartCard: ReactCardPlugin = {
  id: "growth-chart",
  label: "Pediatric Growth Curve",
  definitionId: "growth-chart",
  handlesFlags: false,
  handlesDenyConsents: false,
  hasDayPanel: false,
  css: CSS,
  downloadName: () => "growth-chart.fhir.json",
  shareCaption: (ctx) => {
    const vm = extractGrowthChartViewModel(ctx.bundle);
    return {
      caption: `${vm.title} (${vm.visits.length} visit${vm.visits.length === 1 ? "" : "s"})`,
      filename: "growth-chart-qr.png",
    };
  },
  Component: GrowthChartCard,
};
