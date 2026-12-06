//! Strict zero-float JSON parser for `OncologySummary` (`shc_encode` input).

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::{
    limit, malformed, parse_shlink_json, put, Buf, JsonReader, Mem, StrRef, R,
};

fn mark_seen(mask: &mut u32, bit: u32) -> R<()> {
    let f = 1u32 << bit;
    if (*mask & f) != 0 {
        return Err(malformed("duplicate JSON field"));
    }
    *mask |= f;
    Ok(())
}

fn parse_text<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let s = jr.parse_str(m, pool, max_len)?;
    validate_text(pool.slice_ref(s), max_len)?;
    Ok(s)
}

fn parse_date_field<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<OncDate> {
    let s = jr.parse_str(m, pool, 16)?;
    parse_onc_date(pool.slice_ref(s))
}

fn parse_coding<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Coding> {
    let mut c = Coding::default();
    let mut seen = 0u32;
    let mut has_system = false;
    jr.read_object(|r, key| {
        if key == b"system" {
            mark_seen(&mut seen, 0)?;
            let s = r.parse_str(m, pool, MAX_CODING_SYSTEM_LEN)?;
            let slice = pool.slice_ref(s);
            validate_uri(slice, MAX_CODING_SYSTEM_LEN)?;
            match lookup_builtin_system(slice) {
                Some(kind) => {
                    c.system_kind = kind;
                    c.system = StrRef::EMPTY;
                }
                None => {
                    c.system_kind = 0;
                    c.system = s;
                }
            }
            has_system = true;
        } else if key == b"code" {
            mark_seen(&mut seen, 1)?;
            c.code = parse_text(r, m, pool, MAX_CODING_CODE_LEN)?;
        } else if key == b"display" {
            mark_seen(&mut seen, 2)?;
            c.display = parse_text(r, m, pool, MAX_CODING_DISPLAY_LEN)?;
        } else {
            return Err(malformed("unknown field in Coding"));
        }
        Ok(())
    })?;
    if !has_system {
        return Err(malformed("Coding.system is required"));
    }
    if c.code.is_empty() {
        return Err(malformed("Coding.code is required"));
    }
    Ok(c)
}

fn parse_codeable_concept<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
) -> R<CodeableConcept> {
    let mut cc = CodeableConcept::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"coding" {
            mark_seen(&mut seen, 0)?;
            r.read_array(|ar| {
                if cc.coding_len as usize >= MAX_CC_CODINGS {
                    return Err(limit("CodeableConcept.coding exceeds 4 entries"));
                }
                let coding = parse_coding(ar, m, pool)?;
                put(&mut cc.codings, cc.coding_len as usize, coding);
                cc.coding_len += 1;
                Ok(())
            })?;
            if cc.coding_len == 0 {
                return Err(malformed("CodeableConcept.coding must not be empty"));
            }
        } else if key == b"text" {
            mark_seen(&mut seen, 1)?;
            cc.text = parse_text(r, m, pool, MAX_CC_TEXT_LEN)?;
        } else {
            return Err(malformed("unknown field in CodeableConcept"));
        }
        Ok(())
    })?;
    if !cc.is_present() {
        return Err(malformed("CodeableConcept must specify coding or text"));
    }
    Ok(cc)
}

fn parse_enum_or_cc<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    max_slug: usize,
    lookup: fn(&[u8]) -> Option<u8>,
    cc_sentinel: u8,
    err_msg: &'static str,
) -> R<(u8, CodeableConcept)> {
    match jr.peek() {
        Some(b'"') => {
            let s = jr.parse_str(m, pool, max_slug)?;
            let code = lookup(pool.slice_ref(s)).ok_or(malformed(err_msg))?;
            Ok((code, CodeableConcept::default()))
        }
        Some(b'{') => {
            let cc = parse_codeable_concept(jr, m, pool)?;
            Ok((cc_sentinel, cc))
        }
        _ => Err(malformed(err_msg)),
    }
}

