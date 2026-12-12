import { preloadChecks } from "./ClinicalChecks.tsx";
import { useState } from "react";
import { catalog, release, selectPacks } from "../../../src/pack-catalog.ts";
import { currentReader, installReader, removeReader } from "../../core/viewer/load.ts";

const uses = catalog.packs.map((p) => p.name).sort();
const count = new Intl.NumberFormat("en-US");

export function OfflineReader() {
  const request =
    typeof location === "undefined" ? null : new URLSearchParams(location.search).get("offline");
  const [reader, setReader] = useState(currentReader);
  const [selected, setSelected] = useState(reader?.uses ?? uses.filter((name) => name === request));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { packs } = selectPacks(selected);
  async function install() {
    setBusy(true);
    setError("");
    try {
      await preloadChecks();
      setReader(await installReader(selected));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="offline-reader" open={request !== null || !!reader}>
      <summary>
        Offline reader ·{" "}
        {reader ? "Base + " + reader.packs.length + " shared Packs ready" : "Choose Packs to preload"}
      </summary>
      <p className="note">
        Preload the decoder and verified Pack files and clinical definitions for this tab. The reader will use only those files until
        you turn off offline decoding or reload. Issuer checks and linked records may still need a connection.
      </p>
      <fieldset disabled={busy}>
        <legend>Shared Packs</legend>
        <div className="reader-options">
          {uses.map((use) => (
            <label key={use}>
              <input
                type="checkbox"
                value={use}
                checked={selected.includes(use)}
                onChange={(e) =>
                  setSelected(e.target.checked ? [...selected, use] : selected.filter((v) => v !== use))
                }
              />
              {use}{use === "ips-eu" ? " (includes ips-full)" : ""}
            </label>
          ))}
        </div>
        <button className="small" type="button" onClick={() => setSelected(uses)}>
          Select all
        </button>{" "}
        <button className="small" type="button" onClick={() => setSelected([])}>
          Base only
        </button>
      </fieldset>
      <p className="note">
        <a href={"../packs/releases/" + release + ".json"}>Catalog {release.slice(0, 8)}</a>
        {" · Base"}
        {packs.map((p) => " + " + p.name)}
      </p>
      <button id="install-reader" className="primary" type="button" disabled={busy} onClick={install}>
        {busy ? "Verifying files…" : "Preload & use offline"}
      </button>{" "}
      {reader && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            removeReader();
            setReader(null);
          }}
        >
          Resume online decoding
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {reader && (
        <p className="note" role="status" id="reader-ready">
          <strong>Ready · Base{reader.packs.map((name) => " + " + name)}</strong>
          {" · "}
          {reader.objects} verified objects · {count.format(reader.bytes)} B including decoder
        </p>
      )}
    </details>
  );
}
