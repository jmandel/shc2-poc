//! Strict zero-float JSON input parser for `AdiPolst` (`shc_encode`).
//! Rejects unknown keys, duplicate keys, control characters, invalid dates, and out-of-range values.

use crate::model::*;
use shc2_codec_kit::{limit, malformed, parse_shlink_json, Av, Buf, JsonReader, Mem, StrRef, R};

fn mark_seen(mask: &mut u32, bit: u32) -> R<()> {
    let flag = 1u32 << bit;
    if (*mask & flag) != 0 {
        return Err(malformed("duplicate JSON key"));
    }
    *mask |= flag;
    Ok(())
}

fn parse_text_field<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let sr = r.parse_str(m, pool, max_len)?;
    validate_text(pool.slice_ref(sr), max_len)?;
    Ok(sr)
}

fn parse_date_field<M: Mem>(r: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<u32> {
    let sr = r.parse_str(m, pool, 16)?;
    parse_iso_date(pool.slice_ref(sr))
}

fn parse_coding<M: Mem>(r: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Coding> {
    let mut c = Coding::default();
    let mut seen: u32 = 0;
    r.read_object(|jr, key| {
        if key == b"system" {
            mark_seen(&mut seen, 0)?;
            c.system = parse_text_field(jr, m, pool, MAX_CC_SYSTEM_LEN)?;
            c.has_system = true;
        } else if key == b"code" {
            mark_seen(&mut seen, 1)?;
            c.code = parse_text_field(jr, m, pool, MAX_CC_CODE_LEN)?;
            c.has_code = true;
        } else if key == b"display" {
            mark_seen(&mut seen, 2)?;
            c.display = parse_text_field(jr, m, pool, MAX_CC_DISPLAY_LEN)?;
            c.has_display = true;
        } else {
            return Err(malformed("unknown field in Coding"));
        }
        Ok(())
    })?;
    if !c.has_system && !c.has_code && !c.has_display {
        return Err(malformed("Coding requires at least one of system, code, or display"));
    }
    Ok(c)
}

#[inline(never)]
fn parse_cc<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    let mut cc = CustomCc::default();
    let mut seen: u32 = 0;
    r.read_object(|jr, key| {
        if key == b"coding" {
            mark_seen(&mut seen, 0)?;
            if codings.n > u16::MAX as usize {
                return Err(limit("too many codings in card"));
            }
            cc.coding_start = codings.n as u16;
            let mut count = 0usize;
            jr.read_array(|ar| {
                if count >= MAX_CC_CODINGS {
                    return Err(limit("CodeableConcept.coding exceeds 4 entries"));
                }
                let c = parse_coding(ar, m, pool)?;
                codings.push(m, c)?;
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("CodeableConcept.coding must not be empty"));
            }
            cc.coding_len = count as u8;
        } else if key == b"text" {
            mark_seen(&mut seen, 1)?;
            cc.text = parse_text_field(jr, m, pool, MAX_CC_TEXT_LEN)?;
            cc.has_text = true;
        } else {
            return Err(malformed("unknown field in CodeableConcept"));
        }
        Ok(())
    })?;
    if cc.coding_len == 0 && !cc.has_text {
        return Err(malformed("CodeableConcept requires non-empty coding or text"));
    }
    Ok(cc)
}

fn parse_enum_or_cc<M: Mem, F>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    custom_code: u8,
    err_msg: &'static str,
    match_kw: F,
) -> R<(u8, CustomCc)>
where
    F: FnOnce(&[u8]) -> Option<u8>,
{
    match r.peek() {
        Some(b'{') => {
            let cc = parse_cc(r, m, pool, codings)?;
            Ok((custom_code, cc))
        }
        Some(b'"') => {
            let sr = r.parse_str(m, pool, 32)?;
            match match_kw(pool.slice_ref(sr)) {
                Some(v) => Ok((v, CustomCc::default())),
                None => Err(malformed(err_msg)),
            }
        }
        _ => Err(malformed(err_msg)),
    }
}

