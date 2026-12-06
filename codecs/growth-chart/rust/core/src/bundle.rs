//! Canonical minified FHIR R4 `Bundle` (`type: "collection"`) renderer for `growth-chart`.
//! Always emits a canonical CODEC-ABI v0.2 card-contents envelope (`{"bundle":<Bundle>}` or
//! `{"bundle":<Bundle>,"shlink":<ShLink>}`) with closed `shc2-growth-chart-*` profiles,
//! pure-integer decimal formatting (zero floats, zero panics), strict `resource:N` internal
//! references, dual-coded recumbent length (`LOINC#8302-2` + `LOINC#8306-3`), coded
//! `mid-parental-height`, per-observation `note[]`, and deterministic `codec-derived` BMI
//! `Observation` synthesis (`>= 24` months).

use crate::model::*;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::{at, limit, Buf, Mem, StrRef, R};

const BUNDLE_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle\"]}";
const PATIENT_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-patient\"]}";
const PRACTITIONER_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-practitioner\"]}";
const ORGANIZATION_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-organization\"]}";
const GA_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-gestational-age\"]}";
const MPH_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-mid-parental-height\"]}";
const HEIGHT_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-height\"]}";
const WEIGHT_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-weight\"]}";
const BMI_DERIVED_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bmi\"],\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Computed deterministically by WASM codec from height and weight\"}]}";
const HC_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-head-circumference\"]}";
const BONE_AGE_META: &[u8] = b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bone-age\"]}";

const CAT_VITAL_SIGNS: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"vital-signs\",\"display\":\"Vital Signs\"}]}]";
const CAT_EXAM: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"exam\",\"display\":\"Exam\"}]}]";
const CAT_IMAGING: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"imaging\",\"display\":\"Imaging\"}]}]";

fn write_tenths<M: Mem>(m: &mut M, out: &mut Buf, v: u64) -> R<()> {
    out.u(m, v / 10)?;
    out.byte(m, b'.')?;
    out.byte(m, b'0' + (v % 10) as u8)
}

fn write_hundredths<M: Mem>(m: &mut M, out: &mut Buf, v: u64) -> R<()> {
    out.u(m, v / 100)?;
    out.byte(m, b'.')?;
    out.byte(m, b'0' + ((v / 10) % 10) as u8)?;
    out.byte(m, b'0' + (v % 10) as u8)
}

fn emit_performer<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    pract_idx: Option<usize>,
    org_idx: Option<usize>,
) -> R<()> {
    if pract_idx.is_none() && org_idx.is_none() {
        return Ok(());
    }
    out.s(m, b",\"performer\":[")?;
    let mut first = true;
    if let Some(pi) = pract_idx {
        out.s(m, b"{\"reference\":\"resource:")?;
        out.u(m, pi as u64)?;
        out.s(m, b"\"}")?;
        first = false;
    }
    if let Some(oi) = org_idx {
        if !first {
            out.byte(m, b',')?;
        }
        out.s(m, b"{\"reference\":\"resource:")?;
        out.u(m, oi as u64)?;
        out.s(m, b"\"}")?;
    }
    out.byte(m, b']')
}

fn emit_note<M: Mem>(m: &mut M, out: &mut Buf, text: &Buf, note: StrRef) -> R<()> {
    if !note.is_empty() {
        out.s(m, b",\"note\":[{\"text\":")?;
        out.jstr(m, text.slice_ref(note))?;
        out.s(m, b"}]")?;
    }
    Ok(())
}

fn emit_entry_start<M: Mem>(m: &mut M, out: &mut Buf, entry_idx: usize) -> R<()> {
    if entry_idx > 0 {
        out.byte(m, b',')?;
    }
    out.s(m, b"{\"fullUrl\":\"resource:")?;
    out.u(m, entry_idx as u64)?;
    out.s(m, b"\",\"resource\":{")
}

