//! Strict zero-float JSON parser for the FHIR-aligned `ips-full` input model (clinical IPS + optional `shlink`).

use crate::model::*;
use shc2_codec_kit::{
    limit, malformed, parse_compact_date, parse_shlink_json, Av, Buf, CompactDate, JsonReader,
    Mem, ShlInput, StrRef, R,
};

/// Read a JSON array that MUST contain exactly 1 element (`@minItems 1 @maxItems 1`).
fn read_singleton_array<T, F>(jr: &mut JsonReader, err_msg: &'static str, mut f: F) -> R<T>
where
    F: FnMut(&mut JsonReader) -> R<T>,
{
    let mut item: Option<T> = None;
    let mut count = 0usize;
    jr.read_array(|ar| {
        if count >= 1 {
            return Err(limit(err_msg));
        }
        item = Some(f(ar)?);
        count += 1;
        Ok(())
    })?;
    item.ok_or_else(|| malformed(err_msg))
}

fn parse_coding<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Coding> {
    let mut c = Coding::default();
    jr.read_object(|r, k| {
        if k == b"system" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_STR_LEN)?;
                if !s.is_empty() {
                    c.has_system = true;
                    c.system = s;
                }
            }
        } else if k == b"code" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_STR_LEN)?;
                if !s.is_empty() {
                    c.has_code = true;
                    c.code = s;
                }
            }
        } else if k == b"display" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_STR_LEN)?;
                if !s.is_empty() {
                    c.has_display = true;
                    c.display = s;
                }
            }
        } else {
            return Err(malformed("unknown field in Coding"));
        }
        Ok(())
    })?;
    if !c.has_system && !c.has_code && !c.has_display {
        return Err(malformed("empty Coding"));
    }
    Ok(c)
}

fn parse_cc<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CodeableConcept> {
    let mut cc = CodeableConcept { coding_start: codings.n as u32, ..CodeableConcept::default() };
    let mut count = 0usize;
    jr.read_object(|r, k| {
        if k == b"coding" {
            if !r.eat_null()? {
                if count > 0 {
                    return Err(malformed("duplicate coding array"));
                }
                cc.coding_start = codings.n as u32;
                r.read_array(|ar| {
                    if count >= MAX_CODINGS_PER_CC {
                        return Err(limit("too many codings in CodeableConcept"));
                    }
                    let c = parse_coding(ar, m, pool)?;
                    codings.push(m, c)?;
                    count += 1;
                    Ok(())
                })?;
                cc.coding_len = count as u16;
            }
        } else if k == b"text" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_STR_LEN)?;
                if !s.is_empty() {
                    cc.has_text = true;
                    cc.text = s;
                }
            }
        } else {
            return Err(malformed("unknown field in CodeableConcept"));
        }
        Ok(())
    })?;
    if cc.coding_len == 0 && !cc.has_text {
        return Err(malformed("empty CodeableConcept"));
    }
    Ok(cc)
}

fn parse_opt_date<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<CompactDate> {
    if jr.eat_null()? {
        return Ok(CompactDate::default());
    }
    let s = jr.parse_str(m, pool, 64)?;
    let bytes = pool.slice_ref(s);
    let mut tmp = [0u8; 64];
    let n = bytes.len().min(64);
    for (d, &b) in tmp.iter_mut().zip(bytes.iter()) {
        *d = b;
    }
    parse_compact_date(m, pool, tmp.get(..n).unwrap_or(&[]))
}

fn parse_period<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Period> {
    let mut p = Period::default();
    jr.read_object(|r, k| {
        if k == b"start" {
            p.start = parse_opt_date(r, m, pool)?;
        } else if k == b"end" {
            p.end = parse_opt_date(r, m, pool)?;
        } else {
            return Err(malformed("unknown field in Period"));
        }
        Ok(())
    })?;
    if !p.is_present() {
        return Err(malformed("Period requires at least start or end"));
    }
    Ok(p)
}

fn parse_quantity<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    allow_comparator: bool,
) -> R<Quantity> {
    let mut q = Quantity { present: true, ..Quantity::default() };
    let mut has_val = false;
    let mut has_unit = false;
    jr.read_object(|r, k| {
        if k == b"value" {
            q.value = r.parse_decimal()?;
            has_val = true;
        } else if k == b"unit" {
            let s = r.parse_str(m, pool, 64)?;
            if s.is_empty() {
                return Err(malformed("quantity.unit must not be empty"));
            }
            q.unit = s;
            has_unit = true;
        } else if k == b"comparator" {
            if !r.eat_null()? {
                if !allow_comparator {
                    return Err(malformed("comparator is not allowed on SimpleQuantity"));
                }
                let mut tmp = [0u8; 8];
                q.comparator = match r.parse_key(&mut tmp)? {
                    b"<" => 1,
                    b"<=" => 2,
                    b">=" => 3,
                    b">" => 4,
                    _ => return Err(malformed("invalid quantity.comparator")),
                };
            }
        } else {
            return Err(malformed("unknown field in Quantity"));
        }
        Ok(())
    })?;
    if !has_val || !has_unit {
        return Err(malformed("Quantity requires value and unit"));
    }
    Ok(q)
}

fn parse_dosage<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Dosage> {
    let mut d = Dosage { present: true, ..Dosage::default() };
    jr.read_object(|r, k| {
        if k == b"text" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_STR_LEN)?;
                if !s.is_empty() {
                    d.has_text = true;
                    d.text = s;
                }
            }
        } else if k == b"route" {
            if !r.eat_null()? {
                d.route = parse_cc(r, m, pool, codings)?;
                d.has_route = true;
            }
        } else if k == b"asNeededBoolean" {
            if !r.eat_null()? {
                d.as_needed = if r.parse_bool()? { 2 } else { 1 };
            }
        } else if k == b"doseAndRate" {
            if !r.eat_null()? {
                d.dose_quantity =
                    read_singleton_array(r, "Dosage.doseAndRate must have exactly 1 entry", |ar| {
                        let mut dq = Quantity::default();
                        let mut has_dq = false;
                        ar.read_object(|dr, dk| {
                            if dk == b"doseQuantity" {
                                dq = parse_quantity(dr, m, pool, false)?;
                                has_dq = true;
                            } else {
                                return Err(malformed("unknown field in DosageDoseAndRate"));
                            }
                            Ok(())
                        })?;
                        if !has_dq {
                            return Err(malformed("DosageDoseAndRate requires doseQuantity"));
                        }
                        Ok(dq)
                    })?;
            }
        } else {
            return Err(malformed("unknown field in Dosage"));
        }
        Ok(())
    })?;
    if !d.has_text && !d.has_route && d.as_needed == 0 && !d.dose_quantity.present {
        return Err(malformed(
            "Dosage requires at least one of text, route, asNeededBoolean, or doseAndRate",
        ));
    }
    Ok(d)
}

