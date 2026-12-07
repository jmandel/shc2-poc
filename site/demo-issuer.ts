/**
 * demo-issuer.ts — generates a complete, live, static-hostable Demo Issuer
 * showcasing all composable authentication & linked-record patterns:
 *   - `.well-known/jwks.json` — real FIPS 204 ML-DSA-65 (`kty: "AKP"`) + ECDSA P-384 (`ES384`, `kty: "EC"`) issuer public keys
 *   - `.well-known/shc2-hashes/<4-hex>.json` — hash-listed card ML-DSA-65-signed buckets
 *   - `demo-shl/<slug>.jwe` — AES-256-GCM encrypted signed `application/shc2` linked records
 *     bound via `binds_sha256` to offline cards
 *   - Signed card (`shc2:/b/<base64url>` link text) carrying an inline ML-DSA-65 signature
 *   - Signed offline QR card (`shc2:/<digits>`) carrying an inline classical transitional ES384 signature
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
} from "../src/auth.ts";
import { AUTH_ALG, packAuthHashCheck, packInnerBody, parse } from "../src/card.ts";
import { encodeCodec, hex, sha256 } from "../src/host.ts";
import { b64uEncode, encryptShlJwe } from "../src/shl.ts";
import { bytesToDigits, digitsToBytes, qrVersionForBytes, toLinkText } from "../src/transport.ts";
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";
import { buildFullLongitudinalIpsBundle } from "./demo-ips-full-bundle.ts";
import { measureExtensions, type MeasuredExtensionCodec } from "./extensions.ts";
import { measureFhirGenericSamples } from "../tools/codec-catalog.ts";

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
  cards: DemoCardItem[];
  /** Static encrypted linked-record targets hosted in site/dist/demo-shl/ for live use in /compose/. */
  shlTargets: DemoShlTarget[];
  /** Signed (or intentionally unsigned) showcase cards keyed by `${codecName}/${sampleName}`. */
  signedSamples: Record<string, SignedSampleCard>;
}