fn parse_patient<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Patient> {
    let mut p = Patient::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"family" {
            mark_seen(&mut seen, 0)?;
            p.family = parse_text(r, m, pool, MAX_FAMILY_LEN)?;
        } else if key == b"given" {
            mark_seen(&mut seen, 1)?;
            r.read_array(|ar| {
                if p.given_len as usize >= MAX_GIVEN {
                    return Err(limit("patient.given exceeds 6 entries"));
                }
                let g = parse_text(ar, m, pool, MAX_GIVEN_LEN)?;
                put(&mut p.given, p.given_len as usize, g);
                p.given_len += 1;
                Ok(())
            })?;
            if p.given_len == 0 {
                return Err(malformed("patient.given must have at least 1 name"));
            }
        } else if key == b"birthDate" {
            mark_seen(&mut seen, 2)?;
            p.birth_date = parse_date_field(r, m, pool)?;
        } else if key == b"gender" {
            mark_seen(&mut seen, 3)?;
            let s = r.parse_str(m, pool, 16)?;
            let g = lookup_gender(pool.slice_ref(s))
                .ok_or(malformed("invalid patient.gender"))?;
            p.has_gender = true;
            p.gender = g;
        } else {
            return Err(malformed("unknown field in patient"));
        }
        Ok(())
    })?;
    if p.family.is_empty() {
        return Err(malformed("patient.family is required"));
    }
    if p.given_len == 0 {
        return Err(malformed("patient.given is required"));
    }
    if !p.birth_date.is_present() {
        return Err(malformed("patient.birthDate is required"));
    }
    Ok(p)
}

fn parse_oncologist<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Oncologist> {
    let mut o = Oncologist { present: true, ..Oncologist::default() };
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"name" {
            mark_seen(&mut seen, 0)?;
            o.name = parse_text(r, m, pool, MAX_ONC_NAME_LEN)?;
        } else if key == b"centerName" {
            mark_seen(&mut seen, 1)?;
            o.center_name = parse_text(r, m, pool, MAX_CENTER_NAME_LEN)?;
        } else if key == b"phone" {
            mark_seen(&mut seen, 2)?;
            o.phone = parse_text(r, m, pool, MAX_PHONE_LEN)?;
        } else {
            return Err(malformed("unknown field in oncologist"));
        }
        Ok(())
    })?;
    if o.name.is_empty() && o.center_name.is_empty() && o.phone.is_empty() {
        return Err(malformed("oncologist must specify at least one of name, centerName, or phone"));
    }
    Ok(o)
}

fn parse_staging<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Staging> {
    let mut st = Staging { present: true, ..Staging::default() };
    let mut seen = 0u32;
    let mut has_stage_group = false;
    let mut has_kind = false;
    jr.read_object(|r, key| {
        if key == b"stageGroup" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                pool,
                16,
                lookup_stage_group,
                STAGE_GROUP_CC_CODE,
                "invalid staging.stageGroup",
            )?;
            st.stage_group = code;
            st.stage_group_cc = cc;
            has_stage_group = true;
        } else if key == b"tCategory" {
            mark_seen(&mut seen, 1)?;
            st.t_category = parse_text(r, m, pool, MAX_TNM_CAT_LEN)?;
        } else if key == b"nCategory" {
            mark_seen(&mut seen, 2)?;
            st.n_category = parse_text(r, m, pool, MAX_TNM_CAT_LEN)?;
        } else if key == b"mCategory" {
            mark_seen(&mut seen, 3)?;
            st.m_category = parse_text(r, m, pool, MAX_TNM_CAT_LEN)?;
        } else if key == b"stagingKind" {
            mark_seen(&mut seen, 4)?;
            let s = r.parse_str(m, pool, 16)?;
            match pool.slice_ref(s) {
                b"clinical" => st.staging_kind = 0,
                b"pathologic" => st.staging_kind = 1,
                _ => return Err(malformed("invalid staging.stagingKind")),
            }
            has_kind = true;
        } else if key == b"stagingDate" {
            mark_seen(&mut seen, 5)?;
            st.staging_date = parse_date_field(r, m, pool)?;
        } else {
            return Err(malformed("unknown field in staging"));
        }
        Ok(())
    })?;
    if !has_stage_group {
        return Err(malformed("staging.stageGroup is required"));
    }
    if !has_kind {
        return Err(malformed("staging.stagingKind is required"));
    }
    Ok(st)
}

