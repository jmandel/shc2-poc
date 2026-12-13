/**
 * web/components/cards/InsuranceCard.tsx — Declarative React 19 TSX/SVG card for
 * Digital Health Insurance & Benefit Cost-Sharing Card Bundles.
 */
import { Fragment, useMemo, type CSSProperties, type ReactNode } from "react";
import {
  extractInsuranceCardViewModel,
  scoreInsuranceCard,
  type LimitsChartData,
} from "../../core/viewer/view-models/insurance-card.ts";
import { JumpNav, QrCardKpiTile, RecordHeader } from "./CardPrimitives.tsx";
import type { ReactCardPlugin, ReactCardProps } from "./registry.ts";

const CSS = `
@media (min-width:22rem) and (max-width:40rem) {
  #ins-benefits .tablewrap.stacks tbody tr { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:12px; }
  #ins-benefits .tablewrap.stacks tbody th, #ins-benefits .tablewrap.stacks td:is([data-label="Notes"],[data-label="Category"]) { grid-column:1 / -1; }
  #ins-benefits .tablewrap.stacks tbody td { min-width:0; overflow-wrap:anywhere; white-space:normal; }
}
.ins-wallet { margin: var(--space-3) 0; border: 1px solid var(--ins-accent, var(--border-strong)); border-radius: 6px; background: var(--surface); overflow: hidden; }
.ins-wallet-bar { padding: 10px 12px; background: var(--ins-bar-bg, var(--brand-ink)); color: var(--ins-bar-fg, var(--on-brand)); display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); border-bottom: 3px solid var(--ins-bar-hl, transparent); }
.ins-wallet-brand { display: flex; align-items: center; gap: var(--space-3); min-width: 0; flex: 1 1 12rem; }
.ins-wallet-logo { width: 46px; height: 46px; border-radius: 10px; object-fit: contain; flex: 0 0 auto; background: rgba(255,255,255,0.12); padding: 2px; }
.ins-wallet-brand-text { min-width: 0; }
.ins-wallet-payer { font-size: var(--fs-lg); font-weight: 800; letter-spacing: -0.01em; margin: 0; color: var(--ins-bar-fg, #fff); overflow-wrap: anywhere; }
.ins-wallet-plan { font-size: var(--fs-sm); color: var(--ins-bar-fg, #fff); opacity: 0.9; margin: 2px 0 0; overflow-wrap: anywhere; }
.ins-wallet-badges { display: flex; flex-wrap: wrap; gap: var(--space-1); }
.ins-wbadge { display: inline-flex; align-items: center; padding: 2px 10px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 700; background: rgba(255,255,255,0.18); color: var(--ins-bar-fg, #fff); border: 1px solid rgba(255,255,255,0.4); }
.ins-wbadge-active { background: #ecfdf5; color: #065f46; border-color: #a7f3d0; }
.ins-wbadge-cancel { background: #fee2e2; color: #7f1d1d; border-color: #fca5a5; }

.ins-wallet-body { padding:12px; margin:0; gap:10px 14px; grid-template-columns:repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); }
#ins-pharmacy, #ins-card { scroll-margin-top:5rem; }
.ins-wallet-body .kv-item { min-width:0; }
@media (max-width: 30rem) { .ins-wallet-body.kv-grid { grid-template-columns:repeat(2,minmax(0,1fr)); } }
.ins-wallet-body .kv-item { padding: 0; border: 0; background: transparent; }
.ins-wallet-body .k { display: block; font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-3); }
.ins-wallet-body .v { display: block; font-size: var(--fs-base); font-weight: 700; color: var(--fg-1); overflow-wrap: anywhere; margin-top: 2px; font-variant-numeric: tabular-nums; }
.ins-wallet-body .sub { display: block; font-size: var(--fs-xs); color: var(--fg-2); margin-top: 1px; overflow-wrap: anywhere; }

.ins-rx-strip { padding: 10px 12px; background: var(--bg-alt); border-top: 1px solid var(--border); }
.ins-rx-title { margin: 0 0 var(--space-2); font-size: var(--fs-xs); font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em; color: var(--brand-ink); display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-2); }
.ins-rx-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 7.5rem), 1fr)); gap: var(--space-2) var(--space-3); }
.ins-rx-cell { padding: var(--space-2) var(--space-3); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm); min-width: 0; }
.ins-rx-cell .k { display: block; font-size: 0.7rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); }
.ins-rx-cell .v { display: block; font-family: var(--font-mono); font-size: var(--fs-md); font-weight: 800; color: var(--fg-1); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }

.ins-art-strip { padding: 10px 12px; background: var(--surface); border-top: 1px solid var(--border); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3); }
.ins-art-item { display: flex; flex-direction: column; gap: 4px; min-width: 0; max-width: 100%; }
.ins-art-barcode img { display: block; max-width: 100%; width: auto; max-height: 64px; height: auto; border: 1px solid var(--border); border-radius: var(--radius-sm); background: #fff; padding: 2px; }
.ins-art-support img { display: block; max-width: 100%; width: auto; max-height: 54px; height: auto; border-radius: var(--radius-sm); }
.ins-art-cap { font-size: var(--fs-xs); color: var(--fg-2); overflow-wrap: anywhere; }

.ins-roster-strip { padding: 10px 12px; background: var(--ins-hl-tint, var(--bg-alt)); border-top: 1px solid var(--border); }
.ins-roster-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); gap: var(--space-2); }
.ins-roster-card { padding: var(--space-2) var(--space-3); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm); min-width: 0; }
.ins-roster-self { border-color: var(--brand-ink); box-shadow: inset 3px 0 0 var(--brand-ink); }
.ins-roster-name { display: block; font-weight: 700; font-size: var(--fs-sm); color: var(--fg-1); overflow-wrap: anywhere; }
.ins-roster-id { display: block; font-family: var(--font-mono); font-size: var(--fs-xs); color: var(--fg-2); margin-top: 2px; overflow-wrap: anywhere; }

.ins-note-lines { margin: 4px 0 0; }
.ins-note-lines p { margin: 0 0 6px; line-height: 1.45; }
.ins-note-lines p:last-child { margin-bottom: 0; }

.ins-chart-title { font-size: var(--fs-sm); font-weight: 700; color: var(--fg-1); }
.ins-chart-leg { font-size: var(--fs-xs); color: var(--fg-2); display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.ins-sw-in { display: inline-block; width: 10px; height: 10px; background: #0E6FB8; border-radius: 2px; }
.ins-sw-oon { display: inline-block; width: 10px; height: 10px; background: repeating-linear-gradient(45deg, #e2e8f0 0 2px, #475569 2px 3.5px); border: 1px solid #475569; border-radius: 2px; }
.ins-chart svg { display: block; width: 100%; height: auto; }

.ins-val-in { font-family: var(--font-mono); font-weight: 700; color: var(--brand-ink); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ins-val-oon { font-family: var(--font-mono); font-weight: 600; color: var(--fg-2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ins-nr { color: var(--fg-3); font-style: italic; }

.ins-contact-k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-3); margin-bottom: 4px; }
.ins-tel { display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-weight: 700; font-size: var(--fs-sm); color: var(--brand-ink); text-decoration: none; overflow-wrap: anywhere; }
.ins-tel:hover { text-decoration: underline; }
`;

