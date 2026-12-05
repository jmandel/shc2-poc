import type { DentalChart, Surface, ToothFinding, ToothRestoration } from "./model.d.ts";
import { canonicalizeChart } from "./model.ts";

type SixNum = [number, number, number, number, number, number];
type SixBool = [boolean, boolean, boolean, boolean, boolean, boolean];

function b6(mask: string): SixBool {
  return [...mask].map((c) => c === "1") as SixBool;
}

/**
 * Sample 1: Healthy Adult
 * 28 present teeth, wisdom teeth #1/#16/#17/#32 missing, 1–3 mm pockets,
 * 2.4% BOP (4/168 sites), 3 small composite fillings.
 */
function buildHealthyAdult(): DentalChart {
  const missing = new Set([1, 16, 17, 32]);
  const probingByTooth: Record<number, SixNum> = {
    2: [3, 2, 3, 3, 2, 3],
    3: [3, 2, 3, 3, 2, 3],
    4: [3, 2, 2, 3, 2, 2],
    5: [2, 2, 2, 2, 2, 2],
    6: [2, 1, 2, 2, 1, 2],
    7: [2, 1, 2, 2, 1, 2],
    8: [2, 1, 2, 2, 1, 2],
    9: [2, 1, 2, 2, 1, 2],
    10: [2, 1, 2, 2, 1, 2],
    11: [2, 1, 2, 2, 1, 2],
    12: [2, 2, 2, 2, 2, 2],
    13: [2, 2, 3, 2, 2, 3],
    14: [3, 2, 3, 3, 2, 3],
    15: [3, 2, 3, 3, 2, 3],
    18: [3, 2, 3, 3, 2, 3],
    19: [3, 2, 3, 3, 2, 3],
    20: [2, 2, 3, 2, 2, 3],
    21: [2, 2, 2, 2, 2, 2],
    22: [2, 1, 2, 2, 1, 2],
    23: [2, 1, 2, 2, 1, 2],
    24: [2, 1, 1, 2, 1, 1],
    25: [2, 1, 1, 2, 1, 1],
    26: [2, 1, 2, 2, 1, 2],
    27: [2, 1, 2, 2, 1, 2],
    28: [2, 2, 2, 2, 2, 2],
    29: [3, 2, 2, 3, 2, 2],
    30: [3, 2, 3, 3, 2, 3],
    31: [3, 2, 3, 3, 2, 3],
  };
  const bopMap: Record<number, SixBool> = {
    2: b6("000001"),
    15: b6("000001"),
    18: b6("001000"),
    31: b6("001000"),
  };
  const restorations: Record<number, ToothRestoration[]> = {
    3: [{ kind: "composite", surfaces: ["O"] }],
    14: [{ kind: "composite", surfaces: ["O"] }],
    30: [{ kind: "composite", surfaces: ["O", "B"] }],
  };

  const teeth: ToothFinding[] = [];
  for (let n = 1; n <= 32; n++) {
    if (missing.has(n)) {
      teeth.push({ tooth: n, status: "missing" });
    } else {
      const t: ToothFinding = {
        tooth: n,
        status: "present",
        probingMm: probingByTooth[n]!,
        bop: bopMap[n] ?? b6("000000"),
      };
      if (restorations[n]) t.restorations = restorations[n];
      teeth.push(t);
    }
  }
  return canonicalizeChart({
    patient: { family: "Nolan-Example", given: ["Claire"], birthDate: "1991-06-14" },
    provider: { name: "Dr. Hannah Park, DDS" },
    examDate: "2026-04-12",
    teeth,
    note: "Healthy periodontium; routine 6-month prophylaxis recall.",
  });
}

/**
 * Sample 2: Stage III Generalized Periodontitis
 * 30 present teeth (#1/#16 missing), 5–8 mm posterior pockets, gingival recession -2..-4 mm,
 * 47.8% BOP (86/180 sites), Grade 2 mobility & furcation on molars, active caries.
 */
