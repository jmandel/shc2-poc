/**
 * web/components/cards/EyeExamCard.tsx — Declarative React 19 Ophthalmology & Glaucoma Card.
 */
import { capFirst, fmtDate } from "../../core/viewer/fhir-helpers.ts";
import {
  extractEyeExamViewModel,
  fmtMonthYear,
  fmtNum,
  fmtSigned,
  fmtVaCompact,
  scoreEyeExam,
  shortMethod,
  type EyeExamViewModel,
  type EyeSide,
  type VaReading,
  type VisitRow,
} from "../../core/viewer/view-models/eye-exam.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import { ContactsTable, DispensingNotes, GlassesTable } from "./VisionRxCard.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

/* ---------- Declarative SVG Charts ---------- */

function buildSegmentedPath(
  pts: VisitRow[],
  getter: (v: VisitRow) => number | undefined,
  xOf: (i: number) => number,
  yOf: (val: number) => number,
): string {
  let d = "";
  let penDown = false;
  for (let i = 0; i < pts.length; i++) {
    const val = getter(pts[i]!);
    if (val == null) {
      penDown = false;
      continue;
    }
    d += `${penDown ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(val).toFixed(1)} `;
    penDown = true;
  }
  return d.trim();
}

function IopTrajectoryChart({ vm }: { vm: EyeExamViewModel }) {
  const pts = vm.visits.filter((v) => v.od.iop != null || v.os.iop != null);
  if (pts.length === 0) return null;

  const W = 700;
  const H = 285;
  const pad = { l: 50, r: 96, t: 22, b: 46 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const allVals: number[] = [];
  for (const v of pts) {
    if (v.od.iop != null) allVals.push(v.od.iop);
    if (v.os.iop != null) allVals.push(v.os.iop);
  }
  if (vm.targetIop.od != null) allVals.push(vm.targetIop.od);
  if (vm.targetIop.os != null) allVals.push(vm.targetIop.os);

  const rawMin = Math.min(...allVals, 10);
  const rawMax = Math.max(...allVals, 22);
  const yMin = Math.max(0, Math.floor((rawMin - 3) / 5) * 5);
  const yMax = Math.ceil((rawMax + 3) / 5) * 5;
  const ySpan = Math.max(10, yMax - yMin);

  const timestamps = pts.map((v) => Date.parse(`${v.date}T00:00:00Z`));
  const validTime =
    timestamps.every(Number.isFinite) &&
    pts.length > 1 &&
    timestamps[timestamps.length - 1]! > timestamps[0]!;
  const tMin = validTime ? timestamps[0]! : 0;
  const tMax = validTime ? timestamps[timestamps.length - 1]! : Math.max(1, pts.length - 1);

  const xOf = (i: number): number => {
    if (pts.length === 1) return pad.l + plotW / 2;
    const frac = validTime ? (timestamps[i]! - tMin) / (tMax - tMin) : i / (pts.length - 1);
    return pad.l + frac * plotW;
  };
  const yOf = (val: number): number => pad.t + plotH - ((val - yMin) / ySpan) * plotH;

  const yTicks: number[] = [];
  for (let tick = yMin; tick <= yMax; tick += 5) yTicks.push(tick);

  const normTop = yOf(Math.min(21, yMax));
  const normBot = yOf(yMin);

  const tOd = vm.targetIop.od;
  const tOs = vm.targetIop.os;
  const sameTarget = tOd != null && tOs != null && Math.abs(tOd - tOs) < 0.01;
  const odTargetY = tOd != null ? yOf(tOd) : null;
  const osTargetY = tOs != null ? yOf(tOs) : null;
  let odLblY = odTargetY ?? 0;
  let osLblY = osTargetY ?? 0;
  if (!sameTarget && odTargetY != null && osTargetY != null && Math.abs(odTargetY - osTargetY) < 13) {
    if (odTargetY <= osTargetY) {
      odLblY = odTargetY - 5;
      osLblY = osTargetY + 7;
    } else {
      osLblY = osTargetY - 5;
      odLblY = odTargetY + 7;
    }
  }

  const odPath = buildSegmentedPath(pts, (v) => v.od.iop, xOf, yOf);
  const osPath = buildSegmentedPath(pts, (v) => v.os.iop, xOf, yOf);

  const xStep = Math.max(1, Math.ceil(pts.length / 6));
  const xLabelIndices: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (i !== 0 && i !== pts.length - 1 && i % xStep !== 0) continue;
    if (i !== pts.length - 1 && pts.length > 2 && Math.abs(xOf(pts.length - 1) - xOf(i)) < 44) continue;
    xLabelIndices.push(i);
  }

  const last = pts[pts.length - 1]!;
  const aria = `Bilateral intraocular pressure trajectory across ${pts.length} exam${pts.length === 1 ? "" : "s"} (${pts[0]!.date} to ${last.date}). Latest IOP: OD ${last.od.iop != null ? fmtNum(last.od.iop, 1) : "not recorded"} mmHg, OS ${last.os.iop != null ? fmtNum(last.os.iop, 1) : "not recorded"} mmHg.`;

  return (
    <figure className="viz-card eye-chart">
      <figcaption className="viz-head">
        <strong>Intraocular Pressure (IOP) Trajectory — OD vs OS</strong>
        <span className="viz-legend" style={{ marginTop: 0 }}>
          <span className="eye-lg">
            <i className="eye-lg-od" />
            OD (Right · solid ●)
          </span>
          <span className="eye-lg">
            <i className="eye-lg-os" />
            OS (Left · dashed ◆)
          </span>
          <span className="eye-lg">
            <i className="eye-lg-over" />
            Hollow marker = above target / &gt;21 mmHg
          </span>
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
        <rect x={0} y={0} width={W} height={H} fill="#FFFFFF" />

        {21 > yMin && (
          <>
            <rect
              x={pad.l}
              y={Number(normTop.toFixed(1))}
              width={plotW}
              height={Number(Math.max(0, normBot - normTop).toFixed(1))}
              fill="#EFF6FF"
              opacity={0.55}
            />
            <line
              x1={pad.l}
              y1={Number(normTop.toFixed(1))}
              x2={W - pad.r}
              y2={Number(normTop.toFixed(1))}
              stroke="#94A3B8"
              strokeWidth={1}
              strokeDasharray="2 3"
            />
            <text
              x={W - pad.r + 6}
              y={Number((normTop + 3.5).toFixed(1))}
              fontSize={10}
              fill="#5B6675"
              fontFamily="var(--font-sans)"
            >
              Normal ≤21
            </text>
          </>
        )}

        {yTicks.map((tick) => {
          const y = Number(yOf(tick).toFixed(1));
          return (
            <g key={tick}>
              <line x1={pad.l} y1={y} x2={W - pad.r} y2={y} stroke="#E4E7EB" strokeWidth={1} />
              <text
                x={pad.l - 8}
                y={Number((yOf(tick) + 4).toFixed(1))}
                textAnchor="end"
                fontSize={11}
                fill="#4B5563"
                fontFamily="var(--font-mono)"
              >
                {tick}
              </text>
            </g>
          );
        })}

        <line x1={pad.l} y1={pad.t} x2={pad.l} y2={pad.t + plotH} stroke="#94A3B8" strokeWidth={1.2} />
        <line
          x1={pad.l}
          y1={pad.t + plotH}
          x2={W - pad.r}
          y2={pad.t + plotH}
          stroke="#94A3B8"
          strokeWidth={1.2}
        />
        <text
          x={14}
          y={Number((pad.t + plotH / 2).toFixed(1))}
          textAnchor="middle"
          fontSize={11}
          fontWeight={600}
          fill="#4B5563"
          transform={`rotate(-90 14 ${(pad.t + plotH / 2).toFixed(1)})`}
          fontFamily="var(--font-sans)"
        >
          IOP (mmHg)
        </text>

        {sameTarget && tOd != null && odTargetY != null ? (
          <>
            <line
              x1={pad.l}
              y1={Number(odTargetY.toFixed(1))}
              x2={W - pad.r}
              y2={Number(odTargetY.toFixed(1))}
              stroke="#094D80"
              strokeWidth={1.6}
              strokeDasharray="6 4"
            />
            <text
              x={W - pad.r + 6}
              y={Number((odTargetY + 3.5).toFixed(1))}
              fontSize={10.5}
              fontWeight={700}
              fill="#094D80"
              fontFamily="var(--font-sans)"
            >
              Target ≤{fmtNum(tOd, 0)}
            </text>
          </>
        ) : (
          <>
            {tOd != null && odTargetY != null && (
              <>
                <line
                  x1={pad.l}
                  y1={Number(odTargetY.toFixed(1))}
                  x2={W - pad.r}
                  y2={Number(odTargetY.toFixed(1))}
                  stroke="#0E6FB8"
                  strokeWidth={1.6}
                  strokeDasharray="6 3"
                />
                <text
                  x={W - pad.r + 6}
                  y={Number((odLblY + 3.5).toFixed(1))}
                  fontSize={10.5}
                  fontWeight={700}
                  fill="#0E6FB8"
                  fontFamily="var(--font-sans)"
                >
                  Target OD ≤{fmtNum(tOd, 0)}
                </text>
              </>
            )}
            {tOs != null && osTargetY != null && (
              <>
                <line
                  x1={pad.l}
                  y1={Number(osTargetY.toFixed(1))}
                  x2={W - pad.r}
                  y2={Number(osTargetY.toFixed(1))}
                  stroke="#B45309"
                  strokeWidth={1.6}
                  strokeDasharray="2 3"
                />
                <text
                  x={W - pad.r + 6}
                  y={Number((osLblY + 3.5).toFixed(1))}
                  fontSize={10.5}
                  fontWeight={700}
                  fill="#B45309"
                  fontFamily="var(--font-sans)"
                >
                  Target OS ≤{fmtNum(tOs, 0)}
                </text>
              </>
            )}
          </>
        )}

        {odPath && (
          <path
            d={odPath}
            fill="none"
            stroke="#0E6FB8"
            strokeWidth={2.3}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {osPath && (
          <path
            d={osPath}
            fill="none"
            stroke="#B45309"
            strokeWidth={2.2}
            strokeDasharray="6 3"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}

        {pts.map((v, i) => {
          const x = xOf(i);
          const isEdge = i === 0 || i === pts.length - 1;
          const odOver = v.od.iop != null ? (tOd != null ? v.od.iop > tOd : v.od.iop > 21) : false;
          const osOver = v.os.iop != null ? (tOs != null ? v.os.iop > tOs : v.os.iop > 21) : false;
          const osR = osOver ? 5.5 : 4.6;
          return (
            <g key={v.key}>
              {v.od.iop != null && (
                <>
                  <circle
                    cx={Number(x.toFixed(1))}
                    cy={Number(yOf(v.od.iop).toFixed(1))}
                    r={odOver ? 5.2 : 4.2}
                    fill={odOver ? "#FFFFFF" : "#0E6FB8"}
                    stroke="#0E6FB8"
                    strokeWidth={odOver ? 2.4 : 1.5}
                  >
                    <title>{`OD ${v.date}: ${fmtNum(v.od.iop, 1)} mmHg`}</title>
                  </circle>
                  {isEdge && (
                    <text
                      x={Number(x.toFixed(1))}
                      y={Number(
                        (
                          yOf(v.od.iop) +
                          (v.os.iop != null && Math.abs(v.od.iop - v.os.iop) < 2.2 && v.od.iop >= v.os.iop
                            ? -10
                            : -9)
                        ).toFixed(1),
                      )}
                      textAnchor="middle"
                      fontSize={10.5}
                      fontWeight={700}
                      fill="#094D80"
                      fontFamily="var(--font-mono)"
                    >
                      {fmtNum(v.od.iop, 1)}
                    </text>
                  )}
                </>
              )}
              {v.os.iop != null && (
                <>
                  <polygon
                    points={`${x.toFixed(1)},${(yOf(v.os.iop) - osR).toFixed(1)} ${(x + osR).toFixed(1)},${yOf(v.os.iop).toFixed(1)} ${x.toFixed(1)},${(yOf(v.os.iop) + osR).toFixed(1)} ${(x - osR).toFixed(1)},${yOf(v.os.iop).toFixed(1)}`}
                    fill={osOver ? "#FFFFFF" : "#B45309"}
                    stroke="#B45309"
                    strokeWidth={osOver ? 2.2 : 1.5}
                  >
                    <title>{`OS ${v.date}: ${fmtNum(v.os.iop, 1)} mmHg`}</title>
                  </polygon>
                  {isEdge && (
                    <text
                      x={Number(x.toFixed(1))}
                      y={Number(
                        (
                          yOf(v.os.iop) +
                          (v.od.iop != null && Math.abs(v.od.iop - v.os.iop) < 2.2 && v.os.iop <= v.od.iop
                            ? 16
                            : 15)
                        ).toFixed(1),
                      )}
                      textAnchor="middle"
                      fontSize={10.5}
                      fontWeight={700}
                      fill="#92400E"
                      fontFamily="var(--font-mono)"
                    >
                      {fmtNum(v.os.iop, 1)}
                    </text>
                  )}
                </>
              )}
            </g>
          );
        })}

        {xLabelIndices.map((i) => {
          const x = Number(xOf(i).toFixed(1));
          return (
            <g key={`xl-${i}`}>
              <line x1={x} y1={pad.t + plotH} x2={x} y2={pad.t + plotH + 5} stroke="#CBD2D9" strokeWidth={1} />
              <text
                x={x}
                y={pad.t + plotH + 19}
                textAnchor="middle"
                fontSize={10.5}
                fill="#4B5563"
                fontFamily="var(--font-sans)"
              >
                {fmtMonthYear(pts[i]!.date)}
              </text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

function MiniTrendPanel({
  title,
  unit,
  pts,
  getOd,
  getOs,
  yMinFloor,
  yMaxCeil,
  refLine,
}: {
  title: string;
  unit: string;
  pts: VisitRow[];
  getOd: (v: VisitRow) => number | undefined;
  getOs: (v: VisitRow) => number | undefined;
  yMinFloor: number;
  yMaxCeil: number;
  refLine?: { val: number; label: string };
}) {
  const W = 340;
  const H = 190;
  const pad = { l: 46, r: 20, t: 26, b: 36 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;

  const vals: number[] = [];
  for (const v of pts) {
    const a = getOd(v);
    const b = getOs(v);
    if (a != null) vals.push(a);
    if (b != null) vals.push(b);
  }
  if (refLine) vals.push(refLine.val);
  const minV = Math.min(yMinFloor, Math.floor(Math.min(...vals) - 2));
  const maxV = Math.max(yMaxCeil, Math.ceil(Math.max(...vals) + 2));
  const span = Math.max(4, maxV - minV);

  const xOf = (i: number) => pad.l + (pts.length === 1 ? pw / 2 : (i / (pts.length - 1)) * pw);
  const yOf = (val: number) => pad.t + ph - ((val - minV) / span) * ph;

  const gridSteps = [0, 1, 2, 3, 4].map((s) => minV + (span * s) / 4);
  const odPath = buildSegmentedPath(pts, getOd, xOf, yOf);
  const osPath = buildSegmentedPath(pts, getOs, xOf, yOf);

  const firstLbl = fmtMonthYear(pts[0]!.date);
  const lastLbl = fmtMonthYear(pts[pts.length - 1]!.date);
  const aria = `${title} (${unit}) trend across ${pts.length} visits from ${firstLbl} to ${lastLbl}.`;

  return (
    <div className="viz-card eye-mini-card">
      <div className="viz-head eye-mini-head">
        <strong>{title}</strong>
        <span className="mono">{unit}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
        <rect x={0} y={0} width={W} height={H} fill="#FFFFFF" />
        {gridSteps.map((tv, idx) => {
          const y = Number(yOf(tv).toFixed(1));
          return (
            <g key={idx}>
              <line x1={pad.l} y1={y} x2={W - pad.r} y2={y} stroke="#EEF1F4" strokeWidth={1} />
              <text
                x={pad.l - 6}
                y={Number((yOf(tv) + 3.5).toFixed(1))}
                textAnchor="end"
                fontSize={10}
                fill="#5B6675"
                fontFamily="var(--font-mono)"
              >
                {tv.toFixed(0)}
              </text>
            </g>
          );
        })}

        {refLine && (
          <>
            <line
              x1={pad.l}
              y1={Number(yOf(refLine.val).toFixed(1))}
              x2={W - pad.r}
              y2={Number(yOf(refLine.val).toFixed(1))}
              stroke="#94A3B8"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
            <text
              x={W - pad.r - 2}
              y={Number((yOf(refLine.val) - 4).toFixed(1))}
              textAnchor="end"
              fontSize={9.5}
              fill="#5B6675"
            >
              {refLine.label}
            </text>
          </>
        )}

        {odPath && <path d={odPath} fill="none" stroke="#0E6FB8" strokeWidth={2} />}
        {osPath && <path d={osPath} fill="none" stroke="#B45309" strokeWidth={2} strokeDasharray="5 3" />}

        {pts.map((v, i) => {
          const a = getOd(v);
          const b = getOs(v);
          const x = xOf(i);
          return (
            <g key={v.key}>
              {a != null && (
                <circle cx={Number(x.toFixed(1))} cy={Number(yOf(a).toFixed(1))} r={3.5} fill="#0E6FB8" />
              )}
              {b != null && (
                <polygon
                  points={`${x.toFixed(1)},${(yOf(b) - 4).toFixed(1)} ${(x + 4).toFixed(1)},${yOf(b).toFixed(1)} ${x.toFixed(1)},${(yOf(b) + 4).toFixed(1)} ${(x - 4).toFixed(1)},${yOf(b).toFixed(1)}`}
                  fill="#B45309"
                />
              )}
            </g>
          );
        })}

        <text x={pad.l} y={H - 10} fontSize={10} fill="#4B5563">
          {firstLbl}
        </text>
        <text x={W - pad.r} y={H - 10} textAnchor="end" fontSize={10} fill="#4B5563">
          {lastLbl}
        </text>
      </svg>
    </div>
  );
}

function StructureFunctionCharts({ vm }: { vm: EyeExamViewModel }) {
  const rnflPts = vm.visits.filter((v) => v.od.rnfl != null || v.os.rnfl != null);
  const vfPts = vm.visits.filter((v) => v.od.vfMd != null || v.os.vfMd != null);
  if (rnflPts.length < 2 && vfPts.length < 2) return null;

  return (
    <div className="eye-mini-grid">
      {rnflPts.length >= 2 && (
        <MiniTrendPanel
          title="OCT RNFL Average Thickness"
          unit="µm"
          pts={rnflPts}
          getOd={(v) => v.od.rnfl}
          getOs={(v) => v.os.rnfl}
          yMinFloor={55}
          yMaxCeil={105}
          refLine={{ val: 80, label: "Borderline ~80 µm" }}
        />
      )}
      {vfPts.length >= 2 && (
        <MiniTrendPanel
          title="Visual Field Mean Deviation (MD)"
          unit="dB"
          pts={vfPts}
          getOd={(v) => v.od.vfMd}
          getOs={(v) => v.os.vfMd}
          yMinFloor={-12}
          yMaxCeil={0}
          refLine={{ val: -2, label: "Normal ≥ −2 dB" }}
        />
      )}
    </div>
  );
}

/* ---------- Cell Subcomponents ---------- */

function VaCell({ va }: { va?: VaReading }) {
  if (!va) return <span className="eye-muted">—</span>;
  const lm = `${fmtSigned(va.logMar, 2)} LogMAR`;
  if (va.snellen) {
    return (
      <>
        <strong>{va.snellen}</strong> <span className="eye-sub mono">({lm})</span>
      </>
    );
  }
  return <span className="mono">{lm}</span>;
}

function IopSideRow({
  side,
  val,
  method,
  target,
}: {
  side: EyeSide;
  val?: number;
  method?: string;
  target: number | null;
}) {
  if (val == null) {
    return (
      <div>
        <span className="eye-eye-lbl">{side}</span>
        <span className="eye-muted">—</span>
      </div>
    );
  }
  const over = target != null ? val > target : val >= 22;
  return (
    <div>
      <span className="eye-eye-lbl">{side}</span>
      <span className={over ? "eye-over" : ""}>{fmtNum(val, 1)}</span>
      {over && (
        <>
          {" "}
          <span aria-label="above target">▲</span>
        </>
      )}
      {method && (
        <>
          {" "}
          <span className="eye-sub">{shortMethod(method)}</span>
        </>
      )}
    </div>
  );
}

function VfSideRow({ side, md, psd }: { side: EyeSide; md?: number; psd?: number }) {
  if (md == null && psd == null) {
    return (
      <div>
        <span className="eye-eye-lbl">{side}</span>
        <span className="eye-muted">—</span>
      </div>
    );
  }
  const parts: string[] = [];
  if (md != null) parts.push(`MD ${fmtSigned(md, 1)}`);
  if (psd != null) parts.push(`PSD ${fmtNum(psd, 1)}`);
  return (
    <div>
      <span className="eye-eye-lbl">{side}</span>
      <span className="mono">{parts.join(" / ")}</span>
    </div>
  );
}

/* ---------- Scoped Styles (.eye-*) ---------- */

const CSS = `
@media (min-width:22rem) and (max-width:40rem) {
  :is(#eye-visits,#vision-prescriptions) .tablewrap.stacks tbody tr { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:12px; }
  :is(#eye-visits,#vision-prescriptions) .tablewrap.stacks tbody th, :is(#eye-visits,#vision-prescriptions) .tablewrap.stacks td[data-label*="Note"] { grid-column:1 / -1; }
  :is(#eye-visits,#vision-prescriptions) .tablewrap.stacks tbody td { min-width:0; overflow-wrap:anywhere; white-space:normal; }
}
#app .rec > section.eye-pairs { padding:0; border: 1px solid var(--border); border-radius:6px; background:white; margin:10px 0; overflow:hidden; }
.eye-pairs table { width:100%; table-layout: fixed; }
.eye-pairs th, .eye-pairs td { padding:7px 10px; vertical-align:top; text-align:left; overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
.eye-pairs thead th { background:#ebf5f5; color:#134651; }
.eye-pairs tbody th { font-size:var(--fs-sm); }
.eye-pairs td strong { font-size:var(--fs-md); color:var(--fg-1); line-height:1.2; }
.eye-pairs small { display:block; color:var(--fg-2); font-size:var(--fs-xs); }
.eye-pairs tr + tr > * { border-top:1px solid var(--border); }
@media(max-width:30rem) { .eye-pairs th, .eye-pairs td { padding:7px; font-size:var(--fs-xs); } }
.eye-banner { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: 8px; margin: 8px 0; }
.eye-card { padding: 8px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); min-width: 0; overflow-wrap: anywhere; }
.eye-card-dx { border-left: 4px solid var(--brand); }
.eye-card-dx.eye-refuted { border-left-color: #2A7B4F; background: #F7FCF9; }
.eye-card-dx.eye-suspect { border-left-color: #B47B00; background: #FFFBF0; }
.eye-card-k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); margin-bottom: 4px; }
.eye-card-v { font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); line-height: 1.25; }
.eye-card-sub { font-size: var(--fs-xs); color: var(--fg-2); margin-top: 4px; line-height: 1.45; }
.eye-cct-row { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); margin-top: 4px; font-size: var(--fs-sm); }
.eye-chart svg, .eye-mini-card svg { display: block; width: 100%; height: auto; }
.eye-lg { display: inline-flex; align-items: center; gap: 5px; }
.eye-lg-od { display: inline-block; width: 12px; height: 3px; background: #0E6FB8; border-radius: 2px; }
.eye-lg-os { display: inline-block; width: 12px; height: 0; border-top: 2.5px dashed #B45309; }
.eye-lg-over { display: inline-block; width: 9px; height: 9px; border-radius: 50%; border: 2px solid #0E6FB8; background: #FFFFFF; }
.eye-mini-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0 var(--space-4); }
.eye-mini-card { margin: 0; min-width: 0; }
.eye-mini-head { font-size: var(--fs-xs); color: var(--fg-2); }
.eye-mini-head strong { color: var(--fg-1); font-size: var(--fs-sm); }
.eye-muted { color: var(--fg-3); }
.eye-sub { font-size: var(--fs-xs); color: var(--fg-2); }
.eye-over { color: #8A1710; font-weight: 700; }
.eye-bilat { display: flex; flex-direction: column; gap: 2px; font-variant-numeric: tabular-nums; }
.eye-eye-lbl { display: inline-block; min-width: 1.7rem; font-size: var(--fs-xs); font-weight: 700; color: var(--fg-3); }
.eye-rx-list { display: flex; flex-direction: column; gap: var(--space-3); margin: var(--space-3) 0; }
.eye-rx-card { padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-left: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); }
.eye-rx-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.eye-rx-head strong { font-size: var(--fs-md); color: var(--fg-1); }
.eye-rx-meta { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); margin-bottom: var(--space-3); font-size: var(--fs-xs); color: var(--fg-2); }
.eye-rx-meta strong { color: var(--fg-1); }
.eye-rx-pd-note { font-size: var(--fs-sm); color: var(--fg-2); margin-top: var(--space-2); }
`;

/* ---------- Main Card Component ---------- */

function EyeExamCardView({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = extractEyeExamViewModel(ctx.bundle);

  const hasBanner = Boolean(
    vm.diagnosis || vm.pachymetry.od != null || vm.pachymetry.os != null || vm.dropRegimens.length > 0,
  );
  const hasFacts = Boolean(
    vm.practitioner.name ||
      vm.organization.name ||
      vm.clinicPhone ||
      vm.tonometryMethods.length > 0 ||
      vm.hasDerivedSnellen,
  );

  const jumpItems: { id: string; label: string }[] = [];
  if (vm.visits.length) jumpItems.push({ id: "summary", label: "Latest measurements" });
  if (vm.visionPrescriptions.length > 0) {
    jumpItems.push({ id: "vision-prescriptions", label: "Prescriptions" });
  }
  jumpItems.push({ id: "eye-visits", label: `Exams (${vm.visits.length})` });
  if (hasFacts) jumpItems.push({ id: "eye-provenance", label: "Clinic & source" });

  const descVisits = [...vm.visits].reverse();
  // Measurements for each eye can come from different visits. Preserve their individual dates.
  const metrics = [
    { label: "IOP", detail: vm.iopDeltaStr, read: (eye: VisitRow["od"]) =>
      eye.iop == null ? null : fmtNum(eye.iop, 1) + " mmHg" },
    { kind: "acuity", label: "Visual acuity", detail: vm.hasDerivedSnellen ? "Snellen derived from LogMAR" : "",
      read: (eye: VisitRow["od"]) => eye.vaBc || eye.vaUc ? fmtVaCompact(eye.vaBc ?? eye.vaUc) : null },
    { label: "Cup-to-disc ratio", detail: vm.cdSub,
      read: (eye: VisitRow["od"]) => eye.cd == null ? null : String(eye.cd) },
  ];

  return (
    <>
      <RecordHeader
        tags={["Eye Exam & Glaucoma Log", ...vm.tags.slice(vm.diagnosis ? 2 : 1)]}
        title={vm.patient.name || "Ophthalmology"}
        subtitle={
          <div className="rec-ident">
            {vm.patient.birthDate && (
              <span>
                <strong>DOB:</strong> <span className="mono">{vm.patient.birthDate}</span>
                {vm.patient.age != null ? ` (${vm.patient.age} yr)` : ""}
              </span>
            )}
            {vm.patient.gender && (
              <span>
                <strong>Gender:</strong> {vm.patient.gender}
              </span>
            )}
            <span>
              <strong>Exams:</strong> {vm.spanText}
            </span>
            {vm.practitioner.name && (
              <span>
                <strong>Clinician:</strong> {vm.practitioner.name}
              </span>
            )}
            {vm.organization.name && (
              <span>
                <strong>Clinic:</strong> {vm.organization.name}
              </span>
            )}
          </div>
        }
        meta={ctx.label}
        recActions={recActions}
      />

      {afterHeader}
      <JumpNav items={jumpItems} />

      {vm.alerts.length > 0 ? (
        <div className="callout-banner callout-danger" role="alert">
          <strong style={{ display: "block", marginBottom: "2px" }}>
            ⚠ {vm.urgentIop ? "URGENT: SEVERELY ELEVATED IOP (≥30 mmHg)" : "IOP ABOVE TARGET / ELEVATED"}
          </strong>
          <span>{vm.alerts.join(" · ")}. Review drop adherence and optic nerve status.</span>
        </div>
      ) : vm.allAtTarget ? (
        <div className="callout-banner callout-ok" role="status">
          <strong>✓ Latest IOP at target</strong> ({vm.atTargetParts.join(" · ")})
        </div>
      ) : null}

      {hasBanner && (
        <div className="eye-banner">
          {vm.diagnosis && (
            <div
              className={`eye-card eye-card-dx${
                vm.diagnosis.isRefuted
                  ? " eye-refuted"
                  : vm.diagnosis.isSuspect
                    ? " eye-suspect"
                    : ""
              }`}
            >
              <span className="eye-card-k">Glaucoma Diagnosis</span>
              <div className="eye-card-v">{vm.diagnosis.display}</div>
              <div className="eye-card-sub">
                {vm.diagnosis.isRefuted
                  ? "Refuted (explicitly absent)"
                  : vm.diagnosis.verificationStatus
                    ? `${vm.diagnosis.clinicalStatus ? `${vm.diagnosis.clinicalStatus} · ` : ""}${vm.diagnosis.verificationStatus}`
                    : "Recorded"}
                {vm.diagnosis.code && (
                  <>
                    {" "}
                    · <span className="mono">SNOMED {vm.diagnosis.code}</span>
                  </>
                )}
              </div>
            </div>
          )}

          {(vm.pachymetry.od != null || vm.pachymetry.os != null) && (
            <div className="eye-card">
              <span className="eye-card-k">Pachymetry (Central Corneal Thickness)</span>
              <div className="eye-cct-row">
                <span>
                  <strong>OD:</strong>{" "}
                  <span className="mono">
                    {vm.pachymetry.od != null ? `${fmtNum(vm.pachymetry.od, 0)} µm` : "Not recorded"}
                  </span>{" "}
                  <span className={vm.pachymetry.odClass.pillClass}>{vm.pachymetry.odClass.label}</span>
                </span>
                <span>
                  <strong>OS:</strong>{" "}
                  <span className="mono">
                    {vm.pachymetry.os != null ? `${fmtNum(vm.pachymetry.os, 0)} µm` : "Not recorded"}
                  </span>{" "}
                  <span className={vm.pachymetry.osClass.pillClass}>{vm.pachymetry.osClass.label}</span>
                </span>
              </div>
              {vm.pachymetry.thinCorneaWarning && (
                <div className="eye-card-sub">
                  ⚠ Thin cornea (&lt;520 µm): Goldmann IOP may underestimate true intraocular pressure.
                </div>
              )}
            </div>
          )}

          {vm.dropRegimens.length > 0 && (
            <div className="eye-card">
              <span className="eye-card-k">Ophthalmic Drop Regimen</span>
              <div className="eye-card-v" style={{ fontSize: "var(--fs-sm)", fontWeight: 600 }}>
                {vm.dropRegimens.join("; ")}
              </div>
              <div className="eye-card-sub">Route: Ophthalmic · Active medication statement</div>
            </div>
          )}
        </div>
      )}

      {vm.visits.length > 0 && (
        <section className="eye-pairs" id="summary" aria-label="Latest measurements by eye">
          <table aria-label="Latest measurements by eye and date">
            <thead>
              <tr>
                <th scope="col">Latest value</th>
                <th scope="col">OD · Right</th>
                <th scope="col">OS · Left</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map(({kind, label, detail, read}) => (
                <tr key={label}>
                  <th scope="row">{label}{detail && <small>{detail}</small>}</th>
                  {(["od", "os"] as const).map((side) => {
                    const visit = descVisits.find((v) => read(v[side]) != null);
                    if (!visit) return <td key={side}>Not recorded</td>;
                    const eye = visit[side];
                    return (
                      <td key={side}>
                        <strong>{read(eye)}</strong>
                        {kind === "acuity" && <small>{eye.vaBc ? "Best corrected" : "Uncorrected"}</small>}
                        <small>{fmtDate(visit.date)}{visit.time ? ` · ${visit.time}` : ""}</small>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <QrCardKpiTile
        cardBytes={ctx.cardBytes}
        bundleBytes={ctx.bundleBytes}
        qrVersion={ctx.qrVersion}
        linkedKpi={ctx.linkedKpi}
      />

      <IopTrajectoryChart vm={vm} />
      <StructureFunctionCharts vm={vm} />

      {vm.visionPrescriptions.length > 0 && (
        <section id="vision-prescriptions">
          <h2>Active Vision Prescriptions</h2>
          <div className="eye-rx-list">
            {vm.visionPrescriptions.map((rx, idx) => {
              const productTitle =
                rx.glasses.length && rx.contacts.length
                  ? "Eyeglasses & Contact Lenses"
                  : rx.contacts.length
                    ? "Contact Lenses"
                    : "Eyeglasses";
              const hasMeta = Boolean(
                rx.dateWritten || rx.expires || rx.prescriberName || (vm.pdInline && rx.glasses.length > 0),
              );
              return (
                <div key={idx} className="eye-rx-card">
                  <div className="eye-rx-head">
                    <strong>{productTitle}</strong>
                    <span className="pill pill-ok">{capFirst(rx.status)}</span>
                  </div>
                  {hasMeta && (
                    <div className="eye-rx-meta">
                      {rx.dateWritten && (
                        <span>
                          <strong>Written:</strong> {fmtDate(rx.dateWritten)}
                        </span>
                      )}
                      {rx.expires && (
                        <span>
                          <strong>Expires:</strong> {fmtDate(rx.expires)}
                        </span>
                      )}
                      {rx.prescriberName && (
                        <span>
                          <strong>Prescriber:</strong> {rx.prescriberName}
                          {rx.prescriberNpi && (
                            <>
                              {" "}
                              <span className="mono">(NPI {rx.prescriberNpi})</span>
                            </>
                          )}
                        </span>
                      )}
                      {vm.pdInline && rx.glasses.length > 0 && (
                        <span>
                          <strong>PD:</strong> <span className="mono">{vm.pdInline}</span>
                        </span>
                      )}
                    </div>
                  )}
                  {rx.glasses.length > 0 && <GlassesTable specs={rx.glasses} />}
                  {rx.contacts.length > 0 && <ContactsTable specs={rx.contacts} />}
                  <DispensingNotes glasses={rx.glasses} contacts={rx.contacts} variant="inline" />
                </div>
              );
            })}
          </div>
          {vm.pdInline && !vm.visionPrescriptions.some((rx) => rx.glasses.length > 0) && (
            <p className="eye-rx-pd-note">
              <strong>Pupillary Distance (LOINC 8639-7):</strong>{" "}
              <span className="mono">{vm.pdInline}</span>
            </p>
          )}
        </section>
      )}

      <section id="eye-visits">
        <h2>Longitudinal Eye Exams ({vm.visits.length})</h2>
        <div className="tablewrap stacks">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>IOP (mmHg)</th>
                <th>Best-Corrected VA</th>
                {vm.hasUcVa && <th>Uncorrected VA</th>}
                {vm.hasCd && <th>C/D Ratio</th>}
                {vm.hasVf && <th>VF MD / PSD (dB)</th>}
                {vm.hasRnfl && <th>OCT RNFL (µm)</th>}
                {vm.hasNotes && <th>Clinical Note</th>}
              </tr>
            </thead>
            <tbody>
              {descVisits.length > 0 ? (
                descVisits.map((v) => (
                  <tr key={v.key}>
                    <th scope="row" className="mono">
                      {v.date}
                      {v.time && <div className="eye-sub">{v.time}</div>}
                    </th>
                    <td data-label="IOP (mmHg)">
                      <div className="eye-bilat">
                        <IopSideRow
                          side="OD"
                          val={v.od.iop}
                          method={v.od.iopMethod}
                          target={vm.targetIop.od}
                        />
                        <IopSideRow
                          side="OS"
                          val={v.os.iop}
                          method={v.os.iopMethod}
                          target={vm.targetIop.os}
                        />
                      </div>
                    </td>
                    <td data-label="Best-Corrected VA">
                      <div className="eye-bilat">
                        <div>
                          <span className="eye-eye-lbl">OD</span>
                          <VaCell va={v.od.vaBc} />
                        </div>
                        <div>
                          <span className="eye-eye-lbl">OS</span>
                          <VaCell va={v.os.vaBc} />
                        </div>
                      </div>
                    </td>
                    {vm.hasUcVa && (
                      <td data-label="Uncorrected VA">
                        <div className="eye-bilat">
                          <div>
                            <span className="eye-eye-lbl">OD</span>
                            <VaCell va={v.od.vaUc} />
                          </div>
                          <div>
                            <span className="eye-eye-lbl">OS</span>
                            <VaCell va={v.os.vaUc} />
                          </div>
                        </div>
                      </td>
                    )}
                    {vm.hasCd && (
                      <td data-label="C/D Ratio">
                        <div className="eye-bilat">
                          <div>
                            <span className="eye-eye-lbl">OD</span>
                            <span className="mono">{v.od.cd != null ? fmtNum(v.od.cd, 1) : "—"}</span>
                          </div>
                          <div>
                            <span className="eye-eye-lbl">OS</span>
                            <span className="mono">{v.os.cd != null ? fmtNum(v.os.cd, 1) : "—"}</span>
                          </div>
                        </div>
                      </td>
                    )}
                    {vm.hasVf && (
                      <td data-label="VF MD / PSD (dB)">
                        <div className="eye-bilat">
                          <VfSideRow side="OD" md={v.od.vfMd} psd={v.od.vfPsd} />
                          <VfSideRow side="OS" md={v.os.vfMd} psd={v.os.vfPsd} />
                        </div>
                      </td>
                    )}
                    {vm.hasRnfl && (
                      <td data-label="OCT RNFL (µm)">
                        <div className="eye-bilat">
                          <div>
                            <span className="eye-eye-lbl">OD</span>
                            <span className="mono">
                              {v.od.rnfl != null ? `${fmtNum(v.od.rnfl, 0)} µm` : "—"}
                            </span>
                          </div>
                          <div>
                            <span className="eye-eye-lbl">OS</span>
                            <span className="mono">
                              {v.os.rnfl != null ? `${fmtNum(v.os.rnfl, 0)} µm` : "—"}
                            </span>
                          </div>
                        </div>
                      </td>
                    )}
                    {vm.hasNotes && (
                      <td data-label="Clinical Note">
                        {v.notes.length ? v.notes.join("; ") : <span className="eye-muted">—</span>}
                      </td>
                    )}
                  </tr>
                ))
              ) : (
                <tr>
                  <th scope="row">Not recorded</th>
                  <td data-label="IOP (mmHg)" colSpan={3}>
                    No eye exam visits recorded in Bundle
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {vm.extraFindings.length > 0 && (
        <details>
          <summary>Additional recorded findings ({vm.extraFindings.length})</summary>
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Observation</th>
                  <th>Side</th>
                  <th>Value</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {vm.extraFindings.map((f, idx) => (
                  <tr key={idx}>
                    <th scope="row">{f.label}</th>
                    <td data-label="Side">{f.side}</td>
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

      {hasFacts && (
        <section id="eye-provenance">
          <h2>Clinic &amp; Provenance</h2>
          <dl className="facts">
            {vm.practitioner.name && (
              <div>
                <dt>Ophthalmologist / Optometrist</dt>
                <dd>
                  {vm.practitioner.name}
                  {vm.practitioner.npi && (
                    <>
                      {" "}
                      · <span className="mono">NPI {vm.practitioner.npi}</span>
                    </>
                  )}
                </dd>
              </div>
            )}
            {vm.organization.name && (
              <div>
                <dt>Eye Clinic</dt>
                <dd>{vm.organization.name}</dd>
              </div>
            )}
            {vm.clinicPhone && (
              <div>
                <dt>Clinic Phone</dt>
                <dd>
                  {vm.clinicTelHref ? (
                    <a href={vm.clinicTelHref}>{vm.clinicPhone}</a>
                  ) : (
                    vm.clinicPhone
                  )}
                </dd>
              </div>
            )}
            {vm.tonometryMethods.length > 0 && (
              <div>
                <dt>Tonometry Method(s)</dt>
                <dd>{vm.tonometryMethods.join(", ")}</dd>
              </div>
            )}
            {vm.hasDerivedSnellen && (
              <div>
                <dt>Visual Acuity Derivation</dt>
                <dd>
                  <span className="pill pill-derived">Snellen equivalent (derived)</span> Computed
                  deterministically from exact recorded LogMAR hundredths.
                </dd>
              </div>
            )}
          </dl>
        </section>
      )}
    </>
  );
}

export const eyeExamCard: ReactCardPlugin = {
  id: "eye-exam",
  label: "Ophthalmology & Glaucoma",
  canRender: scoreEyeExam,
  hasDayPanel: false,
  css: CSS,
  downloadName: () => "eye-exam.fhir.json",
  shareCaption: (ctx) => {
    const vm = extractEyeExamViewModel(ctx.bundle);
    return {
      caption: `${vm.title} (${vm.visits.length} exam${vm.visits.length === 1 ? "" : "s"})`,
      filename: "eye-exam-qr.png",
    };
  },
  Component: EyeExamCardView,
};
