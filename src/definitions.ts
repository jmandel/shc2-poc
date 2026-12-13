// Shared by the viewer, offline worker and release tests. Importing definitions
// does not load FHIRPath into the presentation thread.
import bp from "../cards/bp-smbp.json";
import cgm from "../cards/cgm-agp.json";
import cycle from "../cards/cycle-log.json";
import dental from "../cards/dental-chart.json";
import ecg from "../cards/ecg-strip.json";
import eye from "../cards/eye-exam.json";
import growth from "../cards/growth-chart.json";
import insurance from "../cards/insurance-card.json";
import ips from "../cards/ips-full.json";
import type { Shape } from "./card-shape.ts";

export const definitions: readonly Shape[] = [bp, cgm, cycle, dental, ecg, eye, growth, insurance, ips];
