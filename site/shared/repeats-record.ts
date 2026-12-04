// A hand-made record whose entries repeat and disagree, for the viewer's tests and one site check: every
// case the model carries as recorded (MODEL.md §8, "Repeats are separate facts, never merged"). It goes
// through the codec (model → card → Bundle) in the tests, never as hand-written FHIR. No DOM.

import type { CycleYear } from "../../codecs/cycle-year/model.ts";

const T = (hm: string) => `${hm}-05:00`;

/** Day numbers of the cases, for the tests to find them. */
export const REPEAT_DAYS = {
  /** bleeding: "no-bleeding" without a time beside "spotting" at 08:00 (the entries disagree) */
  untimedDisagrees: 3,
  /** bleeding: "light" and "heavy" both at 09:00; two identical pain scores; a symptom twice; taken and not-taken at one time; two untimed readings */
  sameTime: 4,
  /** bleeding: "moderate" twice, untimed (identical); pain 3 and 7 at one time; a dose twice, untimed; two readings at one time */
  identical: 5,
  /** two identical basal temperatures, untimed */
  bbtTwice: 10,
  /** two different basal temperatures, untimed */
  bbtDiffer: 11,
  /** a question answered twice differently */
  answers: 1,
};

export function repeatsModel(): CycleYear {
  const days = 30;
  const per = <T>() => Array.from({ length: days }, () => null as T | null);
  const sets = () => Array.from({ length: days }, () => [] as unknown[]);
  const bleeding = per<unknown>();
  bleeding[2] = "light";
  bleeding[3] = [{ value: "no-bleeding" }, { value: "spotting", time: T("08:00") }];
  bleeding[4] = [{ value: "light", time: T("09:00") }, { value: "heavy", time: T("09:00") }];
  bleeding[5] = [{ value: "moderate" }, { value: "moderate" }];
  bleeding[6] = "light";
  bleeding[29] = "spotting";
  const pain = per<unknown>();
  pain[4] = [{ value: 5 }, { value: 5 }];
  pain[5] = [{ value: 3, time: T("07:30") }, { value: 7, time: T("07:30") }];
  const symptoms = sets();
  symptoms[4] = [{ value: "43548008" }, { value: "43548008" }];
  const bbt = per<unknown>();
  bbt[9] = 3640;
  bbt[10] = [{ value: 3645 }, { value: 3645 }];
  bbt[11] = [{ value: 3640 }, { value: 3655 }];
  bbt[12] = 3660;
  const medications = sets();
  medications[4] = [{ value: { code: "38268001", status: "taken" }, time: T("08:00") }, { value: { code: "38268001", status: "not-taken" }, time: T("08:00") }];
  medications[5] = [{ value: { code: "38268001", status: "taken" } }, { value: { code: "38268001", status: "taken" } }];
  medications[6] = [{ code: "38268001", status: "taken" }];
  const bp = per<unknown>();
  bp[4] = [{ value: [79, 121] }, { value: [84, 128] }];
  bp[5] = [{ value: [80, 125], time: T("07:00") }, { value: [82, 131], time: T("07:00") }];
  bp[7] = [80, 120];
  const m = {
    start: "2026-03-01", days, reduced: false,
    conditions: [{ code: "237055002", status: "active" }, { code: "237055002", status: "resolved" }],
    coverage: [{ series: "bleeding", start: 0, end: 29, status: "complete" }],
    bleeding, pain, symptoms, bbt: { unit: "Cel", values: bbt }, medications,
    answers: [{ question: "usual-cycle-length", day: 1, value: "26-32" }, { question: "usual-cycle-length", day: 1, value: "33-35" }],
    custom: [{ code: "http://loinc.org|85354-9", shape: "components", components: [{ code: "http://loinc.org|8462-4", shape: "quantity", unit: "mm[Hg]", scale: 0 }, { code: "http://loinc.org|8480-6", shape: "quantity", unit: "mm[Hg]", scale: 0 }], values: bp }],
  };
  return m as unknown as CycleYear;
}
