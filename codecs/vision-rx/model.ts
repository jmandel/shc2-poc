/**
 * Reference TypeScript implementation of VisionRx validation, canonical FHIR R4
 * Bundle rendering (matches vision-rx.wasm byte-for-byte), and lossless lifting
 * back from FHIR R4 Bundle to VisionRx.
 */

import type {
  DurationUnit,
  EyeSide,
  LensProduct,
  LensSpec,
  Prism,
  PrismBase,
  VisionPatient,
  VisionPrescriber,
  VisionRx,
} from "./model.d.ts";

export type {
  DurationUnit,
  EyeSide,
  LensProduct,
  LensSpec,
  Prism,
  PrismBase,
  VisionPatient,
  VisionPrescriber,
  VisionRx,
};

export const EXPIRES_EXTENSION_URL =
  "https://joshuamandel.com/shc2-poc/StructureDefinition/vision-rx-expires";
export const PRODUCT_SYSTEM =
  "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct";
export const NPI_SYSTEM = "http://hl7.org/fhir/sid/us-npi";
export const UCUM_SYSTEM = "http://unitsofmeasure.org";
export const LOINC_SYSTEM = "http://loinc.org";
export const OBS_CAT_SYSTEM =
  "http://terminology.hl7.org/CodeSystem/observation-category";

const enc = new TextEncoder();

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeap(y) ? 29 : 28;
  return [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m]!;
}

export function parseDateDays(s: string, field: string): number {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new Error(`${field} must be YYYY-MM-DD`);
  }
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7));
  const d = Number(s.slice(8, 10));
  if (y < 1900 || y > 2155 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) {
    throw new Error(`${field} is out of valid date range 1900-01-01..2155-12-31`);
  }
  // Civil days since 1900-01-01 using exact integer math.
  let days = 0;
  for (let yr = 1900; yr < y; yr++) days += isLeap(yr) ? 366 : 365;
  for (let mo = 1; mo < m; mo++) days += daysInMonth(y, mo);
  return days + (d - 1);
}

function checkString(s: unknown, field: string, maxBytes: number): string {
  if (typeof s !== "string" || s.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  const bytes = enc.encode(s);
  if (bytes.length > maxBytes) {
    throw new Error(`${field} exceeds ${maxBytes} UTF-8 bytes`);
  }
  for (const b of bytes) {
    if (b < 0x20 || b === 0x7f) {
      throw new Error(`${field} contains control character`);
    }
  }
  return s;
}

function checkStepped(
  v: unknown,
  field: string,
  stepsPerUnit: number,
  minStep: number,
  maxStep: number,
): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`${field} must be a finite number`);
  }
  const scaled = Math.round(v * stepsPerUnit);
  if (Math.abs(v * stepsPerUnit - scaled) > 1e-9) {
    throw new Error(`${field} must be an exact multiple of ${1 / stepsPerUnit}`);
  }
  if (scaled < minStep || scaled > maxStep) {
    throw new Error(`${field} is out of range`);
  }
  return scaled / stepsPerUnit;
}

