/**
 * Input model for the cgm-agp dense QR codec (HL7 FHIR R4 CGM IG).
 */

export interface CgmPatient {
  family?: string;
  given?: string[];
  /** ISO calendar date YYYY-MM-DD (1900-01-01..2099-12-31). */
  birthDate?: string;
}

export interface CgmDevice {
  name: string;
  serialNumber?: string;
}

export interface CgmReading {
  /** ISO timestamp matching timePrecision & utcOffset. */
  time: string;
  /** Exact integer glucose value in mg/dL (20..600). */
  mgdl: number;
}

export interface CgmRecord {
  patient?: CgmPatient;
  device?: CgmDevice;
  /** UTC offset applied to local timestamps (e.g. "-05:00", "+00:00"). */
  utcOffset: string;
  /** "minute" (YYYY-MM-DDTHH:MM±HH:MM) or "second" (YYYY-MM-DDTHH:MM:SS±HH:MM). */
  timePrecision: "minute" | "second";
  /** Nominal sensor interval in minutes (usually 5 or 15; valid 1..60). */
  nominalIntervalMin: number;
  /** Readings in strictly chronological order: exact integer mg/dL (20..600). */
  readings: CgmReading[];
}

export interface CgmSummaryMetrics {
  periodStart: string;
  periodEnd: string;
  meanMgDlTenths: number;
  veryLowPctTenths: number;
  lowPctTenths: number;
  targetPctTenths: number;
  highPctTenths: number;
  veryHighPctTenths: number;
  gmiPctTenths: number;
  cvPctTenths: number;
  daysOfWear: number;
  sensorActivePctTenths: number;
}