function buildStage3Periodontitis(): DentalChart {
  const missing = new Set([1, 16]);
  const probingByTooth: Record<number, SixNum> = {
    2: [6, 5, 7, 6, 5, 7],
    3: [7, 5, 8, 7, 6, 8],
    4: [6, 4, 6, 5, 4, 6],
    5: [5, 3, 5, 5, 4, 5],
    6: [4, 3, 4, 4, 3, 4],
    7: [4, 3, 4, 4, 3, 4],
    8: [4, 3, 3, 4, 3, 4],
    9: [4, 3, 4, 4, 3, 4],
    10: [4, 3, 4, 4, 3, 4],
    11: [4, 3, 5, 4, 3, 5],
    12: [5, 4, 5, 5, 4, 5],
    13: [6, 4, 6, 6, 4, 6],
    14: [7, 5, 8, 7, 6, 8],
    15: [6, 5, 7, 6, 5, 7],
    17: [6, 4, 6, 6, 5, 6],
    18: [7, 5, 7, 7, 5, 7],
    19: [7, 5, 8, 7, 6, 8],
    20: [5, 4, 6, 5, 4, 6],
    21: [5, 3, 5, 5, 3, 5],
    22: [4, 3, 4, 4, 3, 4],
    23: [4, 3, 4, 4, 3, 4],
    24: [4, 3, 4, 5, 4, 4],
    25: [4, 3, 4, 5, 4, 4],
    26: [4, 3, 4, 4, 3, 4],
    27: [4, 3, 4, 4, 3, 4],
    28: [5, 3, 5, 5, 4, 5],
    29: [6, 4, 5, 6, 4, 5],
    30: [8, 6, 7, 8, 6, 7],
    31: [7, 5, 7, 7, 5, 7],
    32: [6, 4, 6, 6, 4, 6],
  };
  const marginByTooth: Record<number, SixNum> = {
    2: [-2, -3, -3, -2, -2, -2],
    3: [-3, -4, -3, -2, -3, -3],
    4: [-2, -3, -2, -2, -2, -2],
    5: [-2, -2, -2, -1, -2, -1],
    6: [-2, -3, -2, -1, -1, -1],
    7: [-1, -2, -1, -1, -1, -1],
    8: [-1, -2, -1, -1, -1, -1],
    9: [-1, -2, -1, -1, -1, -1],
    10: [-1, -2, -1, -1, -1, -1],
    11: [-2, -3, -2, -1, -2, -1],
    12: [-2, -2, -2, -1, -2, -2],
    13: [-2, -3, -2, -2, -2, -2],
    14: [-3, -4, -3, -3, -3, -3],
    15: [-2, -3, -3, -2, -2, -3],
    17: [-2, -2, -2, -2, -2, -2],
    18: [-2, -3, -3, -2, -3, -2],
    19: [-3, -4, -3, -3, -3, -3],
    20: [-2, -3, -2, -2, -2, -2],
    21: [-2, -2, -2, -1, -2, -1],
    22: [-2, -3, -2, -1, -2, -1],
    23: [-2, -2, -2, -2, -2, -2],
    24: [-2, -3, -2, -2, -3, -2],
    25: [-2, -3, -2, -2, -3, -2],
    26: [-2, -2, -2, -2, -2, -2],
    27: [-2, -3, -2, -1, -2, -1],
    28: [-2, -2, -2, -1, -2, -1],
    29: [-2, -3, -2, -2, -2, -2],
    30: [-3, -4, -3, -3, -3, -3],
    31: [-3, -3, -2, -2, -3, -2],
    32: [-2, -2, -2, -2, -2, -2],
  };
  const bopByTooth: Record<number, SixBool> = {
    2: b6("111101"),
    3: b6("111111"),
    4: b6("101101"),
    5: b6("101101"),
    6: b6("000000"),
    7: b6("000000"),
    8: b6("000100"),
    9: b6("000100"),
    10: b6("000000"),
    11: b6("001001"),
    12: b6("101101"),
    13: b6("101111"),
    14: b6("111111"),
    15: b6("111101"),
    17: b6("101101"),
    18: b6("111111"),
    19: b6("111111"),
    20: b6("101101"),
    21: b6("001000"),
    22: b6("000000"),
    23: b6("000000"),
    24: b6("000110"),
    25: b6("000110"),
    26: b6("000000"),
    27: b6("000000"),
    28: b6("100000"),
    29: b6("101100"),
    30: b6("111111"),
    31: b6("101111"),
    32: b6("101100"),
  };
  const mobility: Record<number, 0 | 1 | 2 | 3> = {
    2: 1,
    3: 2,
    14: 2,
    15: 1,
    18: 1,
    19: 2,
    24: 1,
    25: 1,
    30: 2,
    31: 1,
  };
  const furcation: Record<number, 0 | 1 | 2 | 3> = {
    2: 1,
    3: 2,
    14: 2,
    15: 1,
    18: 1,
    19: 2,
    30: 2,
    31: 1,
  };
  const caries: Record<number, Surface[]> = {
    3: ["M", "B"],
    19: ["D"],
    30: ["B"],
  };
  const restorations: Record<number, ToothRestoration[]> = {
    2: [{ kind: "amalgam", surfaces: ["O"] }],
    14: [{ kind: "amalgam", surfaces: ["M", "O"] }],
    19: [{ kind: "amalgam", surfaces: ["M", "O", "D"] }],
    30: [{ kind: "composite", surfaces: ["O", "D"] }],
  };

  const teeth: ToothFinding[] = [];
  for (let n = 1; n <= 32; n++) {
    if (missing.has(n)) {
      teeth.push({ tooth: n, status: "missing" });
    } else {
      const t: ToothFinding = {
        tooth: n,
        status: "present",
        probingMm: probingByTooth[n]!,
        marginMm: marginByTooth[n]!,
        bop: bopByTooth[n]!,
      };
      if (mobility[n] !== undefined) t.mobility = mobility[n];
      if (furcation[n] !== undefined) t.furcation = furcation[n];
      if (caries[n]) t.caries = caries[n];
      if (restorations[n]) t.restorations = restorations[n];
      teeth.push(t);
    }
  }
  return canonicalizeChart({
    patient: { family: "Alvarez-Test", given: ["Mateo", "R."], birthDate: "1968-11-03" },
    provider: { name: "Dr. Priya Subramanian, DMD, MS" },
    examDate: "2026-04-15",
    teeth,
    note: "Stage III Grade B generalized periodontitis; 4-quadrant SRP and periodontist referral.",
  });
}

