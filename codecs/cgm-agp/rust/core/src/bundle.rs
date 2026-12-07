//! Canonical minified FHIR R4 Bundle renderer conforming to HL7 FHIR CGM IG 1.0.0
//! (`hl7.fhir.uv.cgm#1.0.0`) and SHC2 closed derivative profiles.
//! Zero floats, zero panics, fixed key order.

use crate::model::*;
use crate::stats::{compute_summary, Summary};
use crate::util::*;

const PROFILE_PREFIX: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/";
const OBS_LAB_CAT: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"laboratory\",\"display\":\"Laboratory\"}]}]";
const CGM_DERIVED_TAG: &[u8] = b",\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Computed deterministically by WASM codec from raw CGM readings\"}]";

fn write_identifier<M: Mem>(mem: &mut M, b: &mut Buf, sys: &[u8], val: &[u8]) -> R<()> {
    b.byte(mem, b'{')?;
    if !sys.is_empty() {
        b.s(mem, b"\"system\":")?;
        b.jstr(mem, sys)?;
        b.byte(mem, b',')?;
    }
    b.s(mem, b"\"value\":")?;
    b.jstr(mem, val)?;
    b.byte(mem, b'}')
}

fn emit_summary_header<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    id: &[u8],
    profile_id: &[u8],
    start_ts: &[u8],
    end_ts: &[u8],
    loinc_code: &[u8],
    loinc_display: &[u8],
    emit_derived_tag: bool,
) -> R<()> {
    if *entry_idx > 0 {
        b.byte(mem, b',')?;
    }
    b.s(mem, b"{\"fullUrl\":\"resource:")?;
    b.u(mem, *entry_idx as u64)?;
    b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"")?;
    b.s(mem, id)?;
    b.s(mem, b"\",\"meta\":{\"profile\":[\"")?;
    b.s(mem, PROFILE_PREFIX)?;
    b.s(mem, profile_id)?;
    b.s(mem, b"\"]")?;
    if emit_derived_tag {
        b.s(mem, CGM_DERIVED_TAG)?;
    }
    b.s(mem, b"},\"status\":\"final\"")?;
    b.s(mem, OBS_LAB_CAT)?;
    b.s(mem, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"")?;
    b.s(mem, loinc_code)?;
    b.s(mem, b"\",\"display\":\"")?;
    b.s(mem, loinc_display)?;
    b.s(mem, b"\"}]},\"subject\":{\"reference\":\"resource:0\"},\"effectivePeriod\":{\"start\":\"")?;
    b.s(mem, start_ts)?;
    b.s(mem, b"\",\"end\":\"")?;
    b.s(mem, end_ts)?;
    b.s(mem, b"\"}")?;
    *entry_idx += 1;
    Ok(())
}

