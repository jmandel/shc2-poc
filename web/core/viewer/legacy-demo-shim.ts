/**
 * legacy-demo-shim.ts — Exact compatibility shim for published v0 demo QRs from `main` (17d9bab).
 *
 * Zero legacy WASM binaries are shipped. Instead, after normal transport decoding and real outer
 * envelope authentication checks (`parseEnvelopeChecked` + ES384 / ML-DSA-65 / hash-list verification),
 * any non-`raw`, non-`shc2-merkle` inner card body is hashed with SHA-256:
 *
 *  1. Exact match in `LEGACY_DEMO_CARD_MAP` -> resolves the equivalent Merkle v1 card from
 *     `viewer-data.json` so the viewer decodes it through the real `shc2-merkle-decode.wasm`
 *     and shows an honest compatibility banner.
 *  2. Miss, but codec reference matches `RETIRED_LEGACY_CODECS` -> surfaces a crisp, actionable
 *     error naming the retired v0 WASM codec and pointing to Card Composer.
 */
import {
  CHECK_BYTES,
  isMerkleCard,
  packInnerBody,
  parseEnvelope,
  type Card,
  type CodecRef,
} from "../../../src/card.ts";
import { hex } from "../../../src/host.ts";
import { sha256Sync } from "../../../src/sha256.ts";
import { cardBytesFromText, digitsToBytes, SCHEME } from "../../../src/transport.ts";
import { CARDS, DEMO_CARDS, EXTENSIONS, GENERIC_CARDS } from "./data.ts";

export type LegacyDemoTargetKind = "sample" | "generic" | "extension" | "demo";

export interface LegacyDemoCardEntry {
  legacyCodec: string;
  legacyBytes: number;
  domain: string;
  sampleName: string;
  targetKind: LegacyDemoTargetKind;
  targetId: string;
}

export interface RetiredLegacyCodecInfo {
  name: string;
  title: string;
  legacyId?: number;
  sha256: string;
}

type LegacyDemoRow = readonly [
  sha256Hex: string,
  targetKind: LegacyDemoTargetKind,
  legacyCodec: string,
  sampleName: string,
  legacyBytes: number,
];

/**
 * Compact table of every published legacy v0 demo card from `main` (17d9bab).
 * Keyed by lowercase 64-char hex `SHA-256(envelope.inner.rawBody)` so unsigned, ES384-signed,
 * ML-DSA-65-signed, and hash-listed envelopes wrapping the same inner card all match identically.
 */