fn parse_primary_cancer<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    pc: &mut PrimaryCancer,
) -> R<()> {
    *pc = PrimaryCancer::default();
    let mut seen = 0u32;
    let mut has_site = false;
    let mut has_status = false;
    jr.read_object(|r, key| {
        if key == b"site" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                pool,
                32,
                lookup_cancer_site,
                SITE_CC_CODE,
                "invalid primaryCancer.site",
            )?;
            pc.site = code;
            pc.site_cc = cc;
            has_site = true;
        } else if key == b"bodySite" {
            mark_seen(&mut seen, 9)?;
            pc.body_site_cc = parse_codeable_concept(r, m, pool)?;
            pc.has_body_site = true;
        } else if key == b"icd10Code" {
            mark_seen(&mut seen, 1)?;
            pc.icd10 = parse_text(r, m, pool, MAX_ICD10_LEN)?;
        } else if key == b"snomedCode" {
            mark_seen(&mut seen, 2)?;
            let s = r.parse_str(m, pool, MAX_SNOMED_LEN)?;
            validate_snomed_digits(pool.slice_ref(s))?;
            pc.snomed = s;
        } else if key == b"histology" {
            mark_seen(&mut seen, 3)?;
            pc.histology = parse_text(r, m, pool, MAX_HISTOLOGY_LEN)?;
        } else if key == b"laterality" {
            mark_seen(&mut seen, 4)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                pool,
                16,
                lookup_laterality,
                LATERALITY_CC_CODE,
                "invalid primaryCancer.laterality",
            )?;
            pc.laterality = code;
            pc.laterality_cc = cc;
        } else if key == b"diagnosisDate" {
            mark_seen(&mut seen, 5)?;
            pc.diagnosis_date = parse_date_field(r, m, pool)?;
        } else if key == b"clinicalStatus" {
            mark_seen(&mut seen, 6)?;
            let s = r.parse_str(m, pool, 16)?;
            pc.clinical_status = lookup_clinical_status(pool.slice_ref(s))
                .ok_or(malformed("invalid primaryCancer.clinicalStatus"))?;
            has_status = true;
        } else if key == b"staging" {
            mark_seen(&mut seen, 7)?;
            pc.staging = parse_staging(r, m, pool)?;
        } else if key == b"metastaticSites" {
            mark_seen(&mut seen, 8)?;
            r.read_array(|ar| {
                if pc.metastatic_len as usize >= MAX_METASTATIC_SITES {
                    return Err(limit("metastaticSites exceeds 8 entries"));
                }
                let s = parse_text(ar, m, pool, MAX_MET_SITE_LEN)?;
                let slice = pool.slice_ref(s);
                let item = match lookup_metastatic_site(slice) {
                    Some(code) => MetastaticSite { code, custom: StrRef::EMPTY },
                    None => MetastaticSite { code: METASTATIC_CUSTOM_CODE, custom: s },
                };
                // Reject duplicate metastatic sites
                let mut i = 0usize;
                while i < pc.metastatic_len as usize {
                    if let Some(prev) = pc.metastatic.get(i) {
                        let dup = if item.code != METASTATIC_CUSTOM_CODE {
                            prev.code == item.code
                        } else {
                            prev.code == METASTATIC_CUSTOM_CODE
                                && pool.slice_ref(prev.custom) == slice
                        };
                        if dup {
                            return Err(malformed("duplicate metastaticSites entry"));
                        }
                    }
                    i += 1;
                }
                put(&mut pc.metastatic, pc.metastatic_len as usize, item);
                pc.metastatic_len += 1;
                Ok(())
            })?;
        } else {
            return Err(malformed("unknown field in primaryCancer"));
        }
        Ok(())
    })?;
    if !has_site {
        return Err(malformed("primaryCancer.site is required"));
    }
    if !pc.diagnosis_date.is_present() {
        return Err(malformed("primaryCancer.diagnosisDate is required"));
    }
    if !has_status {
        return Err(malformed("primaryCancer.clinicalStatus is required"));
    }
    Ok(())
}

