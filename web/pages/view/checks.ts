import { clinicalReader } from "../../../src/clinical.ts";
import { definitions } from "../../../src/definitions.ts";

const inspect = clinicalReader(definitions);
self.onmessage = ({ data }) => self.postMessage(inspect(data));
