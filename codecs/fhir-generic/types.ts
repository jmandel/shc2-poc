/**
 * Internal TypeScript types for card contents { bundle?, shlink? } holding any FHIR Bundle, used by
 * Compose helpers, tooling and tests. Not a published contract.
 */

export type FhirGenericInput =
  | {
      bundle: FhirBundle;
      shlink?: ShlPayload;
    }
  | {
      bundle?: FhirBundle;
      shlink: ShlPayload;
    };

export interface FhirBundle {
  resourceType: "Bundle";
  type?: string;
  id?: string;
  meta?: Record<string, unknown>;
  identifier?: Record<string, unknown>;
  timestamp?: string;
  total?: number;
  link?: FhirBundleLink[];
  entry: FhirBundleEntry[];
  signature?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface FhirBundleLink {
  relation: string;
  url: string;
}

export interface FhirBundleEntry {
  fullUrl?: string;
  resource?: FhirResource;
  [key: string]: unknown;
}

export interface FhirResource {
  resourceType: string;
  id?: string;
  [key: string]: unknown;
}

export interface ShlPayload {
  url: string;
  key: Base64UrlKey;
  exp?: UnixEpochSeconds;
  flag?: string;
  label?: string;
}

export type Base64UrlKey = string;

export type UnixEpochSeconds = number;
