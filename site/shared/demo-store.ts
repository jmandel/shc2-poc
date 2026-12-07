// Shared browser demo storage (2-hour TTL + max-8 LRU per namespace), Viewer <-> Compose
// sessionStorage handoff, and demo-origin-aware `fetch` wrapper.
// Browser- and Bun-safe (zero Node.js imports, IIFE-bundle safe).

export const DEMO_ISSUER_HOST = "lab.smarthealth.cards";
export const DEMO_ISSUER_ORIGIN = `https://${DEMO_ISSUER_HOST}`;

export const DEMO_BUCKET_PREFIX = "shc2-demo-bucket:";
export const DEMO_SHL_PREFIX = "shc2-demo-shl:";
export const COMPOSE_HANDOFF_KEY = "shc2:compose-handoff";
export const DEMO_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const DEMO_MAX_ITEMS = 8;

const DEMO_HASH_BUCKET_RE = /^\.well-known\/shc2-hashes\/([0-9a-fA-F]{2,4})\.json$/;
const DEMO_LOCAL_SHL_RE = /^demo-shl\/(local-[0-9a-zA-Z_-]+)\.jwe$/;

/** Returns true when `hostname` is the demo site, localhost, loopback, or a Tailnet host. */
export function isDemoHost(hostname: string, demoIssuerHost = DEMO_ISSUER_HOST): boolean {
  const h = hostname.toLowerCase();
  return (
    h === demoIssuerHost.toLowerCase() ||
    h === "localhost" ||
    h === "127.0.0.1" ||
    h.endsWith(".ts.net")
  );
}

interface StoredDemoMeta {
  key: string;
  savedAt: number;
  expiresAt: number;
}

function normalizeExpiryMs(expiresAt: unknown): number | null {
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
  return expiresAt > 1e12 ? expiresAt : expiresAt * 1000;
}

function isExpired(expiresAt: unknown, nowMs: number): boolean {
  const expMs = normalizeExpiryMs(expiresAt);
  return expMs !== null && expMs <= nowMs;
}

function listLiveDemoEntries(prefix: string, nowMs = Date.now()): StoredDemoMeta[] {
  if (typeof localStorage === "undefined") return [];
  const live: StoredDemoMeta[] = [];
  const expired: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) {
        expired.push(key);
        continue;
      }
      let savedAt = 0;
      let expiresAt = Infinity;
      try {
        const parsed = JSON.parse(raw) as { savedAt?: unknown; expiresAt?: unknown };
        if (typeof parsed?.savedAt === "number" && Number.isFinite(parsed.savedAt)) {
          savedAt = parsed.savedAt;
        }
        const expMs = normalizeExpiryMs(parsed?.expiresAt);
        if (expMs !== null) expiresAt = expMs;
      } catch {
        // Legacy raw string entry: keep alive, evict oldest first when over cap
      }
      if (expiresAt <= nowMs) {
        expired.push(key);
      } else {
        live.push({ key, savedAt, expiresAt });
      }
    }
    for (const k of expired) {
      try {
        localStorage.removeItem(k);
      } catch {
        // ignore removal failures
      }
    }
  } catch {
    return [];
  }
  return live;
}

function pruneDemoNamespace(prefix: string, keepKey: string, nowMs = Date.now()): void {
  if (typeof localStorage === "undefined") return;
  const live = listLiveDemoEntries(prefix, nowMs);
  if (live.length <= DEMO_MAX_ITEMS) return;
  live.sort((a, b) => a.savedAt - b.savedAt);
  let excess = live.length - DEMO_MAX_ITEMS;
  for (const entry of live) {
    if (excess <= 0) break;
    if (entry.key === keepKey) continue;
    try {
      localStorage.removeItem(entry.key);
    } catch {
      // ignore storage errors during eviction
    }
    excess--;
  }
}

/**
 * Saves a signed demo hash-list bucket into `localStorage` under `shc2-demo-bucket:<prefix>`
 * with a 2-hour TTL and max-8 LRU cap.
 */
