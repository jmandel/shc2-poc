//! Canonical minified FHIR R4 Bundle renderer for `bp-smbp`.
//! Follows HL7 CardX Hypertension Management IG STU1 (`hl7.fhir.uv.cardx-htn-mng#1.0.0`),
//! FHIR R4 `bp`, and HL7 PHD (`urn:iso:std:iso:11073:10101#528391`).
//! Zero floats, zero panics, strict `resource:N` references, fixed key order.

use crate::model::*;
use crate::stats::{classify_acc_aha_2017, compute_summary, BpCategory, WindowAvg};
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::mem::*;

const BUNDLE_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle\"]}";
const PATIENT_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-patient\"]}";
const DEVICE_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-device\"]}";
const GOAL_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-goal\"]}";
const AVERAGE_PRIMARY_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-average\"]}";
const AVERAGE_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-average\"],\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Computed deterministically by WASM codec from raw home BP readings\"}]}";
const CATEGORY_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-category\"],\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Computed deterministically by WASM codec from raw home BP readings\"}]}";
const READING_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading\"]}";
const VITAL_SIGNS_CAT: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"vital-signs\",\"display\":\"Vital Signs\"}]}]";

fn emit_identifier<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    text: &Buf,
    system: StrRef,
    value: StrRef,
) -> R<()> {
    b.byte(mem, b'{')?;
    if !system.is_empty() {
        b.s(mem, b"\"system\":")?;
        b.jstr(mem, text.slice_ref(system))?;
        b.byte(mem, b',')?;
    }
    b.s(mem, b"\"value\":")?;
    b.jstr(mem, text.slice_ref(value))?;
    b.byte(mem, b'}')
}

#[inline(never)]
fn emit_custom_cc<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    text: &Buf,
    codings: &Av<Coding>,
    cc: CustomCc,
) -> R<()> {
    b.byte(mem, b'{')?;
    let mut comma = false;
    let n = cc.coding_len as usize;
    if n > 0 {
        b.s(mem, b"\"coding\":[")?;
        let start = cc.coding_start as usize;
        for i in 0..n {
            if i > 0 {
                b.byte(mem, b',')?;
            }
            let c = codings.get(start + i);
            b.byte(mem, b'{')?;
            let mut cf = false;
            if c.has_system {
                b.s(mem, b"\"system\":")?;
                b.jstr(mem, text.slice_ref(c.system))?;
                cf = true;
            }
            if c.has_code {
                if cf {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"code\":")?;
                b.jstr(mem, text.slice_ref(c.code))?;
                cf = true;
            }
            if c.has_display {
                if cf {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"display\":")?;
                b.jstr(mem, text.slice_ref(c.display))?;
            }
            b.byte(mem, b'}')?;
        }
        b.byte(mem, b']')?;
        comma = true;
    }
    if cc.has_text {
        if comma {
            b.byte(mem, b',')?;
        }
        b.s(mem, b"\"text\":")?;
        b.jstr(mem, text.slice_ref(cc.text))?;
    }
    b.byte(mem, b'}')
}

