import { budgetSteps } from "../../src/preparation.ts";
import type { EcgStripCardContents } from "./types.ts";

export const BUDGET_STEPS = budgetSteps<EcgStripCardContents>("ecg-strip");
