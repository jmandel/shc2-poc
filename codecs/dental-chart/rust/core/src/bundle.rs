//! Deterministic zero-float FHIR R4 Bundle JSON emitter for `dental-chart`.
//!
//! Always emits the canonical CODEC-ABI v0.2 card-contents envelope via
//! `shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl`:
//! `{"bundle":<Bundle>}`, `{"bundle":<Bundle>,"shlink":<ShLink>}`, or `{"shlink":<ShLink>}`.

use crate::model::*;
use crate::tooth::{ToothMeta, TEETH, TOOTH_KINDS};
use crate::util::*;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;

const CS: &[u8] = b"https://lab.smarthealth.cards/CodeSystem/dental-chart";
const SNOMED: &[u8] = b"http://snomed.info/sct";
const EX_TOOTH: &[u8] = b"http://terminology.hl7.org/CodeSystem/ex-tooth";
const ADA_UNIV: &[u8] = b"http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem";
const UCUM: &[u8] = b"http://unitsofmeasure.org";
const CAT_SYS: &[u8] = b"http://terminology.hl7.org/CodeSystem/observation-category";

const BUNDLE_META: &[u8] =
    b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle\"]}";
const PATIENT_META: &[u8] =
    b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-patient\"]}";
const PRACTITIONER_META: &[u8] =
    b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-practitioner\"]}";
const PERIO_SUMMARY_META: &[u8] =
    b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary\"],\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Computed deterministically by WASM codec from charted tooth findings\"}]}";
const TOOTH_STATUS_META: &[u8] =
    b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-tooth-status\"]}";
const PERIO_META: &[u8] =
    b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio\"]}";
const CARIES_META: &[u8] =
    b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-caries\"]}";
const RESTORATION_META: &[u8] =
    b",\"meta\":{\"profile\":[\"https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-restoration\"]}";

const SITE_CODES: [&[u8]; 6] = [b"MB", b"B", b"DB", b"ML", b"L", b"DL"];
const SITE_DISPLAYS: [&[u8]; 6] = [
    b"Mesio-buccal (MB)",
    b"Mid-buccal (B)",
    b"Disto-buccal (DB)",
    b"Mesio-lingual (ML)",
    b"Mid-lingual (L)",
    b"Disto-lingual (DL)",
];

const SURF_CODES: [&[u8]; 8] = [b"M", b"O", b"D", b"B", b"L", b"I", b"F", b"R"];
const SURF_DISPLAYS: [&[u8]; 8] = [
    b"Mesial",
    b"Occlusal",
    b"Distal",
    b"Buccal",
    b"Lingual/Palatal",
    b"Incisal",
    b"Facial/Labial",
    b"Root/Cervical",
];

fn status_code_display(st: u8) -> (&'static [u8], &'static [u8]) {
    match st {
        ST_PRESENT => (b"present", b"Present"),
        ST_MISSING => (b"missing", b"Missing"),
        ST_IMPLANT => (b"implant", b"Dental implant"),
        ST_UNERUPTED => (b"unerupted", b"Unerupted"),
        ST_ROOT_TIP => (b"root-tip", b"Retained root tip"),
        _ => (b"present", b"Present"),
    }
}

fn rest_code_display(kind: u8) -> (&'static [u8], &'static [u8]) {
    match kind {
        RK_AMALGAM => (b"restoration-amalgam", b"Amalgam restoration"),
        RK_COMPOSITE => (b"restoration-composite", b"Composite restoration"),
        RK_CROWN => (b"restoration-crown", b"Dental crown"),
        RK_VENEER => (b"restoration-veneer", b"Dental veneer"),
        RK_PONTIC => (b"restoration-pontic", b"Bridge pontic"),
        RK_ROOT_CANAL => (b"restoration-root-canal", b"Root canal therapy"),
        RK_SEALANT => (b"restoration-sealant", b"Dental sealant"),
        _ => (b"restoration-composite", b"Composite restoration"),
    }
}

#[inline(never)]
fn write_coding<M: Mem>(b: &mut Buf, m: &mut M, sys: &[u8], code: &[u8], disp: &[u8]) {
    b.ws(m, b"{\"system\":\"");
    b.ws(m, sys);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, disp);
    b.ws(m, b"\"}");
}