/**
 * Sample 3: Extensive Restorative & Implants
 * 4 crowns (#3, #8, #18, #20), 2 implants (#14, #30) with healthy peri-implant pockets,
 * 2 root canals (#3, #18), 6 multi-surface fillings, 3-unit bridge pontic on missing #19 (#18-#19-#20).
 */
function buildRestorativeImplants(): DentalChart {
  const missing = new Set([1, 16, 17, 19, 32]);
  const implants = new Set([14, 30]);
  const probingByTooth: Record<number, SixNum> = {
    2: [3, 2, 3, 3, 2, 3],
    3: [3, 2, 3, 3, 2, 3],
    4: [3, 2, 3, 3, 2, 2],
    5: [3, 2, 2, 3, 2, 2],
    6: [2, 2, 2, 2, 1, 2],
    7: [2, 1, 2, 2, 1, 2],
    8: [2, 2, 2, 2, 2, 2],
    9: [2, 1, 2, 2, 1, 2],
    10: [2, 1, 2, 2, 1, 2],
    11: [2, 2, 2, 2, 1, 2],
    12: [3, 2, 2, 3, 2, 2],
    13: [3, 2, 3, 3, 2, 3],
    14: [3, 2, 3, 3, 2, 3], // implant healthy peri-implant sulcus
    15: [3, 2, 3, 3, 2, 3],
    18: [3, 2, 3, 3, 2, 3],
    20: [3, 2, 3, 3, 2, 3],
    21: [2, 2, 2, 2, 2, 2],
    22: [2, 1, 2, 2, 1, 2],
    23: [2, 1, 2, 2, 1, 2],
    24: [2, 1, 2, 2, 1, 2],
    25: [2, 1, 2, 2, 1, 2],
    26: [2, 1, 2, 2, 1, 2],
    27: [2, 1, 2, 2, 1, 2],
    28: [2, 2, 2, 2, 2, 2],
    29: [3, 2, 3, 3, 2, 2],
    30: [3, 2, 3, 3, 2, 3], // implant healthy peri-implant sulcus
    31: [3, 2, 3, 3, 2, 3],
  };
  const marginByTooth: Record<number, SixNum> = {
    2: [0, -1, 0, 0, 0, 0],
    3: [0, 0, 0, 0, 0, 0],
    4: [0, -1, 0, 0, 0, 0],
    5: [0, -1, 0, 0, 0, 0],
    6: [0, -1, 0, 0, 0, 0],
    7: [0, 0, 0, 0, 0, 0],
    8: [0, 0, 0, 0, 0, 0],
    9: [0, 0, 0, 0, 0, 0],
    10: [0, 0, 0, 0, 0, 0],
    11: [0, -1, 0, 0, 0, 0],
    12: [0, -1, 0, 0, 0, 0],
    13: [0, 0, 0, 0, 0, 0],
    14: [0, 0, 0, 0, 0, 0],
    15: [0, -1, 0, 0, 0, 0],
    18: [0, -1, 0, 0, 0, 0],
    20: [0, -1, 0, 0, 0, 0],
    21: [0, 0, 0, 0, 0, 0],
    22: [0, -1, 0, 0, 0, 0],
    23: [0, 0, 0, 0, 0, 0],
    24: [0, -1, 0, 0, -1, 0],
    25: [0, -1, 0, 0, -1, 0],
    26: [0, 0, 0, 0, 0, 0],
    27: [0, -1, 0, 0, 0, 0],
    28: [0, 0, 0, 0, 0, 0],
    29: [0, -1, 0, 0, 0, 0],
    30: [0, 0, 0, 0, 0, 0],
    31: [0, -1, 0, 0, 0, 0],
  };
  const bopByTooth: Record<number, SixBool> = {
    3: b6("100000"),
    15: b6("001000"),
    18: b6("100000"),
    20: b6("001000"),
    31: b6("000001"),
  };
  const restorations: Record<number, ToothRestoration[]> = {
    // 4 crowns (#3, #8, #18, #20) + 2 root canals (#3, #18)
    3: [{ kind: "crown" }, { kind: "root-canal" }],
    8: [{ kind: "crown" }],
    18: [{ kind: "crown" }, { kind: "root-canal" }],
    19: [{ kind: "pontic" }], // 3-unit bridge #18-#19-#20
    20: [{ kind: "crown" }],
    // 6 multi-surface fillings
    2: [{ kind: "amalgam", surfaces: ["M", "O"] }],
    4: [{ kind: "composite", surfaces: ["M", "O", "D"] }],
    12: [{ kind: "composite", surfaces: ["D", "O"] }],
    15: [{ kind: "amalgam", surfaces: ["M", "O", "B"] }],
    29: [{ kind: "composite", surfaces: ["M", "O"] }],
    31: [{ kind: "composite", surfaces: ["M", "O", "D"] }],
  };

  const teeth: ToothFinding[] = [];
  for (let n = 1; n <= 32; n++) {
    if (missing.has(n)) {
      const t: ToothFinding = { tooth: n, status: "missing" };
      if (restorations[n]) t.restorations = restorations[n];
      teeth.push(t);
    } else if (implants.has(n)) {
      teeth.push({
        tooth: n,
        status: "implant",
        probingMm: probingByTooth[n]!,
        marginMm: marginByTooth[n]!,
        bop: b6("000000"),
      });
    } else {
      const t: ToothFinding = {
        tooth: n,
        status: "present",
        probingMm: probingByTooth[n]!,
        marginMm: marginByTooth[n]!,
        bop: bopByTooth[n] ?? b6("000000"),
      };
      if (restorations[n]) t.restorations = restorations[n];
      teeth.push(t);
    }
  }
  return canonicalizeChart({
    patient: { family: "Lindqvist-Mock", given: ["Evelyn"], birthDate: "1959-02-27" },
    provider: { name: "Dr. Kenneth Okafor, DDS" },
    examDate: "2026-04-18",
    teeth,
    note: "Implants #14/#30 and bridge #18-20 stable; peri-implant tissues healthy.",
  });
}

