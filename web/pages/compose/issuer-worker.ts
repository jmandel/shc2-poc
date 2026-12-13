// The browser keeps at most one check in flight. A superseding edit terminates
// this worker, including a synchronous FHIRPath evaluation that is still busy.
import { selectWithPreparation, type Selection } from "../../core/compose/issuer.ts";

self.onmessage = async ({ data }: MessageEvent<{ json: string; selection: Selection }>) => {
  try {
    self.postMessage({ selected: await selectWithPreparation(data.json, data.selection) });
  } catch (error) {
    self.postMessage({ error: (error as Error).message });
  }
};