#[inline(never)]
fn write_single_custom_coding<M: Mem>(b: &mut Buf, m: &mut M, text: &Buf, c: Coding) {
    b.wb(m, b'{');
    let mut cf = false;
    if c.has_system {
        b.ws(m, b"\"system\":");
        b.wjstr(m, text.slice_ref(c.system));
        cf = true;
    }
    if c.has_code {
        if cf {
            b.wb(m, b',');
        }
        b.ws(m, b"\"code\":");
        b.wjstr(m, text.slice_ref(c.code));
        cf = true;
    }
    if c.has_display {
        if cf {
            b.wb(m, b',');
        }
        b.ws(m, b"\"display\":");
        b.wjstr(m, text.slice_ref(c.display));
    }
    b.wb(m, b'}');
}

#[inline(never)]
fn write_custom_cc<M: Mem>(
    b: &mut Buf,
    m: &mut M,
    text: &Buf,
    codings: &Av<Coding>,
    cc: CustomCc,
) {
    b.wb(m, b'{');
    let mut comma = false;
    let n = cc.coding_len as usize;
    if n > 0 {
        b.ws(m, b"\"coding\":[");
        let start = cc.coding_start as usize;
        for i in 0..n {
            if i > 0 {
                b.wb(m, b',');
            }
            write_single_custom_coding(b, m, text, codings.get(start + i));
        }
        b.wb(m, b']');
        comma = true;
    }
    if cc.has_text {
        if comma {
            b.wb(m, b',');
        }
        b.ws(m, b"\"text\":");
        b.wjstr(m, text.slice_ref(cc.text));
    }
    b.wb(m, b'}');
}

fn cc_summary<'a>(text: &'a Buf, codings: &Av<Coding>, cc: CustomCc) -> &'a [u8] {
    if cc.has_text {
        return text.slice_ref(cc.text);
    }
    if cc.coding_len > 0 {
        let c = codings.get(cc.coding_start as usize);
        if c.has_display {
            return text.slice_ref(c.display);
        }
        if c.has_code {
            return text.slice_ref(c.code);
        }
        if c.has_system {
            return text.slice_ref(c.system);
        }
    }
    b"Custom"
}

fn write_jstr_inner<M: Mem>(b: &mut Buf, m: &mut M, xs: &[u8]) {
    for &c in xs {
        match c {
            b'"' => b.ws(m, b"\\\""),
            b'\\' => b.ws(m, b"\\\\"),
            b'\n' => b.ws(m, b"\\n"),
            b'\r' => b.ws(m, b"\\r"),
            b'\t' => b.ws(m, b"\\t"),
            0x00..=0x1F => {}
            _ => b.wb(m, c),
        }
    }
}

#[inline(never)]
fn write_body_site<M: Mem>(b: &mut Buf, m: &mut M, tm: &ToothMeta) {
    let q = tm.fdi / 10;
    let pos = (tm.fdi % 10).saturating_sub(1) as usize;
    let arch: &[u8] = if q <= 2 { b"maxillary " } else { b"mandibular " };
    let side: &[u8] = if q == 1 || q == 4 { b"right " } else { b"left " };
    let kind: &[u8] = at(&TOOTH_KINDS, pos);
    b.ws(m, b",\"bodySite\":{\"coding\":[{\"system\":\"");
    b.ws(m, SNOMED);
    b.ws(m, b"\",\"code\":\"");
    b.wu(m, tm.sctid as u64);
    b.ws(m, b"\",\"display\":\"Structure of permanent ");
    b.ws(m, arch);
    b.ws(m, side);
    b.ws(m, kind);
    b.ws(m, b" tooth\"},{\"system\":\"");
    b.ws(m, EX_TOOTH);
    b.ws(m, b"\",\"code\":\"");
    b.wu(m, tm.fdi as u64);
    b.ws(m, b"\",\"display\":\"");
    b.wu(m, tm.fdi as u64);
    b.ws(m, b"\"},{\"system\":\"");
    b.ws(m, ADA_UNIV);
    b.ws(m, b"\",\"code\":\"");
    b.wu(m, tm.universal as u64);
    b.ws(m, b"\"}],\"text\":\"Tooth #");
    b.wu(m, tm.universal as u64);
    b.ws(m, b" (FDI ");
    b.wu(m, tm.fdi as u64);
    b.ws(m, b")\"}");
}

