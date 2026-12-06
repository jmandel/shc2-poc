//! Canonical bit-packed wire format v1 for `oncology-mcode` using `shc2-codec-kit::strpool` (`Deflate8k`).
//!
//! Wire layout:
//! `[version: 1 byte = 0x01][strpool section (Deflate8k)][structured MSB-first bit-stream]`

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::{
    alloc, days_in_month, decode_shlink_pooled, encode_shlink_pooled, limit, malformed, put,
    read_versioned_pooled, write_versioned_pooled_payload, BitReader, BitWriter, Buf, Mem,
    PoolProfile, StrPoolReader, StrPoolWriter, StrRef, R,
};

pub const WIRE_VERSION: u8 = 1;

fn write_onc_date_bits(w: &mut BitWriter, d: OncDate) -> R<()> {
    match d.kind {
        3 => {
            w.write_bit(false)?; // 0 => YYYY-MM-DD (18 bits total)
            w.write_bits(d.year_off as u64, 8)?;
            w.write_bits((d.month.saturating_sub(1)) as u64, 4)?;
            w.write_bits((d.day.saturating_sub(1)) as u64, 5)
        }
        2 => {
            w.write_bits(0b10, 2)?; // 10 => YYYY-MM (14 bits total)
            w.write_bits(d.year_off as u64, 8)?;
            w.write_bits((d.month.saturating_sub(1)) as u64, 4)
        }
        1 => {
            w.write_bits(0b11, 2)?; // 11 => YYYY (10 bits total)
            w.write_bits(d.year_off as u64, 8)
        }
        _ => Err(malformed("missing required date")),
    }
}

fn read_onc_date_bits(r: &mut BitReader) -> R<OncDate> {
    if !r.read_bit()? {
        let y = r.read_bits(8)? as u8;
        let mo = r.read_bits(4)? as u8 + 1;
        let d = r.read_bits(5)? as u8 + 1;
        if mo > 12 || d > days_in_month(1900 + y as u32, mo as u32) as u8 {
            return Err(malformed("invalid calendar date"));
        }
        Ok(OncDate { kind: 3, year_off: y, month: mo, day: d })
    } else if !r.read_bit()? {
        let y = r.read_bits(8)? as u8;
        let mo = r.read_bits(4)? as u8 + 1;
        if mo > 12 {
            return Err(malformed("invalid date month"));
        }
        Ok(OncDate { kind: 2, year_off: y, month: mo, day: 0 })
    } else {
        let y = r.read_bits(8)? as u8;
        Ok(OncDate { kind: 1, year_off: y, month: 0, day: 0 })
    }
}

fn push_pool_text(str_pool: &mut StrPoolWriter, text: &Buf, s: StrRef, max_len: usize) -> R<()> {
    let slice = text.slice_ref(s);
    validate_text(slice, max_len)?;
    str_pool.push(slice)
}

fn pull_pool_text<M: Mem>(
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let s = str_pool.next_with_max(max_len)?;
    validate_text(s, max_len)?;
    text.push_str(m, s)
}

fn write_cc(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
    cc: &CodeableConcept,
) -> R<()> {
    let has_text = !cc.text.is_empty();
    if !has_text && cc.coding_len == 0 {
        return Err(malformed("empty CodeableConcept"));
    }
    if cc.coding_len as usize > MAX_CC_CODINGS {
        return Err(malformed("CodeableConcept coding count out of range"));
    }
    w.write_bit(has_text)?;
    w.write_bits(cc.coding_len as u64, 3)?;
    for i in 0..cc.coding_len as usize {
        let c = cc.codings.get(i).ok_or(malformed("missing coding"))?;
        w.write_bits(c.system_kind as u64, 3)?;
        let has_display = !c.display.is_empty();
        w.write_bit(has_display)?;
        if c.system_kind == 0 {
            let sys = text.slice_ref(c.system);
            validate_uri(sys, MAX_CODING_SYSTEM_LEN)?;
            if lookup_builtin_system(sys).is_some() {
                return Err(malformed("non-canonical custom system URI"));
            }
            str_pool.push(sys)?;
        }
        push_pool_text(str_pool, text, c.code, MAX_CODING_CODE_LEN)?;
        if has_display {
            push_pool_text(str_pool, text, c.display, MAX_CODING_DISPLAY_LEN)?;
        }
    }
    if has_text {
        push_pool_text(str_pool, text, cc.text, MAX_CC_TEXT_LEN)?;
    }
    Ok(())
}

