//! Canonical bit-packed wire format for `oncology-mcode` using `shc2-codec-kit::strpool` (`Deflate8k`).
//!
//! Wire layout:
//! `[version: 1 byte = 0x01][strpool section (Deflate8k)][structured MSB-first bit-stream]`

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::{
    alloc, days_in_month, decode_shlink_pooled, encode_shlink_pooled, limit, malformed, put,
    read_versioned_pooled, write_versioned_pooled_payload, BitReader, BitWriter, Buf, Decimal, Mem,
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

fn write_decimal(w: &mut BitWriter, dec: Decimal) -> R<()> {
    let d = dec.normalize();
    if d.scale > MAX_DECIMAL_SCALE || d.mantissa > MAX_DECIMAL_MANTISSA {
        return Err(malformed("decimal value out of range"));
    }
    w.write_bit(d.neg)?;
    w.write_bits(d.scale as u64, 4)?;
    if d.mantissa <= 1023 {
        w.write_bits(0, 2)?;
        w.write_bits(d.mantissa, 10)
    } else if d.mantissa <= 1_048_575 {
        w.write_bits(1, 2)?;
        w.write_bits(d.mantissa, 20)
    } else if d.mantissa <= 4_294_967_295 {
        w.write_bits(2, 2)?;
        w.write_bits(d.mantissa, 32)
    } else {
        w.write_bits(3, 2)?;
        w.write_bits(d.mantissa, 53)
    }
}

fn read_decimal(r: &mut BitReader) -> R<Decimal> {
    let neg = r.read_bit()?;
    let scale = r.read_bits(4)? as u8;
    if scale > MAX_DECIMAL_SCALE {
        return Err(malformed("decimal scale out of range"));
    }
    let tier = r.read_bits(2)? as u8;
    let mantissa = match tier {
        0 => r.read_bits(10)?,
        1 => {
            let v = r.read_bits(20)?;
            if v <= 1023 {
                return Err(malformed("non-canonical decimal tier"));
            }
            v
        }
        2 => {
            let v = r.read_bits(32)?;
            if v <= 1_048_575 {
                return Err(malformed("non-canonical decimal tier"));
            }
            v
        }
        _ => {
            let v = r.read_bits(53)?;
            if v <= 4_294_967_295 {
                return Err(malformed("non-canonical decimal tier"));
            }
            v
        }
    };
    if mantissa == 0 && (neg || scale != 0) {
        return Err(malformed("non-canonical zero decimal"));
    }
    if scale > 0 && mantissa % 10 == 0 {
        return Err(malformed("non-canonical trailing zero in decimal"));
    }
    Ok(Decimal { neg, scale, mantissa })
}

fn write_onc_quantity(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
    q: &OncQuantity,
) -> R<()> {
    if q.comparator > QTY_COMP_GT {
        return Err(malformed("invalid Quantity comparator"));
    }
    if q.system_kind > QTY_SYS_CUSTOM {
        return Err(malformed("invalid Quantity system_kind"));
    }
    let has_unit = !q.unit.is_empty();
    let has_code = !q.code.is_empty();
    if has_code && q.system_kind == QTY_SYS_NONE {
        return Err(malformed("Quantity.code requires Quantity.system"));
    }
    write_decimal(w, q.value)?;
    w.write_bits(q.comparator as u64, 3)?;
    w.write_bit(has_unit)?;
    w.write_bits(q.system_kind as u64, 2)?;
    w.write_bit(has_code)?;
    if has_unit {
        push_pool_text(str_pool, text, q.unit, MAX_UNIT_LEN)?;
    }
    if q.system_kind == QTY_SYS_CUSTOM {
        let sys = text.slice_ref(q.system);
        validate_uri(sys, MAX_CODING_SYSTEM_LEN)?;
        if sys == b"http://unitsofmeasure.org" {
            return Err(malformed("non-canonical custom UCUM system URI"));
        }
        str_pool.push(sys)?;
    }
    if has_code {
        push_pool_text(str_pool, text, q.code, MAX_UNIT_LEN)?;
    }
    Ok(())
}

fn read_onc_quantity<M: Mem>(
    r: &mut BitReader,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
) -> R<OncQuantity> {
    let value = read_decimal(r)?;
    let comparator = r.read_bits(3)? as u8;
    if comparator > QTY_COMP_GT {
        return Err(malformed("invalid Quantity comparator"));
    }
    let has_unit = r.read_bit()?;
    let system_kind = r.read_bits(2)? as u8;
    if system_kind > QTY_SYS_CUSTOM {
        return Err(malformed("invalid Quantity system_kind"));
    }
    let has_code = r.read_bit()?;
    if has_code && system_kind == QTY_SYS_NONE {
        return Err(malformed("Quantity.code requires Quantity.system"));
    }
    let unit = if has_unit {
        pull_pool_text(str_pool, m, text, MAX_UNIT_LEN)?
    } else {
        StrRef::EMPTY
    };
    let system = if system_kind == QTY_SYS_CUSTOM {
        let s = pull_pool_text(str_pool, m, text, MAX_CODING_SYSTEM_LEN)?;
        let slice = text.slice_ref(s);
        validate_uri(slice, MAX_CODING_SYSTEM_LEN)?;
        if slice == b"http://unitsofmeasure.org" {
            return Err(malformed("non-canonical custom UCUM system URI"));
        }
        s
    } else {
        StrRef::EMPTY
    };
    let code = if has_code {
        pull_pool_text(str_pool, m, text, MAX_UNIT_LEN)?
    } else {
        StrRef::EMPTY
    };
    Ok(OncQuantity { value, comparator, unit, system_kind, system, code })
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
    w.write_bit(sum.practitioner.present)?;
    w.write_bit(sum.organization.present)?;
    w.write_bit(sum.primary_cancer.staging.present)?;
    w.write_bit(sum.primary_cancer.metastatic_len > 0)?;
    w.write_bit(sum.has_ecog)?;
    w.write_bit(sum.has_karnofsky)?;
    w.write_bit(sum.shlink.present)?;
    w.write_bit(false)?; // reserved flag bit (must be 0)

    // 2. Patient (US Core / mCODE CancerPatient: identifier + name + gender + birthDate)
    let id_sys = text.slice_ref(sum.patient.id_system);
    validate_uri(id_sys, MAX_ID_SYSTEM_LEN)?;
    str_pool.push(id_sys)?;
    push_pool_text(&mut str_pool, text, sum.patient.id_value, MAX_ID_VALUE_LEN)?;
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
    w.write_bits(sum.patient.gender as u64, 2)?;

    // 3. Optional Practitioner (Oncologist)
    if sum.practitioner.present {
        let has_phone = !sum.practitioner.phone.is_empty();
        w.write_bit(has_phone)?;
        push_pool_text(&mut str_pool, text, sum.practitioner.name, MAX_ONC_NAME_LEN)?;
        if has_phone {
            push_pool_text(&mut str_pool, text, sum.practitioner.phone, MAX_PHONE_LEN)?;
        }
    }

    // 4. Optional Organization (Cancer Center)
    if sum.organization.present {
        let has_phone = !sum.organization.phone.is_empty();
        w.write_bit(has_phone)?;
        push_pool_text(&mut str_pool, text, sum.organization.name, MAX_CENTER_NAME_LEN)?;
        if has_phone {
            push_pool_text(&mut str_pool, text, sum.organization.phone, MAX_PHONE_LEN)?;
        }
    }

    // 5. Primary Cancer Condition
    let pc = &sum.primary_cancer;
    w.write_bits(pc.site as u64, 5)?;
    if pc.site == SITE_CC_CODE {
        write_cc(&mut w, &mut str_pool, text, &pc.site_cc)?;
    }
    w.write_bits(pc.clinical_status as u64, 3)?;
    w.write_bits(pc.laterality as u64, 3)?;
    let has_icd10 = !pc.icd10.is_empty();
    let has_snomed = !pc.snomed.is_empty();
    let has_hist = !pc.histology.is_empty();
    let has_body_site = pc.has_body_site;
    let has_hist_morph = pc.has_histology_morph;
    w.write_bit(has_icd10)?;
    w.write_bit(has_snomed)?;
    w.write_bit(has_hist)?;
    w.write_bit(has_body_site)?;
    w.write_bit(has_hist_morph)?;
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
    if has_hist_morph {
        write_cc(&mut w, &mut str_pool, text, &pc.histology_morph_cc)?;
    }
    write_onc_date_bits(&mut w, pc.diagnosis_date)?;

    // 6. Optional Staging (TNM Stage Group + hasMember T/N/M, OR non-TNM mcode-cancer-stage)
    if pc.staging.present {
        let st = &pc.staging;
        if st.staging_kind > STAGING_KIND_NON_TNM {
            return Err(malformed("invalid staging_kind"));
        }
        w.write_bits(st.staging_kind as u64, 2)?;
        if st.staging_kind == STAGING_KIND_NON_TNM {
            write_cc(&mut w, &mut str_pool, text, &st.stage_code_cc)?;
            write_cc(&mut w, &mut str_pool, text, &st.stage_group_cc)?;
            w.write_bit(st.has_custom_method)?;
            let has_d = st.staging_date.is_present();
            w.write_bit(has_d)?;
            if st.has_custom_method {
                write_cc(&mut w, &mut str_pool, text, &st.method_cc)?;
            }
            if has_d {
                write_onc_date_bits(&mut w, st.staging_date)?;
            }
        } else {
            w.write_bits(st.stage_group as u64, 4)?;
            if st.stage_group == STAGE_GROUP_CC_CODE {
                write_cc(&mut w, &mut str_pool, text, &st.stage_group_cc)?;
            }
            w.write_bit(st.has_custom_method)?;
            w.write_bit(st.has_t)?;
            w.write_bit(st.has_n)?;
            w.write_bit(st.has_m)?;
            let has_d = st.staging_date.is_present();
            w.write_bit(has_d)?;
            if st.has_custom_method {
                write_cc(&mut w, &mut str_pool, text, &st.method_cc)?;
            }
            if st.has_t {
                write_cc(&mut w, &mut str_pool, text, &st.t_cc)?;
            }
            if st.has_n {
                write_cc(&mut w, &mut str_pool, text, &st.n_cc)?;
            }
            if st.has_m {
                write_cc(&mut w, &mut str_pool, text, &st.m_cc)?;
            }
            if has_d {
                write_onc_date_bits(&mut w, st.staging_date)?;
            }
        }
    }

    // 7. Optional Metastatic Sites
    if pc.metastatic_len > 0 {
        w.write_bits((pc.metastatic_len - 1) as u64, 3)?;
        for i in 0..pc.metastatic_len as usize {
            if let Some(ms) = pc.metastatic.get(i) {
                w.write_bits(ms.code as u64, 4)?;
                w.write_bits(ms.clinical_status as u64, 3)?;
                if ms.code == METASTATIC_CUSTOM_CODE {
                    push_pool_text(&mut str_pool, text, ms.custom, MAX_MET_SITE_LEN)?;
                }
            }
        }
    }

    // 7b. Optional Cancer Disease Status (mcode-cancer-disease-status, LOINC 97509-4)
    w.write_bit(sum.disease_status.present)?;
    if sum.disease_status.present {
        let ds = &sum.disease_status;
        w.write_bits(ds.status as u64, 3)?;
        if ds.status == DISEASE_STATUS_CC_CODE {
            write_cc(&mut w, &mut str_pool, text, &ds.status_cc)?;
        }
        let has_d = ds.date.is_present();
        w.write_bit(has_d)?;
        if ds.evidence_types_len as usize > MAX_DISEASE_EVIDENCE {
            return Err(malformed("diseaseStatus evidenceTypes count out of range"));
        }
        w.write_bits(ds.evidence_types_len as u64, 3)?;
        if has_d {
            write_onc_date_bits(&mut w, ds.date)?;
        }
        for i in 0..ds.evidence_types_len as usize {
            if let Some(ev) = ds.evidence_types.get(i) {
                write_cc(&mut w, &mut str_pool, text, ev)?;
            }
        }
    }

    // 8. Optional Performance Status (independent ECOG & Karnofsky dates)
    if sum.has_ecog {
        w.write_bits(sum.ecog as u64, 3)?;
        let has_d = sum.ecog_date.is_present();
        w.write_bit(has_d)?;
        if has_d {
            write_onc_date_bits(&mut w, sum.ecog_date)?;
        }
    }
    if sum.has_karnofsky {
        w.write_bits(((sum.karnofsky / 10) - 1) as u64, 4)?;
        let has_d = sum.karnofsky_date.is_present();
        w.write_bit(has_d)?;
        if has_d {
            write_onc_date_bits(&mut w, sum.karnofsky_date)?;
        }
    }

    // 9. Biomarkers: TumorMarkerTest & GenomicVariant (0..=24 in order)
    w.write_bits(sum.biomarkers_len as u64, 5)?;
    for i in 0..sum.biomarkers_len as usize {
        if let Some(b) = sum.biomarkers.get(i) {
            w.write_bit(b.is_variant)?;
            w.write_bits(b.marker_code as u64, 5)?;
            let has_note = !b.note.is_empty();
            let has_td = b.test_date.is_present();
            w.write_bit(has_note)?;
            w.write_bit(has_td)?;
            if b.marker_code == BIOMARKER_CUSTOM_CODE {
                write_cc(&mut w, &mut str_pool, text, &b.custom_cc)?;
            }
            if b.is_variant {
                w.write_bits(b.status as u64, 2)?;
                let has_st = !b.status_text.is_empty();
                w.write_bit(has_st)?;
                if has_st {
                    push_pool_text(&mut str_pool, text, b.status_text, MAX_CC_TEXT_LEN)?;
                }
            } else {
                w.write_bits(b.status as u64, 4)?;
                if b.status == BIOMARKER_STATUS_QTY_CODE {
                    write_onc_quantity(&mut w, &mut str_pool, text, &b.val_qty)?;
                } else if b.status == BIOMARKER_STATUS_CC_CODE {
                    write_cc(&mut w, &mut str_pool, text, &b.status_cc)?;
                }
                w.write_bit(b.has_interpretation)?;
                if b.has_interpretation {
                    write_cc(&mut w, &mut str_pool, text, &b.interpretation_cc)?;
                }
            }
            if has_note {
                push_pool_text(&mut str_pool, text, b.note, MAX_VARIANT_NOTE_LEN)?;
            }
            if has_td {
                write_onc_date_bits(&mut w, b.test_date)?;
            }
        }
    }

    // 10. Systemic Therapy Regimens (0..=12; excludes entered-in-error)
    w.write_bits(sum.regimens_len as u64, 4)?;
    for i in 0..sum.regimens_len as usize {
        if let Some(reg) = sum.regimens.get(i) {
            w.write_bit(reg.has_med_cc)?;
            if reg.has_med_cc {
                write_cc(&mut w, &mut str_pool, text, &reg.med_cc)?;
            } else {
                push_pool_text(&mut str_pool, text, reg.name, MAX_REGIMEN_NAME_LEN)?;
            }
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

    // 11. Radiation Courses (0..=6)
    w.write_bits(sum.radiation_len as u64, 3)?;
    for i in 0..sum.radiation_len as usize {
        if let Some(rad) = sum.radiation.get(i) {
            push_pool_text(&mut str_pool, text, rad.target_site, MAX_TARGET_SITE_LEN)?;
            w.write_bits(rad.modality as u64, 3)?;
            if rad.modality == RADIATION_MODALITY_CC_CODE {
                write_cc(&mut w, &mut str_pool, text, &rad.modality_cc)?;
                w.write_bit(rad.has_technique_cc)?;
                if rad.has_technique_cc {
                    write_cc(&mut w, &mut str_pool, text, &rad.technique_cc)?;
                }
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

    // 12. Cancer Surgeries (0..=6)
    w.write_bits(sum.surgeries_len as u64, 3)?;
    for i in 0..sum.surgeries_len as usize {
        if let Some(surg) = sum.surgeries.get(i) {
            w.write_bit(surg.has_proc_cc)?;
            if surg.has_proc_cc {
                write_cc(&mut w, &mut str_pool, text, &surg.proc_cc)?;
            } else {
                push_pool_text(&mut str_pool, text, surg.procedure, MAX_PROCEDURE_LEN)?;
            }
            w.write_bits(surg.margins as u64, 3)?;
            if surg.margins == SURGERY_MARGINS_CC_CODE {
                write_cc(&mut w, &mut str_pool, text, &surg.margins_cc)?;
            }
            write_onc_date_bits(&mut w, surg.date)?;
        }
    }

    // 13. Optional Embedded SMART Health Link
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
    let has_practitioner = r.read_bit()?;
    let has_organization = r.read_bit()?;
    let has_staging = r.read_bit()?;
    let has_metastatic = r.read_bit()?;
    let has_ecog = r.read_bit()?;
    let has_karnofsky = r.read_bit()?;
    let has_shlink = r.read_bit()?;
    let reserved = r.read_bit()?;
    if reserved {
        return Err(malformed("non-zero reserved flag bit"));
    }

    // 2. Patient
    let id_sys_ref = pull_pool_text(&mut str_pool, m, text, MAX_ID_SYSTEM_LEN)?;
    validate_uri(text.slice_ref(id_sys_ref), MAX_ID_SYSTEM_LEN)?;
    sum.patient.id_system = id_sys_ref;
    sum.patient.id_value = pull_pool_text(&mut str_pool, m, text, MAX_ID_VALUE_LEN)?;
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
    sum.patient.gender = r.read_bits(2)? as u8;

    // 3. Optional Practitioner
    if has_practitioner {
        sum.practitioner.present = true;
        let has_phone = r.read_bit()?;
        sum.practitioner.name = pull_pool_text(&mut str_pool, m, text, MAX_ONC_NAME_LEN)?;
        if has_phone {
            sum.practitioner.phone = pull_pool_text(&mut str_pool, m, text, MAX_PHONE_LEN)?;
        }
    }

    // 4. Optional Organization
    if has_organization {
        sum.organization.present = true;
        let has_phone = r.read_bit()?;
        sum.organization.name = pull_pool_text(&mut str_pool, m, text, MAX_CENTER_NAME_LEN)?;
        if has_phone {
            sum.organization.phone = pull_pool_text(&mut str_pool, m, text, MAX_PHONE_LEN)?;
        }
    }

    // 5. Primary Cancer Condition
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
    if lat > 4 {
        return Err(malformed("invalid laterality code"));
    }
    sum.primary_cancer.laterality = lat;
    let has_icd10 = r.read_bit()?;
    let has_snomed = r.read_bit()?;
    let has_hist = r.read_bit()?;
    let has_body_site = r.read_bit()?;
    let has_hist_morph = r.read_bit()?;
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
    if has_hist_morph {
        sum.primary_cancer.has_histology_morph = true;
        sum.primary_cancer.histology_morph_cc = read_cc(&mut r, &mut str_pool, m, text)?;
    }
    sum.primary_cancer.diagnosis_date = read_onc_date_bits(&mut r)?;

    // 6. Optional Staging (TNM or non-TNM)
    if has_staging {
        sum.primary_cancer.staging.present = true;
        let sk = r.read_bits(2)? as u8;
        if sk > STAGING_KIND_NON_TNM {
            return Err(malformed("invalid staging_kind code"));
        }
        sum.primary_cancer.staging.staging_kind = sk;
        if sk == STAGING_KIND_NON_TNM {
            sum.primary_cancer.staging.stage_group = STAGE_GROUP_CC_CODE;
            sum.primary_cancer.staging.stage_code_cc = read_cc(&mut r, &mut str_pool, m, text)?;
            sum.primary_cancer.staging.stage_group_cc = read_cc(&mut r, &mut str_pool, m, text)?;
            let has_custom_method = r.read_bit()?;
            let has_d = r.read_bit()?;
            sum.primary_cancer.staging.has_custom_method = has_custom_method;
            if has_custom_method {
                sum.primary_cancer.staging.method_cc = read_cc(&mut r, &mut str_pool, m, text)?;
            }
            if has_d {
                sum.primary_cancer.staging.staging_date = read_onc_date_bits(&mut r)?;
            }
        } else {
            let sg = r.read_bits(4)? as u8;
            if sg as usize >= STAGE_GROUPS.len() && sg != STAGE_GROUP_CC_CODE {
                return Err(malformed("invalid stageGroup code"));
            }
            sum.primary_cancer.staging.stage_group = sg;
            if sg == STAGE_GROUP_CC_CODE {
                sum.primary_cancer.staging.stage_group_cc = read_cc(&mut r, &mut str_pool, m, text)?;
            }
            let has_custom_method = r.read_bit()?;
            let has_t = r.read_bit()?;
            let has_n = r.read_bit()?;
            let has_m = r.read_bit()?;
            let has_d = r.read_bit()?;
            sum.primary_cancer.staging.has_custom_method = has_custom_method;
            sum.primary_cancer.staging.has_t = has_t;
            sum.primary_cancer.staging.has_n = has_n;
            sum.primary_cancer.staging.has_m = has_m;
            if has_custom_method {
                sum.primary_cancer.staging.method_cc = read_cc(&mut r, &mut str_pool, m, text)?;
            }
            if has_t {
                sum.primary_cancer.staging.t_cc = read_cc(&mut r, &mut str_pool, m, text)?;
            }
            if has_n {
                sum.primary_cancer.staging.n_cc = read_cc(&mut r, &mut str_pool, m, text)?;
            }
            if has_m {
                sum.primary_cancer.staging.m_cc = read_cc(&mut r, &mut str_pool, m, text)?;
            }
            if has_d {
                sum.primary_cancer.staging.staging_date = read_onc_date_bits(&mut r)?;
            }
        }
    }

    // 7. Optional Metastatic Sites
    if has_metastatic {
        let count = (r.read_bits(3)? as u8) + 1;
        sum.primary_cancer.metastatic_len = count;
        for i in 0..count as usize {
            let code = r.read_bits(4)? as u8;
            if code > METASTATIC_CUSTOM_CODE {
                return Err(malformed("invalid metastatic site code"));
            }
            let clinical_status = r.read_bits(3)? as u8;
            if clinical_status as usize >= CLINICAL_STATUSES.len() {
                return Err(malformed("invalid metastatic clinicalStatus code"));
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
            put(&mut sum.primary_cancer.metastatic, i, MetastaticSite { code, custom, clinical_status });
        }
    }

    // 7b. Optional Cancer Disease Status
    if r.read_bit()? {
        sum.disease_status.present = true;
        let ds_st = r.read_bits(3)? as u8;
        if ds_st as usize >= DISEASE_STATUSES.len() && ds_st != DISEASE_STATUS_CC_CODE {
            return Err(malformed("invalid diseaseStatus code"));
        }
        sum.disease_status.status = ds_st;
        if ds_st == DISEASE_STATUS_CC_CODE {
            sum.disease_status.status_cc = read_cc(&mut r, &mut str_pool, m, text)?;
        }
        let has_d = r.read_bit()?;
        let ev_len = r.read_bits(3)? as u8;
        if ev_len as usize > MAX_DISEASE_EVIDENCE {
            return Err(malformed("diseaseStatus evidenceTypes count out of range"));
        }
        sum.disease_status.evidence_types_len = ev_len;
        if has_d {
            sum.disease_status.date = read_onc_date_bits(&mut r)?;
        }
        for i in 0..ev_len as usize {
            let ev = read_cc(&mut r, &mut str_pool, m, text)?;
            put(&mut sum.disease_status.evidence_types, i, ev);
        }
    }

    // 8. Optional Performance Status
    if has_ecog {
        let e = r.read_bits(3)? as u8;
        if e > 4 {
            return Err(malformed("invalid ECOG score"));
        }
        sum.has_ecog = true;
        sum.ecog = e;
        if r.read_bit()? {
            sum.ecog_date = read_onc_date_bits(&mut r)?;
        }
    }
    if has_karnofsky {
        let k = r.read_bits(4)? as u8;
        if k > 9 {
            return Err(malformed("invalid Karnofsky score"));
        }
        sum.has_karnofsky = true;
        sum.karnofsky = (k + 1) * 10;
        if r.read_bit()? {
            sum.karnofsky_date = read_onc_date_bits(&mut r)?;
        }
    }

    // 9. Biomarkers
    let b_len = r.read_bits(5)? as u8;
    if b_len as usize > MAX_BIOMARKERS {
        return Err(malformed("biomarkers count out of range"));
    }
    sum.biomarkers_len = b_len;
    for i in 0..b_len as usize {
        let is_variant = r.read_bit()?;
        let mcode = r.read_bits(5)? as u8;
        if mcode > BIOMARKER_CUSTOM_CODE {
            return Err(malformed("invalid biomarker code"));
        }
        if mcode < BIOMARKER_CUSTOM_CODE {
            let spec = BIOMARKERS.get(mcode as usize).ok_or(malformed("invalid biomarker"))?;
            if spec.is_variant != is_variant {
                return Err(malformed("biomarker kind mismatch for built-in marker"));
            }
        }
        let has_note = r.read_bit()?;
        let has_td = r.read_bit()?;
        let custom_cc = if mcode == BIOMARKER_CUSTOM_CODE {
            read_cc(&mut r, &mut str_pool, m, text)?
        } else {
            CodeableConcept::default()
        };
        let (status, status_cc, val_qty, has_interpretation, interpretation_cc, status_text) =
            if is_variant {
                let st = r.read_bits(2)? as u8;
                let has_st = r.read_bit()?;
                let st_text = if has_st {
                    pull_pool_text(&mut str_pool, m, text, MAX_CC_TEXT_LEN)?
                } else {
                    StrRef::EMPTY
                };
                (
                    st,
                    CodeableConcept::default(),
                    OncQuantity::default(),
                    false,
                    CodeableConcept::default(),
                    st_text,
                )
            } else {
                let st = r.read_bits(4)? as u8;
                if st as usize >= TUMOR_MARKER_STATUSES.len()
                    && st != BIOMARKER_STATUS_QTY_CODE
                    && st != BIOMARKER_STATUS_CC_CODE
                {
                    return Err(malformed("invalid tumor marker status"));
                }
                let (st_cc, vq) = if st == BIOMARKER_STATUS_QTY_CODE {
                    (CodeableConcept::default(), read_onc_quantity(&mut r, &mut str_pool, m, text)?)
                } else if st == BIOMARKER_STATUS_CC_CODE {
                    (read_cc(&mut r, &mut str_pool, m, text)?, OncQuantity::default())
                } else {
                    (CodeableConcept::default(), OncQuantity::default())
                };
                let has_interp = r.read_bit()?;
                let interp_cc = if has_interp {
                    read_cc(&mut r, &mut str_pool, m, text)?
                } else {
                    CodeableConcept::default()
                };
                (st, st_cc, vq, has_interp, interp_cc, StrRef::EMPTY)
            };
        let note = if has_note {
            pull_pool_text(&mut str_pool, m, text, MAX_VARIANT_NOTE_LEN)?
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
                is_variant,
                marker_code: mcode,
                custom_cc,
                status,
                status_cc,
                val_qty,
                has_interpretation,
                interpretation_cc,
                status_text,
                note,
                test_date,
            },
        );
    }

    // 10. Systemic Therapy Regimens
    let reg_len = r.read_bits(4)? as u8;
    if reg_len as usize > MAX_REGIMENS {
        return Err(malformed("regimens count out of range"));
    }
    sum.regimens_len = reg_len;
    for i in 0..reg_len as usize {
        let has_med_cc = r.read_bit()?;
        let (name, med_cc) = if has_med_cc {
            let cc = read_cc(&mut r, &mut str_pool, m, text)?;
            (StrRef::EMPTY, cc)
        } else {
            let n = pull_pool_text(&mut str_pool, m, text, MAX_REGIMEN_NAME_LEN)?;
            (n, CodeableConcept::default())
        };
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
        if status as usize >= THERAPY_STATUSES.len() {
            return Err(malformed("invalid regimen status"));
        }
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
                has_med_cc,
                name,
                med_cc,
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

    // 11. Radiation Courses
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
        let (modality_cc, has_technique_cc, technique_cc) =
            if modality == RADIATION_MODALITY_CC_CODE {
                let mcc = read_cc(&mut r, &mut str_pool, m, text)?;
                let has_t = r.read_bit()?;
                let tcc = if has_t {
                    read_cc(&mut r, &mut str_pool, m, text)?
                } else {
                    CodeableConcept::default()
                };
                (mcc, has_t, tcc)
            } else {
                (CodeableConcept::default(), false, CodeableConcept::default())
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
                has_technique_cc,
                technique_cc,
                total_dose_cgy,
                fractions,
                start_date,
                end_date,
            },
        );
    }

    // 12. Cancer Surgeries
    let surg_len = r.read_bits(3)? as u8;
    if surg_len as usize > MAX_SURGERIES {
        return Err(malformed("surgeries count out of range"));
    }
    sum.surgeries_len = surg_len;
    for i in 0..surg_len as usize {
        let has_proc_cc = r.read_bit()?;
        let (procedure, proc_cc) = if has_proc_cc {
            (StrRef::EMPTY, read_cc(&mut r, &mut str_pool, m, text)?)
        } else {
            (pull_pool_text(&mut str_pool, m, text, MAX_PROCEDURE_LEN)?, CodeableConcept::default())
        };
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
        put(
            &mut sum.surgeries,
            i,
            Surgery { has_proc_cc, procedure, proc_cc, date, margins, margins_cc },
        );
    }

    // 13. Optional Embedded SMART Health Link
    if has_shlink {
        sum.shlink = decode_shlink_pooled(&mut r, m, text, &mut str_pool)?;
    }

    r.finish()?;
    str_pool.finish()?;
    Ok(())
}
