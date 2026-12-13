/**
 * load-split.test.ts — Targeted tests for the Track 4-Viewer modular split:
 *  - `auth-check.ts` (WasmModuleCache verifier loading + auditMode: "verifier", RemoteShc2Info typing)
 *  - `shl-resolve.ts` (site/shared/demo-store.ts TTL enforcement on demo buckets & SHLs, passcode preservation)
 *  - `load.ts` (loadFromText / loadFromCard / loadFromBytes, LoadedRecord statelessness, codec in-flight dedup)
 *  - `trust-ui.ts` & `landing-ui.ts` (XSS escaping, zero onclick=, RemoteShc2Info & landing rendering)
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  BIND_NONE,
  BIND_TO_CARD,
  checkLinkedInlineEnvelope,
  clearVerifierWasmCache,
  displayIssuer,
  loadVerifierWasm,
  parseEnvelopeChecked,
  UNSIGNED_AUTH,
  type RemoteShc2Info,
  type SignedAuthStatus,
} from "../../core/viewer/auth-check.ts";
import {
  createDemoFetch,
  isSyntheticPlaceholderShlink,
  readShlPasscode,
  type ResolvedLinkedFile,
  type ResolvedShlinkResult,
} from "../../core/viewer/shl-resolve.ts";
import {
  clearCodecWasmCache,
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_ES384_KID,
  DEMO_JWKS,
  loadFromBytes,
  loadFromCard,
  loadFromText,
  SAMPLE_CARDS,
} from "../../core/viewer/load.ts";
import { CODEC_PINS, CODECS } from "../../core/viewer/data.ts";
import { computeCardQr, type ActiveRecordState } from "../../core/viewer/state.ts";
import { CardAuthBanner, TrustBanner } from "../../components/viewer/TrustBanner.tsx";
import { ShlinkPanel } from "../../components/viewer/ShlinkPanel.tsx";
import { LandingView, OpenRecordForm, SampleNav } from "../../components/viewer/LandingView.tsx";
import { CardQrSection, QrDialog } from "../../components/viewer/CardQrSection.tsx";
import { fileBytesToOpenPayload } from "../../components/viewer/ViewerApp.tsx";
import { QrCardKpiTile } from "../../components/cards/CardPrimitives.tsx";
import { AUTH_ALG, MERKLE_CODEC_ID, pack, packInnerBody } from "../../../src/card.ts";
import { computePreviewBinding, exportEcJwk, kidPrefix8, signCardInline } from "../../../src/auth.ts";
import { hex } from "../../../src/host.ts";
import { encodeLocalMerkle, getLocalMerkleRuntime } from "../../../src/merkle-local.ts";
import { resetMerkleWasmSingletons } from "../../../src/merkle-wasm.ts";
import { bytesToDigits, digitsToBytes, toLinkText } from "../../../src/transport.ts";
import { ML_DSA_65_WASM_SHA256 } from "../../../verify/verifier.ts";

const VERIFIER_WASM = new Uint8Array(readFileSync(join(import.meta.dir, "../../../verify/ml-dsa-65.wasm")));
const MERKLE_RT = await getLocalMerkleRuntime();
const CYCLE_LOG_MANIFEST_SHA256 = MERKLE_RT.manifestHashForDomain("cycle-log")!;

describe("auth-check.ts", () => {
  test("loadVerifierWasm loads via WasmModuleCache with auditMode: verifier, deduplicates concurrent fetches, and rejects tampered bytes", async () => {
    const prevLocation = (globalThis as any).location;
    let fetches = 0;
    const slowValidFetch = (async () => {
      fetches++;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(VERIFIER_WASM, { status: 200, headers: { "content-type": "application/wasm" } });
    }) as unknown as typeof fetch;

    try {
      (globalThis as any).location = {
        href: "https://viewer.example/view/",
        origin: "https://viewer.example",
      };
      clearVerifierWasmCache();

      // Concurrent calls deduplicate to a single fetch
      const [a, b] = await Promise.all([loadVerifierWasm(slowValidFetch), loadVerifierWasm(slowValidFetch)]);
      expect(fetches).toBe(1);
      expect(a.byteLength).toBe(VERIFIER_WASM.byteLength);
      expect(b).toBe(a);

      // Subsequent call hits cache (still 1 fetch)
      const c = await loadVerifierWasm(slowValidFetch);
      expect(fetches).toBe(1);
      expect(c).toBe(a);

      // Tampered verifier WASM is rejected by SHA-256 check
      clearVerifierWasmCache();
      const bad = VERIFIER_WASM.slice();
      bad[bad.length - 1] ^= 0xff;
      const tamperFetch = (async () => new Response(bad, { status: 200 })) as unknown as typeof fetch;
      await expect(loadVerifierWasm(tamperFetch)).rejects.toThrow(/failed SHA-256 verification/);
    } finally {
      clearVerifierWasmCache();
      if (prevLocation === undefined) delete (globalThis as any).location;
      else (globalThis as any).location = prevLocation;
    }

    // Offline Bun fallback reads verify/ml-dsa-65.wasm via localPath
    const localBytes = await loadVerifierWasm();
    expect(localBytes.byteLength).toBe(VERIFIER_WASM.byteLength);
    expect(ML_DSA_65_WASM_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("checkLinkedInlineEnvelope produces strongly typed RemoteShc2Info with explicit bindKind and status: unbound", async () => {
    const ecPair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-384" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const ecJwk = await exportEcJwk(ecPair.publicKey);
    const kp8 = await kidPrefix8(ecJwk.kid!);
    const issuer = "binding-check.example";
    const bundle = {
      resourceType: "Bundle" as const,
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } }],
    };
    const inner = packInnerBody({
      codec: { id: MERKLE_CODEC_ID },
      input: (await encodeLocalMerkle({ bundle }, null)).bytes,
    });

    // 1. Standalone signed card (BIND_NONE) checked against expected preview binding -> status: "unbound"
    const standaloneSigned = await signCardInline({
      card: inner,
      privateKey: ecPair.privateKey,
      algId: AUTH_ALG.ES384,
      keyRef: { kind: "iss-kid", iss: issuer, kidPrefix: kp8 },
    });
    const envStandalone = parseEnvelopeChecked(standaloneSigned);
    const expectedBindsBytes = await computePreviewBinding(inner);
    const resStandalone = await checkLinkedInlineEnvelope(envStandalone, standaloneSigned.length, {
      fetchFn: fetch,
      jwks: { keys: [ecJwk] },
      jwksIssuer: issuer,
      allowedLinkedAlgs: [AUTH_ALG.ES384],
      expectedBindsBytes,
      expectedBindsSha256Hex: hex(expectedBindsBytes),
    });

    const infoStandalone: RemoteShc2Info = resStandalone.remoteShc2;
    expect(infoStandalone.bindKind).toBe(BIND_NONE);
    expect(infoStandalone.sigValid).toBe(true);
    expect(infoStandalone.valid).toBe(false);
    expect(infoStandalone.status).toBe("unbound");
    expect(infoStandalone.previewBound).toBe(false);
    expect(resStandalone.verifiedShc2).toBeNull();
    expect(resStandalone.trust.kind).toBe("linked-signed-unbound");
    expect(resStandalone.trust.loud).toBe(true);

    // 2. Bound signed card (BIND_TO_CARD) matching expected preview binding -> status: "ok"
    const boundSigned = await signCardInline({
      card: inner,
      privateKey: ecPair.privateKey,
      algId: AUTH_ALG.ES384,
      keyRef: { kind: "iss-kid", iss: issuer, kidPrefix: kp8 },
      previewInnerBody: inner,
    });
    const envBound = parseEnvelopeChecked(boundSigned);
    const resBound = await checkLinkedInlineEnvelope(envBound, boundSigned.length, {
      fetchFn: fetch,
      jwks: { keys: [ecJwk] },
      jwksIssuer: issuer,
      allowedLinkedAlgs: [AUTH_ALG.ES384],
      expectedBindsBytes,
      expectedBindsSha256Hex: hex(expectedBindsBytes),
    });

    expect(resBound.remoteShc2.bindKind).toBe(BIND_TO_CARD);
    expect(resBound.remoteShc2.status).toBe("ok");
    expect(resBound.remoteShc2.valid).toBe(true);
    expect(resBound.remoteShc2.previewBound).toBe(true);
    expect(resBound.verifiedShc2).toEqual(resBound.remoteShc2);
    expect(resBound.trust.kind).toBe("linked-signed-bound");
    expect(resBound.trust.loud).toBe(false);
  });

  test("displayIssuer preserves http:// while stripping https:// and trailing slashes", () => {
    expect(displayIssuer("https://demo.example/org/")).toBe("demo.example/org");
    expect(displayIssuer("http://plain.example/")).toBe("http://plain.example");
  });
});

describe("shl-resolve.ts", () => {
  test("createDemoFetch enforces TTL on shc2-demo-bucket:* (fixes missing bucket TTL check) and rejects cross-origin remapping", async () => {
    const prevLocation = (globalThis as any).location;
    const prevStorage = (globalThis as any).localStorage;
    const store = new Map<string, string>();
    const mockStorage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    try {
      (globalThis as any).location = {
        href: "https://lab.smarthealth.cards/view/",
        origin: "https://lab.smarthealth.cards",
      };
      (globalThis as any).localStorage = mockStorage;

      const nowMs = 1_700_000_000_000;
      const liveBucket = JSON.stringify({
        jws: "hdr.pay.sig",
        bucketJson: JSON.stringify({ jws: "hdr.pay.sig" }),
        savedAt: nowMs - 10_000,
        expiresAt: nowMs + 60_000,
      });
      const expiredBucket = JSON.stringify({
        jws: "old.pay.sig",
        bucketJson: JSON.stringify({ jws: "old.pay.sig" }),
        savedAt: nowMs - 8_000_000,
        expiresAt: nowMs - 1_000,
      });
      store.set("shc2-demo-bucket:abcd", liveBucket);
      store.set("shc2-demo-bucket:dead", expiredBucket);

      const seenUpstream: string[] = [];
      const baseFetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        seenUpstream.push(url);
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const wrapped = createDemoFetch({ baseFetch, now: () => nowMs });

      // Live bucket served from localStorage with X-SHC2-Demo-Bucket header
      const liveRes = await wrapped("https://lab.smarthealth.cards/.well-known/shc2-hashes/abcd.json");
      expect(liveRes.status).toBe(200);
      expect(liveRes.headers.get("X-SHC2-Demo-Bucket")).toBe("localStorage");
      expect(await liveRes.text()).toBe(JSON.stringify({ jws: "hdr.pay.sig" }));
      expect(seenUpstream.length).toBe(0);

      // Expired bucket is evicted & ignored (falls through to baseFetch -> 404)
      const expRes = await wrapped("https://lab.smarthealth.cards/.well-known/shc2-hashes/dead.json");
      expect(expRes.status).toBe(404);
      expect(store.has("shc2-demo-bucket:dead")).toBe(false);
      expect(seenUpstream.length).toBe(1);

      // Protocol-relative escape is NEVER remapped to same-origin
      seenUpstream.length = 0;
      await wrapped("https://lab.smarthealth.cards///evil.example/x.json");
      expect(seenUpstream).toEqual(["https://lab.smarthealth.cards///evil.example/x.json"]);
    } finally {
      if (prevLocation === undefined) delete (globalThis as any).location;
      else (globalThis as any).location = prevLocation;
      if (prevStorage === undefined) delete (globalThis as any).localStorage;
      else (globalThis as any).localStorage = prevStorage;
    }
  });

  test("readShlPasscode preserves leading/trailing whitespace and never trims", () => {
    expect(readShlPasscode({ value: "  secret 123  " })).toBe("  secret 123  ");
    expect(readShlPasscode({ value: " " })).toBe(" ");
    expect(readShlPasscode({ value: "" })).toBeUndefined();
    expect(readShlPasscode(null)).toBeUndefined();
  });

  test("isSyntheticPlaceholderShlink distinguishes placeholder URLs from live demo links", () => {
    expect(isSyntheticPlaceholderShlink("https://example.org/shl/demo.jwe")).toBe(true);
    expect(isSyntheticPlaceholderShlink("https://lab.smarthealth.cards/demo-shl/local-abc123.jwe")).toBe(false);
    expect(isSyntheticPlaceholderShlink("https://clinic.real-issuer.health/shl/123")).toBe(false);
  });
});

describe("load.ts stateless coordinator & WasmModuleCache deduplication", () => {
  test("loadFromText, loadFromCard, and loadFromBytes return complete stateless LoadedRecord values", async () => {
    const miniBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } }],
    };
    const jsonText = JSON.stringify(miniBundle);
    const jsonRec = await loadFromText(jsonText);
    expect(jsonRec.bundle).toEqual(miniBundle);
    expect(jsonRec.text).toBe(jsonText);
    expect(jsonRec.card).toBeNull();
    expect(jsonRec.envelope).toBeNull();
    expect(jsonRec.innerRawBody).toBeNull();
    expect(jsonRec.auth).toEqual(UNSIGNED_AUTH);

    // Card loaded via loadFromBytes, loadFromCard (with shc2:/ prefix), and loadFromText (with whitespace)
    const sampleDigits = SAMPLE_CARDS.get("minimal")!.digits;
    const sampleBytes = digitsToBytes(sampleDigits);
    const [byBytes, byCard, byText] = await Promise.all([
      loadFromBytes(sampleBytes, { useWorker: false }),
      loadFromCard(`shc2:/${sampleDigits}`, { useWorker: false }),
      loadFromText(`https://lab.smarthealth.cards/view/#${toLinkText(sampleBytes, "")}`, { useWorker: false }),
    ]);

    expect(byBytes.bundle).toEqual(byCard.bundle);
    expect(byCard.bundle).toEqual(byText.bundle);
    expect(byBytes.card!.codecName).toBe("cycle-log");
    expect(byBytes.card!.codecSha256).toBe(CYCLE_LOG_MANIFEST_SHA256);
    expect(byBytes.innerRawBody).toEqual(byBytes.envelope!.inner.rawBody);
    expect(byBytes.innerRawBody!.length).toBeGreaterThan(0);

    // Signed card preserves full auth metadata on LoadedRecord without any module globals
    const esCard = DEMO_CARDS.find((c) => c.id === "ips-full/us-polypharmacy-ips")!;
    const signedRec = await loadFromCard(esCard.cardBody, { useWorker: false });
    expect(signedRec.auth.kind).toBe("signed-ok");
    if (signedRec.auth.kind === "signed-ok") {
      expect(signedRec.auth.kid).toBe(DEMO_ISSUER_ES384_KID);
      expect(signedRec.auth.issuer).toBe(DEMO_ISSUER);
    }
    expect(signedRec.innerRawBody).toEqual(signedRec.envelope!.inner.rawBody);
  });

  test("Merkle decoder WASM singleton deduplicates concurrent in-flight fetches", async () => {
    const prevLocation = (globalThis as any).location;
    let wasmFetches = 0;
    const delayedMerkleFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("shc2-merkle-decode.wasm")) {
        wasmFetches++;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(new Uint8Array(MERKLE_RT.decodeWasmBytes), {
          status: 200,
          headers: { "content-type": "application/wasm" },
        });
      }
      const m = /([0-9a-f]{64})\.bin(?:\?|$)/i.exec(url);
      if (m) {
        const bytes = new Uint8Array(readFileSync(join(MERKLE_RT.objectsDir, `${m[1]}.bin`)));
        return new Response(bytes, { status: 200, headers: { "content-type": "application/octet-stream" } });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    try {
      (globalThis as any).location = {
        href: "https://viewer.example/view/",
        origin: "https://viewer.example",
      };
      clearCodecWasmCache();
      resetMerkleWasmSingletons();
      const digits = SAMPLE_CARDS.get("minimal")!.digits;
      const [r1, r2] = await Promise.all([
        loadFromCard(digits, { fetchFn: delayedMerkleFetch, useWorker: false }),
        loadFromCard(digits, { fetchFn: delayedMerkleFetch, useWorker: false }),
      ]);
      expect(wasmFetches).toBe(1);
      expect(r1.bundle).toEqual(r2.bundle);
    } finally {
      clearCodecWasmCache();
      resetMerkleWasmSingletons();
      if (prevLocation === undefined) delete (globalThis as any).location;
      else (globalThis as any).location = prevLocation;
    }
  });
});

describe("trust-ui.ts & landing-ui.ts XSS and markup hardening", () => {
  const XSS = '"><img src=x onerror=alert(1)>';

  test("trust-ui escapes untrusted issuer/reason/SHL fields, renders RemoteShc2Info cleanly, and emits zero inline onclick handlers", () => {
    const fakeSignedAuth: SignedAuthStatus = {
      kind: "signed-invalid",
      trustLevel: "loud",
      loud: true,
      label: `Bad sig ${XSS}`,
      status: "bad-sig",
      reason: `Tampered ${XSS}`,
      iss: `evil.example/${XSS}`,
      issuer: `evil.example/${XSS}`,
      kidPrefixHex: "0102030405060708",
      keyRefKind: "iss-kid",
      bindKind: BIND_NONE,
      alg: "ML-DSA-65",
      algId: 1,
      algName: "ML-DSA-65",
      postQuantum: true,
      sigBytes: 3309,
      sigHexPreview: "aabbcc",
      sigInputBytes: 120,
      innerBodyBytes: 80,
      envelopeTag: 0x02,
    };

    const banner = renderToStaticMarkup(
      createElement(CardAuthBanner, {
        auth: fakeSignedAuth,
        shlink: undefined,
        offlineBundle: null,
        sourceKind: "shc2",
      }),
    );
    expect(banner).not.toContain("<img");
    expect(banner).not.toMatch(/\bonclick\s*=/i);
    expect(banner).toContain("&lt;img src=x onerror=alert(1)&gt;");

    const remoteShc2: RemoteShc2Info = {
      valid: false,
      status: "unbound",
      sigValid: true,
      algId: 1,
      algName: "ML-DSA-65",
      postQuantum: true,
      keyRefKind: "iss-kid",
      kidPrefixHex: "0102030405060708",
      bindKind: BIND_TO_CARD,
      sigBytes: 3309,
      sigHexPreview: "deadbeef",
      sigInputBytes: 200,
      innerBodyBytes: 140,
      cardBytes: 3500,
      bindsSha256Hex: "aa".repeat(32),
      expectedBindsSha256Hex: "bb".repeat(32),
      previewBound: false,
      issuer: `clinic.example/${XSS}`,
      engine: "Built-in WASM verifier",
      reason: `Mismatched binding ${XSS}`,
    };

    const file: ResolvedLinkedFile = {
      index: 0,
      sourceKind: "shc2",
      contentType: "application/shc2",
      bundle: { resourceType: "Bundle", entry: [] },
      text: "{}",
      trust: {
        kind: "linked-signed-unbound",
        trustLevel: "loud",
        loud: true,
        label: `Signed by clinic, not bound ${XSS}`,
        algName: "ML-DSA-65",
        postQuantum: true,
        reason: `Wrong card ${XSS}`,
      },
      remoteShc2,
      verifiedShc2: null,
      engine: "Built-in WASM verifier",
    };

    const resolved: ResolvedShlinkResult = {
      resolution: { files: [], shc2Cards: [], fhirBundles: [], shcJwses: [], rawFiles: [] },
      resolvedFiles: [file],
      activeIndex: 0,
      bundles: [file.bundle],
      primaryBundle: file.bundle,
      primaryText: "{}",
      remoteShc2,
      verifiedShc2: null,
      engine: "Built-in WASM verifier",
    };

    const state: ActiveRecordState = {
      source: { kind: "shc2", digits: "1234" },
      record: {
        bundle: null,
        shlink: { url: `https://clinic.example/shl/${XSS}`, key: "abc", flag: "P", label: `Records ${XSS}` },
        text: "",
        card: null,
        envelope: null,
        auth: UNSIGNED_AUTH,
        innerRawBody: null,
      },
      resolvedShlink: resolved,
      viewMode: "remote",
      activePluginId: null,
      shlLoading: false,
      shlError: `Failed ${XSS}`,
    };

    const noop = () => {};
    const trustHtml = renderToStaticMarkup(createElement(TrustBanner, { state, onTamper: noop }));
    const shlResolvedHtml = renderToStaticMarkup(createElement(ShlinkPanel, { state }));
    const shlUnresolvedHtml = renderToStaticMarkup(
      createElement(ShlinkPanel, {
        state: { ...state, resolvedShlink: null },
      }),
    );

    for (const html of [trustHtml, shlResolvedHtml, shlUnresolvedHtml]) {
      expect(html).not.toContain("<img");
      expect(html).not.toMatch(/\bonclick\s*=/i);
    }
    expect(trustHtml).toContain("trust-loud");
    expect(trustHtml).toContain('role="alert"');
    expect(shlUnresolvedHtml).toContain('id="shl-passcode"');
  });

  test("React LandingView / OpenRecordForm / SampleNav / CardQrSection / QrDialog emit zero inline onclick handlers and zero retired terms", () => {
    const noop = () => {};
    const landingHtml = renderToStaticMarkup(createElement(LandingView, { onOpenText: noop }));
    const formHtml = renderToStaticMarkup(createElement(OpenRecordForm, { onOpenText: noop }));
    const navHtml = renderToStaticMarkup(createElement(SampleNav, { active: "minimal", codecName: "cycle-log" }));
    const sampleBytes = digitsToBytes(SAMPLE_CARDS.get("minimal")!.digits);
    const qr = computeCardQr(sampleBytes, "https://lab.smarthealth.cards/");
    const cardHtml = renderToStaticMarkup(
      createElement(CardQrSection, {
        bytes: sampleBytes,
        bundleBytes: 1000,
        opened: "qr",
        siteRootUrl: "https://lab.smarthealth.cards/",
        qr,
      }),
    );
    const dialogHtml = renderToStaticMarkup(createElement(QrDialog, { qr, open: true, onClose: noop }));

    for (const html of [landingHtml, formHtml, navHtml, cardHtml, dialogHtml]) {
      expect(html).not.toMatch(/\bonclick\s*=/i);
    }
    expect(landingHtml).not.toMatch(/Mode [A-F]\b|Codec #[0-9]|SHA-256 extension/i);
    expect(landingHtml).toContain('class="demo-card"');
    // Opening a record comes first. Clinical examples appear by default, with trust and generic examples a click away.
    expect(landingHtml.indexOf('id="open"')).toBeGreaterThan(-1);
    expect(landingHtml.indexOf('id="open"')).toBeLessThan(landingHtml.indexOf('id="extensions"'));
    expect(landingHtml).toMatch(/<button[^>]+aria-pressed="true"[^>]+aria-controls="extensions"/);
    for (const id of ["pq-demos", "generic-codec"]) {
      expect(landingHtml).toContain(`aria-controls="${id}"`);
      expect(landingHtml).toMatch(new RegExp(`<section id="${id}"[^>]+hidden`));
    }
    expect(landingHtml).toContain('id="group-summaries-coverage"');
    expect(landingHtml).toContain('id="group-logs-waveforms"');
    expect(landingHtml).toContain('id="group-eye-dental"');
    expect(landingHtml).toContain("Choose Packs to preload");
    expect(landingHtml).not.toContain("bundled offline");
    expect(landingHtml).not.toContain("cycle-all-samples");
    expect(navHtml).toContain("#shc2:/");
    expect(qr).not.toBeNull();
    expect(dialogHtml).toContain('id="qr-big"');
  });

  test("TrustBanner unsigned+link punctuation, QrCardKpiTile remote linked-record provenance, and binary .shc2 upload decoding", () => {
    const unsignedLinkHtml = renderToStaticMarkup(
      createElement(CardAuthBanner, {
        auth: UNSIGNED_AUTH,
        shlink: { url: "https://lab.smarthealth.cards/demo-shl/elena/manifest.json", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
        offlineBundle: { resourceType: "Bundle", type: "document", entry: [] },
        sourceKind: "shc2",
      }),
    );
    expect(unsignedLinkHtml).toContain(
      "Unsigned card — no issuer signature. Open the linked record below to check if the full record is signed.",
    );

    const offlineKpiHtml = renderToStaticMarkup(
      createElement(QrCardKpiTile, { cardBytes: 849, bundleBytes: 6800, qrVersion: 21 }),
    );
    expect(offlineKpiHtml).toContain("QR card size");
    expect(offlineKpiHtml).toContain("849 B");

    const remoteKpiHtml = renderToStaticMarkup(
      createElement(QrCardKpiTile, {
        cardBytes: undefined,
        bundleBytes: 94_160,
        qrVersion: null,
        linkedKpi: {
          sizeLabel: "94.2 KB",
          detail: "✓ ML-DSA-65 verified · fhir-generic",
          tone: "ok",
        },
      }),
    );
    expect(remoteKpiHtml).toContain("Linked record");
    expect(remoteKpiHtml).toContain("94.2 KB");
    expect(remoteKpiHtml).toContain("ML-DSA-65 verified");
    expect(remoteKpiHtml).not.toContain("849 B");

    const sampleBytes = digitsToBytes(SAMPLE_CARDS.get("minimal")!.digits);
    expect(fileBytesToOpenPayload(sampleBytes)).toBe(toLinkText(sampleBytes, ""));
    const jsonText = '  {"resourceType":"Bundle","type":"collection","entry":[]}';
    expect(fileBytesToOpenPayload(new TextEncoder().encode(jsonText))).toBe(jsonText);
  });
});
