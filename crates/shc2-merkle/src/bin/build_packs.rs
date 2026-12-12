//! CLI tool to compile HL7 FHIR R4 + THO/Big-4 + zero-leakage domain packs into a
//! content-addressed SHA-256 `MKV1` object directory and report `.br` object sizes + manifest hashes.
//!
//! Usage:
//!   cargo run --release --features pack-builder --bin build_packs -- [out_dir] [repo_root]

use serde_json::json;
use shc2_merkle::pack_builder::build_packs;
use shc2_merkle::{hex_encode, MerkleStore};
use std::collections::BTreeMap;
use std::path::PathBuf;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let out_dir = args
        .get(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp/shc2-merkle-store"));
    let repo_root = args
        .get(2)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."));

    let objects_dir = out_dir.join("objects");
    let mut store = MerkleStore::open_dir(&objects_dir).expect("open MerkleStore dir");
    let sources = args
        .get(3)
        .map(PathBuf::from)
        .unwrap_or_else(|| repo_root.join("packs"));
    let built = build_packs(&mut store, &repo_root, &sources).expect("build_packs");

    println!("=== SHC2 Merkle-v1 Content-Addressed Pack Store ===");
    println!("Objects dir : {}", objects_dir.display());
    println!();
    println!("Shared Atomic Base Objects (MKV1 Brotli-compressed on disk):");
    let mut shared_total = 0usize;
    for (label, hash) in &built.shared_objects {
        let sz = store.object_size(hash).expect("size");
        shared_total += sz;
        println!(
            "  {:<28} {:>9} B ({:>7.2} KB)  {}",
            label,
            sz,
            sz as f64 / 1024.0,
            hex_encode(hash)
        );
    }
    println!(
        "  {:<28} {:>9} B ({:>7.2} KB)",
        "TOTAL SHARED",
        shared_total,
        shared_total as f64 / 1024.0
    );
    println!();

    println!("Flat Domain Manifests (delta objects over shared atomic CodeSystems):");
    let mut manifest_index = BTreeMap::new();
    manifest_index.insert("a0_baseline".to_owned(), hex_encode(&built.a0_baseline));

    let mut overlay_map = BTreeMap::new();

    for (domain, hash) in &built.manifests {
        let h_hex = hex_encode(hash);
        manifest_index.insert(domain.clone(), h_hex.clone());
        let mut overlay_bytes = 0usize;
        let mut obj_entries = Vec::new();
        println!("  [{}] manifest = {}", domain, h_hex);
        if let Some(objs) = built.overlay_objects.get(domain) {
            for &(label, oh) in objs {
                let sz = store.object_size(&oh).expect("size");
                overlay_bytes += sz;
                obj_entries.push(json!({
                    "label": label,
                    "bytes": sz,
                    "hash": hex_encode(&oh),
                }));
                println!(
                    "      {:<20} {:>8} B ({:>6.2} KB)  {}",
                    label,
                    sz,
                    sz as f64 / 1024.0,
                    hex_encode(&oh)
                );
            }
        }
        println!(
            "      {:<20} {:>8} B ({:>6.2} KB)",
            "OVERLAY TOTAL",
            overlay_bytes,
            overlay_bytes as f64 / 1024.0
        );
        overlay_map.insert(
            domain.clone(),
            json!({
                "bytes": overlay_bytes,
                "kb": (overlay_bytes as f64 / 1024.0 * 100.0).round() / 100.0,
                "objects": obj_entries,
            }),
        );
    }

    // Verify every flat manifest resolves cleanly from a cold store on disk!
    let mut cold = MerkleStore::open_dir(&objects_dir).expect("open cold store");
    let mut vocab_stats = BTreeMap::new();
    for (domain, hash) in &built.manifests {
        let resolved = cold.resolve_manifest(*hash).expect("cold resolve_manifest");
        // What the Pack's vocabulary pieces hold, for the site's Pack pages.
        let with_codes: Vec<u32> = resolved
            .vocab
            .systems
            .iter()
            .map(|s| s.total_count())
            .filter(|&n| n > 0)
            .collect();
        vocab_stats.insert(
            domain.clone(),
            json!({
                "codes": with_codes.iter().map(|&n| u64::from(n)).sum::<u64>(),
                "systems": with_codes.len(),
            }),
        );
        println!(
            "  [cold-verify] {:<18} id={:<22} types={} systems={} tables={} predictions={}",
            domain,
            resolved.manifest_id,
            resolved.schema.obj.types.len(),
            resolved.vocab.systems.len(),
            resolved.tables.len(),
            resolved.view.as_ref().map_or(0, |v| v.predictions.len()),
        );
    }

    let index_json = json!({
        "objects_dir": "objects",
        "shared_bytes": shared_total,
        "shared_kb": (shared_total as f64 / 1024.0 * 100.0).round() / 100.0,
        "manifests": manifest_index,
        "overlays": overlay_map,
        "vocab": vocab_stats,
    });
    let index_path = out_dir.join("manifests.json");
    std::fs::write(
        &index_path,
        serde_json::to_string_pretty(&index_json).unwrap(),
    )
    .expect("write manifests.json");
    println!();
    println!("Wrote index : {}", index_path.display());
}
