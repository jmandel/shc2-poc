//! Strict zero-float JSON input parser for `AdiPolst` (`shc_encode`).
//! Rejects unknown keys, duplicate keys, control characters, invalid dates, and out-of-range values.

use crate::model::*;
use shc2_codec_kit::{limit, malformed, parse_shlink_json, JsonReader, Mem, StrRef, R};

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
    pool: &mut shc2_codec_kit::Buf,
    max_len: usize,
) -> R<StrRef> {
    let sr = r.parse_str(m, pool, max_len)?;
    validate_text(pool.slice_ref(sr), max_len)?;
    Ok(sr)
}

fn parse_date_field<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut shc2_codec_kit::Buf,
) -> R<u32> {
    let sr = r.parse_str(m, pool, 16)?;
    parse_iso_date(pool.slice_ref(sr))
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
    pool: &mut shc2_codec_kit::Buf,
) -> R<PolstOrders> {
    let mut o = PolstOrders { present: true, ..PolstOrders::default() };
    let mut seen: u32 = 0;

    r.read_object(|jr, key| {
        if key == b"cpr" {
            mark_seen(&mut seen, 0)?;
            let sr = jr.parse_str(m, pool, 32)?;
            o.cpr = match pool.slice_ref(sr) {
                b"attempt-cpr" => CPR_ATTEMPT,
                b"dnr" => CPR_DNR,
                _ => return Err(malformed("invalid orders.cpr")),
            };
        } else if key == b"medicalInterventions" {
            mark_seen(&mut seen, 1)?;
            let sr = jr.parse_str(m, pool, 32)?;
            o.medical_interventions = match pool.slice_ref(sr) {
                b"full-treatment" => INTERV_FULL,
                b"selective-treatment" => INTERV_SELECTIVE,
                b"comfort-focused" => INTERV_COMFORT,
                _ => return Err(malformed("invalid orders.medicalInterventions")),
            };
        } else if key == b"intubation" {
            mark_seen(&mut seen, 2)?;
            let sr = jr.parse_str(m, pool, 32)?;
            o.intubation = match pool.slice_ref(sr) {
                b"allowed" => INTUB_ALLOWED,
                b"trial-only" => INTUB_TRIAL,
                b"do-not-intubate" => INTUB_DNI,
                _ => return Err(malformed("invalid orders.intubation")),
            };
        } else if key == b"artificialNutrition" {
            mark_seen(&mut seen, 3)?;
            let sr = jr.parse_str(m, pool, 32)?;
            o.artificial_nutrition = match pool.slice_ref(sr) {
                b"long-term" => NUTR_LONG_TERM,
                b"trial-only" => NUTR_TRIAL,
                b"none" => NUTR_NONE,
                _ => return Err(malformed("invalid orders.artificialNutrition")),
            };
        } else if key == b"ivFluids" {
            mark_seen(&mut seen, 4)?;
            let sr = jr.parse_str(m, pool, 32)?;
            o.iv_fluids = match pool.slice_ref(sr) {
                b"allowed" => IV_ALLOWED,
                b"comfort-only" => IV_COMFORT,
                b"none" => IV_NONE,
                _ => return Err(malformed("invalid orders.ivFluids")),
            };
        } else if key == b"antibiotics" {
            mark_seen(&mut seen, 5)?;
            let sr = jr.parse_str(m, pool, 32)?;
            o.antibiotics = match pool.slice_ref(sr) {
                b"full" => ABX_FULL,
                b"comfort-only" => ABX_COMFORT,
                b"none" => ABX_NONE,
                _ => return Err(malformed("invalid orders.antibiotics")),
            };
        } else if key == b"hospitalTransfer" {
            mark_seen(&mut seen, 6)?;
            let sr = jr.parse_str(m, pool, 32)?;
            o.hospital_transfer = match pool.slice_ref(sr) {
                b"transfer-if-needed" => XFER_IF_NEEDED,
                b"comfort-only-transfer" => XFER_COMFORT,
                b"do-not-transfer" => XFER_DO_NOT,
                _ => return Err(malformed("invalid orders.hospitalTransfer")),
            };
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
    pool: &mut shc2_codec_kit::Buf,
) -> R<HealthcareProxy> {
    let mut pr = HealthcareProxy::default();
    let mut seen: u32 = 0;

    r.read_object(|jr, key| {
        if key == b"name" {
            mark_seen(&mut seen, 0)?;
            pr.name = parse_text_field(jr, m, pool, MAX_FULL_NAME_LEN)?;
        } else if key == b"relationship" {
            mark_seen(&mut seen, 1)?;
            let sr = jr.parse_str(m, pool, 32)?;
            pr.relationship = match pool.slice_ref(sr) {
                b"spouse" => REL_SPOUSE,
                b"child" => REL_CHILD,
                b"parent" => REL_PARENT,
                b"sibling" => REL_SIBLING,
                b"domestic-partner" => REL_DOMESTIC_PARTNER,
                b"friend" => REL_FRIEND,
                b"attorney" => REL_ATTORNEY,
                b"guardian" => REL_GUARDIAN,
                b"other" => REL_OTHER,
                _ => return Err(malformed("invalid proxy.relationship")),
            };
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
            let sr = jr.parse_str(m, pool, 32)?;
            pr.scope = match pool.slice_ref(sr) {
                b"full-healthcare" => SCOPE_FULL,
                b"end-of-life-only" => SCOPE_EOL,
                b"mental-health-included" => SCOPE_MENTAL_HEALTH,
                _ => return Err(malformed("invalid proxy.scope")),
            };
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
    pool: &mut shc2_codec_kit::Buf,
) -> R<CarePreferences> {
    let mut pref = CarePreferences { present: true, ..CarePreferences::default() };
    let mut seen: u32 = 0;

    r.read_object(|jr, key| {
        if key == b"organDonation" {
            mark_seen(&mut seen, 0)?;
            let sr = jr.parse_str(m, pool, 32)?;
            pref.organ_donation = match pool.slice_ref(sr) {
                b"unspecified" => ORGAN_UNSPECIFIED,
                b"yes-any" => ORGAN_YES_ANY,
                b"yes-specified" => ORGAN_YES_SPECIFIED,
                b"no" => ORGAN_NO,
                _ => return Err(malformed("invalid preferences.organDonation")),
            };
        } else if key == b"autopsy" {
            mark_seen(&mut seen, 1)?;
            let sr = jr.parse_str(m, pool, 32)?;
            pref.autopsy = match pool.slice_ref(sr) {
                b"unspecified" => AUTOPSY_UNSPECIFIED,
                b"allowed" => AUTOPSY_ALLOWED,
                b"not-wanted" => AUTOPSY_NOT_WANTED,
                _ => return Err(malformed("invalid preferences.autopsy")),
            };
        } else if key == b"preferredPlaceOfCare" {
            mark_seen(&mut seen, 2)?;
            let sr = jr.parse_str(m, pool, 32)?;
            pref.preferred_place = match pool.slice_ref(sr) {
                b"no-preference" => PLACE_NO_PREF,
                b"home" => PLACE_HOME,
                b"hospice" => PLACE_HOSPICE,
                b"hospital" => PLACE_HOSPITAL,
                _ => return Err(malformed("invalid preferences.preferredPlaceOfCare")),
            };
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
    pool: &mut shc2_codec_kit::Buf,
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
            let sr = jr.parse_str(m, pool, 16)?;
            a.clinician_role = match pool.slice_ref(sr) {
                b"md-do" => ROLE_MD_DO,
                b"np" => ROLE_NP,
                b"pa" => ROLE_PA,
                _ => return Err(malformed("invalid attestation.clinicianRole")),
            };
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
            let sr = r.parse_str(m, &mut model.pool, 32)?;
            model.document_type = match model.pool.slice_ref(sr) {
                b"polst" => DOC_POLST,
                b"advance-directive" => DOC_ADVANCE_DIRECTIVE,
                b"combined" => DOC_COMBINED,
                _ => return Err(malformed("invalid documentType")),
            };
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
            model.orders = parse_orders(r, m, &mut model.pool)?;
        } else if key == b"proxies" {
            mark_seen(&mut seen, 6)?;
            r.read_array(|ar| {
                if model.nproxies as usize >= MAX_PROXIES {
                    return Err(limit("proxies exceeds 4 entries"));
                }
                let pr = parse_proxy(ar, m, &mut model.pool)?;
                if let Some(slot) = model.proxies.get_mut(model.nproxies as usize) {
                    *slot = pr;
                }
                model.nproxies += 1;
                Ok(())
            })?;
        } else if key == b"preferences" {
            mark_seen(&mut seen, 7)?;
            model.preferences = parse_preferences(r, m, &mut model.pool)?;
        } else if key == b"attestation" {
            mark_seen(&mut seen, 8)?;
            model.attestation = parse_attestation(r, m, &mut model.pool)?;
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
