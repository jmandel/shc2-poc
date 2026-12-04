//! Canonical FHIR R4 Bundle JSON renderer (matches to-bundle.ts stringify() byte-for-byte).
//! Zero floats, zero panics.

use crate::model::*;
use crate::util::*;
use crate::vocab::*;

pub fn render_bundle<M: Mem>(mem: &mut M, m: &Model, cs: &Concepts) -> R<&'static [u8]> {
    let mut b = Buf::new(mem, 8192)?;
    b.s(mem, b"{\"resourceType\":\"Bundle\"")?;
    if m.reduced {
        b.s(mem, b",\"meta\":{\"tag\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationValue\",\"code\":\"SUBSETTED\",\"display\":\"subsetted\"}]}")?;
    }
    b.s(mem, b",\"type\":\"collection\",\"entry\":[")?;

    let mut entry_idx = 0usize;
    let has_dev = m.src_on;

    macro_rules! start_entry {
        () => {{
            if entry_idx > 0 { b.byte(mem, b',')?; }
            b.s(mem, b"{\"fullUrl\":\"resource:")?;
            b.u(mem, entry_idx as u64)?;
            b.s(mem, b"\",\"resource\":")?;
            entry_idx += 1;
        }};
    }
    macro_rules! end_entry {
        () => {{ b.byte(mem, b'}')?; }};
    }

    // 1. Patient
    start_entry!();
    if m.pat_on {
        b.s(mem, b"{\"resourceType\":\"Patient\"")?;
        if m.pat_family.len > 0 || m.pat_ngiven > 0 {
            b.s(mem, b",\"name\":[{")?;
            let mut f = false;
            if m.pat_family.len > 0 {
                b.s(mem, b"\"family\":")?;
                b.json_str(mem, cs.st.get(m.pat_family))?;
                f = true;
            }
            if m.pat_ngiven > 0 {
                if f { b.byte(mem, b',')?; }
                b.s(mem, b"\"given\":[")?;
                for i in 0..m.pat_ngiven {
                    if i > 0 { b.byte(mem, b',')?; }
                    b.json_str(mem, cs.st.get(at(&m.pat_given, i)))?;
                }
                b.byte(mem, b']')?;
            }
            b.s(mem, b"}]")?;
        }
        if m.pat_bd != PDATE_NONE {
            let mut db = [0u8; 10];
            let dl = fmt_pdate(m.pat_bd, &mut db);
            b.s(mem, b",\"birthDate\":\"")?;
            b.s(mem, db.get(..dl).unwrap_or(&[]))?;
            b.byte(mem, b'"')?;
        }
        b.byte(mem, b'}')?;
    } else {
        b.s(mem, b"{\"resourceType\":\"Patient\",\"id\":\"0\"}")?;
    }
    end_entry!();

    // 2. Source Device
    if has_dev {
        start_entry!();
        b.s(mem, b"{\"resourceType\":\"Device\",\"deviceName\":[{\"name\":")?;
        b.json_str(mem, cs.st.get(m.src_name))?;
        b.s(mem, b",\"type\":\"user-friendly-name\"}]")?;
        if m.src_ver.len > 0 {
            b.s(mem, b",\"version\":[{\"value\":")?;
            b.json_str(mem, cs.st.get(m.src_ver))?;
            b.s(mem, b"}]")?;
        }
        b.byte(mem, b'}')?;
        end_entry!();
    }

    let mut d_start = [0u8; 10];
    let mut d_end = [0u8; 10];
    fmt_date(m.start, &mut d_start);
    fmt_date(m.start + m.days as u32 - 1, &mut d_end);

    // 3. Tracking-window Observation
    start_entry!();
    b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
    emit_obs_code(mem, &mut b, 0)?;
    b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"},\"effectivePeriod\":{\"start\":\"")?;
    b.s(mem, &d_start)?;
    b.s(mem, b"\",\"end\":\"")?;
    b.s(mem, &d_end)?;
    b.s(mem, b"\"}")?;
    if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
    b.byte(mem, b'}')?;
    end_entry!();

    // 4. Conditions
    for i in 0..m.conds.n {
        let co = m.conds.get(i);
        start_entry!();
        b.s(mem, b"{\"resourceType\":\"Condition\"")?;
        if co.status == 1 {
            b.s(mem, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-clinical\",\"code\":\"active\"}]}")?;
        } else if co.status == 2 {
            b.s(mem, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-clinical\",\"code\":\"resolved\"}]}")?;
        }
        b.s(mem, b",\"code\":")?;
        emit_cc(mem, &mut b, cs, co.code)?;
        b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
        if co.onset != PDATE_NONE {
            let mut db = [0u8; 10];
            let dl = fmt_pdate(co.onset, &mut db);
            b.s(mem, b",\"onsetDateTime\":\"")?;
            b.s(mem, db.get(..dl).unwrap_or(&[]))?;
            b.byte(mem, b'"')?;
        }
        b.s(mem, b",\"asserter\":{\"reference\":\"resource:0\"}}")?;
        end_entry!();
    }

    // 5. Coverage statements
    for i in 0..m.covs.n {
        let cv = m.covs.get(i);
        let mut ds = [0u8; 10];
        let mut de = [0u8; 10];
        fmt_date(m.start + cv.start as u32, &mut ds);
        fmt_date(m.start + cv.end as u32, &mut de);
        start_entry!();
        b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
        emit_obs_code(mem, &mut b, 18)?;
        b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"},\"effectivePeriod\":{\"start\":\"")?;
        b.s(mem, &ds)?;
        b.s(mem, b"\",\"end\":\"")?;
        b.s(mem, &de)?;
        b.s(mem, b"\"},\"valueCodeableConcept\":{\"coding\":[{\"system\":\"")?;
        b.s(mem, CS_V2.as_bytes())?;
        b.s(mem, b"\",\"code\":\"")?;
        b.s(mem, match cv.status { 0 => b"logging-complete" as &[u8], 1 => b"logging-incomplete", _ => b"logging-unsure" })?;
        b.s(mem, b"\"}]}")?;
        if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
        b.s(mem, b",\"component\":[{\"code\":{\"coding\":[{\"system\":\"")?;
        b.s(mem, CS_V2.as_bytes())?;
        b.s(mem, b"\",\"code\":\"logged-series\"}]},\"valueCodeableConcept\":")?;
        if cv.built_idx >= 0 {
            let (s, c) = coverage_series_pair(cv.built_idx as usize, m.skin_on && m.skin_abs);
            emit_pair_cc(mem, &mut b, s.as_bytes(), c.as_bytes(), None)?;
        } else {
            emit_cc(mem, &mut b, cs, cv.series_concept)?;
        }
        b.s(mem, b"}]}")?;
        end_entry!();
    }

    // 6. Procedures before window
    let win_start_pdate = {
        let (y, mo, da) = civil_from_days(m.start as i64 + EPOCH2000);
        pack_pdate(3, y as u32, mo, da)
    };
    for i in 0..m.procs.n {
        let pr = m.procs.get(i);
        if cmp_pdate(pr.date, win_start_pdate) != core::cmp::Ordering::Less { continue; }
        start_entry!();
        emit_proc(mem, &mut b, cs, pr)?;
        end_entry!();
    }

    // 7. Dated facts day by day (exact RANK order of to-bundle.ts!)
    for d in 0..m.days {
        let mut dstr = [0u8; 10];
        fmt_date(m.start + d as u32, &mut dstr);
        let day_pdate = {
            let (y, mo, da) = civil_from_days(m.start as i64 + d as i64 + EPOCH2000);
            pack_pdate(3, y as u32, mo, da)
        };

        // Procedures on day d (RANK 1)
        for i in 0..m.procs.n {
            let pr = m.procs.get(i);
            if pr.date == day_pdate {
                start_entry!();
                emit_proc(mem, &mut b, cs, pr)?;
                end_entry!();
            }
        }
        // Intervals starting on day d (RANK 2)
        for i in 0..m.ivs.n {
            let iv = m.ivs.get(i);
            if iv.start != d { continue; }
            let mut ds = [0u8; 10];
            let mut de = [0u8; 10];
            fmt_date(m.start + iv.start as u32, &mut ds);
            fmt_date(m.start + iv.end as u32, &mut de);
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
            if iv.kind >= 0 {
                let (c, _) = at(&INTERVAL_PAIRS, iv.kind as usize);
                emit_pair_cc(mem, &mut b, SYS_LOINC.as_bytes(), c.as_bytes(), None)?;
            } else {
                emit_cc(mem, &mut b, cs, iv.code)?;
            }
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"},\"effectivePeriod\":{\"start\":\"")?;
            b.s(mem, &ds)?;
            b.s(mem, b"\",\"end\":\"")?;
            b.s(mem, &de)?;
            b.s(mem, b"\"},\"valueCodeableConcept\":")?;
            if iv.kind >= 0 {
                let (_, v) = at(&INTERVAL_PAIRS, iv.kind as usize);
                emit_pair_cc(mem, &mut b, SYS_LOINC.as_bytes(), v.as_bytes(), None)?;
            } else {
                emit_cc(mem, &mut b, cs, iv.val)?;
            }
            if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
            b.byte(mem, b'}')?;
            end_entry!();
        }
        // Answers on day d (RANK 3)
        for i in 0..m.ans.n {
            let an = m.ans.get(i);
            if an.day != d { continue; }
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
            emit_pair_cc(mem, &mut b, SYS_LOINC.as_bytes(), at(&QUESTION_LOINC, an.q as usize).as_bytes(), None)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
            emit_eff(mem, &mut b, &dstr, an.tm)?;
            if let Some((_, _, unit)) = q_range(an.q as usize) {
                b.s(mem, b",\"valueQuantity\":")?;
                emit_qty(mem, &mut b, an.val, 0, unit.as_bytes())?;
            } else {
                b.s(mem, b",\"valueCodeableConcept\":")?;
                if an.is_esc {
                    emit_cc(mem, &mut b, cs, an.val as u32)?;
                } else {
                    let (_, lc) = at(q_answers(an.q as usize), an.val as usize);
                    emit_pair_cc(mem, &mut b, SYS_LOINC.as_bytes(), lc.as_bytes(), None)?;
                }
            }
            if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
            b.byte(mem, b'}')?;
            end_entry!();
        }
        // Bleeding + flow (RANK 4)
        for i in 0..m.bleeding.n {
            let it = m.bleeding.get(i);
            if it.day != d { continue; }
            let is_bleed = it.val != 0 && it.val != 1;
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
            emit_obs_code(mem, &mut b, 1)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
            emit_eff(mem, &mut b, &dstr, it.tm)?;
            b.s(mem, if is_bleed { b",\"valueBoolean\":true" } else { b",\"valueBoolean\":false" })?;
            if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
            b.byte(mem, b'}')?;
            end_entry!();
            if it.val != 0 && it.val != 2 {
                let fl = match it.val { 1 => 0, 3 => 1, 4 => 2, 5 => 3, _ => 4 };
                start_entry!();
                b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
                emit_obs_code(mem, &mut b, 2)?;
                b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
                emit_eff(mem, &mut b, &dstr, it.tm)?;
                b.s(mem, b",\"valueCodeableConcept\":")?;
                emit_pair_cc(mem, &mut b, CS_V2.as_bytes(), at(&FLOW_CODES, fl).as_bytes(), None)?;
                if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
                b.byte(mem, b'}')?;
                end_entry!();
            }
        }
        // Volume (RANK 6)
        for i in 0..m.volume.n {
            let it = m.volume.get(i);
            if it.day != d { continue; }
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
            emit_obs_code(mem, &mut b, 15)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
            emit_eff(mem, &mut b, &dstr, it.tm)?;
            b.s(mem, b",\"valueQuantity\":")?;
            emit_qty(mem, &mut b, it.val, 0, b"mL")?;
            if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
            b.byte(mem, b'}')?;
            end_entry!();
        }
        // Pain (RANK 7)
        for i in 0..m.pain.n {
            let it = m.pain.get(i);
            if it.day != d { continue; }
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
            emit_obs_code(mem, &mut b, 3)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
            emit_eff(mem, &mut b, &dstr, it.tm)?;
            b.s(mem, b",\"valueQuantity\":")?;
            emit_qty(mem, &mut b, it.val, 0, b"{score}")?;
            if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
            b.byte(mem, b'}')?;
            end_entry!();
        }
        // Symptoms (RANK 8)
        for i in 0..m.symptoms.n {
            let it = m.symptoms.get(i);
            if it.day != d { continue; }
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
            emit_obs_code(mem, &mut b, 4)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
            emit_eff(mem, &mut b, &dstr, it.tm)?;
            b.s(mem, b",\"valueCodeableConcept\":")?;
            emit_cc(mem, &mut b, cs, it.concept)?;
            if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
            b.byte(mem, b'}')?;
            end_entry!();
        }
        // BBT (RANK 9)
        if m.bbt_on {
            let u: &[u8] = if m.bbt_degf { b"[degF]" } else { b"Cel" };
            for i in 0..m.bbt.n {
                let it = m.bbt.get(i);
                if it.day != d { continue; }
                start_entry!();
                emit_temp_obs(mem, &mut b, cs, 5, &dstr, it, u, has_dev)?;
                end_entry!();
            }
        }
        // SkinTemp (RANK 10)
        if m.skin_on {
            let u: &[u8] = if m.skin_degf { b"[degF]" } else { b"Cel" };
            let obs_idx = if m.skin_abs { 17 } else { 16 };
            for i in 0..m.skin.n {
                let it = m.skin.get(i);
                if it.day != d { continue; }
                start_entry!();
                emit_temp_obs(mem, &mut b, cs, obs_idx, &dstr, it, u, has_dev)?;
                end_entry!();
            }
        }
        // 7 Coded built-ins (RANK 11..17)
        const CODED_OBS: [usize; 7] = [6, 7, 8, 9, 10, 11, 12];
        for s in 0..7 {
            for i in 0..m.coded[s].n {
                let it = m.coded[s].get(i);
                if it.day != d { continue; }
                start_entry!();
                b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
                emit_obs_code(mem, &mut b, at(&CODED_OBS, s))?;
                b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
                emit_eff(mem, &mut b, &dstr, it.tm)?;
                b.s(mem, b",\"valueCodeableConcept\":")?;
                if it.val >= 0 {
                    let (sy, co) = level_pair(s, it.val as usize);
                    emit_pair_cc(mem, &mut b, sy.as_bytes(), co.as_bytes(), None)?;
                } else {
                    emit_cc(mem, &mut b, cs, (-it.val - 1) as u32)?;
                }
                if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
                b.byte(mem, b'}')?;
                end_entry!();
            }
        }
        // Sleep (RANK 18)
        for i in 0..m.sleep.n {
            let it = m.sleep.get(i);
            if it.day != d { continue; }
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
            emit_obs_code(mem, &mut b, 13)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
            emit_eff(mem, &mut b, &dstr, it.tm)?;
            b.s(mem, b",\"valueQuantity\":")?;
            emit_qty(mem, &mut b, it.val, 0, b"min")?;
            if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
            b.byte(mem, b'}')?;
            end_entry!();
        }
        // Pill (RANK 19)
        for i in 0..m.pill.n {
            let it = m.pill.get(i);
            if it.day != d { continue; }
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
            emit_obs_code(mem, &mut b, 14)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
            emit_eff(mem, &mut b, &dstr, it.tm)?;
            b.s(mem, if it.val == 0 { b",\"valueBoolean\":true" } else { b",\"valueBoolean\":false" })?;
            if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
            b.byte(mem, b'}')?;
            end_entry!();
        }
        // Medications (RANK 20)
        for i in 0..m.meds.n {
            let it = m.meds.get(i);
            if it.day != d { continue; }
            start_entry!();
            b.s(mem, b"{\"resourceType\":\"MedicationStatement\",\"status\":\"")?;
            b.s(mem, if it.missed != 0 { b"not-taken" } else { b"completed" })?;
            b.s(mem, b"\",\"medicationCodeableConcept\":")?;
            emit_cc(mem, &mut b, cs, it.concept)?;
            b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
            emit_eff(mem, &mut b, &dstr, it.tm)?;
            if it.has_dose != 0 {
                b.s(mem, b",\"dosage\":[{\"doseAndRate\":[{\"doseQuantity\":")?;
                emit_qty(mem, &mut b, it.dose_val, it.dose_scale, cs.st.get(it.dose_unit))?;
                b.s(mem, b"}]}]")?;
            }
            b.byte(mem, b'}')?;
            end_entry!();
        }
        // Custom series (RANK 21)
        for ci in 0..m.ncustom.min(MAX_CUSTOM) {
            let c = m.cust(ci);
            let is_vital = is_r4_vital_sign(cs.sys_bytes(c.code), cs.code_bytes(c.code));
            if c.shape == 0 || c.shape == 2 {
                for i in 0..c.scalar.n {
                    let it = c.scalar.get(i);
                    if it.day != d { continue; }
                    start_entry!();
                    b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\"")?;
                    if is_vital { emit_vital_cat(mem, &mut b)?; }
                    b.s(mem, b",\"code\":")?;
                    emit_cc(mem, &mut b, cs, c.code)?;
                    b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
                    emit_eff(mem, &mut b, &dstr, it.tm)?;
                    if c.shape == 0 {
                        b.s(mem, if it.val != 0 { b",\"valueBoolean\":true" } else { b",\"valueBoolean\":false" })?;
                    } else {
                        b.s(mem, b",\"valueQuantity\":")?;
                        emit_qty(mem, &mut b, it.val, c.scale, cs.st.get(c.unit))?;
                    }
                    if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
                    b.byte(mem, b'}')?;
                    end_entry!();
                }
            } else if c.shape == 1 {
                for i in 0..c.set.n {
                    let it = c.set.get(i);
                    if it.day != d { continue; }
                    start_entry!();
                    b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\"")?;
                    if is_vital { emit_vital_cat(mem, &mut b)?; }
                    b.s(mem, b",\"code\":")?;
                    emit_cc(mem, &mut b, cs, c.code)?;
                    b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
                    emit_eff(mem, &mut b, &dstr, it.tm)?;
                    b.s(mem, b",\"valueCodeableConcept\":")?;
                    emit_cc(mem, &mut b, cs, it.concept)?;
                    if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
                    b.byte(mem, b'}')?;
                    end_entry!();
                }
            } else {
                for i in 0..c.readings.n {
                    let rd = c.readings.get(i);
                    if rd.day != d { continue; }
                    start_entry!();
                    b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\"")?;
                    if is_vital { emit_vital_cat(mem, &mut b)?; }
                    b.s(mem, b",\"code\":")?;
                    emit_cc(mem, &mut b, cs, c.code)?;
                    b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
                    emit_eff(mem, &mut b, &dstr, rd.tm)?;
                    if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
                    b.s(mem, b",\"component\":[")?;
                    let mut first = true;
                    for j in 0..c.ncomp.min(MAX_COMP) {
                        let v = c.comp_vals.get(rd.vals_off as usize + j);
                        if v == QNONE { continue; }
                        if !first { b.byte(mem, b',')?; }
                        first = false;
                        let kc = at(&c.comps, j);
                        b.s(mem, b"{\"code\":")?;
                        emit_cc(mem, &mut b, cs, kc.code)?;
                        if kc.shape == 0 {
                            b.s(mem, if v != 0 { b",\"valueBoolean\":true}" } else { b",\"valueBoolean\":false}" })?;
                        } else if kc.shape == 1 {
                            b.s(mem, b",\"valueCodeableConcept\":")?;
                            emit_cc(mem, &mut b, cs, v as u32)?;
                            b.byte(mem, b'}')?;
                        } else {
                            b.s(mem, b",\"valueQuantity\":")?;
                            emit_qty(mem, &mut b, v, kc.scale, cs.st.get(kc.unit))?;
                            b.byte(mem, b'}')?;
                        }
                    }
                    b.s(mem, b"]}")?;
                    end_entry!();
                }
            }
        }
    }

    b.s(mem, b"]}")?;
    let n = b.n;
    Ok(b.b.get(..n).unwrap_or(&[]))
}

