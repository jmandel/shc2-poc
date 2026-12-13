import { selectWithPreparation, type SelectedContent, type Selection } from "./issuer.ts";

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
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: ((error: Error) => void) | undefined;
  let last: { json: string; selection: Selection; selected: SelectedContent } | undefined;

  function clear() {
    last = undefined;
    clearTimeout(timer);
    if (pending) {
      worker?.terminate();
      worker = undefined;
      pending(Error("Selection superseded"));
      pending = undefined;
    }
  }

  async function check({ jsonText: json, cardUse, recipe, order, mode }: Request): Promise<SelectedContent> {
    if (typeof window === "undefined" || typeof Worker === "undefined")
      return selectWithPreparation(json, { cardUse, recipe, order, mode });

    // A strict match passes either mode. Open-only content must be checked
    // again if the issuer requests strict mode.
    if (
      last &&
      last.json === json &&
      last.selection.cardUse === cardUse &&
      last.selection.recipe === recipe &&
      last.selection.order === order &&
      (last.selection.mode === mode || last.selected.stages.every((s) => s.assessment.match === "strict"))
    ) {
      return last.selected;
    }

    clear();
    const selection = { cardUse, recipe, order, mode };
    const current = (worker ??= startWorker());
    return new Promise((resolve, reject) => {
      pending = reject;
      const fail = (message: string) => {
        if (worker !== current) return;
        clearTimeout(timer);
        current.terminate();
        worker = undefined;
        pending = undefined;
        reject(Error(message));
      };
      current.onerror = current.onmessageerror = () => fail("Local card checks failed. Try again.");
      timer = setTimeout(() => fail("Local card checks timed out. Try again."), 90_000);
      current.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (worker !== current) return;
        pending = undefined;
        clearTimeout(timer);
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