const LEGACY_DEMO_ROWS: readonly LegacyDemoRow[] = [
  ["a8fd7e9c41852be695d45da97b9a0017da88d79b936f4d8be1a85fe8eb244d97", "sample", "cycle-log", "power-tracker", 1301],
  ["cc58892dc1f5c570f5088e4900cfe73fb44d3b05b9965110d039f28f2edb58de", "sample", "cycle-log", "copper-iud", 354],
  ["ab9b65e933fd8f98d89ffd1bd7b8f416335615a3b747be930ceb17b062d4ff7a", "sample", "cycle-log", "pcos", 354],
  ["39b69da34b132340eb4d35548b1859b0dce099bf91593879d3ad8aa342388595", "sample", "cycle-log", "minimal", 67],
  ["7f3e7024bcb685c49403bfe1aa1965e001be525d46ae87aae5cc793ec3449ffa", "sample", "cycle-log", "perimenopause", 755],
  ["dd4f7cb85552ce8c2add96637d7e9457df72928579f6ea910fc2d26e85a06cb4", "sample", "cycle-log", "combined-pill", 293],
  ["d819f95f0d14bfb42c035a55a611370b38a49b352ecdeba0bf10b99628a1a69b", "sample", "cycle-log", "near-empty", 50],
  ["413c236c87dd94ad08d6098cbe522fbed38af894706764abf9d23f00ff022ceb", "sample", "cycle-log", "own-vocabulary", 1740],
  ["d0ef9e82a477e4b79babb96dbd5ec512631ddfa976427fa3af1553cec106b574", "sample", "cycle-log", "wellness-diary", 1983],
  ["f0a69f17223113774810b424d8315003a33c6e1e355ffd8cb30fb1d65a2859c6", "sample", "cycle-log", "calendar-only", 86],
  ["3432e8a5c81cba5ceec21c43226317a81319a0cb1b0360dc792611d0d17fff1f", "sample", "cycle-log", "smart-cup-hmb", 376],
  ["8cbb477b662e87a9e133804a3853860f70285683fc36b81d7667758b28f0b52d", "sample", "cycle-log", "wearable", 734],
  ["fd36c84282b996005ae30dacee8cf446d1de6d27a38a58718bb72a2413e9433e", "sample", "cycle-log", "post-ablation", 506],
  ["6e6de115646433a52734d586720f55d87b9eb8c92065327db263f36bf6dc0b1a", "sample", "cycle-log", "vitals-follow-up", 844],
  ["752ae27586a1352b92c1783fc45602c9d0dc7d6a480d2dcd9c6b305a631d87f7", "sample", "cycle-log", "timestamped", 2005],
  ["e4c7674ae7c6360630db9fe8cfe4d0cabe40b740d89bac091e347a0289702c8b", "sample", "cycle-log", "bp-twice-daily", 1936],
  ["9fadd97aa57d051760c0e4fe98a0e75e5064e42b485553399465a8c0c10ae780", "sample", "cycle-log", "med-doses", 1314],
  ["0422201a65f5630dccd6446e813db2f422814fdbec6cbaa0eaba2780d8da882f", "sample", "cycle-log", "bbt-exclusions-and-fever", 654],
  ["02673bd1055ea70e7514c036bfced474f32b0de631da2d9898bc6fbe8194f518", "sample", "cycle-log", "text-tags", 1458],
  ["a138c7e5d043f21b3d9ec089701a5622f862faa4308afdb8e1783ebe026e14e5", "sample", "cycle-log", "offline-displays", 756],
  ["748c4e8efb5dcfdbe33b7b473e8aeca666339d66c39902ff3643c00b631f48f5", "generic", "fhir-generic", "childhood-immunizations-2020", 571],
  ["fa071701117428f31bb5b8754e786d8b81d522480517eb98f3bff84dfce9ad16", "generic", "fhir-generic", "immunization-4doses", 237],
  ["362a23bdeb321d78b7bc9d0e5eb23562a997967d125269202fc538803ef0d8f8", "generic", "fhir-generic", "lab-bmp-cbc", 286],
  ["1205fc4394558d5373ef14d6a54206e68252aeec32662202cd1edc9b90fa0948", "generic", "fhir-generic", "r5-medication-summary", 262],
  ["bc8b3517ea85e833484611728a3046e9041a613c8fd066d2d635bf75fb01780d", "generic", "fhir-generic", "ips-with-urls", 393],
  ["8d73829588bac6fab3b8f2e476620389e6a754fb024ebba3f6f4236aa67f3a88", "generic", "fhir-generic", "shlink-only", 133],
  ["cea6205154f86d2e9d3f3507f2a81bd8fdded11126bc3bbfa87cf47d4f042da2", "extension", "ecg-strip", "nsr", 1835],
  ["a1808b3c7deb94e6ee4ca9825beaaa4ca81d06767feb0500f12509702de15274", "extension", "ecg-strip", "afib", 1789],
  ["373b748b81c4d352f87357de38bb7d9e70596911433f5190b5d79d5ba738dac5", "extension", "ecg-strip", "bigeminy", 1990],
  ["13b4f12f99ea2641494092f3937d7be29e408b680d1b8eb230695ea7e86e2505", "extension", "ecg-strip", "lbbb", 2019],
  ["ef9bfa527b1ffa39073733623ee60d9291b1d2780ec9d3ec41eacbaf45ce3c53", "extension", "ecg-strip", "paced", 2093],
  ["0aa37076f3b72cc1a3662e955a24d1f4344e19d909ffd7493dbd36d6b7e121c7", "extension", "ecg-strip", "vtach", 1944],
  ["6169cf3962630f1e207fe201a560ac235fc351a96daa6ca79afcc6d8f6355448", "extension", "ecg-strip", "av-block", 1772],
  ["4303d988da4ec337ec7028fbd54d40fa234f733fb2cc320504e466ab5134b83d", "extension", "ecg-strip", "stemi", 1356],
  ["e44dc2bf6b42dc3f7101a83e9a68aa27c3000406bf250cfd1e7892086be74a19", "extension", "ecg-strip", "wearable-6lead-limb", 1104],
  ["9e8d38949cbc84170a1c2adf87f1e8b31e2b4393b9bc2c9771f8a598c8f587ad", "extension", "cgm-agp", "libre-14d", 1947],
  ["f0bbc77891a58da9fc2ce2fa9fa24e56825eec8145da92e0c5694e2385548c49", "extension", "cgm-agp", "libre-7d-exact", 1652],
  ["c18bfbb9342b13bbdde5e86cbc69abe08b3535793730836f4f6e919eec583a7c", "extension", "cgm-agp", "t1d-variable-14d", 1449],
  ["cb31f897b461d1dd64078f65ebd021b71cef948d028313cc5f28e6027206ea39", "extension", "cgm-agp", "clinic-3d-compact", 584],
  ["f69873072ed6878a5b8d6c9ddc1d64452f05173687ba0c1e57919f90d165562f", "extension", "cgm-agp", "clinic-3d-hybrid-shl", 713],
  ["c12827441be16cc262a1929427116d73779ff32bcf61b3012213ab64edab9d8b", "extension", "ips-full", "us-polypharmacy-ips", 680],
  ["4636d74fd26f4cb0df0c38b3b2db8082386a40eb25c85e206624d6cb35139f21", "extension", "ips-full", "epatient-dave", 863],
  ["e6c626678337d9a1b57dfac3552ebd19cd91e5398b0b44d3b57f518b352422a5", "extension", "ips-full", "mikko-virtanen-eu-ips", 1455],
  ["f3771b5132da15b438adb946bf4388b168f02d6bc494765d2fb1953c1a18786b", "extension", "ips-full", "ed-trauma-transfer", 555],
  ["32a1cd3fd163f0416a5a3b92eb7428405caceaaa552b02e0b7d210ec7d086af8", "extension", "ips-full", "oncology-traveler", 467],
  ["c3735b3cc6453f17497999587a1d7c9671ce5b1d8e47924c4aae6c070f6870af", "extension", "ips-full", "hybrid-ips-with-shlink", 849],
  ["a7006d368b7e181c1c7d4dcb11be616b0ec110854864428314d7f13484d09177", "extension", "ips-full", "shlink-only-compact", 170],
  ["e48c70edfed937d54c2557d132e816854ac52ec963c113351056f3c3e73839e6", "extension", "dental-chart", "stage3-periodontitis", 441],
  ["da48a4d4577bd862add2e8c7c6d7aa2bca60cffdae54736a1f300af9c29f5809", "extension", "dental-chart", "restorative-implants", 324],
  ["17045403718585ff0d9c4131725577257e6cffd0b871ee1fc99708d32bd4702e", "extension", "dental-chart", "caries-recall", 304],
  ["ddea749195851705c98d7a3d5645edda7e18c0329ee7dd8170bc3ec8e37c9744", "extension", "dental-chart", "healthy-adult", 234],
  ["2373ac384374e7817941bbba9ceda1bae6bc534ae3e20b4e666c4689371c70ef", "extension", "pgx-cpic", "high-risk-multi", 117],
  ["4b979d2e1eb39cb6bd501b02ea6ecf81e219242821fe79b70d0ddee4b635cf06", "extension", "pgx-cpic", "cardio-warfarin", 118],
  ["902073775c56d6a50ef5e3d19330983bbc810aa632fadf544e84bbe625dffc4c", "extension", "pgx-cpic", "oncology-immuno", 119],
  ["69d76c93fc0d9d1675225d533659349283f622823bc10816b9ac5998f45a341d", "extension", "pgx-cpic", "all-normal-14", 135],
  ["9069bc00bf549317f3d7abad7f28f878257d3680f62e23270fb8bde836ad9961", "extension", "pgx-cpic", "high-risk-hybrid-shl", 270],
  ["de8df508f75963de2fe2044d7157307d7e242779bddbe918a98f6fa5a5cff02f", "extension", "bp-smbp", "stage2-90d", 853],
  ["59246686b11c142eec8c4fc4ee8a398d9f417b3bab55b77f4af0021ac5838a2d", "extension", "bp-smbp", "controlled-30d", 465],
  ["18ae0cc87771fda7f0b369ee8f0d32f6949c893ff0bf63843efeda096dba9427", "extension", "bp-smbp", "pregnancy-preeclampsia-watch", 437],
  ["5a9b38b1ff00e12ce28fa4eb199a0cdffed038fc0e879f7c6989569aea9c7d14", "extension", "bp-smbp", "minimal-7d", 198],
  ["55c14fd52544a0b332438fac0a558e691fe1e5b985a9a186060db0db5bbccac6", "extension", "cied-implant", "crt-d-heart-failure", 520],
  ["83f4ae5a2bc74784d2d29629897033d99d25d9d5630333d4ce3257ed86ff0ad4", "extension", "cied-implant", "dual-chamber-pacemaker", 408],
  ["7a90150660f6f99114669e5ff470c7d11a81aef4947f2a2cbeab74f0aebe03db", "extension", "cied-implant", "icd-abandoned-lead-mri-unsafe", 426],
  ["ac17e2f4a0a86ed20d2d672a4d96d0d66bc91d166ffcbb2a62bd59b3d4cd1b52", "extension", "cied-implant", "leadless-micra", 182],
  ["a35652748d2d4672fec2e19f66c89afa9fe3685f11f155b8775415b82c14f6b0", "extension", "adi-polst", "pacio-adi-pmo-hybrid-shl", 466],
  ["e885e9dd6c38fa9543189f193b5abc28b6676899997fa9ff108fbdfa16b58268", "extension", "adi-polst", "dnr-comfort-polst", 599],
  ["51534e721a287f34bf78a23ebd64330f31fe629ef797b4beaf891edac53fc912", "extension", "adi-polst", "selective-treatment-polst", 435],
  ["d76ede5a5719b8ae8d83e29b190b1c02f44db8893ab7d97432931496d9478211", "extension", "adi-polst", "full-code-advance-directive", 500],
  ["308cb99befc4f708b29c6f8bb7232b815eeed02c2a2f106b631f774265b0f2fc", "extension", "adi-polst", "minimal-proxy-only", 186],
  ["87ea6bb6cff48359afce65ebd80752245462e5f09b15ba1b42047b5f2190ad68", "extension", "insurance-card", "c4dic-hybrid-shl", 743],
  ["26b3d0dc4ad92b95b5204bcf87220925688b7261c98da04348bcb87563fcd275", "extension", "insurance-card", "family-ppo-full", 589],
  ["cbb103ed936d96503a2b63e572f5bb9c018e48db6171bee4388e85cb985739d0", "extension", "insurance-card", "hdhp-hsa-individual", 361],
  ["ba5201c003f71c8bae468f1492498a417513e60f88defb5fde73ed9b861923a0", "extension", "insurance-card", "medicare-advantage-hmo", 386],
  ["eb2f46e80f1fd104acc03e5f52c15ecf9810beb3c71603c123e05f409a12e933", "extension", "insurance-card", "minimal-pharmacy-card", 157],
  ["74fcf3167cea940026f92852e4c117b9076193886a888d1a6cb5608314d8bb38", "extension", "eye-exam", "eyecare-glaucoma-hybrid-shl", 332],
  ["634cc1adc1a199344aac098c75b3a8712a28755dcd0d4c9c5b606f657923064b", "extension", "eye-exam", "poag-glaucoma-3yr", 633],
  ["5be5728df674e5af9e6e079cf773c2f7e50efe1b6d635440a0bcccd8123a7ebc", "extension", "eye-exam", "normal-tension-glaucoma", 507],
  ["3cffb2625030523a7aadc85573b1794414352135b89366f40048d367751e486d", "extension", "eye-exam", "post-cataract-va-recovery", 426],
  ["5836f34ee0e250c0ed42115df7717b87c82946b69249f1e6bb42723743467646", "extension", "eye-exam", "glasses-and-contacts-rx", 304],
  ["b89027c9c47da4893acd428470c4554e5f0aaaa980ea48c84fde53536d1b692c", "extension", "eye-exam", "minimal-screening", 99],
  ["e892445efe142435d8a35d82ce320255b45aac40a1f4ad7c5fcb5f43883d956c", "extension", "oncology-mcode", "mcode-jenny-m-hybrid-shl", 795],
  ["e2436ef8309604a5dd16686ae45782b309fdb960d262f2e56bb46cfc7cdd3141", "extension", "oncology-mcode", "nsclc-egfr-targeted", 526],
  ["39a51780c3cdfc2d160c0f86ac7c56a886ab71944b74c223201eafd43dea369c", "extension", "oncology-mcode", "breast-cancer-survivorship", 571],
  ["ad59f231934f8d201d77ea007610253014bb40f3430c5b402e951bed0f912691", "extension", "oncology-mcode", "colorectal-msi-h-immunotherapy", 491],
  ["c0d5615cfa97f53fb55b67bfda74b6260c19ea1cb73d1b649bc82b1989c0a2aa", "extension", "oncology-mcode", "minimal-early-prostate", 190],
  ["ff28129bf4e1e96e3042f6d0252146d09afc5a73b949b1ae8afc1745432adfec", "extension", "growth-chart", "full-childhood-0-to-18y", 258],
  ["650d42fed57a0a812ee65627cd4dc3c421d8afe30ecbc7f3ae7e5c55d2ce6894", "extension", "growth-chart", "preterm-catchup-0-to-3y", 341],
  ["6be7a88d3cd77bd04927638070a6d7e108d8a5bd946f4e342af82dfec9926d24", "extension", "growth-chart", "short-stature-endocrine-workup", 332],
  ["49824b8e50f39cdb55a36d0d1017a3385177170104b24b6d8ab4d0f5111da5ad", "extension", "growth-chart", "minimal-newborn-6m", 132],
  ["c1e409c4664ec098491c0c87600d4b499cbdfd6e6131fc5f5be6a88b66268dd4", "extension", "genetic-pedigree", "brca1-hboc-3gen", 562],
  ["2701f3df383bf7e30d0b611c72bce16a29f47b58efb52d017a5314c80a24cd02", "extension", "genetic-pedigree", "lynch-syndrome-4gen", 603],
  ["58b1c9d53ee85ffb8dd9b4e8b95975e80969ee998466ec1e0a241cd4b9434169", "extension", "genetic-pedigree", "hcm-cardiomyopathy-family", 494],
  ["b9dc967f5c55ee70d6f6ee441d735e7fa6a1edfd6e5ed2aaf5ba24c2fe233611", "extension", "genetic-pedigree", "minimal-nuclear-trio", 138],
];