/**
 * Sample 4: High-Caries Recall Exam
 * 28 present teeth (#1/#16/#17/#32 missing), moderate gingivitis 3–4 mm,
 * 23.8% BOP (40/168 sites), 7 active interproximal M/D carious lesions.
 */
function buildCariesRecall(): DentalChart {
  const missing = new Set([1, 16, 17, 32]);
  const probingByTooth: Record<number, SixNum> = {
    2: [4, 3, 4, 4, 3, 4],
    3: [4, 3, 4, 4, 3, 4],
    4: [4, 3, 4, 4, 3, 3],
    5: [3, 3, 4, 3, 3, 3],
    6: [3, 2, 3, 3, 2, 3],
    7: [3, 2, 3, 3, 2, 3],
    8: [3, 2, 3, 3, 2, 3],
    9: [3, 2, 3, 3, 2, 3],
    10: [3, 2, 3, 3, 2, 3],
    11: [3, 2, 3, 3, 2, 3],
    12: [4, 3, 3, 3, 3, 3],
    13: [4, 3, 4, 4, 3, 4],
    14: [4, 3, 4, 4, 3, 4],
    15: [4, 3, 4, 4, 3, 4],
    18: [4, 3, 4, 4, 3, 4],
    19: [4, 3, 4, 4, 3, 4],
    20: [4, 3, 4, 4, 3, 3],
    21: [3, 3, 3, 3, 2, 3],
    22: [3, 2, 3, 3, 2, 3],
    23: [3, 2, 3, 3, 2, 3],
    24: [3, 2, 3, 3, 3, 3],
    25: [3, 2, 3, 3, 3, 3],
    26: [3, 2, 3, 3, 2, 3],
    27: [3, 2, 3, 3, 2, 3],
    28: [3, 3, 3, 3, 2, 3],
    29: [4, 3, 3, 3, 3, 3],
    30: [4, 3, 4, 4, 3, 4],
    31: [4, 3, 4, 4, 3, 4],
  };
  const bopByTooth: Record<number, SixBool> = {
    2: b6("101001"),
    3: b6("101100"),
    4: b6("100001"),
    5: b6("001000"),
    6: b6("000000"),
    7: b6("000000"),
    8: b6("100000"),
    9: b6("100000"),
    10: b6("000000"),
    11: b6("000000"),
    12: b6("100001"),
    13: b6("001001"),
    14: b6("101100"),
    15: b6("101001"),
    18: b6("101001"),
    19: b6("101100"),
    20: b6("001001"),
    21: b6("000000"),
    22: b6("000000"),
    23: b6("000000"),
    24: b6("000100"),
    25: b6("000100"),
    26: b6("000000"),
    27: b6("000000"),
    28: b6("000000"),
    29: b6("101000"),
    30: b6("101101"),
    31: b6("101001"),
  };
  // 7 active interproximal carious lesions across M/D surfaces
  const caries: Record<number, Surface[]> = {
    4: ["M", "O"],
    5: ["D"],
    12: ["M", "O"],
    13: ["D"],
    19: ["M", "O"],
    20: ["D"],
    30: ["M", "O", "D"],
  };
  const restorations: Record<number, ToothRestoration[]> = {
    2: [{ kind: "sealant", surfaces: ["O"] }],
    3: [{ kind: "composite", surfaces: ["O"] }],
    14: [{ kind: "composite", surfaces: ["O"] }],
    15: [{ kind: "sealant", surfaces: ["O"] }],
  };

  const teeth: ToothFinding[] = [];
  for (let n = 1; n <= 32; n++) {
    if (missing.has(n)) {
      teeth.push({ tooth: n, status: "missing" });
    } else {
      const t: ToothFinding = {
        tooth: n,
        status: "present",
        probingMm: probingByTooth[n]!,
        bop: bopByTooth[n]!,
      };
      if (caries[n]) t.caries = caries[n];
      if (restorations[n]) t.restorations = restorations[n];
      teeth.push(t);
    }
  }
  return canonicalizeChart({
    patient: { family: "Bauer-Fictional", given: ["Devon"], birthDate: "2001-08-22" },
    provider: { name: "Dr. Rachel Morales, DDS" },
    examDate: "2026-04-20",
    teeth,
    note: "High caries risk: 7 interproximal lesions; Rx 5000 ppm NaF paste and restorative tx.",
  });
}

export const SAMPLES: Record<string, { label: string; chart: DentalChart }> = {
  "healthy-adult": {
    label: "Healthy Adult (28 teeth, 1–3 mm, 2.4% BOP)",
    chart: buildHealthyAdult(),
  },
  "stage3-periodontitis": {
    label: "Stage III Generalized Periodontitis (30 teeth, 5–8 mm, 48% BOP)",
    chart: buildStage3Periodontitis(),
  },
  "restorative-implants": {
    label: "Extensive Restorative & Implants (4 crowns, 2 implants, bridge)",
    chart: buildRestorativeImplants(),
  },
  "caries-recall": {
    label: "High-Caries Recall (moderate gingivitis, 24% BOP, 7 caries)",
    chart: buildCariesRecall(),
  },
};