export function saveDemoBucket(
  prefix: string,
  jws: string,
  bucketJson?: string,
  nowMs = Date.now(),
): boolean {
  if (typeof localStorage === "undefined") return false;
  const normPrefix = prefix.trim().toLowerCase();
  if (!normPrefix) return false;
  const key = `${DEMO_BUCKET_PREFIX}${normPrefix}`;
  listLiveDemoEntries(DEMO_BUCKET_PREFIX, nowMs);
  listLiveDemoEntries(DEMO_SHL_PREFIX, nowMs);
  const payload = JSON.stringify({
    jws,
    bucketJson: bucketJson ?? JSON.stringify({ jws }),
    savedAt: nowMs,
    expiresAt: nowMs + DEMO_TTL_MS,
  });
  try {
    localStorage.setItem(key, payload);
    pruneDemoNamespace(DEMO_BUCKET_PREFIX, key, nowMs);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads a demo hash-list bucket from `localStorage` under `shc2-demo-bucket:<prefix>`,
 * enforcing `expiresAt` TTL (removing and ignoring expired entries). Accepts both JSON
 * `{ jws, bucketJson?, expiresAt? }` and legacy raw compact JWS strings.
 */
export function readDemoBucket(prefix: string, nowMs = Date.now()): string | null {
  if (typeof localStorage === "undefined") return null;
  const normPrefix = prefix.trim().toLowerCase();
  if (!normPrefix) return null;
  const key = `${DEMO_BUCKET_PREFIX}${normPrefix}`;
  let stored: string | null;
  try {
    stored = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (!stored) return null;
  const trimmed = stored.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        jws?: unknown;
        bucketJson?: unknown;
        expiresAt?: unknown;
      };
      if (isExpired(parsed?.expiresAt, nowMs)) {
        try {
          localStorage.removeItem(key);
        } catch {
          // ignore
        }
        return null;
      }
      if (typeof parsed?.bucketJson === "string" && parsed.bucketJson.trim()) {
        return parsed.bucketJson.trim();
      }
      if (typeof parsed?.jws === "string" && parsed.jws.trim()) {
        return JSON.stringify({ jws: parsed.jws.trim() });
      }
      return null;
    } catch {
      return null;
    }
  }
  return trimmed;
}

/**
 * Saves an encrypted local demo SHL JWE into `localStorage` under `shc2-demo-shl:<slug>`
 * with a 2-hour TTL and max-8 LRU cap.
 */
export function saveDemoShl(slug: string, jwe: string, nowMs = Date.now()): boolean {
  if (typeof localStorage === "undefined") return false;
  const cleanSlug = slug.trim();
  if (!cleanSlug) return false;
  const key = `${DEMO_SHL_PREFIX}${cleanSlug}`;
  listLiveDemoEntries(DEMO_BUCKET_PREFIX, nowMs);
  listLiveDemoEntries(DEMO_SHL_PREFIX, nowMs);
  const payload = JSON.stringify({
    jwe,
    savedAt: nowMs,
    expiresAt: nowMs + DEMO_TTL_MS,
  });
  try {
    localStorage.setItem(key, payload);
    pruneDemoNamespace(DEMO_SHL_PREFIX, key, nowMs);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads a local demo SHL JWE from `localStorage` under `shc2-demo-shl:<slug>`,
 * enforcing `expiresAt` TTL (removing and ignoring expired entries). Accepts both JSON
 * `{ jwe, expiresAt? }` and legacy raw compact JWE strings.
 */
export function readDemoShl(slug: string, nowMs = Date.now()): string | null {
  if (typeof localStorage === "undefined") return null;
  const cleanSlug = slug.trim();
  if (!cleanSlug) return null;
  const key = `${DEMO_SHL_PREFIX}${cleanSlug}`;
  let stored: string | null;
  try {
    stored = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (!stored) return null;
  const trimmed = stored.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { jwe?: unknown; expiresAt?: unknown };
      if (isExpired(parsed?.expiresAt, nowMs)) {
        try {
          localStorage.removeItem(key);
        } catch {
          // ignore
        }
        return null;
      }
      if (typeof parsed?.jwe !== "string" || !parsed.jwe.trim()) return null;
      return parsed.jwe.trim();
    } catch {
      return null;
    }
  }
  return trimmed;
}

/** Lists all live (non-expired) demo bucket hash prefixes stored in `localStorage`, sorted ascending. */
export function listDemoBucketHashes(nowMs = Date.now()): string[] {
  return listLiveDemoEntries(DEMO_BUCKET_PREFIX, nowMs)
    .map((entry) => entry.key.slice(DEMO_BUCKET_PREFIX.length))
    .sort();
}

/** Counts live (non-expired) demo buckets and SHLs stored in `localStorage`. */
export function countDemoStorage(nowMs = Date.now()): { buckets: number; shls: number; total: number } {
  const buckets = listLiveDemoEntries(DEMO_BUCKET_PREFIX, nowMs).length;
  const shls = listLiveDemoEntries(DEMO_SHL_PREFIX, nowMs).length;
  return { buckets, shls, total: buckets + shls };
}

/** Removes all demo buckets and demo SHLs from `localStorage` and returns the number of removed entries. */
export function clearDemoStorage(): number {
  if (typeof localStorage === "undefined") return 0;
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(DEMO_BUCKET_PREFIX) || k.startsWith(DEMO_SHL_PREFIX))) {
        keys.push(k);
      }
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    return 0;
  }
  return keys.length;
}

