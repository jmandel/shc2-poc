//! Canonical minified FHIR R4 Bundle renderer following the HL7 FHIR CGM IG.
//! Zero floats, zero panics, fixed key order.

use crate::model::*;
use crate::stats::compute_summary;
use crate::util::*;

const OBS_LAB_CAT: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"laboratory\",\"display\":\"Laboratory\"}]}]";
const CGM_SYS: &[u8] = b"http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary";
const CGM_DERIVED_META: &[u8] = b",\"meta\":{\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Computed deterministically by WASM codec from raw CGM readings\"}]}";

fn emit_summary_header<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    entry_idx: &mut usize,
    id: &[u8],
    start_ts: &[u8],
    end_ts: &[u8],
    code_json: &[u8],
) -> R<()> {
    if *entry_idx > 0 {
        b.byte(mem, b',')?;
    }
    b.s(mem, b"{\"fullUrl\":\"resource:")?;
    b.u(mem, *entry_idx as u64)?;
    b.s(mem, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"")?;
    b.s(mem, id)?;
    b.byte(mem, b'"')?;
    b.s(mem, CGM_DERIVED_META)?;
    b.s(mem, b",\"status\":\"final\"")?;
    b.s(mem, OBS_LAB_CAT)?;
    b.s(mem, b",\"code\":{\"coding\":[")?;
    b.s(mem, code_json)?;
    b.s(mem, b"]},\"subject\":{\"reference\":\"Patient/0\"},\"effectivePeriod\":{\"start\":\"")?;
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
    code: &[u8],
    display: &[u8],
    extra_loinc: Option<(&[u8], &[u8])>,
    val_tenths: u64,
) -> R<()> {
    if !first {
        b.byte(mem, b',')?;
    }
    b.s(mem, b"{\"code\":{\"coding\":[{\"system\":\"")?;
    b.s(mem, CGM_SYS)?;
    b.s(mem, b"\",\"code\":\"")?;
    b.s(mem, code)?;
    b.s(mem, b"\",\"display\":\"")?;
    b.s(mem, display)?;
    b.s(mem, b"\"}")?;
    if let Some((lc, ld)) = extra_loinc {
        b.s(mem, b",{\"system\":\"http://loinc.org\",\"code\":\"")?;
        b.s(mem, lc)?;
        b.s(mem, b"\",\"display\":\"")?;
        b.s(mem, ld)?;
        b.s(mem, b"\"}")?;
    }
    b.s(mem, b"]},\"valueQuantity\":{\"value\":")?;
    b.tenths(mem, val_tenths)?;
    b.s(mem, b",\"unit\":\"%\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"%\"}}")
}