const utf8 = new TextEncoder();
const repo = join(import.meta.dir, "..");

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

    const addHashListedCard = async (opts: {
      id: string;
      saltLabel?: string;
      kind?: "hash-listed" | "hash-listed-link";
      modeBadge: string;
      title: string;
      subtitle: string | ((cardBytes: number, ver: number | null) => string);
      codecName: string;
      innerBody: Uint8Array;
      shlPath?: string;
    }) => {
      const hl = await registerHashListed(opts.saltLabel ?? `salt:${opts.id}`, opts.innerBody);
      const subtitle = typeof opts.subtitle === "function" ? opts.subtitle(hl.cardRaw.length, hl.qrL) : opts.subtitle;
      cards.push({
        id: opts.id,
        kind: opts.kind ?? "hash-listed",
        modeBadge: opts.modeBadge,
        title: opts.title,
        subtitle,
        codecName: opts.codecName,
        cardBytes: hl.cardRaw.length,
        qrL: hl.qrL,
        viewerHash: toLinkText(hl.cardRaw, "#"),
        cardBody: hl.digits,
        isLinkForm: false,
        hashPrefix: hl.hashPrefix,
        shlPath: opts.shlPath,
      });
    };

    const signShowcaseSample = async (opts: {
      codecName: string;
      sampleName: string;
      rawCardBytes: Uint8Array;
      hasShlink: boolean;
      shlinkOnly: boolean;
    }): Promise<SignedSampleCard> => {
      const { codecName, sampleName, rawCardBytes, hasShlink, shlinkOnly } = opts;
      if (shlinkOnly) {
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
        const hl = await registerHashListed(`salt:sample:${codecName}/${sampleName}`, innerBody);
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

    const ipsFull = byName("ips-full");
    const cgmAgp = byName("cgm-agp");
    const pgxCpic = byName("pgx-cpic");
    const eyeExam = byName("eye-exam");

    const ipsFullMod = await WebAssembly.compile(ipsFull.wasmRaw);
    const cgmAgpMod = await WebAssembly.compile(cgmAgp.wasmRaw);
    const pgxCpicMod = await WebAssembly.compile(pgxCpic.wasmRaw);
    const fhirGenericMod = await WebAssembly.compile(
      new Uint8Array(readFileSync(join(repo, "codecs/fhir-generic/fhir-generic.wasm"))),
    );

    // -------------------------------------------------------------------------
    // 1. Summary with bound linked record — Flagship Offline IPS → Full Longitudinal EHR Record
    // -------------------------------------------------------------------------
    {
      const shlKey = await detBytes("shl-key:ips-polypharmacy", 32);
      const shlPath = "demo-shl/ips-polypharmacy-full.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const baseModel = JSON.parse(readFileSync(join(repo, "codecs/ips-full/examples/us-polypharmacy-ips.json"), "utf8"));
      baseModel.shlink = {
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Full Longitudinal EHR IPS · 3-Year Labs, Echo/ECG Reports & Care Plan",
      };
      const encPayload = (await encodeCodec(ipsFullMod, baseModel)).bytes;
      const innerBody = packInnerBody({ codec: { sha256: ipsFull.sha256Bytes }, input: encPayload });
      const offlineIpsDecoded = JSON.parse(ipsFull.samples.find((s) => s.name === "us-polypharmacy-ips")!.bundleText);
      const offlineIpsBundle = offlineIpsDecoded.bundle ?? offlineIpsDecoded;
      const fullIpsBundle = buildFullLongitudinalIpsBundle(offlineIpsBundle);
      const fullIpsJson = JSON.stringify(fullIpsBundle);
      const fullIpsResources = Array.isArray(fullIpsBundle.entry) ? fullIpsBundle.entry.length : 0;
      const fullIpsKb = Math.round(utf8.encode(fullIpsJson).length / 1024);

      const encRemote = (
        await encodeCodec(fhirGenericMod, { bundle: prepareBundle(fullIpsBundle, { preserveIds: false }).bundle })
      ).bytes;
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
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed card (application/shc2, fhir-generic Zstd-19) · 3-year labs, Echo/ECG/CXR reports, full med & vaccine history, blood group & CarePlan",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: baseModel.shlink.label,
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
      });

      const cardBytes = new Uint8Array(innerBody.length + 2);
      cardBytes.set(innerBody, 0);
      cardBytes.set((await sha256(innerBody)).subarray(0, 2), innerBody.length);
      const digits = bytesToDigits(cardBytes);
      cards.push({
        id: "ips-hybrid-full",
        kind: "linked",
        modeBadge: "Summary with bound linked record",
        title: "IPS Offline Summary → Full Longitudinal EHR Record",
        subtitle: `Opens Elena Martinez's clinical IPS snapshot offline in ${cardBytes.length} B (6 diagnoses, 2 high-criticality allergies, 5 active meds, recent labs & vitals, advance directive); its embedded link fetches the full ${fullIpsResources}-resource (${fullIpsKb} KB) longitudinal EHR record as an ML-DSA-65 signed card bound to this card's exact bytes.`,
        codecName: "ips-full",
        cardBytes: cardBytes.length,
        qrL: qrVersionForBytes(cardBytes.length, { ecLevel: "L" }),
        viewerHash: toLinkText(cardBytes, "#"),
        cardBody: digits,
        isLinkForm: false,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 1b. Summary with bound linked record — Real-world EU/UV IPS Stress Test (Mikko Virtanen, Bundle/4)
    //     Offline Option-B summary (all 115 closed entries, 0 clinical entries dropped, all 5 Consents
    //     incl. deny provisions) → 100% verbatim 786 KB (987 KB pretty) original Bundle/4 w/ JPEG photo & notes
    // -------------------------------------------------------------------------
    {
      const shlKey = await detBytes("shl-key:ips-mikko-eu-full", 32);
      const shlPath = "demo-shl/ips-mikko-eu-full.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const mikkoRawText = readFileSync(join(repo, "site/demo-ips-mikko-bundle.json"), "utf8");
      const mikkoRawBundle = JSON.parse(mikkoRawText);
      const mikkoResources = Array.isArray(mikkoRawBundle.entry) ? mikkoRawBundle.entry.length : 0;
      const mikkoKb = Math.round(utf8.encode(mikkoRawText).length / 1024);

      const mikkoLabel = "Full Verbatim EU/UV IPS · Portrait Photo, All 11 Notes, 8x Translations & Ref Ranges";
      const baseModel = JSON.parse(readFileSync(join(repo, "codecs/ips-full/examples/mikko-virtanen-eu-ips.json"), "utf8"));
      baseModel.shlink = {
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: mikkoLabel,
      };
      const encPayload = (await encodeCodec(ipsFullMod, baseModel)).bytes;
      const innerBody = packInnerBody({ codec: { sha256: ipsFull.sha256Bytes }, input: encPayload });

      // Remote linked record: 100% verbatim original Bundle/4 via fhir-generic (Zstd-19)
      const encRemote = (await encodeCodec(fhirGenericMod, { bundle: mikkoRawBundle })).bytes;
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
        id: "ips-mikko-eu-full",
        title: `Full Verbatim EU/UV IPS — Mikko Virtanen (${mikkoResources} resources, ${mikkoKb} KB FHIR)`,
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed card (application/shc2, fhir-generic Zstd-19) · 100% verbatim original Bundle/4 including 195 KB portrait photo, 309 KB narratives, all 11 clinical notes, numeric lab reference ranges & all coding translations",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: mikkoLabel,
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "fhir-generic",
      });

      await addHashListedCard({
        id: "ips-mikko-eu-hybrid",
        saltLabel: "salt:sample:ips-full/mikko-virtanen-eu-ips",
        kind: "hash-listed-link",
        modeBadge: "Hash-listed summary + bound link",
        title: "EU/UV IPS Stress Test (Mikko Virtanen) → Full 786 KB Original",
        subtitle: (bytes, ver) =>
          `Zero clinical entries dropped: all 10 conditions, 4 allergies, 3 active meds + 4 orders, 5 diabetes devices, 5 consents (including 2 deny provisions), 4 BPs, 20 immunizations, and 42 labs fit offline in ${bytes} B${ver != null ? ` (Version ${ver}-L)` : ""} — ML-DSA-65 hash-listed on the offline card and cryptographically bound to the 100% verbatim ${mikkoResources}-resource (${mikkoKb} KB) original with portrait photo, all 11 clinical notes, reference ranges, and narratives.`,
        codecName: "ips-full",
        innerBody,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 2. Summary with bound linked record — 3-day CGM Summary → 14-day Libre Trace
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
        label: "Full 14-Day CGM Trace (4,019 readings)",
      };
      const encPayload = (await encodeCodec(cgmAgpMod, baseModel)).bytes;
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
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed card (application/shc2, cgm-agp codec)",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: baseModel.shlink.label,
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "cgm-agp",
      });

      const cardBytes = new Uint8Array(innerBody.length + 2);
      cardBytes.set(innerBody, 0);
      cardBytes.set((await sha256(innerBody)).subarray(0, 2), innerBody.length);
      const digits = bytesToDigits(cardBytes);
      cards.push({
        id: "cgm-hybrid-14d",
        kind: "linked",
        modeBadge: "Summary with bound linked record",
        title: "CGM 3-Day Offline Summary → 14-Day Libre Trace (2.32 MB)",
        subtitle: "Opens 864 readings immediately offline; its embedded link decrypts an AES-256-GCM signed application/shc2 4,019-reading trace and checks the ML-DSA-65 signature and card binding.",
        codecName: "cgm-agp",
        cardBytes: cardBytes.length,
        qrL: qrVersionForBytes(cardBytes.length, { ecLevel: "L" }),
        viewerHash: toLinkText(cardBytes, "#"),
        cardBody: digits,
        isLinkForm: false,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 3. Summary with bound linked record — 14-Gene PGx Panel → Signed Lab Report
    // -------------------------------------------------------------------------
    {
      const shlKey = await detBytes("shl-key:pgx-full-report", 32);
      const shlPath = "demo-shl/pgx-full-report.jwe";
      const shlUrl = `${DEMO_ISSUER_URL}/${shlPath}`;
      const baseModel = JSON.parse(readFileSync(join(repo, "codecs/pgx-cpic/examples/high-risk-hybrid-shl.json"), "utf8"));
      baseModel.shlink = {
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: "Complete PGx Report & Drug-Gene Dosing Guidance",
      };
      const encPayload = (await encodeCodec(pgxCpicMod, baseModel)).bytes;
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
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed card (application/shc2, pgx-cpic codec)",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: baseModel.shlink.label,
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "pgx-cpic",
      });

      const cardBytes = new Uint8Array(innerBody.length + 2);
      cardBytes.set(innerBody, 0);
      cardBytes.set((await sha256(innerBody)).subarray(0, 2), innerBody.length);
      const digits = bytesToDigits(cardBytes);
      const pgxQrL = qrVersionForBytes(cardBytes.length, { ecLevel: "L" });
      cards.push({
        id: "pgx-hybrid-report",
        kind: "linked",
        modeBadge: "Summary with bound linked record",
        title: "14-Gene High-Risk PGx Panel → ML-DSA-65 Lab Provenance",
        subtitle: `Offline CPIC alerts in ${cardBytes.length} B${pgxQrL != null ? ` (Version ${pgxQrL}-L)` : ""} with an embedded link to a signed application/shc2 report bound to this card's exact bytes.`,
        codecName: "pgx-cpic",
        cardBytes: cardBytes.length,
        qrL: pgxQrL,
        viewerHash: toLinkText(cardBytes, "#"),
        cardBody: digits,
        isLinkForm: false,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 4. Hash-listed link-only card — Authenticated link via fhir-generic
    //    Health Link itself is hash-listed by the issuer BEFORE any HTTP fetch!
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
        label: "Full ED Trauma Transfer Summary + Labs",
      };
      const encPayload = (await encodeCodec(fhirGenericMod, { shlink: shlObj })).bytes;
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
        subtitle: "AES-256-GCM encrypted ML-DSA-65 signed card (application/shc2, ips-full codec)",
        url: shlUrl,
        key: b64uEncode(shlKey),
        flag: "U",
        exp: 1924905600,
        label: shlObj.label,
        remoteInnerB64: Buffer.from(remoteInner).toString("base64"),
        remoteCodecName: "ips-full",
      });

      await addHashListedCard({
        id: "authenticated-shlink-only",
        kind: "hash-listed-link",
        modeBadge: "Hash-listed link-only card",
        title: "Hash-Listed Link-Only Card → ED Trauma Transfer IPS",
        subtitle: "Zero inline PHI, decoded by fhir-generic. The issuer's ML-DSA-65-signed hash list vouches for the link URL and key before any fetch; the link delivers a signed application/shc2 card bound to this card.",
        codecName: "fhir-generic",
        innerBody,
        shlPath,
      });
    }

    // -------------------------------------------------------------------------
    // 5. Hash-listed cards — ML-DSA-65-signed hash lists (IPS Full & Eye Exam Rx)
    // -------------------------------------------------------------------------
    {
      const polySample = ipsFull.samples.find((s) => s.name === "us-polypharmacy-ips")!;
      const polyParsed = parse(polySample.cardRaw);
      const innerBody = packInnerBody(polyParsed);
      await addHashListedCard({
        id: "ips-mode-e-hash-bucket",
        kind: "hash-listed",
        modeBadge: "Hash-listed card",
        title: "US Polypharmacy IPS (732k Termpack + Hash List)",
        subtitle: "Offline IPS card listed in the issuer's ML-DSA-65-signed 4-hex prefix hash list (.well-known/shc2-hashes/) with no link server.",
        codecName: "ips-full",
        innerBody,
      });
    }
    {
      const vSample = eyeExam.samples.find((s) => s.name === "glasses-and-contacts-rx")!;
      const vParsed = parse(vSample.cardRaw);
      const innerBody = packInnerBody(vParsed);
      await addHashListedCard({
        id: "vision-mode-e-hash-bucket",
        kind: "hash-listed",
        modeBadge: "Hash-listed card",
        title: "Progressive Prism & Toric Contacts Rx (Hash-Listed)",
        subtitle: (bytes, ver) =>
          `${bytes} B QR${ver != null ? ` (Version ${ver}-L)` : ""} — clinician optical prescription (eye-exam) listed in an ML-DSA-65-signed static hash bucket with built-in revocation.`,
        codecName: "eye-exam",
        innerBody,
      });
    }

    // -------------------------------------------------------------------------
    // 6. Signed card (link text) — Inline ML-DSA-65 signature (`shc2:/b/`)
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
        kind: "signed",
        modeBadge: "Signed card (link text)",
        title: "Oncology Traveler IPS — Offline Inline ML-DSA-65 Signature",
        subtitle: "3,309 B FIPS 204 ML-DSA-65 signature carried directly inside shc2:/b/ link text. Checked offline via WebCrypto or the 14 KB ml-dsa-65.wasm verifier before codec decode.",
        codecName: "ips-full",
        cardBytes: signedBytes.length,
        qrL: null,
        viewerHash: linkText,
        cardBody: linkBody,
        isLinkForm: true,
      });
    }

    // -------------------------------------------------------------------------
    // 7. Signed offline QR card — Inline ES384 (ECDSA P-384, classical transitional)
    // -------------------------------------------------------------------------
    {
      const childhoodParsed = JSON.parse(
        readFileSync(join(repo, "codecs/fhir-generic/examples/childhood-immunizations-2020.json"), "utf8"),
      );
      const childhoodBundle = childhoodParsed.bundle ?? childhoodParsed;
      const input = (
        await encodeCodec(fhirGenericMod, { bundle: prepareBundle(childhoodBundle, { preserveIds: false }).bundle })
      ).bytes;
      const innerBody = packInnerBody({ codec: { id: 1 }, input });
      const signedCard = await signCardInline({
        card: innerBody,
        privateKey: es384PrivateKey,
        algId: AUTH_ALG.ES384,
        keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: es384Kp8 },
      });
      const digits = bytesToDigits(signedCard);
      const ver = qrVersionForBytes(signedCard.length, { ecLevel: "L" });
      cards.push({
        id: "childhood-vaccines-es384",
        kind: "signed",
        modeBadge: "Signed QR · ES384 (transitional)",
        title: "Childhood Vaccine Record — Signed Offline QR (ES384)",
        subtitle: `42 pediatric vaccine doses (born 2020) in ${signedCard.length} B${ver != null ? ` (Version ${ver}-L)` : ""} with an inline 96 B ECDSA P-384 / SHA-384 signature (alg_id = 4). Verifies offline in one QR code today; classical transitional (not quantum-resistant).`,
        codecName: "fhir-generic",
        cardBytes: signedCard.length,
        qrL: ver,
        viewerHash: toLinkText(signedCard, "#"),
        cardBody: digits,
        isLinkForm: false,
      });
    }

    // -------------------------------------------------------------------------
    // 8. Sign clinical showcase examples across fhir-generic & all 13 clinical domain codecs
    //    Mixed policy:
    //      - Link-only pointers (shlinkOnly) stay unsigned (0 B)
    //      - Dense (> 700 B raw) or hybrid (embedded shlink) -> ML-DSA-65 hash-listed (+41 B)
    //      - Compact clinical (<= 700 B raw, no shlink) -> inline ES384 offline QR (+134 B)
    //    (cycle-log patient-reported diaries remain intentionally unsigned.)
    // -------------------------------------------------------------------------
    {
      const fhirGenericMeasured = await measureFhirGenericSamples(1);
      for (const s of fhirGenericMeasured.samples) {
        signedSamples[`fhir-generic/${s.name}`] = await signShowcaseSample({
          codecName: "fhir-generic",
          sampleName: s.name,
          rawCardBytes: digitsToBytes(s.digits),
          hasShlink: s.hasShlink,
          shlinkOnly: !s.hasBundle && s.hasShlink,
        });
      }
      for (const ext of extensions) {
        for (const s of ext.samples) {
          const parsed = JSON.parse(s.modelText) as { bundle?: unknown; shlink?: unknown };
          const hasShlink = Boolean(parsed.shlink);
          const shlinkOnly = s.entries === 0 && hasShlink;
          signedSamples[`${ext.name}/${s.name}`] = await signShowcaseSample({
            codecName: ext.name,
            sampleName: s.name,
            rawCardBytes: s.cardRaw,
            hasShlink,
            shlinkOnly,
          });
        }
      }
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
