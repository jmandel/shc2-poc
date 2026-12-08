//! Pure-Rust tiny `TPK2` v2 terminology pack builder for ECG MDC/LOINC/SNOMED/UCUM codes.
//!
//! Stacked ahead of Tier-1 `tho-7.5.0.tpk.br` via Hook 2 (`TerminologyPackHook`).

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

fn build_local_tpk2(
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
    sys_sorted.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));

    let mut total_concepts = 0u32;
    for (_, list) in &sys_sorted {
        total_concepts += list.len() as u32;
    }

    let mut buf: Vec<u8> = Vec::with_capacity(2048);
    buf.resize(TPK2_HEADER_SIZE, 0);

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

        let dir_pos = systems_dir_off + sid * TPK2_SYS_DIR_ENTRY_SIZE;
        let mut entry = Vec::with_capacity(TPK2_SYS_DIR_ENTRY_SIZE);
        push_u32_le(&mut entry, uri_off);
        push_u16_le(&mut entry, uri_len);
        push_u16_le(&mut entry, 0);
        push_u32_le(&mut entry, base_ordinal);
        push_u32_le(&mut entry, concept_count);
        push_u32_le(&mut entry, block_count);
        push_u32_le(&mut entry, block_offsets_off);
        push_u32_le(&mut entry, block_data_off);
        buf[dir_pos..dir_pos + TPK2_SYS_DIR_ENTRY_SIZE].copy_from_slice(&entry);

        base_ordinal += concept_count;
    }

    buf[0..4].copy_from_slice(TPK2_MAGIC);
    buf[4] = TPK2_FORMAT_VERSION;
    buf[5] = 0;
    buf[6..8].copy_from_slice(&block_size.to_le_bytes());
    buf[8..12].copy_from_slice(&(sys_count as u32).to_le_bytes());
    buf[12..16].copy_from_slice(&total_concepts.to_le_bytes());
    buf[16..20].copy_from_slice(&(systems_dir_off as u32).to_le_bytes());
    buf[20..24].copy_from_slice(&(uri_order_off as u32).to_le_bytes());

    Tpk2Pack::from_bytes(buf)
}

/// Build the tiny ~35-code ECG MDC/LOINC/SNOMED/UCUM local `TPK2` pack.
pub fn build_ecg_tpk2() -> Result<Tpk2Pack> {
    build_local_tpk2(
        "shc2-ecg-strip-local",
        "3.0.0",
        &[
            (
                "urn:iso:std:iso:11073:10101",
                &[
                    ("131329", "MDC_ECG_ELEC_POTL_I"),
                    ("131330", "MDC_ECG_ELEC_POTL_II"),
                    ("131389", "MDC_ECG_ELEC_POTL_III"),
                    ("131390", "MDC_ECG_ELEC_POTL_AVR"),
                    ("131391", "MDC_ECG_ELEC_POTL_AVL"),
                    ("131392", "MDC_ECG_ELEC_POTL_AVF"),
                    ("131331", "MDC_ECG_ELEC_POTL_V1"),
                    ("131332", "MDC_ECG_ELEC_POTL_V2"),
                    ("131333", "MDC_ECG_ELEC_POTL_V3"),
                    ("131334", "MDC_ECG_ELEC_POTL_V4"),
                    ("131335", "MDC_ECG_ELEC_POTL_V5"),
                    ("131336", "MDC_ECG_ELEC_POTL_V6"),
                    ("131339", "MDC_ECG_ELEC_POTL_V3R"),
                    ("131340", "MDC_ECG_ELEC_POTL_V4R"),
                    ("131341", "MDC_ECG_ELEC_POTL_V5R"),
                    ("131346", "MDC_ECG_ELEC_POTL_V7"),
                    ("131347", "MDC_ECG_ELEC_POTL_V8"),
                    ("131348", "MDC_ECG_ELEC_POTL_V9"),
                ],
            ),
            (
                "http://loinc.org",
                &[
                    ("8601-7", "EKG impression"),
                    ("11524-6", "EKG study"),
                    ("8867-4", "Heart rate"),
                    ("8625-6", "P-R Interval"),
                    ("8633-0", "QRS duration"),
                    ("8634-8", "Q-T interval"),
                    ("8636-3", "Q-T interval corrected"),
                    ("34534-8", "12 lead EKG panel"),
                ],
            ),
            (
                "http://snomed.info/sct",
                &[
                    ("426783006", "ECG: sinus rhythm"),
                    ("49436004", "Atrial fibrillation"),
                    ("426749004", "ECG: atrial fibrillation"),
                    ("251173003", "Ventricular bigeminy"),
                    ("164909002", "Left bundle branch block"),
                    ("25569003", "Ventricular tachycardia"),
                    ("270492004", "First degree atrioventricular block"),
                    ("401303003", "Acute ST segment elevation myocardial infarction"),
                    ("54329005", "Acute myocardial infarction"),
                ],
            ),
            (
                "http://unitsofmeasure.org",
                &[("mV", "mV"), ("uV", "uV"), ("ms", "ms"), ("/min", "/min")],
            ),
            (
                "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
                &[(
                    "codec-derived",
                    "Derived by codec from leads I and II via Einthoven/Goldberger equations",
                )],
            ),
        ],
    )
}
