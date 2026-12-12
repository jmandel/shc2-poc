import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MerkleIntegrityError,
  MerkleNotFoundError,
  MerkleObjectFetcher,
  MKV1_ENCODING_RAW,
  MKV1_MAGIC,
  MKV1_VERSION,
  collectManifestChildRefs,
  computeSha256Hex,
  decodeCanonicalCbor,
  parseManifestObject,
  parseMkv1Envelope,
  verifyObjectSha256,
  type MerkleFetchProgress,
  type MerkleManifest,
} from "./merkle-store.ts";
import {
  MerkleWorkerClient,
  canUseMerkleWorker,
  decodeMerkleCardInWorker,
  encodeMerkleCardInWorker,
  type MerkleWorkerProgress,
} from "./merkle-worker.ts";
import {
  MerkleWasmDecoder,
  MerkleWasmEncoder,
  decodeMerkleCard,
  encodeMerkleCard,
  isMerkleCardBytes,
  parseMerkleCardHeader,
  resetMerkleWasmSingletons,
} from "./merkle-wasm.ts";
import {
  COMPACT_PREPARE_POLICY,
  VERBATIM_PREPARE_POLICY,
  prepareBundle,
  prepareBundleSync,
} from "./prepare.ts";
import {
  createPrepareBudgetStep,
  fitBundleWithPreparation,
  type BudgetStep,
} from "./budget.ts";
import { thinBundleForEncode } from "./from-bundle.ts";
import {
  MERKLE_CODEC_ID,
  isMerkleCard,
  isMerklePayload,
  packAuthHashCheck,
  packMerkleCard,
  parse,
  parseEnvelope,
} from "./card.ts";
import {
  MERKLE_CODEC_INFO,
  decodeMerkleHost,
  isMerkleCodecRef,
  usesUnifiedMerkleWasm,
} from "./host.ts";
import {
  MERKLE_DECODE_WASM_LOCAL_PATH,
  MERKLE_ENCODE_WASM_LOCAL_PATH,
} from "./wasm-loader.ts";
import { asBufferSource, concatBytes } from "./encoding.ts";

/* ---------- Minimal Canonical CBOR Encoder (Test Fixture Builder) ---------- */

const utf8Enc = new TextEncoder();

function encodeCborUint(major: number, n: number): Uint8Array {
  const m = major << 5;
  if (n < 24) return Uint8Array.of(m | n);
  if (n < 256) return Uint8Array.of(m | 24, n);
  if (n < 65536) return Uint8Array.of(m | 25, (n >> 8) & 0xff, n & 0xff);
  return Uint8Array.of(m | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}

function encodeCborValue(val: unknown): Uint8Array {
  if (typeof val === "string") {
    const b = utf8Enc.encode(val);
    return concatBytes(encodeCborUint(3, b.length), b);
  }
  if (typeof val === "number" && Number.isInteger(val) && val >= 0) {
    return encodeCborUint(0, val);
  }
  if (Array.isArray(val)) {
    return concatBytes(encodeCborUint(4, val.length), ...val.map(encodeCborValue));
  }
  if (val && typeof val === "object") {
    const entries = Object.entries(val as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => ({ kBytes: encodeCborValue(k), vBytes: encodeCborValue(v) }));
    entries.sort((a, b) => {
      const len = Math.min(a.kBytes.length, b.kBytes.length);
      for (let i = 0; i < len; i++) {
        if (a.kBytes[i]! !== b.kBytes[i]!) return a.kBytes[i]! - b.kBytes[i]!;
      }
      return a.kBytes.length - b.kBytes.length;
    });
    return concatBytes(
      encodeCborUint(5, entries.length),
      ...entries.flatMap((e) => [e.kBytes, e.vBytes]),
    );
  }
  throw new Error(`Unsupported CBOR test fixture value: ${typeof val}`);
}

function makeRawMkv1(kindCode: number, payload: Uint8Array): Uint8Array {
  return concatBytes(MKV1_MAGIC, Uint8Array.of(MKV1_VERSION, kindCode, MKV1_ENCODING_RAW), payload);
}

async function buildSyntheticManifestFixture() {
  const schemaBytes = makeRawMkv1(2, encodeCborValue({ id: "test-schema-v1", fhir_version: "R4" }));
  const textModelBytes = makeRawMkv1(8, concatBytes(utf8Enc.encode("TM01"), new Uint8Array(64)));
  const vocab1Bytes = makeRawMkv1(3, encodeCborValue({ id: "test-vocab-loinc" }));
  const vocab2Bytes = makeRawMkv1(3, encodeCborValue({ id: "test-vocab-snomed" }));
  const priorBytes = makeRawMkv1(4, encodeCborValue({ id: "test-prior-v1" }));
  const tableBytes = makeRawMkv1(5, encodeCborValue({ id: "test-table-v1" }));
  const viewBytes = makeRawMkv1(6, encodeCborValue({ id: "test-view-v1" }));

  const schemaHash = await computeSha256Hex(schemaBytes);
  const textModelHash = await computeSha256Hex(textModelBytes);
  const vocab1Hash = await computeSha256Hex(vocab1Bytes);
  const vocab2Hash = await computeSha256Hex(vocab2Bytes);
  const priorHash = await computeSha256Hex(priorBytes);
  const tableHash = await computeSha256Hex(tableBytes);
  const viewHash = await computeSha256Hex(viewBytes);

  const manifestObj: MerkleManifest = {
    id: "synthetic-test-domain-v1",
    schema: schemaHash,
    text_model: textModelHash,
    vocab: [vocab1Hash, vocab2Hash],
    prior: [priorHash],
    table: [tableHash],
    view: [viewHash],
  };

  const manifestBytes = makeRawMkv1(1, encodeCborValue(manifestObj));
  const manifestHash = await computeSha256Hex(manifestBytes);

  const allObjects = new Map<string, Uint8Array>([
    [manifestHash, manifestBytes],
    [schemaHash, schemaBytes],
    [textModelHash, textModelBytes],
    [vocab1Hash, vocab1Bytes],
    [vocab2Hash, vocab2Bytes],
    [priorHash, priorBytes],
    [tableHash, tableBytes],
    [viewHash, viewBytes],
  ]);

  return { manifestObj, manifestHash, manifestBytes, schemaHash, vocab1Hash, allObjects };
}

function makeRichSampleBundle() {
  return {
    resourceType: "Bundle",
    type: "document",
    timestamp: "2026-05-01T10:00:00Z",
    meta: {},
    entry: [
      {
        fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
        resource: {
          resourceType: "Composition",
          id: "comp-1",
          meta: { profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips"] },
          text: { status: "generated", div: "<div>Auto-generated summary</div>" },
          status: "final",
          type: {
            coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }],
            text: "Patient Summary",
          },
          subject: { reference: "urn:uuid:22222222-2222-4222-8222-222222222222" },
          date: "2026-05-01T10:00:00Z",
          title: "International Patient Summary",
          section: [
            {
              title: "Observations",
              text: { status: "extensions", div: "<div>Extensions section narrative</div>" },
              entry: [{ reference: "Observation/obs-bp-1" }],
            },
            {
              title: "Clinician Notes",
              text: { status: "additional", div: "<div>Clinician handwritten note: must keep!</div>" },
              entry: [{ reference: "https://ehr.example.org/fhir/Observation/obs-bp-1" }],
            },
          ],
        },
      },
      {
        fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
        resource: {
          resourceType: "Patient",
          id: "pat-42",
          meta: {},
          contained: [
            {
              resourceType: "Organization",
              id: "org-contained-1",
              name: "Example Clinic",
              text: { status: "generated", div: "<div>Contained generated narrative</div>" },
            },
          ],
          name: [{ family: "Doe", given: ["Jane"] }],
          gender: "female",
          birthDate: "1985-04-12",
          managingOrganization: { reference: "#org-contained-1" },
        },
      },
      {
        fullUrl: "https://ehr.example.org/fhir/Observation/obs-bp-1",
        resource: {
          resourceType: "Observation",
          id: "obs-bp-1",
          text: { status: "additional", div: "<div>Clinician additional narrative on Observation</div>" },
          status: "final",
          code: {
            coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }],
            text: "Systolic BP",
          },
          subject: { reference: "urn:uuid:22222222-2222-4222-8222-222222222222" },
          effectiveDateTime: "2026-05-01T09:30:00Z",
          valueQuantity: { value: 120, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
        },
      },
    ],
  };
}

