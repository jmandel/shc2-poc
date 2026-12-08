/**
 * web/core/viewer/state.ts — Pure viewer state derivation, safety alert extraction,
 * 1-bit tamper demo generator, QR calculation, and Compose handoff builder.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero Node APIs.
 */
import { CLINICAL_CODEC_GROUPS, domainCodecRank } from "../../site/shared/codec-groups.ts";
import type { ComposeHandoffPayload } from "../../site/shared/demo-store.ts";
import { sampleTitle as cleanTitle } from "../../site/shared/terms.ts";
import type { EmbeddedLink } from "../../../src/host.ts";
import { encodeQr, type QrCode } from "../../../src/qr.ts";
import { sha256Sync } from "../../../src/sha256.ts";
import { bytesToDigits, digitsToBytes, SCHEME } from "../../../src/transport.ts";
import { bundleResources, ccLabel, fmtDate } from "./fhir-helpers.ts";
import type { AuthStatus } from "./auth-check.ts";
import { CODEC_PINS, type ExtensionCodecEntry } from "./data.ts";
import {
  DEMO_CARDS,
  EXTENSIONS,
  GENERIC_CARDS,
  SAMPLE_CARDS,
  SAMPLE_LIST,
  type CardInfo,
  type LoadedRecord,
  type Source,
} from "./load.ts";
import type { ResolvedLinkedFile, ResolvedShlinkResult } from "./shl-resolve.ts";

export interface ActiveRecordState {
  source: Source;
  record: LoadedRecord;
  resolvedShlink: ResolvedShlinkResult | null;
  viewMode: "offline" | "remote";
  activePluginId: string | null;
  shlLoading: boolean;
  shlError: string | null;
}

export const OTHER_EXTENSIONS = EXTENSIONS.filter((e) => e.name !== "cycle-log");
export const HASH_CODEC_COUNT = OTHER_EXTENSIONS.length + 1;
export const TOTAL_CODEC_COUNT = HASH_CODEC_COUNT + 2; // raw + fhir-generic
export const KNOWN_CODECS = new Set<string>([
  "raw",
  "fhir-generic",
  "cycle-log",
  ...EXTENSIONS.map((e) => e.name),
]);

export function sampleTitle(name: string): string {
  return cleanTitle(SAMPLE_LIST.find((s) => s.name === name)?.title ?? "");
}

const CYCLE_FEATURED_SAMPLE_NAMES = [
  "copper-iud",
  "power-tracker",
  "pcos",
  "smart-cup-hmb",
  "minimal",
] as const;

export const CYCLE_LOG_EXTENSION: ExtensionCodecEntry = {
  name: "cycle-log",
  title: "Menstrual & Cycle Log",
  paradigm: "Daily sparse longitudinal events",
  summary:
    "Multi-year menstrual cycles, bleeding flow, basal temperature, fertility tests, symptoms, and contraception history.",
  featuredSample: "copper-iud",
  sha256: CODEC_PINS.find((p) => p.name === "cycle-log")?.sha256 ?? "",
  wasmBytes: 2_955_832,
  samples: CYCLE_FEATURED_SAMPLE_NAMES.flatMap((name) => {
    const c = SAMPLE_CARDS.get(name);
    if (!c) return [];
    const qr = computeCardQr(digitsToBytes(c.digits), "https://lab.smarthealth.cards/");
    return [
      {
        name,
        title: sampleTitle(name),
        card: c.digits,
        cardBytes: c.cardBytes,
        bundleBytes: c.bundleBytes,
        qrL: qr?.version ?? null,
        authMode: "unsigned" as const,
      },
    ];
  }),
};

export const ALL_DOMAIN_CODECS: ExtensionCodecEntry[] = [
  ...OTHER_EXTENSIONS,
  CYCLE_LOG_EXTENSION,
].sort((a, b) => domainCodecRank(a.name) - domainCodecRank(b.name));