fn parse_patient<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut shc2_codec_kit::Buf,
) -> R<Patient> {
    let mut p = Patient::default();
    let mut seen: u32 = 0;

    r.read_object(|jr, key| {
        if key == b"family" {
            mark_seen(&mut seen, 0)?;
            p.family = parse_text_field(jr, m, pool, MAX_NAME_PART_LEN)?;
        } else if key == b"given" {
            mark_seen(&mut seen, 1)?;
            jr.read_array(|ar| {
                if p.ngiven as usize >= MAX_GIVEN {
                    return Err(limit("patient.given exceeds 4 entries"));
                }
                let g = parse_text_field(ar, m, pool, MAX_NAME_PART_LEN)?;
                if let Some(slot) = p.given.get_mut(p.ngiven as usize) {
                    *slot = g;
                }
                p.ngiven += 1;
                Ok(())
            })?;
            if p.ngiven == 0 {
                return Err(malformed("patient.given must contain 1..=4 entries"));
            }
        } else if key == b"birthDate" {
            mark_seen(&mut seen, 2)?;
            p.birth_days = parse_date_field(jr, m, pool)?;
        } else if key == b"gender" {
            mark_seen(&mut seen, 3)?;
            let sr = jr.parse_str(m, pool, 16)?;
            p.gender = match pool.slice_ref(sr) {
                b"male" => GENDER_MALE,
                b"female" => GENDER_FEMALE,
                b"other" => GENDER_OTHER,
                b"unknown" => GENDER_UNKNOWN,
                _ => return Err(malformed("invalid patient.gender")),
            };
        } else if key == b"addressCityState" {
            mark_seen(&mut seen, 4)?;
            p.address_city_state = parse_text_field(jr, m, pool, MAX_ADDR_LEN)?;
            p.has_address = true;
        } else {
            return Err(malformed("unknown field in patient"));
        }
        Ok(())
    })?;

    if (seen & 0b111) != 0b111 {
        return Err(malformed("patient requires family, given, and birthDate"));
    }
    Ok(p)
}

fn parse_orders<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<PolstOrders> {
    let mut o = PolstOrders { present: true, ..PolstOrders::default() };
    let mut seen: u32 = 0;

    r.read_object(|jr, key| {
        if key == b"cpr" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                CPR_CUSTOM,
                "invalid orders.cpr",
                |s| match s {
                    b"attempt-cpr" => Some(CPR_ATTEMPT),
                    b"dnr" => Some(CPR_DNR),
                    _ => None,
                },
            )?;
            o.cpr = code;
            o.cpr_cc = cc;
        } else if key == b"medicalInterventions" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                INTERV_CUSTOM,
                "invalid orders.medicalInterventions",
                |s| match s {
                    b"full-treatment" => Some(INTERV_FULL),
                    b"selective-treatment" => Some(INTERV_SELECTIVE),
                    b"comfort-focused" => Some(INTERV_COMFORT),
                    _ => None,
                },
            )?;
            o.medical_interventions = code;
            o.medical_interventions_cc = cc;
        } else if key == b"intubation" {
            mark_seen(&mut seen, 2)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                INTUB_CUSTOM,
                "invalid orders.intubation",
                |s| match s {
                    b"allowed" => Some(INTUB_ALLOWED),
                    b"trial-only" => Some(INTUB_TRIAL),
                    b"do-not-intubate" => Some(INTUB_DNI),
                    _ => None,
                },
            )?;
            o.intubation = code;
            o.intubation_cc = cc;
        } else if key == b"artificialNutrition" {
            mark_seen(&mut seen, 3)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                NUTR_CUSTOM,
                "invalid orders.artificialNutrition",
                |s| match s {
                    b"long-term" => Some(NUTR_LONG_TERM),
                    b"trial-only" => Some(NUTR_TRIAL),
                    b"none" => Some(NUTR_NONE),
                    _ => None,
                },
            )?;
            o.artificial_nutrition = code;
            o.artificial_nutrition_cc = cc;
        } else if key == b"ivFluids" {
            mark_seen(&mut seen, 4)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                IV_CUSTOM,
                "invalid orders.ivFluids",
                |s| match s {
                    b"allowed" => Some(IV_ALLOWED),
                    b"comfort-only" => Some(IV_COMFORT),
                    b"none" => Some(IV_NONE),
                    _ => None,
                },
            )?;
            o.iv_fluids = code;
            o.iv_fluids_cc = cc;
        } else if key == b"antibiotics" {
            mark_seen(&mut seen, 5)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                ABX_CUSTOM,
                "invalid orders.antibiotics",
                |s| match s {
                    b"full" => Some(ABX_FULL),
                    b"comfort-only" => Some(ABX_COMFORT),
                    b"none" => Some(ABX_NONE),
                    _ => None,
                },
            )?;
            o.antibiotics = code;
            o.antibiotics_cc = cc;
        } else if key == b"hospitalTransfer" {
            mark_seen(&mut seen, 6)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                XFER_CUSTOM,
                "invalid orders.hospitalTransfer",
                |s| match s {
                    b"transfer-if-needed" => Some(XFER_IF_NEEDED),
                    b"comfort-only-transfer" => Some(XFER_COMFORT),
                    b"do-not-transfer" => Some(XFER_DO_NOT),
                    _ => None,
                },
            )?;
            o.hospital_transfer = code;
            o.hospital_transfer_cc = cc;
        } else if key == b"additionalOrderText" {
            mark_seen(&mut seen, 7)?;
            o.additional_text = parse_text_field(jr, m, pool, MAX_ORDER_TEXT_LEN)?;
            o.has_additional_text = true;
        } else {
            return Err(malformed("unknown field in orders"));
        }
        Ok(())
    })?;

    if (seen & 0b11) != 0b11 {
        return Err(malformed("orders requires cpr and medicalInterventions"));
    }
    Ok(o)
}