fn read_cc<M: Mem>(
    r: &mut BitReader,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
) -> R<CodeableConcept> {
    let has_text = r.read_bit()?;
    let coding_len = r.read_bits(3)? as u8;
    if coding_len as usize > MAX_CC_CODINGS {
        return Err(malformed("CodeableConcept coding count out of range"));
    }
    if !has_text && coding_len == 0 {
        return Err(malformed("empty CodeableConcept"));
    }
    let mut cc = CodeableConcept { coding_len, ..CodeableConcept::default() };
    for i in 0..coding_len as usize {
        let system_kind = r.read_bits(3)? as u8;
        let has_display = r.read_bit()?;
        let system = if system_kind == 0 {
            let s = pull_pool_text(str_pool, m, text, MAX_CODING_SYSTEM_LEN)?;
            let slice = text.slice_ref(s);
            validate_uri(slice, MAX_CODING_SYSTEM_LEN)?;
            if lookup_builtin_system(slice).is_some() {
                return Err(malformed("non-canonical custom system URI"));
            }
            s
        } else {
            StrRef::EMPTY
        };
        let code = pull_pool_text(str_pool, m, text, MAX_CODING_CODE_LEN)?;
        let display = if has_display {
            pull_pool_text(str_pool, m, text, MAX_CODING_DISPLAY_LEN)?
        } else {
            StrRef::EMPTY
        };
        put(&mut cc.codings, i, Coding { system_kind, system, code, display });
    }
    if has_text {
        cc.text = pull_pool_text(str_pool, m, text, MAX_CC_TEXT_LEN)?;
    }
    Ok(cc)
}

