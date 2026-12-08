//! Pure-Rust tiny `TPK2` v2 terminology pack builder for CGM LOINC/UCUM/provenance codes.
//!
//! Stacked ahead of Tier-1 `tho-7.5.0.tpk.br` via Hook 2 (`TerminologyPackHook`) so CGM LOINCs
//! and UCUM units receive low 1-byte ordinals in both closed-profile and open-world bundles.

use alloc::vec::Vec;
use shc2_fhir_engine::tpk2::{
    Tpk2Pack, TPK2_DISP_NONE, TPK2_DISP_PT_ONLY, TPK2_FORMAT_VERSION, TPK2_HEADER_SIZE,
    TPK2_MAGIC, TPK2_SYS_DIR_ENTRY_SIZE,
};
use shc2_fhir_engine::Result;

fn push_uvar(out: &mut Vec<u8>, mut v: usize) {
    loop {
        let mut b = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
        }
        out.push(b);
        if v == 0 {
            break;
        }
    }
}

fn push_u16_le(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn push_u32_le(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

/// Build an uncompressed `TPK2` v2 pack from `(system_uri, &[(code, display)])` slices.
/// Systems and concepts within each system are sorted deterministically by UTF-8 byte order.
pub fn build_local_tpk2(
    pack_name: &str,
    pack_version: &str,
    systems: &[(&str, &[(&str, &str)])],
) -> Result<Tpk2Pack> {
    let block_size: u16 = 64;
    let mut sys_sorted: Vec<(&str, Vec<(&str, &str)>)> = Vec::with_capacity(systems.len());
    for &(uri, entries) in systems {
        let mut list: Vec<(&str, &str)> = entries.to_vec();
        list.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        list.dedup_by(|a, b| a.0 == b.0);
        sys_sorted.push((uri, list));
    }
    // Sort systems by URI byte order so `uri_order` is identity `0..S`
    sys_sorted.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));

    let mut total_concepts = 0u32;
    for (_, list) in &sys_sorted {
        total_concepts += list.len() as u32;
    }

    // Reserve header (24 bytes)
    let mut buf: Vec<u8> = Vec::with_capacity(2048);
    buf.resize(TPK2_HEADER_SIZE, 0);

    // Pack metadata strings immediately after header
    push_uvar(&mut buf, pack_name.len());
    buf.extend_from_slice(pack_name.as_bytes());
    push_uvar(&mut buf, pack_version.len());
    buf.extend_from_slice(pack_version.as_bytes());

    let sys_count = sys_sorted.len();
    let systems_dir_off = buf.len();
    buf.resize(systems_dir_off + sys_count * TPK2_SYS_DIR_ENTRY_SIZE, 0);

    let uri_order_off = buf.len();
    for sid in 0..sys_count {
        push_u32_le(&mut buf, sid as u32);
    }

    let mut base_ordinal = 0u32;
    for (sid, (uri, list)) in sys_sorted.iter().enumerate() {
        let uri_off = buf.len() as u32;
        let uri_len = uri.len() as u16;
        buf.extend_from_slice(uri.as_bytes());

        let concept_count = list.len() as u32;
        let bs = block_size as usize;
        let block_count = if list.is_empty() {
            0
        } else {
            list.len().div_ceil(bs)
        } as u32;

        let block_offsets_off = buf.len() as u32;
        buf.resize(buf.len() + (block_count as usize) * 4, 0);
        let block_data_off = buf.len() as u32;

        for blk in 0..(block_count as usize) {
            let rel = (buf.len() as u32) - block_data_off;
            let bo_pos = (block_offsets_off as usize) + blk * 4;
            buf[bo_pos..bo_pos + 4].copy_from_slice(&rel.to_le_bytes());

            let start = blk * bs;
            let end = (start + bs).min(list.len());
            let slice = &list[start..end];

            // Front-coded codes
            let mut prev: &[u8] = &[];
            for &(code, _) in slice {
                let cb = code.as_bytes();
                let mut shared = 0usize;
                let max_shared = prev.len().min(cb.len()).min(255);
                while shared < max_shared && prev[shared] == cb[shared] {
                    shared += 1;
                }
                let suf = &cb[shared..];
                buf.push(shared as u8);
                push_uvar(&mut buf, suf.len());
                buf.extend_from_slice(suf);
                prev = cb;
            }
            // Displays
            for &(_, disp) in slice {
                if disp.is_empty() {
                    buf.push(TPK2_DISP_NONE);
                } else {
                    buf.push(TPK2_DISP_PT_ONLY);
                    push_uvar(&mut buf, disp.len());
                    buf.extend_from_slice(disp.as_bytes());
                }
            }
        }

        // Write SystemDirEntry (28 bytes)
        let dir_pos = systems_dir_off + sid * TPK2_SYS_DIR_ENTRY_SIZE;
        let mut entry = Vec::with_capacity(TPK2_SYS_DIR_ENTRY_SIZE);
        push_u32_le(&mut entry, uri_off);
        push_u16_le(&mut entry, uri_len);
        push_u16_le(&mut entry, 0); // reserved
        push_u32_le(&mut entry, base_ordinal);
        push_u32_le(&mut entry, concept_count);
        push_u32_le(&mut entry, block_count);
        push_u32_le(&mut entry, block_offsets_off);
        push_u32_le(&mut entry, block_data_off);
        buf[dir_pos..dir_pos + TPK2_SYS_DIR_ENTRY_SIZE].copy_from_slice(&entry);

        base_ordinal += concept_count;
    }

    // Write 24-byte header
    buf[0..4].copy_from_slice(TPK2_MAGIC);
    buf[4] = TPK2_FORMAT_VERSION;
    buf[5] = 0; // flags
    buf[6..8].copy_from_slice(&block_size.to_le_bytes());
    buf[8..12].copy_from_slice(&(sys_count as u32).to_le_bytes());
    buf[12..16].copy_from_slice(&total_concepts.to_le_bytes());
    buf[16..20].copy_from_slice(&(systems_dir_off as u32).to_le_bytes());
    buf[20..24].copy_from_slice(&(uri_order_off as u32).to_le_bytes());

    Tpk2Pack::from_bytes(buf)
}

