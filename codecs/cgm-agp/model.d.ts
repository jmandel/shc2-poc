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

export interface ShLink {
  /** HTTPS manifest URL for the SMART Health Link (1..512 UTF-8 bytes). */
  url: string;
  /** Base64url-encoded 32-byte AES-256-GCM decryption key (1..64 UTF-8 bytes). */
  key: string;
  /** Optional Unix epoch expiration timestamp in seconds. */
  exp?: number;
  /** Optional SMART Health Link flags (e.g. "L", "P", "U"; 1..16 UTF-8 bytes). */
  flag?: string;
  /** Optional human-readable label (1..80 UTF-8 bytes). */
  label?: string;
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
  /** Optional embedded 1A SMART Health Link pointing to full trace / PQ provenance. */
  shlink?: ShLink;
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