pub fn encode_wire<M: Mem>(
    m: &mut M,
    sum: &OncologySummary,
    text: &Buf,
) -> R<&'static [u8]> {
    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut w = BitWriter::new(m, 1024)?;

    // 1. Top-level flags (8 bits)
    w.write_bit(sum.patient.has_gender)?;
    w.write_bit(sum.oncologist.present)?;
    w.write_bit(sum.primary_cancer.staging.present)?;
    w.write_bit(sum.primary_cancer.metastatic_len > 0)?;
    w.write_bit(sum.has_ecog)?;
    w.write_bit(sum.has_karnofsky)?;
    w.write_bit(sum.ecog_date.is_present())?;
    w.write_bit(sum.shlink.present)?;

    // 2. Patient
    push_pool_text(&mut str_pool, text, sum.patient.family, MAX_FAMILY_LEN)?;
    if sum.patient.given_len < 1 || sum.patient.given_len as usize > MAX_GIVEN {
        return Err(malformed("invalid patient.given count"));
    }
    w.write_bits((sum.patient.given_len - 1) as u64, 3)?;
    for i in 0..sum.patient.given_len as usize {
        if let Some(&g) = sum.patient.given.get(i) {
            push_pool_text(&mut str_pool, text, g, MAX_GIVEN_LEN)?;
        }
    }
    write_onc_date_bits(&mut w, sum.patient.birth_date)?;
    if sum.patient.has_gender {
        w.write_bits(sum.patient.gender as u64, 2)?;
    }

    // 3. Optional Oncologist / Cancer Center
    if sum.oncologist.present {
        let has_name = !sum.oncologist.name.is_empty();
        let has_center = !sum.oncologist.center_name.is_empty();
        let has_phone = !sum.oncologist.phone.is_empty();
        w.write_bit(has_name)?;
        w.write_bit(has_center)?;
        w.write_bit(has_phone)?;
        if has_name {
            push_pool_text(&mut str_pool, text, sum.oncologist.name, MAX_ONC_NAME_LEN)?;
        }
        if has_center {
            push_pool_text(&mut str_pool, text, sum.oncologist.center_name, MAX_CENTER_NAME_LEN)?;
        }
        if has_phone {
            push_pool_text(&mut str_pool, text, sum.oncologist.phone, MAX_PHONE_LEN)?;
        }
    }

    // 4. Primary Cancer Condition
    let pc = &sum.primary_cancer;
    w.write_bits(pc.site as u64, 5)?;
    if pc.site == SITE_CC_CODE {
        write_cc(&mut w, &mut str_pool, text, &pc.site_cc)?;
    }
    w.write_bits(pc.clinical_status as u64, 3)?;
    w.write_bits(pc.laterality as u64, 3)?;
    if pc.laterality == LATERALITY_CC_CODE {
        write_cc(&mut w, &mut str_pool, text, &pc.laterality_cc)?;
    }
    let has_icd10 = !pc.icd10.is_empty();
    let has_snomed = !pc.snomed.is_empty();
    let has_hist = !pc.histology.is_empty();
    let has_body_site = pc.has_body_site;
    w.write_bit(has_icd10)?;
    w.write_bit(has_snomed)?;
    w.write_bit(has_hist)?;
    w.write_bit(has_body_site)?;
    if has_icd10 {
        push_pool_text(&mut str_pool, text, pc.icd10, MAX_ICD10_LEN)?;
    }
    if has_snomed {
        let sn = text.slice_ref(pc.snomed);
        validate_snomed_digits(sn)?;
        str_pool.push(sn)?;
    }
    if has_hist {
        push_pool_text(&mut str_pool, text, pc.histology, MAX_HISTOLOGY_LEN)?;
    }
    if has_body_site {
        write_cc(&mut w, &mut str_pool, text, &pc.body_site_cc)?;
    }
    write_onc_date_bits(&mut w, pc.diagnosis_date)?;

    // 5. Optional TNM Staging
    if pc.staging.present {
        let st = &pc.staging;
        w.write_bits(st.stage_group as u64, 4)?;
        if st.stage_group == STAGE_GROUP_CC_CODE {
            write_cc(&mut w, &mut str_pool, text, &st.stage_group_cc)?;
        }
        w.write_bit(st.staging_kind != 0)?;
        let has_t = !st.t_category.is_empty();
        let has_n = !st.n_category.is_empty();
        let has_m = !st.m_category.is_empty();
        let has_d = st.staging_date.is_present();
        w.write_bit(has_t)?;
        w.write_bit(has_n)?;
        w.write_bit(has_m)?;
        w.write_bit(has_d)?;
        if has_t {
            push_pool_text(&mut str_pool, text, st.t_category, MAX_TNM_CAT_LEN)?;
        }
        if has_n {
            push_pool_text(&mut str_pool, text, st.n_category, MAX_TNM_CAT_LEN)?;
        }
        if has_m {
            push_pool_text(&mut str_pool, text, st.m_category, MAX_TNM_CAT_LEN)?;
        }
        if has_d {
            write_onc_date_bits(&mut w, st.staging_date)?;
        }
    }

    // 6. Optional Metastatic Sites
    if pc.metastatic_len > 0 {
        w.write_bits((pc.metastatic_len - 1) as u64, 3)?;
        for i in 0..pc.metastatic_len as usize {
            if let Some(ms) = pc.metastatic.get(i) {
                w.write_bits(ms.code as u64, 4)?;
                if ms.code == METASTATIC_CUSTOM_CODE {
                    push_pool_text(&mut str_pool, text, ms.custom, MAX_MET_SITE_LEN)?;
                }
            }
        }
    }

    // 7. Optional Performance Status
    if sum.has_ecog {
        w.write_bits(sum.ecog as u64, 3)?;
    }
    if sum.has_karnofsky {
        w.write_bits(((sum.karnofsky / 10) - 1) as u64, 4)?;
    }
    if sum.ecog_date.is_present() {
        write_onc_date_bits(&mut w, sum.ecog_date)?;
    }

    // 8. Biomarkers (0..=24)
    w.write_bits(sum.biomarkers_len as u64, 5)?;
    for i in 0..sum.biomarkers_len as usize {
        if let Some(b) = sum.biomarkers.get(i) {
            w.write_bits(b.marker_code as u64, 5)?;
            w.write_bits(b.status as u64, 4)?;
            let has_var = !b.variant_or_value.is_empty();
            let has_td = b.test_date.is_present();
            w.write_bit(has_var)?;
            w.write_bit(has_td)?;
            if b.marker_code == BIOMARKER_CUSTOM_CODE {
                push_pool_text(&mut str_pool, text, b.custom_marker, MAX_MARKER_LEN)?;
            }
            if b.status == BIOMARKER_STATUS_CC_CODE {
                write_cc(&mut w, &mut str_pool, text, &b.status_cc)?;
            }
            if has_var {
                push_pool_text(&mut str_pool, text, b.variant_or_value, MAX_VARIANT_LEN)?;
            }
            if has_td {
                write_onc_date_bits(&mut w, b.test_date)?;
            }
        }
    }

    // 9. Systemic Therapy Regimens (0..=12)
    w.write_bits(sum.regimens_len as u64, 4)?;
    for i in 0..sum.regimens_len as usize {
        if let Some(reg) = sum.regimens.get(i) {
            push_pool_text(&mut str_pool, text, reg.name, MAX_REGIMEN_NAME_LEN)?;
            w.write_bits(reg.intent as u64, 3)?;
            if reg.intent == THERAPY_INTENT_CC_CODE {
                write_cc(&mut w, &mut str_pool, text, &reg.intent_cc)?;
            }
            w.write_bits(reg.status as u64, 3)?;
            let has_end = reg.end_date.is_present();
            let has_card = !reg.cardiotoxic_note.is_empty();
            w.write_bit(reg.has_status_reason)?;
            w.write_bit(has_end)?;
            w.write_bit(reg.has_cycles_completed)?;
            w.write_bit(reg.has_cycles_planned)?;
            w.write_bit(has_card)?;
            w.write_bit(reg.immunotherapy_alert)?;
            if reg.has_status_reason {
                w.write_bits(reg.status_reason as u64, 3)?;
                if reg.status_reason == STATUS_REASON_CC_CODE {
                    write_cc(&mut w, &mut str_pool, text, &reg.status_reason_cc)?;
                }
            }
            write_onc_date_bits(&mut w, reg.start_date)?;
            if has_end {
                write_onc_date_bits(&mut w, reg.end_date)?;
            }
            if reg.has_cycles_completed {
                w.write_bits(reg.cycles_completed as u64, 7)?;
            }
            if reg.has_cycles_planned {
                w.write_bits(reg.cycles_planned as u64, 7)?;
            }
            if has_card {
                push_pool_text(&mut str_pool, text, reg.cardiotoxic_note, MAX_CARDIOTOXIC_LEN)?;
            }
        }
    }

    // 10. Radiation Courses (0..=6)
    w.write_bits(sum.radiation_len as u64, 3)?;
    for i in 0..sum.radiation_len as usize {
        if let Some(rad) = sum.radiation.get(i) {
            push_pool_text(&mut str_pool, text, rad.target_site, MAX_TARGET_SITE_LEN)?;
            w.write_bits(rad.modality as u64, 3)?;
            if rad.modality == RADIATION_MODALITY_CC_CODE {
                write_cc(&mut w, &mut str_pool, text, &rad.modality_cc)?;
            }
            let has_end = rad.end_date.is_present();
            w.write_bit(has_end)?;
            w.write_bits((rad.total_dose_cgy - 1) as u64, 16)?;
            w.write_bits((rad.fractions - 1) as u64, 7)?;
            write_onc_date_bits(&mut w, rad.start_date)?;
            if has_end {
                write_onc_date_bits(&mut w, rad.end_date)?;
            }
        }
    }

    // 11. Cancer Surgeries (0..=6)
    w.write_bits(sum.surgeries_len as u64, 3)?;
    for i in 0..sum.surgeries_len as usize {
        if let Some(surg) = sum.surgeries.get(i) {
            push_pool_text(&mut str_pool, text, surg.procedure, MAX_PROCEDURE_LEN)?;
            w.write_bits(surg.margins as u64, 3)?;
            if surg.margins == SURGERY_MARGINS_CC_CODE {
                write_cc(&mut w, &mut str_pool, text, &surg.margins_cc)?;
            }
            write_onc_date_bits(&mut w, surg.date)?;
        }
    }

    // 12. Optional Embedded SMART Health Link
    if sum.shlink.present {
        encode_shlink_pooled(&mut w, text, &sum.shlink, &mut str_pool)?;
    }

    let structured = w.finish();
    let scratch_len = PoolProfile::Deflate8k.encode_scratch_bytes(MAX_STR_POOL_BYTES);
    let scratch = alloc::<M, u8>(m, scratch_len)?;
    let out = write_versioned_pooled_payload(
        m,
        WIRE_VERSION,
        &str_pool,
        structured,
        PoolProfile::Deflate8k,
        scratch,
    )?;
    if out.len() > MAX_CARD_BYTES {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    Ok(out)
}

