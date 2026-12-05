import { describe, expect, test } from "bun:test";
import {
  b64uEncode,
  decodeShlUri,
  decryptShlJwe,
  encodeShlUri,
  encryptShlJwe,
  resolveShl,
  type ShlPayload,
} from "./shl.ts";

describe("SHL compact JWE (dir / A256GCM / DEF)", () => {
  test("encrypts and decrypts with exact JWE structure and cty preservation", async () => {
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
    expect(decrypted.cty).toBe("application/fhir+json");
    expect(decrypted.header).toEqual({
      alg: "dir",
      enc: "A256GCM",
      zip: "DEF",
      cty: "application/fhir+json",
    });
    expect(JSON.parse(new TextDecoder().decode(decrypted.plaintext))).toEqual(bundle);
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
    const payload: ShlPayload = {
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
    }) as typeof fetch;

    const shl: ShlPayload = {
      url: "https://issuer.example.org/shl/direct-1",
      key: b64uEncode(keyBytes),
      flag: "U",
    };
    const resolved = await resolveShl(shl, { recipient: "Clinic Viewer", fetchFn: mockFetch });
    expect(requestedUrl).toBe("https://issuer.example.org/shl/direct-1?recipient=Clinic%20Viewer");
    expect(resolved.fhirBundles).toEqual([bundle]);
    expect(resolved.shcJwses).toEqual([]);
    expect(resolved.rawFiles.length).toBe(1);
  });

  test("manifest POST resolves embedded and location-fetched FHIR + SHC + raw files", async () => {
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
    }) as typeof fetch;

    const shl: ShlPayload = {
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
    expect(resolved.shcJwses).toEqual([fakeJws]);
    expect(resolved.fhirBundles).toEqual([bundle]);
    expect(resolved.rawFiles.length).toBe(2);
  });
});