fn emit_bp_avg_obs<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    id: &[u8],
    title: &[u8],
    avg: &WindowAvg,
    utc_offset_min: i16,
    interp: Option<BpCategory>,
    note_suffix: Option<&[u8]>,
    distinct_days: Option<u32>,
    emit_derived_tag: bool,
    emit_device_ref: bool,
) -> R<usize> {
    let my_idx = *entry_idx;
    let mut s_buf = [0u8; 25];
    let mut e_buf = [0u8; 25];
    fmt_local_ts(avg.first_min, utc_offset_min, &mut s_buf);
    fmt_local_ts(avg.last_min, utc_offset_min, &mut e_buf);

    b.s(mem, b",{\"fullUrl\":\"resource:")?;
    b.u(mem, my_idx as u64)?;
    b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"")?;
    b.s(mem, id)?;
    b.byte(mem, b'"')?;
    b.s(mem, if emit_derived_tag { AVERAGE_META } else { AVERAGE_PRIMARY_META })?;
    b.s(
        mem,
        b",\"extension\":[{\"url\":\"http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt\",\"valueInteger\":",
    )?;
    b.u(mem, avg.count as u64)?;
    b.s(mem, b"}]")?;
    b.s(mem, b",\"status\":\"final\"")?;
    b.s(mem, VITAL_SIGNS_CAT)?;
    b.s(
        mem,
        b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"96607-7\",\"display\":\"Blood pressure panel mean systolic and mean diastolic\"}],\"text\":",
    )?;
    b.jstr(mem, title)?;
    b.s(mem, b"},\"subject\":{\"reference\":\"resource:0\"},\"effectivePeriod\":{\"start\":\"")?;
    b.s(mem, &s_buf)?;
    b.s(mem, b"\",\"end\":\"")?;
    b.s(mem, &e_buf)?;
    b.s(mem, b"\"},\"issued\":\"")?;
    b.s(mem, &e_buf)?;
    b.s(mem, b"\",\"performer\":[{\"reference\":\"resource:0\"}]")?;

    if let Some(cat) = interp {
        b.s(mem, b",\"interpretation\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation\",\"code\":\"")?;
        b.s(mem, cat.interp_code())?;
        b.s(mem, b"\",\"display\":\"")?;
        b.s(mem, cat.interp_display())?;
        b.s(mem, b"\"}],\"text\":\"")?;
        b.s(mem, cat.display())?;
        b.s(mem, b"\"}]")?;
    }

    // Optional note summarizing count & span / range (derived readings mode only)
    if let Some(suffix) = note_suffix {
        b.s(mem, b",\"note\":[{\"text\":\"")?;
        b.u(mem, avg.count as u64)?;
        b.s(mem, suffix)?;
        if let Some(days) = distinct_days {
            b.u(mem, days as u64)?;
            b.s(mem, if days == 1 { b" day (range " } else { b" days (range " })?;
            b.u(mem, avg.min_sys as u64)?;
            b.byte(mem, b'-')?;
            b.u(mem, avg.max_sys as u64)?;
            b.byte(mem, b'/')?;
            b.u(mem, avg.min_dia as u64)?;
            b.byte(mem, b'-')?;
            b.u(mem, avg.max_dia as u64)?;
            b.s(mem, b" mmHg)")?;
        }
        b.s(mem, b"\"}]")?;
    }

    if emit_device_ref {
        b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?;
    }

    // Components: Systolic (8480-6 + 96608-5), Diastolic (8462-4 + 96609-3), optional Heart Rate (8867-4)
    b.s(
        mem,
        b",\"component\":[{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8480-6\",\"display\":\"Systolic blood pressure\"},{\"system\":\"http://loinc.org\",\"code\":\"96608-5\",\"display\":\"Systolic blood pressure mean\"}]},\"valueQuantity\":{\"value\":",
    )?;
    b.u(mem, avg.avg_sys as u64)?;
    b.s(
        mem,
        b",\"unit\":\"mmHg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm[Hg]\"}},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8462-4\",\"display\":\"Diastolic blood pressure\"},{\"system\":\"http://loinc.org\",\"code\":\"96609-3\",\"display\":\"Diastolic blood pressure mean\"}]},\"valueQuantity\":{\"value\":",
    )?;
    b.u(mem, avg.avg_dia as u64)?;
    b.s(
        mem,
        b",\"unit\":\"mmHg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm[Hg]\"}",
    )?;
    if avg.hr_count > 0 {
        b.s(
            mem,
            b"},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8867-4\",\"display\":\"Heart rate\"}]},\"valueQuantity\":{\"value\":",
        )?;
        b.u(mem, avg.avg_hr as u64)?;
        b.s(
            mem,
            b",\"unit\":\"/min\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"/min\"}",
        )?;
    }
    b.s(mem, b"}]}}")?;

    *entry_idx += 1;
    Ok(my_idx)
}