fn parse_proxy<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<HealthcareProxy> {
    let mut pr = HealthcareProxy::default();
    let mut seen: u32 = 0;

    r.read_object(|jr, key| {
        if key == b"name" {
            mark_seen(&mut seen, 0)?;
            pr.name = parse_text_field(jr, m, pool, MAX_FULL_NAME_LEN)?;
        } else if key == b"relationship" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                REL_CUSTOM,
                "invalid proxy.relationship",
                |s| match s {
                    b"spouse" => Some(REL_SPOUSE),
                    b"child" => Some(REL_CHILD),
                    b"parent" => Some(REL_PARENT),
                    b"sibling" => Some(REL_SIBLING),
                    b"domestic-partner" => Some(REL_DOMESTIC_PARTNER),
                    b"friend" => Some(REL_FRIEND),
                    b"attorney" => Some(REL_ATTORNEY),
                    b"guardian" => Some(REL_GUARDIAN),
                    b"other" => Some(REL_OTHER),
                    _ => None,
                },
            )?;
            pr.relationship = code;
            pr.relationship_cc = cc;
        } else if key == b"phone" {
            mark_seen(&mut seen, 2)?;
            pr.phone = parse_text_field(jr, m, pool, MAX_PHONE_LEN)?;
        } else if key == b"alternatePhone" {
            mark_seen(&mut seen, 3)?;
            pr.alt_phone = parse_text_field(jr, m, pool, MAX_PHONE_LEN)?;
            pr.has_alt_phone = true;
        } else if key == b"email" {
            mark_seen(&mut seen, 4)?;
            pr.email = parse_text_field(jr, m, pool, MAX_EMAIL_LEN)?;
            pr.has_email = true;
        } else if key == b"scope" {
            mark_seen(&mut seen, 5)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                SCOPE_CUSTOM,
                "invalid proxy.scope",
                |s| match s {
                    b"full-healthcare" => Some(SCOPE_FULL),
                    b"end-of-life-only" => Some(SCOPE_EOL),
                    b"mental-health-included" => Some(SCOPE_MENTAL_HEALTH),
                    _ => None,
                },
            )?;
            pr.scope = code;
            pr.scope_cc = cc;
        } else {
            return Err(malformed("unknown field in proxy"));
        }
        Ok(())
    })?;

    // name (0), relationship (1), phone (2), scope (5) are required
    if (seen & ((1 << 0) | (1 << 1) | (1 << 2) | (1 << 5))) != ((1 << 0) | (1 << 1) | (1 << 2) | (1 << 5)) {
        return Err(malformed("proxy requires name, relationship, phone, and scope"));
    }
    Ok(pr)
}

