import { groupCosts, qrBoundary } from "../../core/compose/explain.ts";
import { bundleJson, writeLex } from "../../../src/bundle-json.ts";
import { parseLex } from "../../../tools/rigidity/json-lex.ts";
import type { MerkleBreakdown } from "../../../src/merkle-wasm.ts";
import { useState } from "react";
import { catalog, release, selectPacks } from "../../../src/pack-catalog.ts";
import { qrVersionForBytes } from "../../../src/transport.ts";
import { countFmt } from "../../core/compose/format.ts";
import { BASE, GENERIC, packFor } from "../../core/compose/issuer.ts";
import { encodeWithPack } from "../../core/compose/pipeline.ts";
import { effectiveLinkMode, type ComposedOutput } from "../../core/compose/state.ts";
import { useComposeStore } from "../../stores/compose-store.ts";

const packName = (name: string) => (name === BASE ? "Base" : name);
const packNames = [BASE, ...catalog.packs.map((p) => p.name)];
const bytes = (n: number) => countFmt.format(n) + " B";

function Boundary({ out }: { out: ComposedOutput }) {
  const { current, remaining, target, save } = qrBoundary(out.cardBytes.length, out.qrPrefix);
  return (
    <p className="note" id="qr-boundary">
      {current ? (
        <>
          <strong>V{current}-L</strong> has {bytes(remaining)} left.{" "}
        </>
      ) : (
        <strong>Beyond one QR. </strong>
      )}
      {target > 0 && (
        <>
          V{target}-L needs {bytes(save)} less.{" "}
        </>
      )}
      Includes this viewer URL and selected authentication.
    </p>
  );
}