pub fn decode_wire<M: Mem>(
    m: &mut M,
    input: &[u8],
    text: &mut Buf,
    sum: &mut OncologySummary,
) -> R<()> {
    if input.is_empty() {
        return Err(malformed("empty payload"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("input exceeds 4096 bytes"));
    }

    let pool_out = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(m, PoolProfile::Deflate8k.decode_scratch_bytes())?;
    let (mut str_pool, rest) = read_versioned_pooled(
        input,
        WIRE_VERSION,
        PoolProfile::Deflate8k,
        pool_out,
        scratch,
    )?;

    let mut r = BitReader::new(rest);
    *sum = OncologySummary::default();

    // 1. Top-level flags (8 bits)
    let has_gender = r.read_bit()?;
    let has_oncologist = r.read_bit()?;
    let has_staging = r.read_bit()?;
    let has_metastatic = r.read_bit()?;
    let has_ecog = r.read_bit()?;
    let has_karnofsky = r.read_bit()?;
    let has_ecog_date = r.read_bit()?;
    let has_shlink = r.read_bit()?;

    if has_ecog_date && !has_ecog && !has_karnofsky {
        return Err(malformed("ecogDate requires ecog or karnofsky"));
    }

    // 2. Patient
    sum.patient.family = pull_pool_text(&mut str_pool, m, text, MAX_FAMILY_LEN)?;
    let given_len = (r.read_bits(3)? as u8) + 1;
    if given_len as usize > MAX_GIVEN {
        return Err(malformed("patient.given count out of range"));
    }
    sum.patient.given_len = given_len;
    for i in 0..given_len as usize {
        let g = pull_pool_text(&mut str_pool, m, text, MAX_GIVEN_LEN)?;
        put(&mut sum.patient.given, i, g);
    }
    sum.patient.birth_date = read_onc_date_bits(&mut r)?;
    if has_gender {
        sum.patient.has_gender = true;
        sum.patient.gender = r.read_bits(2)? as u8;
    }

    // 3. Optional Oncologist / Cancer Center
    if has_oncologist {
        sum.oncologist.present = true;
        let has_name = r.read_bit()?;
        let has_center = r.read_bit()?;
        let has_phone = r.read_bit()?;
        if !has_name && !has_center && !has_phone {
            return Err(malformed("empty oncologist block"));
        }
        if has_name {
            sum.oncologist.name = pull_pool_text(&mut str_pool, m, text, MAX_ONC_NAME_LEN)?;
        }
        if has_center {
            sum.oncologist.center_name =
                pull_pool_text(&mut str_pool, m, text, MAX_CENTER_NAME_LEN)?;
        }
        if has_phone {
            sum.oncologist.phone = pull_pool_text(&mut str_pool, m, text, MAX_PHONE_LEN)?;
        }
    }

    // 4. Primary Cancer Condition
    let site = r.read_bits(5)? as u8;
    if site as usize >= CANCER_SITES.len() && site != SITE_CC_CODE {
        return Err(malformed("invalid primaryCancer.site code"));
    }
    sum.primary_cancer.site = site;
    if site == SITE_CC_CODE {
        sum.primary_cancer.site_cc = read_cc(&mut r, &mut str_pool, m, text)?;
    }
    let cs = r.read_bits(3)? as u8;
    if cs as usize >= CLINICAL_STATUSES.len() {
        return Err(malformed("invalid clinicalStatus code"));
    }
    sum.primary_cancer.clinical_status = cs;
    let lat = r.read_bits(3)? as u8;
    if lat > 4 && lat != LATERALITY_CC_CODE {
        return Err(malformed("invalid laterality code"));
    }
    sum.primary_cancer.laterality = lat;
    if lat == LATERALITY_CC_CODE {
        sum.primary_cancer.laterality_cc = read_cc(&mut r, &mut str_pool, m, text)?;
    }
    let has_icd10 = r.read_bit()?;
    let has_snomed = r.read_bit()?;
    let has_hist = r.read_bit()?;
    let has_body_site = r.read_bit()?;
    if has_icd10 {
        sum.primary_cancer.icd10 = pull_pool_text(&mut str_pool, m, text, MAX_ICD10_LEN)?;
    }
    if has_snomed {
        let sn_ref = pull_pool_text(&mut str_pool, m, text, MAX_SNOMED_LEN)?;
        validate_snomed_digits(text.slice_ref(sn_ref))?;
        sum.primary_cancer.snomed = sn_ref;
    }
    if has_hist {
        sum.primary_cancer.histology = pull_pool_text(&mut str_pool, m, text, MAX_HISTOLOGY_LEN)?;
    }
    if has_body_site {
        sum.primary_cancer.has_body_site = true;
        sum.primary_cancer.body_site_cc = read_cc(&mut r, &mut str_pool, m, text)?;
    }
    sum.primary_cancer.diagnosis_date = read_onc_date_bits(&mut r)?;

    // 5. Optional TNM Staging
    if has_staging {
        sum.primary_cancer.staging.present = true;
        let sg = r.read_bits(4)? as u8;
        if sg as usize >= STAGE_GROUPS.len() && sg != STAGE_GROUP_CC_CODE {
            return Err(malformed("invalid stageGroup code"));
        }
        sum.primary_cancer.staging.stage_group = sg;
        if sg == STAGE_GROUP_CC_CODE {
            sum.primary_cancer.staging.stage_group_cc = read_cc(&mut r, &mut str_pool, m, text)?;
        }
        sum.primary_cancer.staging.staging_kind = if r.read_bit()? { 1 } else { 0 };
        let has_t = r.read_bit()?;
        let has_n = r.read_bit()?;
        let has_m = r.read_bit()?;
        let has_d = r.read_bit()?;
        if has_t {
            sum.primary_cancer.staging.t_category =
                pull_pool_text(&mut str_pool, m, text, MAX_TNM_CAT_LEN)?;
        }
        if has_n {
            sum.primary_cancer.staging.n_category =
                pull_pool_text(&mut str_pool, m, text, MAX_TNM_CAT_LEN)?;
        }
        if has_m {
            sum.primary_cancer.staging.m_category =
                pull_pool_text(&mut str_pool, m, text, MAX_TNM_CAT_LEN)?;
        }
        if has_d {
            sum.primary_cancer.staging.staging_date = read_onc_date_bits(&mut r)?;
        }
    }

    // 6. Optional Metastatic Sites
    if has_metastatic {
        let count = (r.read_bits(3)? as u8) + 1;
        sum.primary_cancer.metastatic_len = count;
        for i in 0..count as usize {
            let code = r.read_bits(4)? as u8;
            if code > METASTATIC_CUSTOM_CODE {
                return Err(malformed("invalid metastatic site code"));
            }
            let custom = if code == METASTATIC_CUSTOM_CODE {
                let s = pull_pool_text(&mut str_pool, m, text, MAX_MET_SITE_LEN)?;
                if lookup_metastatic_site(text.slice_ref(s)).is_some() {
                    return Err(malformed("non-canonical custom metastatic site"));
                }
                s
            } else {
                StrRef::EMPTY
            };
            // Check duplicate
            for j in 0..i {
                if let Some(prev) = sum.primary_cancer.metastatic.get(j) {
                    let dup = if code != METASTATIC_CUSTOM_CODE {
                        prev.code == code
                    } else {
                        prev.code == METASTATIC_CUSTOM_CODE
                            && text.slice_ref(prev.custom) == text.slice_ref(custom)
                    };
                    if dup {
                        return Err(malformed("duplicate metastatic site"));
                    }
                }
            }
            put(&mut sum.primary_cancer.metastatic, i, MetastaticSite { code, custom });
        }
    }

    // 7. Optional Performance Status
    if has_ecog {
        let e = r.read_bits(3)? as u8;
        if e > 4 {
            return Err(malformed("invalid ECOG score"));
        }
        sum.has_ecog = true;
        sum.ecog = e;
    }
    if has_karnofsky {
        let k = r.read_bits(4)? as u8;
        if k > 9 {
            return Err(malformed("invalid Karnofsky score"));
        }
        sum.has_karnofsky = true;
        sum.karnofsky = (k + 1) * 10;
    }
    if has_ecog_date {
        sum.ecog_date = read_onc_date_bits(&mut r)?;
    }

    // 8. Biomarkers
    let b_len = r.read_bits(5)? as u8;
    if b_len as usize > MAX_BIOMARKERS {
        return Err(malformed("biomarkers count out of range"));
    }
    sum.biomarkers_len = b_len;
    for i in 0..b_len as usize {
        let mcode = r.read_bits(5)? as u8;
        if mcode > BIOMARKER_CUSTOM_CODE {
            return Err(malformed("invalid biomarker code"));
        }
        let status = r.read_bits(4)? as u8;
        if status as usize >= BIOMARKER_STATUSES.len() && status != BIOMARKER_STATUS_CC_CODE {
            return Err(malformed("invalid biomarker status"));
        }
        let has_var = r.read_bit()?;
        let has_td = r.read_bit()?;
        let custom_marker = if mcode == BIOMARKER_CUSTOM_CODE {
            let s = pull_pool_text(&mut str_pool, m, text, MAX_MARKER_LEN)?;
            if lookup_biomarker(text.slice_ref(s)).is_some() {
                return Err(malformed("non-canonical custom biomarker name"));
            }
            s
        } else {
            StrRef::EMPTY
        };
        let status_cc = if status == BIOMARKER_STATUS_CC_CODE {
            read_cc(&mut r, &mut str_pool, m, text)?
        } else {
            CodeableConcept::default()
        };
        let variant_or_value = if has_var {
            pull_pool_text(&mut str_pool, m, text, MAX_VARIANT_LEN)?
        } else {
            StrRef::EMPTY
        };
        let test_date = if has_td {
            read_onc_date_bits(&mut r)?
        } else {
            OncDate::default()
        };
        put(
            &mut sum.biomarkers,
            i,
            Biomarker {
                marker_code: mcode,
                custom_marker,
                status,
                status_cc,
                variant_or_value,
                test_date,
            },
        );
    }

    // 9. Systemic Therapy Regimens
    let reg_len = r.read_bits(4)? as u8;
    if reg_len as usize > MAX_REGIMENS {
        return Err(malformed("regimens count out of range"));
    }
    sum.regimens_len = reg_len;
    for i in 0..reg_len as usize {
        let name = pull_pool_text(&mut str_pool, m, text, MAX_REGIMEN_NAME_LEN)?;
        let intent = r.read_bits(3)? as u8;
        if intent as usize >= THERAPY_INTENTS.len() && intent != THERAPY_INTENT_CC_CODE {
            return Err(malformed("invalid regimen intent"));
        }
        let intent_cc = if intent == THERAPY_INTENT_CC_CODE {
            read_cc(&mut r, &mut str_pool, m, text)?
        } else {
            CodeableConcept::default()
        };
        let status = r.read_bits(3)? as u8;
        let has_status_reason = r.read_bit()?;
        let has_end = r.read_bit()?;
        let has_cc = r.read_bit()?;
        let has_cp = r.read_bit()?;
        let has_card = r.read_bit()?;
        let irae = r.read_bit()?;
        let (status_reason, status_reason_cc) = if has_status_reason {
            let sr = r.read_bits(3)? as u8;
            if sr as usize >= THERAPY_STOP_REASONS.len() && sr != STATUS_REASON_CC_CODE {
                return Err(malformed("invalid regimen statusReason"));
            }
            let sr_cc = if sr == STATUS_REASON_CC_CODE {
                read_cc(&mut r, &mut str_pool, m, text)?
            } else {
                CodeableConcept::default()
            };
            (sr, sr_cc)
        } else {
            (0, CodeableConcept::default())
        };
        let start_date = read_onc_date_bits(&mut r)?;
        let end_date = if has_end { read_onc_date_bits(&mut r)? } else { OncDate::default() };
        let cycles_completed = if has_cc {
            let c = r.read_bits(7)? as u8;
            if c > MAX_CYCLES {
                return Err(malformed("cyclesCompleted out of range"));
            }
            c
        } else {
            0
        };
        let cycles_planned = if has_cp {
            let c = r.read_bits(7)? as u8;
            if c > MAX_CYCLES {
                return Err(malformed("cyclesPlanned out of range"));
            }
            c
        } else {
            0
        };
        let cardiotoxic_note = if has_card {
            pull_pool_text(&mut str_pool, m, text, MAX_CARDIOTOXIC_LEN)?
        } else {
            StrRef::EMPTY
        };
        put(
            &mut sum.regimens,
            i,
            Regimen {
                name,
                intent,
                intent_cc,
                status,
                has_status_reason,
                status_reason,
                status_reason_cc,
                start_date,
                end_date,
                has_cycles_completed: has_cc,
                cycles_completed,
                has_cycles_planned: has_cp,
                cycles_planned,
                cardiotoxic_note,
                immunotherapy_alert: irae,
            },
        );
    }

    // 10. Radiation Courses
    let rad_len = r.read_bits(3)? as u8;
    if rad_len as usize > MAX_RADIATION {
        return Err(malformed("radiation count out of range"));
    }
    sum.radiation_len = rad_len;
    for i in 0..rad_len as usize {
        let target_site = pull_pool_text(&mut str_pool, m, text, MAX_TARGET_SITE_LEN)?;
        let modality = r.read_bits(3)? as u8;
        if modality as usize >= RADIATION_MODALITIES.len()
            && modality != RADIATION_MODALITY_CC_CODE
        {
            return Err(malformed("invalid radiation modality"));
        }
        let modality_cc = if modality == RADIATION_MODALITY_CC_CODE {
            read_cc(&mut r, &mut str_pool, m, text)?
        } else {
            CodeableConcept::default()
        };
        let has_end = r.read_bit()?;
        let dose_raw = r.read_bits(16)? as u32;
        if dose_raw >= MAX_DOSE_CGY {
            return Err(malformed("totalDoseCgy out of range"));
        }
        let total_dose_cgy = dose_raw + 1;
        let frac_raw = r.read_bits(7)? as u8;
        if frac_raw >= MAX_FRACTIONS {
            return Err(malformed("fractions out of range"));
        }
        let fractions = frac_raw + 1;
        let start_date = read_onc_date_bits(&mut r)?;
        let end_date = if has_end { read_onc_date_bits(&mut r)? } else { OncDate::default() };
        put(
            &mut sum.radiation,
            i,
            RadiationCourse {
                target_site,
                modality,
                modality_cc,
                total_dose_cgy,
                fractions,
                start_date,
                end_date,
            },
        );
    }

    // 11. Cancer Surgeries
    let surg_len = r.read_bits(3)? as u8;
    if surg_len as usize > MAX_SURGERIES {
        return Err(malformed("surgeries count out of range"));
    }
    sum.surgeries_len = surg_len;
    for i in 0..surg_len as usize {
        let procedure = pull_pool_text(&mut str_pool, m, text, MAX_PROCEDURE_LEN)?;
        let margins = r.read_bits(3)? as u8;
        if margins > 4 && margins != SURGERY_MARGINS_CC_CODE {
            return Err(malformed("invalid surgery margins"));
        }
        let margins_cc = if margins == SURGERY_MARGINS_CC_CODE {
            read_cc(&mut r, &mut str_pool, m, text)?
        } else {
            CodeableConcept::default()
        };
        let date = read_onc_date_bits(&mut r)?;
        put(&mut sum.surgeries, i, Surgery { procedure, date, margins, margins_cc });
    }

    // 12. Optional Embedded SMART Health Link
    if has_shlink {
        let shl = decode_shlink_pooled(&mut r, m, text, &mut str_pool)?;
        validate_text(text.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
        if shl.has_flag {
            validate_text(text.slice_ref(shl.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
        }
        if shl.has_label {
            validate_text(text.slice_ref(shl.label), shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN)?;
        }
        sum.shlink = shl;
    }

    r.finish()?;
    str_pool.finish()?;

    // Strict canonicality verification: guarantees optimal pool mode, canonical https:// elision, etc.
    let reenc = encode_wire(m, sum, text)?;
    if reenc != input {
        return Err(malformed("non-canonical wire encoding"));
    }

    Ok(())
}