function buildLegacyDemoCardMap(): Readonly<Record<string, LegacyDemoCardEntry>> {
  const out: Record<string, LegacyDemoCardEntry> = Object.create(null);
  for (const [sha256Hex, targetKind, legacyCodec, sampleName, legacyBytes] of LEGACY_DEMO_ROWS) {
    const targetId = targetKind === "extension" ? `${legacyCodec}/${sampleName}` : sampleName;
    out[sha256Hex] = {
      legacyCodec,
      legacyBytes,
      domain: legacyCodec,
      sampleName,
      targetKind,
      targetId,
    };
  }
  return Object.freeze(out);
}

/** Exact `SHA-256(innerRawBody)` -> equivalent Merkle v1 catalog target for every v0 demo QR. */
export const LEGACY_DEMO_CARD_MAP: Readonly<Record<string, LegacyDemoCardEntry>> = buildLegacyDemoCardMap();

const RETIRED_CODEC_LIST: readonly RetiredLegacyCodecInfo[] = [
  {"name":"fhir-generic","title":"Universal Generic FHIR Codec","legacyId":2,"sha256":"61c602146bd721e3101d8922d3c10d5293d590dde09c35e2e31926512888069e"},
  {"name":"cycle-log","title":"Menstrual & Cycle Log","sha256":"834f63d7a31d6e2d6aaec7b7bcb146f9845f342bfc47238cff416ad6c0b5c0c2"},
  {"name":"ecg-strip","title":"ECG Rhythm Strip","sha256":"eb1368f464e95129344359e81591a6de5745d706cf8ae006574322d6745bdca1"},
  {"name":"cgm-agp","title":"CGM & Ambulatory Glucose Profile","sha256":"8394f5b4d6efcfb17a52e1157e79cd1c8a21b8c2fe6d685e7ff0d72a23da0bec"},
  {"name":"ips-full","title":"International Patient Summary (IPS)","sha256":"4492f1794765cd8591a8e81bff5be7d6375c561b8a43cce77ed688c8c81b53c4"},
  {"name":"dental-chart","title":"Dental & Periodontal Exam","sha256":"038de3fd4b24f0029e73b65905902a64c6406cef0e7cdedde80c921da75148e3"},
  {"name":"pgx-cpic","title":"Pharmacogenomics (CPIC Panel)","sha256":"de560212c360ca16c2ace218dee4c70bbd75eeb7d667a86b0b51d821f0b94650"},
  {"name":"bp-smbp","title":"Home Blood Pressure (SMBP)","sha256":"d284f7371a737eba24fdaea6416d0c8be07c6eaa2fd754ed48240b06da8735c2"},
  {"name":"cied-implant","title":"Cardiac Implantable Device (CIED)","sha256":"59f0890fc3a18e005c70fcb18e8c826c4584336ce2909fa21accdf39ce3eb757"},
  {"name":"adi-polst","title":"Advance Directives & POLST (ADI)","sha256":"f2f816013dd4f64762ac725686a89b45bcda1677ae4052e2df5e870b597964b3"},
  {"name":"insurance-card","title":"Health Insurance & Benefit Card","sha256":"0b5fdf2f4bce1a8760c758cc411ebe49b32a4a0fe15144b316e359f30e717bb9"},
  {"name":"eye-exam","title":"Eye Exam & Vision Prescription","sha256":"88714a507b16ce2b376a0a5241ba820c2b6b874e30d53e71411ace14053f895d"},
  {"name":"oncology-mcode","title":"Oncology & Biomarker Passport (mCODE)","sha256":"492201fb281ecb1ba2e0043bc7e959fc6db1cdf667c77e319492c0b5920ad386"},
  {"name":"growth-chart","title":"Pediatric Growth Curves","sha256":"724612d5a94b394a8e55e5c37c2208e51e469b83c937eca3c342a79e7b8f4631"},
  {"name":"genetic-pedigree","title":"Family History & Genetic Pedigree","sha256":"02dc7a3b900b7dd2b4147b9631d896953d04be332316ccee3739701a7e46b82e"},
];

