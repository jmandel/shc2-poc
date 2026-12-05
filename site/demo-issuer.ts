/**
 * demo-issuer.ts — generates a complete, live, static-hostable FIPS 204 ML-DSA-65 Demo Issuer
 * showcasing all four composable authentication & SHLink patterns (Modes A, D, E, F):
 *   - `.well-known/jwks.json` — real FIPS 204 ML-DSA-65 (`kty: "AKP"`) issuer public key
 *   - `.well-known/shc2-hashes/<4-hex>.json` — Mode E k-anonymous ML-DSA-65-signed hash buckets
 *   - `demo-shl/<slug>.jwe` — Mode F AES-256-GCM encrypted Mode D `application/shc2` files
 *     signed with ML-DSA-65 and binding `binds_sha256` to offline preview cards
 *   - Mode D inline ML-DSA-65 signed `shc2:/b/<base64url>` link cards
 *
 * Works identically over GitHub Pages HTTPS, localhost HTTP, and Tailscale Tailnet HTTP!
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  computeSaltedCardHash,
  exportAkpJwk,
  jwkThumbprint,
  kidPrefix8,
  signCardInline,
  signHashBucket,
} from "../src/auth.ts";
import { packAuthHashCheck, packInnerBody, parse } from "../src/card.ts";
import { hex, sha256 } from "../src/host.ts";
import { b64uEncode, encryptShlJwe } from "../src/shl.ts";
import { bytesToDigits, toLinkText, toViewerQr } from "../src/transport.ts";
import { encodeGenericPayload } from "../codecs/fhir-generic/encode.ts";
import { buildFullLongitudinalIpsBundle } from "./demo-ips-full-bundle.ts";
import { measureExtensions, type MeasuredExtensionCodec } from "./extensions.ts";

export const DEMO_ISSUER = "lab.smarthealth.cards";
export const DEMO_ISSUER_URL = `https://${DEMO_ISSUER}`;

export interface DemoShlTarget {
  id: string;
  title: string;
  subtitle: string;
  url: string;
  key: string;
  flag: string;
  exp: number;
  label: string;
}

export interface DemoCardItem {
  id: string;
  mode: "E" | "F" | "D" | "E+F";
  modeBadge: string;
  title: string;
  subtitle: string;
  codecName: string;
  cardBytes: number;
  qrL: number | null;
  /** Either `#shc2:/<digits>` (QR) or `#shc2:/b/<base64url>` (link form for Mode D ML-DSA-65). */
  viewerHash: string;
  /** Raw card digits (for QR rendering when qrL != null) or link body. */
  cardBody: string;
  isLinkForm: boolean;
  /** Optional metadata for UI display */
  hashPrefix?: string;
  shlPath?: string;
}

export interface DemoIssuerBundle {
  issuer: string;
  kid: string;
  jwksJson: string;
  /** Relative path under site root -> UTF-8 JSON / JWE text */
  files: { path: string; content: string }[];
  cards: DemoCardItem[];
  /** Static encrypted SHLink targets hosted in site/dist/demo-shl/ for live use in /compose/. */
  shlTargets: DemoShlTarget[];
}

const utf8 = new TextEncoder();
const repo = join(import.meta.dir, "..");

function callEncode(mod: WebAssembly.Module, jsonText: string): Uint8Array {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as {
    memory: WebAssembly.Memory;
    shc_alloc: (n: number) => number;
    shc_encode: (p: number, n: number) => number;
  };
  const input = utf8.encode(jsonText);
  const inPtr = ex.shc_alloc(Math.max(input.length, 1)) >>> 0;
  if (input.length) new Uint8Array(ex.memory.buffer, inPtr, input.length).set(input);
  const rec = ex.shc_encode(inPtr, input.length) >>> 0;
  const dv = new DataView(ex.memory.buffer);
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  const bytes = new Uint8Array(ex.memory.buffer, outPtr, outLen).slice();
  if (status !== 0) throw new Error(`shc_encode failed (${status}): ${new TextDecoder().decode(bytes)}`);
  return bytes;
}

function qrL(card: Uint8Array): number | null {
  try {
    return toViewerQr(card, { ecLevel: "L", maxVersion: 40 }).version;
  } catch {
    return null;
  }
}