export function validateVisionRx(rx: VisionRx): void {
  if (!rx || typeof rx !== "object") throw new Error("root must be an object");
  if (!rx.patient || typeof rx.patient !== "object") {
    throw new Error("patient is required");
  }
  if (rx.patient.family !== undefined) checkString(rx.patient.family, "patient.family", 64);
  if (rx.patient.given !== undefined) {
    if (!Array.isArray(rx.patient.given) || rx.patient.given.length === 0 || rx.patient.given.length > 4) {
      throw new Error("patient.given must have 1..4 entries");
    }
    rx.patient.given.forEach((g, i) => checkString(g, `patient.given[${i}]`, 64));
  }
  if (rx.patient.birthDate !== undefined) parseDateDays(rx.patient.birthDate, "patient.birthDate");

  if (rx.prescriber !== undefined) {
    const p = rx.prescriber;
    if (!p || typeof p !== "object") throw new Error("prescriber must be an object");
    let any = false;
    if (p.family !== undefined) { checkString(p.family, "prescriber.family", 64); any = true; }
    if (p.given !== undefined) {
      if (!Array.isArray(p.given) || p.given.length === 0 || p.given.length > 4) {
        throw new Error("prescriber.given must have 1..4 entries");
      }
      p.given.forEach((g, i) => checkString(g, `prescriber.given[${i}]`, 64));
      any = true;
    }
    if (p.qualification !== undefined) { checkString(p.qualification, "prescriber.qualification", 32); any = true; }
    if (p.npi !== undefined) {
      if (typeof p.npi !== "string" || !/^\d{10}$/.test(p.npi)) {
        throw new Error("prescriber.npi must be 10 ASCII digits");
      }
      any = true;
    }
    if (!any) throw new Error("prescriber must have at least one field");
  }

  const writtenDays = parseDateDays(rx.dateWritten, "dateWritten");
  if (rx.expires !== undefined) {
    const expDays = parseDateDays(rx.expires, "expires");
    const diff = expDays - writtenDays;
    if (diff < 1 || diff > 4095) {
      throw new Error("expires must be 1..4095 days after dateWritten");
    }
  }

  if (rx.pdMm !== undefined) checkStepped(rx.pdMm, "pdMm", 2, 90, 160);
  if (rx.pdRightMm !== undefined) checkStepped(rx.pdRightMm, "pdRightMm", 2, 40, 90);
  if (rx.pdLeftMm !== undefined) checkStepped(rx.pdLeftMm, "pdLeftMm", 2, 40, 90);

  if (!Array.isArray(rx.lensSpecifications) || rx.lensSpecifications.length < 1 || rx.lensSpecifications.length > 4) {
    throw new Error("lensSpecifications must have 1..4 entries");
  }
  for (let i = 0; i < rx.lensSpecifications.length; i++) {
    const s = rx.lensSpecifications[i]!;
    if (s.product !== "lens" && s.product !== "contact") throw new Error(`lensSpecifications[${i}].product invalid`);
    if (s.eye !== "right" && s.eye !== "left") throw new Error(`lensSpecifications[${i}].eye invalid`);
    if (s.sphere !== undefined) checkStepped(s.sphere, `lensSpecifications[${i}].sphere`, 4, -100, 100);
    if (s.cylinder !== undefined) checkStepped(s.cylinder, `lensSpecifications[${i}].cylinder`, 4, -48, 48);
    if (s.axis !== undefined) {
      if (!Number.isInteger(s.axis) || s.axis < 1 || s.axis > 180) {
        throw new Error(`lensSpecifications[${i}].axis must be integer 1..180`);
      }
    }
    if (s.add !== undefined) checkStepped(s.add, `lensSpecifications[${i}].add`, 4, 1, 20);
    if (s.prism !== undefined) {
      if (!Array.isArray(s.prism) || s.prism.length < 1 || s.prism.length > 2) {
        throw new Error(`lensSpecifications[${i}].prism must have 1..2 entries`);
      }
      for (let j = 0; j < s.prism.length; j++) {
        const pr = s.prism[j]!;
        checkStepped(pr.amount, `lensSpecifications[${i}].prism[${j}].amount`, 4, 1, 80);
        if (!["up", "down", "in", "out"].includes(pr.base)) {
          throw new Error(`lensSpecifications[${i}].prism[${j}].base invalid`);
        }
      }
    }
    if (s.power !== undefined) checkStepped(s.power, `lensSpecifications[${i}].power`, 4, -100, 100);
    if (s.backCurve !== undefined) checkStepped(s.backCurve, `lensSpecifications[${i}].backCurve`, 100, 600, 1100);
    if (s.diameter !== undefined) checkStepped(s.diameter, `lensSpecifications[${i}].diameter`, 10, 80, 180);
    if (s.duration !== undefined) {
      if (!Number.isInteger(s.duration.value) || s.duration.value < 1 || s.duration.value > 365) {
        throw new Error(`lensSpecifications[${i}].duration.value must be integer 1..365`);
      }
      if (!["d", "wk", "mo"].includes(s.duration.unit)) {
        throw new Error(`lensSpecifications[${i}].duration.unit invalid`);
      }
    }
    if (s.color !== undefined) checkString(s.color, `lensSpecifications[${i}].color`, 32);
    if (s.brand !== undefined) checkString(s.brand, `lensSpecifications[${i}].brand`, 64);
    if (s.note !== undefined) checkString(s.note, `lensSpecifications[${i}].note`, 128);
  }
}

/**
 * Renders a validated VisionRx into the canonical FHIR R4 Bundle (fixed key order),
 * matching `vision-rx.wasm`'s `shc_decode` output byte-for-byte.
 */