fn parse_preferences<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CarePreferences> {
    let mut pref = CarePreferences { present: true, ..CarePreferences::default() };
    let mut seen: u32 = 0;

    r.read_object(|jr, key| {
        if key == b"organDonation" {
            mark_seen(&mut seen, 0)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                ORGAN_CUSTOM,
                "invalid preferences.organDonation",
                |s| match s {
                    b"unspecified" => Some(ORGAN_UNSPECIFIED),
                    b"yes-any" => Some(ORGAN_YES_ANY),
                    b"yes-specified" => Some(ORGAN_YES_SPECIFIED),
                    b"no" => Some(ORGAN_NO),
                    _ => None,
                },
            )?;
            pref.organ_donation = code;
            pref.organ_donation_cc = cc;
        } else if key == b"autopsy" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                AUTOPSY_CUSTOM,
                "invalid preferences.autopsy",
                |s| match s {
                    b"unspecified" => Some(AUTOPSY_UNSPECIFIED),
                    b"allowed" => Some(AUTOPSY_ALLOWED),
                    b"not-wanted" => Some(AUTOPSY_NOT_WANTED),
                    _ => None,
                },
            )?;
            pref.autopsy = code;
            pref.autopsy_cc = cc;
        } else if key == b"preferredPlaceOfCare" {
            mark_seen(&mut seen, 2)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                PLACE_CUSTOM,
                "invalid preferences.preferredPlaceOfCare",
                |s| match s {
                    b"no-preference" => Some(PLACE_NO_PREF),
                    b"home" => Some(PLACE_HOME),
                    b"hospice" => Some(PLACE_HOSPICE),
                    b"hospital" => Some(PLACE_HOSPITAL),
                    _ => None,
                },
            )?;
            pref.preferred_place = code;
            pref.preferred_place_cc = cc;
        } else if key == b"religiousOrCulturalNote" {
            mark_seen(&mut seen, 3)?;
            pref.religious_note = parse_text_field(jr, m, pool, MAX_RELIGIOUS_NOTE_LEN)?;
            pref.has_religious_note = true;
        } else if key == b"whatMattersMost" {
            mark_seen(&mut seen, 4)?;
            pref.what_matters = parse_text_field(jr, m, pool, MAX_WHAT_MATTERS_LEN)?;
            pref.has_what_matters = true;
        } else {
            return Err(malformed("unknown field in preferences"));
        }
        Ok(())
    })?;

    if pref.is_empty_values() {
        return Err(malformed("preferences must set at least one non-default value or note"));
    }
    Ok(pref)
}

fn parse_attestation<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Attestation> {
    let mut a = Attestation { present: true, ..Attestation::default() };
    let mut seen: u32 = 0;

    r.read_object(|jr, key| {
        if key == b"patientSignedDate" {
            mark_seen(&mut seen, 0)?;
            a.patient_signed_days = parse_date_field(jr, m, pool)?;
            a.has_patient_signed = true;
        } else if key == b"clinicianName" {
            mark_seen(&mut seen, 1)?;
            a.clinician_name = parse_text_field(jr, m, pool, MAX_FULL_NAME_LEN)?;
            a.has_clinician_name = true;
        } else if key == b"clinicianRole" {
            mark_seen(&mut seen, 2)?;
            let (code, cc) = parse_enum_or_cc(
                jr,
                m,
                pool,
                codings,
                ROLE_CUSTOM,
                "invalid attestation.clinicianRole",
                |s| match s {
                    b"md-do" => Some(ROLE_MD_DO),
                    b"np" => Some(ROLE_NP),
                    b"pa" => Some(ROLE_PA),
                    _ => None,
                },
            )?;
            a.clinician_role = code;
            a.clinician_role_cc = cc;
        } else if key == b"clinicianNpi" {
            mark_seen(&mut seen, 3)?;
            let sr = jr.parse_str(m, pool, 16)?;
            a.clinician_npi = parse_npi(pool.slice_ref(sr))?;
            a.has_clinician_npi = true;
        } else if key == b"clinicianPhone" {
            mark_seen(&mut seen, 4)?;
            a.clinician_phone = parse_text_field(jr, m, pool, MAX_PHONE_LEN)?;
            a.has_clinician_phone = true;
        } else if key == b"clinicianSignedDate" {
            mark_seen(&mut seen, 5)?;
            a.clinician_signed_days = parse_date_field(jr, m, pool)?;
            a.has_clinician_signed = true;
        } else if key == b"witnesses" {
            mark_seen(&mut seen, 6)?;
            jr.read_array(|ar| {
                if a.nwitnesses as usize >= MAX_WITNESSES {
                    return Err(limit("attestation.witnesses exceeds 2 entries"));
                }
                let w = parse_text_field(ar, m, pool, MAX_FULL_NAME_LEN)?;
                if let Some(slot) = a.witnesses.get_mut(a.nwitnesses as usize) {
                    *slot = w;
                }
                a.nwitnesses += 1;
                Ok(())
            })?;
        } else if key == b"notarized" {
            mark_seen(&mut seen, 7)?;
            a.notarized = jr.parse_bool()?;
        } else {
            return Err(malformed("unknown field in attestation"));
        }
        Ok(())
    })?;

    if a.is_empty_values() {
        return Err(malformed("attestation must contain at least one recorded attestation detail"));
    }
    Ok(a)
}

