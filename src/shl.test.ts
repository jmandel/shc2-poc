import { describe, expect, test } from "bun:test";
import {
  b64uDecode,
  b64uEncode,
  decodeShlUri,
  decryptShlJwe,
  DEFAULT_MAX_INFLATE_BYTES,
  deflateRaw,
  encodeShlUri,
  encryptShlJwe,
  inflateRaw,
  MAX_SHL_MANIFEST_FILES,
  resolveShl,
  type EmbeddedLink,
} from "./shl.ts";

describe("SHL compact JWE (dir / A256GCM / optional DEF)", () => {
  test("encrypts and decrypts application/fhir+json with zip: DEF and contentType/cty preservation", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "p1" } }],
    };
    const plaintext = new TextEncoder().encode(JSON.stringify(bundle));

    const jwe = await encryptShlJwe(plaintext, key, "application/fhir+json");
    const parts = jwe.split(".");
    expect(parts.length).toBe(5);
    expect(parts[1]).toBe(""); // direct encryption -> empty encrypted_key

    const decrypted = await decryptShlJwe(jwe, key);
    expect(decrypted.contentType).toBe("application/fhir+json");
    expect(decrypted.cty).toBe("application/fhir+json");
    expect(decrypted.header).toEqual({
      alg: "dir",
      enc: "A256GCM",
      zip: "DEF",
      cty: "application/fhir+json",
    });
    expect(JSON.parse(new TextDecoder().decode(decrypted.plaintext))).toEqual(bundle);
  });

  test("encrypts application/shc2 without zip: DEF by default, round-trips raw binary bytes, and rejects zip: DEF on application/shc2", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const cardBytes = new Uint8Array(4096).map((_, i) => (i * 131 + 17) & 0xff);

    const jwe = await encryptShlJwe(cardBytes, key, "application/shc2");
    const parts = jwe.split(".");
    expect(parts.length).toBe(5);
    expect(parts[1]).toBe("");

    const decrypted = await decryptShlJwe(jwe, key);
    expect(decrypted.contentType).toBe("application/shc2");
    expect(decrypted.cty).toBe("application/shc2");
    expect(decrypted.header).toEqual({
      alg: "dir",
      enc: "A256GCM",
      cty: "application/shc2",
    });
    expect("zip" in decrypted.header).toBe(false);
    expect(decrypted.plaintext).toEqual(cardBytes);

    // Finding #11: decryptShlJwe rejects zip: "DEF" on application/shc2
    const compressedShc2 = await encryptShlJwe(cardBytes, key, "application/shc2", { compress: true });
    await expect(decryptShlJwe(compressedShc2, key)).rejects.toThrow(
      /application\/shc2 JWE must not use zip compression/,
    );

    // Non-shc2 content types can still opt out of compression cleanly
    const rawJson = new TextEncoder().encode('{"ok":true}');
    const uncompressedJson = await encryptShlJwe(rawJson, key, "application/json", { compress: false });
    const decUncompressed = await decryptShlJwe(uncompressedJson, key);
    expect("zip" in decUncompressed.header).toBe(false);
    expect(decUncompressed.plaintext).toEqual(rawJson);
  });

  test("Finding #11: bounded inflateRaw & configurable maxInflateBytes reject oversized deflate streams", async () => {
    expect(DEFAULT_MAX_INFLATE_BYTES).toBe(32 * 1024 * 1024);

    // 256 KiB of zeros compresses down to a few hundred bytes (classic zip-bomb shape)
    const big = new Uint8Array(256 * 1024);
    const deflated = await deflateRaw(big);
    expect(deflated.length).toBeLessThan(1024);

    // Fails when inflated output exceeds caller's cap
    await expect(inflateRaw(deflated, 64 * 1024)).rejects.toThrow(/exceeds limit/);

    // Succeeds when caller configures a cap large enough (not clamped)
    const ok = await inflateRaw(deflated, 512 * 1024);
    expect(ok.length).toBe(big.length);

    // Same limit enforced through decryptShlJwe({ maxInflateBytes })
    const key = crypto.getRandomValues(new Uint8Array(32));
    const jwe = await encryptShlJwe(big, key, "application/fhir+json");
    await expect(decryptShlJwe(jwe, key, { maxInflateBytes: 64 * 1024 })).rejects.toThrow(/exceeds limit/);
    const decOk = await decryptShlJwe(jwe, key, { maxInflateBytes: 512 * 1024 });
    expect(decOk.plaintext.length).toBe(big.length);
  });

  test("rejects wrong key and tampered ciphertext/tag", async () => {
    const key1 = crypto.getRandomValues(new Uint8Array(32));
    const key2 = crypto.getRandomValues(new Uint8Array(32));
    const jwe = await encryptShlJwe(new TextEncoder().encode('{"ok":true}'), key1, "application/json");

    await expect(decryptShlJwe(jwe, key2)).rejects.toThrow(/decryption failed/);

    const parts = jwe.split(".");
    // Flip a character in the ciphertext part
    parts[3] = (parts[3]![0] === "A" ? "B" : "A") + parts[3]!.slice(1);
    await expect(decryptShlJwe(parts.join("."), key1)).rejects.toThrow(/decryption failed/);
  });

  test("encodes and decodes shlink:/ URIs", () => {
    const key = b64uEncode(crypto.getRandomValues(new Uint8Array(32)));
    const payload: EmbeddedLink = {
      url: "https://issuer.example.org/shl/xyz",
      key,
      flag: "U",
      label: "Lab Summary",
      v: 1,
    };
    const uri = encodeShlUri(payload, "https://viewer.example.org/#");
    expect(uri.startsWith("https://viewer.example.org/#shlink:/")).toBe(true);
    expect(decodeShlUri(uri)).toEqual(payload);
  });
});