fn parse_biomarker<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Biomarker> {
    let mut b = Biomarker::default();
    let mut seen = 0u32;
    let mut has_gene = false;
    let mut has_status = false;
    jr.read_object(|r, key| {
        if key == b"geneOrMarker" {
            mark_seen(&mut seen, 0)?;
            let s = parse_text(r, m, pool, MAX_MARKER_LEN)?;
            match lookup_biomarker(pool.slice_ref(s)) {
                Some(code) => {
                    b.marker_code = code;
                    b.custom_marker = StrRef::EMPTY;
                }
                None => {
                    b.marker_code = BIOMARKER_CUSTOM_CODE;
                    b.custom_marker = s;
                }
            }
            has_gene = true;
        } else if key == b"status" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                pool,
                24,
                lookup_biomarker_status,
                BIOMARKER_STATUS_CC_CODE,
                "invalid biomarker.status",
            )?;
            b.status = code;
            b.status_cc = cc;
            has_status = true;
        } else if key == b"variantOrValue" {
            mark_seen(&mut seen, 2)?;
            b.variant_or_value = parse_text(r, m, pool, MAX_VARIANT_LEN)?;
        } else if key == b"testDate" {
            mark_seen(&mut seen, 3)?;
            b.test_date = parse_date_field(r, m, pool)?;
        } else {
            return Err(malformed("unknown field in biomarker"));
        }
        Ok(())
    })?;
    if !has_gene {
        return Err(malformed("biomarker.geneOrMarker is required"));
    }
    if !has_status {
        return Err(malformed("biomarker.status is required"));
    }
    Ok(b)
}

fn parse_regimen<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Regimen> {
    let mut reg = Regimen::default();
    let mut seen = 0u32;
    let mut has_intent = false;
    let mut has_status = false;
    jr.read_object(|r, key| {
        if key == b"name" {
            mark_seen(&mut seen, 0)?;
            reg.name = parse_text(r, m, pool, MAX_REGIMEN_NAME_LEN)?;
        } else if key == b"intent" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                pool,
                24,
                lookup_therapy_intent,
                THERAPY_INTENT_CC_CODE,
                "invalid regimen.intent",
            )?;
            reg.intent = code;
            reg.intent_cc = cc;
            has_intent = true;
        } else if key == b"status" {
            mark_seen(&mut seen, 2)?;
            let s = r.parse_str(m, pool, 32)?;
            reg.status = lookup_therapy_status(pool.slice_ref(s))
                .ok_or(malformed("invalid regimen.status"))?;
            has_status = true;
        } else if key == b"statusReason" {
            mark_seen(&mut seen, 9)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                pool,
                32,
                lookup_therapy_stop_reason,
                STATUS_REASON_CC_CODE,
                "invalid regimen.statusReason",
            )?;
            reg.has_status_reason = true;
            reg.status_reason = code;
            reg.status_reason_cc = cc;
        } else if key == b"startDate" {
            mark_seen(&mut seen, 3)?;
            reg.start_date = parse_date_field(r, m, pool)?;
        } else if key == b"endDate" {
            mark_seen(&mut seen, 4)?;
            reg.end_date = parse_date_field(r, m, pool)?;
        } else if key == b"cyclesCompleted" {
            mark_seen(&mut seen, 5)?;
            let v = r.parse_u64()?;
            if v > MAX_CYCLES as u64 {
                return Err(malformed("regimen.cyclesCompleted must be 0..=99"));
            }
            reg.has_cycles_completed = true;
            reg.cycles_completed = v as u8;
        } else if key == b"cyclesPlanned" {
            mark_seen(&mut seen, 6)?;
            let v = r.parse_u64()?;
            if v > MAX_CYCLES as u64 {
                return Err(malformed("regimen.cyclesPlanned must be 0..=99"));
            }
            reg.has_cycles_planned = true;
            reg.cycles_planned = v as u8;
        } else if key == b"cumulativeCardiotoxicNote" {
            mark_seen(&mut seen, 7)?;
            reg.cardiotoxic_note = parse_text(r, m, pool, MAX_CARDIOTOXIC_LEN)?;
        } else if key == b"immunotherapyAlert" {
            mark_seen(&mut seen, 8)?;
            reg.immunotherapy_alert = r.parse_bool()?;
        } else {
            return Err(malformed("unknown field in regimen"));
        }
        Ok(())
    })?;
    if reg.name.is_empty() {
        return Err(malformed("regimen.name is required"));
    }
    if !has_intent {
        return Err(malformed("regimen.intent is required"));
    }
    if !has_status {
        return Err(malformed("regimen.status is required"));
    }
    if !reg.start_date.is_present() {
        return Err(malformed("regimen.startDate is required"));
    }
    Ok(reg)
}