const retiredById: Record<number, RetiredLegacyCodecInfo> = Object.create(null);
const retiredBySha256: Record<string, RetiredLegacyCodecInfo> = Object.create(null);
for (const info of RETIRED_CODEC_LIST) {
  if (info.legacyId !== undefined) retiredById[info.legacyId] = info;
  retiredBySha256[info.sha256] = info;
}

/** Retired legacy v0 WASM codecs from `main` (registered ID 2 `fhir-generic` + all 15 retired WASM SHA-256 hashes). */
export const RETIRED_LEGACY_CODECS: Readonly<{
  byId: Readonly<Record<number, RetiredLegacyCodecInfo>>;
  bySha256: Readonly<Record<string, RetiredLegacyCodecInfo>>;
}> = Object.freeze({
  byId: Object.freeze(retiredById),
  bySha256: Object.freeze(retiredBySha256),
});

/** Computes lowercase 64-char hex `SHA-256` of a parsed inner card body (`codec_ref || codec_input`). */
export function hashInnerCardBody(card: Card & { rawBody?: Uint8Array }): string {
  const rawBody = card.rawBody instanceof Uint8Array ? card.rawBody : packInnerBody(card);
  return hex(sha256Sync(rawBody));
}

/** Looks up an exact published legacy v0 demo card by `SHA-256(innerRawBody)`. */
export function lookupLegacyDemoCard(card: Card & { rawBody?: Uint8Array }): LegacyDemoCardEntry | null {
  return LEGACY_DEMO_CARD_MAP[hashInnerCardBody(card)] ?? null;
}