describe("resolveShl (U-flag direct GET and manifest POST)", () => {
  test("manifest.contentType takes precedence over JWE cty, and rejects zip: DEF when manifest declares application/shc2", async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const bundle = { resourceType: "Bundle", type: "collection", entry: [] };
    // JWE claims application/octet-stream, but manifest declares application/fhir+json
    const fhirJwe = await encryptShlJwe(
      new TextEncoder().encode(JSON.stringify(bundle)),
      keyBytes,
      "application/octet-stream",
    );
    const zippedOctetJwe = await encryptShlJwe(
      new Uint8Array([1, 2, 3, 4]),
      keyBytes,
      "application/octet-stream",
      { compress: true },
    );

    const shl: EmbeddedLink = {
      url: "https://issuer.example.org/shl/manifest-cty",
      key: b64uEncode(keyBytes),
      flag: "L",
    };

    const okFetch = (async () =>
      new Response(
        JSON.stringify({
          files: [{ contentType: "application/fhir+json", embedded: fhirJwe }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));

    const res = await resolveShl(shl, { fetchFn: okFetch });
    expect(res.files.length).toBe(1);
    expect(res.files[0]?.kind).toBe("fhir");
    expect(res.fhirBundles).toEqual([bundle]);

    // Manifest declares application/shc2 for a JWE that used zip: "DEF" -> rejected
    const badFetch = (async () =>
      new Response(
        JSON.stringify({
          files: [{ contentType: "application/shc2", embedded: zippedOctetJwe }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));
    await expect(resolveShl(shl, { fetchFn: badFetch })).rejects.toThrow(
      /application\/shc2 JWE must not use zip compression/,
    );
  });

  test("U-flag direct single-file GET resolves application/shc2 with no zip: DEF", async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const cardBytes = new Uint8Array([0x80, 0x00, 0x02, 0x01, 0xde, 0xad, 0xbe, 0xef]);
    const jwe = await encryptShlJwe(cardBytes, keyBytes, "application/shc2");

    let requestedUrl = "";
    const mockFetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(jwe, { status: 200, headers: { "content-type": "application/jose" } });
    });

    const shl: EmbeddedLink = {
      url: "https://issuer.example.org/shl/direct-shc2.jwe",
      key: b64uEncode(keyBytes),
      flag: "U",
    };
    const resolved = await resolveShl(shl, { recipient: "SHC2 Viewer", fetchFn: mockFetch });
    expect(requestedUrl).toBe("https://issuer.example.org/shl/direct-shc2.jwe?recipient=SHC2+Viewer");
    expect(resolved.files.length).toBe(1);
    expect(resolved.files[0]).toEqual({
      kind: "shc2",
      contentType: "application/shc2",
      cardBytes,
      jweHeader: { alg: "dir", enc: "A256GCM", cty: "application/shc2" },
      location: shl.url,
    });
    expect(resolved.shc2Cards).toEqual([cardBytes]);
    expect(resolved.fhirBundles).toEqual([]);
    expect(resolved.shcJwses).toEqual([]);
    expect(resolved.rawFiles.length).toBe(1);
  });

  test("U-flag direct single-file GET resolves FHIR Bundle", async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const bundle = { resourceType: "Bundle", type: "collection", entry: [] };
    const jwe = await encryptShlJwe(
      new TextEncoder().encode(JSON.stringify(bundle)),
      keyBytes,
      "application/fhir+json",
    );

    let requestedUrl = "";
    const mockFetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(jwe, { status: 200, headers: { "content-type": "application/jose" } });
    });

    const shl: EmbeddedLink = {
      url: "https://issuer.example.org/shl/direct-1",
      key: b64uEncode(keyBytes),
      flag: "U",
    };
    const resolved = await resolveShl(shl, { recipient: "Clinic Viewer", fetchFn: mockFetch });
    expect(requestedUrl).toBe("https://issuer.example.org/shl/direct-1?recipient=Clinic+Viewer");
    expect(resolved.files.length).toBe(1);
    expect(resolved.files[0]?.kind).toBe("fhir");
    expect(resolved.files[0]?.jweHeader).toEqual({
      alg: "dir",
      enc: "A256GCM",
      zip: "DEF",
      cty: "application/fhir+json",
    });
    expect(resolved.fhirBundles).toEqual([bundle]);
    expect(resolved.shcJwses).toEqual([]);
    expect(resolved.rawFiles.length).toBe(1);
  });

  test("manifest POST resolves embedded + location application/shc2 alongside sibling application/fhir+json legacy bridge", async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const shc2LocBytes = new Uint8Array([0x80, 0x00, 0x02, 0x01, 0x11, 0x22, 0x33]);
    const shc2EmbBytes = new Uint8Array([0x80, 0x00, 0x02, 0x01, 0x44, 0x55, 0x66]);
    const legacyBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "legacy-pat" } }],
    };

    const shc2LocJwe = await encryptShlJwe(shc2LocBytes, keyBytes, "application/shc2");
    const shc2EmbJwe = await encryptShlJwe(shc2EmbBytes, keyBytes, "application/shc2");
    const legacyFhirJwe = await encryptShlJwe(
      new TextEncoder().encode(JSON.stringify(legacyBundle)),
      keyBytes,
      "application/fhir+json",
    );

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://issuer.example.org/shl/manifest-shc2" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            files: [
              { contentType: "application/shc2", location: "/files/full-card.shc2.jwe" },
              { contentType: "application/shc2", embedded: shc2EmbJwe },
              { contentType: "application/fhir+json", location: "/files/legacy-ips.fhir.jwe" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://issuer.example.org/files/full-card.shc2.jwe") {
        return new Response(shc2LocJwe, { status: 200 });
      }
      if (url === "https://issuer.example.org/files/legacy-ips.fhir.jwe") {
        return new Response(legacyFhirJwe, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const shl: EmbeddedLink = {
      url: "https://issuer.example.org/shl/manifest-shc2",
      key: b64uEncode(keyBytes),
      flag: "L",
    };

    const resolved = await resolveShl(shl, { recipient: "SHC2 Viewer", fetchFn: mockFetch });
    expect(resolved.files.length).toBe(3);

    expect(resolved.files[0]).toEqual({
      kind: "shc2",
      contentType: "application/shc2",
      cardBytes: shc2LocBytes,
      jweHeader: { alg: "dir", enc: "A256GCM", cty: "application/shc2" },
      location: "https://issuer.example.org/files/full-card.shc2.jwe",
    });

    expect(resolved.files[1]).toEqual({
      kind: "shc2",
      contentType: "application/shc2",
      cardBytes: shc2EmbBytes,
      jweHeader: { alg: "dir", enc: "A256GCM", cty: "application/shc2" },
    });

    const f2 = resolved.files[2]!;
    expect(f2.kind).toBe("fhir");
    if (f2.kind !== "fhir") throw new Error("unreachable");
    expect(f2.contentType).toBe("application/fhir+json");
    expect(f2.bundle).toEqual(legacyBundle);
    expect(f2.location).toBe("https://issuer.example.org/files/legacy-ips.fhir.jwe");
    expect(f2.jweHeader).toEqual({
      alg: "dir",
      enc: "A256GCM",
      zip: "DEF",
      cty: "application/fhir+json",
    });

    expect(resolved.shc2Cards).toEqual([shc2LocBytes, shc2EmbBytes]);
    expect(resolved.fhirBundles).toEqual([legacyBundle]);
  });

  test("manifest POST resolves embedded and location-fetched FHIR + SHC + passcode + expiry checks", async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const bundle = { resourceType: "Bundle", type: "collection", entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient" } }] };
    const fakeJws = "eyJhbGciOiJNTC1EU0EtNjUifQ.eyJpc3MiOiJodHRwczovL2V4YW1wbGUub3JnIn0.c2ln";
    const shcFile = JSON.stringify({ verifiableCredential: [fakeJws] });

    const embeddedJwe = await encryptShlJwe(
      new TextEncoder().encode(shcFile),
      keyBytes,
      "application/smart-health-card",
    );
    const locationJwe = await encryptShlJwe(
      new TextEncoder().encode(JSON.stringify(bundle)),
      keyBytes,
      "application/fhir+json",
    );

    let receivedPostBody: any = null;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://issuer.example.org/shl/manifest-1" && init?.method === "POST") {
        receivedPostBody = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            files: [
              { contentType: "application/smart-health-card", embedded: embeddedJwe },
              { contentType: "application/fhir+json", location: "/files/bundle-1.jwe" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://issuer.example.org/files/bundle-1.jwe") {
        return new Response(locationJwe, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const shl: EmbeddedLink = {
      url: "https://issuer.example.org/shl/manifest-1",
      key: b64uEncode(keyBytes),
      flag: "LP",
      exp: 2_000_000_000,
    };

    // Requires passcode when flag contains "P"
    await expect(resolveShl(shl, { fetchFn: mockFetch, now: 1_900_000_000 })).rejects.toThrow(/passcode/);

    // Rejects expired SHL
    await expect(
      resolveShl(shl, { passcode: "1234", fetchFn: mockFetch, now: 2_100_000_000 }),
    ).rejects.toThrow(/expired/);

    // Succeeds with valid passcode and time
    const resolved = await resolveShl(shl, {
      recipient: "ER Triage",
      passcode: "1234",
      fetchFn: mockFetch,
      now: 1_900_000_000,
    });
    expect(receivedPostBody).toEqual({ recipient: "ER Triage", passcode: "1234" });
    expect(resolved.files.length).toBe(2);
    expect(resolved.files[0]?.kind).toBe("shc");
    expect(resolved.files[1]?.kind).toBe("fhir");
    expect(resolved.shcJwses).toEqual([fakeJws]);
    expect(resolved.fhirBundles).toEqual([bundle]);
    expect(resolved.rawFiles.length).toBe(2);
  });
});

describe("SHL security hardening (strict base64url & HTTPS URL enforcement)", () => {
  test("b64uDecode rejects length % 4 === 1 and non-zero trailing padding bits", () => {
    // Valid canonical base64url strings round-trip cleanly
    expect(b64uDecode("")).toEqual(new Uint8Array([]));
    expect(b64uDecode("AA")).toEqual(new Uint8Array([0x00]));
    expect(b64uDecode("_w")).toEqual(new Uint8Array([0xff]));
    expect(b64uDecode("AAA")).toEqual(new Uint8Array([0x00, 0x00]));
    expect(b64uDecode("__8")).toEqual(new Uint8Array([0xff, 0xff]));
    expect(b64uDecode("AAAA")).toEqual(new Uint8Array([0x00, 0x00, 0x00]));

    // Invalid length % 4 === 1
    for (const badLen of ["A", "AAAAA", "key-2026-0001"]) {
      expect(() => b64uDecode(badLen)).toThrow(/invalid base64url/);
    }

    // Non-zero trailing padding bits for length % 4 === 2 (bottom 4 bits must be 0)
    for (const badPad2 of ["AB", "AP", "_x", "_-"]) {
      expect(() => b64uDecode(badPad2)).toThrow(/non-zero trailing padding bits/);
    }

    // Non-zero trailing padding bits for length % 4 === 3 (bottom 2 bits must be 0)
    for (const badPad3 of ["AAB", "AAC", "AAD", "__9", "___"]) {
      expect(() => b64uDecode(badPad3)).toThrow(/non-zero trailing padding bits/);
    }
  });

  test("resolveShl rejects http:// shlink.url and http:// entry.location by default, allows with allowInsecureHttp: true", async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const bundle = { resourceType: "Bundle", type: "collection", entry: [] };
    const jwe = await encryptShlJwe(
      new TextEncoder().encode(JSON.stringify(bundle)),
      keyBytes,
      "application/fhir+json",
    );

    let fetchCalls = 0;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls++;
      const url = String(input);
      if (url.startsWith("http://local.example.org/shl/direct")) {
        return new Response(jwe, { status: 200 });
      }
      if (url === "https://issuer.example.org/shl/manifest-http-loc" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            files: [{ contentType: "application/fhir+json", location: "http://evil.example.org/file.jwe" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "http://evil.example.org/file.jwe") {
        return new Response(jwe, { status: 200 });
      }
      if (url === "https://issuer.example.org/shl/manifest-file-loc" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            files: [{ contentType: "application/fhir+json", location: "file:///etc/passwd" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    // 1. Direct http:// shlink.url rejected before any fetch
    const httpDirectShl: EmbeddedLink = {
      url: "http://local.example.org/shl/direct",
      key: b64uEncode(keyBytes),
      flag: "U",
    };
    await expect(resolveShl(httpDirectShl, { fetchFn: mockFetch })).rejects.toThrow(/must use https:/);
    expect(fetchCalls).toBe(0);

    // 2. Userinfo in https:// shlink.url rejected before any fetch
    const userinfoShl: EmbeddedLink = {
      url: "https://user:pass@issuer.example.org/shl/direct",
      key: b64uEncode(keyBytes),
      flag: "U",
    };
    await expect(resolveShl(userinfoShl, { fetchFn: mockFetch })).rejects.toThrow(/userinfo/);
    expect(fetchCalls).toBe(0);

    // 3. Manifest POST with http:// entry.location rejected by default
    const manifestHttpLoc: EmbeddedLink = {
      url: "https://issuer.example.org/shl/manifest-http-loc",
      key: b64uEncode(keyBytes),
      flag: "L",
    };
    await expect(resolveShl(manifestHttpLoc, { fetchFn: mockFetch })).rejects.toThrow(/must use https:/);

    // 4. Manifest POST with file:// entry.location rejected even with allowInsecureHttp: true
    const manifestFileLoc: EmbeddedLink = {
      url: "https://issuer.example.org/shl/manifest-file-loc",
      key: b64uEncode(keyBytes),
      flag: "L",
    };
    await expect(
      resolveShl(manifestFileLoc, { fetchFn: mockFetch, allowInsecureHttp: true }),
    ).rejects.toThrow(/must use https:/);

    // 5. allowInsecureHttp: true permits explicit local/dev http:// shlink.url and entry.location
    const allowedDirect = await resolveShl(httpDirectShl, {
      fetchFn: mockFetch,
      allowInsecureHttp: true,
    });
    expect(allowedDirect.fhirBundles).toEqual([bundle]);

    const allowedManifest = await resolveShl(manifestHttpLoc, {
      fetchFn: mockFetch,
      allowInsecureHttp: true,
    });
    expect(allowedManifest.fhirBundles).toEqual([bundle]);
  });

  test("rejects javascript:, data:, file: schemes and userinfo credentials on shlink.url and manifest entry.location", async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const key = b64uEncode(keyBytes);

    let fetchCalls = 0;
    const neverFetch = (async () => {
      fetchCalls++;
      return new Response("unexpected", { status: 500 });
    });

    for (const badSchemeUrl of [
      "javascript:alert(1)",
      "data:application/json,%7B%7D",
      "file:///etc/passwd",
    ]) {
      await expect(
        resolveShl({ url: badSchemeUrl, key, flag: "U" }, { fetchFn: neverFetch, allowInsecureHttp: true }),
      ).rejects.toThrow(/must use https:/);
    }
    expect(fetchCalls).toBe(0);

    for (const userinfoUrl of [
      "https://user:pass@issuer.example.org/shl/x",
      "https://user@issuer.example.org/shl/x",
      "https://:pass@issuer.example.org/shl/x",
    ]) {
      await expect(
        resolveShl({ url: userinfoUrl, key, flag: "U" }, { fetchFn: neverFetch }),
      ).rejects.toThrow(/userinfo/);
    }
    expect(fetchCalls).toBe(0);

    // Same rejections enforced on manifest entry.location URLs
    const badLocations = [
      { loc: "javascript:alert(1)", pattern: /must use https:/ },
      { loc: "data:text/plain,payload", pattern: /must use https:/ },
      { loc: "file:///etc/shadow", pattern: /must use https:/ },
      { loc: "https://user:secret@cdn.example.org/file.jwe", pattern: /userinfo/ },
    ];
    for (const { loc, pattern } of badLocations) {
      let fileFetchCalled = false;
      const manifestFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          return new Response(
            JSON.stringify({ files: [{ contentType: "application/fhir+json", location: loc }] }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        fileFetchCalled = true;
        return new Response("unexpected", { status: 500 });
      });

      await expect(
        resolveShl(
          { url: "https://issuer.example.org/shl/manifest", key, flag: "L" },
          { fetchFn: manifestFetch, allowInsecureHttp: true },
        ),
      ).rejects.toThrow(pattern);
      expect(fileFetchCalled).toBe(false);
    }
  });

  test('rejects mutually exclusive "U" and "P" flags together before any fetch', async () => {
    const key = b64uEncode(crypto.getRandomValues(new Uint8Array(32)));
    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls++;
      return new Response("unexpected", { status: 500 });
    });

    for (const flag of ["UP", "PU", "LUP"]) {
      await expect(
        resolveShl({ url: "https://issuer.example.org/shl/x", key, flag }, { fetchFn: mockFetch }),
      ).rejects.toThrow(/mutually exclusive/);
      await expect(
        resolveShl(
          { url: "https://issuer.example.org/shl/x", key, flag },
          { passcode: "secret", fetchFn: mockFetch },
        ),
      ).rejects.toThrow(/mutually exclusive/);
    }
    expect(fetchCalls).toBe(0);
  });

  test("U-flag URL construction handles #fragment and existing query parameters cleanly via URL.searchParams", async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const bundle = { resourceType: "Bundle", type: "collection", entry: [] };
    const jwe = await encryptShlJwe(
      new TextEncoder().encode(JSON.stringify(bundle)),
      keyBytes,
      "application/fhir+json",
    );

    const requestedUrls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response(jwe, { status: 200 });
    });

    await resolveShl(
      { url: "https://issuer.example.org/shl/direct#section-1", key: b64uEncode(keyBytes), flag: "U" },
      { recipient: "Clinic Viewer", fetchFn: mockFetch },
    );
    await resolveShl(
      { url: "https://issuer.example.org/shl/direct?token=abc&recipient=old#frag", key: b64uEncode(keyBytes), flag: "U" },
      { recipient: "New Viewer", fetchFn: mockFetch },
    );

    const u1 = new URL(requestedUrls[0]!);
    expect(u1.pathname).toBe("/shl/direct");
    expect(u1.searchParams.get("recipient")).toBe("Clinic Viewer");
    expect(u1.hash).toBe("#section-1");
    expect(requestedUrls[0]).toBe("https://issuer.example.org/shl/direct?recipient=Clinic+Viewer#section-1");

    const u2 = new URL(requestedUrls[1]!);
    expect(u2.searchParams.get("token")).toBe("abc");
    expect(u2.searchParams.get("recipient")).toBe("New Viewer");
    expect(u2.hash).toBe("#frag");
  });

  test("caps manifest.files length at MAX_SHL_MANIFEST_FILES (64)", async () => {
    expect(MAX_SHL_MANIFEST_FILES).toBe(64);
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const bundle = { resourceType: "Bundle", type: "collection", entry: [] };
    const jwe = await encryptShlJwe(
      new TextEncoder().encode(JSON.stringify(bundle)),
      keyBytes,
      "application/fhir+json",
    );
    const shl: EmbeddedLink = {
      url: "https://issuer.example.org/shl/many",
      key: b64uEncode(keyBytes),
      flag: "L",
    };

    // 65 files -> rejected immediately before fetching/decrypting any file
    const overLimitFetch = (async () =>
      new Response(
        JSON.stringify({
          files: Array.from({ length: MAX_SHL_MANIFEST_FILES + 1 }, () => ({
            contentType: "application/fhir+json",
            embedded: jwe,
          })),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));

    await expect(resolveShl(shl, { fetchFn: overLimitFetch })).rejects.toThrow(/too many files.*65.*max 64/i);

    // Exactly 64 files -> allowed
    const atLimitFetch = (async () =>
      new Response(
        JSON.stringify({
          files: Array.from({ length: MAX_SHL_MANIFEST_FILES }, () => ({
            contentType: "application/fhir+json",
            embedded: jwe,
          })),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));

    const ok = await resolveShl(shl, { fetchFn: atLimitFetch });
    expect(ok.files.length).toBe(MAX_SHL_MANIFEST_FILES);
  });
});
