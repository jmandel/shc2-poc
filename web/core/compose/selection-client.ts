import { selectContent, type SelectedContent, type Selection } from "./issuer.ts";

type Request = Selection & { jsonText: string };
type Reply = { selected: SelectedContent } | { error: string };

// One client per Compose store. Only the most recent successful selection stays
// in memory. Never send the rest of the store (e.g. signing keys) to the worker.
export function createSelectionClient() {
  function startWorker() {
    const url = new URL("./issuer-worker.js", import.meta.url);
    // Tie this stable entrypoint to the same build as its shared, hashed chunks.
    url.searchParams.set("v", import.meta.url.split("/").pop()!);
    return new Worker(url, { type: "module" });
  }

  let worker: Worker | undefined;
  let pending: ((error: Error) => void) | undefined;
  let last: { json: string; selection: Selection; selected: SelectedContent } | undefined;

  function clear() {
    last = undefined;
    if (pending) {
      worker?.terminate();
      worker = undefined;
      pending(Error("Selection superseded"));
      pending = undefined;
    }
  }

  async function check({ jsonText: json, cardUse, recipe, mode }: Request): Promise<SelectedContent> {
    if (typeof window === "undefined" || typeof Worker === "undefined")
      return selectContent(json, { cardUse, recipe, mode });

    // A strict match passes either mode. Open-only content must be checked
    // again if the issuer requests strict mode.
    if (last && last.json === json && last.selection.cardUse === cardUse &&
        last.selection.recipe === recipe &&
        (last.selection.mode === mode || last.selected.assessment?.match === "strict")) {
      return last.selected;
    }

    clear();
    const selection = { cardUse, recipe, mode };
    const current = worker ??= startWorker();
    return new Promise((resolve, reject) => {
      pending = reject;
      current.onerror = current.onmessageerror = () => {
        if (worker !== current) return;
        current.terminate();
        worker = undefined;
        pending = undefined;
        reject(Error("Could not run the local card checks. Reload Compose and try again."));
      };
      current.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (worker !== current) return;
        pending = undefined;
        current.onmessage = null;
        current.onerror = current.onmessageerror = null;
        if ("error" in data) reject(Error(data.error));
        else {
          last = { json, selection, selected: data.selected };
          resolve(data.selected);
        }
      };
      current.postMessage({ json, selection });
    });
  }
  return { check, clear };
}
