//! Pure-Rust compact `TPK2` v2 terminology pack builder for `cied-implant` v3.
//!
//! Stacked ahead of Tier-1 `tho-7.5.0.tpk.br` via Hook 2 (`TerminologyPackHook`) so
//! IEEE 11073-10103 MDC, CardX CIED, SNOMED CT device/lead/site, and LOINC cardiac
//! concepts receive low 1-byte uvarint ordinals in both closed-profile and open-world bundles.

use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::tpk2::{
    Tpk2Pack, TPK2_DISP_NONE, TPK2_DISP_PT_ONLY, TPK2_FORMAT_VERSION, TPK2_HEADER_SIZE,
    TPK2_MAGIC, TPK2_SYS_DIR_ENTRY_SIZE,
};
use shc2_fhir_engine::Result;

use crate::tables::*;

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

/// Build the domain-local `TPK2` v2 pack for `cied-implant` (~95 CIED/CardX/MDC/SNOMED/LOINC terms).
pub fn build_cied_tpk2() -> Result<Tpk2Pack> {
    let mut snomeds: Vec<(&str, &str)> = DEVICE_TYPES.iter().map(|s| (s.code, s.display)).collect();
    snomeds.extend_from_slice(&[
        ("363698007", "Finding site"),
        ("78904004", "Chest wall structure"),
        ("818983003", "Abdomen"),
        ("53085002", "Right cardiac ventricular structure"),
        ("360129009", "Cardiac pacemaker lead"),
        ("705939002", "Internal defibrillator electrode"),
    ]);

    let mut mdcs: Vec<(&str, &str)> = vec![
        ("720901", "MDC_IDC_DEV_IMPLANT_DT"),
        ("720964", "MDC_IDC_LEAD_IMPLANT_DT"),
        ("720965", "MDC_IDC_LEAD_POLARITY_TYPE"),
        ("720966", "MDC_IDC_LEAD_LOCATION"),
        ("720970", "MDC_IDC_LEAD_CONNECTION_STATUS"),
        ("721280", "MDC_IDC_MSMT_BATTERY_STATUS"),
        ("721472", "MDC_IDC_MSMT_BATTERY_REMAINING_LONGEVITY"),
        ("721536", "MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE"),
        ("729472", "MDC_IDC_SET_MAGNET_RESP"),
        ("730752", "MDC_IDC_SET_BRADY_MODE"),
        ("730880", "MDC_IDC_SET_BRADY_LOWRATE"),
        ("731136", "MDC_IDC_SET_BRADY_MAX_TRACKING_RATE"),
        ("731200", "MDC_IDC_SET_BRADY_MAX_SENSOR_RATE"),
        ("737696", "MDC_IDC_STAT_AT_BURDEN_PERCENT"),
        ("737824", "MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT"),
        ("722432", "MDC_IDC_MSMT_LEADCHNL_RA_IMPEDANCE_VALUE"),
        ("722176", "MDC_IDC_MSMT_LEADCHNL_RA_PACING_THRESHOLD_AMPLITUDE"),
        ("722051", "MDC_IDC_MSMT_LEADCHNL_RA_SENSING_INTR_AMPL_MEAN"),
        ("722433", "MDC_IDC_MSMT_LEADCHNL_RV_IMPEDANCE_VALUE"),
        ("722177", "MDC_IDC_MSMT_LEADCHNL_RV_PACING_THRESHOLD_AMPLITUDE"),
        ("722055", "MDC_IDC_MSMT_LEADCHNL_RV_SENSING_INTR_AMPL_MEAN"),
        ("722435", "MDC_IDC_MSMT_LEADCHNL_LV_IMPEDANCE_VALUE"),
        ("722179", "MDC_IDC_MSMT_LEADCHNL_LV_PACING_THRESHOLD_AMPLITUDE"),
        ("722063", "MDC_IDC_MSMT_LEADCHNL_LV_SENSING_INTR_AMPL_MEAN"),
        ("722436", "MDC_IDC_MSMT_LEADCHNL_MIXED_IMPEDANCE_VALUE"),
        ("722180", "MDC_IDC_MSMT_LEADCHNL_MIXED_PACING_THRESHOLD_AMPLITUDE"),
        ("722067", "MDC_IDC_MSMT_LEADCHNL_MIXED_SENSING_INTR_AMPL_MEAN"),
    ];
    for c in CHAMBERS.iter().chain(LEAD_STATUSES.iter()).chain(POLARITIES.iter()).chain(PACING_MODES.iter()).chain(BATTERY_STATUSES.iter()) {
        if c.system == SYS_MDC {
            mdcs.push((c.code, c.display));
        }
    }

    let mut cieds: Vec<(&str, &str)> = vec![
        ("mri-safety-status", "MRI safety status"),
        ("mri-max-static-field", "Maximum static magnetic field strength"),
        ("mri-whole-body-allowed", "Whole-body MRI scan allowed"),
        ("mri-max-whole-body-sar", "Maximum whole-body SAR"),
        ("mri-mode-required", "MRI programming mode required"),
        ("mri-abandoned-leads-present", "Abandoned leads present"),
        ("vt-detection-zone-rate", "VT detection zone rate"),
        ("vf-detection-zone-rate", "VF detection zone rate"),
        ("pacemaker-dependent", "Pacemaker dependent"),
        ("lead-channel-measurements", "Lead channel electrical measurements"),
        ("lead-impedance", "Lead impedance"),
        ("lead-pacing-threshold", "Pacing capture threshold"),
        ("lead-sensing-amplitude", "Intrinsic sensing amplitude"),
        ("lead-function-sensing-only", "Sensing-only lead"),
    ];
    for s in &IMPLANT_SITES {
        cieds.push((s.code2, s.disp2));
    }
    for c in MRI_STATUSES
        .iter()
        .chain(CHAMBERS.iter())
        .chain(LEAD_STATUSES.iter())
        .chain(POLARITIES.iter())
        .chain(PACING_MODES.iter())
        .chain(MAGNET_RESPONSES.iter())
    {
        if c.system == SYS_CIED {
            cieds.push((c.code, c.display));
        }
    }

    let obs_cat = vec![
        ("procedure", "Procedure"),
        ("exam", "Exam"),
        ("vital-signs", "Vital Signs"),
        ("laboratory", "Laboratory"),
    ];

    let loinc = vec![
        ("18745-0", "Cardiac electrophysiology study"),
        ("11524-6", "EKG study"),
        ("8867-4", "Heart rate"),
    ];

    build_local_tpk2(
        "shc2-cied-implant-local",
        "3.0.0",
        &[
            (SYS_SNOMED, snomeds),
            (SYS_MDC, mdcs),
            (SYS_CIED, cieds),
            (SYS_OBS_CAT, obs_cat),
            (SYS_LOINC, loinc),
        ],
    )
}
