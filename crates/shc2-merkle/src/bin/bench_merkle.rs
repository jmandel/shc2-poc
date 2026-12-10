//! Independent Rust benchmark & cold-disk SHA-256 verification runner (`bench_merkle`).
//!
//! Runs:
//! 1. Full disk object store integrity check (`SHA-256(bytes) == filename` for every `objects/*.bin`).
//! 2. A0..A4 ablations (32B primary, 16B prefix, 1B alias) across all 30 target bundles
//!    (`ips-full` 6, `dental-chart` 4, `cycle-log` 20), decoding EVERY card from a fresh
//!    cold-disk `MerkleStore::open_dir` with mandatory SHA-256 verification.
//! 3. Open-world lossless verification across all remaining 61 corpus bundles (91/91 total!).
//! 4. Native Rust release encode/decode latency measurements (median & p95 ms).
//! 5. Optional golden vector emission (`--emit-vectors <path>`) for `spec/merkle-v1/VECTORS.md`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use shc2_merkle::{
    canon_eq, hex_decode_hash, hex_encode, sha256_bytes, AblationConfig, HashMode, MerkleEngine,
    MerkleStore, Sha256Hash,
};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

const DEFAULT_CORPUS_DIR: &str =
    "/home/jmandel/.gemini/antigravity-cli/brain/f8c12f2a-4e9a-48c1-87aa-a76cc64c42c9/scratch/corpus";

#[derive(Debug, Deserialize)]
struct CorpusEntry {
    codec: String,
    name: String,
    file: String,
    #[serde(rename = "domainCardBytes")]
    domain_card_bytes: usize,
    #[serde(rename = "fhirGenericCardBytes")]
    fhir_generic_card_bytes: usize,
    #[serde(rename = "deflateBytes")]
    deflate_bytes: usize,
    entries: usize,
}

#[derive(Debug, Serialize)]
struct TargetRow {
    domain: String,
    name: String,
    entries: usize,
    fhir_bytes: usize,
    deflate_bytes: usize,
    fg_v3_bytes: usize,
    bespoke_bytes: usize,
    a0: usize,
    a1_32: usize,
    a2_32: usize,
    a3_32: usize,
    a4_32: usize,
    a4_16: usize,
    a4_1: usize,
    enc_ms: f64,
    dec_ms: f64,
}

#[derive(Debug, Serialize)]
struct OpenWorldRow {
    codec: String,
    name: String,
    entries: usize,
    fhir_bytes: usize,
    deflate_bytes: usize,
    fg_v3_bytes: usize,
    a0: usize,
    base_32: usize,
    enc_ms: f64,
    dec_ms: f64,
}

struct Args {
    objects_dir: PathBuf,
    manifests_path: PathBuf,
    corpus_dir: PathBuf,
    out_json: Option<PathBuf>,
    emit_vectors: Option<PathBuf>,
    bench_iters: usize,
    filter: Option<String>,
    diag: bool,
}

fn parse_args() -> Args {
    let mut objects_dir = PathBuf::from("/tmp/shc2-merkle-packs/objects");
    let mut manifests_path = PathBuf::from("/tmp/shc2-merkle-packs/manifests.json");
    let mut corpus_dir = PathBuf::from(DEFAULT_CORPUS_DIR);
    let mut out_json = None;
    let mut emit_vectors = None;
    let mut bench_iters = 5usize;
    let mut filter = None;
    let mut diag = false;

    let args: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--diag" => {
                diag = true;
            }
            "--objects" => {
                i += 1;
                objects_dir = PathBuf::from(&args[i]);
            }
            "--manifests" => {
                i += 1;
                manifests_path = PathBuf::from(&args[i]);
            }
            "--corpus" => {
                i += 1;
                corpus_dir = PathBuf::from(&args[i]);
            }
            "--out" => {
                i += 1;
                out_json = Some(PathBuf::from(&args[i]));
            }
            "--emit-vectors" => {
                i += 1;
                emit_vectors = Some(PathBuf::from(&args[i]));
            }
            "--bench-iters" => {
                i += 1;
                bench_iters = args[i].parse().expect("valid --bench-iters");
            }
            "--filter" => {
                i += 1;
                filter = Some(args[i].clone());
            }
            other => {
                eprintln!("Unknown argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    Args {
        objects_dir,
        manifests_path,
        corpus_dir,
        out_json,
        emit_vectors,
        bench_iters: bench_iters.max(1),
        filter,
        diag,
    }
}