/* ---------- Viewer <-> Composer sessionStorage Handoff ---------- */

export interface ComposeHandoffPayload {
  kind?: "fhir-bundle" | "codec-preset";
  codec?: string;
  sample?: string;
  bundleJson?: string;
  title?: string;
  shlink?: { url: string; label?: string };
}

/**
 * Writes a one-shot handoff payload into `sessionStorage` for `/compose/?from=view`.
 * If `bundleJson` exceeds `sessionStorage` quota and `codec` is present, falls back to storing
 * the metadata without `bundleJson`.
 */
export function writeComposeHandoff(payload: ComposeHandoffPayload): boolean {
  if (typeof sessionStorage === "undefined") return false;
  try {
    sessionStorage.setItem(COMPOSE_HANDOFF_KEY, JSON.stringify(payload));
    return true;
  } catch {
    if (payload.bundleJson && payload.codec) {
      try {
        const { bundleJson: _omit, ...slim } = payload;
        sessionStorage.setItem(COMPOSE_HANDOFF_KEY, JSON.stringify(slim));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

/** Reads, parses, and immediately clears the one-shot handoff payload from `sessionStorage`. */
export function readComposeHandoff(): ComposeHandoffPayload | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(COMPOSE_HANDOFF_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(COMPOSE_HANDOFF_KEY);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as ComposeHandoffPayload;
  } catch {
    try {
      sessionStorage.removeItem(COMPOSE_HANDOFF_KEY);
    } catch {
      // ignore
    }
    return null;
  }
}

/* ---------- Demo-Origin-Aware Fetch Wrapper ---------- */

export interface CreateDemoFetchOptions {
  baseFetch?: typeof fetch;
  demoJwks?: unknown;
  siteRootUrl?: string | URL;
  demoIssuerUrl?: string;
  now?: () => number;
}

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

function embeddedJwksResponse(demoJwks: unknown): Response {
  return new Response(JSON.stringify(demoJwks), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "X-SHC2-Demo-Jwks": "embedded",
    },
  });
}

function tryLocalDemoResponse(relPath: string, method: string, nowMs: number): Response | null {
  if (method !== "GET" || typeof localStorage === "undefined") return null;
  const shlMatch = DEMO_LOCAL_SHL_RE.exec(relPath);
  if (shlMatch) {
    const jwe = readDemoShl(shlMatch[1]!, nowMs);
    if (jwe) {
      return new Response(jwe, {
        status: 200,
        headers: {
          "Content-Type": "application/jose",
          "X-SHC2-Demo-SHL": "localStorage",
        },
      });
    }
  }
  const bucketMatch = DEMO_HASH_BUCKET_RE.exec(relPath);
  if (bucketMatch) {
    const bucketBody = readDemoBucket(bucketMatch[1]!, nowMs);
    if (bucketBody) {
      return new Response(bucketBody, {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-SHC2-Demo-Bucket": "localStorage",
        },
      });
    }
  }
  return null;
}