fn parse_ref_range<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<ObsRefRange> {
    let mut rr = ObsRefRange { present: true, ..ObsRefRange::default() };
    jr.read_object(|r, k| {
        if k == b"low" {
            if !r.eat_null()? {
                rr.low = parse_quantity(r, m, pool, false)?;
            }
        } else if k == b"high" {
            if !r.eat_null()? {
                rr.high = parse_quantity(r, m, pool, false)?;
            }
        } else if k == b"text" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_REF_RANGE_TEXT_LEN)?;
                if !s.is_empty() {
                    rr.has_text = true;
                    rr.text = s;
                }
            }
        } else {
            return Err(malformed("unknown field in ObservationReferenceRange"));
        }
        Ok(())
    })?;
    if !rr.low.present && !rr.high.present && !rr.has_text {
        return Err(malformed("ObservationReferenceRange requires low, high, or text"));
    }
    Ok(rr)
}

fn parse_org<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Organization> {
    let mut o = Organization { present: true, ..Organization::default() };
    let mut has_name = false;
    jr.read_object(|r, k| {
        if k == b"name" {
            let s = r.parse_str(m, pool, MAX_STR_LEN)?;
            if s.is_empty() {
                return Err(malformed("organization.name must not be empty"));
            }
            o.name = s;
            has_name = true;
        } else if k == b"address" {
            if !r.eat_null()? {
                let country = read_singleton_array(
                    r,
                    "Organization.address must have exactly 1 entry",
                    |ar| {
                        let mut c = StrRef::EMPTY;
                        let mut has_c = false;
                        ar.read_object(|addr_r, ak| {
                            if ak == b"country" {
                                let s = addr_r.parse_str(m, pool, 64)?;
                                if s.is_empty() {
                                    return Err(malformed("Address.country must not be empty"));
                                }
                                c = s;
                                has_c = true;
                            } else {
                                return Err(malformed("unknown field in Address"));
                            }
                            Ok(())
                        })?;
                        if !has_c {
                            return Err(malformed("Address requires country"));
                        }
                        Ok(c)
                    },
                )?;
                o.has_country = true;
                o.country = country;
            }
        } else {
            return Err(malformed("unknown field in Organization"));
        }
        Ok(())
    })?;
    if !has_name {
        return Err(malformed("Organization.name is required"));
    }
    Ok(o)
}

fn parse_identifier<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
) -> R<(StrRef, bool, StrRef)> {
    let mut id_val = StrRef::EMPTY;
    let mut got_val = false;
    let mut id_has_sys = false;
    let mut id_sys = StrRef::EMPTY;
    jr.read_object(|ir, ik| {
        if ik == b"value" {
            let s = ir.parse_str(m, pool, MAX_STR_LEN)?;
            if s.is_empty() {
                return Err(malformed("Identifier.value must not be empty"));
            }
            id_val = s;
            got_val = true;
        } else if ik == b"system" {
            if !ir.eat_null()? {
                let s = ir.parse_str(m, pool, MAX_STR_LEN)?;
                if !s.is_empty() {
                    id_has_sys = true;
                    id_sys = s;
                }
            }
        } else {
            return Err(malformed("unknown field in Identifier"));
        }
        Ok(())
    })?;
    if !got_val {
        return Err(malformed("Identifier requires value"));
    }
    Ok((id_val, id_has_sys, id_sys))
}

fn parse_patient<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    givens: &mut Av<StrRef>,
) -> R<Patient> {
    let mut p = Patient { given_start: givens.n as u32, ..Patient::default() };
    let mut has_name = false;
    let mut has_dob = false;
    let mut has_gender = false;

    jr.read_object(|r, k| {
        if k == b"name" {
            if has_name {
                return Err(malformed("duplicate patient.name"));
            }
            let (fam, g_start, g_len) =
                read_singleton_array(r, "Patient.name must have exactly 1 entry", |ar| {
                    let mut family = StrRef::EMPTY;
                    let mut got_family = false;
                    let mut got_given = false;
                    let mut start = givens.n as u32;
                    let mut cnt = 0usize;
                    ar.read_object(|nr, nk| {
                        if nk == b"family" {
                            let s = nr.parse_str(m, pool, MAX_STR_LEN)?;
                            if s.is_empty() {
                                return Err(malformed("HumanName.family must not be empty"));
                            }
                            family = s;
                            got_family = true;
                        } else if nk == b"given" {
                            if got_given {
                                return Err(malformed("duplicate HumanName.given"));
                            }
                            start = givens.n as u32;
                            nr.read_array(|gr| {
                                if cnt >= MAX_GIVEN {
                                    return Err(limit("too many HumanName.given names"));
                                }
                                let g = gr.parse_str(m, pool, MAX_STR_LEN)?;
                                if g.is_empty() {
                                    return Err(malformed("empty given name"));
                                }
                                givens.push(m, g)?;
                                cnt += 1;
                                Ok(())
                            })?;
                            if cnt == 0 {
                                return Err(malformed("HumanName.given must not be empty"));
                            }
                            got_given = true;
                        } else {
                            return Err(malformed("unknown field in HumanName"));
                        }
                        Ok(())
                    })?;
                    if !got_family || !got_given {
                        return Err(malformed("HumanName requires family and given"));
                    }
                    Ok((family, start, cnt as u8))
                })?;
            p.family = fam;
            p.given_start = g_start;
            p.given_len = g_len;
            has_name = true;
        } else if k == b"birthDate" {
            let d = parse_opt_date(r, m, pool)?;
            if d.kind == 0 {
                return Err(malformed("patient.birthDate must not be null"));
            }
            p.birth_date = d;
            has_dob = true;
        } else if k == b"gender" {
            let mut tmp = [0u8; 16];
            let g = r.parse_key(&mut tmp)?;
            p.gender = match g {
                b"male" => 0,
                b"female" => 1,
                b"other" => 2,
                b"unknown" => 3,
                _ => return Err(malformed("invalid patient.gender")),
            };
            has_gender = true;
        } else if k == b"identifier" {
            if !r.eat_null()? {
                let (val, has_sys, sys) = read_singleton_array(
                    r,
                    "Patient.identifier must have exactly 1 entry",
                    |ar| parse_identifier(ar, m, pool),
                )?;
                p.has_identifier = true;
                p.identifier_value = val;
                p.has_identifier_system = has_sys;
                p.identifier_system = sys;
            }
        } else {
            return Err(malformed("unknown field in Patient"));
        }
        Ok(())
    })?;

    if !has_name || !has_dob || !has_gender {
        return Err(malformed("Patient requires name, birthDate, and gender"));
    }
    Ok(p)
}