fn emit_pct_component<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    first: bool,
    loinc_code: &[u8],
    loinc_display: &[u8],
    val_tenths: u64,
) -> R<()> {
    if !first {
        b.byte(mem, b',')?;
    }
    b.s(mem, b"{\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"")?;
    b.s(mem, loinc_code)?;
    b.s(mem, b"\",\"display\":\"")?;
    b.s(mem, loinc_display)?;
    b.s(mem, b"\"}]},\"valueQuantity\":{\"value\":")?;
    write_tenths(b, mem, val_tenths)?;
    b.s(mem, b",\"unit\":\"%\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"%\"}}")
}

pub fn render_bundle<M: Mem>(mem: &mut M, rec: &Record) -> R<&'static [u8]> {
    let n = rec.values.n;
    let (summary, start_tick, end_tick, emit_derived_tag) = if let Some(es) = rec.summary_only {
        (
            Summary {
                mean_tenths: es.mean_tenths as u64,
                very_low_tenths: es.very_low_tenths as u64,
                low_tenths: es.low_tenths as u64,
                target_tenths: es.target_tenths as u64,
                high_tenths: es.high_tenths as u64,
                very_high_tenths: es.very_high_tenths as u64,
                gmi_tenths: es.gmi_tenths as u64,
                cv_tenths: es.cv_tenths as u64,
                days_of_wear: es.days_of_wear as u32,
                active_tenths: es.active_tenths as u64,
            },
            es.start_tick,
            es.end_tick,
            false,
        )
    } else {
        if n == 0 {
            return Err(malformed("cannot render empty record"));
        }
        (
            compute_summary(rec),
            rec.times.get(0),
            rec.times.get(n - 1),
            true,
        )
    };

    let mut start_buf = [0u8; 25];
    let start_len = fmt_local_ts(
        start_tick,
        rec.second_prec,
        rec.utc_offset_min,
        &mut start_buf,
    );
    let start_ts = start_buf.get(..start_len).unwrap_or(&[]);

    let mut end_buf = [0u8; 25];
    let end_len = fmt_local_ts(
        end_tick,
        rec.second_prec,
        rec.utc_offset_min,
        &mut end_buf,
    );
    let end_ts = end_buf.get(..end_len).unwrap_or(&[]);

    // Pre-size output buffer generously (~600 bytes per reading + 12 KB header/summary/shlink).
    let init_cap = n.saturating_mul(600).saturating_add(12_288);
    let mut b = Buf::new(mem, init_cap)?;
    // Canonical Full FHIR Lockdown card contents envelope: always `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`.
    b.s(mem, b"{\"bundle\":")?;
    b.s(
        mem,
        b"{\"resourceType\":\"Bundle\",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle\"]}",
    )?;
    if !rec.bundle_id_val.is_empty() {
        b.s(mem, b",\"identifier\":")?;
        write_identifier(mem, &mut b, rec.bundle_id_sys, rec.bundle_id_val)?;
    }
    b.s(mem, b",\"type\":\"collection\"")?;
    if !rec.bundle_timestamp.is_empty() {
        b.s(mem, b",\"timestamp\":")?;
        b.jstr(mem, rec.bundle_timestamp)?;
    }
    b.s(mem, b",\"entry\":[")?;

    let mut entry_idx = 0usize;

    // 1. Patient (id: "0", fullUrl: "resource:0")
    b.s(
        mem,
        b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-patient\"]}",
    )?;
    if rec.has_patient {
        if !rec.pat_id_val.is_empty() {
            b.s(mem, b",\"identifier\":[")?;
            write_identifier(mem, &mut b, rec.pat_id_sys, rec.pat_id_val)?;
            b.byte(mem, b']')?;
        }
        if !rec.pat_family.is_empty() || rec.pat_ngiven > 0 {
            b.s(mem, b",\"name\":[{")?;
            let mut has_f = false;
            if !rec.pat_family.is_empty() {
                b.s(mem, b"\"family\":")?;
                b.jstr(mem, rec.pat_family)?;
                has_f = true;
            }
            if rec.pat_ngiven > 0 {
                if has_f {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"given\":[")?;
                for k in 0..rec.pat_ngiven {
                    if k > 0 {
                        b.byte(mem, b',')?;
                    }
                    b.jstr(mem, at(&rec.pat_given, k))?;
                }
                b.byte(mem, b']')?;
            }
            b.s(mem, b"}]")?;
        }
        if rec.pat_gender != GENDER_NONE {
            let gstr: &[u8] = match rec.pat_gender {
                GENDER_MALE => b"male",
                GENDER_FEMALE => b"female",
                GENDER_OTHER => b"other",
                _ => b"unknown",
            };
            b.s(mem, b",\"gender\":\"")?;
            b.s(mem, gstr)?;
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

    // 2. Optional Device (id: "1", fullUrl: "resource:1")
    if rec.has_device {
        b.s(
            mem,
            b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Device\",\"id\":\"1\",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-device\"]},\"identifier\":[",
        )?;
        write_identifier(mem, &mut b, rec.dev_id_sys, rec.dev_id_val)?;
        b.byte(mem, b']')?;
        if !rec.dev_udi_di.is_empty() || !rec.dev_udi_hrf.is_empty() {
            b.s(mem, b",\"udiCarrier\":[{")?;
            let mut has_u = false;
            if !rec.dev_udi_di.is_empty() {
                b.s(mem, b"\"deviceIdentifier\":")?;
                b.jstr(mem, rec.dev_udi_di)?;
                has_u = true;
            }
            if !rec.dev_udi_hrf.is_empty() {
                if has_u {
                    b.byte(mem, b',')?;
                }
                b.s(mem, b"\"carrierHRF\":")?;
                b.jstr(mem, rec.dev_udi_hrf)?;
            }
            b.s(mem, b"}]")?;
        }
        if !rec.dev_manufacturer.is_empty() {
            b.s(mem, b",\"manufacturer\":")?;
            b.jstr(mem, rec.dev_manufacturer)?;
        }
        if !rec.dev_serial.is_empty() {
            b.s(mem, b",\"serialNumber\":")?;
            b.jstr(mem, rec.dev_serial)?;
        }
        b.s(mem, b",\"deviceName\":[{\"name\":")?;
        b.jstr(mem, rec.dev_name)?;
        b.s(mem, b",\"type\":\"user-friendly-name\"}]")?;
        if !rec.dev_model.is_empty() {
            b.s(mem, b",\"modelNumber\":")?;
            b.jstr(mem, rec.dev_model)?;
        }
        b.s(mem, b"}}")?;
        entry_idx += 1;
    }

    // 3. CGM Summary Panel Observation (id: "cgm-summary", LOINC 107931-8)
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"cgm-summary",
        b"shc2-cgm-agp-summary",
        start_ts,
        end_ts,
        b"107931-8",
        b"Continuous glucose monitoring summary panel - Reporting Period",
        emit_derived_tag,
    )?;
    let member_base = entry_idx;
    b.s(mem, b",\"hasMember\":[")?;
    for k in 0..6usize {
        if k > 0 {
            b.byte(mem, b',')?;
        }
        b.s(mem, b"{\"reference\":\"resource:")?;
        b.u(mem, (member_base + k) as u64)?;
        b.s(mem, b"\"}")?;
    }
    b.s(mem, b"]}}")?;

    // 4. Mean Glucose (id: "mean-glucose-mass-per-volume", LOINC 97507-8)
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"mean-glucose-mass-per-volume",
        b"shc2-cgm-agp-mean-glucose",
        start_ts,
        end_ts,
        b"97507-8",
        b"Average glucose [Mass/volume] in Interstitial fluid during Reporting Period",
        emit_derived_tag,
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    write_tenths(&mut b, mem, summary.mean_tenths)?;
    b.s(mem, b",\"unit\":\"mg/dl\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mg/dL\"}}}")?;

    // 5. Times in Ranges (id: "times-in-ranges", LOINC 106793-3)
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"times-in-ranges",
        b"shc2-cgm-agp-times-in-ranges",
        start_ts,
        end_ts,
        b"106793-3",
        b"Continuous glucose monitoring time in ranges panel",
        emit_derived_tag,
    )?;
    b.s(mem, b",\"component\":[")?;
    emit_pct_component(
        mem,
        &mut b,
        true,
        b"104642-4",
        b"Time below range, very low in Reporting Period Interstitial fluid by calculation",
        summary.very_low_tenths,
    )?;
    emit_pct_component(
        mem,
        &mut b,
        false,
        b"104641-6",
        b"Time below range, low in Reporting Period Interstitial fluid by calculation",
        summary.low_tenths,
    )?;
    emit_pct_component(
        mem,
        &mut b,
        false,
        b"97510-2",
        b"Glucose measurements in range out of Total glucose measurements during reporting period",
        summary.target_tenths,
    )?;
    emit_pct_component(
        mem,
        &mut b,
        false,
        b"104640-8",
        b"Time above range, high in Reporting Period Interstitial fluid by calculation",
        summary.high_tenths,
    )?;
    emit_pct_component(
        mem,
        &mut b,
        false,
        b"104639-0",
        b"Time above range, very high in Reporting Period Interstitial fluid by calculation",
        summary.very_high_tenths,
    )?;
    b.s(mem, b"]}}")?;

    // 6. GMI (id: "gmi", LOINC 97506-0)
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"gmi",
        b"shc2-cgm-agp-gmi",
        start_ts,
        end_ts,
        b"97506-0",
        b"Glucose management indicator",
        emit_derived_tag,
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    write_tenths(&mut b, mem, summary.gmi_tenths)?;
    b.s(mem, b",\"unit\":\"%\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"%\"}}}")?;

    // 7. CV (id: "cv", LOINC 104638-2)
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"cv",
        b"shc2-cgm-agp-cv",
        start_ts,
        end_ts,
        b"104638-2",
        b"Glucose standard deviation/Glucose mean in Reporting Period Interstitial fluid by calculation",
        emit_derived_tag,
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    write_tenths(&mut b, mem, summary.cv_tenths)?;
    b.s(mem, b",\"unit\":\"%\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"%\"}}}")?;

    // 8. Days of Wear (id: "days-of-wear", LOINC 104636-6)
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"days-of-wear",
        b"shc2-cgm-agp-days-of-wear",
        start_ts,
        end_ts,
        b"104636-6",
        b"Days continuous glucose monitor device worn [#] Reporting Period Estimated",
        emit_derived_tag,
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    b.u(mem, summary.days_of_wear as u64)?;
    b.s(mem, b",\"unit\":\"days\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"d\"}}}")?;

    // 9. Sensor Active Percentage (id: "sensor-active-percentage", LOINC 104637-4)
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"sensor-active-percentage",
        b"shc2-cgm-agp-sensor-active-percentage",
        start_ts,
        end_ts,
        b"104637-4",
        b"Percentage of time continuous glucose monitor device worn Reporting Period Calculated",
        emit_derived_tag,
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    write_tenths(&mut b, mem, summary.active_tenths)?;
    b.s(mem, b",\"unit\":\"%\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"%\"}}}")?;

    // 10. Individual Glucose Observations (id: "g-0", "g-1", ..., LOINC 99504-3)
    let mut ts_buf = [0u8; 25];
    for i in 0..n {
        let ts_len = fmt_local_ts(
            rec.times.get(i),
            rec.second_prec,
            rec.utc_offset_min,
            &mut ts_buf,
        );
        b.s(mem, b",{\"fullUrl\":\"resource:")?;
        b.u(mem, entry_idx as u64)?;
        b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"g-")?;
        b.u(mem, i as u64)?;
        b.s(
            mem,
            b"\",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading\"]},\"status\":\"final\"",
        )?;
        b.s(mem, OBS_LAB_CAT)?;
        b.s(
            mem,
            b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"99504-3\",\"display\":\"Glucose [Mass/volume] in Interstitial fluid\"}]},\"subject\":{\"reference\":\"resource:0\"}",
        )?;
        if rec.has_device {
            b.s(mem, b",\"device\":{\"reference\":\"resource:1\"}")?;
        }
        b.s(mem, b",\"effectiveDateTime\":\"")?;
        b.s(mem, ts_buf.get(..ts_len).unwrap_or(&[]))?;
        b.s(mem, b"\",\"valueQuantity\":{\"value\":")?;
        b.u(mem, rec.values.get(i) as u64)?;
        b.s(mem, b",\"unit\":\"mg/dl\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mg/dL\"}}}")?;
        entry_idx += 1;
    }

    b.s(mem, b"]}")?;
    if let Some(ref shl) = rec.shlink {
        b.s(mem, b",\"shlink\":")?;
        emit_shlink(mem, &mut b, shl)?;
    }
    b.byte(mem, b'}')?;
    Ok(b.into_slice())
}

fn emit_shlink<M: Mem>(mem: &mut M, b: &mut Buf, shl: &ShLink) -> R<()> {
    b.s(mem, b"{\"url\":")?;
    b.jstr(mem, shl.url)?;
    b.s(mem, b",\"key\":")?;
    b.jstr(mem, shl.key)?;
    if let Some(exp) = shl.exp {
        b.s(mem, b",\"exp\":")?;
        b.u(mem, exp)?;
    }
    if let Some(fl) = shl.flag {
        b.s(mem, b",\"flag\":")?;
        b.jstr(mem, fl)?;
    }
    if let Some(lbl) = shl.label {
        b.s(mem, b",\"label\":")?;
        b.jstr(mem, lbl)?;
    }
    b.byte(mem, b'}')
}
