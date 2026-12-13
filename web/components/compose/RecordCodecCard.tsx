import { countFmt, fmtBytes } from "../../core/compose/format.ts";
import { BASE, GENERIC, namedUses, recipesFor } from "../../core/compose/issuer.ts";
import { useState } from "react";
import { parseLex } from "../../../tools/rigidity/json-lex.ts";
import { encodeWithPack } from "../../core/compose/pipeline.ts";
import type { ComposedOutput } from "../../core/compose/state.ts";
import { bundleJson, writeLex } from "../../../src/bundle-json.ts";
import { DOMAIN_PRESET_GROUPS, GENERIC_PRESETS } from "../../core/compose/presets.ts";
import {
  CUSTOM_ID,
  effectiveLinkMode,
  findDomainPreset,
  findGenericPreset,
} from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";

function SelectionComparison({ out }: { out: ComposedOutput }) {
  const bytes = (n: number) => countFmt.format(n) + " B";
  const meta = out.merkle!;
  const selected = out.selected!;
  const source = useComposeStore((s) => s.jsonText);
  const [rows, setRows] = useState<[string, number][]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function measure() {
    setBusy(true);
    setError("");
    try {
      const envelope = parseLex(meta.inputJson);
      if (envelope.k !== "obj") throw Error("Missing Bundle envelope");
      const earlier: [string, string][] = [["Source", bundleJson(source)]];
      if (selected.orderedText && selected.changes.length) earlier.push(["Ordered", selected.orderedText]);
      const result: [string, number][] = [];
      for (const [label, text] of earlier) {
        envelope.v.set("bundle", parseLex(text));
        const encoded = await encodeWithPack(
          writeLex(envelope),
          meta.manifestDomain === BASE ? null : meta.manifestHash,
        );
        result.push([label, encoded.bytes.length]);
      }
      result.push([selected.changes.length ? "Thinned" : "Ordered", out.payloadBytes]);
      setRows(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="issuer-changes">
      <strong>Payload before authentication</strong>
      {selected.stages.map((s, i) => (
        <p key={i}>
          {s.step} · {countFmt.format(s.entries)} entries · {s.assessment.match}
        </p>
      ))}
      <button
        type="button"
        className="small"
        id="compare-selection"
        disabled={busy || !!rows.length}
        onClick={measure}
      >
        {busy ? "Measuring…" : "Compare before and after"}
      </button>
      <div role="status" id="selection-sizes">
        {error}
        {rows.map(([label, n], i) => (
          <p key={label}>
            {label} · <strong>{bytes(n)}</strong> SH2
            {i > 0 && (
              <>
                {" "}
                ·{" "}
                {n === rows[i - 1]![1]
                  ? "same size"
                  : bytes(Math.abs(n - rows[i - 1]![1])) + (n > rows[i - 1]![1] ? " larger" : " smaller")}
              </>
            )}
          </p>
        ))}
      </div>
      <p className="note">
        Compare payloads with the same Pack and link. Only the selected Bundle goes to the signing step.
      </p>
    </div>
  );
}

export function RecordCodecCard() {
  const state = useComposeStore((s) => s);
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const isShlOnlyPreset = Boolean(gen?.shlinkOnly);
  const linkMode = effectiveLinkMode(state);
  const out = state.output;

  const canReset = (dom || gen) && state.jsonDirty;
  const imported = state.pendingExternalSample ?? state.loadedExternalSample;
  const use = state.cardUse;
  const recipes = recipesFor(use);
  const selected = out?.selected;
  const assessment = selected?.assessment;
  const packDomain = state.merkleManifestDomain;
  const packName = packDomain === BASE ? "Base" : packDomain;
  const compressionTag = (() => {
    if (linkMode === "link-only") return <span className="mono-chip is-emerald">fhir · link-only</span>;
    const msBit =
      out?.compressionLabel === "merkle-wasm" && out.wasmEncodeMs != null ? ` · ${out.wasmEncodeMs} ms` : "";
    return (
      <span className="mono-chip is-emerald">{`fhir · ${
        packDomain === "a0-baseline" ? "Base Pack" : packDomain
      }${msBit}`}</span>
    );
  })();

  return (
    <section className="control-card" aria-labelledby="step1-h">
      <div className="control-card-head">
        <h2 id="step1-h">
          <span className="step-kicker">1 ·</span> Select &amp; check the record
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
        value={imported ? "imported" : state.presetId}
        onChange={(e) => state.selectPreset(e.target.value)}
      >
        {imported && (
          <option value="imported" disabled>
            {imported.codec}/{imported.sample}
          </option>
        )}
        <optgroup label="Generic FHIR · R4–R6">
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

      {dom && !state.jsonDirty && (
        <p className="note preset-desc" id="preset-desc">
          {dom.subtitle} · {fmtBytes(dom.fhirBytes)} · {countFmt.format(dom.entries)} entries
        </p>
      )}
      {linkMode !== "link-only" && (
        <>
          <div className="issuer-row">
            <div>
              <label className="field-label" htmlFor="card-use">
                Card type
              </label>
              <select id="card-use" value={use} onChange={(e) => state.setCardUse(e.target.value)}>
                <option value={GENERIC}>Generic FHIR</option>
                {namedUses.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </div>
            {use !== GENERIC && (
              <div>
                <label className="field-label" htmlFor="card-mode">
                  Required conformance
                </label>
                <select
                  id="card-mode"
                  value={state.mode}
                  onChange={(e) => state.setMode(e.target.value === "strict" ? "strict" : "open")}
                >
                  <option value="open">Open · allow extras</option>
                  <option value="strict">Strict · closed shape</option>
                </select>
              </div>
            )}
          </div>
          <p className="note" id="shape-result" role="status">
            {use === GENERIC ? (
              "Any FHIR Bundle. No specialty claim."
            ) : assessment ? (
              <>
                <strong>
                  {assessment.match === "strict" ? "Matches both shapes." : "Matches the open shape."}
                </strong>{" "}
                {assessment.match === "open" &&
                  "Outside strict rules · " + assessment.strictIssues.join(", ") + ". "}
                These checks assume valid R4 data.
              </>
            ) : (
              "The open and strict shapes share the same required core."
            )}
            {use !== GENERIC && <a href={`../profiles/#${use}`}> Review both profiles →</a>}
          </p>
          {!!selected?.guidance.length && (
            <aside id="compact-guidance" className="issuer-changes">
              <strong>Suggestions for the source mapping</strong>
              {selected.guidance.map((hint) => (
                <p key={hint.id}>{hint.message}</p>
              ))}
              <p className="note">Advisory only. No changes applied.</p>
            </aside>
          )}
          {use === "cycle-log" && (
            <>
              <label className="field-label" htmlFor="issuer-order">
                Entry order before thinning
              </label>
              <select
                id="issuer-order"
                value={state.order?.addresses ?? ""}
                onChange={(e) =>
                  state.setOrder(
                    e.target.value === ""
                      ? null
                      : {
                          incidental: true,
                          addresses: e.target.value === "stable" ? "stable" : "resource-index",
                        },
                  )
                }
              >
                <option value="">Keep original order</option>
                <option value="resource-index">Order a copy · resource:N by position</option>
                <option value="stable">Order a copy · stable absolute URLs</option>
              </select>
              <p className="note">
                Choose a copy only if this unsigned collection has incidental order and you know its
                addressing convention. <a href="../build/codec/cycle-order/">Cycle order v1</a>
              </p>
              {selected?.ordering && (
                <div className="issuer-changes" id="ordering-receipt">
                  <strong>
                    {selected.ordering.moves} entries moved · {selected.ordering.rewrites.length} addresses
                    rewritten
                  </strong>
                  <p>Verified {selected.ordering.referencesChecked} references. All entries kept.</p>
                  <details className="quiet-disclosure">
                    <summary>Inspect moves and address changes</summary>
                    <pre>{JSON.stringify(selected.ordering, null, 2)}</pre>
                  </details>
                  <details className="quiet-disclosure">
                    <summary>Inspect ordered Bundle</summary>
                    <pre>{bundleJson(selected.orderedText!, true)}</pre>
                  </details>
                </div>
              )}
            </>
          )}
          {recipes.length > 0 && (
            <>
              <label className="field-label" htmlFor="issuer-recipe">
                Optional thinning
              </label>
              <select
                id="issuer-recipe"
                value={state.recipe ?? ""}
                onChange={(e) => state.setRecipe(e.target.value === "" ? null : Number(e.target.value))}
              >
                <option value="">Keep all content</option>
                {recipes.map((steps, i) => (
                  <option key={i} value={i} disabled={state.recipe === null && assessment?.match === "open"}>
                    {steps.map((step) => step.id.replaceAll("-", " ")).join(" + ")}
                  </option>
                ))}
              </select>
              {state.recipe !== null && selected && (
                <div className="issuer-changes" role="status">
                  <strong>
                    {selected.changes.length ? "Reassessed after thinning" : "No content changed"}
                  </strong>
                  {selected.changes.map((c) => (
                    <p key={c.step}>{c.receipt}</p>
                  ))}
                  {[...new Set(selected.changes.flatMap(c => c.warnings ?? []))].map(warning => (
                    <p key={warning} className="note">{warning}</p>
                  ))}
                  <details className="quiet-disclosure">
                    <summary>Inspect selected Bundle · {selected.entries} entries</summary>
                    <pre>{bundleJson(selected.text, true)}</pre>
                  </details>
                </div>
              )}
              <p className="note">
                {assessment?.match === "open" && state.recipe === null
                  ? "This Bundle can be issued in open mode. The demo recipes require strict input."
                  : "Demo recipes require strict input and can change or remove clinical data. Each runs on a copy. Editing the source clears the recipe."}
              </p>
            </>
          )}
        </>
      )}

      {out?.merkle && selected && (selected.ordering || selected.changes.length > 0) && (
        <SelectionComparison out={out} key={out.merkle.manifestDomain + ":" + state.order + ":" + state.recipe} />
      )}

      {state.jsonError && (
        <div id="json-error" className="inline-error" role="alert">
          {state.jsonError}
          {(state.order || state.recipe !== null) && (
            <button className="small" onClick={() => state.setOrder(null)}>
              Keep original Bundle
            </button>
          )}
          {state.jsonError.includes("Try again.") && (
            <button className="small" onClick={() => void state.recompute()}>
              Retry checks
            </button>
          )}
          {linkMode !== "link-only" && use !== GENERIC && (
            <button className="small" onClick={() => state.setCardUse(GENERIC)}>
              Use generic FHIR
            </button>
          )}
        </div>
      )}
      {!isShlOnlyPreset && (
        <div id="editor-controls" className="editor-controls">
          {/* One status line, always present: what is being encoded and from where, or what the encoder is
              doing right now, with Reset when there is something to reset. Nothing below it moves as you type. */}
          <div className="mode-strip" id="reset-preset-wrap">
            <span className="note mode-strip-text" id="reset-preset-note" role="status">
              {state.codecBusy ||
                (linkMode === "link-only"
                  ? "The inline Bundle is excluded."
                  : state.jsonError
                    ? "Card withheld"
                    : (state.order || state.recipe !== null ? "Selected copy · " : "Source Bundle · ") +
                      packName +
                      " Pack")}
            </span>
            <button
              type="button"
              className="small"
              id="reset-preset-btn"
              onClick={() => state.resetPreset()}
              hidden={!canReset}
            >
              {dom && state.loadedExternalSample ? `Load ${dom.sampleName}` : "Reset to sample"}
            </button>
          </div>

          <details
            className="quiet-disclosure json-details"
            id="json-details"
            open={state.jsonOpen}
            onToggle={(e) => state.setJsonOpen(e.currentTarget.open)}
          >
            <summary id="json-summary">Edit source Bundle JSON</summary>
            <div className="disclosure-body">
              <textarea
                id="json-editor"
                className="json-editor"
                spellCheck={false}
                aria-label={dom ? `${dom.codecName} JSON` : "FHIR Bundle JSON"}
                value={state.jsonText}
                onChange={(e) => state.setJsonText(e.target.value)}
              />
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
