//! Pure-Rust compact `TPK2` v2 terminology pack builder for `bp-smbp` v3.
//!
//! Stacked ahead of Tier-1 `tho-7.5.0.tpk.br` via Hook 2 (`TerminologyPackHook`) so
//! CardX Hypertension Management / SMBP LOINC, UCUM, SNOMED CT, ISO 11073 PHD,
//! observation-category, observation-interpretation, and `bp-smbp` concepts receive
//! low 1-byte ordinals in both closed-profile and open-world bundles.

use alloc::vec;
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
    systems: &[(&str, Vec<(&str, &str)>)],
) -> Result<Tpk2Pack> {
    let block_size: u16 = 64;
    let mut sys_sorted: Vec<(&str, Vec<(&str, &str)>)> = Vec::with_capacity(systems.len());
    for (uri, entries) in systems {
        let mut list: Vec<(&str, &str)> = entries.clone();
        list.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        list.dedup_by(|a, b| a.0 == b.0);
        sys_sorted.push((*uri, list));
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

/// Build the domain-local `TPK2` v2 pack for `bp-smbp` (~55 CardX HTN / SMBP concepts).
pub fn build_bp_smbp_tpk2() -> Result<Tpk2Pack> {
    build_local_tpk2(
        "shc2-bp-smbp-local",
        "3.0.0",
        &[
            (
                "http://loinc.org",
                vec![
                    ("85354-9", "Blood pressure panel with all children optional"),
                    ("55284-4", "Blood pressure systolic and diastolic"),
                    ("96607-7", "Blood pressure panel mean systolic and mean diastolic"),
                    ("8480-6", "Systolic blood pressure"),
                    ("96608-5", "Systolic blood pressure mean"),
                    ("8462-4", "Diastolic blood pressure"),
                    ("96609-3", "Diastolic blood pressure mean"),
                    ("8478-0", "Mean blood pressure"),
                    ("8867-4", "Heart rate"),
                    ("8361-8", "Bdy position with respect to gravity"),
                    ("8358-4", "Blood pressure device Cuff size"),
                    ("8357-6", "Blood pressure method"),
                    ("41904-4", "Blood pressure measurement site"),
                    ("8459-0", "Systolic blood pressure--sitting"),
                    ("8453-3", "Diastolic blood pressure--sitting"),
                    ("8460-8", "Systolic blood pressure--standing"),
                    ("8454-1", "Diastolic blood pressure--standing"),
                    ("8461-6", "Systolic blood pressure--supine"),
                    ("8455-8", "Diastolic blood pressure--supine"),
                ],
            ),
            (
                "http://unitsofmeasure.org",
                vec![
                    ("mm[Hg]", "mmHg"),
                    ("/min", "/min"),
                    ("{beats}/min", "beats/min"),
                    ("cm", "cm"),
                    ("kg", "kg"),
                    ("%", "%"),
                ],
            ),
            (
                "http://snomed.info/sct",
                vec![
                    ("368208006", "Left upper arm structure"),
                    ("368209003", "Right upper arm structure"),
                    ("33586001", "Sitting position"),
                    ("10904000", "Orthostatic body position"),
                    ("40199007", "Supine body position"),
                    ("102536004", "Left lateral decubitus position"),
                    ("5951000", "Left wrist region"),
                    ("706689003", "Thigh blood pressure cuff"),
                    ("37931006", "Auscultation"),
                    ("258083009", "Visual estimation"),
                    ("75367002", "Blood pressure"),
                    ("38341003", "Hypertensive disorder, systemic arterial"),
                    ("48146000", "Diastolic hypertension"),
                    ("56218007", "Systolic hypertension"),
                    ("398254007", "Pre-eclampsia"),
                ],
            ),
            (
                "http://terminology.hl7.org/CodeSystem/observation-category",
                vec![
                    ("vital-signs", "Vital Signs"),
                    ("exam", "Exam"),
                    ("survey", "Survey"),
                ],
            ),
            (
                "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
                vec![
                    ("N", "Normal"),
                    ("A", "Abnormal"),
                    ("H", "High"),
                    ("HH", "Critical high"),
                    ("L", "Low"),
                    ("LL", "Critical low"),
                ],
            ),
            (
                "https://lab.smarthealth.cards/CodeSystem/bp-smbp",
                vec![
                    ("acc-aha-2017-bp-category", "ACC/AHA 2017 Blood Pressure Category"),
                    ("normal", "Normal"),
                    ("elevated", "Elevated"),
                    ("stage-1-hypertension", "Stage 1 Hypertension"),
                    ("stage-2-hypertension", "Stage 2 Hypertension"),
                    ("hypertensive-crisis", "Hypertensive Crisis"),
                    ("cuff-pediatric", "Pediatric"),
                    ("cuff-small", "Small adult"),
                    ("cuff-standard", "Standard adult"),
                    ("cuff-large", "Large adult"),
                    ("cuff-xl", "Extra-large adult"),
                    ("irregular-pulse", "Irregular pulse detected"),
                ],
            ),
            (
                "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
                vec![(
                    "codec-derived",
                    "Computed deterministically by WASM codec from raw home BP readings",
                )],
            ),
            (
                "urn:iso:std:iso:11073:10101",
                vec![("528391", "MDC_DEV_SPEC_PROFILE_BP")],
            ),
            (
                "http://hl7.org/fhir/administrative-gender",
                vec![
                    ("male", "Male"),
                    ("female", "Female"),
                    ("other", "Other"),
                    ("unknown", "Unknown"),
                ],
            ),
        ],
    )
}