fn emit_obs_code<M: Mem>(mem: &mut M, b: &mut Buf, idx: usize) -> R<()> {
    let (s, c, d) = at(&OBS_CODES, idx);
    emit_pair_cc(mem, b, s.as_bytes(), c.as_bytes(), d.map(|x| x.as_bytes()))
}

fn emit_pair_cc<M: Mem>(mem: &mut M, b: &mut Buf, sys: &[u8], code: &[u8], disp: Option<&[u8]>) -> R<()> {
    b.s(mem, b"{\"coding\":[{\"system\":")?;
    b.json_str(mem, sys)?;
    b.s(mem, b",\"code\":")?;
    b.json_str(mem, code)?;
    if let Some(d) = disp {
        b.s(mem, b",\"display\":")?;
        b.json_str(mem, d)?;
    }
    b.s(mem, b"}]}")
}

fn emit_cc<M: Mem>(mem: &mut M, b: &mut Buf, cs: &Concepts, id: u32) -> R<()> {
    let lbl = cs.label_bytes(id);
    emit_pair_cc(mem, b, cs.sys_bytes(id), cs.code_bytes(id), if lbl.is_empty() { None } else { Some(lbl) })
}

fn emit_vital_cat<M: Mem>(mem: &mut M, b: &mut Buf) -> R<()> {
    b.s(mem, b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"vital-signs\",\"display\":\"Vital Signs\"}]}]")
}