fn emit_bp_category_obs<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    overall_idx: usize,
    cat: BpCategory,
    first_min: u32,
    last_min: u32,
    utc_offset_min: i16,
) -> R<()> {
    let mut s_buf = [0u8; 25];
    let mut e_buf = [0u8; 25];
    fmt_local_ts(first_min, utc_offset_min, &mut s_buf);
    fmt_local_ts(last_min, utc_offset_min, &mut e_buf);

    b.s(mem, b",{\"fullUrl\":\"resource:")?;
    b.u(mem, *entry_idx as u64)?;
    b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"bp-category\"")?;
    b.s(mem, CATEGORY_META)?;
    b.s(mem, b",\"status\":\"final\"")?;
    b.s(mem, VITAL_SIGNS_CAT)?;
    b.s(
        mem,
        b",\"code\":{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/bp-smbp\",\"code\":\"acc-aha-2017-bp-category\",\"display\":\"ACC/AHA 2017 Blood Pressure Category\"}],\"text\":\"ACC/AHA 2017 Blood Pressure Category\"}",
    )?;
    b.s(mem, b",\"subject\":{\"reference\":\"resource:0\"},\"effectivePeriod\":{\"start\":\"")?;
    b.s(mem, &s_buf)?;
    b.s(mem, b"\",\"end\":\"")?;
    b.s(mem, &e_buf)?;
    b.s(mem, b"\"},\"performer\":[{\"reference\":\"resource:0\"}],\"valueCodeableConcept\":{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/bp-smbp\",\"code\":\"")?;
    b.s(mem, cat.code())?;
    b.s(mem, b"\",\"display\":\"")?;
    b.s(mem, cat.display())?;
    b.s(mem, b"\"}],\"text\":\"")?;
    b.s(mem, cat.display())?;
    b.s(mem, b"\"},\"interpretation\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation\",\"code\":\"")?;
    b.s(mem, cat.interp_code())?;
    b.s(mem, b"\",\"display\":\"")?;
    b.s(mem, cat.interp_display())?;
    b.s(mem, b"\"}]}],\"derivedFrom\":[{\"reference\":\"resource:")?;
    b.u(mem, overall_idx as u64)?;
    b.s(mem, b"\"}]}}")?;

    *entry_idx += 1;
    Ok(())
}

