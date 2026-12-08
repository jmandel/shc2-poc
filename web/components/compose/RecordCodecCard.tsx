import { useMemo } from "react";
import { countFmt, fmtBytes } from "../../core/compose/format.ts";
import { detectFromBundleMatch, isV3OpenWorldPocketCard } from "../../core/compose/pipeline.ts";
import { DOMAIN_PRESET_GROUPS, GENERIC_PRESETS } from "../../core/compose/presets.ts";
import {
  CUSTOM_ID,
  DOMAIN_CODEC_COUNT,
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
      return <span className="tag tag-zstd">fhir-generic · Link-only</span>;
    }
    if (dom) {
      const liveBit =
        out?.compressionLabel === "domain-wasm"
          ? ` · WASM${out.wasmEncodeMs != null ? ` (${out.wasmEncodeMs} ms)` : ""}`
          : "";
      return <span className="tag tag-domain">{dom.codecName + liveBit}</span>;
    }
    const msBit =
      out?.compressionLabel === "zstd-wasm" && out.wasmEncodeMs != null
        ? ` (${out.wasmEncodeMs} ms)`
        : "";
    return <span className="tag tag-zstd">fhir-generic · v3{msBit}</span>;
  })();

  const presetDesc = (() => {
    if (dom) {
      return state.jsonDirty || linkMode === "summary-with-link"
        ? `Encoding live in your browser with ${dom.codecName} (${fmtBytes(out?.origFhirBytes ?? dom.fhirBytes)} FHIR Bundle).`
        : `${dom.subtitle} (${fmtBytes(dom.fhirBytes)} FHIR Bundle · ${countFmt.format(dom.entries)} entries).`;
    }
    if (gen) return gen.subtitle;
    return "Paste or edit any FHIR R4, R4B, R5, or R6 Bundle JSON below. Internal reference shortening and compression run locally in your browser.";
  })();

  const pr = state.projectionResult;
  const showReceipt = Boolean(pr && dom && dom.codecName === pr.codecName);

  return (
    <section className="control-card" aria-labelledby="step1-h">
      <div className="control-card-head">
        <h2 id="step1-h">
          <span className="step-num">1</span>Record &amp; Codec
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
              {p.name} — {p.title}
            </option>
          ))}
          <option value={CUSTOM_ID}>Custom FHIR Bundle (paste R4–R6 JSON)</option>
        </optgroup>
        {DOMAIN_PRESET_GROUPS.map((group) => (
          <optgroup key={group.id} label={group.label}>
            {group.presets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.codecName}/{d.sampleName} — {d.title}
              </option>
            ))}
          </optgroup>
        ))}
      </select>

      <p className="preset-desc" id="preset-desc">
        {presetDesc}
      </p>
      <p className="preset-help-note">
        Includes universal <code>fhir-generic</code> plus {DOMAIN_CODEC_COUNT} specialty clinical
        codecs — all encode locally and support linked records.
      </p>

      {detection?.kind === "match" && (
        <div id="from-bundle-suggest" className="from-bundle-suggest">
          <div className="from-bundle-suggest-copy">
            <p className="from-bundle-suggest-title">
              Detected <strong>{detection.processor.igLabel}</strong> — switch to the{" "}
              <code>{detection.processor.codecName}</code> codec?
            </p>
            <p className="from-bundle-suggest-desc">
              {isV3OpenWorldPocketCard(detection.processor.codecName)
                ? "Supports zero-coercion open-world lossless encoding when it fits your QR budget, or explicit closed-profile projection with risk-ordered trimming and a bound linked record."
                : "Converts this FHIR Bundle into a much smaller card locally and flags any clinical items that couldn't be mapped."}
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
              <span className="tag tag-zstd">✓ 0 clinical items unmapped</span>
            ) : (
              <span className="tag tag-raw">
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
            <details className="from-bundle-ignored">
              <summary>
                {countFmt.format(pr.structuralIgnored.length)} structural FHIR{" "}
                {pr.structuralIgnored.length === 1 ? "item" : "items"} skipped (generated
                narratives, server metadata, derived summaries)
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
        <div id="generic-only-controls">
          <label className="check-row" id="rewrite-toggle-wrap">
            <input
              type="checkbox"
              id="rewrite-toggle"
              checked={!state.preserveIds}
              onChange={(e) => state.setPreserveIds(!e.target.checked)}
            />
            <span className="check-row-text">
              <strong>
                Shorten internal URLs and IDs (<code>resource:#</code>)
              </strong>
              <small>
                Shrinks Bundle size without changing clinical data. Uncheck to keep original{" "}
                <code>fullUrl</code>, <code>resource.id</code>, and references.
              </small>
            </span>
          </label>
          {out && !state.jsonError && (
            <div className="metrics-pills" id="prepare-metrics">
              {out.preparedJsonBytes > 0 && (
                <span className="metric-pill">
                  Prepared JSON <strong>{countFmt.format(out.preparedJsonBytes)} B</strong>
                </span>
              )}
              <span className="metric-pill">
                Rewritten refs <strong>{countFmt.format(out.prepareStats.rewrittenRefs)}</strong>
              </span>
              <span className="metric-pill">
                Stripped IDs <strong>{countFmt.format(out.prepareStats.strippedIds)}</strong>
              </span>
              <span
                className={`metric-pill${out.prepareStats.savedBytes > 0 ? " is-saved" : ""}`}
              >
                Rewrite saved{" "}
                <strong>
                  {out.prepareStats.savedBytes > 0
                    ? `${countFmt.format(out.prepareStats.savedBytes)} B`
                    : "0 B"}
                </strong>
              </span>
            </div>
          )}
        </div>
      )}

      {!isShlOnlyPreset && (
        <div id="editor-controls">
          {state.codecBusy && (
            <div className="codec-busy-note" id="codec-busy-note" role="status">
              {state.codecBusy}
            </div>
          )}

          {canReset && (
            <div className="mode-strip" id="reset-preset-wrap">
              <span className="note" id="reset-preset-note">
                {dom ? (
                  state.loadedExternalSample ? (
                    <>
                      Loaded <code>{state.loadedExternalSample.sample}</code> from Viewer —
                      encoding live with <code>{dom.codecName}</code>.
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
              >
                {dom && state.loadedExternalSample
                  ? `Switch to ${dom.sampleName} sample`
                  : "Reset to sample"}
              </button>
            </div>
          )}

          <details
            className="json-details"
            id="json-details"
            open={state.jsonOpen}
            onToggle={(e) => state.setJsonOpen(e.currentTarget.open)}
          >
            <summary id="json-summary">
              {dom ? `Inspect or edit ${dom.codecName} JSON` : "Inspect or edit FHIR Bundle JSON"}
            </summary>
            <div>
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
