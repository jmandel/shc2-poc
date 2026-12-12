import { useMemo } from "react";
import { countFmt, fmtBytes } from "../../core/compose/format.ts";
import { detectFromBundleMatch, isV3OpenWorldPocketCard } from "../../core/compose/pipeline.ts";
import { DOMAIN_PRESET_GROUPS, GENERIC_PRESETS, MERKLE_COMPOSE_CONFIG } from "../../core/compose/presets.ts";
import {
  CUSTOM_ID,
  effectiveLinkMode,
  findDomainPreset,
  findGenericPreset,
  prettyDomainModel,
} from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";

export function RecordCodecCard() {
  const state = useComposeStore((s) => s);
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const isShlOnlyPreset = Boolean(gen?.shlinkOnly);
  const linkMode = effectiveLinkMode(state);
  const out = state.output;

  const thinnedCount = state.budgetResult?.appliedSteps.length ?? 0;
  const presetBaseJson = dom ? prettyDomainModel(dom) : gen ? gen.rawJson : "";
  const isPureBudgetThin = thinnedCount > 0 && state.originalJsonText === presetBaseJson;
  const canReset = Boolean(
    ((gen && !gen.shlinkOnly) || dom) &&
      state.jsonDirty &&
      !isPureBudgetThin &&
      !state.projectionResult,
  );

  const detection = useMemo(() => {
    if (dom || isShlOnlyPreset || state.jsonError) return null;
    const res = detectFromBundleMatch(state.originalJsonText || state.jsonText);
    if (gen && !state.jsonDirty) {
      return res?.kind === "match" && res.score >= 90 ? res : null;
    }
    return res;
  }, [dom, gen, isShlOnlyPreset, state.jsonDirty, state.jsonError, state.originalJsonText, state.jsonText]);

  const compressionTag = (() => {
    if (linkMode === "link-only") {
      return <span className="mono-chip is-emerald">fhir-generic · link-only</span>;
    }
    if (dom) {
      const msBit =
        out?.compressionLabel === "domain-wasm" && out.wasmEncodeMs != null
          ? ` · ${out.wasmEncodeMs} ms`
          : "";
      return <span className="mono-chip is-emerald">{`${dom.codecName} · wasm${msBit}`}</span>;
    }
    if (state.encodingEngine === "merkle") {
      const msBit =
        out?.compressionLabel === "merkle-wasm" && out.wasmEncodeMs != null
          ? ` · ${out.wasmEncodeMs} ms`
          : "";
      return (
        <span className="mono-chip is-emerald">
          {`fhir · ${state.merkleManifestDomain}${msBit}`}
        </span>
      );
    }
    const msBit =
      out?.compressionLabel === "zstd-wasm" && out.wasmEncodeMs != null
        ? ` · ${out.wasmEncodeMs} ms`
        : "";
    return <span className="mono-chip is-emerald">{`fhir-generic · v3${msBit}`}</span>;
  })();

  const presetDesc = (() => {
    if (dom) {
      return state.jsonDirty || linkMode === "summary-with-link"
        ? `Live WebAssembly encoding with ${dom.codecName} · ${fmtBytes(out?.origFhirBytes ?? dom.fhirBytes)} FHIR Bundle`
        : `${dom.subtitle} · ${fmtBytes(dom.fhirBytes)} FHIR Bundle (${countFmt.format(dom.entries)} entries)`;
    }
    if (gen) return gen.subtitle;
    return "Paste or edit any FHIR R4–R6 Bundle JSON below. Reference shortening and compression run locally.";
  })();

  const pr = state.projectionResult;
  const showReceipt = Boolean(pr && dom && dom.codecName === pr.codecName);

  const showPresetSummaryWell = Boolean(dom || isShlOnlyPreset || (!gen && !dom));

  return (
    <section className="control-card" aria-labelledby="step1-h">
      <div className="control-card-head">
        <h2 id="step1-h">
          <span className="step-kicker">1 ·</span> Source Record &amp; Codec
        </h2>
        <span id="compression-tag">{compressionTag}</span>
      </div>

      {state.handoffBanner && (
        <div id="handoff-banner" className="handoff-banner">
          <span>{state.handoffBanner}</span>
          <button
            type="button"
            className="small handoff-dismiss"
            id="dismiss-handoff-btn"
            aria-label="Dismiss handoff notice"
            onClick={() => state.dismissHandoff()}
          >
            ×
          </button>
        </div>
      )}

      <label className="field-label" htmlFor="preset-select">
        Sample record or custom FHIR Bundle
      </label>
      <select
        id="preset-select"
        value={state.presetId}
        onChange={(e) => state.selectPreset(e.target.value)}
      >
        <optgroup label="Universal baseline (fhir-generic · R4–R6)">
          {GENERIC_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title} ({p.name})
            </option>
          ))}
          <option value={CUSTOM_ID}>Custom FHIR Bundle (paste R4–R6 JSON)</option>
        </optgroup>
        {DOMAIN_PRESET_GROUPS.map((group) => (
          <optgroup key={group.id} label={group.label}>
            {group.presets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title} — {d.codecName}/{d.sampleName}
              </option>
            ))}
          </optgroup>
        ))}
      </select>

      <p
        className={showPresetSummaryWell ? "tonal-well preset-desc" : "preset-desc is-sr-only"}
        id="preset-desc"
      >
        {presetDesc}
      </p>

      {detection?.kind === "match" && (
        <div id="from-bundle-suggest" className="from-bundle-suggest">
          <div className="from-bundle-suggest-copy">
            <p className="from-bundle-suggest-title">
              Detected <strong>{detection.processor.igLabel}</strong> — switch to{" "}
              <code>{detection.processor.codecName}</code>?
            </p>
            <p className="from-bundle-suggest-desc">
              {isV3OpenWorldPocketCard(detection.processor.codecName)
                ? "Supports lossless open-world encoding when it fits your QR budget, or explicit closed-profile projection with risk-ordered trimming."
                : "Projects this FHIR Bundle into a compact specialty card locally and flags any unmapped clinical items."}
            </p>
          </div>
          <button
            type="button"
            className="small primary"
            id="run-from-bundle-btn"
            onClick={() => state.projectToDomain(detection.processor.codecName)}
          >
            Convert to {detection.processor.codecName} →
          </button>
        </div>
      )}

      {detection?.kind === "blocked" && (
        <div id="from-bundle-suggest" className="from-bundle-suggest is-blocked">
          <div className="from-bundle-suggest-copy">
            <p className="from-bundle-suggest-title">
              Keeping <code>fhir-generic</code>
            </p>
            <p className="from-bundle-suggest-desc">
              Cannot convert to a single-patient specialty codec: {detection.reason}. Keeping{" "}
              <code>fhir-generic</code>, which preserves all Patient entries and references as-is.
            </p>
          </div>
        </div>
      )}

      {showReceipt && pr && (
        <div id="from-bundle-receipt" className="from-bundle-receipt">
          <div className="from-bundle-receipt-head">
            <div>
              <strong>
                Converted for <code>{pr.codecName}</code>
              </strong>{" "}
              <span className="note">
                ({countFmt.format(pr.mappedEntries)}/{countFmt.format(pr.sourceEntries)} entries
                mapped)
              </span>
            </div>
            {state.projectedFromFhirJson && (
              <button
                type="button"
                className="small"
                id="back-to-fhir-btn"
                onClick={() => state.revertProjection()}
              >
                Back to custom FHIR JSON
              </button>
            )}
          </div>
          <div className="from-bundle-receipt-badges">
            {pr.clinicalUnmapped.length === 0 ? (
              <span className="mono-chip is-emerald">✓ 0 clinical items unmapped</span>
            ) : (
              <span className="mono-chip is-amber">
                ! {countFmt.format(pr.clinicalUnmapped.length)} clinical{" "}
                {pr.clinicalUnmapped.length === 1 ? "item" : "items"} unmapped
              </span>
            )}
          </div>
          {pr.clinicalUnmapped.length > 0 && (
            <ul className="from-bundle-unmapped-list">
              {pr.clinicalUnmapped.slice(0, 12).map((u, idx) => (
                <li key={idx}>
                  <code>
                    {u.resourceType}
                    {u.path ? `.${u.path}` : ""}
                  </code>{" "}
                  — {u.reason}
                  {u.summary && <span className="note"> ({u.summary})</span>}
                </li>
              ))}
              {pr.clinicalUnmapped.length > 12 && (
                <li className="note">
                  …and {countFmt.format(pr.clinicalUnmapped.length - 12)} more unmapped items.
                </li>
              )}
            </ul>
          )}
          {pr.structuralIgnored.length > 0 && (
            <details className="from-bundle-ignored quiet-disclosure">
              <summary>
                {countFmt.format(pr.structuralIgnored.length)} structural FHIR{" "}
                {pr.structuralIgnored.length === 1 ? "item" : "items"} skipped
              </summary>
              <ul>
                {pr.structuralIgnored.slice(0, 15).map((ig, idx) => (
                  <li key={idx}>
                    <code>
                      {ig.resourceType}
                      {ig.path ? `.${ig.path}` : ""}
                    </code>{" "}
                    — {ig.reason}
                  </li>
                ))}
                {pr.structuralIgnored.length > 15 && (
                  <li className="note">
                    …and {countFmt.format(pr.structuralIgnored.length - 15)} more structural items.
                  </li>
                )}
              </ul>
            </details>
          )}
        </div>
      )}

      {!dom && !isShlOnlyPreset && (
        <div id="generic-only-controls" className="tonal-well toggle-well compose-merkle-controls">
          <div className="compose-control-row">
            <span className="field-label" style={{ margin: 0 }}>
              Encoder engine
            </span>
            <div className="seg-track" role="radiogroup" aria-label="Encoder engine">
              <button
                type="button"
                role="radio"
                className={`seg-pill${state.encodingEngine === "legacy" ? " is-active" : ""}`}
                aria-checked={state.encodingEngine === "legacy"}
                onClick={() => state.setEncodingEngine("legacy")}
              >
                Generic v3 (fhir-generic)
              </button>
              <button
                type="button"
                role="radio"
                className={`seg-pill${state.encodingEngine === "merkle" ? " is-active" : ""}`}
                aria-checked={state.encodingEngine === "merkle"}
                onClick={() => state.setEncodingEngine("merkle")}
              >
                FHIR Codec (fhir)
              </button>
            </div>
          </div>

          {state.encodingEngine === "merkle" && MERKLE_COMPOSE_CONFIG.manifests.length > 0 && (
            <div className="compose-manifest-picker">
              <label className="field-label" htmlFor="merkle-manifest-select">
                Pack
              </label>
              <div className="compose-manifest-row">
                <select
                  id="merkle-manifest-select"
                  value={state.merkleManifestDomain}
                  onChange={(e) => state.setMerkleManifestDomain(e.target.value)}
                >
                  {MERKLE_COMPOSE_CONFIG.manifests.map((m) => (
                    <option key={m.domain} value={m.domain}>
                      {m.domain} ({m.id} · {fmtBytes(m.overlayBytes)} overlay)
                    </option>
                  ))}
                </select>
                <a
                  className="button small"
                  href={`../packs/inspector/#${encodeURIComponent(state.merkleManifestDomain)}`}
                >
                  Inspect pack →
                </a>
              </div>
              {/* Always present, so the line filling in after the first encode moves nothing below it. */}
              <p className="toggle-telemetry" style={{ marginTop: "0.35rem" }}>
                {out?.merkle ? (
                  <>
                    Manifest <code>{out.merkle.manifestId ?? out.merkle.manifestDomain}</code> ·{" "}
                    {out.merkle.networkFetches} fetched / {out.merkle.cacheHits} cached (
                    {out.merkle.objectCount} MKV1 objects)
                  </>
                ) : state.codecBusy ? (
                  "Fetching the Pack's pieces…"
                ) : (
                  "\u00a0"
                )}
              </p>
            </div>
          )}

          <div className="compose-control-row" style={{ marginTop: "0.65rem" }}>
            <span className="field-label" style={{ margin: 0 }}>
              Bundle preparation (<code>prepare()</code>)
            </span>
            <div className="seg-track" role="radiogroup" aria-label="Bundle preparation mode">
              <button
                type="button"
                role="radio"
                className={`seg-pill${state.prepareMode === "verbatim" ? " is-active" : ""}`}
                aria-checked={state.prepareMode === "verbatim"}
                onClick={() => state.setPrepareMode("verbatim")}
              >
                Verbatim (byte-exact)
              </button>
              <button
                type="button"
                role="radio"
                className={`seg-pill${state.prepareMode === "prepared" ? " is-active" : ""}`}
                aria-checked={state.prepareMode === "prepared"}
                onClick={() => state.setPrepareMode("prepared")}
              >
                Prepared (compact refs)
              </button>
            </div>
          </div>

          {state.prepareMode === "prepared" && (
            <div className="compose-prepare-checks">
              <label className="toggle-row" id="rewrite-toggle-wrap">
                <input
                  type="checkbox"
                  id="rewrite-toggle"
                  className="toggle-switch"
                  checked={!state.preserveIds}
                  onChange={(e) => state.setPreserveIds(!e.target.checked)}
                />
                <span className="toggle-copy">
                  <strong className="toggle-title">
                    Compact internal references (<code>resource:#</code>) &amp; strip top-level IDs
                  </strong>
                </span>
              </label>

              <label className="toggle-row">
                <input
                  type="checkbox"
                  id="strip-empty-meta-toggle"
                  className="toggle-switch"
                  checked={state.stripEmptyMeta}
                  onChange={(e) => state.setStripEmptyMeta(e.target.checked)}
                />
                <span className="toggle-copy">
                  <strong className="toggle-title">
                    Strip empty <code>meta: {"{}"}</code> objects
                  </strong>
                </span>
              </label>

              <label className="toggle-row">
                <input
                  type="checkbox"
                  id="strip-narratives-toggle"
                  className="toggle-switch"
                  checked={state.stripGeneratedNarratives}
                  onChange={(e) => state.setStripGeneratedNarratives(e.target.checked)}
                />
                <span className="toggle-copy">
                  <strong className="toggle-title">
                    Strip auto-generated narratives (<code>status: "generated"</code>)
                  </strong>
                </span>
              </label>
            </div>
          )}

          {/* Always one line (the list opens on demand), so the report arriving after the first encode, or
              vanishing while the JSON is mid-edit and invalid, does not move the editor below it. */}
          {out?.thinningReport && !state.jsonError ? (
            <details className="prepare-report" id="prepare-metrics" aria-label="Preparation and thinning report">
              <summary>
                <span className="thinning-report-title">
                  {out.thinningReport.mode === "verbatim"
                    ? "Verbatim passthrough"
                    : out.thinningReport.mode === "thinned"
                      ? "Prepared & thinned report"
                      : "Preparation report"}
                </span>
                {out.thinningReport.savedBytes > 0 ? (
                  <span className="mono-chip is-emerald">
                    {fmtBytes(out.thinningReport.originalBytes)} → {fmtBytes(out.thinningReport.preparedBytes)} (−
                    {countFmt.format(out.thinningReport.savedBytes)} B)
                  </span>
                ) : (
                  <span className="mono-chip">
                    {fmtBytes(out.thinningReport.preparedBytes)} · 0 mutations
                  </span>
                )}
              </summary>

              {out.thinningReport.changes.length > 0 ? (
                <ul className="thinning-report-list">
                  {out.thinningReport.changes.map((c, idx) => (
                    <li key={`${c.category}-${idx}`}>
                      <strong>{c.action}</strong> ({countFmt.format(c.count)}) — {c.reason}
                      {c.preservedCount ? (
                        <span className="note"> · {countFmt.format(c.preservedCount)} preserved</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="toggle-telemetry" style={{ margin: "0.25rem 0 0" }}>
                  Original <code>fullUrl</code>, <code>resource.id</code>, <code>meta</code>, and narratives preserved verbatim.
                </p>
              )}
            </details>
          ) : (
            // The same disclosure, closed and inert, so it has exactly the report's height.
            <details className="prepare-report is-pending" id="prepare-metrics" aria-hidden="true">
              <summary onClick={(e) => e.preventDefault()} tabIndex={-1}>
                <span className="thinning-report-title">Preparation report</span>
                <span className="mono-chip">{state.jsonError ? "fix the JSON to see it" : "…"}</span>
              </summary>
            </details>
          )}
        </div>
      )}

      {!isShlOnlyPreset && (
        <div id="editor-controls" className="editor-controls">
          {/* One status line, always present: what is being encoded and from where, or what the encoder is
              doing right now, with Reset when there is something to reset. Nothing below it moves as you type. */}
          <div className="mode-strip" id="reset-preset-wrap">
            <span className="note mode-strip-text" id="reset-preset-note" role="status">
              {state.codecBusy && !state.budgetBusy ? (
                state.codecBusy
              ) : !canReset ? (
                <>
                  Sample record — encoding live with <code>{dom?.codecName ?? "fhir-generic"}</code>.
                </>
              ) : dom ? (
                state.loadedExternalSample ? (
                  <>
                    Loaded <code>{state.loadedExternalSample.sample}</code> from Viewer — encoding live with{" "}
                    <code>{dom.codecName}</code>.
                  </>
                ) : (
                  <>
                    Edited locally — encoding live with <code>{dom.codecName}</code>.
                  </>
                )
              ) : (
                <>
                  Edited locally — encoding live with <code>fhir-generic</code>.
                </>
              )}
            </span>
            <button
              type="button"
              className="small"
              id="reset-preset-btn"
              onClick={() => state.resetPreset()}
              hidden={!canReset}
            >
              {dom && state.loadedExternalSample ? `Switch to ${dom.sampleName} sample` : "Reset to sample"}
            </button>
          </div>

          <details
            className="quiet-disclosure json-details"
            id="json-details"
            open={state.jsonOpen}
            onToggle={(e) => state.setJsonOpen(e.currentTarget.open)}
          >
            <summary id="json-summary">
              {dom ? `Edit raw ${dom.codecName} JSON` : "Edit raw FHIR Bundle JSON"}
            </summary>
            <div className="disclosure-body">
              <textarea
                id="json-editor"
                className="json-editor"
                spellCheck={false}
                aria-label={dom ? `${dom.codecName} JSON` : "FHIR Bundle JSON"}
                value={state.jsonText}
                onChange={(e) => state.setJsonText(e.target.value)}
              />
              {state.jsonError && (
                <div id="json-error" className="inline-error" role="alert">
                  {state.jsonError}
                </div>
              )}
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