/** Looks up whether a codec reference names a retired legacy v0 WASM codec. */
export function lookupRetiredLegacyCodec(codec: CodecRef): RetiredLegacyCodecInfo | null {
  if ("id" in codec) {
    return RETIRED_LEGACY_CODECS.byId[codec.id] ?? null;
  }
  return RETIRED_LEGACY_CODECS.bySha256[hex(codec.sha256)] ?? null;
}

/** Formats a clear, actionable viewer error for custom (non-demo) cards built with a retired v0 WASM codec. */
export function formatRetiredLegacyCodecError(codec: CodecRef, info: RetiredLegacyCodecInfo): string {
  const refDetail =
    "id" in codec
      ? `${info.name}, id ${codec.id} · sha256 ${info.sha256.slice(0, 12)}…`
      : `${info.name} — ${info.title} · sha256 ${info.sha256.slice(0, 12)}…`;
  return (
    `Retired legacy v0 WASM codec (${refDetail}). ` +
    `This viewer no longer ships per-domain v0 WebAssembly codecs — it uses the unified shc2-merkle v1 decoder. ` +
    `Re-issue this record in Card Composer to create a Merkle v1 card.`
  );
}

/**
 * Resolves the equivalent Merkle v1 inner card from `viewer-data.json` for a matched legacy demo entry.
 * Returns the unwrapped Merkle v1 `Card` (plus its unsigned inner card byte length) or `null` if absent.
 */