/* ---------- 1. MKV1 Envelope, CBOR & MerkleObjectFetcher Tests ---------- */

describe("src/merkle-store.ts — MKV1 envelope & MerkleObjectFetcher", () => {
  test("parseMkv1Envelope & parseManifestObject validate headers and decode canonical CBOR", async () => {
    const fx = await buildSyntheticManifestFixture();
    const env = parseMkv1Envelope(fx.manifestBytes);
    expect(env.version).toBe(1);
    expect(env.kind).toBe("manifest");
    expect(env.encoding).toBe("raw");

    const parsed = await parseManifestObject(fx.manifestBytes);
    expect(parsed).toEqual(fx.manifestObj);

    const refs = collectManifestChildRefs(parsed);
    expect(refs.map((r) => r.kind)).toEqual(["schema", "text_model", "vocab", "vocab", "prior", "table", "view"]);

    expect(() => parseMkv1Envelope(new Uint8Array([0x4d, 0x4b]))).toThrow(/truncated/i);
    expect(() => parseMkv1Envelope(new Uint8Array([0, 0, 0, 0, 1, 1, 0]))).toThrow(/magic/i);
    expect(() => parseMkv1Envelope(new Uint8Array([0x4d, 0x4b, 0x56, 0x31, 2, 1, 0]))).toThrow(/version/i);
    expect(() => parseMkv1Envelope(new Uint8Array([0x4d, 0x4b, 0x56, 0x31, 1, 99, 0]))).toThrow(/kind/i);
    expect(() => decodeCanonicalCbor(Uint8Array.of(0x9f, 0xff))).toThrow(/indefinite/i);
  });

  test("cold HTTP fetch via local Bun server -> WebCrypto SHA-256 verify -> cache hit on 2nd read -> parallel manifest resolution", async () => {
    const fx = await buildSyntheticManifestFixture();
    const requestLog: string[] = [];
    let currentInFlight = 0;
    let maxConcurrent = 0;

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        requestLog.push(url.pathname);
        currentInFlight++;
        if (currentInFlight > maxConcurrent) maxConcurrent = currentInFlight;
        // Brief delay to prove parallel Promise.all execution across child objects
        await Bun.sleep(10);
        currentInFlight--;

        const m = url.pathname.match(/^\/(?:\.well-known\/shc2-packs|packs)\/([0-9a-f]{64})\.bin$/);
        if (m) {
          const blob = fx.allObjects.get(m[1]!);
          if (blob) {
            return new Response(asBufferSource(blob), {
              headers: {
                "content-type": "application/octet-stream",
                "cache-control": "public, max-age=31536000, immutable",
              },
            });
          }
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const fetcher = new MerkleObjectFetcher({
        issuer: origin,
        mirrors: [`${origin}/packs`],
        enableBrowserCache: false,
      });

      // 1. Cold fetch of a single object hits issuer /.well-known/shc2-packs/<sha256>.bin
      const first = await fetcher.fetchObject(fx.schemaHash);
      expect(first.verified).toBe(true);
      expect(first.source).toBe("issuer");
      expect(first.url).toBe(`${origin}/.well-known/shc2-packs/${fx.schemaHash}.bin`);
      expect(requestLog.length).toBe(1);

      let tel = fetcher.getTelemetry();
      expect(tel.networkFetches).toBe(1);
      expect(tel.cacheHits).toBe(0);
      expect(tel.bytesFetched).toBe(first.bytes.length);

      // 2. Second fetch hits in-memory cache with ZERO network calls
      const second = await fetcher.fetchObject(fx.schemaHash);
      expect(second.source).toBe("memory");
      expect(requestLog.length).toBe(1);
      tel = fetcher.getTelemetry();
      expect(tel.networkFetches).toBe(1);
      expect(tel.cacheHits).toBe(1);

      // 3. Concurrent in-flight deduplication: 5 parallel calls for vocab1 -> only 1 HTTP GET
      const beforeDedup = requestLog.length;
      const dedupResults = await Promise.all(
        Array.from({ length: 5 }, () => fetcher.fetchObject(fx.vocab1Hash)),
      );
      expect(dedupResults.every((r) => r.sha256 === fx.vocab1Hash)).toBe(true);
      expect(requestLog.length).toBe(beforeDedup + 1);

      // 4. Full manifest + parallel missing-child fetch (schema + vocab1 already cached!)
      maxConcurrent = 0;
      const resolved = await fetcher.fetchManifestWithChildren(fx.manifestHash);
      expect(resolved.manifest).toEqual(fx.manifestObj);
      expect(resolved.objects.size).toBe(8);
      // 5 uncached children fetched concurrently in parallel (dict, vocab2, prior, table, view)
      expect(maxConcurrent).toBeGreaterThanOrEqual(2);
      // Total HTTP requests = 8 distinct objects (manifest + 7 children), zero duplicate fetches!
      expect(requestLog.length).toBe(8);
      expect(resolved.telemetry.networkFetches).toBe(8);
      expect(resolved.telemetry.resolvedObjects.length).toBe(8);
      const manifestEntry = resolved.telemetry.resolvedObjects.find((o) => o.sha256 === fx.manifestHash);
      expect(manifestEntry?.kind).toBe("manifest");
      expect(manifestEntry?.id).toBe("synthetic-test-domain-v1");
      expect(manifestEntry?.verified).toBe(true);

      // 5. Repeat manifest resolution -> 100% cache hits, 0 additional network requests
      const beforeRepeat = requestLog.length;
      const resolvedAgain = await fetcher.fetchManifestWithChildren(fx.manifestHash);
      expect(requestLog.length).toBe(beforeRepeat);
      expect(resolvedAgain.telemetry.networkFetches).toBe(8);
      expect(resolvedAgain.telemetry.cacheHits).toBeGreaterThanOrEqual(8);
    } finally {
      server.stop(true);
    }
  });

  test("rejects 1-bit tampered blob immediately with MerkleIntegrityError and never caches it", async () => {
    const fx = await buildSyntheticManifestFixture();
    const tampered = fx.allObjects.get(fx.schemaHash)!.slice();
    // Flip exactly 1 bit in the last byte!
    tampered[tampered.length - 1]! ^= 0x01;

    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(tampered, {
          headers: { "content-type": "application/octet-stream" },
        });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const fetcher = new MerkleObjectFetcher({
        issuer: origin,
        enableBrowserCache: false,
      });

      await expect(fetcher.fetchObject(fx.schemaHash)).rejects.toBeInstanceOf(MerkleIntegrityError);
      expect(fetcher.hasObject(fx.schemaHash)).toBe(false);
      expect(fetcher.getTelemetry().networkFetches).toBe(0);
      expect(fetcher.getTelemetry().resolvedObjects.length).toBe(0);

      // Direct helper also rejects 1-bit flip
      await expect(verifyObjectSha256(tampered, fx.schemaHash)).rejects.toBeInstanceOf(MerkleIntegrityError);
    } finally {
      server.stop(true);
    }
  });

  test("falls back from issuer 404 to mirror /packs/<sha256>.bin and throws MerkleNotFoundError when all fail", async () => {
    const fx = await buildSyntheticManifestFixture();
    const seenPaths: string[] = [];

    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        seenPaths.push(url.pathname);
        if (url.pathname === `/packs/${fx.schemaHash}.bin`) {
          return new Response(asBufferSource(fx.allObjects.get(fx.schemaHash)!));
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const fetcher = new MerkleObjectFetcher({
        issuer: origin,
        mirrors: [`${origin}/packs`],
        enableBrowserCache: false,
      });

      const res = await fetcher.fetchObject(fx.schemaHash);
      expect(res.source).toBe("mirror");
      expect(seenPaths).toEqual([
        `/.well-known/shc2-packs/${fx.schemaHash}.bin`,
        `/packs/${fx.schemaHash}.bin`,
      ]);

      const missingHash = "0".repeat(64);
      await expect(fetcher.fetchObject(missingHash)).rejects.toBeInstanceOf(MerkleNotFoundError);
    } finally {
      server.stop(true);
    }
  });

  test("reads real Brotli-compressed MKV1 manifests from web/generated/packs when present", async () => {
    const manifestsJsonPath = "web/generated/packs/manifests.json";
    if (!existsSync(manifestsJsonPath)) return;
    const manifestsJson = JSON.parse(readFileSync(manifestsJsonPath, "utf8")) as {
      manifests: Record<string, string>;
      objects_dir: string;
    };
    const fetcher = new MerkleObjectFetcher({
      localDir: join("web/generated/packs", manifestsJson.objects_dir),
      enableBrowserCache: false,
    });
    const ipsHash = manifestsJson.manifests.ips;
    if (!ipsHash) return;

    const resolved = await fetcher.fetchManifestWithChildren(ipsHash);
    expect(resolved.manifest.id).toBeTruthy();
    expect(resolved.manifest.schema).toMatch(/^[0-9a-f]{64}$/);
    expect(resolved.manifest.vocab.length).toBeGreaterThan(0);
    expect(resolved.objects.size).toBe(1 + resolved.childRefs.length);
  });

  test("Browser Cache API layer caches verified objects and discards corrupted cache entries", async () => {
    const fx = await buildSyntheticManifestFixture();
    const store = new Map<string, Response>();
    const fakeCache = {
      async match(key: RequestInfo | URL) {
        const hit = store.get(String(key));
        return hit ? hit.clone() : undefined;
      },
      async put(key: RequestInfo | URL, res: Response) {
        store.set(String(key), res.clone());
      },
    };
    const prevCaches = (globalThis as any).caches;
    (globalThis as any).caches = {
      async open() {
        return fakeCache;
      },
    };

    let fetchCount = 0;
    const server = Bun.serve({
      port: 0,
      fetch() {
        fetchCount++;
        return new Response(asBufferSource(fx.allObjects.get(fx.schemaHash)!));
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;

      // Cold fetch populates Cache API
      const fetcher1 = new MerkleObjectFetcher({ issuer: origin, enableBrowserCache: true });
      const res1 = await fetcher1.fetchObject(fx.schemaHash);
      expect(res1.source).toBe("issuer");
      expect(fetchCount).toBe(1);
      await Bun.sleep(10); // allow fire-and-forget cache.put

      // Fresh fetcher instance (empty memory Map) hits Cache API with 0 network calls!
      const fetcher2 = new MerkleObjectFetcher({ issuer: origin, enableBrowserCache: true });
      const res2 = await fetcher2.fetchObject(fx.schemaHash);
      expect(res2.source).toBe("cache-api");
      expect(fetchCount).toBe(1);

      // Corrupt the cached entry by flipping 1 bit -> fetcher3 rejects cached bytes & re-fetches cleanly
      const corrupted = fx.allObjects.get(fx.schemaHash)!.slice();
      corrupted[corrupted.length - 1]! ^= 0x80;
      store.set(`https://shc2-merkle-cache.local/${fx.schemaHash}.bin`, new Response(asBufferSource(corrupted)));

      const fetcher3 = new MerkleObjectFetcher({ issuer: origin, enableBrowserCache: true });
      const res3 = await fetcher3.fetchObject(fx.schemaHash);
      expect(res3.source).toBe("issuer");
      expect(fetchCount).toBe(2);
    } finally {
      server.stop(true);
      if (prevCaches === undefined) delete (globalThis as any).caches;
      else (globalThis as any).caches = prevCaches;
    }
  });
});

/* ---------- 2. Prepare & Thinning Integration Tests ---------- */

describe("src/prepare.ts, src/budget.ts & src/from-bundle.ts — PreparePolicy & ThinningReport", () => {
  test("verbatim mode preserves bundle identically without mutating input", () => {
    const input = makeRichSampleBundle();
    const snapshot = JSON.stringify(input);
    const { bundle, thinningReport } = prepareBundleSync(input, VERBATIM_PREPARE_POLICY);

    expect(JSON.stringify(input)).toBe(snapshot);
    expect(bundle).toEqual(input);
    expect(thinningReport.mode).toBe("verbatim");
    expect(thinningReport.changed).toBe(false);
    expect(thinningReport.savedBytes).toBe(0);
    expect(thinningReport.strippedIds).toBe(0);
    expect(thinningReport.keptIds).toBe(3);
    expect(thinningReport.preservedNarratives).toBe(2);
  });

  test("compact mode rewrites refs, drops fullUrl, respects keepIdsFor & protected refs, strips empty meta & generated narratives, and is idempotent", () => {
    const input = makeRichSampleBundle();
    const snapshot = JSON.stringify(input);

    const { bundle: rawPrepared, thinningReport } = prepareBundleSync(input, {
      ...COMPACT_PREPARE_POLICY,
      keepIdsFor: ["Patient"],
    });
    const bundle = rawPrepared as any;

    // Input never mutated
    expect(JSON.stringify(input)).toBe(snapshot);

    // Entry fullUrls dropped after rewriting internal refs to resource:0..2
    expect(bundle.entry.map((e: any) => e.fullUrl)).toEqual([undefined, undefined, undefined]);

    // Internal refs rewritten across urn:uuid:, ResourceType/id, and HTTP URL
    expect(bundle.entry[0].resource.subject.reference).toBe("resource:1");
    expect(bundle.entry[0].resource.section[0].entry[0].reference).toBe("resource:2");
    expect(bundle.entry[0].resource.section[1].entry[0].reference).toBe("resource:2");
    expect(bundle.entry[2].resource.subject.reference).toBe("resource:1");
    // Contained #id reference & contained[].id strictly preserved!
    expect(bundle.entry[1].resource.managingOrganization.reference).toBe("#org-contained-1");
    expect(bundle.entry[1].resource.contained[0].id).toBe("org-contained-1");

    // IDs: Composition & Observation stripped, Patient kept via keepIdsFor
    expect(bundle.entry[0].resource.id).toBeUndefined();
    expect(bundle.entry[1].resource.id).toBe("pat-42");
    expect(bundle.entry[2].resource.id).toBeUndefined();

    // Empty meta: {} stripped on Bundle & Patient; non-empty meta.profile preserved on Composition
    expect(bundle.meta).toBeUndefined();
    expect(bundle.entry[1].resource.meta).toBeUndefined();
    expect(bundle.entry[0].resource.meta).toEqual({
      profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips"],
    });

    // Narratives: top-level status:"generated" stripped; status:"additional" & CodeableConcept.text preserved
    expect(bundle.entry[0].resource.text).toBeUndefined();
    expect(bundle.entry[2].resource.text).toEqual({
      status: "additional",
      div: "<div>Clinician additional narrative on Observation</div>",
    });
    expect(bundle.entry[0].resource.type.text).toBe("Patient Summary");
    expect(bundle.entry[2].resource.code.text).toBe("Systolic BP");

    // Transparent ThinningReport counts
    expect(thinningReport.mode).toBe("prepared");
    expect(thinningReport.changed).toBe(true);
    expect(thinningReport.droppedFullUrls).toBe(3);
    expect(thinningReport.rewrittenEntries).toBe(3);
    expect(thinningReport.rewrittenRefs).toBe(4);
    expect(thinningReport.strippedIds).toBe(2);
    expect(thinningReport.keptIds).toBe(1);
    expect(thinningReport.strippedEmptyMeta).toBe(2);
    expect(thinningReport.strippedNarratives).toBe(1);
    expect(thinningReport.preservedNarratives).toBe(1);
    expect(thinningReport.savedBytes).toBeGreaterThan(0);
    expect(thinningReport.changes.length).toBe(4);
    expect(thinningReport.receipts.length).toBe(4);

    // Protected refs check: when refs="preserve" & stripIds=true, referenced Patient/pat-42 & Observation/obs-bp-1 IDs stay!
    const preservedRefRes = prepareBundleSync(input, {
      refs: "preserve",
      stripIds: true,
      stripEmptyMeta: false,
      stripGeneratedNarratives: false,
    });
    expect((preservedRefRes.bundle as any).entry[0].resource.id).toBeUndefined(); // Composition unreferenced -> stripped
    expect((preservedRefRes.bundle as any).entry[1].resource.id).toBe("pat-42"); // referenced by Observation -> kept!
    expect((preservedRefRes.bundle as any).entry[2].resource.id).toBe("obs-bp-1"); // referenced by Composition -> kept!

    // Idempotence check
    const secondPass = prepareBundleSync(bundle, {
      ...COMPACT_PREPARE_POLICY,
      keepIdsFor: ["Patient"],
    });
    expect(secondPass.bundle).toEqual(bundle);
    expect(secondPass.thinningReport.changed).toBe(false);
    expect(secondPass.thinningReport.savedBytes).toBe(0);
  });

  test("relative references resolve only within the referring server", () => {
    const patient = (host: string) => ({
      fullUrl: "https://" + host + "/fhir/Patient/1",
      resource: { resourceType: "Patient", id: "1" },
    });
    const obs = {
      fullUrl: "https://b.example/fhir/Observation/2",
      resource: { resourceType: "Observation", subject: { reference: "Patient/1" } },
    };
    const compact = (...entry: any[]) => prepareBundle({ resourceType: "Bundle", entry }, { mode: "compact" }).bundle;
    const a = patient("a.example"), b = patient("b.example");
    expect(compact(a, obs, b).entry[1].resource.subject.reference).toBe("resource:2");
    expect(compact(a, obs).entry).toEqual([a, obs]);
    expect(compact(a, obs, b, b).entry).toEqual([a, obs, b, b]);
    expect(prepareBundle({resourceType:"Bundle",entry:[a,obs,b]}).thinningReport.changed).toBe(false);
  });

  test("handles { bundle, shlink } card envelope and integrates with budget.ts & from-bundle.ts", async () => {
    const envelope = {
      bundle: makeRichSampleBundle(),
      shlink: { url: "https://example.org/shl/1", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    };

    const prepRes = prepareBundle(envelope, COMPACT_PREPARE_POLICY);
    expect(prepRes.bundle.shlink).toEqual(envelope.shlink);
    expect((prepRes.bundle.bundle.entry[0] as any).fullUrl).toBeUndefined();
    expect((prepRes.bundle.bundle.entry[0] as any).resource.subject.reference).toBe("resource:1");
    expect(prepRes.thinningReport.savedBytes).toBeGreaterThan(0);

    // Budget step contract
    const step = createPrepareBudgetStep(COMPACT_PREPARE_POLICY);
    expect(step.lossKind).toBe("omission-only");
    expect(step.clinicalRisk).toBe("none");
    expect(step.setsSubsetted).toBe(false);
    const stepOut = step.apply(makeRichSampleBundle());
    expect(stepOut.changed).toBe(true);
    expect(stepOut.receipt).toContain("Rewrote");

    // fitBundleWithPreparation with synthetic domain step
    const dropNotesStep: BudgetStep<any> = {
      id: "drop-extra-sections",
      label: "Drop clinician notes section",
      description: "Test omission step",
      lossKind: "omission-only",
      clinicalRisk: "low",
      setsSubsetted: true,
      apply(b: any) {
        const clone = structuredClone(b);
        if (clone.entry[0].resource.section.length <= 1) {
          return { model: clone, changed: false, receipt: "none" };
        }
        clone.entry[0].resource.section = clone.entry[0].resource.section.slice(0, 1);
        return { model: clone, changed: true, receipt: "Dropped 1 non-essential section" };
      },
    };

    const fitted = await fitBundleWithPreparation(makeRichSampleBundle(), {
      preparePolicy: COMPACT_PREPARE_POLICY,
      domainSteps: [dropNotesStep],
      // Force tight QR target (V1) so domain step triggers
      encodeCardBytes: (b) => utf8Enc.encode(JSON.stringify(b)),
      budgetOptions: { targetQrVersion: 1 },
    });
    expect(fitted.thinningReport.mode).toBe("thinned");
    expect(fitted.thinningReport.changes.some((c) => c.category === "budget-step")).toBe(true);
    expect(fitted.thinningReport.receipts).toContain("Dropped 1 non-essential section");

    // from-bundle.ts thinBundleForEncode combines prepare + projection metadata
    const thinned = thinBundleForEncode(makeRichSampleBundle(), {
      policy: COMPACT_PREPARE_POLICY,
      projection: {
        codecName: "ips-full",
        igLabel: "HL7 IPS",
        sourceEntries: 3,
        mappedEntries: 2,
        structuralIgnored: [{ resourceType: "Composition", path: "text", reason: "auto-generated" }],
        clinicalUnmapped: [{ resourceType: "Observation", path: "note", reason: "free text note" }],
      },
    });
    expect(thinned.thinningReport.mode).toBe("thinned");
    expect(thinned.thinningReport.changes.filter((c) => c.category === "projection").length).toBe(2);
  });
});

/* ---------- 3. Card & Host Framing Integration Tests ---------- */

describe("src/card.ts, src/host.ts & src/merkle-wasm.ts — SH2 header & SHC2 framing", () => {
  test("parseMerkleCardHeader parses SH2 single-stream full32 and rejects reserved modes", () => {
    const hash32 = new Uint8Array(32).fill(0xab);
    const sh2 = concatBytes(
      Uint8Array.of(0x53, 0x48, 0x32, 0xf7),
      hash32,
      Uint8Array.of(1, 2, 3, 4, 5, 6), // unified range-coded stream (6 bytes)
    );

    expect(isMerkleCardBytes(sh2)).toBe(true);
    expect(isMerklePayload(sh2)).toBe(true);
    for (const mode of [1, 2, 0]) {
      const invalid = sh2.slice();
      invalid[3] = 0xf4 | mode;
      expect(() => parseMerkleCardHeader(invalid)).toThrow();
    }

    const hdr = parseMerkleCardHeader(sh2);
    expect(hdr.magic).toBe("SH2");
    expect(hdr.version).toBe(1);
    expect(hdr.hashMode).toBe(3);
    expect(hdr.hashModeName).toBe("full32");
    expect(hdr.payloadCodec).toBe(1);
    expect(hdr.manifestHash).toBe("ab".repeat(32));
    expect(hdr.headerBytes).toBe(36);
    expect(hdr.arithLen).toBe(6);
    expect(hdr.textLen).toBe(0);
    expect(hdr.rawLen).toBe(0);

    // SHC2 card wrapper round-trip (unsigned + hash-listed auth wrapper)
    const packed = packMerkleCard(sh2);
    const parsed = parse(packed);
    expect(parsed.codec).toEqual({ id: MERKLE_CODEC_ID });
    expect(isMerkleCard(parsed)).toBe(true);
    expect(isMerkleCodecRef(parsed.codec)).toBe(true);
    expect(usesUnifiedMerkleWasm(parsed.codec)).toBe(true);
    expect(parsed.input).toEqual(sh2);

    const salt = new Uint8Array(16).fill(0x55);
    const wrapped = packAuthHashCheck({
      iss: "https://lab.smarthealth.cards",
      salt,
      inner: { codec: { id: MERKLE_CODEC_ID }, input: sh2 },
    });
    const env = parseEnvelope(wrapped);
    expect(env.auth.kind).toBe("hash-bucket");
    expect(isMerkleCard(env.inner)).toBe(true);
    expect(env.inner.input).toEqual(sh2);
  });
});

/* ---------- 4. End-to-End Real WASM Round-Trip Tests ---------- */

const REPO_ROOT = join(import.meta.dir, "..");
const DECODE_WASM_PATH = join(REPO_ROOT, MERKLE_DECODE_WASM_LOCAL_PATH);
const ENCODE_WASM_PATH = join(REPO_ROOT, MERKLE_ENCODE_WASM_LOCAL_PATH);
const STORE_MANIFESTS_PATH = "web/generated/packs/manifests.json";

const hasBuiltWasms =
  existsSync(DECODE_WASM_PATH) &&
  existsSync(ENCODE_WASM_PATH) &&
  existsSync(STORE_MANIFESTS_PATH);

describe("End-to-End Real shc2-merkle WASM Round-Trip (decode + encode + HTTP MerkleObjectFetcher)", () => {
  test.if(hasBuiltWasms)(
    "verbatim & prepared round-trip via real shc2-merkle-encode.wasm + shc2-merkle-decode.wasm over HTTP",
    async () => {
      resetMerkleWasmSingletons();

      const decodeWasmBytes = new Uint8Array(readFileSync(DECODE_WASM_PATH));
      const encodeWasmBytes = new Uint8Array(readFileSync(ENCODE_WASM_PATH));
      const manifestsJson = JSON.parse(readFileSync(STORE_MANIFESTS_PATH, "utf8")) as {
        manifests: Record<string, string>;
        objects_dir: string;
      };

      const ipsHash = manifestsJson.manifests.ips!;
      const a0Hash = manifestsJson.manifests.a0_baseline!;

      // Serve real MKV1 store over local HTTP server to test cold HTTP + cache hit + tamper
      let httpHits = 0;
      const server = Bun.serve({
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          const m = url.pathname.match(/^\/(?:\.well-known\/shc2-packs|packs)\/([0-9a-f]{64})\.bin$/);
          if (m) {
            const p = join("web/generated/packs", manifestsJson.objects_dir, `${m[1]}.bin`);
            if (existsSync(p)) {
              httpHits++;
              return new Response(readFileSync(p), {
                headers: { "content-type": "application/octet-stream" },
              });
            }
          }
          return new Response("Not Found", { status: 404 });
        },
      });

      try {
        const origin = `http://127.0.0.1:${server.port}`;
        const encoder = await MerkleWasmEncoder.create({ wasmBytes: encodeWasmBytes });
        const decoder = await MerkleWasmDecoder.create({ wasmBytes: decodeWasmBytes });

        expect(WebAssembly.Module.imports(encoder.module).length).toBe(0);
        expect(WebAssembly.Module.imports(decoder.module).length).toBe(0);
        expect(decoder.hasEncode).toBe(false);
        expect(encoder.hasEncode).toBe(true);

        const encFetcher = new MerkleObjectFetcher({ issuer: origin, enableBrowserCache: false });
        const decFetcher = new MerkleObjectFetcher({ issuer: origin, enableBrowserCache: false });

        // 1. Verbatim round-trip of rich bundle (preserving UUIDs, IDs, empty meta, narratives)
        const original = makeRichSampleBundle();
        const encodedVerbatim = await encodeMerkleCard(original, ipsHash, encFetcher, { encoder });
        expect(isMerkleCardBytes(encodedVerbatim.bytes)).toBe(true);
        expect(encodedVerbatim.header.manifestHash).toBe(ipsHash);

        // Verify WASM shc2_inspect_header matches pure-TS parseMerkleCardHeader
        const wasmHdr = decoder.inspectHeader(encodedVerbatim.bytes);
        expect(wasmHdr).toEqual(encodedVerbatim.header);

        // Pack into SHC2 card, parse, and decode via decodeMerkleHost + shc2-merkle-decode.wasm!
        const shc2Card = packMerkleCard(encodedVerbatim.bytes);
        const parsedCard = parse(shc2Card);
        expect(isMerkleCard(parsedCard)).toBe(true);

        const decodedVerbatim = await decodeMerkleHost(parsedCard.input, {
          fetcher: decFetcher,
          decoder,
          issuer: origin,
        });
        expect(decodedVerbatim.info).toEqual(MERKLE_CODEC_INFO);
        expect(decodedVerbatim.bundle).toEqual(original);
        expect(decodedVerbatim.manifest?.id).toBeTruthy();
        expect(decodedVerbatim.telemetry.networkFetches).toBeGreaterThan(0);

        // 2. Prepared round-trip after explicit preprocessing and lossless encode/decode
        const hitsBeforePrepared = httpHits;
        const tsPrepared = prepareBundleSync(original, COMPACT_PREPARE_POLICY);
        const encodedPrepared = await encodeMerkleCard(tsPrepared.bundle, ipsHash, encFetcher, {
          encoder,
        });
        expect(tsPrepared.thinningReport.changed).toBe(true);
        expect(encodedPrepared.bytes.length).toBeLessThan(encodedVerbatim.bytes.length);

        // Decode prepared card using warm decFetcher (0 additional HTTP requests!)
        const decodedPrepared = await decodeMerkleCard(encodedPrepared.bytes, decFetcher, { decoder });
        expect(httpHits).toBe(hitsBeforePrepared);
        expect(decodedPrepared.bundle).toEqual(tsPrepared.bundle);
        expect(decodedPrepared.bundle.entry[0].fullUrl).toBeUndefined();
        expect(decodedPrepared.bundle.entry[0].resource.subject.reference).toBe("resource:1");
        expect(decodedPrepared.bundle.entry[0].resource.text).toBeUndefined();
        expect(decodedPrepared.bundle.entry[2].resource.text.status).toBe("additional");

        // 3. SHC2 card envelope with embedded SHLink round-trip
        const cardEnv = {
          bundle: original,
          shlink: {
            url: "https://lab.smarthealth.cards/shl/demo",
            key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            label: "Full Chart",
          },
        };
        const encodedEnv = await encodeMerkleCard(cardEnv, ipsHash, encFetcher, { encoder });
        const decodedEnv = await decodeMerkleCard(encodedEnv.bytes, decFetcher, { decoder });
        expect(decodedEnv.bundle).toEqual(original);
        expect(decodedEnv.shlink).toEqual(cardEnv.shlink);

        // 4. A0 baseline round-trip (manifestHash: null)
        const encodedA0 = await encodeMerkleCard(original, null, encFetcher, {
          encoder,
          a0BaselineHash: a0Hash,
        });
        expect(encodedA0.header.hashMode).toBe(0);
        const decodedA0 = await decodeMerkleCard(encodedA0.bytes, decFetcher, {
          decoder,
          a0BaselineHash: a0Hash,
        });
        expect(decodedA0.bundle).toEqual(original);

        // 5. Verify WASM shc2_inspect_manifest decodes Brotli-compressed MKV1 manifest directly
        expect(decoder.hasInspectManifest).toBe(true);
        const rawIpsManifest = decFetcher.getCachedObject(ipsHash)!;
        const inspectedManifest = await decoder.inspectManifest(rawIpsManifest);
        expect(inspectedManifest.id).toBeTruthy();
        expect(inspectedManifest.vocab.length).toBeGreaterThan(0);

        // 6. Verify 1-bit tamper on a child pack rejects end-to-end decodeMerkleCard
        let tamperedFirstChild = false;
        const tamperFetcher = new MerkleObjectFetcher({
          issuer: origin,
          enableBrowserCache: false,
          fetchFn: async (input, init) => {
            const res = await fetch(input, init);
            const urlStr = String(input);
            if (!urlStr.includes(ipsHash) && !tamperedFirstChild && res.ok) {
              tamperedFirstChild = true;
              const buf = new Uint8Array(await res.arrayBuffer());
              buf[buf.length - 1]! ^= 0x01;
              return new Response(asBufferSource(buf), { status: 200 });
            }
            return res;
          },
        });
        await expect(
          decodeMerkleCard(encodedVerbatim.bytes, tamperFetcher, { decoder, issuer: origin }),
        ).rejects.toBeInstanceOf(MerkleIntegrityError);
      } finally {
        server.stop(true);
      }
    },
  );
});

describe("MerkleObjectFetcher streaming ReadableStream progress", () => {
  test("streams intermediate chunk bytes and exact Content-Length totals on fetchObject and fetchManifestWithChildren", async () => {
    const fx = await buildSyntheticManifestFixture();
    // Pre-seed two children in memory to verify mixed cacheHits + networkFetches reporting
    const preseeded = new Map<string, Uint8Array>([
      [fx.schemaHash, fx.allObjects.get(fx.schemaHash)!],
      [fx.vocab1Hash, fx.allObjects.get(fx.vocab1Hash)!],
    ]);

    const chunkedFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const match = url.match(/([0-9a-f]{64})\.bin$/);
      const blob = match ? fx.allObjects.get(match[1]!) : undefined;
      if (!blob) return new Response("Not Found", { status: 404 });
      const mid = Math.max(1, Math.floor(blob.length / 2));
      const p1 = blob.slice(0, mid);
      const p2 = blob.slice(mid);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(p1);
            controller.enqueue(p2);
            controller.close();
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(blob.length),
          },
        },
      );
    }) as unknown as typeof fetch;

    // 1. Standalone fetchObject streaming progress
    const singleFetcher = new MerkleObjectFetcher({
      mirrors: ["https://packs.example.test/packs"],
      fetchFn: chunkedFetch,
      enableBrowserCache: false,
    });
    const singleEvents: MerkleFetchProgress[] = [];
    const singleObj = await singleFetcher.fetchObject(fx.manifestHash, {
      kindHint: "manifest",
      progressThrottleMs: 0,
      onProgress: (ev) => singleEvents.push({ ...ev }),
    });
    expect(singleObj.bytes).toEqual(fx.manifestBytes);
    expect(singleEvents.some((e) => e.phase === "manifest" && e.loadedBytes > 0 && e.loadedBytes < fx.manifestBytes.length && e.totalBytes === fx.manifestBytes.length)).toBe(true);
    const singleLast = singleEvents[singleEvents.length - 1]!;
    expect(singleLast.completedObjects).toBe(1);
    expect(singleLast.totalObjects).toBe(1);
    expect(singleLast.loadedBytes).toBe(fx.manifestBytes.length);
    expect(singleLast.totalBytes).toBe(fx.manifestBytes.length);
    expect(singleLast.networkFetches).toBe(1);
    expect(singleLast.cacheHits).toBe(0);

    // 2. Parallel fetchManifestGraph with mixed cache hits + chunked network fetches + onObjectReady
    const graphFetcher = new MerkleObjectFetcher({
      mirrors: ["https://packs.example.test/packs"],
      fetchFn: chunkedFetch,
      enableBrowserCache: false,
      initialObjects: preseeded,
    });
    const graphEvents: MerkleFetchProgress[] = [];
    const readyHashes: string[] = [];
    const resolved = await graphFetcher.fetchManifestGraph(fx.manifestHash, {
      progressThrottleMs: 0,
      onProgress: (ev) => graphEvents.push({ ...ev }),
      onObjectReady: (obj) => {
        readyHashes.push(obj.sha256);
      },
    });

    const totalExpectedObjects = fx.allObjects.size;
    let totalExpectedBytes = 0;
    for (const b of fx.allObjects.values()) totalExpectedBytes += b.length;

    expect(resolved.objects.size).toBe(totalExpectedObjects);
    expect(readyHashes.length).toBe(totalExpectedObjects);
    expect(graphEvents.some((e) => e.phase === "manifest")).toBe(true);
    expect(graphEvents.some((e) => e.phase === "objects" && e.loadedBytes > 0 && e.loadedBytes < totalExpectedBytes)).toBe(true);

    const lastGraph = graphEvents[graphEvents.length - 1]!;
    expect(lastGraph.phase).toBe("objects");
    expect(lastGraph.completedObjects).toBe(totalExpectedObjects);
    expect(lastGraph.totalObjects).toBe(totalExpectedObjects);
    expect(lastGraph.loadedBytes).toBe(totalExpectedBytes);
    expect(lastGraph.totalBytes).toBe(totalExpectedBytes);
    expect(lastGraph.cacheHits).toBe(2);
    expect(lastGraph.networkFetches).toBe(totalExpectedObjects - 2);

    // 3. Second call is 100% cache hits with 0 network fetches
    const cachedEvents: MerkleFetchProgress[] = [];
    await graphFetcher.fetchManifestWithChildren(fx.manifestHash, {
      onProgress: (ev) => cachedEvents.push({ ...ev }),
    });
    const lastCached = cachedEvents[cachedEvents.length - 1]!;
    expect(lastCached.completedObjects).toBe(totalExpectedObjects);
    expect(lastCached.cacheHits).toBe(totalExpectedObjects);
    expect(lastCached.networkFetches).toBe(0);
    expect(lastCached.loadedBytes).toBe(totalExpectedBytes);
  });
});