function CostTable({ data }: { data: MerkleBreakdown }) {
  const [view, setView] = useState<"path" | "kind">("kind");
  const { groups, rounding, total } = groupCosts(data, view);
  const bits = (n: number) => n.toLocaleString("en", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  return (
    <details className="quiet-disclosure" id="stream-costs">
      <summary>Explore the compressed stream · {bytes(data.totalBytes - data.headerBytes)}</summary>
      <p className="note">
        Each symbol contributes once, based on its predicted probability. The final adjustment reconciles
        these ideal costs with the measured stream. Values below are rounded for display.
      </p>
      <label className="field-label" htmlFor="cost-grouping">
        Group the same bits by
      </label>
      <select
        id="cost-grouping"
        value={view}
        onChange={(e) => setView(e.target.value === "kind" ? "kind" : "path")}
      >
        <option value="kind">Coding operation</option>
        <option value="path">FHIR path</option>
      </select>
      <div className="cost-table" tabIndex={0} role="region" aria-label="Coding costs">
        <table>
          <thead>
            <tr>
              <th scope="col">{view === "kind" ? "Operation" : "Path"}</th>
              <th scope="col">Bits</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(([label, n]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{bits(n)}</td>
              </tr>
            ))}
            <tr>
              <th scope="row">Framing and rounding</th>
              <td>{bits(rounding)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Stream total</th>
              <td>{bits(total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </details>
  );
}

function SelectionComparison({ out }: { out: ComposedOutput }) {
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
      <strong>Selection before authentication</strong>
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

function Explain({ out, preferred }: { out: ComposedOutput; preferred: string }) {
  const meta = out.merkle!;
  const data = meta.breakdown;
  const total = out.cardBytes.length;
  const wrapper = total - out.payloadBytes;
  const rows: [string, number][] = [
    ["Envelope, codec ID & check", wrapper],
    ["SH2 header", data?.headerBytes ?? meta.headerBytes],
    ...((data
      ? [
          ["Structure & values", data.arithBytes],
          ["Literal text", data.textBytes],
          ["Raw data", data.rawBytes],
        ]
      : [["Compressed content", out.payloadBytes - meta.headerBytes]]) as [string, number][]),
  ];
  const attempts = data ? data.predictionHits + data.predictionMisses : 0;
  const others = packNames.filter((n) => n !== meta.manifestDomain);
  const [other, setOther] = useState(preferred === meta.manifestDomain ? others[0]! : preferred);
  const [measurement, setMeasurement] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function compare() {
    setBusy(true);
    setError("");
    try {
      const hash = catalog.packs.find((p) => p.name === other)?.hash ?? null;
      const result = await encodeWithPack(meta.inputJson, hash);
      setMeasurement(wrapper + result.bytes.length);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const qr =
    measurement === undefined
      ? null
      : qrVersionForBytes(measurement, {
          prefix: out.qrPrefix,
        });
  return (
    <div className="compression-explain">
      <div className="explain-totals">
        {out.selected && (
          <span>
            Bundle <strong>{bytes(out.origFhirBytes)}</strong>
          </span>
        )}
        <span>
          SH2 <strong>{bytes(out.payloadBytes)}</strong>
        </span>
        <span>
          Card <strong>{bytes(total)}</strong>
        </span>
      </div>
      <Boundary out={out} />
      {out.selected && (out.selected.ordering || out.selected.changes.length > 0) && (
        <SelectionComparison out={out} />
      )}
      {rows.map(
        ([label, n]) =>
          n > 0 && (
            <div key={label} className="explain-row">
              <span>{label}</span>
              <span className="explain-track">
                <span style={{ width: (n * 100) / total + "%" }} />
              </span>
              <strong>{bytes(n)}</strong>
            </div>
          ),
      )}
      {data && (
        <p className="note">
          The codec writes one range-coded stream. The chart attributes bytes to the phase that emitted them,
          including termination bytes in the last phase.
        </p>
      )}
      {!!data?.costs?.length && <CostTable data={data} />}
      {data && attempts > 0 && !data.costs?.length && (
        <p className="note">
          <strong>
            {countFmt.format(data.predictionHits)} of {countFmt.format(attempts)} predictions matched.
          </strong>{" "}
          {countFmt.format(data.predictionMisses)} escapes let other values through. Estimated prediction cost
          in the arithmetic stream was {data.predictionBits.toFixed(1)} bits, including{" "}
          {data.escapeBits.toFixed(1)} bits for escapes.
        </p>
      )}
      <p className="note">
        {meta.objectCount} verified Pack objects · {meta.cacheHits} cached · {bytes(meta.bytesFetched)}{" "}
        fetched.
        {out.linkedRecord && " The embedded link shares the same stream."}
      </p>
      {out.selected && (
        <details className="quiet-disclosure">
          <summary>Experiment with another Pack</summary>
          <p className="note">Measure the same content once with another Pack. The card stays unchanged.</p>
          <div className="issuer-row">
            <select
              id="compare-pack"
              aria-label="Compare with"
              value={other}
              disabled={busy}
              onChange={(e) => {
                setOther(e.target.value);
                setMeasurement(undefined);
                setError("");
              }}
            >
              {others.map((name) => (
                <option key={name} value={name}>
                  {packName(name)}
                </option>
              ))}
            </select>
            <button type="button" id="compare-button" className="small" disabled={busy} onClick={compare}>
              {busy ? "Measuring…" : "Compare"}
            </button>
          </div>
          <p className="note" role="status" id="comparison-result">
            {error ||
              (measurement !== undefined && (
                <>
                  <strong>
                    {packName(other)} · {bytes(measurement)}
                  </strong>{" "}
                  · {qr ? "V" + qr + "-L" : "exceeds V40-L"} ·{" "}
                  {measurement === total
                    ? "same size"
                    : bytes(Math.abs(measurement - total)) +
                      (measurement > total ? " larger" : " smaller")}{" "}
                  than the current card.
                </>
              ))}
          </p>
        </details>
      )}
    </div>
  );
}

export function ExplainCard() {
  const state = useComposeStore((s) => s);
  const linkOnly = effectiveLinkMode(state) === "link-only";
  const use = linkOnly ? GENERIC : state.cardUse;
  const preferred = packFor(use);
  const name = linkOnly ? BASE : state.merkleManifestDomain;
  const offline =
    name === BASE || selectPacks(preferred === BASE ? [] : [preferred]).packs.some((p) => p.name === name);
  return (
    <section className="control-card" id="explain" aria-labelledby="explain-h">
      <div className="control-card-head">
        <h2 id="explain-h">
          <span className="step-kicker">2 ·</span> Explain compression
        </h2>
        <a className="note" href={"../packs/releases/" + release + ".json"}>
          Catalog {release.slice(0, 8)}
        </a>
      </div>
      <div className="issuer-row">
        <select
          id="merkle-manifest-select"
          aria-label="Compression Pack"
          value={name}
          disabled={linkOnly}
          onChange={(e) => state.setMerkleManifestDomain(e.target.value)}
        >
          {packNames.map((n) => (
            <option value={n} key={n}>
              {packName(n)}
              {preferred === n ? " · recommended" : ""}
            </option>
          ))}
        </select>
        <a className="button small" href={"../packs/inspector/#" + name}>
          Inspect Pack →
        </a>
      </div>
      <p className="note">
        {offline
          ? "Covered by readers that preload " + packName(preferred) + "."
          : "Readers need this additional Pack to decode offline."}{" "}
        <a href={"../view/?offline=" + encodeURIComponent(name)}>Configure a reader</a>
      </p>
      {state.output?.merkle && <Explain out={state.output} preferred={preferred} />}
    </section>
  );
}
