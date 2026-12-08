/**
 * demo-issuer.ts — generates a complete, live, static-hostable Demo Issuer
 * over the single canonical codec example catalog:
 *   - `.well-known/jwks.json` — real FIPS 204 ML-DSA-65 (`kty: "AKP"`) + ECDSA P-384 (`ES384`, `kty: "EC"`) issuer public keys
 *   - `signedSamples` — Mixed signing across all clinical codec examples (inline ES384 for compact QR,
 *     ML-DSA-65 hash-listed for dense/hybrid cards, unsigned for patient-reported / placeholder link-only)
 *   - `.well-known/shc2-hashes/<4-hex>.json` — ML-DSA-65-signed 4-hex prefix hash buckets
 *   - `demo-shl/<slug>.jwe` — AES-256-GCM encrypted signed `application/shc2` linked records
 *     bound via `binds_sha256` directly to the canonical hybrid codec example cards
 *   - `cards` — 6-card featured trust-pattern spotlight built directly from `signedSamples`
 *     (plus the 1 non-QR `shc2:/b/` inline ML-DSA-65 link variant)
 *
 * Works identically over GitHub Pages HTTPS, localhost HTTP, and Tailscale Tailnet HTTP!
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  computeSaltedCardHash,
  DEFAULT_HASH_BUCKET_PREFIX_LEN,
  exportAkpJwk,
  exportEcJwk,
  jwkThumbprint,
  kidPrefix8,
  signCardInline,
  signHashBucket,
} from "../../src/auth.ts";
import { AUTH_ALG, packAuthHashCheck, packInnerBody, parse } from "../../src/card.ts";
import { FHIR_GENERIC_CODEC_ID, hex, sha256 } from "../../src/host.ts";
import { b64uEncode, encryptShlJwe } from "../../src/shl.ts";
import { bytesToDigits, digitsToBytes, qrVersionForBytes, toLinkText } from "../../src/transport.ts";
import { prepareBundle } from "../../codecs/fhir-generic/prepare.ts";
import { buildFullLongitudinalIpsBundle } from "./demo-ips-full-bundle.ts";
import { measureExtensions, type MeasuredExtensionCodec } from "./extensions.ts";
import { cachedEncodeCodec, measureFhirGenericSamples } from "../../tools/codec-catalog.ts";

export const DEMO_ISSUER = "lab.smarthealth.cards";
export const DEMO_ISSUER_URL = `https://${DEMO_ISSUER}`;

export type DemoCardKind = "hash-listed" | "linked" | "signed" | "hash-listed-link";

export type SampleAuthMode = "es384" | "hash-listed" | "unsigned";

export interface SignedSampleCard {
  authMode: SampleAuthMode;
  cardRaw: Uint8Array;
  digits: string;
  cardBytes: number;
  qrL: number | null;
  hashPrefix?: string;
}

/** Threshold (raw unsigned card bytes) separating inline ES384 QR signing from post-quantum hash-list signing. */
const COMPACT_ES384_MAX_BYTES = 700;

export interface DemoShlTarget {
  id: string;
  title: string;
  subtitle: string;
  url: string;
  key: string;
  flag: string;
  exp: number;
  label: string;
  /** Base64-encoded inner card body (`codec_ref || codec_input`) for live browser signing & card binding. */
  remoteInnerB64: string;
  /** Codec name that decodes `remoteInnerB64` (e.g. `fhir-generic`, `cgm-agp`, `pgx-cpic`, `ips-full`). */
  remoteCodecName: string;
}

export interface DemoCardItem {
  id: string;
  kind: DemoCardKind;
  modeBadge: string;
  title: string;
  subtitle: string;
  codecName: string;
  cardBytes: number;
  qrL: number | null;
  /** Compact base64url link fragment (`#shc2:/b/<base64url>`) for web hyperlinks to the Viewer. */
  viewerHash: string;
  /** Raw card digits (for QR rendering when qrL != null) or link body. */
  cardBody: string;
  isLinkForm: boolean;
  /** Canonical `${codecName}/${sampleName}` key in the unified catalog. */
  sampleKey?: string;
  /** Optional metadata for UI display */
  hashPrefix?: string;
  shlPath?: string;
}