fn parse_component<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<ObsComponent> {
    let mut comp = ObsComponent::default();
    let mut has_code = false;
    let mut val_count = 0u8;

    jr.read_object(|r, k| {
        if k == b"code" {
            comp.code = parse_cc(r, m, pool, codings)?;
            has_code = true;
        } else if k == b"valueQuantity" {
            if !r.eat_null()? {
                comp.val_qty = parse_quantity(r, m, pool, true)?;
                comp.val_kind = 1;
                val_count += 1;
            }
        } else if k == b"valueCodeableConcept" {
            if !r.eat_null()? {
                comp.val_cc = parse_cc(r, m, pool, codings)?;
                comp.val_kind = 2;
                val_count += 1;
            }
        } else if k == b"valueString" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_STR_LEN)?;
                if s.is_empty() {
                    return Err(malformed("component.valueString must not be empty"));
                }
                comp.val_str = s;
                comp.val_kind = 3;
                val_count += 1;
            }
        } else if k == b"interpretation" {
            if !r.eat_null()? {
                comp.interpretation_cc = read_singleton_array(
                    r,
                    "ObservationComponent.interpretation must have exactly 1 entry",
                    |ar| parse_cc(ar, m, pool, codings),
                )?;
                comp.interpretation = 7;
            }
        } else {
            return Err(malformed("unknown field in ObservationComponent"));
        }
        Ok(())
    })?;

    if !has_code {
        return Err(malformed("ObservationComponent requires code"));
    }
    if val_count != 1 {
        return Err(malformed("ObservationComponent requires exactly one value[x]"));
    }
    Ok(comp)
}

pub fn validate_obs(
    pool: &Buf,
    codings: &Av<Coding>,
    components: &Av<ObsComponent>,
    obs: ResultObs,
    section: ObsSection,
) -> R<()> {
    match section {
        ObsSection::Result => {
            if obs.val_kind == 0 && obs.comp_len == 0 {
                return Err(malformed("ResultObservation requires a value or component"));
            }
            if obs.val_kind == 4 {
                return Err(malformed("ResultObservation does not allow valueDateTime"));
            }
            if obs.category == 1 && !date_has_day_precision(pool, obs.effective_date_time) {
                return Err(malformed(
                    "radiology Observation effectiveDateTime must be at least YYYY-MM-DD (ips-1)",
                ));
            }
        }
        ObsSection::VitalSign => {
            if obs.ref_range.present {
                return Err(malformed("VitalSignObservation does not allow referenceRange"));
            }
            if obs.val_kind != 0 && obs.val_kind != 1 {
                return Err(malformed("VitalSignObservation value must be valueQuantity"));
            }
            if obs.val_kind == 0 && obs.comp_len == 0 {
                return Err(malformed(
                    "VitalSignObservation requires valueQuantity or component",
                ));
            }
            for i in 0..(obs.comp_len as usize) {
                let c = components.get(obs.comp_start as usize + i);
                if c.val_kind != 1 {
                    return Err(malformed(
                        "VitalSignObservation component value must be valueQuantity",
                    ));
                }
            }
        }
        ObsSection::SocialHistory => {
            if obs.ref_range.present || obs.comp_len > 0 {
                return Err(malformed(
                    "SocialHistoryObservation does not allow referenceRange or component",
                ));
            }
            match classify_social(pool, codings, obs.code) {
                Some(SocialKind::TobaccoUse) => {
                    if obs.val_kind != 2 {
                        return Err(malformed(
                            "tobacco use Observation (72166-2) requires valueCodeableConcept",
                        ));
                    }
                }
                Some(SocialKind::AlcoholUse) => {
                    if obs.val_kind != 1 {
                        return Err(malformed(
                            "alcohol use Observation (74013-4) requires valueQuantity",
                        ));
                    }
                }
                None => {
                    return Err(malformed(
                        "SocialHistoryObservation code must be LOINC 72166-2 or 74013-4",
                    ));
                }
            }
        }
        ObsSection::Pregnancy => {
            if obs.ref_range.present || obs.comp_len > 0 {
                return Err(malformed(
                    "PregnancyObservation does not allow referenceRange or component",
                ));
            }
            match classify_pregnancy(pool, codings, obs.code) {
                Some(PregnancyKind::Status) => {
                    if obs.val_kind != 2 {
                        return Err(malformed(
                            "pregnancy status Observation (82810-3) requires valueCodeableConcept",
                        ));
                    }
                }
                Some(PregnancyKind::Edd) => {
                    if obs.val_kind != 4 {
                        return Err(malformed(
                            "pregnancy EDD Observation requires valueDateTime",
                        ));
                    }
                }
                Some(PregnancyKind::Outcome) => {
                    if obs.val_kind != 1 {
                        return Err(malformed(
                            "pregnancy outcome Observation requires valueQuantity",
                        ));
                    }
                }
                None => {
                    return Err(malformed(
                        "PregnancyObservation code must be an IPS pregnancy status, EDD, or outcome LOINC code",
                    ));
                }
            }
        }
    }
    Ok(())
}

