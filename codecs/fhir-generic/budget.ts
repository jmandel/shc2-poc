import { budgetSteps } from "../../src/preparation.ts";
import type { FhirGenericInput } from "./types.ts";

export const BUDGET_STEPS = budgetSteps<FhirGenericInput>("fhir-generic");