export interface DemoIssuerBundle {
  issuer: string;
  kid: string;
  es384Kid: string;
  jwksJson: string;
  /** Relative path under site root -> UTF-8 JSON / JWE text */
  files: { path: string; content: string }[];
  /** Curated featured trust-pattern spotlight over the canonical example catalog. */
  cards: DemoCardItem[];
  /** Static encrypted linked-record targets hosted in web/dist/demo-shl/ for live use in /compose/. */
  shlTargets: DemoShlTarget[];
  /** Signed (or intentionally unsigned) showcase cards keyed by `${codecName}/${sampleName}`. */
  signedSamples: Record<string, SignedSampleCard>;
}

const utf8 = new TextEncoder();
const repo = join(import.meta.dir, "../..");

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
      if (!e) throw new Error(`missing hash-addressed codec ${n}`);
      return e;
    };

    // Load deterministic DEMO-ONLY FIPS 204 ML-DSA-65 + ECDSA P-384 (ES384) issuer keypairs
    // so viewer/build.ts, compose/build.ts, and site/build.ts always produce matching JWKS,
    // hash lists, and signed cards.
    const keyFile = JSON.parse(readFileSync(join(import.meta.dir, "demo-key.jwk.json"), "utf8"));
    const privateKey = await crypto.subtle.importKey("jwk", keyFile.privateJwk, { name: "ML-DSA-65" }, true, ["sign"]);
    const publicKey = await crypto.subtle.importKey("jwk", keyFile.publicJwk, { name: "ML-DSA-65" }, true, ["verify"]);
    const kp: CryptoKeyPair = { privateKey, publicKey };
    const pubJwk = await exportAkpJwk(kp.publicKey);
    const kid = await jwkThumbprint(pubJwk);
    pubJwk.kid = kid;
    const kp8 = await kidPrefix8(kid);

    const es384KeyFile = JSON.parse(readFileSync(join(import.meta.dir, "demo-key-es384.jwk.json"), "utf8"));
    const es384PrivateKey = await crypto.subtle.importKey(
      "jwk",
      es384KeyFile.privateJwk,
      { name: "ECDSA", namedCurve: "P-384" },
      true,
      ["sign"],
    );
    const es384PublicKey = await crypto.subtle.importKey(
      "jwk",
      es384KeyFile.publicJwk,
      { name: "ECDSA", namedCurve: "P-384" },
      true,
      ["verify"],
    );
    const es384PubJwk = await exportEcJwk(es384PublicKey);
    const es384Kid = await jwkThumbprint(es384PubJwk);
    es384PubJwk.kid = es384Kid;
    const es384Kp8 = await kidPrefix8(es384Kid);

    const jwksJson = JSON.stringify({ keys: [pubJwk, es384PubJwk] }, null, 2) + "\n";

    const files: { path: string; content: string }[] = [
      { path: ".well-known/jwks.json", content: jwksJson },
    ];
    const bucketEntries = new Map<string, string[]>();
    const cards: DemoCardItem[] = [];
    const shlTargets: DemoShlTarget[] = [];
    const signedSamples: Record<string, SignedSampleCard> = {};

    const registerHashListed = async (
      saltLabel: string,
      innerBody: Uint8Array,
    ): Promise<{ cardRaw: Uint8Array; digits: string; qrL: number | null; hashPrefix: string }> => {
      const salt = await detBytes(saltLabel, 16);
      const digest = await computeSaltedCardHash(salt, innerBody);
      const digestHex = hex(digest);
      const prefix = digestHex.slice(0, DEFAULT_HASH_BUCKET_PREFIX_LEN);
      const list = bucketEntries.get(prefix) ?? [];
      if (!list.includes(digestHex)) list.push(digestHex);
      bucketEntries.set(prefix, list);

      const cardRaw = packAuthHashCheck({ iss: DEMO_ISSUER, salt, inner: innerBody });
      return {
        cardRaw,
        digits: bytesToDigits(cardRaw),
        qrL: qrVersionForBytes(cardRaw.length, { ecLevel: "L" }),
        hashPrefix: prefix,
      };
    };

    const signShowcaseSample = async (opts: {
      codecName: string;
      sampleName: string;
      rawCardBytes: Uint8Array;
      hasShlink: boolean;
      shlinkOnly: boolean;
      shlinkUrl?: string;
    }): Promise<SignedSampleCard> => {
      const { codecName, sampleName, rawCardBytes, hasShlink, shlinkOnly, shlinkUrl } = opts;
      const key = `${codecName}/${sampleName}`;
      // `ips-full/hybrid-ips-with-shlink` intentionally stays unsigned on the offline QR so the
      // catalog showcases unsigned offline summary + bound ML-DSA-65 SHL (zero QR auth overhead).
      // Placeholder link-only pointers (not pointing at DEMO_ISSUER_URL) also stay unsigned.
      const keepUnsigned =
        key === "ips-full/hybrid-ips-with-shlink" ||
        (shlinkOnly && !(shlinkUrl && shlinkUrl.startsWith(`${DEMO_ISSUER_URL}/`)));
      if (keepUnsigned) {
        return {
          authMode: "unsigned",
          cardRaw: rawCardBytes,
          digits: bytesToDigits(rawCardBytes),
          cardBytes: rawCardBytes.length,
          qrL: qrVersionForBytes(rawCardBytes.length, { ecLevel: "L" }),
        };
      }
      const innerBody = packInnerBody(parse(rawCardBytes));
      if (rawCardBytes.length > COMPACT_ES384_MAX_BYTES || hasShlink) {
        const hl = await registerHashListed(`salt:sample:${key}`, innerBody);
        return {
          authMode: "hash-listed",
          cardRaw: hl.cardRaw,
          digits: hl.digits,
          cardBytes: hl.cardRaw.length,
          qrL: hl.qrL,
          hashPrefix: hl.hashPrefix,
        };
      }
      const signedCard = await signCardInline({
        card: innerBody,
        privateKey: es384PrivateKey,
        algId: AUTH_ALG.ES384,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: es384Kp8 },
      });
      return {
        authMode: "es384",
        cardRaw: signedCard,
        digits: bytesToDigits(signedCard),
        cardBytes: signedCard.length,
        qrL: qrVersionForBytes(signedCard.length, { ecLevel: "L" }),
      };
    };

    // -------------------------------------------------------------------------
    // 1. Sign all canonical clinical examples once (fhir-generic + 13 domain codecs)
    //    Mixed policy:
    //      - `ips-full/hybrid-ips-with-shlink` -> unsigned preview (trust anchored by bound SHL)
    //      - Dense (> 700 B raw) or hybrid/link (embedded shlink) -> ML-DSA-65 hash-listed (+41 B)
    //      - Compact clinical (<= 700 B raw, no shlink) -> inline ES384 offline QR (+133 B)
    // -------------------------------------------------------------------------
    const registry = JSON.parse(readFileSync(join(repo, "registry.json"), "utf8")).codecs as { id: number; name: string }[];
    const fhirGenericId = registry.find((c) => c.name === "fhir-generic")?.id ?? FHIR_GENERIC_CODEC_ID;
    const fhirGenericMeasured = await measureFhirGenericSamples(fhirGenericId);
    const rawInnerByKey = new Map<string, Uint8Array>();

    for (const s of fhirGenericMeasured.samples) {
      const key = `fhir-generic/${s.name}`;
      const rawCardBytes = digitsToBytes(s.digits);
      rawInnerByKey.set(key, packInnerBody(parse(rawCardBytes)));
      const decoded = JSON.parse(s.decodedText) as { shlink?: { url?: string } };
      signedSamples[key] = await signShowcaseSample({
        codecName: "fhir-generic",
        sampleName: s.name,
        rawCardBytes,
        hasShlink: s.hasShlink,
        shlinkOnly: !s.hasBundle && s.hasShlink,
        shlinkUrl: decoded.shlink?.url,
      });
    }
    for (const ext of extensions) {
      for (const s of ext.samples) {
        const key = `${ext.name}/${s.name}`;
        rawInnerByKey.set(key, packInnerBody(parse(s.cardRaw)));
        const parsed = JSON.parse(s.modelText) as { bundle?: unknown; shlink?: { url?: string } };
        const hasShlink = Boolean(parsed.shlink);
        const shlinkOnly = s.entries === 0 && hasShlink;
        signedSamples[key] = await signShowcaseSample({
          codecName: ext.name,
          sampleName: s.name,
          rawCardBytes: s.cardRaw,
          hasShlink,
          shlinkOnly,
          shlinkUrl: parsed.shlink?.url,
        });
      }
    }

    const innerOf = (key: string): Uint8Array => {
      const inner = rawInnerByKey.get(key);
      if (!inner) throw new Error(`missing canonical inner card ${key}`);
      return inner;
    };
    const signedOf = (key: string): SignedSampleCard => {
      const s = signedSamples[key];
      if (!s) throw new Error(`missing canonical signed sample ${key}`);
      return s;
    };

    const ipsFull = byName("ips-full");
    const cgmAgp = byName("cgm-agp");
    const pgxCpic = byName("pgx-cpic");
    const fhirGenericWasm = new Uint8Array(readFileSync(join(repo, "codecs/fhir-generic/fhir-generic.wasm")));
    const fhirGenericDigest = hex(await sha256(fhirGenericWasm));
    const fhirGenericMod = await WebAssembly.compile(fhirGenericWasm);

    // -------------------------------------------------------------------------
    // 2. Host all 9 encrypted ML-DSA-65-signed linked records (`demo-shl/*.jwe`),
    //    each cryptographically bound (`binds_sha256`) to its canonical codec sample!
    // -------------------------------------------------------------------------

    // 2a. Elena Martinez — Full Longitudinal EHR IPS (bound to `ips-full/hybrid-ips-with-shlink`)
    let elenaFullResources = 0;
    let elenaFullKb = 0;
    {
      const shlKey = await detBytes("shl-key:ips-polypharmacy", 32);
      const shlPath = "demo-shl/ips-polypharmacy-full.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const offlineIpsDecoded = JSON.parse(ipsFull.samples.find((s) => s.name === "us-polypharmacy-ips")!.bundleText);
      const offlineIpsBundle = offlineIpsDecoded.bundle ?? offlineIpsDecoded;
      const fullIpsBundle = buildFullLongitudinalIpsBundle(offlineIpsBundle);
      const fullIpsJson = JSON.stringify(fullIpsBundle);
      elenaFullResources = Array.isArray(fullIpsBundle.entry) ? fullIpsBundle.entry.length : 0;
      elenaFullKb = Math.round(utf8.encode(fullIpsJson).length / 1024);

      const encRemote = (
        await cachedEncodeCodec(fhirGenericDigest, fhirGenericMod, {
          bundle: prepareBundle(fullIpsBundle, { preserveIds: false }).bundle,
        })
      ).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerOf("ips-full/hybrid-ips-with-shlink"),
      });
      files.push({ path: shlPath, content: await encryptShlJwe(signedRemote, shlKey, "application/shc2") });
      shlTargets.push({
        id: "ips-polypharmacy-full",
        title: `Full Longitudinal EHR IPS — Elena Martinez (${elenaFullResources} resources, ${elenaFullKb} KB FHIR)`,
        subtitle: "Encrypted, ML-DSA-65 signed linked record — 3-year labs, Echo/ECG/CXR reports, full medication & vaccine history, blood group, and CarePlan.",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Full Longitudinal EHR IPS · 3-Year Labs, Echo/ECG Reports & Care Plan",
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
      });
    }

    // 2b. Mikko Virtanen — Full Verbatim 786 KB EU/UV IPS (bound to `ips-full/mikko-virtanen-eu-ips`)
    let mikkoResources = 0;
    let mikkoKb = 0;
    {
      const shlKey = await detBytes("shl-key:ips-mikko-eu-full", 32);
      const shlPath = "demo-shl/ips-mikko-eu-full.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const mikkoRawText = readFileSync(join(repo, "web/site/demo-ips-mikko-bundle.json"), "utf8");
      const mikkoRawBundle = JSON.parse(mikkoRawText);
      mikkoResources = Array.isArray(mikkoRawBundle.entry) ? mikkoRawBundle.entry.length : 0;
      mikkoKb = Math.round(utf8.encode(mikkoRawText).length / 1024);

      const encRemote = (await cachedEncodeCodec(fhirGenericDigest, fhirGenericMod, { bundle: mikkoRawBundle })).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerOf("ips-full/mikko-virtanen-eu-ips"),
      });
      files.push({ path: shlPath, content: await encryptShlJwe(signedRemote, shlKey, "application/shc2") });
      shlTargets.push({
        id: "ips-mikko-eu-full",
        title: `Full Verbatim EU/UV IPS — Mikko Virtanen (${mikkoResources} resources, ${mikkoKb} KB FHIR)`,
        subtitle: "Encrypted, ML-DSA-65 signed linked record — verbatim original EU Patient Summary with portrait photo, clinical narratives, all 11 notes, lab reference ranges, and coding translations.",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Complete EU Patient Summary (with photo, clinical notes & lab ranges)",
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
      });
    }

    // 2c. David Okafor — 14-Day FreeStyle Libre CGM (bound to `cgm-agp/clinic-3d-hybrid-shl`)
    {
      const shlKey = await detBytes("shl-key:cgm-14d-libre", 32);
      const shlPath = "demo-shl/cgm-14d-libre.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const libreSample = cgmAgp.samples.find((s) => s.name === "libre-14d")!;
      const remoteInner = packInnerBody(parse(libreSample.cardRaw));
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerOf("cgm-agp/clinic-3d-hybrid-shl"),
      });
      files.push({ path: shlPath, content: await encryptShlJwe(signedRemote, shlKey, "application/shc2") });
      shlTargets.push({
        id: "cgm-14d-libre",
        title: "Full 14-Day FreeStyle Libre CGM (2.32 MB, 4,019 readings)",
        subtitle: "Encrypted, ML-DSA-65 signed linked record (cgm-agp codec).",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Full 14-Day CGM Trace (4,019 readings)",
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "cgm-agp",
      });
    }

    // 2d. Elena Vance — 14-Gene PGx Full Report (bound to `pgx-cpic/high-risk-hybrid-shl`)
    {
      const shlKey = await detBytes("shl-key:pgx-full-report", 32);
      const shlPath = "demo-shl/pgx-full-report.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const pgxSample = pgxCpic.samples.find((s) => s.name === "high-risk-multi")!;
      const remoteInner = packInnerBody(parse(pgxSample.cardRaw));
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerOf("pgx-cpic/high-risk-hybrid-shl"),
      });
      files.push({ path: shlPath, content: await encryptShlJwe(signedRemote, shlKey, "application/shc2") });
      shlTargets.push({
        id: "pgx-full-report",
        title: "14-Gene High-Risk PGx Full Report (16 CPIC Alerts)",
        subtitle: "Encrypted, ML-DSA-65 signed linked record (pgx-cpic codec).",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Complete PGx Report & Drug-Gene Dosing Guidance",
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "pgx-cpic",
      });
    }

    // 2e. ED Trauma Transfer IPS (bound to `fhir-generic/shlink-only`)
    {
      const shlKey = await detBytes("shl-key:ed-trauma-ips", 32);
      const shlPath = "demo-shl/ips-ed-trauma.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const traumaSample = ipsFull.samples.find((s) => s.name === "ed-trauma-transfer")!;
      const remoteInner = packInnerBody(parse(traumaSample.cardRaw));
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerOf("fhir-generic/shlink-only"),
      });
      files.push({ path: shlPath, content: await encryptShlJwe(signedRemote, shlKey, "application/shc2") });
      shlTargets.push({
        id: "ips-ed-trauma",
        title: "ED Trauma Transfer IPS (21.3 KB FHIR)",
        subtitle: "Encrypted, ML-DSA-65 signed linked record (ips-full codec).",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Full ED Trauma Transfer Summary + Labs",
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "ips-full",
      });

      // Also host a dedicated encrypted JWE bound directly to `ips-full/shlink-only-compact`
      // so every built-in link-only example is live, fetchable, and cryptographically bound.
      const compactKey = await detBytes("shl-key:ips-compact-shl", 32);
      const compactSigned = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerOf("ips-full/shlink-only-compact"),
      });
      files.push({
        path: "demo-shl/ips-compact-shl.jwe",
        content: await encryptShlJwe(compactSigned, compactKey, "application/shc2"),
      });
    }

    // 2f. Sofia Rivera — Full CARIN C4DIC Digital Insurance Card (bound to `insurance-card/c4dic-hybrid-shl`)
    {
      const shlKey = await detBytes("shl-key:insurance-c4dic-full", 32);
      const shlPath = "demo-shl/insurance-c4dic-full.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const c4dicRawText = readFileSync(join(repo, "web/site/demo-c4dic-full-bundle.json"), "utf8");
      const c4dicRawBundle = JSON.parse(c4dicRawText);
      const c4dicResources = Array.isArray(c4dicRawBundle.entry) ? c4dicRawBundle.entry.length : 0;
      const c4dicKb = Math.round(utf8.encode(c4dicRawText).length / 1024);

      const encRemote = (await cachedEncodeCodec(fhirGenericDigest, fhirGenericMod, { bundle: c4dicRawBundle })).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerOf("insurance-card/c4dic-hybrid-shl"),
      });
      files.push({ path: shlPath, content: await encryptShlJwe(signedRemote, shlKey, "application/shc2") });
      shlTargets.push({
        id: "insurance-c4dic-full",
        title: `Full CARIN Digital Insurance Card — Sofia Rivera (${c4dicResources} resources, ${c4dicKb} KB FHIR)`,
        subtitle: "Encrypted, ML-DSA-65 signed linked record — verbatim CARIN C4DIC 1.1.0 card with issuer logo, PPO suitcase emblem, Code-128 barcode, color palette, 4-member family roster, and full SBC InsurancePlan.",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Full CARIN Digital Insurance Card (Logo, Family Roster, Barcode & SBC)",
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
      });
    }

    // 2g–2i. Real upstream HL7 IG hybrid linked records (mCODE STU4, PACIO ADI 2.0, Eyes on FHIR)
    const verbatimIgTargets = [
      {
        id: "oncology-mcode-jenny-m",
        keyLabel: "shl-key:oncology-mcode-jenny-m",
        shlPath: "demo-shl/oncology-mcode-jenny-m.jwe",
        bundleFile: "web/site/demo-mcode-jenny-m-bundle.json",
        previewKey: "oncology-mcode/mcode-jenny-m-hybrid-shl",
        titlePrefix: "Full HL7 mCODE STU4 Breast Cancer Chart — Jenny M",
        subtitle: "Encrypted, ML-DSA-65 signed linked record — verbatim official HL7 mCODE STU4 bundle with TNM staging, ER/PR/HER2 biomarkers, PALB2 variant, radiation procedures, labs, and family history.",
        label: "Full mCODE STU4 Breast Cancer Chart (40 resources, labs & radiation)",
      },
      {
        id: "adi-polst-pacio-pmo",
        keyLabel: "shl-key:adi-polst-pacio-pmo",
        shlPath: "demo-shl/adi-polst-pacio-pmo.jwe",
        bundleFile: "web/site/demo-pacio-adi-pmo-bundle.json",
        previewKey: "adi-polst/pacio-adi-pmo-hybrid-shl",
        titlePrefix: "Full PACIO ADI 2.0 Portable Medical Orders — Betsy Smith-Johnson",
        subtitle: "Encrypted, ML-DSA-65 signed linked record — verbatim PACIO ADI 2.0 PMO Composition, resuscitation ServiceRequest, Consent, Provenance, and wet-signed Binary PDF.",
        label: "Full PACIO ADI 2.0 Portable Medical Orders (15 resources + signed PDF)",
      },
      {
        id: "eye-exam-glaucoma-32",
        keyLabel: "shl-key:eye-exam-glaucoma-32",
        shlPath: "demo-shl/eye-exam-glaucoma-32.jwe",
        bundleFile: "web/site/demo-eyecare-glaucoma-bundle.json",
        previewKey: "eye-exam/eyecare-glaucoma-hybrid-shl",
        titlePrefix: "Full Eyes on FHIR Glaucoma Exam — Eve Bill",
        subtitle: "Encrypted, ML-DSA-65 signed linked record — verbatim HL7 Eyes on FHIR 32-resource glaucoma exam with Goldmann & iCare IOP, BCVA, refraction, 24-2 visual fields, and PDF Media reports.",
        label: "Full Eyes on FHIR Glaucoma Exam (32 resources + visual field PDFs)",
      },
    ] as const;

    for (const spec of verbatimIgTargets) {
      const shlKey = await detBytes(spec.keyLabel, 32);
      const shlUrl = `${DEMO_ISSUER_URL}/${spec.shlPath}`;
      const rawText = readFileSync(join(repo, spec.bundleFile), "utf8");
      const rawBundle = JSON.parse(rawText);
      const resources = Array.isArray(rawBundle.entry) ? rawBundle.entry.length : 0;
      const kb = Math.round(utf8.encode(rawText).length / 1024);

      const encRemote = (await cachedEncodeCodec(fhirGenericDigest, fhirGenericMod, { bundle: rawBundle })).bytes;
      const remoteInner = packInnerBody({ codec: { id: fhirGenericId }, input: encRemote });
      const signedRemote = await signCardInline({
        card: remoteInner,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
        previewInnerBody: innerOf(spec.previewKey),
      });
      files.push({ path: spec.shlPath, content: await encryptShlJwe(signedRemote, shlKey, "application/shc2") });
      shlTargets.push({
        id: spec.id,
        title: `${spec.titlePrefix} (${resources} resources, ${kb} KB FHIR)`,
        subtitle: spec.subtitle,
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: spec.label,
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
      });
    }

    // -------------------------------------------------------------------------
    // 3. Featured trust-pattern spotlight (`cards` / `DEMO_CARDS`): 6 cards,
    //    one per auth/link pattern, referencing the exact canonical `signedSamples`
    //    (plus the 1 non-QR `shc2:/b/` inline ML-DSA-65 link variant).
    // -------------------------------------------------------------------------
    const pushCanonicalSpotlight = (opts: {
      sampleKey: string;
      kind: DemoCardKind;
      modeBadge: string;
      title: string;
      subtitle: (s: SignedSampleCard) => string;
      shlPath?: string;
    }) => {
      const [codecName] = opts.sampleKey.split("/") as [string, string];
      const s = signedOf(opts.sampleKey);
      cards.push({
        id: opts.sampleKey,
        sampleKey: opts.sampleKey,
        kind: opts.kind,
        modeBadge: opts.modeBadge,
        title: opts.title,
        subtitle: opts.subtitle(s),
        codecName,
        cardBytes: s.cardBytes,
        qrL: s.qrL,
        viewerHash: toLinkText(s.cardRaw, "#"),
        cardBody: s.digits,
        isLinkForm: false,
        ...(s.hashPrefix ? { hashPrefix: s.hashPrefix } : {}),
        ...(opts.shlPath ? { shlPath: opts.shlPath } : {}),
      });
    };

    // 3a. Signed QR · ES384 (offline classical, not quantum-safe)
    pushCanonicalSpotlight({
      sampleKey: "ips-full/us-polypharmacy-ips",
      kind: "signed",
      modeBadge: "Signed QR · ES384",
      title: "US Polypharmacy IPS — Offline Signed QR",
      subtitle: () =>
        "Elena Martinez's patient summary with an inline ECDSA P-384 signature that verifies completely offline in one QR code. Uses classical cryptography (not quantum-safe).",
    });

    // 3b. Hash-listed QR · ML-DSA-65 (post-quantum, no SHL)
    pushCanonicalSpotlight({
      sampleKey: "ips-full/epatient-dave",
      kind: "hash-listed",
      modeBadge: "Hash-listed QR · ML-DSA-65",
      title: "ePatient Dave Real-World IPS",
      subtitle: () =>
        "37 conditions, 13 medications, and 54 FHIR entries checked against the issuer's post-quantum signed hash list. Supports instant revocation without needing a separate link server.",
    });

    // 3c. Unsigned offline summary + bound ML-DSA-65 SHL
    pushCanonicalSpotlight({
      sampleKey: "ips-full/hybrid-ips-with-shlink",
      kind: "linked",
      modeBadge: "Summary + bound linked record",
      title: "IPS Offline Summary → Full Longitudinal EHR",
      subtitle: () =>
        `Opens Elena Martinez's clinical summary offline with zero QR signature overhead. Its embedded link fetches the full ${elenaFullResources}-resource (${elenaFullKb} KB) longitudinal chart as an ML-DSA-65 signed record tied to this exact card.`,
      shlPath: "demo-shl/ips-polypharmacy-full.jwe",
    });

    // 3d. Hash-listed offline summary + bound ML-DSA-65 SHL (Mikko Virtanen)
    pushCanonicalSpotlight({
      sampleKey: "ips-full/mikko-virtanen-eu-ips",
      kind: "hash-listed-link",
      modeBadge: "Hash-listed summary + bound link",
      title: "EU Patient Summary (Mikko Virtanen) → Full 786 KB Original",
      subtitle: () =>
        `Carries all 10 conditions, 4 allergies, 7 medications, 5 devices, 5 consents (including 2 care restrictions), 20 immunizations, and 42 labs offline. Hash-listed on the card and tied to the verbatim ${mikkoResources}-resource (${mikkoKb} KB) original.`,
      shlPath: "demo-shl/ips-mikko-eu-full.jwe",
    });

    // 3e. Hash-listed link-only card (zero inline PHI)
    pushCanonicalSpotlight({
      sampleKey: "fhir-generic/shlink-only",
      kind: "hash-listed-link",
      modeBadge: "Hash-listed link-only QR",
      title: "Link-Only Card → ED Trauma Transfer IPS",
      subtitle: () =>
        "Carries no health data inside the QR code itself. The issuer's post-quantum hash list vouches for the link before any fetch, which then opens a signed, card-bound trauma transfer summary.",
      shlPath: "demo-shl/ips-ed-trauma.jwe",
    });

    // 3f. Signed link · inline ML-DSA-65 (`shc2:/b/`, exceeds QR capacity)
    {
      const innerBody = innerOf("ips-full/oncology-traveler");
      const signedBytes = await signCardInline({
        card: innerBody,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: kp8 },
        privateKey: kp.privateKey,
      });
      const linkText = toLinkText(signedBytes, "#");
      const linkBody = linkText.slice("#shc2:/".length);
      cards.push({
        id: "ips-full/oncology-traveler-mldsa",
        sampleKey: "ips-full/oncology-traveler",
        kind: "signed",
        modeBadge: "Signed link · ML-DSA-65",
        title: "Oncology Traveler IPS — Inline Post-Quantum Signature",
        subtitle: "Carries a full 3,309-byte ML-DSA-65 post-quantum signature directly in a shareable link (too large for a QR code). Verifies completely offline in your browser before the record is decoded.",
        codecName: "ips-full",
        cardBytes: signedBytes.length,
        qrL: null,
        viewerHash: linkText,
        cardBody: linkBody,
        isLinkForm: true,
      });
    }

    // Sign every 4-hex prefix hash bucket with ML-DSA-65 (`typ: "shc2-hash-bucket+jwt"`).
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
      es384Kid,
      jwksJson,
      files,
      cards,
      shlTargets,
      signedSamples,
    };
  })());
}