fn parse_result_obs<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    components: &mut Av<ObsComponent>,
    section: ObsSection,
) -> R<ResultObs> {
    let mut obs = ResultObs { comp_start: components.n as u32, ..ResultObs::default() };
    let mut has_code = false;
    let mut has_date = false;
    let mut val_count = 0u8;
    let mut saw_components = false;

    jr.read_object(|r, k| {
        if k == b"code" {
            obs.code = parse_cc(r, m, pool, codings)?;
            has_code = true;
        } else if k == b"effectiveDateTime" {
            obs.effective_date_time = parse_opt_date(r, m, pool)?;
            has_date = obs.effective_date_time.kind != 0;
        } else if k == b"status" {
            if !r.eat_null()? {
                if section != ObsSection::Result {
                    return Err(malformed("status is only allowed on ResultObservation"));
                }
                let mut tmp = [0u8; 24];
                obs.status = match r.parse_key(&mut tmp)? {
                    b"final" => 0,
                    b"preliminary" => 1,
                    b"amended" => 2,
                    b"corrected" => 3,
                    _ => return Err(malformed("invalid ResultObservation.status")),
                };
            }
        } else if k == b"valueQuantity" {
            if !r.eat_null()? {
                obs.val_qty = parse_quantity(r, m, pool, true)?;
                obs.val_kind = 1;
                val_count += 1;
            }
        } else if k == b"valueCodeableConcept" {
            if !r.eat_null()? {
                obs.val_cc = parse_cc(r, m, pool, codings)?;
                obs.val_kind = 2;
                val_count += 1;
            }
        } else if k == b"valueString" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_STR_LEN)?;
                if s.is_empty() {
                    return Err(malformed("valueString must not be empty"));
                }
                obs.val_str = s;
                obs.val_kind = 3;
                val_count += 1;
            }
        } else if k == b"valueDateTime" {
            if !r.eat_null()? {
                if section != ObsSection::Pregnancy {
                    return Err(malformed("valueDateTime is only allowed on PregnancyObservation"));
                }
                let d = parse_opt_date(r, m, pool)?;
                if d.kind == 0 {
                    return Err(malformed("valueDateTime must not be empty"));
                }
                obs.val_date = d;
                obs.val_kind = 4;
                val_count += 1;
            }
        } else if k == b"interpretation" {
            if !r.eat_null()? {
                obs.interpretation_cc = read_singleton_array(
                    r,
                    "Observation.interpretation must have exactly 1 entry",
                    |ar| parse_cc(ar, m, pool, codings),
                )?;
                obs.interpretation = 7;
            }
        } else if k == b"category" {
            if !r.eat_null()? {
                if section != ObsSection::Result {
                    return Err(malformed("category is only allowed on ResultObservation"));
                }
                let mut tmp = [0u8; 24];
                obs.category = match r.parse_key(&mut tmp)? {
                    b"laboratory" => 0,
                    b"imaging" => 1,
                    _ => return Err(malformed("invalid ResultObservation.category")),
                };
            }
        } else if k == b"referenceRange" {
            if !r.eat_null()? {
                if section != ObsSection::Result {
                    return Err(malformed("referenceRange is only allowed on ResultObservation"));
                }
                obs.ref_range = read_singleton_array(
                    r,
                    "ResultObservation.referenceRange must have exactly 1 entry",
                    |ar| parse_ref_range(ar, m, pool),
                )?;
            }
        } else if k == b"component" {
            if !r.eat_null()? {
                if section != ObsSection::Result && section != ObsSection::VitalSign {
                    return Err(malformed(
                        "component is only allowed on ResultObservation and VitalSignObservation",
                    ));
                }
                if saw_components {
                    return Err(malformed("duplicate component array"));
                }
                saw_components = true;
                obs.comp_start = components.n as u32;
                let mut cnt = 0usize;
                r.read_array(|ar| {
                    if cnt >= MAX_COMPONENTS {
                        return Err(limit("too many components in Observation"));
                    }
                    let c = parse_component(ar, m, pool, codings)?;
                    components.push(m, c)?;
                    cnt += 1;
                    Ok(())
                })?;
                obs.comp_len = cnt as u8;
            }
        } else {
            return Err(malformed("unknown field in Observation"));
        }
        Ok(())
    })?;

    if !has_code || !has_date {
        return Err(malformed("Observation requires code and effectiveDateTime"));
    }
    if val_count > 1 {
        return Err(malformed("Observation may have at most one value[x]"));
    }
    validate_obs(pool, codings, components, obs, section)?;
    Ok(obs)
}

fn parse_empty_reason(r: &mut JsonReader) -> R<u8> {
    let mut t = [0u8; 24];
    match r.parse_key(&mut t)? {
        b"nilknown" => Ok(0),
        b"unavailable" => Ok(1),
        b"notasked" => Ok(2),
        b"closed" => Ok(3),
        _ => Err(malformed("invalid emptyReason")),
    }
}