pub fn render_bundle<M: Mem>(mem: &mut M, rec: &Record) -> R<&'static [u8]> {
    let n = rec.readings.n;
    if n == 0 && rec.summary_only.is_none() {
        return Err(malformed("cannot render empty record"));
    }

    let init_cap = n.saturating_mul(1400).saturating_add(12288);
    let mut b = Buf::new(mem, init_cap)?;

    b.s(mem, b"{\"resourceType\":\"Bundle\"")?;
    b.s(mem, BUNDLE_META)?;
    if rec.has_identifier {
        b.s(mem, b",\"identifier\":")?;
        emit_identifier(mem, &mut b, &rec.text, rec.ident_system, rec.ident_value)?;
    }
    b.s(mem, b",\"type\":\"collection\"")?;
    if rec.has_timestamp {
        b.s(mem, b",\"timestamp\":")?;
        b.jstr(mem, rec.text.slice_ref(rec.timestamp))?;
    }
    b.s(mem, b",\"entry\":[")?;

    let mut entry_idx = 0usize;

    // 1. Patient (resource:0)
    b.s(mem, b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\"")?;
    b.s(mem, PATIENT_META)?;
    if rec.has_patient {
        if rec.has_pat_identifier {
            b.s(mem, b",\"identifier\":[")?;
            emit_identifier(mem, &mut b, &rec.text, rec.pat_ident_system, rec.pat_ident_value)?;
            b.byte(mem, b']')?;
        }
        if !rec.pat_family.is_empty() || rec.pat_ngiven > 0 {
            b.s(mem, b",\"name\":[{")?;
            let mut comma = false;
            if !rec.pat_family.is_empty() {
                b.s(mem, b"\"family\":")?;
                b.jstr(mem, rec.text.slice_ref(rec.pat_family))?;
                comma = true;
            }
            if rec.pat_ngiven > 0 {
                if comma {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"given\":[")?;
                for k in 0..rec.pat_ngiven {
                    if k > 0 {
                        b.byte(mem, b',')?;
                    }
                    b.jstr(mem, rec.text.slice_ref(at(&rec.pat_given, k)))?;
                }
                b.byte(mem, b']')?;
            }
            b.s(mem, b"}]")?;
        }
        if let Some(gs) = gender_str(rec.pat_gender) {
            b.s(mem, b",\"gender\":\"")?;
            b.s(mem, gs)?;
            b.byte(mem, b'"')?;
        }
        if rec.pat_birth_day != BIRTH_DATE_NONE {
            let mut db = [0u8; 10];
            fmt_birth_date(rec.pat_birth_day, &mut db);
            b.s(mem, b",\"birthDate\":\"")?;
            b.s(mem, &db)?;
            b.byte(mem, b'"')?;
        }
    }
    b.s(mem, b"}}")?;
    entry_idx += 1;

    // 2. Optional Device (resource:1)
    if rec.has_device {
        b.s(mem, b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Device\",\"id\":\"1\"")?;
        b.s(mem, DEVICE_META)?;
        if !rec.dev_udi.is_empty() {
            b.s(mem, b",\"udiCarrier\":[{\"carrierHRF\":")?;
            b.jstr(mem, rec.text.slice_ref(rec.dev_udi))?;
            b.s(mem, b"}]")?;
        }
        if !rec.dev_manufacturer.is_empty() {
            b.s(mem, b",\"manufacturer\":")?;
            b.jstr(mem, rec.text.slice_ref(rec.dev_manufacturer))?;
        }
        if !rec.dev_serial.is_empty() {
            b.s(mem, b",\"serialNumber\":")?;
            b.jstr(mem, rec.text.slice_ref(rec.dev_serial))?;
        }
        b.s(mem, b",\"deviceName\":[{\"name\":")?;
        b.jstr(mem, rec.text.slice_ref(rec.dev_name))?;
        b.s(mem, b",\"type\":\"user-friendly-name\"}]")?;
        if !rec.dev_model.is_empty() {
            b.s(mem, b",\"modelNumber\":")?;
            b.jstr(mem, rec.text.slice_ref(rec.dev_model))?;
        }
        b.s(
            mem,
            b",\"type\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"528391\",\"display\":\"MDC_DEV_SPEC_PROFILE_BP\"}],\"text\":\"Blood pressure monitor\"}}}",
        )?;
        entry_idx += 1;
    }

    // 3. Optional Target BP Goal
    if rec.has_target {
        b.s(mem, b",{\"fullUrl\":\"resource:")?;
        b.u(mem, entry_idx as u64)?;
        b.s(mem, b"\",\"resource\":{\"resourceType\":\"Goal\",\"id\":\"bp-target\"")?;
        b.s(mem, GOAL_META)?;
        b.s(
            mem,
            b",\"lifecycleStatus\":\"active\",\"description\":{\"text\":\"Target home blood pressure\"},\"subject\":{\"reference\":\"resource:0\"},\"target\":[{\"measure\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8480-6\",\"display\":\"Systolic blood pressure\"}]},\"detailQuantity\":{\"value\":",
        )?;
        b.u(mem, rec.target_sys as u64)?;
        b.s(
            mem,
            b",\"comparator\":\"<\",\"unit\":\"mmHg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm[Hg]\"}},{\"measure\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8462-4\",\"display\":\"Diastolic blood pressure\"}]},\"detailQuantity\":{\"value\":",
        )?;
        b.u(mem, rec.target_dia as u64)?;
        b.s(
            mem,
            b",\"comparator\":\"<\",\"unit\":\"mmHg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm[Hg]\"}}]}}",
        )?;
        entry_idx += 1;
    }

    // 4. Summary Observations (primary wire summary in summary-only mode; derived summaries in readings mode)
    if let Some(es) = rec.summary_only {
        let win = WindowAvg {
            count: es.num_measurements as u32,
            first_min: es.start_min,
            last_min: es.end_min,
            avg_sys: es.avg_sys as u32,
            avg_dia: es.avg_dia as u32,
            hr_count: if es.avg_hr != 0 { 1 } else { 0 },
            avg_hr: es.avg_hr as u32,
            min_sys: 0,
            max_sys: 0,
            min_dia: 0,
            max_dia: 0,
        };
        let cat = classify_acc_aha_2017(win.avg_sys, win.avg_dia);
        let overall_idx = emit_bp_avg_obs(
            mem,
            &mut b,
            &mut entry_idx,
            b"bp-average-overall",
            b"Overall Average Blood Pressure",
            &win,
            rec.utc_offset_min,
            Some(cat),
            None,
            None,
            false,
            rec.has_device,
        )?;
        emit_bp_category_obs(
            mem,
            &mut b,
            &mut entry_idx,
            overall_idx,
            cat,
            win.first_min,
            win.last_min,
            rec.utc_offset_min,
        )?;
    } else {
        let summary = compute_summary(rec);
        let overall_idx = emit_bp_avg_obs(
            mem,
            &mut b,
            &mut entry_idx,
            b"bp-average-overall",
            b"Overall Average Blood Pressure",
            &summary.overall,
            rec.utc_offset_min,
            Some(summary.category),
            Some(if summary.overall.count == 1 {
                b" reading across "
            } else {
                b" readings across "
            }),
            Some(summary.distinct_days),
            true,
            false,
        )?;

        if summary.has_7d {
            emit_bp_avg_obs(
                mem,
                &mut b,
                &mut entry_idx,
                b"bp-average-7d",
                b"7-Day Recent Average Blood Pressure",
                &summary.recent_7d,
                rec.utc_offset_min,
                None,
                Some(if summary.recent_7d.count == 1 {
                    b" reading in recent 7-day window"
                } else {
                    b" readings in recent 7-day window"
                }),
                None,
                true,
                false,
            )?;
        }

        if summary.has_am {
            emit_bp_avg_obs(
                mem,
                &mut b,
                &mut entry_idx,
                b"bp-average-am",
                b"Morning (AM 04:00-11:59) Average Blood Pressure",
                &summary.am,
                rec.utc_offset_min,
                None,
                Some(if summary.am.count == 1 {
                    b" morning (04:00-11:59) reading"
                } else {
                    b" morning (04:00-11:59) readings"
                }),
                None,
                true,
                false,
            )?;
        }

        if summary.has_pm {
            emit_bp_avg_obs(
                mem,
                &mut b,
                &mut entry_idx,
                b"bp-average-pm",
                b"Afternoon/Evening (PM 12:00-23:59) Average Blood Pressure",
                &summary.pm,
                rec.utc_offset_min,
                None,
                Some(if summary.pm.count == 1 {
                    b" afternoon/evening (12:00-23:59) reading"
                } else {
                    b" afternoon/evening (12:00-23:59) readings"
                }),
                None,
                true,
                false,
            )?;
        }

        emit_bp_category_obs(
            mem,
            &mut b,
            &mut entry_idx,
            overall_idx,
            summary.category,
            summary.overall.first_min,
            summary.overall.last_min,
            rec.utc_offset_min,
        )?;
    }

    // 5. Individual Blood Pressure Observations (id: "bp-0", "bp-1", ...)
    let mut ts_buf = [0u8; 25];
    for i in 0..n {
        let rd = rec.readings.get(i);
        fmt_local_ts(rd.time_min, rec.utc_offset_min, &mut ts_buf);

        b.s(mem, b",{\"fullUrl\":\"resource:")?;
        b.u(mem, entry_idx as u64)?;
        b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"bp-")?;
        b.u(mem, i as u64)?;
        b.byte(mem, b'"')?;
        b.s(mem, READING_META)?;
        b.s(mem, b",\"status\":\"final\"")?;
        b.s(mem, VITAL_SIGNS_CAT)?;
        b.s(
            mem,
            b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"85354-9\",\"display\":\"Blood pressure panel with all children optional\"}]},\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"",
        )?;
        b.s(mem, &ts_buf)?;
        b.s(mem, b"\",\"issued\":\"")?;
        b.s(mem, &ts_buf)?;
        b.s(mem, b"\",\"performer\":[{\"reference\":\"resource:0\"}]")?;

        if !rd.note.is_empty() {
            b.s(mem, b",\"note\":[{\"text\":")?;
            b.jstr(mem, rec.text.slice_ref(rd.note))?;
            b.s(mem, b"}]")?;
        }

        if rd.arm == ARM_LEFT {
            b.s(
                mem,
                b",\"bodySite\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"368208006\",\"display\":\"Left upper arm structure\"}]}",
            )?;
        } else if rd.arm == ARM_RIGHT {
            b.s(
                mem,
                b",\"bodySite\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"368209003\",\"display\":\"Right upper arm structure\"}]}",
            )?;
        } else if rd.arm == ARM_CUSTOM {
            b.s(mem, b",\"bodySite\":")?;
            emit_custom_cc(mem, &mut b, &rec.text, &rec.codings, rd.arm_cc)?;
        }

        if rec.has_device {
            b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?;
        }

        // Required Systolic + Diastolic components
        b.s(
            mem,
            b",\"component\":[{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8480-6\",\"display\":\"Systolic blood pressure\"}]},\"valueQuantity\":{\"value\":",
        )?;
        b.u(mem, rd.systolic as u64)?;
        b.s(
            mem,
            b",\"unit\":\"mmHg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm[Hg]\"}},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8462-4\",\"display\":\"Diastolic blood pressure\"}]},\"valueQuantity\":{\"value\":",
        )?;
        b.u(mem, rd.diastolic as u64)?;
        b.s(
            mem,
            b",\"unit\":\"mmHg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mm[Hg]\"}",
        )?;

        if rd.heart_rate != 0 {
            b.s(
                mem,
                b"},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8867-4\",\"display\":\"Heart rate\"}]},\"valueQuantity\":{\"value\":",
            )?;
            b.u(mem, rd.heart_rate as u64)?;
            b.s(
                mem,
                b",\"unit\":\"/min\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"/min\"}",
            )?;
        }

        if rd.posture == POSTURE_CUSTOM {
            b.s(
                mem,
                b"},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8361-8\",\"display\":\"Bdy position with respect to gravity\"}]},\"valueCodeableConcept\":",
            )?;
            emit_custom_cc(mem, &mut b, &rec.text, &rec.codings, rd.posture_cc)?;
        } else if rd.posture != POSTURE_NONE {
            let (pcode, pdisp): (&[u8], &[u8]) = match rd.posture {
                POSTURE_SITTING => (b"33586001", b"Sitting position"),
                POSTURE_STANDING => (b"10904000", b"Orthostatic body position"),
                _ => (b"40199007", b"Supine body position"),
            };
            b.s(
                mem,
                b"},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8361-8\",\"display\":\"Bdy position with respect to gravity\"}]},\"valueCodeableConcept\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"",
            )?;
            b.s(mem, pcode)?;
            b.s(mem, b"\",\"display\":\"")?;
            b.s(mem, pdisp)?;
            b.s(mem, b"\"}]}")?;
        }

        if rd.cuff_size == CUFF_CUSTOM {
            b.s(
                mem,
                b"},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8358-4\",\"display\":\"Blood pressure device Cuff size\"}]},\"valueCodeableConcept\":",
            )?;
            emit_custom_cc(mem, &mut b, &rec.text, &rec.codings, rd.cuff_cc)?;
        } else if rd.cuff_size != CUFF_NONE {
            let (ccode, cdisp): (&[u8], &[u8]) = match rd.cuff_size {
                CUFF_PEDIATRIC => (b"cuff-pediatric", b"Pediatric"),
                CUFF_SMALL => (b"cuff-small", b"Small adult"),
                CUFF_STANDARD => (b"cuff-standard", b"Standard adult"),
                CUFF_LARGE => (b"cuff-large", b"Large adult"),
                _ => (b"cuff-xl", b"Extra-large adult"),
            };
            b.s(
                mem,
                b"},{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8358-4\",\"display\":\"Blood pressure device Cuff size\"}]},\"valueCodeableConcept\":{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/bp-smbp\",\"code\":\"",
            )?;
            b.s(mem, ccode)?;
            b.s(mem, b"\",\"display\":\"")?;
            b.s(mem, cdisp)?;
            b.s(mem, b"\"}]}")?;
        }

        if rd.irregular_pulse != 0 {
            b.s(
                mem,
                b"},{\"code\":{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/bp-smbp\",\"code\":\"irregular-pulse\",\"display\":\"Irregular pulse detected\"}]},\"valueBoolean\":true",
            )?;
        }

        b.s(mem, b"}]}}")?;
        entry_idx += 1;
    }

    b.s(mem, b"]}")?;

    let bundle_bytes = b.into_slice();
    let wrap_cap = bundle_bytes.len().saturating_add(if rec.shlink.present { 1024 } else { 32 });
    let mut out = Buf::new(mem, wrap_cap)?;
    emit_card_contents_with_shl(
        mem,
        &mut out,
        Some(bundle_bytes),
        &rec.text,
        if rec.shlink.present { Some(&rec.shlink) } else { None },
    )?;
    Ok(out.into_slice())
}