pub fn parse_model<M: Mem>(m: &mut M, input: &[u8]) -> R<AdiPolstModel> {
    if input.is_empty() {
        return Err(malformed("empty JSON input"));
    }
    let mut model = AdiPolstModel::new(m)?;
    let mut jr = JsonReader::new(input);
    let mut seen: u32 = 0;

    jr.read_object(|r, key| {
        if key == b"patient" {
            mark_seen(&mut seen, 0)?;
            model.patient = parse_patient(r, m, &mut model.pool)?;
        } else if key == b"documentType" {
            mark_seen(&mut seen, 1)?;
            let (code, cc) = parse_enum_or_cc(
                r,
                m,
                &mut model.pool,
                &mut model.codings,
                DOC_CUSTOM,
                "invalid documentType",
                |s| match s {
                    b"polst" => Some(DOC_POLST),
                    b"advance-directive" => Some(DOC_ADVANCE_DIRECTIVE),
                    b"combined" => Some(DOC_COMBINED),
                    _ => None,
                },
            )?;
            model.document_type = code;
            model.document_type_cc = cc;
        } else if key == b"effectiveDate" {
            mark_seen(&mut seen, 2)?;
            model.effective_days = parse_date_field(r, m, &mut model.pool)?;
        } else if key == b"reviewDate" {
            mark_seen(&mut seen, 3)?;
            model.review_days = parse_date_field(r, m, &mut model.pool)?;
            model.has_review_date = true;
        } else if key == b"jurisdiction" {
            mark_seen(&mut seen, 4)?;
            model.jurisdiction = parse_text_field(r, m, &mut model.pool, MAX_JURISDICTION_LEN)?;
            model.has_jurisdiction = true;
        } else if key == b"orders" {
            mark_seen(&mut seen, 5)?;
            model.orders = parse_orders(r, m, &mut model.pool, &mut model.codings)?;
        } else if key == b"proxies" {
            mark_seen(&mut seen, 6)?;
            r.read_array(|ar| {
                if model.nproxies as usize >= MAX_PROXIES {
                    return Err(limit("proxies exceeds 4 entries"));
                }
                let pr = parse_proxy(ar, m, &mut model.pool, &mut model.codings)?;
                if let Some(slot) = model.proxies.get_mut(model.nproxies as usize) {
                    *slot = pr;
                }
                model.nproxies += 1;
                Ok(())
            })?;
        } else if key == b"preferences" {
            mark_seen(&mut seen, 7)?;
            model.preferences = parse_preferences(r, m, &mut model.pool, &mut model.codings)?;
        } else if key == b"attestation" {
            mark_seen(&mut seen, 8)?;
            model.attestation = parse_attestation(r, m, &mut model.pool, &mut model.codings)?;
        } else if key == b"shlink" {
            mark_seen(&mut seen, 9)?;
            let shl = parse_shlink_json(r, m, &mut model.pool)?;
            validate_text(model.pool.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
            if shl.has_flag {
                validate_text(model.pool.slice_ref(shl.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
            }
            if shl.has_label {
                validate_text(model.pool.slice_ref(shl.label), shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN)?;
            }
            model.shlink = shl;
        } else {
            return Err(malformed("unknown top-level field"));
        }
        Ok(())
    })?;

    jr.ensure_eof()?;

    // patient (0), documentType (1), effectiveDate (2) are required
    if (seen & 0b111) != 0b111 {
        return Err(malformed("patient, documentType, and effectiveDate are required"));
    }
    if model.has_review_date && model.review_days < model.effective_days {
        return Err(malformed("reviewDate must be on or after effectiveDate"));
    }
    if !model.orders.present && model.nproxies == 0 && !model.preferences.present {
        return Err(malformed("at least one of orders, proxies, or preferences is required"));
    }

    Ok(model)
}