/**
 * Creates a demo-origin-aware `fetch` wrapper for Viewer and Compose:
 * - On demo hosts (`lab.smarthealth.cards`, `localhost`, `127.0.0.1`, `*.ts.net`), serves
 *   non-expired browser-minted demo SHLs and demo hash-list buckets directly from `localStorage`
 *   (enforcing `expiresAt` TTL on both) via a single lookup path.
 * - Rewrites same-demo relative paths against `siteRootUrl` (default `new URL("../", location.href)`)
 *   while strictly rejecting protocol-relative / cross-origin escapes (`mapped.origin === pageUrl.origin`).
 * - Falls back to embedded `demoJwks` (when provided) for `.well-known/jwks.json`.
 */
export function createDemoFetch(opts: CreateDemoFetchOptions = {}): typeof fetch {
  const baseFetch = opts.baseFetch ?? fetch;
  const demoIssuerUrl = (opts.demoIssuerUrl ?? DEMO_ISSUER_ORIGIN).replace(/\/+$/, "");
  const demoIssuerHost = new URL(demoIssuerUrl).hostname;
  const now = opts.now ?? (() => Date.now());

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (isBrowserHttp()) {
      const pageUrl = new URL(location.href);
      if (isDemoHost(pageUrl.hostname, demoIssuerHost)) {
        const demoPrefixes = Array.from(new Set([`${demoIssuerUrl}/`, `${pageUrl.origin}/`]));
        const matchedPrefix = demoPrefixes.find((p) => urlStr.startsWith(p));
        if (matchedPrefix) {
          const relPathWithQuery = urlStr.slice(matchedPrefix.length);
          const relPath = relPathWithQuery.split("?")[0]!;

          // Single unified localStorage lookup for demo SHLs & demo buckets (TTL enforced on both).
          const localRes = tryLocalDemoResponse(relPath, method, now());
          if (localRes) return localRes;

          // Guard against protocol-relative or cross-origin remapping (e.g. `https://lab.smarthealth.cards///evil.example/x`).
          if (relPathWithQuery.startsWith("/") || relPathWithQuery.startsWith("\\")) {
            return baseFetch(input, init);
          }

          const siteRoot =
            opts.siteRootUrl !== undefined
              ? new URL(
                  opts.siteRootUrl instanceof URL ? opts.siteRootUrl.href : opts.siteRootUrl,
                  pageUrl.href,
                )
              : new URL("../", pageUrl.href);

          let mapped: URL;
          try {
            mapped = new URL(relPathWithQuery, siteRoot);
          } catch {
            return baseFetch(input, init);
          }
          if (mapped.origin !== pageUrl.origin) {
            return baseFetch(input, init);
          }

          let res: Response;
          try {
            res = await baseFetch(mapped.href, init);
          } catch (e) {
            if (method === "GET" && relPath === ".well-known/jwks.json" && opts.demoJwks !== undefined) {
              return embeddedJwksResponse(opts.demoJwks);
            }
            throw e;
          }
          if (!res.ok && method === "GET" && relPath === ".well-known/jwks.json" && opts.demoJwks !== undefined) {
            return embeddedJwksResponse(opts.demoJwks);
          }
          return res;
        }
      }
    } else if (
      method === "GET" &&
      urlStr === `${demoIssuerUrl}/.well-known/jwks.json` &&
      opts.demoJwks !== undefined
    ) {
      return embeddedJwksResponse(opts.demoJwks);
    }

    return baseFetch(input, init);
  }) as typeof fetch;
}