export function toBundle(rx: VisionRx): Record<string, any> {
  validateVisionRx(rx);
  const entry: Record<string, any>[] = [];
  let idx = 0;

  // 0. Patient
  const patient: Record<string, any> = { resourceType: "Patient", id: "0" };
  if (rx.patient.family !== undefined || rx.patient.given !== undefined) {
    const name: Record<string, any> = {};
    if (rx.patient.family !== undefined) name.family = rx.patient.family;
    if (rx.patient.given !== undefined) name.given = [...rx.patient.given];
    patient.name = [name];
  }
  if (rx.patient.birthDate !== undefined) patient.birthDate = rx.patient.birthDate;
  entry.push({ fullUrl: `resource:${idx++}`, resource: patient });

  // 1. Optional Practitioner
  if (rx.prescriber !== undefined) {
    const p = rx.prescriber;
    const prac: Record<string, any> = { resourceType: "Practitioner", id: "1" };
    if (p.npi !== undefined) {
      prac.identifier = [{ system: NPI_SYSTEM, value: p.npi }];
    }
    if (p.family !== undefined || p.given !== undefined) {
      const name: Record<string, any> = {};
      if (p.family !== undefined) name.family = p.family;
      if (p.given !== undefined) name.given = [...p.given];
      prac.name = [name];
    }
    if (p.qualification !== undefined) {
      prac.qualification = [{ code: { text: p.qualification } }];
    }
    entry.push({ fullUrl: `resource:${idx++}`, resource: prac });
  }

  // 2. VisionPrescription (id "2" when Practitioner is present, "1" otherwise)
  const vpIdx = idx++;
  const vp: Record<string, any> = { resourceType: "VisionPrescription", id: String(vpIdx) };
  if (rx.expires !== undefined) {
    vp.extension = [{ url: EXPIRES_EXTENSION_URL, valueDate: rx.expires }];
  }
  vp.status = "active";
  vp.created = rx.dateWritten;
  vp.patient = { reference: "Patient/0" };
  vp.dateWritten = rx.dateWritten;
  if (rx.prescriber !== undefined) {
    vp.prescriber = { reference: "Practitioner/1" };
  }
  vp.lensSpecification = rx.lensSpecifications.map((s) => {
    const ls: Record<string, any> = {
      product: {
        coding: [
          {
            system: PRODUCT_SYSTEM,
            code: s.product,
            display: s.product === "lens" ? "Lens" : "Contact Lens",
          },
        ],
      },
      eye: s.eye,
    };
    if (s.sphere !== undefined) ls.sphere = Object.is(s.sphere, -0) ? 0 : s.sphere;
    if (s.cylinder !== undefined) ls.cylinder = Object.is(s.cylinder, -0) ? 0 : s.cylinder;
    if (s.axis !== undefined) ls.axis = s.axis;
    if (s.prism !== undefined) {
      ls.prism = s.prism.map((pr) => ({ amount: pr.amount, base: pr.base }));
    }
    if (s.add !== undefined) ls.add = s.add;
    if (s.power !== undefined) ls.power = Object.is(s.power, -0) ? 0 : s.power;
    if (s.backCurve !== undefined) ls.backCurve = s.backCurve;
    if (s.diameter !== undefined) ls.diameter = s.diameter;
    if (s.duration !== undefined) {
      ls.duration = {
        value: s.duration.value,
        unit: s.duration.unit,
        system: UCUM_SYSTEM,
        code: s.duration.unit,
      };
    }
    if (s.color !== undefined) ls.color = s.color;
    if (s.brand !== undefined) ls.brand = s.brand;
    if (s.note !== undefined) ls.note = [{ text: s.note }];
    return ls;
  });
  entry.push({ fullUrl: `resource:${vpIdx}`, resource: vp });

  // 3. Optional Pupillary Distance Observation (LOINC 79886-8)
  if (rx.pdMm !== undefined || rx.pdRightMm !== undefined || rx.pdLeftMm !== undefined) {
    const obsIdx = idx++;
    const obs: Record<string, any> = {
      resourceType: "Observation",
      id: String(obsIdx),
      status: "final",
      category: [{ coding: [{ system: OBS_CAT_SYSTEM, code: "exam", display: "Exam" }] }],
      code: { coding: [{ system: LOINC_SYSTEM, code: "79886-8", display: "Pupillary distance" }] },
      subject: { reference: "Patient/0" },
      effectiveDateTime: rx.dateWritten,
    };
    if (rx.pdMm !== undefined) {
      obs.valueQuantity = { value: rx.pdMm, unit: "mm", system: UCUM_SYSTEM, code: "mm" };
    }
    if (rx.pdRightMm !== undefined || rx.pdLeftMm !== undefined) {
      const components: Record<string, any>[] = [];
      if (rx.pdRightMm !== undefined) {
        components.push({
          code: { text: "Right monocular pupillary distance" },
          valueQuantity: { value: rx.pdRightMm, unit: "mm", system: UCUM_SYSTEM, code: "mm" },
        });
      }
      if (rx.pdLeftMm !== undefined) {
        components.push({
          code: { text: "Left monocular pupillary distance" },
          valueQuantity: { value: rx.pdLeftMm, unit: "mm", system: UCUM_SYSTEM, code: "mm" },
        });
      }
      obs.component = components;
    }
    entry.push({ fullUrl: `resource:${obsIdx}`, resource: obs });
  }

  return { resourceType: "Bundle", type: "collection", entry };
}

