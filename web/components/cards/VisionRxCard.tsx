/**
 * web/components/cards/VisionRxCard.tsx — Declarative React 19 Vision Prescription Card.
 *
 * Also exports shared optical prescription table and dispensing notes components
 * (`GlassesTable`, `ContactsTable`, `DispensingNotes`) reused by `EyeExamCard.tsx`.
 */
import { capFirst, fmtDate } from "../../core/viewer/fhir-helpers.ts";
import {
  collectDispensingNotes,
  eyeLabel,
  fmtAdd,
  fmtAxis,
  fmtBaseAbbr,
  fmtDiopter,
  fmtDuration,
  fmtMm,
  fmtPrismList,
  prismDirectionArrow,
  type ParsedLensSpec,
} from "../../core/viewer/view-models/vision-rx-shared.ts";
import { extractVisionRxViewModel, scoreVisionRx } from "../../core/viewer/view-models/vision-rx.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

/* ---------- Shared Optical Table & Notes Components ---------- */

export function GlassesTable({
  specs,
  verbosePrism = false,
}: {
  specs: ParsedLensSpec[];
  verbosePrism?: boolean;
}) {
  const hasAdd = specs.some((s) => s.add != null);
  const hasPrism = specs.some((s) => s.prism.length > 0);

  return (
    <div className="tablewrap stacks">
      <table aria-label="Eyeglasses prescription by eye">
        <thead>
          <tr>
            <th>Eye</th>
            <th>Sphere (SPH)</th>
            <th>Cylinder (CYL)</th>
            <th>Axis</th>
            {hasAdd && <th>Add</th>}
            {hasPrism && <th>Prism</th>}
          </tr>
        </thead>
        <tbody>
          {specs.map((s, idx) => (
            <tr key={`${s.eye}-${idx}`}>
              <th scope="row">{eyeLabel(s.eye)}</th>
              <td data-label="Sphere (SPH)" className="mono">
                <strong>{fmtDiopter(s.sphere)}</strong>
              </td>
              <td data-label="Cylinder (CYL)" className="mono">
                {fmtDiopter(s.cylinder)}
              </td>
              <td data-label="Axis" className="mono">
                {fmtAxis(s.axis)}
              </td>
              {hasAdd && (
                <td data-label="Add" className="mono">
                  {fmtAdd(s.add)}
                </td>
              )}
              {hasPrism && (
                <td data-label="Prism" className="mono">
                  {fmtPrismList(s.prism, verbosePrism)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ContactsTable({
  specs,
  verbosePrism = false,
}: {
  specs: ParsedLensSpec[];
  verbosePrism?: boolean;
}) {
  const hasCyl = specs.some((s) => s.cylinder != null || s.axis != null);
  const hasAdd = specs.some((s) => s.add != null);
  const hasPrism = specs.some((s) => s.prism.length > 0);

  return (
    <div className="tablewrap stacks">
      <table aria-label="Contact lens prescription by eye">
        <thead>
          <tr>
            <th>Eye</th>
            <th>Power / SPH</th>
            {hasCyl && (
              <>
                <th>Cylinder (CYL)</th>
                <th>Axis</th>
              </>
            )}
            {hasAdd && <th>Add</th>}
            {hasPrism && <th>Prism</th>}
            <th>Base Curve (BC)</th>
            <th>Diameter (DIA)</th>
            <th>Brand &amp; Schedule</th>
          </tr>
        </thead>
        <tbody>
          {specs.map((s, idx) => {
            const mainVal = s.power ?? s.sphere;
            const brandBits = [
              s.brand,
              fmtDuration(s.durationValue, s.durationUnit),
              s.color ? `Tint: ${s.color}` : "",
            ].filter(Boolean);
            return (
              <tr key={`${s.eye}-${idx}`}>
                <th scope="row">{eyeLabel(s.eye)}</th>
                <td data-label="Power / SPH" className="mono">
                  <strong>{fmtDiopter(mainVal)}</strong>
                </td>
                {hasCyl && (
                  <>
                    <td data-label="Cylinder (CYL)" className="mono">
                      {fmtDiopter(s.cylinder)}
                    </td>
                    <td data-label="Axis" className="mono">
                      {fmtAxis(s.axis)}
                    </td>
                  </>
                )}
                {hasAdd && (
                  <td data-label="Add" className="mono">
                    {fmtAdd(s.add)}
                  </td>
                )}
                {hasPrism && (
                  <td data-label="Prism" className="mono">
                    {fmtPrismList(s.prism, verbosePrism)}
                  </td>
                )}
                <td data-label="Base Curve (BC)" className="mono">
                  {s.backCurve != null ? `${fmtMm(s.backCurve, 2)} mm` : "—"}
                </td>
                <td data-label="Diameter (DIA)" className="mono">
                  {s.diameter != null ? `${fmtMm(s.diameter, 1)} mm` : "—"}
                </td>
                <td data-label="Brand & Schedule">{brandBits.join(" · ") || "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function DispensingNotes({
  glasses,
  contacts,
  variant = "callout",
}: {
  glasses: ParsedLensSpec[];
  contacts: ParsedLensSpec[];
  variant?: "callout" | "inline";
}) {
  const items = collectDispensingNotes(glasses, contacts, variant === "inline" ? "Contacts" : "Contact lenses");
  if (!items.length) return null;

  if (variant === "inline") {
    return (
      <div className="info-callout" style={{ margin: "var(--space-2) 0 0" }}>
        {items.map((it, idx) => (
          <span key={idx}>
            {idx > 0 ? " · " : ""}
            <strong>{it.scope}:</strong> {it.text}
          </span>
        ))}
      </div>
    );
  }

  return (
    <div className="info-callout" role="region" aria-label="Lens notes and coatings">
      <div
        style={{
          fontSize: "var(--fs-xs)",
          fontWeight: 700,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
          color: "var(--brand-ink)",
          marginBottom: "var(--space-1)",
        }}
      >
        Lens notes &amp; dispensing instructions
      </div>
      <ul style={{ margin: 0, paddingLeft: "1.15rem", fontSize: "var(--fs-sm)", color: "var(--fg-1)" }}>
        {items.map((it, idx) => (
          <li key={idx} style={{ margin: "2px 0" }}>
            <b>{it.scope}:</b> {it.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- Declarative SVG TABO 0°–180° Protractor ---------- */

const PROTRACTOR_DEGREES = Array.from({ length: 37 }, (_, i) => i * 5);

function ProtractorEyeSvg({
  spec,
  eye,
  groupTitle,
  hasPrism,
}: {
  spec: ParsedLensSpec | undefined;
  eye: "right" | "left";
  groupTitle: string;
  hasPrism: boolean;
}) {
  const eyeW = 320;
  const H = hasPrism ? 210 : 186;
  const cx = 160;
  const cy = 142;
  const r = 96;
  const code = eye === "right" ? "OD" : "OS";
  const full = eye === "right" ? "Right Eye (OD)" : "Left Eye (OS)";

  const hasCylinderAxis =
    spec != null && spec.axis != null && spec.cylinder != null && Math.abs(spec.cylinder) > 0.001;

  let wedgePath = "";
  let perpX = cx;
  let perpY = cy;
  let axX = cx;
  let axY = cy;
  if (hasCylinderAxis && spec?.axis != null) {
    const deg = ((spec.axis % 180) + 180) % 180;
    const drawDeg = deg === 0 ? 180 : deg;
    const rad = (drawDeg * Math.PI) / 180;
    const perpDeg = (drawDeg + 90) % 180;
    const perpRad = (perpDeg * Math.PI) / 180;

    const rWedge = r - 1;
    const radLo = (Math.max(0, drawDeg - 4) * Math.PI) / 180;
    const radHi = (Math.min(180, drawDeg + 4) * Math.PI) / 180;
    wedgePath = `M ${cx} ${cy} L ${(cx + rWedge * Math.cos(radLo)).toFixed(1)} ${(cy - rWedge * Math.sin(radLo)).toFixed(1)} A ${rWedge} ${rWedge} 0 0 0 ${(cx + rWedge * Math.cos(radHi)).toFixed(1)} ${(cy - rWedge * Math.sin(radHi)).toFixed(1)} Z`;

    perpX = cx + (r - 12) * Math.cos(perpRad);
    perpY = cy - (r - 12) * Math.sin(perpRad);
    axX = cx + (r - 1) * Math.cos(rad);
    axY = cy - (r - 1) * Math.sin(rad);
  }

  const prismItems = spec?.prism.length
    ? spec.prism
        .map((p) => `${prismDirectionArrow(p.base, eye)} ${p.amount.toFixed(2)}Δ ${fmtBaseAbbr(p.base)}`)
        .join("  ")
    : "";

  const nextY = prismItems ? cy + 44 : cy + 20;

  let formulaText = "";
  if (spec) {
    const primary = spec.power ?? spec.sphere;
    const parts: string[] = [fmtDiopter(primary)];
    if (spec.cylinder != null && Math.abs(spec.cylinder) > 0.001) {
      parts.push(`/ ${fmtDiopter(spec.cylinder)}${spec.axis != null ? ` × ${fmtAxis(spec.axis)}` : ""}`);
    }
    if (spec.add != null) parts.push(`· Add ${fmtAdd(spec.add)}`);
    formulaText = `${code}: ${parts.join(" ")}`;
  }

  return (
    <svg
      className="vrx-protractor-svg"
      viewBox={`0 0 ${eyeW} ${H}`}
      role="img"
      aria-label={`${groupTitle} optical astigmatism axis protractor for ${full}`}
    >
      <rect x={0} y={0} width={eyeW} height={H} fill="#ffffff" rx={6} />
      <text
        x={cx}
        y={cy - r - 22}
        textAnchor="middle"
        fontFamily="var(--font-sans), sans-serif"
        fontSize={13}
        fontWeight={700}
        fill="#1f2933"
      >
        {full}
      </text>

      {/* Outer semicircle & inner guide arcs */}
      <path
        d={`M ${cx + r} ${cy} A ${r} ${r} 0 0 0 ${cx - r} ${cy} Z`}
        fill="#f8fafc"
        stroke="#94a3b8"
        strokeWidth={1.3}
      />
      <path
        d={`M ${cx + r * 0.62} ${cy} A ${r * 0.62} ${r * 0.62} 0 0 0 ${cx - r * 0.62} ${cy}`}
        fill="none"
        stroke="#e2e8f0"
        strokeWidth={0.9}
      />
      <path
        d={`M ${cx + r * 0.3} ${cy} A ${r * 0.3} ${r * 0.3} 0 0 0 ${cx - r * 0.3} ${cy}`}
        fill="none"
        stroke="#e2e8f0"
        strokeWidth={0.8}
      />

      {/* Degree ticks every 5°, medium every 15°, major + labels every 30° */}
      {PROTRACTOR_DEGREES.map((deg) => {
        const rad = (deg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const is30 = deg % 30 === 0;
        const is15 = deg % 15 === 0;
        const innerR = is30 ? r - 10 : is15 ? r - 6.5 : r - 3.5;
        const x1 = Number((cx + innerR * cos).toFixed(1));
        const y1 = Number((cy - innerR * sin).toFixed(1));
        const x2 = Number((cx + r * cos).toFixed(1));
        const y2 = Number((cy - r * sin).toFixed(1));
        const lr = r + 11;
        const lx = Number((cx + lr * cos).toFixed(1));
        const ly = Number((cy - lr * sin + (deg === 0 || deg === 180 ? 3.5 : 3)).toFixed(1));
        return (
          <g key={deg}>
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={is30 ? "#475569" : "#94a3b8"}
              strokeWidth={is30 ? 1.2 : 0.7}
            />
            {is30 && (
              <text
                x={lx}
                y={ly}
                textAnchor="middle"
                fontFamily="var(--font-mono), monospace"
                fontSize={9.5}
                fill="#4b5563"
              >
                {deg}°
              </text>
            )}
          </g>
        );
      })}

      {/* Center vertical crosshair */}
      <line
        x1={cx}
        y1={cy}
        x2={cx}
        y2={cy - r}
        stroke="#e2e8f0"
        strokeWidth={0.9}
        strokeDasharray="3 3"
      />

      {hasCylinderAxis && spec ? (
        <>
          <path d={wedgePath} fill="rgba(14, 111, 184, 0.16)" />
          <line
            x1={cx}
            y1={cy}
            x2={Number(perpX.toFixed(1))}
            y2={Number(perpY.toFixed(1))}
            stroke="#64748b"
            strokeWidth={1.1}
            strokeDasharray="3 3"
          />
          <line
            x1={cx}
            y1={cy}
            x2={Number(axX.toFixed(1))}
            y2={Number(axY.toFixed(1))}
            stroke="#0E6FB8"
            strokeWidth={2.8}
            strokeLinecap="round"
          />
          <circle
            cx={Number(axX.toFixed(1))}
            cy={Number(axY.toFixed(1))}
            r={4.2}
            fill="#0E6FB8"
            stroke="#ffffff"
            strokeWidth={1.5}
          />
          <rect x={cx - 38} y={cy - 34} width={76} height={19} rx={9.5} fill="#0E6FB8" />
          <text
            x={cx}
            y={cy - 21}
            textAnchor="middle"
            fontFamily="var(--font-mono), monospace"
            fontSize={10.5}
            fontWeight={700}
            fill="#ffffff"
          >
            AXIS {fmtAxis(spec.axis)}
          </text>
        </>
      ) : spec ? (
        <>
          <rect
            x={cx - 48}
            y={cy - 44}
            width={96}
            height={22}
            rx={11}
            fill="#eef1f4"
            stroke="#cbd2d9"
            strokeWidth={1}
          />
          <text
            x={cx}
            y={cy - 29.5}
            textAnchor="middle"
            fontFamily="var(--font-mono), monospace"
            fontSize={10.5}
            fontWeight={700}
            fill="#1f2933"
          >
            {fmtDiopter(spec.power ?? spec.sphere)} SPH
          </text>
          <text
            x={cx}
            y={cy - 11}
            textAnchor="middle"
            fontFamily="var(--font-sans), sans-serif"
            fontSize={9.5}
            fill="#5b6675"
          >
            No cylinder axis
          </text>
        </>
      ) : (
        <text
          x={cx}
          y={cy - 24}
          textAnchor="middle"
          fontFamily="var(--font-sans), sans-serif"
          fontSize={10.5}
          fill="#5b6675"
        >
          Not prescribed
        </text>
      )}

      <circle cx={cx} cy={cy} r={3.2} fill="#1f2933" />

      {prismItems && (
        <>
          <rect
            x={cx - 72}
            y={cy + 9}
            width={144}
            height={20}
            rx={4}
            fill="#fef3c7"
            stroke="#d97706"
            strokeWidth={1}
          />
          <text
            x={cx}
            y={cy + 22.5}
            textAnchor="middle"
            fontFamily="var(--font-mono), monospace"
            fontSize={10.5}
            fontWeight={700}
            fill="#92400e"
          >
            PRISM {prismItems}
          </text>
        </>
      )}

      {formulaText && (
        <text
          x={cx}
          y={nextY}
          textAnchor="middle"
          fontFamily="var(--font-mono), monospace"
          fontSize={11.5}
          fontWeight={600}
          fill="#1f2933"
        >
          {formulaText}
        </text>
      )}
    </svg>
  );
}

function ProtractorPair({ specs, groupTitle }: { specs: ParsedLensSpec[]; groupTitle: string }) {
  const od = specs.find((s) => s.eye === "right");
  const os = specs.find((s) => s.eye === "left");
  const hasPrism = specs.some((s) => s.prism.length > 0);
  return (
    <div className="vrx-protractor-grid">
      <div className="vrx-protractor-eye">
        <ProtractorEyeSvg spec={od} eye="right" groupTitle={groupTitle} hasPrism={hasPrism} />
      </div>
      <div className="vrx-protractor-eye">
        <ProtractorEyeSvg spec={os} eye="left" groupTitle={groupTitle} hasPrism={hasPrism} />
      </div>
    </div>
  );
}

/* ---------- Scoped Styles (.vrx-*) ---------- */

const CSS = `
@media (min-width:22rem) and (max-width:40rem) {
  :is(#eyeglasses,#contacts) .tablewrap.stacks tbody tr { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:12px; }
  :is(#eyeglasses,#contacts) .tablewrap.stacks tbody th, :is(#eyeglasses,#contacts) .tablewrap.stacks td[data-label*="Note"] { grid-column:1 / -1; }
  :is(#eyeglasses,#contacts) .tablewrap.stacks tbody td { min-width:0; overflow-wrap:anywhere; white-space:normal; }
}
.vrx-protractor-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17.5rem), 1fr));
  gap: var(--space-3); align-items: start;
}
.vrx-protractor-eye { min-width: 0; }
@media (min-width: 44rem) {
  .vrx-protractor-eye + .vrx-protractor-eye { border-left: 1px dashed var(--border); padding-left: var(--space-3); }
}
.vrx-protractor-svg { display: block; width: 100%; max-width: 24rem; margin: 0 auto; height: auto; }
`;

/* ---------- Main Card Component ---------- */

function VisionRxCardView({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = extractVisionRxViewModel(ctx.bundle);
  const hasWho = Boolean(vm.patientBirthDate || vm.dateWritten);
  const hasProtractor = vm.glasses.length > 0 || vm.showContactsProtractor;

  const jumpItems: { id: string; label: string }[] = [];
  if (vm.glasses.length > 0) jumpItems.push({ id: "eyeglasses", label: "Eyeglasses" });
  if (vm.contacts.length > 0) jumpItems.push({ id: "contacts", label: "Contacts" });
  if (!vm.glasses.length && !vm.contacts.length) jumpItems.push({ id: "rx", label: "Prescription" });
  if (hasProtractor) jumpItems.push({ id: "protractor", label: "Axis diagram" });
  jumpItems.push({ id: "details", label: "Dispensing" });

  const totalSpecs = vm.glasses.length + vm.contacts.length;

  return (
    <>
      <RecordHeader
        tags={["Vision Prescription", capFirst(vm.status)]}
        title={vm.patientName || vm.productLabel}
        subtitle={
          hasWho ? (
            <div className="rec-ident">
              {vm.patientBirthDate && (
                <span>
                  DOB {fmtDate(vm.patientBirthDate)}
                  {vm.patientAge != null ? ` (age ${vm.patientAge})` : ""}
                </span>
              )}
              {vm.dateWritten && <span>Written {fmtDate(vm.dateWritten)}</span>}
            </div>
          ) : undefined
        }
        meta={ctx.label}
        recActions={recActions}
      />

      {afterHeader}
      <JumpNav items={jumpItems} />

      <div className="kpi-strip" id="summary">
        <div className="kpi-tile">
          <span className="k">Prescription type</span>
          <span className="v" style={{ fontSize: "var(--fs-lg)" }}>
            {vm.productLabel}
          </span>
          <span className="d">
            {totalSpecs} lens {totalSpecs === 1 ? "spec" : "specs"} · {vm.status}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="k">Date written</span>
          <span className="v" style={{ fontSize: "var(--fs-lg)" }}>
            {vm.dateWritten ? fmtDate(vm.dateWritten) : "—"}
          </span>
          <span className="d">{vm.expSummary}</span>
        </div>
        <div className="kpi-tile">
          <span className="k">Pupillary distance</span>
          <span className="v" style={{ fontSize: "var(--fs-lg)" }}>
            {vm.pdKpi.value}
          </span>
          <span className="d">{vm.pdKpi.detail}</span>
        </div>
        <div className="kpi-tile">
          <span className="k">Prescriber</span>
          <span className="v" style={{ fontSize: "var(--fs-md)" }}>
            {vm.prescriber.value}
          </span>
          <span className="d">{vm.prescriber.detail}</span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      {vm.glasses.length > 0 && (
        <section id="eyeglasses">
          <h2>Eyeglasses Prescription</h2>
          <GlassesTable specs={vm.glasses} verbosePrism />
        </section>
      )}

      {vm.contacts.length > 0 && (
        <section id="contacts">
          <h2>Contact Lenses Prescription</h2>
          <ContactsTable specs={vm.contacts} verbosePrism />
        </section>
      )}

      {!vm.glasses.length && !vm.contacts.length && (
        <section id="rx">
          <h2>Prescription</h2>
          <p className="prose">
            No <code>VisionPrescription.lensSpecification</code> entries were found in this FHIR Bundle.
          </p>
        </section>
      )}

      {hasProtractor && (
        <section id="protractor">
          <h2>Astigmatism axis by eye</h2>
          {vm.glasses.length > 0 && (
            <div className="viz-card">
              <div className="viz-head">
                <b>Eyeglasses — OD / OS Axis &amp; Prism Protractor</b>
                <span className="mono">TABO 0°–180° (facing patient)</span>
              </div>
              <ProtractorPair specs={vm.glasses} groupTitle="Eyeglasses" />
            </div>
          )}
          {vm.showContactsProtractor && (
            <div className="viz-card">
              <div className="viz-head">
                <b>Contact Lenses — OD / OS Axis &amp; Power Protractor</b>
                <span className="mono">TABO 0°–180° (facing patient)</span>
              </div>
              <ProtractorPair specs={vm.contacts} groupTitle="Contact Lenses" />
            </div>
          )}
          <p className="note">
            Standard TABO optometry protractor viewed facing the patient: 0° is to the viewer&apos;s right,
            90° vertical, 180° to the viewer&apos;s left. Solid blue ray shows the prescribed cylinder axis;
            dashed line marks the perpendicular meridian.
          </p>
        </section>
      )}

      <section id="details">
        <h2>Dispensing &amp; prescriber details</h2>
        <DispensingNotes glasses={vm.glasses} contacts={vm.contacts} variant="callout" />
        {vm.factRows.length > 0 && (
          <dl className="facts">
            {vm.factRows.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </>
  );
}

export const visionRxCard: ReactCardPlugin = {
  id: "vision-rx",
  label: "Vision Prescription",
  canRender: scoreVisionRx,
  hasDayPanel: false,
  css: CSS,
  downloadName: (ctx) => {
    const vm = extractVisionRxViewModel(ctx.bundle);
    return `vision-rx-${vm.slug}.fhir.json`;
  },
  shareCaption: (ctx) => {
    const vm = extractVisionRxViewModel(ctx.bundle);
    return {
      caption: `Vision Prescription (${vm.productLabel}${vm.dateWritten ? `, ${fmtDate(vm.dateWritten)}` : ""})`,
      filename: `vision-rx-${vm.slug}-qr.png`,
    };
  },
  Component: VisionRxCardView,
};
