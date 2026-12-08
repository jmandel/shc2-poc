/**
 * web/core/viewer/aliases.ts — Pure, deterministic root & viewer deep-link alias resolver.
 *
 * Maps human-friendly fragments (`#cgm-agp`, `#cgm-agp/libre-14d`, `#copper-iud`,
 * `#cycle-log/power-tracker`, `#ips-full`, `#fhir-generic`, `#demo/<id>`, `#trust/<id>`)
 * to their exact pre-encoded card bytes and canonical `#shc2:/b/...` hash.
 *
 * Zero DOM, zero React, zero network I/O.
 */
import { sha256Sync } from "../../../src/sha256.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, SCHEME, toLinkText } from "../../../src/transport.ts";
import { CARDS, DEMO_CARDS, EXTENSIONS, GENERIC_CARDS, SAMPLES } from "./data.ts";
import {
  collectRootRedirectAliases,
  DEMO_NAMESPACES,
  HOMEPAGE_SECTION_IDS,
  normalizeAliasKey,
  VISION_RX_ALIAS,
} from "./alias-keys.ts";

export { HOMEPAGE_SECTION_IDS, normalizeAliasKey };

export interface ResolvedCardAlias {
  canonicalKey: string;
  codecName: string;
  sampleName: string;
  cardBytes: Uint8Array;
  compactHash: string;
}

export interface MatchedSampleInfo {
  canonicalKey: string;
  codecName: string;
  sampleName: string;
  title?: string;
}

interface AliasEntry {
  canonicalKey: string;
  codecName: string;
  sampleName: string;
  title?: string;
  cardSource: { kind: "digits"; digits: string } | { kind: "linkBody"; body: string };
  cachedBytes?: Uint8Array;
  cachedHash?: string;
  cachedDigits?: string;
}

const CYCLE_LOG_FEATURED = "copper-iud";
const FHIR_GENERIC_FEATURED = "childhood-immunizations-2020";

function decodeEntryBytes(entry: AliasEntry): Uint8Array {
  if (!entry.cachedBytes) {
    entry.cachedBytes =
      entry.cardSource.kind === "digits"
        ? digitsToBytes(entry.cardSource.digits)
        : cardBytesFromText(SCHEME + entry.cardSource.body);
  }
  return entry.cachedBytes;
}

function getEntryDigits(entry: AliasEntry): string {
  if (!entry.cachedDigits) {
    entry.cachedDigits =
      entry.cardSource.kind === "digits" ? entry.cardSource.digits : bytesToDigits(decodeEntryBytes(entry));
  }
  return entry.cachedDigits;
}

function materialize(entry: AliasEntry): ResolvedCardAlias {
  const bytes = decodeEntryBytes(entry);
  if (!entry.cachedHash) {
    entry.cachedHash = toLinkText(bytes, "#");
  }
  return {
    canonicalKey: entry.canonicalKey,
    codecName: entry.codecName,
    sampleName: entry.sampleName,
    cardBytes: bytes.slice(),
    compactHash: entry.cachedHash,
  };
}

interface AliasIndex {
  exact: Map<string, AliasEntry>;
  bareUnique: Map<string, AliasEntry>;
  entries: AliasEntry[];
  rootAliases: string[];
}

let cachedIndex: AliasIndex | null = null;