#[inline(never)]
pub fn render_output<M: Mem>(m: &mut M, text: &Buf, gc: &GrowthChart) -> R<&'static [u8]> {
    let mut bdl = Buf::new(m, 4096)?;

    bdl.s(m, b"{\"resourceType\":\"Bundle\"")?;
    bdl.s(m, BUNDLE_META)?;
    bdl.s(m, b",\"type\":\"collection\",\"entry\":[")?;

    let mut idx: usize = 0;

    // 0. Patient (resource:0)
    emit_entry_start(m, &mut bdl, idx)?;
    bdl.s(m, b"\"resourceType\":\"Patient\",\"id\":\"0\"")?;
    bdl.s(m, PATIENT_META)?;
    let p = &gc.patient;
    if !p.family.is_empty() || p.ngiven > 0 {
        bdl.s(m, b",\"name\":[{")?;
        let mut first = true;
        if !p.family.is_empty() {
            bdl.s(m, b"\"family\":")?;
            bdl.jstr(m, text.slice_ref(p.family))?;
            first = false;
        }
        if p.ngiven > 0 {
            if !first {
                bdl.byte(m, b',')?;
            }
            bdl.s(m, b"\"given\":[")?;
            for i in 0..p.ngiven as usize {
                if i > 0 {
                    bdl.byte(m, b',')?;
                }
                bdl.jstr(m, text.slice_ref(at(&p.given, i)))?;
            }
            bdl.byte(m, b']')?;
        }
        bdl.s(m, b"}]")?;
    }
    bdl.s(m, b",\"gender\":\"")?;
    bdl.s(m, sex_str(p.sex))?;
    let mut birth_buf = [0u8; 10];
    format_date_from_1900(p.birth_days, &mut birth_buf);
    bdl.s(m, b"\",\"birthDate\":\"")?;
    bdl.s(m, &birth_buf)?;
    bdl.s(m, b"\"}}")?;
    idx += 1;

    // Optional Practitioner
    let pract_idx = if !gc.provider.name.is_empty() {
        let cur = idx;
        emit_entry_start(m, &mut bdl, cur)?;
        bdl.s(m, b"\"resourceType\":\"Practitioner\",\"id\":\"")?;
        bdl.u(m, cur as u64)?;
        bdl.byte(m, b'"')?;
        bdl.s(m, PRACTITIONER_META)?;
        bdl.s(m, b",\"name\":[{\"text\":")?;
        bdl.jstr(m, text.slice_ref(gc.provider.name))?;
        bdl.s(m, b"}]}}")?;
        idx += 1;
        Some(cur)
    } else {
        None
    };

    // Optional Organization
    let org_idx = if !gc.provider.clinic_name.is_empty() {
        let cur = idx;
        emit_entry_start(m, &mut bdl, cur)?;
        bdl.s(m, b"\"resourceType\":\"Organization\",\"id\":\"")?;
        bdl.u(m, cur as u64)?;
        bdl.byte(m, b'"')?;
        bdl.s(m, ORGANIZATION_META)?;
        bdl.s(m, b",\"name\":")?;
        bdl.jstr(m, text.slice_ref(gc.provider.clinic_name))?;
        bdl.s(m, b"}}")?;
        idx += 1;
        Some(cur)
    } else {
        None
    };

    // Optional Gestational Age at Birth Observation (LOINC 76516-4 / 18185-9)
    if p.has_ga_weeks {
        emit_entry_start(m, &mut bdl, idx)?;
        bdl.s(m, b"\"resourceType\":\"Observation\",\"id\":\"gestational-age\"")?;
        bdl.s(m, GA_META)?;
        bdl.s(m, b",\"status\":\"final\"")?;
        bdl.s(m, CAT_EXAM)?;
        bdl.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"76516-4\",\"display\":\"Gestational age--at birth\"},{\"system\":\"http://loinc.org\",\"code\":\"18185-9\",\"display\":\"Gestational age\"}]}")?;
        bdl.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
        bdl.s(m, &birth_buf)?;
        bdl.s(m, b"\",\"valueQuantity\":{\"value\":")?;
        if p.has_ga_days {
            let total_days = (p.ga_weeks as u64) * 7 + (p.ga_days as u64);
            bdl.u(m, total_days)?;
            bdl.s(m, b",\"unit\":\"d\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"d\"}}}")?;
        } else {
            bdl.u(m, p.ga_weeks as u64)?;
            bdl.s(m, b",\"unit\":\"wk\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"wk\"}}}")?;
        }
        idx += 1;
    }

    // Optional Mid-Parental Target Height Observation (coded with growth-chart#mid-parental-height)
    if p.has_mph {
        emit_entry_start(m, &mut bdl, idx)?;
        bdl.s(m, b"\"resourceType\":\"Observation\",\"id\":\"mid-parental-height\"")?;
        bdl.s(m, MPH_META)?;
        bdl.s(m, b",\"status\":\"final\"")?;
        bdl.s(m, CAT_EXAM)?;
        bdl.s(m, b",\"code\":{\"coding\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/growth-chart\",\"code\":\"mid-parental-height\",\"display\":\"Mid-parental target height\"}],\"text\":\"Mid-parental target height\"}")?;
        bdl.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"valueQuantity\":{\"value\":")?;
        write_tenths(m, &mut bdl, p.mph_mm as u64)?;
        bdl.s(m, b",\"unit\":\"cm\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"cm\"}}}")?;
        idx += 1;
    }

    // Per-visit Observations in chronological order
    let mut date_buf = [0u8; 10];
    for i in 0..gc.nvisits {
        let Some(v) = gc.visits.get(i) else {
            break;
        };
        format_date_from_1900(p.birth_days + v.age_days as u32, &mut date_buf);
        let mut height_ref: Option<usize> = None;
        let mut weight_ref: Option<usize> = None;

        // 1. Height / Recumbent Length (dual coding [8302-2, 8306-3] for recumbent; [8302-2] for standing)
        if v.has_height {
            let cur = idx;
            height_ref = Some(cur);
            emit_entry_start(m, &mut bdl, cur)?;
            bdl.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
            bdl.u(m, i as u64)?;
            bdl.s(m, b"-height\"")?;
            bdl.s(m, HEIGHT_META)?;
            bdl.s(m, b",\"status\":\"final\"")?;
            bdl.s(m, CAT_VITAL_SIGNS)?;
            if v.height_pos == POS_RECUMBENT {
                bdl.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8302-2\",\"display\":\"Body height\"},{\"system\":\"http://loinc.org\",\"code\":\"8306-3\",\"display\":\"Body height --lying\"}]}")?;
            } else {
                bdl.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"8302-2\",\"display\":\"Body height\"}]}")?;
            }
            bdl.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
            bdl.s(m, &date_buf)?;
            bdl.byte(m, b'"')?;
            emit_performer(m, &mut bdl, pract_idx, org_idx)?;
            bdl.s(m, b",\"valueQuantity\":{\"value\":")?;
            write_tenths(m, &mut bdl, v.height_mm as u64)?;
            bdl.s(m, b",\"unit\":\"cm\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"cm\"}")?;
            emit_note(m, &mut bdl, text, v.height_note)?;
            bdl.s(m, b"}}")?;
            idx += 1;
        }

        // 2. Body Weight
        if v.has_weight {
            let cur = idx;
            weight_ref = Some(cur);
            emit_entry_start(m, &mut bdl, cur)?;
            bdl.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
            bdl.u(m, i as u64)?;
            bdl.s(m, b"-weight\"")?;
            bdl.s(m, WEIGHT_META)?;
            bdl.s(m, b",\"status\":\"final\"")?;
            bdl.s(m, CAT_VITAL_SIGNS)?;
            bdl.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"29463-7\",\"display\":\"Body weight\"}]}")?;
            bdl.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
            bdl.s(m, &date_buf)?;
            bdl.byte(m, b'"')?;
            emit_performer(m, &mut bdl, pract_idx, org_idx)?;
            bdl.s(m, b",\"valueQuantity\":{\"value\":")?;
            write_hundredths(m, &mut bdl, v.weight_dag as u64)?;
            bdl.s(m, b",\"unit\":\"kg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"kg\"}")?;
            emit_note(m, &mut bdl, text, v.weight_note)?;
            bdl.s(m, b"}}")?;
            idx += 1;
        }

        // 3. Derived BMI (pure integer math, >= 24 months / >= 730 days, tagged codec-derived)
        if v.derives_bmi() {
            if let (Some(href), Some(wref)) = (height_ref, weight_ref) {
                let bmi_tenths = compute_bmi_tenths(v.weight_dag, v.height_mm);
                emit_entry_start(m, &mut bdl, idx)?;
                bdl.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
                bdl.u(m, i as u64)?;
                bdl.s(m, b"-bmi\"")?;
                bdl.s(m, BMI_DERIVED_META)?;
                bdl.s(m, b",\"status\":\"final\"")?;
                bdl.s(m, CAT_VITAL_SIGNS)?;
                bdl.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"39156-5\",\"display\":\"Body mass index (BMI) [Ratio]\"}]}")?;
                bdl.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
                bdl.s(m, &date_buf)?;
                bdl.s(m, b"\",\"valueQuantity\":{\"value\":")?;
                write_tenths(m, &mut bdl, bmi_tenths)?;
                bdl.s(m, b",\"unit\":\"kg/m2\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"kg/m2\"},\"derivedFrom\":[{\"reference\":\"resource:")?;
                bdl.u(m, href as u64)?;
                bdl.s(m, b"\"},{\"reference\":\"resource:")?;
                bdl.u(m, wref as u64)?;
                bdl.s(m, b"\"}]}}")?;
                idx += 1;
            }
        }

        // 4. Head Circumference
        if v.has_hc {
            emit_entry_start(m, &mut bdl, idx)?;
            bdl.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
            bdl.u(m, i as u64)?;
            bdl.s(m, b"-head-circ\"")?;
            bdl.s(m, HC_META)?;
            bdl.s(m, b",\"status\":\"final\"")?;
            bdl.s(m, CAT_VITAL_SIGNS)?;
            bdl.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"9843-4\",\"display\":\"Head Occipital-frontal circumference\"}]}")?;
            bdl.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
            bdl.s(m, &date_buf)?;
            bdl.byte(m, b'"')?;
            emit_performer(m, &mut bdl, pract_idx, org_idx)?;
            bdl.s(m, b",\"valueQuantity\":{\"value\":")?;
            write_tenths(m, &mut bdl, v.hc_mm as u64)?;
            bdl.s(m, b",\"unit\":\"cm\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"cm\"}")?;
            emit_note(m, &mut bdl, text, v.hc_note)?;
            bdl.s(m, b"}}")?;
            idx += 1;
        }

        // 5. Bone Age (LOINC 85151-9)
        if v.has_bone_age {
            emit_entry_start(m, &mut bdl, idx)?;
            bdl.s(m, b"\"resourceType\":\"Observation\",\"id\":\"v-")?;
            bdl.u(m, i as u64)?;
            bdl.s(m, b"-bone-age\"")?;
            bdl.s(m, BONE_AGE_META)?;
            bdl.s(m, b",\"status\":\"final\"")?;
            bdl.s(m, CAT_IMAGING)?;
            bdl.s(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"85151-9\",\"display\":\"XR Bone age\"}]}")?;
            bdl.s(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"")?;
            bdl.s(m, &date_buf)?;
            bdl.byte(m, b'"')?;
            emit_performer(m, &mut bdl, pract_idx, org_idx)?;
            bdl.s(m, b",\"valueQuantity\":{\"value\":")?;
            bdl.u(m, v.bone_age_months as u64)?;
            bdl.s(m, b",\"unit\":\"mo\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"mo\"}")?;
            emit_note(m, &mut bdl, text, v.bone_age_note)?;
            bdl.s(m, b"}}")?;
            idx += 1;
        }
    }

    bdl.s(m, b"]}")?;
    if bdl.oom {
        return Err(limit("output buffer exceeded"));
    }

    let bundle_bytes = bdl.into_slice();
    let mut out = Buf::new(m, bundle_bytes.len().saturating_add(1024))?;
    emit_card_contents_with_shl(
        m,
        &mut out,
        Some(bundle_bytes),
        text,
        if gc.shlink.present {
            Some(&gc.shlink)
        } else {
            None
        },
    )?;
    if out.oom {
        return Err(limit("output buffer exceeded"));
    }

    Ok(out.into_slice())
}