export function fmtWasmSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / 1000).toFixed(bytes >= 100_000 ? 0 : 1)} KB`;
}

export function activeLinkedFile(resolved: ResolvedShlinkResult | null): ResolvedLinkedFile | null {
  if (!resolved || resolved.resolvedFiles.length === 0) return null;
  return resolved.resolvedFiles[resolved.activeIndex] ?? resolved.resolvedFiles[0] ?? null;
}

export function isViewingLoud(state: ActiveRecordState): boolean {
  if (state.record.auth.loud) return true;
  if (state.viewMode === "remote") {
    const file = activeLinkedFile(state.resolvedShlink);
    if (file?.trust.loud) return true;
  }
  return false;
}

const SUBSETTED_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";

export function isSubsettedBundle(bundle: any): boolean {
  const tags = bundle?.meta?.tag;
  if (!Array.isArray(tags)) return false;
  return tags.some(
    (t: any) => t?.code === "SUBSETTED" && (!t?.system || t.system === SUBSETTED_SYSTEM),
  );
}

export interface BundleSafetyAlertItem {
  text: string;
  suffix: string;
}

export interface BundleSafetyAlerts {
  flags: BundleSafetyAlertItem[];
  denyConsents: string[];
}

export function extractBundleSafetyAlerts(
  bundle: any,
  opts: { skipFlags?: boolean; skipDenyConsents?: boolean } = {},
): BundleSafetyAlerts {
  const flags: BundleSafetyAlertItem[] = [];
  const denyConsents: string[] = [];
  if (!bundle || typeof bundle !== "object") return { flags, denyConsents };

  if (!opts.skipFlags) {
    for (const f of bundleResources(bundle, "Flag")) {
      const st = String(f.status ?? "").toLowerCase();
      if (st === "inactive" || st === "entered-in-error") continue;
      const text = ccLabel(f.code, "Clinical alert");
      const cat = Array.isArray(f.category) && f.category.length ? ccLabel(f.category[0]) : "";
      const period = f.period?.start ? fmtDate(f.period.start) : "";
      const suffix = [cat, period ? `since ${period}` : ""].filter(Boolean).join(" · ");
      flags.push({ text, suffix });
    }
  }

  if (!opts.skipDenyConsents) {
    for (const c of bundleResources(bundle, "Consent")) {
      const st = String(c.status ?? "").toLowerCase();
      if (
        st === "inactive" ||
        st === "entered-in-error" ||
        String(c.provision?.type ?? "").toLowerCase() !== "deny"
      ) {
        continue;
      }
      const purposes = Array.isArray(c.provision?.purpose)
        ? c.provision.purpose.map((p: any) => String(p?.display || p?.code || "")).filter(Boolean)
        : [];
      const actions = Array.isArray(c.provision?.action)
        ? c.provision.action.map((a: any) => ccLabel(a)).filter(Boolean)
        : [];
      const cat =
        Array.isArray(c.category) && c.category.length ? ccLabel(c.category[0]) : "Consent restriction";
      denyConsents.push(
        purposes.length ? purposes.join(", ") : actions.length ? actions.join(", ") : cat,
      );
    }
  }

  return { flags, denyConsents };
}

export function shc2DownloadFilename(
  shlink?: EmbeddedLink,
  card?: CardInfo | null,
  fileIndex = 0,
  totalFiles = 1,
): string {
  const suffix = totalFiles > 1 ? `-${fileIndex + 1}` : "";
  if (shlink?.url) {
    try {
      const path = new URL(shlink.url).pathname;
      const seg = path.split("/").filter(Boolean).pop() ?? "";
      const stem = seg.replace(/\.(jwe|json|shc2)$/i, "");
      const clean = stem
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (clean) return `${clean}${suffix}.shc2`;
    } catch {
      // fall through
    }
  }
  const fallback = (shlink?.label ?? card?.codecName ?? "record")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${fallback || "record"}${suffix}.shc2`;
}

export function computeCardQr(bytes: Uint8Array, siteRootUrl: string): QrCode | null {
  const digits = bytesToDigits(bytes);
  const text = siteRootUrl + "#" + SCHEME;
  try {
    return encodeQr(
      [
        { mode: "byte", data: text },
        { mode: "numeric", data: digits },
      ],
      { ecLevel: "L" },
    );
  } catch {
    return null;
  }
}

/**
 * Pure 1-bit tamper demo helper: flips 1 bit inside the signed/hashed region
 * AND recomputes the trailing 2-byte check so the forged card reaches crypto verification.
 */
export function createTamperedCardBytes(state: ActiveRecordState): Uint8Array | null {
  const card = state.record.card;
  const envelope = state.record.envelope;
  if (!card || !envelope) return null;
  const tampered = card.bytes.slice();
  if (tampered.length < 16) return null;

  if (envelope.auth.kind === "inline-sig") {
    const sigPos = Math.max(8, tampered.length - 2 - envelope.inner.rawBody.length - 10);
    tampered[sigPos] ^= 0x01;
  } else if (envelope.auth.kind === "hash-bucket") {
    const issLen = tampered[3] ?? 1;
    const saltPos = Math.min(4 + issLen, tampered.length - 3);
    tampered[saltPos] ^= 0x01;
  } else {
    tampered[Math.floor(tampered.length / 2)] ^= 0x01;
  }

  const body = tampered.subarray(0, tampered.length - 2);
  tampered.set(sha256Sync(body).subarray(0, 2), body.length);
  return tampered;
}