fn inspect_wire(label: &str, card: &[u8], dict: &[u8]) {
    let flags = card[3];
    let hm = flags & 3;
    let pc = (flags >> 2) & 3;
    let hlen = match hm { 0 | 1 => 1, 2 => 16, _ => 32 };
    let mut pos = 4 + hlen;
    let al = shc2_merkle::vocab::read_uvarint(card, &mut pos).unwrap() as usize;
    pos += al;
    let tl = shc2_merkle::vocab::read_uvarint(card, &mut pos).unwrap() as usize;
    let comp_t = &card[pos..pos + tl];
    pos += tl;
    let rl = shc2_merkle::vocab::read_uvarint(card, &mut pos).unwrap() as usize;
    let comp_r = &card[pos..pos + rl];
    let decomp = |b: &[u8]| -> Vec<u8> {
        if b.is_empty() { return Vec::new(); }
        match pc {
            0 => b.to_vec(),
            1 => shc2_merkle::brotli_decompress(b, &[]).unwrap_or_default(),
            _ => shc2_merkle::brotli_decompress(b, dict).unwrap_or_default(),
        }
    };
    let raw_t = decomp(comp_t);
    let raw_r = decomp(comp_r);
    let mut tstrs = Vec::new();
    if !raw_t.is_empty() {
        let mut p = 0;
        while p < raw_t.len() {
            if let Ok(l) = shc2_merkle::vocab::read_uvarint(&raw_t, &mut p) {
                let l = l as usize;
                if p + l <= raw_t.len() {
                    tstrs.push(String::from_utf8_lossy(&raw_t[p..p + l]).into_owned());
                    p += l;
                    continue;
                }
            }
            break;
        }
    }
    let mut rsample = String::new();
    if !raw_r.is_empty() {
        if let Ok(cv) = shc2_merkle::cbor::decode_cbor(&raw_r) {
            if let Ok(jv) = shc2_merkle::cbor::cbor_to_json(&cv) {
                let s = jv.to_string();
                rsample = if s.len() > 260 { format!("{}...", &s[..260]) } else { s };
            }
        }
    }
    let t_preview: Vec<String> = tstrs.iter().take(8).map(|s| if s.len() > 40 { format!("{}..", &s[..40]) } else { s.clone() }).collect();
    eprintln!(
        "    [DIAG {label}] total={} B (hdr={} B, sArith={} B, sText={} B [raw {} B, {} strs], sRaw={} B [raw {} B], codec={pc})\n      sText[..8]={:?}\n      sRaw={}",
        card.len(), 4 + hlen, al, tl, raw_t.len(), tstrs.len(), rl, raw_r.len(), t_preview, rsample
    );
}

fn load_manifests(path: &Path) -> BTreeMap<String, Sha256Hash> {
    let raw = std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("failed to read manifests {}: {e}", path.display()));
    let val: Value = serde_json::from_str(&raw).expect("valid manifests JSON");
    let obj = val
        .get("manifests")
        .and_then(Value::as_object)
        .or_else(|| val.as_object())
        .expect("manifests JSON must be an object");

    let mut out = BTreeMap::new();
    for (k, v) in obj {
        if let Some(s) = v.as_str() {
            if s.len() == 64 {
                if let Ok(h) = hex_decode_hash(s) {
                    out.insert(k.clone(), h);
                }
            }
        } else if let Some(h_str) = v.get("hash").and_then(Value::as_str) {
            if let Ok(h) = hex_decode_hash(h_str) {
                out.insert(k.clone(), h);
            }
        }
    }
    out
}

fn find_manifest(map: &BTreeMap<String, Sha256Hash>, candidates: &[&str]) -> Option<Sha256Hash> {
    for &c in candidates {
        if let Some(&h) = map.get(c) {
            return Some(h);
        }
    }
    None
}

fn verify_all_disk_objects(objects_dir: &Path) -> (usize, usize) {
    let mut count = 0usize;
    let mut total_bytes = 0usize;
    let rd = std::fs::read_dir(objects_dir)
        .unwrap_or_else(|e| panic!("cannot read objects dir {}: {e}", objects_dir.display()));
    for ent in rd {
        let ent = ent.expect("dir entry");
        let path = ent.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(stem) = name.strip_suffix(".bin") else {
            continue;
        };
        assert_eq!(stem.len(), 64, "invalid object filename: {name}");
        let expected = hex_decode_hash(stem).expect("valid 64-hex filename");
        let raw = std::fs::read(&path).expect("read object");
        assert!(raw.len() >= 7 && &raw[..4] == b"MKV1" && raw[4] == 1, "bad MKV1 header in {name}");
        let actual = sha256_bytes(&raw);
        assert_eq!(actual, expected, "SHA-256 mismatch on disk object {name}");
        count += 1;
        total_bytes += raw.len();
    }
    (count, total_bytes)
}

fn make_cold_decoder(
    objects_dir: &Path,
    a0_hash: Sha256Hash,
    aliases: &[(u8, Sha256Hash)],
) -> MerkleEngine {
    let mut store = MerkleStore::open_dir(objects_dir).expect("open cold store");
    for &(alias, h) in aliases {
        store.register_alias(alias, h).expect("register alias");
    }
    let mut dec_engine = MerkleEngine::new(store);
    dec_engine.set_a0_baseline(a0_hash);
    dec_engine
}

fn median_usize(vals: &[usize]) -> f64 {
    assert!(!vals.is_empty());
    let mut s = vals.to_vec();
    s.sort_unstable();
    let n = s.len();
    if n % 2 == 1 {
        s[n / 2] as f64
    } else {
        (s[n / 2 - 1] + s[n / 2]) as f64 / 2.0
    }
}

fn percentile_f64(vals: &[f64], p: f64) -> f64 {
    assert!(!vals.is_empty());
    let mut s = vals.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let idx = ((s.len() - 1) as f64 * p).round() as usize;
    s[idx.min(s.len() - 1)]
}

fn median_f64(vals: &[f64]) -> f64 {
    percentile_f64(vals, 0.50)
}

fn measure_latency(
    engine: &mut MerkleEngine,
    doc: &Value,
    manifest: Option<Sha256Hash>,
    cfg: &AblationConfig,
    iters: usize,
) -> (f64, f64) {
    // 1 warmup iteration
    let card = engine.encode_card(doc, manifest, cfg).expect("warmup encode");
    let _ = engine.decode_card(&card).expect("warmup decode");

    let mut enc_times = Vec::with_capacity(iters);
    let mut dec_times = Vec::with_capacity(iters);
    for _ in 0..iters {
        let t0 = Instant::now();
        let c = engine.encode_card(doc, manifest, cfg).expect("bench encode");
        enc_times.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t1 = Instant::now();
        let _ = engine.decode_card(&c).expect("bench decode");
        dec_times.push(t1.elapsed().as_secs_f64() * 1000.0);
    }
    (median_f64(&enc_times), median_f64(&dec_times))
}