pub fn parse_model<M: Mem>(m: &mut M, input: &[u8]) -> R<Model> {
    let mut pool = Buf::new(m, 2048)?;
    let mut codings = Av::with_cap(m, 32)?;
    let mut givens = Av::with_cap(m, 8)?;
    let mut components = Av::empty();
    let mut problems = Av::empty();
    let mut allergies = Av::empty();
    let mut medications = Av::empty();
    let mut immunizations = Av::empty();
    let mut procedures = Av::empty();
    let mut results = Av::empty();
    let mut vital_signs = Av::empty();
    let mut devices = Av::empty();
    let mut social_history = Av::empty();
    let mut pregnancy = Av::empty();
    let mut advance_directives = Av::empty();
    let mut alerts = Av::empty();

    let mut has_bundle_identifier = false;
    let mut has_bundle_identifier_system = false;
    let mut bundle_identifier_system = StrRef::EMPTY;
    let mut bundle_identifier_value = StrRef::EMPTY;
    let mut timestamp = CompactDate::default();
    let mut patient = Patient::default();
    let mut author = Organization::default();
    let mut custodian = Organization::default();
    let mut date = CompactDate::default();
    let mut shlink = ShlInput::default();

    let mut empty_reason_allergies = 0u8;
    let mut empty_reason_medications = 0u8;
    let mut empty_reason_problems = 0u8;
    let mut has_er_allergies = false;
    let mut has_er_medications = false;
    let mut has_er_problems = false;

    let mut has_patient = false;
    let mut has_author = false;
    let mut has_date = false;
    let mut any_clinical = false;

    let mut jr = JsonReader::new(input);
    jr.read_object(|r, key| {
        if key == b"shlink" {
            if !r.eat_null()? {
                shlink = parse_shlink_json(r, m, &mut pool)?;
            }
        } else if key == b"identifier" {
            if !r.eat_null()? {
                let (val, has_sys, sys) = parse_identifier(r, m, &mut pool)?;
                has_bundle_identifier = true;
                bundle_identifier_value = val;
                has_bundle_identifier_system = has_sys;
                bundle_identifier_system = sys;
                any_clinical = true;
            }
        } else if key == b"timestamp" {
            if !r.eat_null()? {
                let ts = parse_opt_date(r, m, &mut pool)?;
                if ts.kind != 0 {
                    timestamp = ts;
                }
                any_clinical = true;
            }
        } else if key == b"patient" {
            if !r.eat_null()? {
                patient = parse_patient(r, m, &mut pool, &mut givens)?;
                has_patient = true;
                any_clinical = true;
            }
        } else if key == b"author" {
            if !r.eat_null()? {
                author = parse_org(r, m, &mut pool)?;
                has_author = true;
                any_clinical = true;
            }
        } else if key == b"custodian" {
            if !r.eat_null()? {
                custodian = parse_org(r, m, &mut pool)?;
                any_clinical = true;
            }
        } else if key == b"date" {
            if !r.eat_null()? {
                date = parse_opt_date(r, m, &mut pool)?;
                has_date = date.kind != 0;
                any_clinical = true;
            }
        } else if key == b"emptyReasons" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_object(|rr, k| {
                    if k == b"allergies" {
                        if !rr.eat_null()? {
                            empty_reason_allergies = parse_empty_reason(rr)?;
                            has_er_allergies = true;
                        }
                    } else if k == b"medications" {
                        if !rr.eat_null()? {
                            empty_reason_medications = parse_empty_reason(rr)?;
                            has_er_medications = true;
                        }
                    } else if k == b"problems" {
                        if !rr.eat_null()? {
                            empty_reason_problems = parse_empty_reason(rr)?;
                            has_er_problems = true;
                        }
                    } else {
                        return Err(malformed("unknown field in emptyReasons"));
                    }
                    Ok(())
                })?;
            }
        } else if key == b"problems" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if problems.n >= MAX_PROBLEMS {
                        return Err(limit("too many problems"));
                    }
                    let mut pr = Problem::default();
                    let mut has_code = false;
                    ar.read_object(|rr, k| {
                        if k == b"code" {
                            pr.code = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_code = true;
                        } else if k == b"clinicalStatus" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                pr.clinical_status = match rr.parse_key(&mut t)? {
                                    b"active" => 1,
                                    b"recurrence" => 2,
                                    b"relapse" => 3,
                                    b"inactive" => 4,
                                    b"remission" => 5,
                                    b"resolved" => 6,
                                    _ => return Err(malformed("invalid Condition.clinicalStatus")),
                                };
                            }
                        } else if k == b"verificationStatus" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                pr.verification_status = match rr.parse_key(&mut t)? {
                                    b"unconfirmed" => 1,
                                    b"provisional" => 2,
                                    b"differential" => 3,
                                    b"confirmed" => 4,
                                    b"refuted" => 5,
                                    _ => {
                                        return Err(malformed("invalid Condition.verificationStatus"))
                                    }
                                };
                            }
                        } else if k == b"severity" {
                            if !rr.eat_null()? {
                                pr.severity = 4;
                                pr.severity_cc = parse_cc(rr, m, &mut pool, &mut codings)?;
                            }
                        } else if k == b"onsetDateTime" {
                            pr.onset_date_time = parse_opt_date(rr, m, &mut pool)?;
                        } else if k == b"abatementDateTime" {
                            pr.abatement_date_time = parse_opt_date(rr, m, &mut pool)?;
                        } else if k == b"recordedDate" {
                            pr.recorded_date = parse_opt_date(rr, m, &mut pool)?;
                        } else {
                            return Err(malformed("unknown field in Condition"));
                        }
                        Ok(())
                    })?;
                    if !has_code {
                        return Err(malformed("Condition.code is required"));
                    }
                    // FHIR R4 con-4: if abatementDateTime is present, clinicalStatus must be inactive, remission, or resolved.
                    if pr.abatement_date_time.kind != 0 && !matches!(pr.clinical_status, 4 | 5 | 6)
                    {
                        return Err(malformed(
                            "Condition.abatementDateTime requires clinicalStatus inactive, remission, or resolved (con-4)",
                        ));
                    }
                    problems.push(m, pr)
                })?;
            }
        } else if key == b"allergies" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if allergies.n >= MAX_ALLERGIES {
                        return Err(limit("too many allergies"));
                    }
                    let mut al = Allergy::default();
                    let mut has_code = false;
                    ar.read_object(|rr, k| {
                        if k == b"code" {
                            al.code = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_code = true;
                        } else if k == b"clinicalStatus" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 16];
                                al.clinical_status = match rr.parse_key(&mut t)? {
                                    b"active" => 0,
                                    b"resolved" => 1,
                                    b"inactive" => 2,
                                    _ => {
                                        return Err(malformed(
                                            "invalid AllergyIntolerance.clinicalStatus",
                                        ))
                                    }
                                };
                            }
                        } else if k == b"verificationStatus" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                al.verification_status = match rr.parse_key(&mut t)? {
                                    b"unconfirmed" => 1,
                                    b"confirmed" => 2,
                                    b"refuted" => 3,
                                    _ => {
                                        return Err(malformed(
                                            "invalid AllergyIntolerance.verificationStatus",
                                        ))
                                    }
                                };
                            }
                        } else if k == b"type" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 16];
                                al.allergy_type = match rr.parse_key(&mut t)? {
                                    b"allergy" => 1,
                                    b"intolerance" => 2,
                                    _ => return Err(malformed("invalid AllergyIntolerance.type")),
                                };
                            }
                        } else if k == b"category" {
                            if !rr.eat_null()? {
                                al.category = read_singleton_array(
                                    rr,
                                    "AllergyIntolerance.category must have exactly 1 entry",
                                    |cr| {
                                        let mut t = [0u8; 16];
                                        match cr.parse_key(&mut t)? {
                                            b"food" => Ok(1),
                                            b"medication" => Ok(2),
                                            b"environment" => Ok(3),
                                            b"biologic" => Ok(4),
                                            _ => Err(malformed(
                                                "invalid AllergyIntolerance.category",
                                            )),
                                        }
                                    },
                                )?;
                            }
                        } else if k == b"criticality" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                al.criticality = match rr.parse_key(&mut t)? {
                                    b"low" => 1,
                                    b"high" => 2,
                                    b"unable-to-assess" => 3,
                                    _ => {
                                        return Err(malformed(
                                            "invalid AllergyIntolerance.criticality",
                                        ))
                                    }
                                };
                            }
                        } else if k == b"reaction" {
                            if !rr.eat_null()? {
                                let (manif, sev) = read_singleton_array(
                                    rr,
                                    "AllergyIntolerance.reaction must have exactly 1 entry",
                                    |rxr| {
                                        let mut m_cc = CodeableConcept::default();
                                        let mut got_m = false;
                                        let mut r_sev = 0u8;
                                        rxr.read_object(|xr, xk| {
                                            if xk == b"manifestation" {
                                                m_cc = read_singleton_array(
                                                    xr,
                                                    "AllergyReaction.manifestation must have exactly 1 entry",
                                                    |mr| parse_cc(mr, m, &mut pool, &mut codings),
                                                )?;
                                                got_m = true;
                                            } else if xk == b"severity" {
                                                if !xr.eat_null()? {
                                                    let mut t = [0u8; 16];
                                                    r_sev = match xr.parse_key(&mut t)? {
                                                        b"mild" => 1,
                                                        b"moderate" => 2,
                                                        b"severe" => 3,
                                                        _ => {
                                                            return Err(malformed(
                                                                "invalid AllergyReaction.severity",
                                                            ))
                                                        }
                                                    };
                                                }
                                            } else {
                                                return Err(malformed(
                                                    "unknown field in AllergyReaction",
                                                ));
                                            }
                                            Ok(())
                                        })?;
                                        if !got_m {
                                            return Err(malformed(
                                                "AllergyReaction.manifestation is required",
                                            ));
                                        }
                                        Ok((m_cc, r_sev))
                                    },
                                )?;
                                al.has_reaction = true;
                                al.manifestation = manif;
                                al.reaction_severity = sev;
                            }
                        } else if k == b"onsetDateTime" {
                            al.onset_date_time = parse_opt_date(rr, m, &mut pool)?;
                        } else {
                            return Err(malformed("unknown field in AllergyIntolerance"));
                        }
                        Ok(())
                    })?;
                    if !has_code {
                        return Err(malformed("AllergyIntolerance.code is required"));
                    }
                    allergies.push(m, al)
                })?;
            }
        } else if key == b"medications" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if medications.n >= MAX_MEDS {
                        return Err(limit("too many medications"));
                    }
                    let mut med = Medication::default();
                    let mut has_med_cc = false;
                    let mut has_med_res = false;
                    let mut has_intent = false;
                    let mut has_eff_dt = false;
                    let mut has_eff_per = false;
                    let mut has_authored = false;
                    let mut has_dosage_stmt = false;
                    let mut has_dosage_req = false;
                    let mut has_note = false;
                    ar.read_object(|rr, k| {
                        if k == b"resourceType" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 32];
                                med.is_request = match rr.parse_key(&mut t)? {
                                    b"MedicationStatement" => false,
                                    b"MedicationRequest" => true,
                                    _ => return Err(malformed("invalid MedicationEntry.resourceType")),
                                };
                            }
                        } else if k == b"intent" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 16];
                                med.intent = match rr.parse_key(&mut t)? {
                                    b"order" => 0,
                                    b"plan" => 1,
                                    _ => return Err(malformed("invalid MedicationRequest.intent")),
                                };
                                has_intent = true;
                            }
                        } else if k == b"medicationCodeableConcept" {
                            if !rr.eat_null()? {
                                med.medication = parse_cc(rr, m, &mut pool, &mut codings)?;
                                med.is_med_resource = false;
                                has_med_cc = true;
                            }
                        } else if k == b"medication" {
                            if !rr.eat_null()? {
                                let mut got_code = false;
                                rr.read_object(|mr, mk| {
                                    if mk == b"code" {
                                        med.medication = parse_cc(mr, m, &mut pool, &mut codings)?;
                                        got_code = true;
                                    } else if mk == b"form" {
                                        if !mr.eat_null()? {
                                            med.form = parse_cc(mr, m, &mut pool, &mut codings)?;
                                            med.has_form = true;
                                        }
                                    } else {
                                        return Err(malformed("unknown field in MedicationResource"));
                                    }
                                    Ok(())
                                })?;
                                if !got_code {
                                    return Err(malformed("MedicationResource.code is required"));
                                }
                                med.is_med_resource = true;
                                has_med_res = true;
                            }
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                med.status = match rr.parse_key(&mut t)? {
                                    b"active" => 0,
                                    b"completed" => 1,
                                    b"intended" => 2,
                                    b"stopped" => 3,
                                    b"on-hold" => 4,
                                    b"unknown" => 5,
                                    b"not-taken" => 6,
                                    _ => return Err(malformed("invalid medication status")),
                                };
                            }
                        } else if k == b"effectiveDateTime" {
                            if !rr.eat_null()? {
                                let d = parse_opt_date(rr, m, &mut pool)?;
                                if d.kind != 0 {
                                    med.effective.kind = 1;
                                    med.effective.dt = d;
                                    has_eff_dt = true;
                                }
                            }
                        } else if k == b"effectivePeriod" {
                            if !rr.eat_null()? {
                                med.effective.kind = 2;
                                med.effective.period = parse_period(rr, m, &mut pool)?;
                                has_eff_per = true;
                            }
                        } else if k == b"authoredOn" {
                            if !rr.eat_null()? {
                                let d = parse_opt_date(rr, m, &mut pool)?;
                                if d.kind != 0 {
                                    med.authored_on = d;
                                    has_authored = true;
                                }
                            }
                        } else if k == b"dosage" {
                            if !rr.eat_null()? {
                                med.dosage = read_singleton_array(
                                    rr,
                                    "MedicationStatement.dosage must have exactly 1 entry",
                                    |dr| parse_dosage(dr, m, &mut pool, &mut codings),
                                )?;
                                has_dosage_stmt = true;
                            }
                        } else if k == b"dosageInstruction" {
                            if !rr.eat_null()? {
                                med.dosage = read_singleton_array(
                                    rr,
                                    "MedicationRequest.dosageInstruction must have exactly 1 entry",
                                    |dr| parse_dosage(dr, m, &mut pool, &mut codings),
                                )?;
                                has_dosage_req = true;
                            }
                        } else if k == b"note" {
                            if !rr.eat_null()? {
                                let note_s = read_singleton_array(
                                    rr,
                                    "MedicationStatement.note must have exactly 1 entry",
                                    |nr| {
                                        let mut txt = StrRef::EMPTY;
                                        let mut got = false;
                                        nr.read_object(|ar2, ak| {
                                            if ak == b"text" {
                                                let s = ar2.parse_str(m, &mut pool, MAX_STR_LEN)?;
                                                if s.is_empty() {
                                                    return Err(malformed(
                                                        "Annotation.text must not be empty",
                                                    ));
                                                }
                                                txt = s;
                                                got = true;
                                            } else {
                                                return Err(malformed(
                                                    "unknown field in Annotation",
                                                ));
                                            }
                                            Ok(())
                                        })?;
                                        if !got {
                                            return Err(malformed("Annotation requires text"));
                                        }
                                        Ok(txt)
                                    },
                                )?;
                                med.has_note = true;
                                med.note = note_s;
                                has_note = true;
                            }
                        } else {
                            return Err(malformed("unknown field in MedicationEntry"));
                        }
                        Ok(())
                    })?;
                    if has_med_cc == has_med_res {
                        return Err(malformed(
                            "MedicationEntry requires exactly one of medicationCodeableConcept or medication",
                        ));
                    }
                    if med.is_request {
                        if has_eff_dt || has_eff_per || has_dosage_stmt || has_note {
                            return Err(malformed(
                                "MedicationRequest cannot have effectiveDateTime, effectivePeriod, dosage, or note",
                            ));
                        }
                        if matches!(med.status, 2 | 6) {
                            return Err(malformed(
                                "MedicationRequest status cannot be intended or not-taken",
                            ));
                        }
                    } else {
                        if has_intent || has_authored || has_dosage_req {
                            return Err(malformed(
                                "MedicationStatement cannot have intent, authoredOn, or dosageInstruction",
                            ));
                        }
                        if has_eff_dt && has_eff_per {
                            return Err(malformed(
                                "MedicationStatement effectiveDateTime and effectivePeriod are mutually exclusive",
                            ));
                        }
                    }
                    medications.push(m, med)
                })?;
            }
        } else if key == b"immunizations" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if immunizations.n >= MAX_IMMS {
                        return Err(limit("too many immunizations"));
                    }
                    let mut im = Immunization::default();
                    let mut has_vax = false;
                    let mut has_d = false;
                    ar.read_object(|rr, k| {
                        if k == b"vaccineCode" {
                            im.vaccine_code = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_vax = true;
                        } else if k == b"occurrenceDateTime" {
                            im.occurrence_date_time = parse_opt_date(rr, m, &mut pool)?;
                            has_d = im.occurrence_date_time.kind != 0;
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                im.status = match rr.parse_key(&mut t)? {
                                    b"completed" => 0,
                                    b"not-done" => 1,
                                    _ => return Err(malformed("invalid Immunization.status")),
                                };
                            }
                        } else if k == b"lotNumber" {
                            if !rr.eat_null()? {
                                let s = rr.parse_str(m, &mut pool, 64)?;
                                if !s.is_empty() {
                                    im.has_lot = true;
                                    im.lot_number = s;
                                }
                            }
                        } else {
                            return Err(malformed("unknown field in Immunization"));
                        }
                        Ok(())
                    })?;
                    if !has_vax || !has_d {
                        return Err(malformed(
                            "Immunization requires vaccineCode and occurrenceDateTime",
                        ));
                    }
                    immunizations.push(m, im)
                })?;
            }
        } else if key == b"procedures" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if procedures.n >= MAX_PROCS {
                        return Err(limit("too many procedures"));
                    }
                    let mut pr = Procedure::default();
                    let mut has_code = false;
                    let mut has_d = false;
                    ar.read_object(|rr, k| {
                        if k == b"code" {
                            pr.code = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_code = true;
                        } else if k == b"performedDateTime" {
                            pr.performed_date_time = parse_opt_date(rr, m, &mut pool)?;
                            has_d = pr.performed_date_time.kind != 0;
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                pr.status = match rr.parse_key(&mut t)? {
                                    b"completed" => 0,
                                    b"preparation" => 1,
                                    b"in-progress" => 2,
                                    b"not-done" => 3,
                                    b"on-hold" => 4,
                                    b"stopped" => 5,
                                    b"unknown" => 6,
                                    _ => return Err(malformed("invalid Procedure.status")),
                                };
                            }
                        } else {
                            return Err(malformed("unknown field in Procedure"));
                        }
                        Ok(())
                    })?;
                    if !has_code || !has_d {
                        return Err(malformed("Procedure requires code and performedDateTime"));
                    }
                    procedures.push(m, pr)
                })?;
            }
        } else if key == b"results" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if results.n >= MAX_RESULTS {
                        return Err(limit("too many results"));
                    }
                    let obs = parse_result_obs(
                        ar,
                        m,
                        &mut pool,
                        &mut codings,
                        &mut components,
                        ObsSection::Result,
                    )?;
                    results.push(m, obs)
                })?;
            }
        } else if key == b"vitalSigns" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if vital_signs.n >= MAX_VITALS {
                        return Err(limit("too many vitalSigns"));
                    }
                    let obs = parse_result_obs(
                        ar,
                        m,
                        &mut pool,
                        &mut codings,
                        &mut components,
                        ObsSection::VitalSign,
                    )?;
                    vital_signs.push(m, obs)
                })?;
            }
        } else if key == b"devices" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if devices.n >= MAX_DEVICES {
                        return Err(limit("too many devices"));
                    }
                    let mut dv = MedicalDevice::default();
                    let mut has_device = false;
                    let mut has_dt = false;
                    let mut has_per = false;
                    ar.read_object(|rr, k| {
                        if k == b"device" {
                            let mut dev_type = CodeableConcept::default();
                            let mut got_type = false;
                            rr.read_object(|dr, dk| {
                                if dk == b"type" {
                                    dev_type = parse_cc(dr, m, &mut pool, &mut codings)?;
                                    got_type = true;
                                } else {
                                    return Err(malformed("unknown field in DeviceResource"));
                                }
                                Ok(())
                            })?;
                            if !got_type {
                                return Err(malformed("DeviceResource.type is required"));
                            }
                            dv.device_type = dev_type;
                            has_device = true;
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                dv.status = match rr.parse_key(&mut t)? {
                                    b"active" => 0,
                                    b"completed" => 1,
                                    b"intended" => 2,
                                    b"stopped" => 3,
                                    b"on-hold" => 4,
                                    _ => return Err(malformed("invalid MedicalDevice.status")),
                                };
                            }
                        } else if k == b"timingDateTime" {
                            if !rr.eat_null()? {
                                let d = parse_opt_date(rr, m, &mut pool)?;
                                if d.kind != 0 {
                                    dv.timing.kind = 1;
                                    dv.timing.dt = d;
                                    has_dt = true;
                                }
                            }
                        } else if k == b"timingPeriod" {
                            if !rr.eat_null()? {
                                dv.timing.kind = 2;
                                dv.timing.period = parse_period(rr, m, &mut pool)?;
                                has_per = true;
                            }
                        } else {
                            return Err(malformed("unknown field in MedicalDevice"));
                        }
                        Ok(())
                    })?;
                    if !has_device {
                        return Err(malformed("MedicalDevice.device is required"));
                    }
                    if has_dt && has_per {
                        return Err(malformed(
                            "MedicalDevice timingDateTime and timingPeriod are mutually exclusive",
                        ));
                    }
                    devices.push(m, dv)
                })?;
            }
        } else if key == b"socialHistory" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if social_history.n >= MAX_SOCIAL {
                        return Err(limit("too many socialHistory entries"));
                    }
                    let obs = parse_result_obs(
                        ar,
                        m,
                        &mut pool,
                        &mut codings,
                        &mut components,
                        ObsSection::SocialHistory,
                    )?;
                    social_history.push(m, obs)
                })?;
            }
        } else if key == b"pregnancy" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if pregnancy.n >= MAX_PREGNANCY {
                        return Err(limit("too many pregnancy entries"));
                    }
                    let obs = parse_result_obs(
                        ar,
                        m,
                        &mut pool,
                        &mut codings,
                        &mut components,
                        ObsSection::Pregnancy,
                    )?;
                    pregnancy.push(m, obs)
                })?;
            }
        } else if key == b"advanceDirectives" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if advance_directives.n >= MAX_ADVANCE_DIRECTIVES {
                        return Err(limit("too many advanceDirectives"));
                    }
                    let mut ad = AdvanceDirective::default();
                    let mut has_cat = false;
                    ar.read_object(|rr, k| {
                        if k == b"category" {
                            ad.category = read_singleton_array(
                                rr,
                                "AdvanceDirective.category must have exactly 1 entry",
                                |cr| parse_cc(cr, m, &mut pool, &mut codings),
                            )?;
                            has_cat = true;
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                ad.status = match rr.parse_key(&mut t)? {
                                    b"active" => 0,
                                    b"draft" => 1,
                                    b"proposed" => 2,
                                    b"rejected" => 3,
                                    b"inactive" => 4,
                                    _ => return Err(malformed("invalid AdvanceDirective.status")),
                                };
                            }
                        } else if k == b"dateTime" {
                            ad.date_time = parse_opt_date(rr, m, &mut pool)?;
                        } else if k == b"policyRule" {
                            if !rr.eat_null()? {
                                ad.policy_rule = parse_cc(rr, m, &mut pool, &mut codings)?;
                                ad.has_policy_rule = true;
                            }
                        } else {
                            return Err(malformed("unknown field in AdvanceDirective"));
                        }
                        Ok(())
                    })?;
                    if !has_cat {
                        return Err(malformed("AdvanceDirective.category is required"));
                    }
                    advance_directives.push(m, ad)
                })?;
            }
        } else if key == b"alerts" {
            if !r.eat_null()? {
                any_clinical = true;
                r.read_array(|ar| {
                    if alerts.n >= MAX_ALERTS {
                        return Err(limit("too many alerts"));
                    }
                    let mut fl = Alert::default();
                    let mut has_code = false;
                    ar.read_object(|rr, k| {
                        if k == b"code" {
                            fl.code = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_code = true;
                        } else if k == b"period" {
                            if !rr.eat_null()? {
                                fl.period = parse_period(rr, m, &mut pool)?;
                            }
                        } else {
                            return Err(malformed("unknown field in Alert"));
                        }
                        Ok(())
                    })?;
                    if !has_code {
                        return Err(malformed("Alert.code is required"));
                    }
                    alerts.push(m, fl)
                })?;
            }
        } else {
            return Err(malformed("unknown top-level field in ips-full model"));
        }
        Ok(())
    })?;
    jr.ensure_eof()?;

    if !any_clinical && !shlink.present {
        return Err(malformed("ips-full model requires clinical fields, shlink, or both"));
    }
    if any_clinical && (!has_patient || !has_author || !has_date) {
        return Err(malformed("clinical IPS requires patient, author, and date"));
    }
    if has_er_allergies && allergies.n > 0 {
        return Err(malformed("emptyReasons.allergies cannot be set when allergies is non-empty"));
    }
    if has_er_medications && medications.n > 0 {
        return Err(malformed(
            "emptyReasons.medications cannot be set when medications is non-empty",
        ));
    }
    if has_er_problems && problems.n > 0 {
        return Err(malformed("emptyReasons.problems cannot be set when problems is non-empty"));
    }

    Ok(Model {
        pool,
        codings,
        givens,
        components,
        has_clinical: any_clinical,
        has_bundle_identifier,
        has_bundle_identifier_system,
        bundle_identifier_system,
        bundle_identifier_value,
        timestamp,
        patient,
        author,
        custodian,
        date,
        empty_reason_allergies,
        empty_reason_medications,
        empty_reason_problems,
        problems,
        allergies,
        medications,
        immunizations,
        procedures,
        results,
        vital_signs,
        devices,
        social_history,
        pregnancy,
        advance_directives,
        alerts,
        shlink,
    })
}