/**
 * Losslessly reconstructs a VisionRx input model from a FHIR R4 Bundle produced
 * by `shc_decode` or `toBundle`.
 */
export function fromBundle(bundle: Record<string, any>): VisionRx {
  if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    throw new Error("not a FHIR Bundle");
  }
  const resources = bundle.entry.map((e: any) => e.resource);
  const patRes = resources.find((r: any) => r?.resourceType === "Patient");
  if (!patRes) throw new Error("Bundle missing Patient");
  const pracRes = resources.find((r: any) => r?.resourceType === "Practitioner");
  const vpRes = resources.find((r: any) => r?.resourceType === "VisionPrescription");
  if (!vpRes) throw new Error("Bundle missing VisionPrescription");
  const obsRes = resources.find((r: any) => r?.resourceType === "Observation");

  const patient: VisionPatient = {};
  if (patRes.name?.[0]?.family !== undefined) patient.family = patRes.name[0].family;
  if (patRes.name?.[0]?.given !== undefined) patient.given = [...patRes.name[0].given];
  if (patRes.birthDate !== undefined) patient.birthDate = patRes.birthDate;

  let prescriber: VisionPrescriber | undefined;
  if (pracRes) {
    prescriber = {};
    if (pracRes.name?.[0]?.family !== undefined) prescriber.family = pracRes.name[0].family;
    if (pracRes.name?.[0]?.given !== undefined) prescriber.given = [...pracRes.name[0].given];
    if (pracRes.qualification?.[0]?.code?.text !== undefined) {
      prescriber.qualification = pracRes.qualification[0].code.text;
    }
    const npiId = pracRes.identifier?.find((id: any) => id.system === NPI_SYSTEM);
    if (npiId?.value !== undefined) prescriber.npi = npiId.value;
  }

  const out: VisionRx = {
    patient,
    ...(prescriber ? { prescriber } : {}),
    dateWritten: vpRes.dateWritten,
    lensSpecifications: vpRes.lensSpecification.map((ls: any): LensSpec => {
      const spec: LensSpec = {
        product: ls.product.coding[0].code as LensProduct,
        eye: ls.eye as EyeSide,
      };
      if (ls.sphere !== undefined) spec.sphere = ls.sphere;
      if (ls.cylinder !== undefined) spec.cylinder = ls.cylinder;
      if (ls.axis !== undefined) spec.axis = ls.axis;
      if (ls.add !== undefined) spec.add = ls.add;
      if (ls.prism !== undefined) {
        spec.prism = ls.prism.map((pr: any): Prism => ({ amount: pr.amount, base: pr.base }));
      }
      if (ls.power !== undefined) spec.power = ls.power;
      if (ls.backCurve !== undefined) spec.backCurve = ls.backCurve;
      if (ls.diameter !== undefined) spec.diameter = ls.diameter;
      if (ls.duration !== undefined) {
        spec.duration = { value: ls.duration.value, unit: ls.duration.code as DurationUnit };
      }
      if (ls.color !== undefined) spec.color = ls.color;
      if (ls.brand !== undefined) spec.brand = ls.brand;
      if (ls.note?.[0]?.text !== undefined) spec.note = ls.note[0].text;
      return spec;
    }),
  };

  const expExt = vpRes.extension?.find((ext: any) => ext.url === EXPIRES_EXTENSION_URL);
  if (expExt?.valueDate !== undefined) out.expires = expExt.valueDate;

  if (obsRes) {
    if (obsRes.valueQuantity?.value !== undefined) out.pdMm = obsRes.valueQuantity.value;
    if (Array.isArray(obsRes.component)) {
      for (const comp of obsRes.component) {
        if (comp.code?.text === "Right monocular pupillary distance") {
          out.pdRightMm = comp.valueQuantity.value;
        } else if (comp.code?.text === "Left monocular pupillary distance") {
          out.pdLeftMm = comp.valueQuantity.value;
        }
      }
    }
  }

  validateVisionRx(out);
  return out;
}