/// Build the tiny ~25-code CGM LOINC/UCUM/provenance local `TPK2` pack.
pub fn build_cgm_tpk2() -> Result<Tpk2Pack> {
    build_local_tpk2(
        "shc2-cgm-agp-local",
        "3.0.0",
        &[
            (
                "http://loinc.org",
                &[
                    ("99504-3", "Glucose [Mass/volume] in Interstitial fluid"),
                    ("105272-9", "Glucose [Moles/volume] in Interstitial fluid"),
                    ("14745-4", "Glucose [Moles/volume] in Interstitial fluid"),
                    (
                        "107931-8",
                        "Continuous glucose monitoring summary panel - Reporting Period",
                    ),
                    (
                        "97507-8",
                        "Average glucose [Mass/volume] in Interstitial fluid during Reporting Period",
                    ),
                    (
                        "105273-7",
                        "Average glucose [Moles/volume] in Interstitial fluid during Reporting Period",
                    ),
                    (
                        "97508-6",
                        "Average glucose [Moles/volume] in Interstitial fluid during Reporting Period",
                    ),
                    (
                        "106793-3",
                        "Continuous glucose monitoring time in ranges panel",
                    ),
                    (
                        "104642-4",
                        "Time below range, very low in Reporting Period Interstitial fluid by calculation",
                    ),
                    (
                        "104641-6",
                        "Time below range, low in Reporting Period Interstitial fluid by calculation",
                    ),
                    (
                        "97510-2",
                        "Glucose measurements in range out of Total glucose measurements during reporting period",
                    ),
                    (
                        "104640-8",
                        "Time above range, high in Reporting Period Interstitial fluid by calculation",
                    ),
                    (
                        "104639-0",
                        "Time above range, very high in Reporting Period Interstitial fluid by calculation",
                    ),
                    ("97506-0", "Glucose management indicator"),
                    (
                        "104638-2",
                        "Glucose standard deviation/Glucose mean in Reporting Period Interstitial fluid by calculation",
                    ),
                    (
                        "104636-6",
                        "Days continuous glucose monitor device worn [#] Reporting Period Estimated",
                    ),
                    (
                        "104637-4",
                        "Percentage of time continuous glucose monitor device worn Reporting Period Calculated",
                    ),
                    (
                        "41653-7",
                        "Glucose [Mass/volume] in Capillary blood by Glucometer",
                    ),
                    ("2339-0", "Glucose [Mass/volume] in Blood"),
                    ("2345-7", "Glucose [Mass/volume] in Serum or Plasma"),
                    ("15074-8", "Glucose [Moles/volume] in Blood"),
                ],
            ),
            (
                "http://unitsofmeasure.org",
                &[
                    ("mg/dL", "mg/dl"),
                    ("mmol/L", "mmol/L"),
                    ("%", "%"),
                    ("d", "days"),
                ],
            ),
            (
                "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
                &[(
                    "codec-derived",
                    "Computed deterministically by WASM codec from raw CGM readings",
                )],
            ),
        ],
    )
}
