//! Pure-Rust compact `TPK2` v2 terminology pack builder for `genetic-pedigree` v3.
//!
//! Stacked ahead of Tier-1 `tho-7.5.0.tpk.br` via Hook 2 (`TerminologyPackHook`) so
//! CG Genomics LOINC, HGNC ACMG genes, SNOMED CT hereditary conditions, HL7 v3-RoleCode
//! family relationships, and pedigree variant statuses receive low 1-byte ordinals in both
//! closed-profile and open-world bundles.

use alloc::vec::Vec;

use shc2_fhir_engine::tpk2::{
    Tpk2Pack, TPK2_DISP_NONE, TPK2_DISP_PT_ONLY, TPK2_FORMAT_VERSION, TPK2_HEADER_SIZE,
    TPK2_MAGIC, TPK2_SYS_DIR_ENTRY_SIZE,
};
use shc2_fhir_engine::Result;

use crate::tables::{
    CONDITIONS, COND_CLIN_CODES, COND_CLIN_DISPLAYS, COND_OTHER, GENES, RELATIONS, SEX_DISPLAYS,
    SEX_NAMES, VARIANT_STATUSES,
};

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

    let mut buf: Vec<u8> = Vec::with_capacity(4096);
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

/// Build the domain-local `TPK2` v2 pack for `genetic-pedigree` (~115 concepts, 1-byte ordinals).
pub fn build_pedigree_tpk2() -> Result<Tpk2Pack> {
    let mut roles: Vec<(&str, &str)> = RELATIONS
        .iter()
        .map(|r| (r.role_code, r.role_display))
        .collect();
    // Extra common HL7 v3-RoleCode values for open-world FamilyMemberHistory bundles
    roles.extend_from_slice(&[
        ("NMTH", "natural mother"),
        ("NFTH", "natural father"),
        ("GRNDDAU", "granddaughter"),
        ("GRNDSON", "grandson"),
        ("STPMTH", "stepmother"),
        ("STPFTH", "stepfather"),
    ]);

    let sexes: Vec<(&str, &str)> = SEX_NAMES
        .iter()
        .zip(SEX_DISPLAYS.iter())
        .map(|(&c, &d)| (c, d))
        .collect();

    let snomeds: Vec<(&str, &str)> = CONDITIONS[..COND_OTHER as usize]
        .iter()
        .map(|c| (c.snomed_code, c.snomed_display))
        .collect();

    let genes: Vec<(&str, &str)> = GENES.iter().map(|g| (g.hgnc_id, g.symbol)).collect();

    let mut loincs: Vec<(&str, &str)> = alloc::vec![
        ("69548-6", "Genetic variant assessment"),
        ("48018-6", "Gene studied [ID]"),
        ("53037-8", "Genetic variation clinical significance [Imp]"),
        ("81252-9", "Discrete genetic variant"),
        ("48004-6", "DNA change (c.HGVS)"),
        ("48005-3", "Amino acid change (p.HGVS)"),
        ("48002-0", "Genomic source class [Type]"),
        ("53034-5", "Allelic state"),
        ("LA9633-4", "Present"),
        ("LA9634-2", "Absent"),
        ("LA26331-1", "Conflicting interpretations of pathogenicity"),
    ];
    let mut ped_statuses: Vec<(&str, &str)> = Vec::new();
    for st in &VARIANT_STATUSES {
        if st.system == "http://loinc.org" {
            loincs.push((st.code, st.display));
        } else {
            ped_statuses.push((st.code, st.display));
        }
    }

    let cond_clin: Vec<(&str, &str)> = COND_CLIN_CODES
        .iter()
        .zip(COND_CLIN_DISPLAYS.iter())
        .map(|(&c, &d)| (c, d))
        .collect();

    build_local_tpk2(
        "shc2-genetic-pedigree-local",
        "3.0.0",
        &[
            ("http://terminology.hl7.org/CodeSystem/v3-RoleCode", roles),
            ("http://hl7.org/fhir/administrative-gender", sexes),
            ("http://snomed.info/sct", snomeds),
            ("http://www.genenames.org/geneId", genes),
            ("http://loinc.org", loincs),
            (
                "https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status",
                ped_statuses,
            ),
            (
                "http://terminology.hl7.org/CodeSystem/condition-clinical",
                cond_clin,
            ),
            (
                "http://terminology.hl7.org/CodeSystem/condition-ver-status",
                alloc::vec![("confirmed", "Confirmed")],
            ),
            (
                "http://terminology.hl7.org/CodeSystem/observation-category",
                alloc::vec![("laboratory", "Laboratory")],
            ),
            (
                "http://terminology.hl7.org/CodeSystem/v2-0074",
                alloc::vec![("GE", "Genetics")],
            ),
            (
                "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs",
                alloc::vec![
                    ("diagnostic-implication", "Diagnostic Implication"),
                    ("therapeutic-implication", "Therapeutic Implication"),
                ],
            ),
        ],
    )
}
