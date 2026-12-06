//! Strict zero-float JSON parser for the `ips-full` input model (clinical IPS + optional `shlink`).

use crate::model::*;
use shc2_codec_kit::{
    limit, malformed, parse_compact_date, parse_shlink_json, Av, Buf, CompactDate, JsonReader,
    Mem, ShlInput, StrRef, R,
};

fn parse_coding<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
) -> R<Coding> {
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

fn parse_quantity<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<Quantity> {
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
        } else if k == b"country" {
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, 64)?;
                if !s.is_empty() {
                    o.has_country = true;
                    o.country = s;
                }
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

fn parse_patient<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    givens: &mut Av<StrRef>,
) -> R<Patient> {
    let mut p = Patient { given_start: givens.n as u32, ..Patient::default() };
    let mut has_family = false;
    let mut has_given = false;
    let mut has_dob = false;
    let mut has_gender = false;

    jr.read_object(|r, k| {
        if k == b"family" {
            let s = r.parse_str(m, pool, MAX_STR_LEN)?;
            if s.is_empty() {
                return Err(malformed("patient.family must not be empty"));
            }
            p.family = s;
            has_family = true;
        } else if k == b"given" {
            p.given_start = givens.n as u32;
            let mut cnt = 0usize;
            r.read_array(|ar| {
                if cnt >= MAX_GIVEN {
                    return Err(limit("too many patient.given names"));
                }
                let g = ar.parse_str(m, pool, MAX_STR_LEN)?;
                if g.is_empty() {
                    return Err(malformed("empty given name"));
                }
                givens.push(m, g)?;
                cnt += 1;
                Ok(())
            })?;
            if cnt == 0 {
                return Err(malformed("patient.given must not be empty"));
            }
            p.given_len = cnt as u8;
            has_given = true;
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
                let s = r.parse_str(m, pool, MAX_STR_LEN)?;
                if !s.is_empty() {
                    p.has_identifier = true;
                    p.identifier = s;
                }
            }
        } else {
            return Err(malformed("unknown field in patient"));
        }
        Ok(())
    })?;

    if !has_family || !has_given || !has_dob || !has_gender {
        return Err(malformed("patient requires family, given, birthDate, gender"));
    }
    Ok(p)
}

fn parse_opt_date<M: Mem>(jr: &mut JsonReader, m: &mut M, pool: &mut Buf) -> R<CompactDate> {
    if jr.eat_null()? {
        return Ok(CompactDate::default());
    }
    let s = jr.parse_str(m, pool, 64)?;
    let bytes = pool.slice_ref(s);
    // Copy slice bytes safely via temporary stack buffer since pool may grow inside parse_compact_date
    let mut tmp = [0u8; 64];
    let n = bytes.len().min(64);
    for (d, &b) in tmp.iter_mut().zip(bytes.iter()) {
        *d = b;
    }
    parse_compact_date(m, pool, tmp.get(..n).unwrap_or(&[]))
}