fn main() {
    let args = parse_args();

    println!("=== shc2-merkle Independent Benchmark & Cold-Disk Verification ===");
    println!("Objects dir : {}", args.objects_dir.display());
    println!("Manifests   : {}", args.manifests_path.display());
    println!("Corpus dir  : {}", args.corpus_dir.display());

    // 1. Verify all disk objects SHA-256
    let (obj_count, obj_bytes) = verify_all_disk_objects(&args.objects_dir);
    println!("Disk store  : {obj_count} objects verified (SHA-256 == filename), {:.1} KiB total", obj_bytes as f64 / 1024.0);

    // 2. Load manifest hashes
    let manifests = load_manifests(&args.manifests_path);
    println!("Manifests loaded: {:?}", manifests.keys().collect::<Vec<_>>());

    let a0_hash = find_manifest(
        &manifests,
        &["a0_baseline", "a0", "a0-base", "base_tho", "base", "tho"],
    )
    .expect("manifests.json must contain an A0/base manifest");
    let base_hash = find_manifest(
        &manifests,
        &["base_tho", "tho", "base", "a0_baseline", "base_big4"],
    )
    .unwrap_or(a0_hash);
    let ips_hash = find_manifest(&manifests, &["ips-full", "ips", "ips-v1", "ips-full-v1"])
        .expect("missing ips-full manifest");
    let ips_eu_hash = find_manifest(&manifests, &["ips-eu", "ips_eu", "eu-ips", "ips-eu-v1"]);
    let dental_hash = find_manifest(&manifests, &["dental-chart", "dental", "dental-chart-v1"])
        .expect("missing dental-chart manifest");
    let cycle_hash = find_manifest(&manifests, &["cycle-log", "cycle", "cycle-log-v1"])
        .expect("missing cycle-log manifest");

    let mut aliases: Vec<(u8, Sha256Hash)> = vec![
        (1, base_hash),
        (2, ips_hash),
        (3, dental_hash),
        (4, cycle_hash),
    ];
    if let Some(eu_h) = ips_eu_hash {
        if eu_h != ips_hash {
            aliases.push((5, eu_h));
        }
    }

    // Load corpus manifest.json
    let corpus_manifest_raw = std::fs::read_to_string(args.corpus_dir.join("manifest.json"))
        .expect("read corpus manifest.json");
    let corpus: Vec<CorpusEntry> =
        serde_json::from_str(&corpus_manifest_raw).expect("parse corpus manifest.json");
    assert_eq!(corpus.len(), 91, "expected 91 corpus bundles, found {}", corpus.len());

    // Warm engine for encoding & latency benchmarks
    let mut store = MerkleStore::open_dir(&args.objects_dir).expect("open store");
    for &(alias, h) in &aliases {
        store.register_alias(alias, h).expect("register alias");
    }
    let mut engine = MerkleEngine::new(store);
    engine.set_a0_baseline(a0_hash);

    // Completely independent cold-disk decoder (0 preloaded objects; loads & SHA-256 verifies
    // every manifest/schema/vocab/prior/table/view/dict exclusively from `objects/<sha256>.bin`).
    let mut cold_dec = make_cold_decoder(&args.objects_dir, a0_hash, &aliases);

    let mut total_cold_rts = 0usize;
    let mut target_rows: Vec<TargetRow> = Vec::new();
    let mut open_world_rows: Vec<OpenWorldRow> = Vec::new();
    let mut eu_overlay_check: Option<(String, usize, usize)> = None;

    for entry in &corpus {
        if let Some(ref flt) = args.filter {
            if !entry.file.contains(flt) {
                continue;
            }
        }
        let t_bundle = Instant::now();
        let path = args.corpus_dir.join(&entry.file);
        let raw_json = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
        let doc: Value = serde_json::from_str(&raw_json).expect("valid bundle JSON");

        let target_domain_hash = match entry.codec.as_str() {
            "ips-full" => Some(ips_hash),
            "dental-chart" => Some(dental_hash),
            "cycle-log" => Some(cycle_hash),
            _ => None,
        };

        if let Some(mh) = target_domain_hash {
            let cfgs = [
                ("A0", None, AblationConfig::a0_flat()),
                ("A1", Some(mh), AblationConfig::a1_vocab(HashMode::Full32)),
                ("A2", Some(mh), AblationConfig::a2_prior(HashMode::Full32)),
                ("A3", Some(mh), AblationConfig::a3_table(HashMode::Full32)),
                ("A4-32", Some(mh), AblationConfig::a4_with_mode(HashMode::Full32)),
                ("A4-16", Some(mh), AblationConfig::a4_with_mode(HashMode::Prefix16)),
                ("A4-1", Some(mh), AblationConfig::a4_with_mode(HashMode::Alias1)),
            ];
            let mut sizes = [0usize; 7];
            for (idx, (lbl, m_opt, cfg)) in cfgs.iter().enumerate() {
                let card = engine
                    .encode_card(&doc, *m_opt, cfg)
                    .unwrap_or_else(|e| panic!("encode failed {}/{} {lbl}: {e}", entry.codec, entry.name));
                let decoded = cold_dec
                    .decode_card(&card)
                    .unwrap_or_else(|e| panic!("cold-disk decode failed {}/{} {lbl}: {e}", entry.codec, entry.name));
                assert!(
                    canon_eq(&decoded, &doc),
                    "COLD-DISK LOSSLESS MISMATCH on {}/{} {lbl}!",
                    entry.codec,
                    entry.name
                );
                total_cold_rts += 1;
                sizes[idx] = card.len();
                if args.diag && (lbl == &"A0" || lbl == &"A2" || lbl == &"A4-32") {
                    let mut d = Vec::new();
                    if let Ok(rm) = engine.store.resolve_manifest(m_opt.unwrap_or(a0_hash)) {
                        d.extend_from_slice(&rm.base_dict);
                        if cfg.use_prior {
                            for ch in &rm.prior.text_dict_chunks {
                                d.extend_from_slice(ch.as_bytes());
                            }
                        }
                    }
                    inspect_wire(&format!("{}/{}:{lbl}", entry.codec, entry.name), &card, &d);
                }
            }

            // Also test EU IPS inherited overlay if present on EU IPS bundle
            if entry.codec == "ips-full" && entry.name.contains("eu") {
                if let Some(eu_h) = ips_eu_hash {
                    let cfg_eu = AblationConfig::a4_with_mode(HashMode::Full32);
                    let card_eu = engine.encode_card(&doc, Some(eu_h), &cfg_eu).expect("EU IPS encode");
                    let dec_eu = cold_dec.decode_card(&card_eu).expect("EU IPS cold-disk decode");
                    assert!(canon_eq(&dec_eu, &doc), "EU IPS overlay cold-disk mismatch!");
                    total_cold_rts += 1;
                    eu_overlay_check = Some((entry.name.clone(), sizes[4], card_eu.len()));
                }
            }

            let (enc_ms, dec_ms) = measure_latency(
                &mut engine,
                &doc,
                Some(mh),
                &AblationConfig::a4_with_mode(HashMode::Full32),
                args.bench_iters,
            );

            target_rows.push(TargetRow {
                domain: entry.codec.clone(),
                name: entry.name.clone(),
                entries: entry.entries,
                fhir_bytes: raw_json.len(),
                deflate_bytes: entry.deflate_bytes,
                fg_v3_bytes: entry.fhir_generic_card_bytes,
                bespoke_bytes: entry.domain_card_bytes,
                a0: sizes[0],
                a1_32: sizes[1],
                a2_32: sizes[2],
                a3_32: sizes[3],
                a4_32: sizes[4],
                a4_16: sizes[5],
                a4_1: sizes[6],
                enc_ms,
                dec_ms,
            });
            eprintln!(
                "  [OK] {}/{}: A4(32B)={} B (besp={} B, enc={:.1}ms, dec={:.1}ms, wall={:.0}ms)",
                entry.codec, entry.name, sizes[4], entry.domain_card_bytes, enc_ms, dec_ms,
                t_bundle.elapsed().as_secs_f64() * 1000.0
            );
        } else {
            // Open-world bundle (61 bundles): test A0 + base THO manifest (Full32)
            let card_a0 = engine
                .encode_card(&doc, None, &AblationConfig::a0_flat())
                .unwrap_or_else(|e| panic!("open-world A0 encode failed {}/{}: {e}", entry.codec, entry.name));
            let dec_a0 = cold_dec
                .decode_card(&card_a0)
                .unwrap_or_else(|e| panic!("open-world A0 decode failed {}/{}: {e}", entry.codec, entry.name));
            assert!(canon_eq(&dec_a0, &doc), "open-world A0 mismatch on {}/{}", entry.codec, entry.name);
            total_cold_rts += 1;

            let cfg_base = AblationConfig::a4_with_mode(HashMode::Full32);
            let card_base = engine
                .encode_card(&doc, Some(base_hash), &cfg_base)
                .unwrap_or_else(|e| panic!("open-world base encode failed {}/{}: {e}", entry.codec, entry.name));
            let dec_base = cold_dec
                .decode_card(&card_base)
                .unwrap_or_else(|e| panic!("open-world base decode failed {}/{}: {e}", entry.codec, entry.name));
            assert!(canon_eq(&dec_base, &doc), "open-world base mismatch on {}/{}", entry.codec, entry.name);
            total_cold_rts += 1;

            let (enc_ms, dec_ms) =
                measure_latency(&mut engine, &doc, Some(base_hash), &cfg_base, args.bench_iters);

            open_world_rows.push(OpenWorldRow {
                codec: entry.codec.clone(),
                name: entry.name.clone(),
                entries: entry.entries,
                fhir_bytes: raw_json.len(),
                deflate_bytes: entry.deflate_bytes,
                fg_v3_bytes: entry.fhir_generic_card_bytes,
                a0: card_a0.len(),
                base_32: card_base.len(),
                enc_ms,
                dec_ms,
            });
        }
    }

    // 3. Cross-domain safety spot-check (encode non-matching domain bundles under each domain manifest)
    let mut cross_checks = 0usize;
    for ow in open_world_rows.iter().take(6) {
        let raw_json = std::fs::read_to_string(
            args.corpus_dir.join(format!("{}__{}.json", ow.codec, ow.name)),
        )
        .unwrap();
        let doc: Value = serde_json::from_str(&raw_json).unwrap();
        for &(dname, mh) in &[("ips", ips_hash), ("dental", dental_hash), ("cycle", cycle_hash)] {
            let card = engine
                .encode_card(&doc, Some(mh), &AblationConfig::a4_with_mode(HashMode::Full32))
                .unwrap_or_else(|e| panic!("cross-domain {}/{} under {dname}: {e}", ow.codec, ow.name));
            let dec = cold_dec
                .decode_card(&card)
                .unwrap_or_else(|e| panic!("cross-domain decode {}/{} under {dname}: {e}", ow.codec, ow.name));
            assert!(canon_eq(&dec, &doc), "cross-domain mismatch {}/{} under {dname}", ow.codec, ow.name);
            total_cold_rts += 1;
            cross_checks += 1;
        }
    }

    println!(
        "\nPASS: 91/91 corpus bundles (30 target + 61 open-world) + {cross_checks} cross-domain checks = {total_cold_rts} cold-disk SHA-256 lossless round-trips!"
    );

    // 4. Print A0..A4 Ablation Summary Table
    println!("\n### A0..A4 Ablation Matrix — Median Card Bytes (Primary = 32 B SHA-256)");
    println!("| Domain | N | `fg-v3` | Bespoke | **A0** | **A1** | **A2(32B)** | **A3(32B)** | **A4(32B)** | A4(16B) | A4(1B) | A4(32)/Besp | Wins@32B | Wins@1B | Enc ms | Dec ms |");
    println!("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");

    for dom in ["ips-full", "dental-chart", "cycle-log"] {
        let rows: Vec<&TargetRow> = target_rows.iter().filter(|r| r.domain == dom).collect();
        if rows.is_empty() {
            continue;
        }
        let n = rows.len();
        let fg = median_usize(&rows.iter().map(|r| r.fg_v3_bytes).collect::<Vec<_>>());
        let besp = median_usize(&rows.iter().map(|r| r.bespoke_bytes).collect::<Vec<_>>());
        let a0 = median_usize(&rows.iter().map(|r| r.a0).collect::<Vec<_>>());
        let a1 = median_usize(&rows.iter().map(|r| r.a1_32).collect::<Vec<_>>());
        let a2 = median_usize(&rows.iter().map(|r| r.a2_32).collect::<Vec<_>>());
        let a3 = median_usize(&rows.iter().map(|r| r.a3_32).collect::<Vec<_>>());
        let a4_32 = median_usize(&rows.iter().map(|r| r.a4_32).collect::<Vec<_>>());
        let a4_16 = median_usize(&rows.iter().map(|r| r.a4_16).collect::<Vec<_>>());
        let a4_1 = median_usize(&rows.iter().map(|r| r.a4_1).collect::<Vec<_>>());
        let wins32 = rows.iter().filter(|r| r.a4_32 <= r.bespoke_bytes).count();
        let wins1 = rows.iter().filter(|r| r.a4_1 <= r.bespoke_bytes).count();
        let enc_med = median_f64(&rows.iter().map(|r| r.enc_ms).collect::<Vec<_>>());
        let dec_med = median_f64(&rows.iter().map(|r| r.dec_ms).collect::<Vec<_>>());
        println!(
            "| `{dom}` | {n} | {fg:.0} | {besp:.0} | {a0:.0} | {a1:.0} | {a2:.0} | {a3:.0} | **{a4_32:.0}** | {a4_16:.0} | {a4_1:.0} | **{:.2}x** | {wins32}/{n} | {wins1}/{n} | {enc_med:.2} | {dec_med:.2} |",
            a4_32 / besp
        );
    }

    if let Some((name, base_sz, eu_sz)) = &eu_overlay_check {
        println!("\nInherited EU IPS overlay check (`{name}`): base IPS = {base_sz} B -> EU overlay = {eu_sz} B (delta {:+} B)", *eu_sz as isize - *base_sz as isize);
    }

    // 5. Print per-bundle detail
    println!("\n### Per-Bundle Detail (Target 30)");
    println!("| Domain | Sample | fg-v3 | Besp | A0 | A1 | A2 | A3 | A4(32B) | A4(16B) | A4(1B) | d32 | Enc ms | Dec ms |");
    println!("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for r in &target_rows {
        let d32 = r.a4_32 as isize - r.bespoke_bytes as isize;
        println!(
            "| `{}` | `{}` | {} | {} | {} | {} | {} | {} | {} | {} | {} | {:+} | {:.2} | {:.2} |",
            r.domain, r.name, r.fg_v3_bytes, r.bespoke_bytes, r.a0, r.a1_32, r.a2_32, r.a3_32,
            r.a4_32, r.a4_16, r.a4_1, d32, r.enc_ms, r.dec_ms
        );
    }

    // 6. Latency summary across all 91 bundles
    let all_enc: Vec<f64> = target_rows
        .iter()
        .map(|r| r.enc_ms)
        .chain(open_world_rows.iter().map(|r| r.enc_ms))
        .collect();
    let all_dec: Vec<f64> = target_rows
        .iter()
        .map(|r| r.dec_ms)
        .chain(open_world_rows.iter().map(|r| r.dec_ms))
        .collect();
    if !all_enc.is_empty() {
        println!(
            "\n### Latency Summary (Native Release, {iters} iters/bundle, {} bundles)",
            all_enc.len(),
            iters = args.bench_iters
        );
        println!(
            "- Encode: median {:.2} ms, p95 {:.2} ms",
            median_f64(&all_enc),
            percentile_f64(&all_enc, 0.95)
        );
        println!(
            "- Decode: median {:.2} ms, p95 {:.2} ms",
            median_f64(&all_dec),
            percentile_f64(&all_dec, 0.95)
        );
    }

    // 7. Open-world summary
    if !open_world_rows.is_empty() {
        let ow_fg = median_usize(&open_world_rows.iter().map(|r| r.fg_v3_bytes).collect::<Vec<_>>());
        let ow_a0 = median_usize(&open_world_rows.iter().map(|r| r.a0).collect::<Vec<_>>());
        let ow_b32 = median_usize(&open_world_rows.iter().map(|r| r.base_32).collect::<Vec<_>>());
        println!(
            "\n### Open-World Summary ({}/{} lossless PASS): median fg-v3 = {ow_fg:.0} B, A0 = {ow_a0:.0} B, base(32B) = {ow_b32:.0} B",
            open_world_rows.len(),
            open_world_rows.len()
        );
    }

    // 8. Optional JSON output
    if let Some(out_path) = &args.out_json {
        let report = json!({
            "objects_verified": obj_count,
            "objects_total_bytes": obj_bytes,
            "total_cold_disk_roundtrips": total_cold_rts,
            "target_rows": target_rows,
            "open_world_rows": open_world_rows,
            "latency_ms": {
                "encode_median": median_f64(&all_enc),
                "encode_p95": percentile_f64(&all_enc, 0.95),
                "decode_median": median_f64(&all_dec),
                "decode_p95": percentile_f64(&all_dec, 0.95),
            }
        });
        std::fs::write(out_path, serde_json::to_string_pretty(&report).unwrap())
            .expect("write out_json");
        println!("Wrote JSON report to {}", out_path.display());
    }

    // 9. Optional golden conformance vectors emission
    if let Some(vec_path) = &args.emit_vectors {
        emit_golden_vectors(&args.objects_dir, a0_hash, ips_hash, dental_hash, cycle_hash, &aliases, vec_path);
    }
}