fn parse_radiation<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<RadiationCourse> {
    let mut rad = RadiationCourse::default();
    let mut seen = 0u32;
    let mut has_modality = false;
    let mut has_dose = false;
    let mut has_fractions = false;
    jr.read_object(|r, key| {
        if key == b"targetSite" {
            mark_seen(&mut seen, 0)?;
            rad.target_site = parse_text(r, m, pool, MAX_TARGET_SITE_LEN)?;
        } else if key == b"modality" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                pool,
                32,
                lookup_radiation_modality,
                RADIATION_MODALITY_CC_CODE,
                "invalid radiation.modality",
            )?;
            rad.modality = code;
            rad.modality_cc = cc;
            has_modality = true;
        } else if key == b"totalDoseCgy" {
            mark_seen(&mut seen, 2)?;
            let v = r.parse_u64()?;
            if v < 1 || v > MAX_DOSE_CGY as u64 {
                return Err(malformed("radiation.totalDoseCgy must be 1..=50000"));
            }
            rad.total_dose_cgy = v as u32;
            has_dose = true;
        } else if key == b"fractions" {
            mark_seen(&mut seen, 3)?;
            let v = r.parse_u64()?;
            if v < 1 || v > MAX_FRACTIONS as u64 {
                return Err(malformed("radiation.fractions must be 1..=100"));
            }
            rad.fractions = v as u8;
            has_fractions = true;
        } else if key == b"startDate" {
            mark_seen(&mut seen, 4)?;
            rad.start_date = parse_date_field(r, m, pool)?;
        } else if key == b"endDate" {
            mark_seen(&mut seen, 5)?;
            rad.end_date = parse_date_field(r, m, pool)?;
        } else {
            return Err(malformed("unknown field in radiation course"));
        }
        Ok(())
    })?;
    if rad.target_site.is_empty() {
        return Err(malformed("radiation.targetSite is required"));
    }
    if !has_modality {
        return Err(malformed("radiation.modality is required"));
    }
    if !has_dose {
        return Err(malformed("radiation.totalDoseCgy is required"));
    }
    if !has_fractions {
        return Err(malformed("radiation.fractions is required"));
    }
    if !rad.start_date.is_present() {
        return Err(malformed("radiation.startDate is required"));
    }
    Ok(rad)
}

fn parse_surgery<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Surgery> {
    let mut surg = Surgery::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"procedure" {
            mark_seen(&mut seen, 0)?;
            surg.procedure = parse_text(r, m, pool, MAX_PROCEDURE_LEN)?;
        } else if key == b"date" {
            mark_seen(&mut seen, 1)?;
            surg.date = parse_date_field(r, m, pool)?;
        } else if key == b"margins" {
            mark_seen(&mut seen, 2)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                pool,
                24,
                lookup_surgery_margins,
                SURGERY_MARGINS_CC_CODE,
                "invalid surgery.margins",
            )?;
            surg.margins = code;
            surg.margins_cc = cc;
        } else {
            return Err(malformed("unknown field in surgery"));
        }
        Ok(())
    })?;
    if surg.procedure.is_empty() {
        return Err(malformed("surgery.procedure is required"));
    }
    if !surg.date.is_present() {
        return Err(malformed("surgery.date is required"));
    }
    Ok(surg)
}

