//! Pure-Rust compact `TPK2` v2 terminology pack builder for `growth-chart` v3.
//!
//! Stacked ahead of Tier-1 `tho-7.5.0.tpk.br` via Hook 2 (`TerminologyPackHook`) so
//! pediatric growth LOINC, UCUM, SNOMED CT, observation-category, and growth-chart
//! concepts receive low 1-byte ordinals in both closed-profile and open-world bundles.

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

/// Build the domain-local `TPK2` v2 pack for `growth-chart` (~60 pediatric growth concepts).
pub fn build_growth_chart_tpk2() -> Result<Tpk2Pack> {
    build_local_tpk2(
        "shc2-growth-chart-local",
        "3.0.0",
        &[
            (
                "http://loinc.org",
                vec![
                    ("8302-2", "Body height"),
                    ("8306-3", "Body height --lying"),
                    ("8308-9", "Body height --standing"),
                    ("3137-7", "Body height Measured"),
                    ("3138-5", "Body height Stated"),
                    ("29463-7", "Body weight"),
                    ("3141-9", "Body weight Measured"),
                    ("8339-4", "Birth weight Measured"),
                    ("89269-5", "Body height Measured --at birth"),
                    ("39156-5", "Body mass index (BMI) [Ratio]"),
                    ("59576-9", "Body mass index (BMI) [Percentile] Per age and sex"),
                    ("77606-2", "Weight-for-length Per age and sex"),
                    ("9843-4", "Head Occipital-frontal circumference"),
                    ("8287-5", "Head Occipital-frontal circumference by Tape measure"),
                    ("8289-1", "Head Occipital-frontal circumference Percentile"),
                    ("76516-4", "Gestational age--at birth"),
                    ("18185-9", "Gestational age"),
                    ("11884-4", "Gestational age Estimated"),
                    ("85151-9", "XR Bone age"),
                    ("37362-1", "Bone age"),
                    (
                        "85353-1",
                        "Vital signs, weight, height, head circumference, oxygen saturation and BMI panel",
                    ),
                    ("8277-6", "Body surface area"),
                    ("56086-2", "Chest Circumference"),
                    ("56072-2", "Circumference Mid upper arm - right"),
                    ("8280-0", "Waist Circumference at umbilicus by Tape measure"),
                ],
            ),
            (
                "http://unitsofmeasure.org",
                vec![
                    ("cm", "cm"),
                    ("kg", "kg"),
                    ("g", "g"),
                    ("kg/m2", "kg/m2"),
                    ("mo", "mo"),
                    ("wk", "wk"),
                    ("d", "d"),
                    ("a", "yr"),
                    ("m", "m"),
                    ("%", "%"),
                    ("[in_i]", "in"),
                    ("[lb_av]", "lb"),
                    ("[oz_av]", "oz"),
                ],
            ),
            (
                "http://terminology.hl7.org/CodeSystem/observation-category",
                vec![
                    ("vital-signs", "Vital Signs"),
                    ("exam", "Exam"),
                    ("imaging", "Imaging"),
                    ("laboratory", "Laboratory"),
                    ("survey", "Survey"),
                ],
            ),
            (
                "https://lab.smarthealth.cards/CodeSystem/growth-chart",
                vec![("mid-parental-height", "Mid-parental target height")],
            ),
            (
                "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
                vec![(
                    "codec-derived",
                    "Computed deterministically by WASM codec from height and weight",
                )],
            ),
            (
                "http://snomed.info/sct",
                vec![
                    ("248333004", "Standing height"),
                    ("248334005", "Length of body"),
                    ("27113001", "Body weight"),
                    ("363812007", "Head circumference"),
                    ("60621009", "Body mass index"),
                    ("57036006", "Fetal gestational age"),
                    ("412726003", "Length of gestation at birth"),
                    ("258319002", "Bone age"),
                ],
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