fn emit_eff<M: Mem>(mem: &mut M, b: &mut Buf, dstr: &[u8; 10], tm: u32) -> R<()> {
    b.s(mem, b",\"effectiveDateTime\":\"")?;
    b.s(mem, dstr)?;
    if tm != TNONE {
        let mut tb = [0u8; 14];
        fmt_tod_fhir(tm, &mut tb);
        b.byte(mem, b'T')?;
        b.s(mem, &tb)?;
    }
    b.byte(mem, b'"')
}

fn emit_qty<M: Mem>(mem: &mut M, b: &mut Buf, val: i64, scale: u8, unit: &[u8]) -> R<()> {
    b.s(mem, b"{\"value\":")?;
    b.dec_qty(mem, val, scale)?;
    b.s(mem, b",\"unit\":")?;
    b.json_str(mem, unit)?;
    b.s(mem, b",\"system\":\"http://unitsofmeasure.org\",\"code\":")?;
    b.json_str(mem, unit)?;
    b.byte(mem, b'}')
}

fn emit_proc<M: Mem>(mem: &mut M, b: &mut Buf, cs: &Concepts, pr: Proc) -> R<()> {
    b.s(mem, b"{\"resourceType\":\"Procedure\",\"status\":\"completed\",\"code\":")?;
    if pr.kind >= 0 {
        emit_pair_cc(mem, b, SYS_SCT.as_bytes(), at(&PROCEDURE_CODES, pr.kind as usize).as_bytes(), None)?;
    } else {
        emit_cc(mem, b, cs, pr.code)?;
    }
    b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"},\"performedDateTime\":\"")?;
    let mut db = [0u8; 10];
    let dl = fmt_pdate(pr.date, &mut db);
    b.s(mem, db.get(..dl).unwrap_or(&[]))?;
    if pr.tm != TNONE {
        let mut tb = [0u8; 14];
        fmt_tod_fhir(pr.tm, &mut tb);
        b.byte(mem, b'T')?;
        b.s(mem, &tb)?;
    }
    b.s(mem, b"\"}")
}