function buildAliasIndex(): AliasIndex {
  const exact = new Map<string, AliasEntry>();
  const byCanonical = new Map<string, AliasEntry>();
  const bareCandidates = new Map<string, Map<string, AliasEntry>>();

  const registerBare = (bareName: string, entry: AliasEntry) => {
    const k = normalizeAliasKey(bareName);
    if (!k || k.includes("/")) return;
    let map = bareCandidates.get(k);
    if (!map) {
      map = new Map();
      bareCandidates.set(k, map);
    }
    map.set(entry.canonicalKey.toLowerCase(), entry);
  };

  const addEntry = (entry: AliasEntry): AliasEntry => {
    const canonKey = entry.canonicalKey.toLowerCase();
    const existing = byCanonical.get(canonKey);
    if (existing) return existing;
    byCanonical.set(canonKey, entry);
    exact.set(canonKey, entry);
    return entry;
  };

  // 1. cycle-log cards
  const cycleTitleByName = new Map(SAMPLES.map((s) => [s.name, s.title]));
  const cycleEntries: AliasEntry[] = [];
  for (const c of CARDS) {
    const entry = addEntry({
      canonicalKey: `cycle-log/${c.name}`,
      codecName: "cycle-log",
      sampleName: c.name,
      title: cycleTitleByName.get(c.name),
      cardSource: { kind: "digits", digits: c.card },
    });
    cycleEntries.push(entry);
    registerBare(c.name, entry);
  }
  const featuredCycle =
    cycleEntries.find((e) => e.sampleName === CYCLE_LOG_FEATURED) ?? cycleEntries[0];
  if (featuredCycle) {
    exact.set("cycle-log", featuredCycle);
  }

  // 2. fhir-generic cards
  const genericEntries: AliasEntry[] = [];
  for (const g of GENERIC_CARDS) {
    const entry = addEntry({
      canonicalKey: `fhir-generic/${g.name}`,
      codecName: "fhir-generic",
      sampleName: g.name,
      title: g.title,
      cardSource: { kind: "digits", digits: g.card },
    });
    genericEntries.push(entry);
    registerBare(g.name, entry);
  }
  const featuredGeneric =
    genericEntries.find((e) => e.sampleName === FHIR_GENERIC_FEATURED) ?? genericEntries[0];
  if (featuredGeneric) {
    exact.set("fhir-generic", featuredGeneric);
  }

  // 3. Extension codecs
  for (const ext of EXTENSIONS) {
    const extEntries: AliasEntry[] = [];
    for (const s of ext.samples) {
      const entry = addEntry({
        canonicalKey: `${ext.name}/${s.name}`,
        codecName: ext.name,
        sampleName: s.name,
        title: s.title,
        cardSource: { kind: "digits", digits: s.card },
      });
      extEntries.push(entry);
      registerBare(s.name, entry);
    }
    const featured =
      extEntries.find((e) => e.sampleName === ext.featuredSample) ?? extEntries[0];
    if (featured) {
      exact.set(ext.name.toLowerCase(), featured);
    }
    if (ext.name === "eye-exam") {
      const rxEntry = extEntries.find((e) => e.sampleName === "glasses-and-contacts-rx");
      if (rxEntry) {
        exact.set(VISION_RX_ALIAS, rxEntry);
        exact.set(`${VISION_RX_ALIAS}/glasses-and-contacts-rx`, rxEntry);
      }
    }
  }

  // 4. DEMO_CARDS (`<id>`, `demo/<id>`, `trust/<id>`, `demo/<slug>`, `trust/<slug>`)
  let firstDemo: AliasEntry | undefined;
  for (const d of DEMO_CARDS) {
    const idNorm = normalizeAliasKey(d.id);
    const idParts = d.id.split("/");
    const slug = idParts.length > 1 ? idParts.slice(1).join("/") : d.id;
    const sampleFromKey = d.sampleKey?.includes("/")
      ? d.sampleKey.split("/").slice(1).join("/")
      : slug;
    const cardSource =
      d.isLinkForm || d.cardBody.startsWith("b/")
        ? ({ kind: "linkBody", body: d.cardBody } as const)
        : ({ kind: "digits", digits: d.cardBody } as const);

    const existing = byCanonical.get(idNorm);
    const entry =
      existing ??
      addEntry({
        canonicalKey: d.id,
        codecName: d.codecName,
        sampleName: sampleFromKey,
        title: d.title,
        cardSource,
      });

    if (!firstDemo) firstDemo = entry;
    registerBare(slug, entry);
    for (const ns of DEMO_NAMESPACES) {
      exact.set(`${ns}/${idNorm}`, entry);
      const slugNorm = normalizeAliasKey(slug);
      if (slugNorm && !exact.has(`${ns}/${slugNorm}`)) {
        exact.set(`${ns}/${slugNorm}`, entry);
      }
    }
  }
  if (firstDemo) {
    for (const ns of DEMO_NAMESPACES) {
      exact.set(ns, firstDemo);
    }
  }

  // 5. Bare unique record names
  const bareUnique = new Map<string, AliasEntry>();
  for (const [bare, targets] of bareCandidates) {
    if (targets.size === 1) {
      bareUnique.set(bare, targets.values().next().value!);
    }
  }

  const rootAliases = collectRootRedirectAliases({
    cycleLogSamples: CARDS.map((c) => c.name),
    genericSamples: GENERIC_CARDS.map((g) => g.name),
    extensions: EXTENSIONS,
    demoIds: DEMO_CARDS.map((d) => d.id),
  });

  return {
    exact,
    bareUnique,
    entries: [...byCanonical.values()],
    rootAliases,
  };
}

function getIndex(): AliasIndex {
  if (!cachedIndex) cachedIndex = buildAliasIndex();
  return cachedIndex;
}

/**
 * Resolve a codec, `<codec>/<record>`, `demo/<id>`, `trust/<id>`, or unambiguous bare `<record>`
 * alias to its canonical card bytes and compact `#shc2:/b/...` hash.
 */
export function resolveCardAlias(raw: string): ResolvedCardAlias | null {
  const key = normalizeAliasKey(raw);
  if (!key || key.startsWith("shc2:")) return null;
  const idx = getIndex();
  const hit = idx.exact.get(key) ?? idx.bareUnique.get(key);
  return hit ? materialize(hit) : null;
}

/**
 * Return all valid root-level redirect keys (first path segment after `#`).
 * Used by tests and verified against `HOMEPAGE_SECTION_IDS`.
 */
export function listRootRedirectAliases(): string[] {
  return [...getIndex().rootAliases];
}

/**
 * Reverse-lookup the catalog codec/sample preset for a decoded card's raw bytes
 * (matching either the exact card bytes or, for signed/hash-listed cards, its unsigned inner card).
 */
export function lookupSampleNameForBytes(
  bytes: Uint8Array,
  innerRawBody?: Uint8Array | null,
): MatchedSampleInfo | null {
  const idx = getIndex();
  const digits = bytesToDigits(bytes);

  let innerDigits: string | undefined;
  if (innerRawBody && innerRawBody.length > 0 && innerRawBody.length + 2 !== bytes.length) {
    const innerCard = new Uint8Array(innerRawBody.length + 2);
    innerCard.set(innerRawBody, 0);
    innerCard.set(sha256Sync(innerRawBody).subarray(0, 2), innerRawBody.length);
    innerDigits = bytesToDigits(innerCard);
  }

  let innerHit: AliasEntry | null = null;
  for (const entry of idx.entries) {
    const entryDigits = getEntryDigits(entry);
    if (entryDigits === digits) {
      return {
        canonicalKey: entry.canonicalKey,
        codecName: entry.codecName,
        sampleName: entry.sampleName,
        ...(entry.title ? { title: entry.title } : {}),
      };
    }
    if (!innerHit && innerDigits && entryDigits === innerDigits) {
      innerHit = entry;
    }
  }

  if (innerHit) {
    return {
      canonicalKey: innerHit.canonicalKey,
      codecName: innerHit.codecName,
      sampleName: innerHit.sampleName,
      ...(innerHit.title ? { title: innerHit.title } : {}),
    };
  }

  return null;
}
