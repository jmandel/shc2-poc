/**
 * plugins/index.ts — Single canonical barrel for all 14 FHIR-native clinical domain plugins.
 *
 * Every plugin conforms to the unified self-contained `ViewerPlugin` contract (`id`, `label`,
 * `canRender`, `render`, and optional scoped `css`).
 */
import { registerPlugin, type ViewerPlugin } from "../renderers.ts";
import { ipsSummaryPlugin } from "./ips-summary.ts";
import { visionRxPlugin } from "./vision-rx.ts";
import { ecgStripPlugin } from "./ecg-strip.ts";
import { cgmAgpPlugin } from "./cgm-agp.ts";
import { pgxCpicPlugin } from "./pgx-cpic.ts";
import { dentalChartPlugin } from "./dental-chart.ts";
import { bpSmbpPlugin } from "./bp-smbp.ts";
import { ciedImplantPlugin } from "./cied-implant.ts";
import { adiPolstPlugin } from "./adi-polst.ts";
import { insuranceCardPlugin } from "./insurance-card.ts";
import { eyeExamPlugin } from "./eye-exam.ts";
import { oncologyMcodePlugin } from "./oncology-mcode.ts";
import { growthChartPlugin } from "./growth-chart.ts";
import { geneticPedigreePlugin } from "./genetic-pedigree.ts";

export {
  ipsSummaryPlugin,
  visionRxPlugin,
  ecgStripPlugin,
  cgmAgpPlugin,
  pgxCpicPlugin,
  dentalChartPlugin,
  bpSmbpPlugin,
  ciedImplantPlugin,
  adiPolstPlugin,
  insuranceCardPlugin,
  eyeExamPlugin,
  oncologyMcodePlugin,
  growthChartPlugin,
  geneticPedigreePlugin,
};

/** All 14 FHIR-native clinical domain visualization plugins in canonical registration order. */
export const ALL_DOMAIN_PLUGINS: readonly ViewerPlugin[] = [
  ipsSummaryPlugin,
  ecgStripPlugin,
  cgmAgpPlugin,
  visionRxPlugin,
  dentalChartPlugin,
  pgxCpicPlugin,
  bpSmbpPlugin,
  ciedImplantPlugin,
  adiPolstPlugin,
  insuranceCardPlugin,
  eyeExamPlugin,
  oncologyMcodePlugin,
  growthChartPlugin,
  geneticPedigreePlugin,
] as const;

/** Register all 14 clinical domain visualization plugins in the viewer plugin registry. */
export function registerAllDomainPlugins(): void {
  for (const plugin of ALL_DOMAIN_PLUGINS) {
    registerPlugin(plugin);
  }
}