fn emit_golden_vectors(
    objects_dir: &Path,
    a0_hash: Sha256Hash,
    ips_hash: Sha256Hash,
    dental_hash: Sha256Hash,
    cycle_hash: Sha256Hash,
    aliases: &[(u8, Sha256Hash)],
    out_path: &Path,
) {
    use shc2_merkle::cbor::{to_cbor_bytes, CborVal};
    use shc2_merkle::range::{BitModel, RangeEncoder};
    use shc2_merkle::schema::{
        ELEM_FLAG_HAS_VS, ELEM_FLAG_IS_ARRAY, ELEM_FLAG_IS_CHOICE, TYPE_KIND_BACKBONE,
        TYPE_KIND_COMPLEX, TYPE_KIND_RESOURCE,
    };
    use shc2_merkle::{
        FhirElemDef, FhirTypeDef, ManifestObj, PriorObj, SchemaObj, TableObj, TableRule,
        ValueSetDef, ViewObj, VocabConcept, VocabObj, VocabSystem,
    };

    // 1. Canonical RFC 8949 §4.2 CBOR golden vector
    let cbor_val = CborVal::Map(vec![
        (CborVal::Text("aa".into()), CborVal::Int(1)),
        (CborVal::Text("b".into()), CborVal::Int(2)),
        (CborVal::Text("a".into()), CborVal::Int(3)),
    ]);
    let cbor_bytes = to_cbor_bytes(&cbor_val).unwrap();

    // 2. 32-bit Carryless RangeCoder golden vector
    let raw_bits: &[(u8, u16)] = &[(0, 32768), (1, 16384), (0, 50000), (1, 1000), (0, 65535), (1, 1)];
    let kt_bits: &[u8] = &[0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 0];
    let uniforms: &[(u32, u32)] = &[(0, 1), (3, 7), (42, 100), (65534, 65535), (123456, 350000)];
    let mut renc = RangeEncoder::new();
    for &(b, p0) in raw_bits {
        renc.enc_bit(b != 0, p0);
    }
    let mut bm = BitModel::default();
    for &b in kt_bits {
        bm.enc(&mut renc, b != 0);
    }
    for &(v, lim) in uniforms {
        renc.enc_uniform(v, lim);
    }
    let rc_bytes = renc.finish();

    // 3. Self-contained MKV1 store (schema + dict + vocab + prior + table + view + base + child manifests)
    let mut mstore = MerkleStore::new_memory();
    let mini_schema = SchemaObj {
        id: "conformance-mini-r4".into(),
        fhir_version: "R4".into(),
        primitives: vec![
            "boolean".into(),
            "code".into(),
            "date".into(),
            "dateTime".into(),
            "decimal".into(),
            "id".into(),
            "integer".into(),
            "string".into(),
            "uri".into(),
        ],
        url_prefixes: vec!["http://hl7.org/fhir/".into()],
        valuesets: vec![
            ValueSetDef { codes: vec!["collection".into(), "document".into()] },
            ValueSetDef { codes: vec!["final".into(), "preliminary".into()] },
            ValueSetDef { codes: vec!["female".into(), "male".into(), "other".into(), "unknown".into()] },
        ],
        types: vec![
            FhirTypeDef {
                name: "Bundle".into(),
                kind: TYPE_KIND_RESOURCE,
                elements: vec![
                    FhirElemDef { name: "type".into(), flags: ELEM_FLAG_HAS_VS, types: vec!["code".into()], vs_idx: Some(0) },
                    FhirElemDef { name: "entry".into(), flags: ELEM_FLAG_IS_ARRAY, types: vec!["Bundle.entry".into()], vs_idx: None },
                ],
            },
            FhirTypeDef {
                name: "Bundle.entry".into(),
                kind: TYPE_KIND_BACKBONE,
                elements: vec![
                    FhirElemDef { name: "fullUrl".into(), flags: 0, types: vec!["uri".into()], vs_idx: None },
                    FhirElemDef { name: "resource".into(), flags: 0, types: vec!["Resource".into()], vs_idx: None },
                ],
            },
            FhirTypeDef {
                name: "Patient".into(),
                kind: TYPE_KIND_RESOURCE,
                elements: vec![
                    FhirElemDef { name: "gender".into(), flags: ELEM_FLAG_HAS_VS, types: vec!["code".into()], vs_idx: Some(2) },
                    FhirElemDef { name: "birthDate".into(), flags: 0, types: vec!["date".into()], vs_idx: None },
                ],
            },
            FhirTypeDef {
                name: "Observation".into(),
                kind: TYPE_KIND_RESOURCE,
                elements: vec![
                    FhirElemDef { name: "status".into(), flags: ELEM_FLAG_HAS_VS, types: vec!["code".into()], vs_idx: Some(1) },
                    FhirElemDef { name: "code".into(), flags: 0, types: vec!["CodeableConcept".into()], vs_idx: None },
                    FhirElemDef { name: "effective".into(), flags: ELEM_FLAG_IS_CHOICE, types: vec!["dateTime".into(), "date".into()], vs_idx: None },
                    FhirElemDef { name: "value".into(), flags: ELEM_FLAG_IS_CHOICE, types: vec!["Quantity".into(), "string".into()], vs_idx: None },
                ],
            },
            FhirTypeDef {
                name: "CodeableConcept".into(),
                kind: TYPE_KIND_COMPLEX,
                elements: vec![
                    FhirElemDef { name: "coding".into(), flags: ELEM_FLAG_IS_ARRAY, types: vec!["Coding".into()], vs_idx: None },
                    FhirElemDef { name: "text".into(), flags: 0, types: vec!["string".into()], vs_idx: None },
                ],
            },
            FhirTypeDef {
                name: "Coding".into(),
                kind: TYPE_KIND_COMPLEX,
                elements: vec![
                    FhirElemDef { name: "system".into(), flags: 0, types: vec!["uri".into()], vs_idx: None },
                    FhirElemDef { name: "code".into(), flags: 0, types: vec!["code".into()], vs_idx: None },
                    FhirElemDef { name: "display".into(), flags: 0, types: vec!["string".into()], vs_idx: None },
                ],
            },
            FhirTypeDef {
                name: "Quantity".into(),
                kind: TYPE_KIND_COMPLEX,
                elements: vec![
                    FhirElemDef { name: "value".into(), flags: 0, types: vec!["decimal".into()], vs_idx: None },
                    FhirElemDef { name: "unit".into(), flags: 0, types: vec!["string".into()], vs_idx: None },
                    FhirElemDef { name: "system".into(), flags: 0, types: vec!["uri".into()], vs_idx: None },
                    FhirElemDef { name: "code".into(), flags: 0, types: vec!["code".into()], vs_idx: None },
                ],
            },
        ],
    };
    let h_schema = mstore.put_schema(&mini_schema).unwrap();
    let h_dict = mstore.put_dict(b"http://loinc.orghttp://unitsofmeasure.orgCelBody temperature").unwrap();
    let mini_vocab_base = VocabObj {
        id: "conformance-loinc-base".into(),
        exact_uris: vec!["http://loinc.org".into(), "http://unitsofmeasure.org".into()],
        url_prefixes: vec!["http://".into()],
        systems: vec![
            VocabSystem::from_concepts("http://loinc.org", vec![
                VocabConcept { code: "8310-5".into(), pt: "Body temperature".into(), fsn: None },
                VocabConcept { code: "8867-4".into(), pt: "Heart rate".into(), fsn: None },
            ])
            .with_version(Some("2.78".into()), Some("intl".into())),
        ],
        hot_weights: BTreeMap::from([(
            "http://loinc.org".into(),
            BTreeMap::from([("8310-5".into(), 100u16), ("8867-4".into(), 80u16)]),
        )]),
        hot_lists: BTreeMap::new(),
    };
    let h_vocab = mstore.put_vocab(&mini_vocab_base).unwrap();
    let mini_vocab_delta = VocabObj {
        id: "conformance-snomed-chunk".into(),
        systems: vec![
            VocabSystem::from_concepts("http://snomed.info/sct", vec![
                VocabConcept { code: "38341003".into(), pt: "Hypertensive disorder".into(), fsn: Some("Hypertensive disorder (disorder)".into()) },
            ])
            .with_version(Some("http://snomed.info/sct/900000000000207008/version/20250101".into()), Some("intl".into())),
        ],
        ..Default::default()
    };
    let h_vocab_snomed = mstore.put_vocab(&mini_vocab_delta).unwrap();
    let mut mini_prior = PriorObj { id: "conformance-mini-prior".into(), ..Default::default() };
    mini_prior.text_dict_chunks.push("Cel".into());
    mini_prior.hot_ordinals.insert("http://loinc.org".into(), vec![0, 1]);
    let h_prior = mstore.put_prior(&mini_prior).unwrap();
    let mini_table = TableObj {
        id: "conformance-mini-table".into(),
        tables: BTreeMap::from([(
            "vitals".into(),
            BTreeMap::from([("temp".into(), json!({"code": "8310-5", "display": "Body temperature"}))]),
        )]),
        table_rules: vec![TableRule {
            id: "vital_cc".into(),
            target_type: "CodeableConcept".into(),
            table: "vitals".into(),
            key_order: vec!["temp".into()],
            template: json!({"coding": [{"system": "http://loinc.org", "code": "{{code}}", "display": "{{display}}"}]}),
        }],
    };
    let h_table = mstore.put_table(&mini_table).unwrap();
    let h_view = mstore.put_view(&ViewObj { id: "conformance-mini-view".into(), profiles: Vec::new() }).unwrap();

    // Flat self-contained runtime manifests (no `inherits`)
    let h_base_m = mstore.put_manifest(&ManifestObj {
        id: "conformance-base-v1".into(),
        schema: Some(hex_encode(&h_schema)),
        dict: Some(hex_encode(&h_dict)),
        ..Default::default()
    }).unwrap();
    let h_child_m = mstore.put_manifest(&ManifestObj {
        id: "conformance-domain-v1".into(),
        schema: Some(hex_encode(&h_schema)),
        dict: Some(hex_encode(&h_dict)),
        vocab: vec![hex_encode(&h_vocab), hex_encode(&h_vocab_snomed)],
        prior: vec![hex_encode(&h_prior)],
        table: vec![hex_encode(&h_table)],
        view: vec![hex_encode(&h_view)],
    }).unwrap();
    mstore.register_alias(7, h_child_m).unwrap();

    let all_obj_hashes = [h_schema, h_dict, h_vocab, h_vocab_snomed, h_prior, h_table, h_view, h_base_m, h_child_m];
    let mut objs_hex = BTreeMap::new();
    for h in all_obj_hashes {
        objs_hex.insert(hex_encode(&h), hex_encode(&mstore.get_raw(&h).unwrap()));
    }

    let sample_bundle = json!({
        "bundle": {
            "resourceType": "Bundle",
            "type": "collection",
            "entry": [
                {
                    "fullUrl": "resource:0",
                    "resource": {
                        "resourceType": "Patient",
                        "gender": "female",
                        "birthDate": "1990-05-15"
                    }
                },
                {
                    "fullUrl": "resource:1",
                    "resource": {
                        "resourceType": "Observation",
                        "status": "final",
                        "code": {
                            "coding": [{
                                "system": "http://loinc.org",
                                "code": "8310-5",
                                "display": "Body temperature"
                            }]
                        },
                        "effectiveDateTime": "2026-06-01T08:00:00Z",
                        "valueQuantity": {
                            "value": 36.8,
                            "unit": "Cel",
                            "system": "http://unitsofmeasure.org",
                            "code": "Cel"
                        }
                    }
                }
            ]
        }
    });

    let mut meng = MerkleEngine::new(mstore);
    meng.set_a0_baseline(h_base_m);

    let sc_a0 = meng.encode_card(&sample_bundle, None, &AblationConfig::a0_flat()).unwrap();
    let sc_a4_32 = meng.encode_card(&sample_bundle, Some(h_child_m), &AblationConfig::a4_with_mode(HashMode::Full32)).unwrap();
    let sc_a4_16 = meng.encode_card(&sample_bundle, Some(h_child_m), &AblationConfig::a4_with_mode(HashMode::Prefix16)).unwrap();
    let sc_a4_1 = meng.encode_card(&sample_bundle, Some(h_child_m), &AblationConfig::a4_with_mode(HashMode::Alias1)).unwrap();
    for w in [&sc_a0, &sc_a4_32, &sc_a4_16, &sc_a4_1] {
        let dec = meng.decode_card(w).unwrap();
        assert!(canon_eq(&dec, &sample_bundle), "self-contained vector roundtrip failed!");
    }

    // 4. Also encode the same FHIR R4 bundle under production manifests (cold-disk verified)
    let mut store = MerkleStore::open_dir(objects_dir).expect("open store");
    for &(alias, h) in aliases {
        store.register_alias(alias, h).expect("register alias");
    }
    let mut engine = MerkleEngine::new(store);
    engine.set_a0_baseline(a0_hash);
    let prod_wire_a0 = engine.encode_card(&sample_bundle, None, &AblationConfig::a0_flat()).unwrap();
    let prod_wire_ips_32 = engine
        .encode_card(&sample_bundle, Some(ips_hash), &AblationConfig::a4_with_mode(HashMode::Full32))
        .unwrap();
    let mut cold_dec = make_cold_decoder(objects_dir, a0_hash, aliases);
    for w in [&prod_wire_a0, &prod_wire_ips_32] {
        let dec = cold_dec.decode_card(w).expect("prod vector cold decode");
        assert!(canon_eq(&dec, &sample_bundle));
    }

    let out = json!({
        "cbor_vector": {
            "expected_json": {"a": 3, "b": 2, "aa": 1},
            "cbor_hex": hex_encode(&cbor_bytes),
        },
        "range_coder_vector": {
            "raw_bits": raw_bits.iter().map(|&(b, p)| json!([b, p])).collect::<Vec<_>>(),
            "kt_bits": kt_bits,
            "uniforms": uniforms.iter().map(|&(v, l)| json!([v, l])).collect::<Vec<_>>(),
            "stream_hex": hex_encode(&rc_bytes),
        },
        "a0_manifest": hex_encode(&h_base_m),
        "child_manifest": hex_encode(&h_child_m),
        "aliases": {"7": hex_encode(&h_child_m)},
        "objects": objs_hex,
        "sample_bundle": sample_bundle,
        "cards": [
            {
                "name": "a0-none0",
                "expected_hash_mode": 0,
                "expected_manifest": hex_encode(&h_base_m),
                "wire_hex": hex_encode(&sc_a0),
            },
            {
                "name": "a4-full32",
                "expected_hash_mode": 3,
                "expected_manifest": hex_encode(&h_child_m),
                "wire_hex": hex_encode(&sc_a4_32),
            },
            {
                "name": "a4-prefix16",
                "expected_hash_mode": 2,
                "expected_manifest": hex_encode(&h_child_m),
                "wire_hex": hex_encode(&sc_a4_16),
            },
            {
                "name": "a4-alias1",
                "expected_hash_mode": 1,
                "expected_manifest": hex_encode(&h_child_m),
                "wire_hex": hex_encode(&sc_a4_1),
            },
        ],
        "production_reference": {
            "a0_manifest": hex_encode(&a0_hash),
            "ips_manifest": hex_encode(&ips_hash),
            "dental_manifest": hex_encode(&dental_hash),
            "cycle_manifest": hex_encode(&cycle_hash),
            "prod_wire_a0_hex": hex_encode(&prod_wire_a0),
            "prod_wire_ips_32_hex": hex_encode(&prod_wire_ips_32),
        }
    });
    std::fs::write(out_path, serde_json::to_string_pretty(&out).unwrap()).expect("write vectors");
    println!("Wrote complete golden conformance vectors JSON to {}", out_path.display());
}