fn parse_result_obs<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    allow_category: bool,
) -> R<ResultObs> {
    let mut obs = ResultObs::default();
    let mut has_code = false;
    let mut has_date = false;
    let mut val_count = 0u8;

    jr.read_object(|r, k| {
        if k == b"code" {
            obs.code = parse_cc(r, m, pool, codings)?;
            has_code = true;
        } else if k == b"date" {
            obs.date = parse_opt_date(r, m, pool)?;
            has_date = obs.date.kind != 0;
        } else if k == b"valueQuantity" {
            if !r.eat_null()? {
                obs.val_qty = parse_quantity(r, m, pool)?;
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
        } else if k == b"interpretation" {
            if !r.eat_null()? {
                if r.peek() == Some(b'{') {
                    obs.interpretation = 7;
                    obs.interpretation_cc = parse_cc(r, m, pool, codings)?;
                } else {
                    let mut tmp = [0u8; 8];
                    let iv = r.parse_key(&mut tmp)?;
                    obs.interpretation = match iv {
                        b"N" => 1,
                        b"H" => 2,
                        b"L" => 3,
                        b"HH" => 4,
                        b"LL" => 5,
                        b"A" => 6,
                        _ => return Err(malformed("invalid result.interpretation")),
                    };
                }
            }
        } else if k == b"category" {
            if !r.eat_null()? {
                if r.peek() == Some(b'{') {
                    let cc = parse_cc(r, m, pool, codings)?;
                    if allow_category {
                        obs.category = 2;
                        obs.category_cc = cc;
                    }
                } else {
                    let mut tmp = [0u8; 24];
                    let cv = r.parse_key(&mut tmp)?;
                    let cat = match cv {
                        b"laboratory" => 0,
                        b"imaging" => 1,
                        _ => return Err(malformed("invalid result.category")),
                    };
                    if allow_category {
                        obs.category = cat;
                    }
                }
            }
        } else {
            return Err(malformed("unknown field in Observation/Result"));
        }
        Ok(())
    })?;

    if !has_code || !has_date {
        return Err(malformed("Observation requires code and date"));
    }
    if val_count > 1 {
        return Err(malformed("Observation may have at most one value[x]"));
    }
    Ok(obs)
}

pub fn parse_model<M: Mem>(m: &mut M, input: &[u8]) -> R<Model> {
    let mut pool = Buf::new(m, 2048)?;
    let mut codings = Av::with_cap(m, 32)?;
    let mut givens = Av::with_cap(m, 8)?;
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

    let mut patient = Patient::default();
    let mut author = Organization::default();
    let mut custodian = Organization::default();
    let mut date = CompactDate::default();
    let mut shlink = ShlInput::default();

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
                                    _ => return Err(malformed("invalid problem.clinicalStatus")),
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
                                    b"entered-in-error" => 6,
                                    _ => return Err(malformed("invalid problem.verificationStatus")),
                                };
                            }
                        } else if k == b"severity" {
                            if !rr.eat_null()? {
                                if rr.peek() == Some(b'{') {
                                    pr.severity = 4;
                                    pr.severity_cc = parse_cc(rr, m, &mut pool, &mut codings)?;
                                } else {
                                    let mut t = [0u8; 16];
                                    pr.severity = match rr.parse_key(&mut t)? {
                                        b"mild" => 1,
                                        b"moderate" => 2,
                                        b"severe" => 3,
                                        _ => return Err(malformed("invalid problem.severity")),
                                    };
                                }
                            }
                        } else if k == b"onset" {
                            pr.onset = parse_opt_date(rr, m, &mut pool)?;
                        } else {
                            return Err(malformed("unknown field in Problem"));
                        }
                        Ok(())
                    })?;
                    if !has_code {
                        return Err(malformed("Problem.code is required"));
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
                                    b"active" => 1,
                                    b"resolved" => 2,
                                    b"inactive" => 3,
                                    _ => return Err(malformed("invalid allergy.clinicalStatus")),
                                };
                            }
                        } else if k == b"category" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 16];
                                al.category = match rr.parse_key(&mut t)? {
                                    b"food" => 1,
                                    b"medication" => 2,
                                    b"environment" => 3,
                                    b"biologic" => 4,
                                    _ => return Err(malformed("invalid allergy.category")),
                                };
                            }
                        } else if k == b"criticality" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                al.criticality = match rr.parse_key(&mut t)? {
                                    b"low" => 1,
                                    b"high" => 2,
                                    b"unable-to-assess" => 3,
                                    _ => return Err(malformed("invalid allergy.criticality")),
                                };
                            }
                        } else if k == b"reaction" {
                            if !rr.eat_null()? {
                                al.reaction = parse_cc(rr, m, &mut pool, &mut codings)?;
                                al.has_reaction = true;
                            }
                        } else if k == b"severity" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 16];
                                al.severity = match rr.parse_key(&mut t)? {
                                    b"mild" => 1,
                                    b"moderate" => 2,
                                    b"severe" => 3,
                                    _ => return Err(malformed("invalid allergy.severity")),
                                };
                            }
                        } else if k == b"onset" {
                            al.onset = parse_opt_date(rr, m, &mut pool)?;
                        } else {
                            return Err(malformed("unknown field in Allergy"));
                        }
                        Ok(())
                    })?;
                    if !has_code {
                        return Err(malformed("Allergy.code is required"));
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
                    let mut has_code = false;
                    ar.read_object(|rr, k| {
                        if k == b"code" {
                            med.code = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_code = true;
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                med.status = match rr.parse_key(&mut t)? {
                                    b"active" => 0,
                                    b"completed" => 1,
                                    b"entered-in-error" => 2,
                                    b"intended" => 3,
                                    b"stopped" => 4,
                                    b"on-hold" => 5,
                                    b"unknown" => 6,
                                    b"not-taken" => 7,
                                    _ => return Err(malformed("invalid medication.status")),
                                };
                            }
                        } else if k == b"dose" {
                            if !rr.eat_null()? {
                                med.dose = parse_quantity(rr, m, &mut pool)?;
                            }
                        } else if k == b"route" {
                            if !rr.eat_null()? {
                                med.route = parse_cc(rr, m, &mut pool, &mut codings)?;
                                med.has_route = true;
                            }
                        } else if k == b"doseForm" {
                            if !rr.eat_null()? {
                                med.dose_form = parse_cc(rr, m, &mut pool, &mut codings)?;
                                med.has_dose_form = true;
                            }
                        } else if k == b"frequency" {
                            if !rr.eat_null()? {
                                let s = rr.parse_str(m, &mut pool, MAX_STR_LEN)?;
                                if !s.is_empty() {
                                    med.has_frequency = true;
                                    med.frequency = s;
                                }
                            }
                        } else if k == b"start" {
                            med.start = parse_opt_date(rr, m, &mut pool)?;
                        } else if k == b"note" {
                            if !rr.eat_null()? {
                                let s = rr.parse_str(m, &mut pool, MAX_STR_LEN)?;
                                if !s.is_empty() {
                                    med.has_note = true;
                                    med.note = s;
                                }
                            }
                        } else {
                            return Err(malformed("unknown field in Medication"));
                        }
                        Ok(())
                    })?;
                    if !has_code {
                        return Err(malformed("Medication.code is required"));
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
                        if k == b"vaccine" {
                            im.vaccine = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_vax = true;
                        } else if k == b"date" {
                            im.date = parse_opt_date(rr, m, &mut pool)?;
                            has_d = im.date.kind != 0;
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                im.status = match rr.parse_key(&mut t)? {
                                    b"completed" => 0,
                                    b"entered-in-error" => 1,
                                    b"not-done" => 2,
                                    _ => return Err(malformed("invalid immunization.status")),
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
                        return Err(malformed("Immunization requires vaccine and date"));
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
                        } else if k == b"date" {
                            pr.date = parse_opt_date(rr, m, &mut pool)?;
                            has_d = pr.date.kind != 0;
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
                                    b"entered-in-error" => 6,
                                    b"unknown" => 7,
                                    _ => return Err(malformed("invalid procedure.status")),
                                };
                            }
                        } else {
                            return Err(malformed("unknown field in Procedure"));
                        }
                        Ok(())
                    })?;
                    if !has_code || !has_d {
                        return Err(malformed("Procedure requires code and date"));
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
                    let obs = parse_result_obs(ar, m, &mut pool, &mut codings, true)?;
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
                    let obs = parse_result_obs(ar, m, &mut pool, &mut codings, false)?;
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
                    let mut has_code = false;
                    ar.read_object(|rr, k| {
                        if k == b"code" {
                            dv.code = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_code = true;
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                dv.status = match rr.parse_key(&mut t)? {
                                    b"active" => 0,
                                    b"completed" => 1,
                                    b"entered-in-error" => 2,
                                    b"intended" => 3,
                                    b"stopped" => 4,
                                    b"on-hold" => 5,
                                    _ => return Err(malformed("invalid device.status")),
                                };
                            }
                        } else if k == b"start" {
                            dv.start = parse_opt_date(rr, m, &mut pool)?;
                        } else {
                            return Err(malformed("unknown field in MedicalDevice"));
                        }
                        Ok(())
                    })?;
                    if !has_code {
                        return Err(malformed("MedicalDevice.code is required"));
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
                    let obs = parse_result_obs(ar, m, &mut pool, &mut codings, false)?;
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
                    let obs = parse_result_obs(ar, m, &mut pool, &mut codings, false)?;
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
                    let mut has_code = false;
                    ar.read_object(|rr, k| {
                        if k == b"code" {
                            ad.code = parse_cc(rr, m, &mut pool, &mut codings)?;
                            has_code = true;
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                ad.status = match rr.parse_key(&mut t)? {
                                    b"active" => 0,
                                    b"draft" => 1,
                                    b"proposed" => 2,
                                    b"rejected" => 3,
                                    b"inactive" => 4,
                                    b"entered-in-error" => 5,
                                    _ => return Err(malformed("invalid advanceDirective.status")),
                                };
                            }
                        } else if k == b"date" {
                            ad.date = parse_opt_date(rr, m, &mut pool)?;
                        } else if k == b"note" {
                            if !rr.eat_null()? {
                                let s = rr.parse_str(m, &mut pool, MAX_STR_LEN)?;
                                if !s.is_empty() {
                                    ad.has_note = true;
                                    ad.note = s;
                                }
                            }
                        } else {
                            return Err(malformed("unknown field in AdvanceDirective"));
                        }
                        Ok(())
                    })?;
                    if !has_code {
                        return Err(malformed("AdvanceDirective.code is required"));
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
                        } else if k == b"status" {
                            if !rr.eat_null()? {
                                let mut t = [0u8; 24];
                                fl.status = match rr.parse_key(&mut t)? {
                                    b"active" => 0,
                                    b"inactive" => 1,
                                    b"entered-in-error" => 2,
                                    _ => return Err(malformed("invalid alert.status")),
                                };
                            }
                        } else if k == b"start" {
                            fl.start = parse_opt_date(rr, m, &mut pool)?;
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

    Ok(Model {
        pool,
        codings,
        givens,
        has_clinical: any_clinical,
        patient,
        author,
        custodian,
        date,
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