#[inline(never)]
fn write_surface_vcc<M: Mem>(
    b: &mut Buf,
    m: &mut M,
    text: &Buf,
    codings: &Av<Coding>,
    custom_ccs: &Av<CustomCc>,
    set: SurfaceSet,
) {
    // Pure single custom CodeableConcept surface: emit verbatim with zero fabricated URIs!
    if set.mask == 0 && set.custom_len == 1 {
        b.ws(m, b",\"valueCodeableConcept\":");
        write_custom_cc(b, m, text, codings, custom_ccs.get(set.custom_start as usize));
        return;
    }

    let mut has_any_coding = set.mask != 0;
    let cstart = set.custom_start as usize;
    let clen = set.custom_len as usize;
    for i in 0..clen {
        if custom_ccs.get(cstart + i).coding_len > 0 {
            has_any_coding = true;
            break;
        }
    }

    b.ws(m, b",\"valueCodeableConcept\":{");
    if has_any_coding {
        b.ws(m, b"\"coding\":[");
        let mut first = true;
        for i in 0..8 {
            if ((set.mask >> i) & 1) != 0 {
                if !first {
                    b.wb(m, b',');
                }
                first = false;
                b.ws(m, b"{\"system\":\"");
                b.ws(m, CS);
                b.ws(m, b"\",\"code\":\"surface-");
                b.ws(m, at(&SURF_CODES, i));
                b.ws(m, b"\",\"display\":\"");
                b.ws(m, at(&SURF_DISPLAYS, i));
                b.ws(m, b"\"}");
            }
        }
        for i in 0..clen {
            let cc = custom_ccs.get(cstart + i);
            for j in 0..(cc.coding_len as usize) {
                if !first {
                    b.wb(m, b',');
                }
                first = false;
                write_single_custom_coding(b, m, text, codings.get(cc.coding_start as usize + j));
            }
        }
        b.ws(m, b"],");
    }
    b.ws(m, b"\"text\":\"");
    let mut first = true;
    for i in 0..8 {
        if ((set.mask >> i) & 1) != 0 {
            if !first {
                b.wb(m, b',');
            }
            first = false;
            b.ws(m, at(&SURF_CODES, i));
        }
    }
    for i in 0..clen {
        if !first {
            b.wb(m, b',');
        }
        first = false;
        let lbl = cc_summary(text, codings, custom_ccs.get(cstart + i));
        write_jstr_inner(b, m, lbl);
    }
    b.ws(m, b"\"}");
}

#[inline(never)]
fn write_obs_head<M: Mem>(
    b: &mut Buf,
    m: &mut M,
    res_idx: &mut u32,
    id_prefix: &[u8],
    id_num: Option<u64>,
    id_sub: Option<u64>,
    meta_json: &[u8],
    has_provider: bool,
    exam_date: &[u8; 10],
) {
    b.ws(m, b",{\"fullUrl\":\"resource:");
    b.wu(m, *res_idx as u64);
    *res_idx += 1;
    b.ws(m, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"");
    b.ws(m, id_prefix);
    if let Some(n) = id_num {
        b.wu(m, n);
    }
    if let Some(s) = id_sub {
        b.wb(m, b'-');
        b.wu(m, s);
    }
    b.wb(m, b'"');
    b.ws(m, meta_json);
    b.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[");
    write_coding(b, m, CAT_SYS, b"exam", b"Exam");
    b.ws(m, b"]}],\"subject\":{\"reference\":\"resource:0\"}");
    if has_provider {
        b.ws(m, b",\"performer\":[{\"reference\":\"resource:1\"}]");
    }
    b.ws(m, b",\"effectiveDateTime\":\"");
    b.ws(m, exam_date);
    b.wb(m, b'"');
}

#[inline(never)]
fn write_ucum_qty_tail<M: Mem>(b: &mut Buf, m: &mut M, unit: &[u8]) {
    b.ws(m, b",\"unit\":\"");
    b.ws(m, unit);
    b.ws(m, b"\",\"system\":\"");
    b.ws(m, UCUM);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, unit);
    b.ws(m, b"\"}}");
}

#[inline(never)]
fn write_summary_comp_int<M: Mem>(
    b: &mut Buf,
    m: &mut M,
    first: &mut bool,
    code: &[u8],
    display: &[u8],
    val: u64,
    unit: &[u8],
) {
    if !*first {
        b.wb(m, b',');
    }
    *first = false;
    b.ws(m, b"{\"code\":{\"coding\":[");
    write_coding(b, m, CS, code, display);
    b.ws(m, b"]},\"valueQuantity\":{\"value\":");
    b.wu(m, val);
    write_ucum_qty_tail(b, m, unit);
}

