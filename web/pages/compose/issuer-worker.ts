// The browser keeps at most one check in flight. A superseding edit terminates
// this worker, including a synchronous FHIRPath evaluation that is still busy.
import { selectContent, type Selection } from "../../core/compose/issuer.ts";

self.onmessage = ({ data }: MessageEvent<{ json: string; selection: Selection }>) => {
  try {
    self.postMessage({ selected: selectContent(data.json, data.selection) });
  } catch (error) {
    self.postMessage({ error: (error as Error).message });
  }
};