describe("Persistent MerkleWorkerClient (off-main-thread decode + encode & fallback)", () => {
  const hasRealAssets =
    existsSync(join(process.cwd(), MERKLE_DECODE_WASM_LOCAL_PATH)) &&
    existsSync(join(process.cwd(), MERKLE_ENCODE_WASM_LOCAL_PATH)) &&
    existsSync(join(process.cwd(), "web/generated/packs/catalog.json"));

  test.skipIf(!hasRealAssets)(
    "runs decode and encode inside persistent Web Worker with live hydration progress and caches warm objects",
    async () => {
      const catalog = JSON.parse(
        readFileSync(join(process.cwd(), "web/generated/packs/catalog.json"), "utf8"),
      ) as { manifests: { domain: string; sha256: string }[] };
      const ipsHash = catalog.manifests.find((m) => m.domain === "ips-full")!.sha256;
      const a0Hash = catalog.manifests.find((m) => m.domain === "a0-baseline")!.sha256;
      const objectsDir = join(process.cwd(), "web/generated/packs/objects");

      const client = new MerkleWorkerClient();
      try {
        const encFetcher = new MerkleObjectFetcher({ localDir: objectsDir, enableBrowserCache: false });
        const decFetcher = new MerkleObjectFetcher({ localDir: objectsDir, enableBrowserCache: false });
        const original = makeRichSampleBundle();

        // 1. Explicitly prepare, then encode in Worker (`shc2-merkle-encode.wasm`)
        const encEvents: MerkleWorkerProgress[] = [];
        const prepared = prepareBundle(original, COMPACT_PREPARE_POLICY);
        expect(prepared.thinningReport.changed).toBe(true);

        const encoded = await encodeMerkleCardInWorker(prepared.bundle, ipsHash, encFetcher, {
          useWorker: canUseMerkleWorker(),
          workerClient: client,
          a0BaselineHash: a0Hash,
          encoderOpts: { localPath: MERKLE_ENCODE_WASM_LOCAL_PATH },
          onWorkerProgress: (ev) => encEvents.push(ev),
        });
        expect(isMerkleCardBytes(encoded.bytes)).toBe(true);
        expect(encEvents.some((e) => e.stage === "fetch")).toBe(true);
        if (canUseMerkleWorker()) {
          expect(encEvents.some((e) => e.stage === "hydrating")).toBe(true);
          expect(encEvents.some((e) => e.stage === "encoding")).toBe(true);
          expect(client.isEngineReady("encode")).toBe(true);
        }

        // 2. Decode in Worker (`shc2-merkle-decode.wasm`) — cold hydration
        const decEventsCold: MerkleWorkerProgress[] = [];
        const decodedCold = await decodeMerkleCardInWorker(encoded.bytes, decFetcher, {
          useWorker: canUseMerkleWorker(),
          workerClient: client,
          a0BaselineHash: a0Hash,
          decoderOpts: { localPath: MERKLE_DECODE_WASM_LOCAL_PATH },
          onWorkerProgress: (ev) => decEventsCold.push(ev),
        });
        expect(decodedCold.bundle).toEqual(prepared.bundle);
        expect(decEventsCold.some((e) => e.stage === "fetch")).toBe(true);
        if (canUseMerkleWorker()) {
          expect(decEventsCold.some((e) => e.stage === "hydrating")).toBe(true);
          expect(decEventsCold.some((e) => e.stage === "decoding")).toBe(true);
          expect(client.isEngineReady("decode")).toBe(true);
          expect(client.hasLoadedObject("decode", ipsHash)).toBe(true);
        }

        // 3. Second decode reuses warm Worker WASM + hydrated objects (`skipped: true`, zero re-decompression!)
        const decEventsWarm: MerkleWorkerProgress[] = [];
        const decodedWarm = await decodeMerkleCardInWorker(encoded.bytes, decFetcher, {
          useWorker: canUseMerkleWorker(),
          workerClient: client,
          a0BaselineHash: a0Hash,
          decoderOpts: { localPath: MERKLE_DECODE_WASM_LOCAL_PATH },
          onWorkerProgress: (ev) => decEventsWarm.push(ev),
        });
        expect(decodedWarm.bundle).toEqual(prepared.bundle);
        if (canUseMerkleWorker()) {
          const hydrateEvents = decEventsWarm.filter((e) => e.stage === "hydrating");
          expect(hydrateEvents.length).toBeGreaterThan(0);
          expect(hydrateEvents.every((e) => e.stage === "hydrating" && e.skipped)).toBe(true);
        }

        // 4. Explicit fallback (`useWorker: false`) works cleanly and still reports fetch progress
        const fallbackEvents: MerkleWorkerProgress[] = [];
        const decodedFallback = await decodeMerkleCardInWorker(encoded.bytes, decFetcher, {
          useWorker: false,
          a0BaselineHash: a0Hash,
          decoderOpts: { localPath: MERKLE_DECODE_WASM_LOCAL_PATH },
          onWorkerProgress: (ev) => fallbackEvents.push(ev),
        });
        expect(decodedFallback.bundle).toEqual(prepared.bundle);
        expect(fallbackEvents.some((e) => e.stage === "fetch")).toBe(true);
      } finally {
        client.dispose();
      }
    },
  );
});