pub fn parse_model_json<M: Mem>(
    m: &mut M,
    input: &[u8],
    pool: &mut Buf,
    sum: &mut OncologySummary,
) -> R<()> {
    if input.is_empty() {
        return Err(malformed("empty JSON input"));
    }
    if input.len() > 64 * 1024 {
        return Err(limit("JSON input exceeds 64 KiB"));
    }
    let mut jr = JsonReader::new(input);
    *sum = OncologySummary::default();
    let mut seen = 0u32;
    let mut has_patient = false;
    let mut has_primary = false;

    jr.read_object(|r, key| {
        if key == b"patient" {
            mark_seen(&mut seen, 0)?;
            sum.patient = parse_patient(r, m, pool)?;
            has_patient = true;
        } else if key == b"oncologist" {
            mark_seen(&mut seen, 1)?;
            sum.oncologist = parse_oncologist(r, m, pool)?;
        } else if key == b"primaryCancer" {
            mark_seen(&mut seen, 2)?;
            parse_primary_cancer(r, m, pool, &mut sum.primary_cancer)?;
            has_primary = true;
        } else if key == b"ecog" {
            mark_seen(&mut seen, 3)?;
            let v = r.parse_u64()?;
            if v > 4 {
                return Err(malformed("ecog must be 0..=4"));
            }
            sum.has_ecog = true;
            sum.ecog = v as u8;
        } else if key == b"ecogDate" {
            mark_seen(&mut seen, 4)?;
            sum.ecog_date = parse_date_field(r, m, pool)?;
        } else if key == b"karnofsky" {
            mark_seen(&mut seen, 5)?;
            let v = r.parse_u64()?;
            if v < 10 || v > 100 || v % 10 != 0 {
                return Err(malformed("karnofsky must be 10..=100 in steps of 10"));
            }
            sum.has_karnofsky = true;
            sum.karnofsky = v as u8;
        } else if key == b"biomarkers" {
            mark_seen(&mut seen, 6)?;
            r.read_array(|ar| {
                if sum.biomarkers_len as usize >= MAX_BIOMARKERS {
                    return Err(limit("biomarkers exceeds 24 entries"));
                }
                let b = parse_biomarker(ar, m, pool)?;
                put(&mut sum.biomarkers, sum.biomarkers_len as usize, b);
                sum.biomarkers_len += 1;
                Ok(())
            })?;
        } else if key == b"regimens" {
            mark_seen(&mut seen, 7)?;
            r.read_array(|ar| {
                if sum.regimens_len as usize >= MAX_REGIMENS {
                    return Err(limit("regimens exceeds 12 entries"));
                }
                let reg = parse_regimen(ar, m, pool)?;
                put(&mut sum.regimens, sum.regimens_len as usize, reg);
                sum.regimens_len += 1;
                Ok(())
            })?;
        } else if key == b"radiation" {
            mark_seen(&mut seen, 8)?;
            r.read_array(|ar| {
                if sum.radiation_len as usize >= MAX_RADIATION {
                    return Err(limit("radiation exceeds 6 entries"));
                }
                let rad = parse_radiation(ar, m, pool)?;
                put(&mut sum.radiation, sum.radiation_len as usize, rad);
                sum.radiation_len += 1;
                Ok(())
            })?;
        } else if key == b"surgeries" {
            mark_seen(&mut seen, 9)?;
            r.read_array(|ar| {
                if sum.surgeries_len as usize >= MAX_SURGERIES {
                    return Err(limit("surgeries exceeds 6 entries"));
                }
                let surg = parse_surgery(ar, m, pool)?;
                put(&mut sum.surgeries, sum.surgeries_len as usize, surg);
                sum.surgeries_len += 1;
                Ok(())
            })?;
        } else if key == b"shlink" {
            mark_seen(&mut seen, 10)?;
            let shl = parse_shlink_json(r, m, pool)?;
            validate_text(pool.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
            if shl.has_flag {
                validate_text(pool.slice_ref(shl.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
            }
            if shl.has_label {
                validate_text(
                    pool.slice_ref(shl.label),
                    shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
                )?;
            }
            sum.shlink = shl;
        } else {
            return Err(malformed("unknown top-level field in OncologySummary"));
        }
        Ok(())
    })?;

    jr.ensure_eof()?;

    if !has_patient {
        return Err(malformed("patient is required"));
    }
    if !has_primary {
        return Err(malformed("primaryCancer is required"));
    }
    if sum.ecog_date.is_present() && !sum.has_ecog && !sum.has_karnofsky {
        return Err(malformed("ecogDate requires ecog or karnofsky"));
    }
    Ok(())
}