/** Deterministic 32-byte key / 16-byte salt from a seed label so builds stay reproducible. */
async function detBytes(label: string, len: number): Promise<Uint8Array> {
  return (await sha256(utf8.encode(`shc2-demo-v1:${label}`))).slice(0, len);
}

let cachedDemo: Promise<DemoIssuerBundle> | null = null;

export function buildDemoIssuer(exts?: MeasuredExtensionCodec[]): Promise<DemoIssuerBundle> {
  return (cachedDemo ??= (async () => {
    const extensions = exts ?? (await measureExtensions());
    const byName = (n: string) => {
      const e = extensions.find((x) => x.name === n);
      if (!e) throw new Error(`missing extension codec ${n}`);
      return e;
    };

    // Load deterministic DEMO-ONLY FIPS 204 ML-DSA-65 issuer keypair so viewer/build.ts
    // and site/build.ts always produce matching JWKS, hash buckets, and signed cards.
    const keyFile = JSON.parse(readFileSync(join(import.meta.dir, "demo-key.jwk.json"), "utf8"));
    const privateKey = await crypto.subtle.importKey("jwk", keyFile.privateJwk, { name: "ML-DSA-65" }, true, ["sign"]);
    const publicKey = await crypto.subtle.importKey("jwk", keyFile.publicJwk, { name: "ML-DSA-65" }, true, ["verify"]);
    const kp: CryptoKeyPair = { privateKey, publicKey };
    const pubJwk = await exportAkpJwk(kp.publicKey);
    const kid = await jwkThumbprint(pubJwk);
    pubJwk.kid = kid;
    const kp8 = await kidPrefix8(kid);
    const jwksJson = JSON.stringify({ keys: [pubJwk] }, null, 2) + "\n";

    const files: { path: string; content: string }[] = [
      { path: ".well-known/jwks.json", content: jwksJson },
    ];
    const bucketEntries = new Map<string, string[]>();
    const cards: DemoCardItem[] = [];
    const shlTargets: DemoShlTarget[] = [];

    const addModeECard = async (opts: {
      id: string;
      mode?: "E" | "E+F";
      modeBadge: string;
      title: string;
      subtitle: string;
      codecName: string;
      innerBody: Uint8Array;
      shlPath?: string;
    }) => {
      const salt = await detBytes(`salt:${opts.id}`, 16);
      const digest = await computeSaltedCardHash(salt, opts.innerBody);
      const digestHex = hex(digest);
      const prefix = digestHex.slice(0, 4);
      const list = bucketEntries.get(prefix) ?? [];
      list.push(digestHex);
      bucketEntries.set(prefix, list);

      const cardBytes = packAuthHashCheck({ iss: DEMO_ISSUER, salt, inner: opts.innerBody });
      const digits = bytesToDigits(cardBytes);
      cards.push({
        id: opts.id,
        mode: opts.mode ?? "E",
        modeBadge: opts.modeBadge,
        title: opts.title,
        subtitle: opts.subtitle,
        codecName: opts.codecName,
        cardBytes: cardBytes.length,
        qrL: qrL(cardBytes),
        viewerHash: `#shc2:/${digits}`,
        cardBody: digits,
        isLinkForm: false,
        hashPrefix: prefix,
        shlPath: opts.shlPath,
      });
    };

    const ipsFull = byName("ips-full");
    const cgmAgp = byName("cgm-agp");
    const pgxCpic = byName("pgx-cpic");
    const visionRx = byName("vision-rx");

    const ipsFullMod = await WebAssembly.compile(ipsFull.wasmRaw);
    const cgmAgpMod = await WebAssembly.compile(cgmAgp.wasmRaw);
    const pgxCpicMod = await WebAssembly.compile(pgxCpic.wasmRaw);

    // -------------------------------------------------------------------------
    // 1. Mode F — Flagship "Great Offline → Even Better Online" Hybrid IPS
    //    Comprehensive offline IPS QR (Elena Rosa Martinez, us-polypharmacy-ips) +
    //    Embedded 1A SHLink -> Full Longitudinal EHR IPS (Mode D application/shc2 + binds_sha256)
    // -------------------------------------------------------------------------
    {
      const shlKey = await detBytes("shl-key:ips-polypharmacy", 32);
      const shlPath = "demo-shl/ips-polypharmacy-full.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const baseModel = JSON.parse(readFileSync(join(repo, "codecs/ips-full/examples/us-polypharmacy-ips.model.json"), "utf8"));
      baseModel.shlink = {
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Full Longitudinal EHR IPS · 3-Year Labs, Echo/ECG Reports & Care Plan (ML-DSA-65 SHC2)",
      };
      const encPayload = callEncode(ipsFullMod, JSON.stringify(baseModel));
      const innerBody = packInnerBody({ codec: { sha256: ipsFull.sha256Bytes }, input: encPayload });
      const offlineIpsBundle = JSON.parse(ipsFull.samples.find((s) => s.name === "us-polypharmacy-ips")!.bundleText);
      const fullIpsBundle = buildFullLongitudinalIpsBundle(offlineIpsBundle);
      const fullIpsJson = JSON.stringify(fullIpsBundle);
      const fullIpsResources = Array.isArray(fullIpsBundle.entry) ? fullIpsBundle.entry.length : 0;
      const fullIpsKb = Math.round(utf8.encode(fullIpsJson).length / 1024);

      const encRemote = encodeGenericPayload({ bundle: fullIpsBundle });
      const remoteInner = packInnerBody({ codec: { id: 1 }, input: encRemote });
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerBody,
      });
      const jwe = await encryptShlJwe(signedRemote, shlKey, "application/shc2");
      files.push({ path: shlPath, content: jwe });
      shlTargets.push({
        id: "ips-polypharmacy-full",
        title: `Full Longitudinal EHR IPS — Elena Martinez (${fullIpsResources} resources, ${fullIpsKb} KB FHIR)`,
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed SHC2 (application/shc2, Codec #1 Zstd-19) · 3-year labs, Echo/ECG/CXR reports, full med & vaccine history, blood group & CarePlan",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: baseModel.shlink.label,
      });

      const cardBytes = new Uint8Array(innerBody.length + 2);
      cardBytes.set(innerBody, 0);
      cardBytes.set((await sha256(innerBody)).subarray(0, 2), innerBody.length);
      const digits = bytesToDigits(cardBytes);
      cards.push({
        id: "ips-hybrid-full",
        mode: "F",
        modeBadge: "Mode F · Hybrid 1A + SHLink ML-DSA-65 SHC2",
        title: "Hybrid IPS: Comprehensive Offline Summary → Full Longitudinal EHR Record",
        subtitle: `Opens Elena Martinez's complete clinical IPS snapshot instantly offline in ${cardBytes.length} B (6 diagnoses, 2 high-criticality allergies, 5 active meds, recent labs & vitals, advance directive); embedded AES-256-GCM SHLink unlocks the full ${fullIpsResources}-resource (${fullIpsKb} KB) longitudinal EHR record as a Mode D ML-DSA-65 signed SHC2 (application/shc2) with binds_sha256 verification.`,
        codecName: "ips-full",
        cardBytes: cardBytes.length,
        qrL: qrL(cardBytes),
        viewerHash: `#shc2:/${digits}`,
        cardBody: digits,
        isLinkForm: false,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 2. Mode F — Hybrid 3-day CGM Preview + Embedded SHLink -> 14-day Libre ML-DSA-65 SHC2
    // -------------------------------------------------------------------------
    {
      const shlKey = await detBytes("shl-key:cgm-14d-libre", 32);
      const shlPath = "demo-shl/cgm-14d-libre.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const baseModel = JSON.parse(readFileSync(join(repo, "codecs/cgm-agp/examples/clinic-3d-compact.json"), "utf8"));
      baseModel.shlink = {
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Full 14-day FreeStyle Libre trace (4,019 readings, ML-DSA-65 SHC2)",
      };
      const encPayload = callEncode(cgmAgpMod, JSON.stringify(baseModel));
      const innerBody = packInnerBody({ codec: { sha256: cgmAgp.sha256Bytes }, input: encPayload });
      const libreSample = cgmAgp.samples.find((s) => s.name === "libre-14d")!;
      const remoteInner = packInnerBody(parse(libreSample.cardRaw));
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerBody,
      });
      const jwe = await encryptShlJwe(signedRemote, shlKey, "application/shc2");
      files.push({ path: shlPath, content: jwe });
      shlTargets.push({
        id: "cgm-14d-libre",
        title: "Full 14-Day FreeStyle Libre CGM (2.32 MB, 4,019 readings)",
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed SHC2 (application/shc2, cgm-agp codec)",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: baseModel.shlink.label,
      });

      const cardBytes = new Uint8Array(innerBody.length + 2);
      cardBytes.set(innerBody, 0);
      cardBytes.set((await sha256(innerBody)).subarray(0, 2), innerBody.length);
      const digits = bytesToDigits(cardBytes);
      cards.push({
        id: "cgm-hybrid-14d",
        mode: "F",
        modeBadge: "Mode F · Hybrid 1A + SHLink ML-DSA-65 SHC2",
        title: "CGM 3-Day Offline Preview → 14-Day Libre Trace (2.32 MB)",
        subtitle: "Opens 864 readings immediately offline; embedded SHLink decrypts AES-256-GCM Mode D application/shc2 full 4,019-reading trace & verifies ML-DSA-65 + binds_sha256 binding.",
        codecName: "cgm-agp",
        cardBytes: cardBytes.length,
        qrL: qrL(cardBytes),
        viewerHash: `#shc2:/${digits}`,
        cardBody: digits,
        isLinkForm: false,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 3. Mode F — Hybrid 14-Gene PGx Panel + Embedded SHLink -> ML-DSA-65 Signed SHC2 Genomic Report
    // -------------------------------------------------------------------------
    {
      const shlKey = await detBytes("shl-key:pgx-full-report", 32);
      const shlPath = "demo-shl/pgx-full-report.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const baseModel = JSON.parse(readFileSync(join(repo, "codecs/pgx-cpic/examples/high-risk-hybrid-shl.model.json"), "utf8"));
      baseModel.shlink = {
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Full PGx Lab Report (ML-DSA-65 SHC2)",
      };
      const encPayload = callEncode(pgxCpicMod, JSON.stringify(baseModel));
      const innerBody = packInnerBody({ codec: { sha256: pgxCpic.sha256Bytes }, input: encPayload });
      const pgxSample = pgxCpic.samples.find((s) => s.name === "high-risk-multi")!;
      const remoteInner = packInnerBody(parse(pgxSample.cardRaw));
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerBody,
      });
      const jwe = await encryptShlJwe(signedRemote, shlKey, "application/shc2");
      files.push({ path: shlPath, content: jwe });
      shlTargets.push({
        id: "pgx-full-report",
        title: "14-Gene High-Risk PGx Full Report (16 CPIC Alerts)",
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed SHC2 (application/shc2, pgx-cpic codec)",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: baseModel.shlink.label,
      });

      const cardBytes = new Uint8Array(innerBody.length + 2);
      cardBytes.set(innerBody, 0);
      cardBytes.set((await sha256(innerBody)).subarray(0, 2), innerBody.length);
      const digits = bytesToDigits(cardBytes);
      cards.push({
        id: "pgx-hybrid-report",
        mode: "F",
        modeBadge: "Mode F · Hybrid 1A + SHLink ML-DSA-65 SHC2",
        title: "14-Gene High-Risk PGx Panel → ML-DSA-65 Lab Provenance",
        subtitle: "Offline CPIC alerts in ~240 B (V10-L) with embedded SHLink proving issuer ML-DSA-65 signed SHC2 (application/shc2) + binds_sha256 over the exact card bytes.",
        codecName: "pgx-cpic",
        cardBytes: cardBytes.length,
        qrL: qrL(cardBytes),
        viewerHash: `#shc2:/${digits}`,
        cardBody: digits,
        isLinkForm: false,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 4. Mode E+F — Authenticated SHLink-Only Card via Codec #1 (fhir-generic, 164 KB WASM!)
    //    Health Link ITSELF authenticated by ML-DSA-65 hash bucket BEFORE any HTTP fetch!
    // -------------------------------------------------------------------------
    {
      const shlKey = await detBytes("shl-key:ed-trauma-ips", 32);
      const shlPath = "demo-shl/ips-ed-trauma.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const shlObj = {
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "ED Trauma Transfer IPS (authenticated Health Link · ML-DSA-65 SHC2)",
      };
      const encPayload = encodeGenericPayload({ shlink: shlObj });
      const innerBody = packInnerBody({ codec: { id: 1 }, input: encPayload });
      const traumaSample = ipsFull.samples.find((s) => s.name === "ed-trauma-transfer")!;
      const remoteInner = packInnerBody(parse(traumaSample.cardRaw));
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerBody,
      });
      const jwe = await encryptShlJwe(signedRemote, shlKey, "application/shc2");
      files.push({ path: shlPath, content: jwe });
      shlTargets.push({
        id: "ips-ed-trauma",
        title: "ED Trauma Transfer IPS (21.3 KB FHIR)",
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed SHC2 (application/shc2, ips-full codec)",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: shlObj.label,
      });

      await addModeECard({
        id: "authenticated-shlink-only",
        mode: "E+F",
        modeBadge: "Mode E+F · Authenticated SHLink-Only (Codec #1)",
        title: "Authenticated SHLink-Only Card → ED Trauma Transfer IPS",
        subtitle: "Zero inline PHI, decoded by Codec #1 (fhir-generic). Mode E ML-DSA-65 hash bucket authenticates the Health Link URL + key BEFORE any fetch; SHLink delivers ML-DSA-65 signed SHC2 (application/shc2) with binds_sha256!",
        codecName: "fhir-generic",
        innerBody,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 5. Mode E — k-Anonymous ML-DSA-65 Signed Hash Bucket (IPS Full & Vision Rx)
    // -------------------------------------------------------------------------
    {
      const polySample = ipsFull.samples.find((s) => s.name === "us-polypharmacy-ips")!;
      const polyParsed = parse(polySample.cardRaw);
      const innerBody = packInnerBody(polyParsed);
      await addModeECard({
        id: "ips-mode-e-hash-bucket",
        mode: "E",
        modeBadge: "Mode E · ML-DSA-65 Hash Bucket (~40 B)",
        title: "US Polypharmacy IPS (732k Termpack + k-Anonymous PQ Auth)",
        subtitle: "Offline IPS card authenticated via ML-DSA-65-signed 2-byte prefix hash bucket (.well-known/shc2-hashes/) with zero SHL server.",
        codecName: "ips-full",
        innerBody,
      });
    }
    {
      const vSample = visionRx.samples.find((s) => s.name === "progressive-prism")!;
      const vParsed = parse(vSample.cardRaw);
      const innerBody = packInnerBody(vParsed);
      await addModeECard({
        id: "vision-mode-e-hash-bucket",
        mode: "E",
        modeBadge: "Mode E · ML-DSA-65 Hash Bucket (~40 B)",
        title: "Progressive Prism Vision Rx (k-Anonymous PQ Auth)",
        subtitle: "194 B QR (V10-L) — clinician prescription authenticated via ML-DSA-65-signed static hash bucket with built-in revocation.",
        codecName: "vision-rx",
        innerBody,
      });
    }

    // -------------------------------------------------------------------------
    // 6. Mode D — Inline Air-Gapped ML-DSA-65 Signature (shc2:/b/ Link Form)
    // -------------------------------------------------------------------------
    {
      const oncSample = ipsFull.samples.find((s) => s.name === "oncology-traveler")!;
      const oncParsed = parse(oncSample.cardRaw);
      const innerBody = packInnerBody(oncParsed);
      const signedBytes = await signCardInline({
        card: innerBody,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
      });
      const linkText = toLinkText(signedBytes, "#");
      const linkBody = linkText.slice("#shc2:/".length);
      cards.push({
        id: "ips-mode-d-inline-mldsa",
        mode: "D",
        modeBadge: "Mode D · Inline ML-DSA-65 (Link Form)",
        title: "Oncology Traveler IPS — Air-Gapped Inline ML-DSA-65 Signature",
        subtitle: "3,309 B FIPS 204 ML-DSA-65 signature directly inside shc2:/b/ link. Verified 100% offline via WebCrypto or 14 KB ml-dsa-65.wasm BEFORE WASM decode.",
        codecName: "ips-full",
        cardBytes: signedBytes.length,
        qrL: null,
        viewerHash: linkText,
        cardBody: linkBody,
        isLinkForm: true,
      });
    }

    // Sign every Mode E k-anonymous hash bucket with ML-DSA-65
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [prefix, hashes] of bucketEntries) {
      hashes.sort();
      const jws = await signHashBucket(
        { prefix, iss: DEMO_ISSUER_URL, iat: nowSec, hashes },
        kp.privateKey,
        kid,
      );
      files.push({
        path: `.well-known/shc2-hashes/${prefix}.json`,
        content: JSON.stringify({ jws }, null, 2) + "\n",
      });
    }

    return {
      issuer: DEMO_ISSUER,
      kid,
      jwksJson,
      files,
      cards,
      shlTargets,
    };
  })());
}