export function buildComposeHandoff(
  state: ActiveRecordState,
  fallbackHeading?: string,
): { handoff: ComposeHandoffPayload; targetUrl: string } {
  const { record } = state;
  const file = activeLinkedFile(state.resolvedShlink);
  const isRemote = state.viewMode === "remote" && Boolean(file);
  const activeBundle = isRemote ? file!.bundle : record.bundle;
  const activeText = isRemote ? file!.text : record.text;

  const rawCodecName = isRemote
    ? file?.remoteCodecName
    : state.source.kind === "shc2" && record.card
      ? record.card.codecName
      : state.source.kind === "sample"
        ? "cycle-log"
        : undefined;
  const codecName = rawCodecName && KNOWN_CODECS.has(rawCodecName) ? rawCodecName : undefined;

  let activeSampleName: string | undefined;
  let title: string | undefined;

  if (!isRemote) {
    if (state.source.kind === "sample") {
      activeSampleName = state.source.name;
      title = sampleTitle(state.source.name) || state.source.name;
    } else if (state.source.kind === "shc2" && record.card) {
      const digits = bytesToDigits(record.card.bytes);
      let innerDigits: string | undefined;
      const innerRaw = record.innerRawBody;
      if (innerRaw && record.envelope?.auth.kind !== "none") {
        const innerCard = new Uint8Array(innerRaw.length + 2);
        innerCard.set(innerRaw, 0);
        innerCard.set(sha256Sync(innerRaw).subarray(0, 2), innerRaw.length);
        innerDigits = bytesToDigits(innerCard);
      }
      const matchesCard = (cardDigits: string) =>
        cardDigits === digits || (innerDigits != null && cardDigits === innerDigits);

      if (codecName === "fhir-generic") {
        const g = GENERIC_CARDS.find((x) => matchesCard(x.card));
        if (g) {
          activeSampleName = g.name;
          title = g.title;
        }
      } else if (codecName === "cycle-log") {
        const s = SAMPLE_LIST.find((x) => {
          const d = SAMPLE_CARDS.get(x.name)?.digits;
          return d != null && matchesCard(d);
        });
        if (s) {
          activeSampleName = s.name;
          title = sampleTitle(s.name) || s.name;
        }
      } else if (codecName) {
        const ext = EXTENSIONS.find((e) => e.name === codecName);
        const s = ext?.samples.find((x) => matchesCard(x.card));
        if (s) {
          activeSampleName = s.name;
          title = s.title;
        }
      }
      if (!title) {
        const demo = DEMO_CARDS.find((d) => d.cardBody === digits);
        if (demo) title = demo.title;
      }
    }
  } else if (record.shlink?.label) {
    title = record.shlink.label;
  }

  if (!title && fallbackHeading) {
    title = fallbackHeading;
  }

  const bundleJson = activeBundle
    ? JSON.stringify(activeBundle, null, 2)
    : activeText && activeText.trim().startsWith("{")
      ? activeText
      : undefined;

  const handoffShlink = record.shlink?.url
    ? { url: record.shlink.url, ...(record.shlink.label ? { label: record.shlink.label } : {}) }
    : undefined;

  const handoff: ComposeHandoffPayload = codecName
    ? {
        kind: codecName === "fhir-generic" ? "fhir-bundle" : "codec-preset",
        codec: codecName,
        ...(activeSampleName ? { sample: activeSampleName } : {}),
        ...(bundleJson ? { bundleJson } : {}),
        ...(title ? { title } : {}),
        ...(handoffShlink ? { shlink: handoffShlink } : {}),
      }
    : {
        kind: "fhir-bundle",
        ...(bundleJson ? { bundleJson } : {}),
        ...(title ? { title } : {}),
        ...(handoffShlink ? { shlink: handoffShlink } : {}),
      };

  const targetUrl = codecName
    ? `../compose/?from=view&codec=${encodeURIComponent(codecName)}${activeSampleName ? `&sample=${encodeURIComponent(activeSampleName)}` : ""}`
    : "../compose/?from=view";

  return { handoff, targetUrl };
}

export interface ViewerErrorState {
  heading: string;
  message: string;
  advice?: string;
  auth?: AuthStatus;
}
