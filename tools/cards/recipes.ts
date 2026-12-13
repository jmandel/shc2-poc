import { portableStep } from "../../src/preparation.ts";
import type { ThinningStep } from "../../src/card-issuer.ts";

// Explicit demo alternatives for synthetic records. No automatic retries.
export function cycleWindow(days: number) {
  if (!Number.isSafeInteger(days) || days < 1) throw Error("Expected positive day count");
  return portableStep("cycle-log", "retain-last-days", { days }, "cycle-last-" + days + "-calendar-days");
}
const ecg = (id: string) => portableStep("ecg-strip", id);
const latestLabs = portableStep("ips-full", "keep-latest-lab-day");
const reduceRate = ecg("downsample-to-250hz");
export const recipes: Record<string, ThinningStep[][]> = {
  "ecg-strip": [[reduceRate], [ecg("downsample-half-rate")], [ecg("quantize-10uv"), reduceRate]],
  "cgm-agp": [[portableStep("cgm-agp", "thin-15m-uniform")]],
  "ips-full": [[latestLabs], [portableStep("ips-full", "keep-latest-per-vaccine"), latestLabs]],
  "cycle-log": [180, 90, 60, 30].map(cycleWindow).map((step) => [step]),
};