pub fn render_bundle<M: Mem>(mem: &mut M, rec: &Record) -> R<&'static [u8]> {
    let n = rec.values.n;
    if n == 0 {
        return Err(malformed("cannot render empty record"));
    }

    let summary = compute_summary(rec);

    let mut start_buf = [0u8; 25];
    let start_len = fmt_local_ts(
        rec.times.get(0),
        rec.second_prec,
        rec.utc_offset_min,
        &mut start_buf,
    );
    let start_ts = start_buf.get(..start_len).unwrap_or(&[]);

    let mut end_buf = [0u8; 25];
    let end_len = fmt_local_ts(
        rec.times.get(n - 1),
        rec.second_prec,
        rec.utc_offset_min,
        &mut end_buf,
    );
    let end_ts = end_buf.get(..end_len).unwrap_or(&[]);

    // Pre-size output buffer generously (~450 bytes per reading + 8 KB header/summary/shlink).
    let init_cap = n.saturating_mul(480).saturating_add(8192);
    let mut b = Buf::new(mem, init_cap)?;
    if rec.shlink.is_some() {
        b.s(mem, b"{\"bundle\":")?;
    }
    b.s(mem, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[")?;

    let mut entry_idx = 0usize;

    // 1. Patient (id: "0", fullUrl: "resource:0")
    b.s(mem, b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\"")?;
    if rec.has_patient {
        if !rec.pat_family.is_empty() || rec.pat_ngiven > 0 {
            b.s(mem, b",\"name\":[{")?;
            let mut has_f = false;
            if !rec.pat_family.is_empty() {
                b.s(mem, b"\"family\":")?;
                b.json_str(mem, rec.pat_family)?;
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
                    b.json_str(mem, at(&rec.pat_given, k))?;
                }
                b.byte(mem, b']')?;
            }
            b.s(mem, b"}]")?;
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
        b.s(mem, b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Device\",\"id\":\"1\",\"deviceName\":[{\"name\":")?;
        b.json_str(mem, rec.dev_name)?;
        b.s(mem, b",\"type\":\"user-friendly-name\"}]")?;
        if !rec.dev_serial.is_empty() {
            b.s(mem, b",\"serialNumber\":")?;
            b.json_str(mem, rec.dev_serial)?;
        }
        b.s(mem, b"}}")?;
        entry_idx += 1;
    }

    // 3. CGM Summary Panel Observation (id: "cgm-summary")
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"cgm-summary",
        start_ts,
        end_ts,
        b"{\"system\":\"http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary\",\"code\":\"cgm-summary\",\"display\":\"CGM Summary Report\"}",
    )?;
    b.s(
        mem,
        b",\"hasMember\":[{\"reference\":\"Observation/mean-glucose-mass-per-volume\"},{\"reference\":\"Observation/times-in-ranges\"},{\"reference\":\"Observation/gmi\"},{\"reference\":\"Observation/cv\"},{\"reference\":\"Observation/days-of-wear\"},{\"reference\":\"Observation/sensor-active-percentage\"}]}}",
    )?;

    // 4. Mean Glucose (id: "mean-glucose-mass-per-volume")
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"mean-glucose-mass-per-volume",
        start_ts,
        end_ts,
        b"{\"system\":\"http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary\",\"code\":\"mean-glucose-mass-per-volume\",\"display\":\"Mean Glucose (Mass Per Volume)\"},{\"system\":\"http://loinc.org\",\"code\":\"97507-8\",\"display\":\"Average glucose [Mass/volume] in Interstitial fluid during Reporting Period\"}",
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    b.tenths(mem, summary.mean_tenths)?;
    b.s(mem, b",\"unit\":\"mg/dL\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mg/dL\"}}}")?;

    // 5. Times in Ranges (id: "times-in-ranges")
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"times-in-ranges",
        start_ts,
        end_ts,
        b"{\"system\":\"http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary\",\"code\":\"times-in-ranges\",\"display\":\"Times in Glucose Ranges\"}",
    )?;
    b.s(mem, b",\"component\":[")?;
    emit_pct_component(
        mem,
        &mut b,
        true,
        b"time-in-very-low",
        b"Time in Very Low Range (%)",
        None,
        summary.very_low_tenths,
    )?;
    emit_pct_component(
        mem,
        &mut b,
        false,
        b"time-in-low",
        b"Time in Low Range (%)",
        None,
        summary.low_tenths,
    )?;
    emit_pct_component(
        mem,
        &mut b,
        false,
        b"time-in-target",
        b"Time in Target Range (%)",
        Some((
            b"97510-2",
            b"Glucose measurements in range out of Total glucose measurements during reporting period",
        )),
        summary.target_tenths,
    )?;
    emit_pct_component(
        mem,
        &mut b,
        false,
        b"time-in-high",
        b"Time in High Range (%)",
        None,
        summary.high_tenths,
    )?;
    emit_pct_component(
        mem,
        &mut b,
        false,
        b"time-in-very-high",
        b"Time in Very High Range (%)",
        None,
        summary.very_high_tenths,
    )?;
    b.s(mem, b"]}}")?;

    // 6. GMI (id: "gmi")
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"gmi",
        start_ts,
        end_ts,
        b"{\"system\":\"http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary\",\"code\":\"gmi\",\"display\":\"Glucose Management Indicator (GMI)\"},{\"system\":\"http://loinc.org\",\"code\":\"97506-0\",\"display\":\"Glucose management indicator\"}",
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    b.tenths(mem, summary.gmi_tenths)?;
    b.s(mem, b",\"unit\":\"%\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"%\"}}}")?;

    // 7. CV (id: "cv")
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"cv",
        start_ts,
        end_ts,
        b"{\"system\":\"http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary\",\"code\":\"cv\",\"display\":\"Coefficient of Variation (CV)\"},{\"system\":\"http://loinc.org\",\"code\":\"104638-2\",\"display\":\"Glucose [Coefficient of variation] in Interstitial fluid\"}",
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    b.tenths(mem, summary.cv_tenths)?;
    b.s(mem, b",\"unit\":\"%\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"%\"}}}")?;

    // 8. Days of Wear (id: "days-of-wear")
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"days-of-wear",
        start_ts,
        end_ts,
        b"{\"system\":\"http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary\",\"code\":\"days-of-wear\",\"display\":\"Days of Wear\"}",
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    b.u(mem, summary.days_of_wear as u64)?;
    b.s(mem, b",\"unit\":\"d\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"d\"}}}")?;

    // 9. Sensor Active Percentage (id: "sensor-active-percentage")
    emit_summary_header(
        mem,
        &mut b,
        &mut entry_idx,
        b"sensor-active-percentage",
        start_ts,
        end_ts,
        b"{\"system\":\"http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary\",\"code\":\"sensor-active-percentage\",\"display\":\"Sensor Active Percentage\"}",
    )?;
    b.s(mem, b",\"valueQuantity\":{\"value\":")?;
    b.tenths(mem, summary.active_tenths)?;
    b.s(mem, b",\"unit\":\"%\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"%\"}}}")?;

    // 10. Individual Glucose Observations (id: "g-0", "g-1", ...)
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
        b.s(mem, b"\",\"status\":\"final\"")?;
        b.s(mem, OBS_LAB_CAT)?;
        b.s(
            mem,
            b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"99504-3\",\"display\":\"Glucose [Mass/volume] in Interstitial fluid\"}]},\"subject\":{\"reference\":\"Patient/0\"}",
        )?;
        if rec.has_device {
            b.s(mem, b",\"device\":{\"reference\":\"Device/1\"}")?;
        }
        b.s(mem, b",\"effectiveDateTime\":\"")?;
        b.s(mem, ts_buf.get(..ts_len).unwrap_or(&[]))?;
        b.s(mem, b"\",\"valueQuantity\":{\"value\":")?;
        b.u(mem, rec.values.get(i) as u64)?;
        b.s(mem, b",\"unit\":\"mg/dL\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mg/dL\"}}}")?;
        entry_idx += 1;
    }

    b.s(mem, b"]}")?;
    if let Some(ref shl) = rec.shlink {
        b.s(mem, b",\"shlink\":")?;
        emit_shlink(mem, &mut b, shl)?;
        b.byte(mem, b'}')?;
    }
    Ok(b.into_slice())
}

fn emit_shlink<M: Mem>(mem: &mut M, b: &mut Buf, shl: &ShLink) -> R<()> {
    b.s(mem, b"{\"url\":")?;
    b.json_str(mem, shl.url)?;
    b.s(mem, b",\"key\":")?;
    b.json_str(mem, shl.key)?;
    if let Some(exp) = shl.exp {
        b.s(mem, b",\"exp\":")?;
        b.u(mem, exp)?;
    }
    if let Some(fl) = shl.flag {
        b.s(mem, b",\"flag\":")?;
        b.json_str(mem, fl)?;
    }
    if let Some(lbl) = shl.label {
        b.s(mem, b",\"label\":")?;
        b.json_str(mem, lbl)?;
    }
    b.byte(mem, b'}')
}