fn emit_temp_obs<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    cs: &Concepts,
    obs_idx: usize,
    dstr: &[u8; 10],
    it: TempItem,
    unit: &[u8],
    has_dev: bool,
) -> R<()> {
    b.s(mem, b"{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":")?;
    emit_obs_code(mem, b, obs_idx)?;
    b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"}")?;
    emit_eff(mem, b, dstr, it.tm)?;
    b.s(mem, b",\"valueQuantity\":")?;
    emit_qty(mem, b, it.val, 2, unit)?;
    if has_dev { b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?; }
    if it.excluded != 0 {
        b.s(mem, b",\"component\":[{\"code\":{\"coding\":[{\"system\":\"")?;
        b.s(mem, CS_V2.as_bytes())?;
        b.s(mem, b"\",\"code\":\"reading-excluded\"}]},\"valueBoolean\":true}")?;
        if it.reason >= 0 {
            b.s(mem, b",{\"code\":{\"coding\":[{\"system\":\"")?;
            b.s(mem, CS_V2.as_bytes())?;
            b.s(mem, b"\",\"code\":\"reading-exclusion-reason\"}]},\"valueCodeableConcept\":")?;
            if it.reason < 8 {
                let (s, c) = at(&EXCLUDE_REASON_CODES, it.reason as usize);
                emit_pair_cc(mem, b, s.as_bytes(), c.as_bytes(), None)?;
            } else {
                emit_cc(mem, b, cs, (it.reason - 8) as u32)?;
            }
            b.byte(mem, b'}')?;
        }
        b.byte(mem, b']')?;
    }
    b.byte(mem, b'}')
}