function LimitsChartSvg({ chart }: { chart: LimitsChartData }) {
  return (
    <div className="viz-card ins-chart">
      <div className="viz-head">
        <span className="ins-chart-title">
          Annual Deductibles &amp; Out-of-Pocket Maximums (Shared Scale)
        </span>
        <span className="ins-chart-leg">
          <i className="ins-sw-in" /> In-Network (IN) {"\u00a0"}{" "}
          <i className="ins-sw-oon" /> Out-of-Network (OON)
        </span>
      </div>
      <svg
        viewBox={`0 0 ${chart.width} ${chart.height}`}
        role="img"
        aria-label={chart.aria}
      >
        <defs>
          <pattern
            id="ins-oon-hatch"
            width={6}
            height={6}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width={6} height={6} fill="#e2e8f0" />
            <line x1={0} y1={0} x2={0} y2={6} stroke="#475569" strokeWidth={1.5} />
          </pattern>
        </defs>
        {chart.gridTicks.map((t, idx) => (
          <g key={`${t.label}-${idx}`}>
            <line
              x1={t.x}
              y1={chart.padT - 6}
              x2={t.x}
              y2={chart.height - chart.padB}
              stroke="#e2e8f0"
              strokeWidth={1}
            />
            <text
              x={t.x}
              y={chart.padT - 10}
              textAnchor={t.anchor}
              fontSize={10}
              fill="#64748b"
              fontFamily="var(--font-mono, monospace)"
            >
              {t.label}
            </text>
          </g>
        ))}
        {chart.rows.map((row) => (
          <g key={row.key}>
            <text
              x={chart.padL - 10}
              y={row.y + 18}
              textAnchor="end"
              fontSize={11}
              fontWeight={600}
              fill="#1F2933"
              fontFamily="var(--font-sans, sans-serif)"
            >
              {row.axisLabel}
            </text>
            {row.inBar && (
              <>
                <rect
                  x={chart.padL}
                  y={row.y + 4}
                  width={row.inBar.width}
                  height={12}
                  rx={2}
                  fill="#0E6FB8"
                />
                <text
                  x={row.inBar.labelX}
                  y={row.y + 14}
                  fontSize={10.5}
                  fontWeight={700}
                  fill="#094D80"
                  fontFamily="var(--font-mono, monospace)"
                >
                  {row.inBar.label}
                </text>
              </>
            )}
            {row.oonBar && (
              <>
                <rect
                  x={chart.padL}
                  y={row.y + 20}
                  width={row.oonBar.width}
                  height={12}
                  rx={2}
                  fill="url(#ins-oon-hatch)"
                  stroke="#475569"
                  strokeWidth={1}
                />
                <text
                  x={row.oonBar.labelX}
                  y={row.y + 30}
                  fontSize={10.5}
                  fontWeight={600}
                  fill="#334155"
                  fontFamily="var(--font-mono, monospace)"
                >
                  {row.oonBar.label}
                </text>
              </>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}

export function InsuranceCard({ ctx, recActions, afterHeader }: ReactCardProps) {
  const vm = useMemo(() => extractInsuranceCardViewModel(ctx.bundle), [ctx.bundle]);

  const whoItems: ReactNode[] = [];
  if (vm.birthDate) {
    whoItems.push(
      <Fragment key="dob">
        DOB <span className="mono">{vm.birthDate}</span>
        {vm.age != null ? ` (${vm.age}y)` : ""}
      </Fragment>,
    );
  }
  if (vm.gender) whoItems.push(<Fragment key="gender">{vm.gender}</Fragment>);
  if (vm.memberId) whoItems.push(<strong key="member">ID {vm.memberId}</strong>);
  if (vm.relationship) whoItems.push(<Fragment key="rel">Relationship: {vm.relationship}</Fragment>);

  const subtitle =
    whoItems.length > 0 ? (
      <p className="rec-ident">
        {whoItems.map((item, idx) => (
          <span key={idx}>{item}</span>
        ))}
      </p>
    ) : undefined;

  const walletStyle: Record<string, string> = {};
  if (vm.colorPalette?.background) {
    walletStyle["--ins-bar-bg"] = vm.colorPalette.background;
    walletStyle["--ins-accent"] = vm.colorPalette.background;
  }
  if (vm.colorPalette?.foreground) walletStyle["--ins-bar-fg"] = vm.colorPalette.foreground;
  if (vm.colorPalette?.highlight) walletStyle["--ins-bar-hl"] = vm.colorPalette.highlight;
  const hasWalletStyle = Object.keys(walletStyle).length > 0;

  const jumpItems: { id: string; label: string }[] = [
    { id: "ins-card", label: "Member ID" },
    ...(vm.hasRx ? [{ id: "ins-pharmacy", label: "Pharmacy" }] : []),
    { id: "ins-benefits", label: "Benefits" },
  ];
  if (vm.planRules.length > 0) {
    jumpItems.push({
      id: "ins-sbc-rules",
      label: "Rules & exclusions",
    });
  }
  jumpItems.push({ id: "ins-contacts", label: "Contacts & claims" });

  return (
    <>
      <RecordHeader
        tags={vm.headerTags}
        title={vm.memberName || vm.title}
        subtitle={subtitle}
        meta={ctx.label}
        recActions={recActions}
      />
      {afterHeader}
      <JumpNav items={jumpItems} />

      {vm.isCancelled && (
        <div className="callout-banner callout-danger" role="alert">
          <strong>⚠ COVERAGE CANCELLED / INACTIVE</strong> — Verify current insurance eligibility
          before billing or dispensing.
        </div>
      )}

      <div
        className="ins-wallet"
        id="ins-card"
        style={hasWalletStyle ? (walletStyle as CSSProperties) : undefined}
      >
        <div className="ins-wallet-bar">
          <div className="ins-wallet-brand">
            {vm.logoImage && (
              <img
                className="ins-wallet-logo"
                src={vm.logoImage.dataUri}
                alt={vm.logoImage.label || vm.payerName || "Payer logo"}
                loading="lazy"
              />
            )}
            <div className="ins-wallet-brand-text">
              <p className="ins-wallet-payer">{vm.payerName || "Health Plan"}</p>
              {vm.planName && (
                <p className="ins-wallet-plan">
                  {vm.planName}
                  {vm.planCode && (
                    <>
                      {" "}
                      · <span className="mono">{vm.planCode}</span>
                    </>
                  )}
                </p>
              )}
            </div>
          </div>
          <div className="ins-wallet-badges">
            {vm.planType && <span className="ins-wbadge">{vm.planType}</span>}
            {vm.payerId && <span className="ins-wbadge mono">Payer ID {vm.payerId}</span>}
            {vm.divisionCode && <span className="ins-wbadge mono">Div {vm.divisionCode}</span>}
            <span
              className={`ins-wbadge ${vm.isCancelled ? "ins-wbadge-cancel" : vm.coverageStatus && vm.isActive ? "ins-wbadge-active" : ""}`}
            >
              {vm.coverageStatus ? `Status · ${vm.coverageStatus}` : "Status not recorded"}
            </span>
          </div>
        </div>

        <div className="ins-wallet-body kv-grid">
          <div className="kv-item">
            <span className="k">Member Name</span>
            <span className="v">{vm.memberName || "Not recorded"}</span>
            {vm.relationship && <span className="sub">{vm.relationship}</span>}
          </div>
          <div className="kv-item">
            <span className="k">Member ID</span>
            <span className="v mono">{vm.memberId || vm.subscriberId || "Not recorded"}</span>
            {vm.subscriberId && vm.subscriberId !== vm.memberId && (
              <span className="sub mono">Subscriber ID: {vm.subscriberId}</span>
            )}
          </div>
          <div className="kv-item">
            <span className="k">Group Number</span>
            <span className="v mono">{vm.groupNumber || "Not recorded"}</span>
            {vm.groupName && <span className="sub">{vm.groupName}</span>}
          </div>
          <div className="kv-item">
            <span className="k">Coverage Period</span>
            <span className="v mono">{vm.effSpan}</span>
            {vm.cardIssueDateFormatted && (
              <span className="sub">Card issued {vm.cardIssueDateFormatted}</span>
            )}
          </div>
          {vm.subscriberName && (
            <div className="kv-item">
              <span className="k">Policy Subscriber</span>
              <span className="v">{vm.subscriberName}</span>
            </div>
          )}
          {(vm.pcpName || vm.pcpPhone) && (
            <div className="kv-item">
              <span className="k">Primary Care Provider (PCP)</span>
              <span className="v">
                {vm.pcpName ? (
                  <>
                    {vm.pcpName}
                    {vm.pcpPhone && (
                      <span className="sub">
                        {vm.pcpTelHref ? (
                          <a href={vm.pcpTelHref}>☎ {vm.pcpPhone}</a>
                        ) : (
                          vm.pcpPhone
                        )}
                      </span>
                    )}
                  </>
                ) : vm.pcpTelHref ? (
                  <a href={vm.pcpTelHref}>☎ {vm.pcpPhone}</a>
                ) : (
                  vm.pcpPhone
                )}
              </span>
            </div>
          )}
          {(vm.networkName || vm.networkCode) && (
            <div className="kv-item">
              <span className="k">Plan Network</span>
              <span className="v">
                {vm.networkName ? (
                  <>
                    {vm.networkName}
                    {vm.networkCode && <span className="sub mono">{vm.networkCode}</span>}
                  </>
                ) : (
                  <span className="mono">{vm.networkCode}</span>
                )}
              </span>
            </div>
          )}
          {(vm.divisionCode || vm.divisionName) && (
            <div className="kv-item">
              <span className="k">Plan Division</span>
              <span className="v">
                {vm.divisionCode ? (
                  <>
                    <span className="mono">{vm.divisionCode}</span>
                    {vm.divisionName && <span className="sub">{vm.divisionName}</span>}
                  </>
                ) : (
                  vm.divisionName
                )}
              </span>
            </div>
          )}
        </div>

        <div id="ins-pharmacy" className="ins-rx-strip">
          <p className="ins-rx-title">
            <span>Pharmacy Claims Routing (NCPDP)</span>
            {vm.pbmName && <span>PBM: {vm.pbmName}</span>}
          </p>
          {vm.hasRx ? (
            <div className="ins-rx-grid">
              <div className="ins-rx-cell">
                <span className="k">RxBIN</span>
                <span className="v">{vm.rxBin || "Not recorded"}</span>
              </div>
              <div className="ins-rx-cell">
                <span className="k">RxPCN</span>
                <span className="v">{vm.rxPcn || "Not recorded"}</span>
              </div>
              <div className="ins-rx-cell">
                <span className="k">RxGroup</span>
                <span className="v">{vm.rxGroup || "Not recorded"}</span>
              </div>
              {vm.rxId && (
                <div className="ins-rx-cell">
                  <span className="k">RxID</span>
                  <span className="v">{vm.rxId}</span>
                </div>
              )}
            </div>
          ) : (
            <p className="note" style={{ margin: 0 }}>
              Pharmacy routing (RxBIN / RxPCN / RxGroup) not recorded on this card.
            </p>
          )}
        </div>

        {(vm.barcodeImage || vm.supportingImage) && (
          <div className="ins-art-strip">
            {vm.barcodeImage && (
              <div className="ins-art-item ins-art-barcode">
                <img
                  src={vm.barcodeImage.dataUri}
                  alt={vm.barcodeImage.label || "Member ID Barcode"}
                  loading="lazy"
                />
                <span className="ins-art-cap">
                  <strong>{vm.barcodeImage.label || "Member ID Barcode"}</strong>
                  {vm.barcodeImage.description ? ` — ${vm.barcodeImage.description}` : ""}
                </span>
              </div>
            )}
            {vm.supportingImage && (
              <div className="ins-art-item ins-art-support">
                <img
                  src={vm.supportingImage.dataUri}
                  alt={vm.supportingImage.label || "Network Emblem"}
                  loading="lazy"
                />
                <span className="ins-art-cap">
                  <strong>{vm.supportingImage.label || "Network Emblem"}</strong>
                  {vm.supportingImage.description ? ` — ${vm.supportingImage.description}` : ""}
                </span>
              </div>
            )}
          </div>
        )}

        {vm.familyRoster.length > 0 && (
          <div className="ins-roster-strip">
            <p className="ins-rx-title">
              <span>Covered Plan Beneficiaries ({vm.familyRoster.length})</span>
              <span>Family Roster</span>
            </p>
            <div className="ins-roster-grid">
              {vm.familyRoster.map((fm, idx) => (
                <div
                  key={`${fm.memberId}-${fm.name}-${idx}`}
                  className={`ins-roster-card${fm.isSelf ? " ins-roster-self" : ""}`}
                >
                  <span className="ins-roster-name">
                    {fm.name || "Covered Member"}
                    {fm.isSelf ? " (Cardholder)" : ""}
                  </span>
                  {fm.memberId && <span className="ins-roster-id">{fm.memberId}</span>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {vm.noteLines.length > 1 ? (
        <div className="notice">
          <strong>Back-of-Card &amp; Plan Notices:</strong>
          <div className="ins-note-lines">
            {vm.noteLines.map((line, idx) => (
              <p key={idx}>{line}</p>
            ))}
          </div>
        </div>
      ) : vm.noteLines.length === 1 ? (
        <div className="notice">
          <strong>Plan Note:</strong> {vm.noteLines[0]}
        </div>
      ) : null}

      <div className="kpi-strip" id="ins-summary">
        {vm.deductibleKpi && (
          <div className="kpi-tile">
            <span className="k">{vm.deductibleKpi.label}</span>
            <span className="v mono">{vm.deductibleKpi.value}</span>
            <span className="d">{vm.deductibleKpi.detail}</span>
          </div>
        )}
        {vm.oopMaxKpi && (
          <div className="kpi-tile">
            <span className="k">{vm.oopMaxKpi.label}</span>
            <span className="v mono">{vm.oopMaxKpi.value}</span>
            <span className="d">{vm.oopMaxKpi.detail}</span>
          </div>
        )}
        <div className="kpi-tile">
          <span className="k">Cost-Sharing Benefits</span>
          <span className="v">{vm.benefits.length}</span>
          <span className="d">
            {vm.benefits.length > 0 ? "Coverage / InsurancePlan" : "ID & Rx routing only"}
          </span>
        </div>
        <QrCardKpiTile
          cardBytes={ctx.cardBytes}
          bundleBytes={ctx.bundleBytes}
          qrVersion={ctx.qrVersion}
          linkedKpi={ctx.linkedKpi}
        />
      </div>

      <section id="ins-benefits">
        <h2>
          Benefit Cost-Sharing
          {vm.hasAnyOon ? " (In-Network vs. Out-of-Network)" : " (In-Network)"}
        </h2>
        {vm.benefits.length > 0 ? (
          <div className="tablewrap stacks">
            <table>
              <thead>
                <tr>
                  <th>Benefit</th>
                  <th>Category</th>
                  <th>In-Network</th>
                  {vm.hasAnyOon && <th>Out-of-Network</th>}
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {vm.benefits.map((b) => (
                  <tr key={b.key}>
                    <th scope="row">{b.label}</th>
                    <td data-label="Category">
                      <span className="pill">{b.category}</span>
                    </td>
                    <td data-label="In-Network">
                      {b.inNetwork ? (
                        <span className="ins-val-in">{b.inNetwork.formatted}</span>
                      ) : (
                        <span className="ins-nr">Not recorded</span>
                      )}
                    </td>
                    {vm.hasAnyOon && (
                      <td data-label="Out-of-Network">
                        {b.outOfNetwork ? (
                          <span className="ins-val-oon">{b.outOfNetwork.formatted}</span>
                        ) : (
                          <span className="ins-nr">Not recorded</span>
                        )}
                      </td>
                    )}
                    <td data-label="Notes">{b.combinedNotes || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="note">
            No copay, deductible, or coinsurance cost-sharing schedule recorded on this card.
          </p>
        )}
        {vm.limitsChart && <LimitsChartSvg chart={vm.limitsChart} />}
      </section>

      {vm.planRules.length > 0 && (
        <section id="ins-sbc-rules">
          <h2>Summary of Benefits &amp; Coverage (SBC) Rules &amp; Exclusions</h2>
          <dl className="facts">
            {vm.planRules.map((pr, idx) => (
              <div key={`${pr.title}-${idx}`}>
                <dt>{pr.title}</dt>
                <dd>{pr.requirement}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <section id="ins-contacts">
        <h2>Payer Contacts &amp; Claims Billing</h2>
        {vm.contacts.length > 0 ? (
          <div className="kv-grid">
            {vm.contacts.map((c, idx) => (
              <div key={`${c.role}-${c.system}-${c.value}-${idx}`} className="kv-item">
                <span className="ins-contact-k">{c.label}</span>
                {c.system === "phone" && c.telHref ? (
                  <a className="ins-tel" href={c.telHref}>
                    ☎ {c.value}
                  </a>
                ) : c.system === "url" && c.safeUrl ? (
                  <a
                    className="ins-tel"
                    href={c.safeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    ↗ {c.value.trim()}
                  </a>
                ) : (
                  <span className="mono">{c.value}</span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="note">No payer phone numbers or website recorded.</p>
        )}
        <dl className="facts">
          <div>
            <dt>Payer Organization</dt>
            <dd>
              {vm.payerName || "Not recorded"}
              {vm.payerId && (
                <>
                  {" "}
                  · Payer ID <span className="mono">{vm.payerId}</span>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Claims Billing Address</dt>
            <dd>{vm.claimsAddress || "Not recorded"}</dd>
          </div>
        </dl>
      </section>
    </>
  );
}

export const insuranceCard: ReactCardPlugin = {
  id: "insurance-card",
  label: "Health Insurance Card",
  canRender: scoreInsuranceCard,
  hasDayPanel: false,
  css: CSS,
  downloadName: () => "insurance-card.fhir.json",
  shareCaption: (ctx) => {
    const vm = extractInsuranceCardViewModel(ctx.bundle);
    return {
      caption: `Insurance Card — ${vm.payerName || "Health Plan"}${vm.planName ? ` (${vm.planName})` : ""}`,
      filename: "insurance-card-qr.png",
    };
  },
  Component: InsuranceCard,
};