export function resolveEquivalentMerkleCard(
  entry: LegacyDemoCardEntry,
): { card: Card & { rawBody: Uint8Array }; merkleBytes: number } | null {
  let rawBytes: Uint8Array | null = null;

  if (entry.targetKind === "sample") {
    const found = CARDS.find((c) => c.name === entry.targetId);
    if (found) rawBytes = digitsToBytes(found.card);
  } else if (entry.targetKind === "generic") {
    const found = GENERIC_CARDS.find((g) => g.name === entry.targetId);
    if (found) rawBytes = digitsToBytes(found.card);
  } else if (entry.targetKind === "extension") {
    const slash = entry.targetId.indexOf("/");
    const extName = slash >= 0 ? entry.targetId.slice(0, slash) : entry.domain;
    const sampleName = slash >= 0 ? entry.targetId.slice(slash + 1) : entry.sampleName;
    const found = EXTENSIONS.find((e) => e.name === extName)?.samples.find((s) => s.name === sampleName);
    if (found) rawBytes = digitsToBytes(found.card);
  } else if (entry.targetKind === "demo") {
    const found = DEMO_CARDS.find((d) => d.id === entry.targetId);
    if (found) {
      rawBytes =
        found.isLinkForm || found.cardBody.startsWith("b/")
          ? cardBytesFromText(SCHEME + found.cardBody)
          : digitsToBytes(found.cardBody);
    }
  }

  if (!rawBytes) return null;
  const env = parseEnvelope(rawBytes);
  if (!isMerkleCard(env.inner)) return null;
  return {
    card: env.inner,
    merkleBytes: env.inner.rawBody.length + CHECK_BYTES,
  };
}