#[inline(never)]
fn write_site_comp_head<M: Mem>(
    b: &mut Buf,
    m: &mut M,
    cf: &mut bool,
    code_prefix: &[u8],
    disp_prefix: &[u8],
    site: usize,
) {
    if !*cf {
        b.wb(m, b',');
    }
    *cf = false;
    b.ws(m, b"{\"code\":{\"coding\":[{\"system\":\"");
    b.ws(m, CS);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, code_prefix);
    b.ws(m, at(&SITE_CODES, site));
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, disp_prefix);
    b.ws(m, at(&SITE_DISPLAYS, site));
    b.ws(m, b"\"}]},");
}

#[inline(never)]
pub fn emit_bundle<M: Mem>(m: &mut M, c: &Chart) -> R<&'static [u8]> {
    let shl_opt = if c.shlink.present {
        Some(&c.shlink)
    } else {
        None
    };

    if !c.has_clinical {
        let mut out = Buf::new(m, 512)?;
        emit_card_contents_with_shl(m, &mut out, None, &c.text, shl_opt)?;
        if out.oom {
            return Err(limit("out of memory"));
        }
        return Ok(out.into_slice());
    }

    let mut b = Buf::new(m, 65536)?;

    let mut exam_date = [0u8; 10];
    fmt_date_since(c.exam_date_days as u32, EPOCH2000, &mut exam_date);
    let has_provider = !c.provider.is_empty();
    let mut res_idx = 0u32;

    // Bundle header + Patient (resource:0)
    b.ws(m, b"{\"resourceType\":\"Bundle\"");
    b.ws(m, BUNDLE_META);
    b.ws(
        m,
        b",\"type\":\"collection\",\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\"",
    );
    b.ws(m, PATIENT_META);
    res_idx += 1;

    let has_name = !c.family.is_empty() || c.given_count > 0;
    if !has_name && !c.has_birth_date {
        b.ws(m, b",\"active\":true");
    } else {
        if has_name {
            b.ws(m, b",\"name\":[{");
            let mut nf = true;
            if !c.family.is_empty() {
                b.ws(m, b"\"family\":");
                b.wjstr(m, c.text.slice_ref(c.family));
                nf = false;
            }
            if c.given_count > 0 {
                if !nf {
                    b.wb(m, b',');
                }
                b.ws(m, b"\"given\":[");
                for i in 0..(c.given_count as usize).min(MAX_GIVEN_COUNT) {
                    if i > 0 {
                        b.wb(m, b',');
                    }
                    b.wjstr(m, c.text.slice_ref(at(&c.given, i)));
                }
                b.wb(m, b']');
            }
            b.ws(m, b"}]");
        }
        if c.has_birth_date {
            let mut bd = [0u8; 10];
            fmt_date_since(c.birth_date_days, EPOCH1900, &mut bd);
            b.ws(m, b",\"birthDate\":\"");
            b.ws(m, &bd);
            b.wb(m, b'"');
        }
    }
    b.ws(m, b"}}");

    // Optional Practitioner (resource:1)
    if has_provider {
        b.ws(
            m,
            b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Practitioner\",\"id\":\"1\"",
        );
        b.ws(m, PRACTITIONER_META);
        b.ws(m, b",\"name\":[{\"text\":");
        b.wjstr(m, c.text.slice_ref(c.provider));
        b.ws(m, b"}]}}");
        res_idx += 1;
    }

    // Deterministic zero-float Periodontal Summary (codec-derived)
    let summary = compute_summary(c);
    write_obs_head(
        &mut b,
        m,
        &mut res_idx,
        b"perio-summary",
        None,
        None,
        PERIO_SUMMARY_META,
        has_provider,
        &exam_date,
    );
    b.ws(m, b",\"code\":{\"coding\":[");
    write_coding(&mut b, m, CS, b"perio-summary", b"Periodontal examination summary");
    b.ws(m, b"],\"text\":\"Periodontal examination summary\"}");
    if !c.note.is_empty() {
        b.ws(m, b",\"note\":[{\"text\":");
        b.wjstr(m, c.text.slice_ref(c.note));
        b.ws(m, b"}]");
    }
    b.ws(m, b",\"component\":[");
    let mut sf = true;
    write_summary_comp_int(&mut b, m, &mut sf, b"teeth-present", b"Teeth present", summary.teeth_present, b"{teeth}");
    write_summary_comp_int(&mut b, m, &mut sf, b"teeth-missing", b"Teeth missing", summary.teeth_missing, b"{teeth}");
    write_summary_comp_int(&mut b, m, &mut sf, b"teeth-implants", b"Dental implants", summary.teeth_implants, b"{teeth}");
    write_summary_comp_int(&mut b, m, &mut sf, b"sites-probed", b"Periodontal sites probed", summary.sites_probed, b"{sites}");
    b.ws(m, b",{\"code\":{\"coding\":[");
    write_coding(&mut b, m, CS, b"bop-percent", b"Bleeding on probing percentage");
    b.ws(m, b"]},\"valueQuantity\":{\"value\":");
    write_tenths(&mut b, m, summary.bop_tenths);
    write_ucum_qty_tail(&mut b, m, b"%");
    write_summary_comp_int(&mut b, m, &mut sf, b"sites-ge-4mm", b"Probing sites >= 4 mm", summary.sites_ge4, b"{sites}");
    write_summary_comp_int(&mut b, m, &mut sf, b"sites-ge-6mm", b"Probing sites >= 6 mm", summary.sites_ge6, b"{sites}");
    write_summary_comp_int(&mut b, m, &mut sf, b"max-probing-depth", b"Maximum probing depth", summary.max_depth, b"mm");
    write_summary_comp_int(&mut b, m, &mut sf, b"active-caries-teeth", b"Teeth with active caries", summary.active_caries_teeth, b"{teeth}");
    b.ws(m, b"]}}");

    // Per-tooth Observations (ordered Universal 1..32)
    for i in 0..32 {
        let t = at(&c.teeth, i);
        if t.status == ST_OMITTED {
            continue;
        }
        let Some(tm) = TEETH.get(i) else { continue };
        let u_num = tm.universal as u64;

        // 1. Tooth Status Observation (id: "tooth-<N>")
        write_obs_head(
            &mut b,
            m,
            &mut res_idx,
            b"tooth-",
            Some(u_num),
            None,
            TOOTH_STATUS_META,
            has_provider,
            &exam_date,
        );
        b.ws(m, b",\"code\":{\"coding\":[");
        write_coding(&mut b, m, CS, b"tooth-status", b"Tooth status");
        b.ws(m, b"],\"text\":\"Tooth status\"}");
        write_body_site(&mut b, m, tm);
        if t.status == ST_CUSTOM {
            b.ws(m, b",\"valueCodeableConcept\":");
            write_custom_cc(&mut b, m, &c.text, &c.codings, t.status_cc);
            b.ws(m, b"}}");
        } else {
            let (st_code, st_disp) = status_code_display(t.status);
            b.ws(m, b",\"valueCodeableConcept\":{\"coding\":[");
            write_coding(&mut b, m, CS, st_code, st_disp);
            b.ws(m, b"],\"text\":\"");
            b.ws(m, st_disp);
            b.ws(m, b"\"}}}");
        }

        // 2. Periodontal Examination Observation (id: "perio-<N>")
        if t.has_probing || t.has_margin || t.has_bop || t.mobility != 0 || t.furcation != 0 {
            write_obs_head(
                &mut b,
                m,
                &mut res_idx,
                b"perio-",
                Some(u_num),
                None,
                PERIO_META,
                has_provider,
                &exam_date,
            );
            b.ws(m, b",\"code\":{\"coding\":[");
            write_coding(&mut b, m, SNOMED, b"286546002", b"Depth of periodontal pocket");
            b.ws(m, b"],\"text\":\"Periodontal examination\"}");
            write_body_site(&mut b, m, tm);
            b.ws(m, b",\"component\":[");
            let mut cf = true;

            if t.has_probing {
                for s in 0..6 {
                    write_site_comp_head(&mut b, m, &mut cf, b"probing-", b"Periodontal pocket depth - ", s);
                    b.ws(m, b"\"valueQuantity\":{\"value\":");
                    b.wu(m, at(&t.probing, s) as u64);
                    write_ucum_qty_tail(&mut b, m, b"mm");
                }
            }
            if t.has_margin {
                for s in 0..6 {
                    write_site_comp_head(&mut b, m, &mut cf, b"margin-", b"Gingival margin - ", s);
                    b.ws(m, b"\"valueQuantity\":{\"value\":");
                    b.wi(m, at(&t.margin, s) as i64);
                    write_ucum_qty_tail(&mut b, m, b"mm");
                }
            }
            if t.has_bop {
                for s in 0..6 {
                    write_site_comp_head(&mut b, m, &mut cf, b"bop-", b"Bleeding on probing - ", s);
                    b.ws(m, b"\"valueBoolean\":");
                    let bled = ((t.bop_mask >> s) & 1) != 0;
                    b.ws(m, if bled { b"true}" } else { b"false}" });
                }
            }
            if t.mobility != 0 {
                if !cf {
                    b.wb(m, b',');
                }
                cf = false;
                b.ws(m, b"{\"code\":{\"coding\":[");
                write_coding(&mut b, m, CS, b"mobility", b"Tooth mobility (Miller grade)");
                b.ws(m, b"]},\"valueInteger\":");
                b.wu(m, (t.mobility - 1) as u64);
                b.wb(m, b'}');
            }
            if t.furcation != 0 {
                if !cf {
                    b.wb(m, b',');
                }
                b.ws(m, b"{\"code\":{\"coding\":[");
                write_coding(&mut b, m, CS, b"furcation", b"Furcation involvement grade");
                b.ws(m, b"]},\"valueInteger\":");
                b.wu(m, (t.furcation - 1) as u64);
                b.wb(m, b'}');
            }
            b.ws(m, b"]}}");
        }

        // 3. Active Caries Observation (id: "caries-<N>")
        if !t.caries.is_empty() {
            write_obs_head(
                &mut b,
                m,
                &mut res_idx,
                b"caries-",
                Some(u_num),
                None,
                CARIES_META,
                has_provider,
                &exam_date,
            );
            b.ws(m, b",\"code\":{\"coding\":[");
            write_coding(&mut b, m, SNOMED, b"80967001", b"Dental caries");
            b.ws(m, b"],\"text\":\"Active dental caries\"}");
            write_body_site(&mut b, m, tm);
            write_surface_vcc(&mut b, m, &c.text, &c.codings, &c.custom_ccs, t.caries);
            b.ws(m, b"}}");
        }

        // 4. Restoration Observations (id: "restoration-<N>-<idx>")
        for r_idx in 0..(t.rest_count as usize).min(MAX_RESTORATIONS) {
            let r = at(&t.restorations, r_idx);
            write_obs_head(
                &mut b,
                m,
                &mut res_idx,
                b"restoration-",
                Some(u_num),
                Some(r_idx as u64),
                RESTORATION_META,
                has_provider,
                &exam_date,
            );
            if r.kind == RK_CUSTOM {
                b.ws(m, b",\"code\":");
                write_custom_cc(&mut b, m, &c.text, &c.codings, r.kind_cc);
            } else {
                let (rc, rd) = rest_code_display(r.kind);
                b.ws(m, b",\"code\":{\"coding\":[");
                write_coding(&mut b, m, CS, rc, rd);
                b.ws(m, b"],\"text\":\"");
                b.ws(m, rd);
                b.ws(m, b"\"}");
            }
            write_body_site(&mut b, m, tm);
            if !r.surfaces.is_empty() {
                write_surface_vcc(&mut b, m, &c.text, &c.codings, &c.custom_ccs, r.surfaces);
            } else {
                b.ws(m, b",\"valueCodeableConcept\":{\"coding\":[");
                write_coding(&mut b, m, CS, b"full-tooth", b"Whole tooth / unspecified surfaces");
                b.ws(m, b"],\"text\":\"Whole tooth\"}");
            }
            b.ws(m, b"}}");
        }
    }

    b.ws(m, b"]}");
    if b.oom {
        return Err(limit("out of memory"));
    }

    let bundle_bytes = b.into_slice();
    let mut out = Buf::new(m, bundle_bytes.len().saturating_add(512))?;
    emit_card_contents_with_shl(m, &mut out, Some(bundle_bytes), &c.text, shl_opt)?;
    if out.oom {
        return Err(limit("out of memory"));
    }
    Ok(out.into_slice())
}
