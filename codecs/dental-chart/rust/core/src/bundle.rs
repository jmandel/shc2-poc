//! Deterministic zero-float FHIR R4 Bundle JSON emitter for DentalChart.

use crate::model::*;
use crate::tooth::{ToothMeta, TEETH, TOOTH_KINDS};
use crate::util::*;

const CS: &[u8] = b"https://joshuamandel.com/shc2-poc/CodeSystem/dental-chart";
const SNOMED: &[u8] = b"http://snomed.info/sct";
const FDI: &[u8] = b"urn:iso:std:iso:3950";
const UNIVERSAL: &[u8] = b"http://terminology.hl7.org/CodeSystem/ada-universal-tooth-designation";
const UCUM: &[u8] = b"http://unitsofmeasure.org";
const CAT_SYS: &[u8] = b"http://terminology.hl7.org/CodeSystem/observation-category";

const SITE_CODES: [&[u8]; 6] = [b"MB", b"B", b"DB", b"ML", b"L", b"DL"];
const SITE_DISPLAYS: [&[u8]; 6] = [
    b"Mesio-buccal (MB)",
    b"Mid-buccal (B)",
    b"Disto-buccal (DB)",
    b"Mesio-lingual (ML)",
    b"Mid-lingual (L)",
    b"Disto-lingual (DL)",
];

const SURF_CODES: [&[u8]; 5] = [b"M", b"O", b"D", b"B", b"L"];
const SURF_DISPLAYS: [&[u8]; 5] = [
    b"Mesial",
    b"Occlusal/Incisal",
    b"Distal",
    b"Buccal/Facial",
    b"Lingual/Palatal",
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
    b.s(m, b"{\"system\":\"");
    b.s(m, sys);
    b.s(m, b"\",\"code\":\"");
    b.s(m, code);
    b.s(m, b"\",\"display\":\"");
    b.s(m, disp);
    b.s(m, b"\"}");
}

#[inline(never)]
fn write_body_site<M: Mem>(b: &mut Buf, m: &mut M, tm: &ToothMeta) {
    let q = tm.fdi / 10;
    let pos = (tm.fdi % 10).saturating_sub(1) as usize;
    let arch: &[u8] = if q <= 2 { b"maxillary " } else { b"mandibular " };
    let side: &[u8] = if q == 1 || q == 4 { b"right " } else { b"left " };
    let kind: &[u8] = at(&TOOTH_KINDS, pos);
    b.s(m, b",\"bodySite\":{\"coding\":[{\"system\":\"");
    b.s(m, SNOMED);
    b.s(m, b"\",\"code\":\"");
    b.u(m, tm.sctid as u64);
    b.s(m, b"\",\"display\":\"Structure of permanent ");
    b.s(m, arch);
    b.s(m, side);
    b.s(m, kind);
    b.s(m, b" tooth\"},{\"system\":\"");
    b.s(m, FDI);
    b.s(m, b"\",\"code\":\"");
    b.u(m, tm.fdi as u64);
    b.s(m, b"\",\"display\":\"FDI ");
    b.u(m, tm.fdi as u64);
    b.s(m, b"\"},{\"system\":\"");
    b.s(m, UNIVERSAL);
    b.s(m, b"\",\"code\":\"");
    b.u(m, tm.universal as u64);
    b.s(m, b"\",\"display\":\"Universal #");
    b.u(m, tm.universal as u64);
    b.s(m, b"\"}],\"text\":\"Tooth #");
    b.u(m, tm.universal as u64);
    b.s(m, b" (FDI ");
    b.u(m, tm.fdi as u64);
    b.s(m, b")\"}");
}

#[inline(never)]
fn write_surface_vcc<M: Mem>(b: &mut Buf, m: &mut M, mask: u8) {
    b.s(m, b",\"valueCodeableConcept\":{\"coding\":[");
    let mut first = true;
    for i in 0..5 {
        if ((mask >> i) & 1) != 0 {
            if !first { b.byte(m, b','); }
            first = false;
            b.s(m, b"{\"system\":\"");
            b.s(m, CS);
            b.s(m, b"\",\"code\":\"surface-");
            b.s(m, at(&SURF_CODES, i));
            b.s(m, b"\",\"display\":\"");
            b.s(m, at(&SURF_DISPLAYS, i));
            b.s(m, b"\"}");
        }
    }
    b.s(m, b"],\"text\":\"");
    let mut first = true;
    for i in 0..5 {
        if ((mask >> i) & 1) != 0 {
            if !first { b.byte(m, b','); }
            first = false;
            b.s(m, at(&SURF_CODES, i));
        }
    }
    b.s(m, b"\"}");
}

#[inline(never)]
fn write_obs_head<M: Mem>(
    b: &mut Buf,
    m: &mut M,
    res_idx: &mut u32,
    id_prefix: &[u8],
    id_num: Option<u64>,
    id_sub: Option<u64>,
    has_provider: bool,
    exam_date: &[u8; 10],
) {
    b.s(m, b",{\"fullUrl\":\"resource:");
    b.u(m, *res_idx as u64);
    *res_idx += 1;
    b.s(m, b"\",\"resource\":{\"resourceType\":\"Observation\",\"id\":\"");
    b.s(m, id_prefix);
    if let Some(n) = id_num {
        b.u(m, n);
    }
    if let Some(s) = id_sub {
        b.byte(m, b'-');
        b.u(m, s);
    }
    b.s(m, b"\",\"status\":\"final\",\"category\":[{\"coding\":[");
    write_coding(b, m, CAT_SYS, b"exam", b"Exam");
    b.s(m, b"]}],\"subject\":{\"reference\":\"resource:0\"}");
    if has_provider {
        b.s(m, b",\"performer\":[{\"reference\":\"resource:1\"}]");
    }
    b.s(m, b",\"effectiveDateTime\":\"");
    b.s(m, exam_date);
    b.byte(m, b'"');
}

#[inline(never)]
fn write_ucum_qty_tail<M: Mem>(b: &mut Buf, m: &mut M, unit: &[u8]) {
    b.s(m, b",\"unit\":\"");
    b.s(m, unit);
    b.s(m, b"\",\"system\":\"");
    b.s(m, UCUM);
    b.s(m, b"\",\"code\":\"");
    b.s(m, unit);
    b.s(m, b"\"}}");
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
    if !*first { b.byte(m, b','); }
    *first = false;
    b.s(m, b"{\"code\":{\"coding\":[");
    write_coding(b, m, CS, code, display);
    b.s(m, b"]},\"valueQuantity\":{\"value\":");
    b.u(m, val);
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
    if !*cf { b.byte(m, b','); }
    *cf = false;
    b.s(m, b"{\"code\":{\"coding\":[{\"system\":\"");
    b.s(m, CS);
    b.s(m, b"\",\"code\":\"");
    b.s(m, code_prefix);
    b.s(m, at(&SITE_CODES, site));
    b.s(m, b"\",\"display\":\"");
    b.s(m, disp_prefix);
    b.s(m, at(&SITE_DISPLAYS, site));
    b.s(m, b"\"}]},");
}

#[inline(never)]
pub fn emit_bundle<M: Mem>(m: &mut M, c: &Chart) -> R<&'static [u8]> {
    let mut b = Buf::new(m, 65536)?;
    let mut exam_date = [0u8; 10];
    fmt_date_since(c.exam_date_days as u32, EPOCH2000, &mut exam_date);
    let has_provider = c.provider_len > 0;
    let mut res_idx = 0u32;

    // Bundle header + Patient (resource:0)
    b.s(m, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\"");
    res_idx += 1;

    let has_name = c.family_len > 0 || c.given_count > 0;
    if !has_name && !c.has_birth_date {
        b.s(m, b",\"active\":true");
    } else {
        if has_name {
            b.s(m, b",\"name\":[{");
            let mut nf = true;
            if c.family_len > 0 {
                b.s(m, b"\"family\":");
                b.json_str(m, c.family.get(..c.family_len as usize).unwrap_or(&[]));
                nf = false;
            }
            if c.given_count > 0 {
                if !nf { b.byte(m, b','); }
                b.s(m, b"\"given\":[");
                for i in 0..(c.given_count as usize).min(MAX_GIVEN_COUNT) {
                    if i > 0 { b.byte(m, b','); }
                    let gl = at(&c.given_lens, i) as usize;
                    if let Some(g) = c.given.get(i) {
                        b.json_str(m, g.get(..gl).unwrap_or(&[]));
                    }
                }
                b.byte(m, b']');
            }
            b.s(m, b"}]");
        }
        if c.has_birth_date {
            let mut bd = [0u8; 10];
            fmt_date_since(c.birth_date_days, EPOCH1900, &mut bd);
            b.s(m, b",\"birthDate\":\"");
            b.s(m, &bd);
            b.byte(m, b'"');
        }
    }
    b.s(m, b"}}");

    // Optional Practitioner (resource:1)
    if has_provider {
        b.s(m, b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Practitioner\",\"id\":\"1\",\"name\":[{\"text\":");
        b.json_str(m, c.provider.get(..c.provider_len as usize).unwrap_or(&[]));
        b.s(m, b"}]}}");
        res_idx += 1;
    }

    // Deterministic zero-float Periodontal Summary
    let mut teeth_present = 0u64;
    let mut teeth_missing = 0u64;
    let mut teeth_implants = 0u64;
    let mut sites_probed = 0u64;
    let mut bop_sites = 0u64;
    let mut bop_eval = 0u64;
    let mut sites_ge4 = 0u64;
    let mut sites_ge6 = 0u64;
    let mut max_depth = 0u64;
    let mut active_caries_teeth = 0u64;

    for i in 0..32 {
        let t = at(&c.teeth, i);
        match t.status {
            ST_PRESENT => teeth_present += 1,
            ST_MISSING => teeth_missing += 1,
            ST_IMPLANT => teeth_implants += 1,
            _ => {}
        }
        if t.has_probing {
            for s in 0..6 {
                let mm = at(&t.probing, s) as u64;
                sites_probed += 1;
                if mm >= 4 { sites_ge4 += 1; }
                if mm >= 6 { sites_ge6 += 1; }
                if mm > max_depth { max_depth = mm; }
            }
        }
        if t.has_bop {
            bop_eval += 6;
            for s in 0..6 {
                if ((t.bop_mask >> s) & 1) != 0 {
                    bop_sites += 1;
                }
            }
        }
        if t.caries_mask != 0 {
            active_caries_teeth += 1;
        }
    }
    let bop_tenths = if bop_eval > 0 {
        (bop_sites * 1000 + bop_eval / 2) / bop_eval
    } else {
        0
    };

    // Periodontal Summary Observation (id: "perio-summary")
    write_obs_head(&mut b, m, &mut res_idx, b"perio-summary", None, None, has_provider, &exam_date);
    b.s(m, b",\"code\":{\"coding\":[");
    write_coding(&mut b, m, CS, b"perio-summary", b"Periodontal examination summary");
    b.s(m, b"],\"text\":\"Periodontal examination summary\"}");
    if c.note_len > 0 {
        b.s(m, b",\"note\":[{\"text\":");
        b.json_str(m, c.note.get(..c.note_len as usize).unwrap_or(&[]));
        b.s(m, b"}]");
    }
    b.s(m, b",\"component\":[");
    let mut sf = true;
    write_summary_comp_int(&mut b, m, &mut sf, b"teeth-present", b"Teeth present", teeth_present, b"{teeth}");
    write_summary_comp_int(&mut b, m, &mut sf, b"teeth-missing", b"Teeth missing", teeth_missing, b"{teeth}");
    write_summary_comp_int(&mut b, m, &mut sf, b"teeth-implants", b"Dental implants", teeth_implants, b"{teeth}");
    write_summary_comp_int(&mut b, m, &mut sf, b"sites-probed", b"Periodontal sites probed", sites_probed, b"{sites}");
    b.s(m, b",{\"code\":{\"coding\":[");
    write_coding(&mut b, m, CS, b"bop-percent", b"Bleeding on probing percentage");
    b.s(m, b"]},\"valueQuantity\":{\"value\":");
    b.tenths(m, bop_tenths);
    write_ucum_qty_tail(&mut b, m, b"%");
    write_summary_comp_int(&mut b, m, &mut sf, b"sites-ge-4mm", b"Probing sites >= 4 mm", sites_ge4, b"{sites}");
    write_summary_comp_int(&mut b, m, &mut sf, b"sites-ge-6mm", b"Probing sites >= 6 mm", sites_ge6, b"{sites}");
    write_summary_comp_int(&mut b, m, &mut sf, b"max-probing-depth", b"Maximum probing depth", max_depth, b"mm");
    write_summary_comp_int(&mut b, m, &mut sf, b"active-caries-teeth", b"Teeth with active caries", active_caries_teeth, b"{teeth}");
    b.s(m, b"]}}");

    // Per-tooth Observations (ordered Universal 1..32)
    for i in 0..32 {
        let t = at(&c.teeth, i);
        if t.status == ST_OMITTED {
            continue;
        }
        let Some(tm) = TEETH.get(i) else { continue };
        let u_num = tm.universal as u64;

        // 1. Tooth Status Observation (id: "tooth-<N>")
        let (st_code, st_disp) = status_code_display(t.status);
        write_obs_head(&mut b, m, &mut res_idx, b"tooth-", Some(u_num), None, has_provider, &exam_date);
        b.s(m, b",\"code\":{\"coding\":[");
        write_coding(&mut b, m, CS, b"tooth-status", b"Tooth status");
        b.s(m, b"],\"text\":\"Tooth status\"}");
        write_body_site(&mut b, m, tm);
        b.s(m, b",\"valueCodeableConcept\":{\"coding\":[");
        write_coding(&mut b, m, CS, st_code, st_disp);
        b.s(m, b"],\"text\":\"");
        b.s(m, st_disp);
        b.s(m, b"\"}}}");

        // 2. Periodontal Probing Depth Observation (id: "perio-<N>")
        if t.has_probing || t.has_margin || t.has_bop || t.mobility != 0 || t.furcation != 0 {
            write_obs_head(&mut b, m, &mut res_idx, b"perio-", Some(u_num), None, has_provider, &exam_date);
            b.s(m, b",\"code\":{\"coding\":[");
            write_coding(&mut b, m, SNOMED, b"736535008", b"Periodontal pocket depth");
            b.s(m, b"],\"text\":\"Periodontal examination\"}");
            write_body_site(&mut b, m, tm);
            b.s(m, b",\"component\":[");
            let mut cf = true;

            if t.has_probing {
                for s in 0..6 {
                    write_site_comp_head(&mut b, m, &mut cf, b"probing-", b"Periodontal pocket depth - ", s);
                    b.s(m, b"\"valueQuantity\":{\"value\":");
                    b.u(m, at(&t.probing, s) as u64);
                    write_ucum_qty_tail(&mut b, m, b"mm");
                }
            }
            if t.has_margin {
                for s in 0..6 {
                    write_site_comp_head(&mut b, m, &mut cf, b"margin-", b"Gingival margin - ", s);
                    b.s(m, b"\"valueQuantity\":{\"value\":");
                    b.i(m, at(&t.margin, s) as i64);
                    write_ucum_qty_tail(&mut b, m, b"mm");
                }
            }
            if t.has_bop {
                for s in 0..6 {
                    write_site_comp_head(&mut b, m, &mut cf, b"bop-", b"Bleeding on probing - ", s);
                    b.s(m, b"\"valueBoolean\":");
                    let bled = ((t.bop_mask >> s) & 1) != 0;
                    b.s(m, if bled { b"true}" } else { b"false}" });
                }
            }
            if t.mobility != 0 {
                if !cf { b.byte(m, b','); }
                cf = false;
                b.s(m, b"{\"code\":{\"coding\":[");
                write_coding(&mut b, m, CS, b"mobility", b"Tooth mobility (Miller grade)");
                b.s(m, b"]},\"valueInteger\":");
                b.u(m, (t.mobility - 1) as u64);
                b.byte(m, b'}');
            }
            if t.furcation != 0 {
                if !cf { b.byte(m, b','); }
                b.s(m, b"{\"code\":{\"coding\":[");
                write_coding(&mut b, m, CS, b"furcation", b"Furcation involvement grade");
                b.s(m, b"]},\"valueInteger\":");
                b.u(m, (t.furcation - 1) as u64);
                b.byte(m, b'}');
            }
            b.s(m, b"]}}");
        }

        // 3. Active Caries Observation (id: "caries-<N>")
        if t.caries_mask != 0 {
            write_obs_head(&mut b, m, &mut res_idx, b"caries-", Some(u_num), None, has_provider, &exam_date);
            b.s(m, b",\"code\":{\"coding\":[");
            write_coding(&mut b, m, SNOMED, b"80967001", b"Dental caries");
            b.s(m, b"],\"text\":\"Active dental caries\"}");
            write_body_site(&mut b, m, tm);
            write_surface_vcc(&mut b, m, t.caries_mask);
            b.s(m, b"}}");
        }

        // 4. Restoration Observations (id: "restoration-<N>-<idx>")
        for r_idx in 0..(t.rest_count as usize).min(MAX_RESTORATIONS) {
            let r = at(&t.restorations, r_idx);
            let (rc, rd) = rest_code_display(r.kind);
            write_obs_head(
                &mut b,
                m,
                &mut res_idx,
                b"restoration-",
                Some(u_num),
                Some(r_idx as u64),
                has_provider,
                &exam_date,
            );
            b.s(m, b",\"code\":{\"coding\":[");
            write_coding(&mut b, m, CS, rc, rd);
            b.s(m, b"],\"text\":\"");
            b.s(m, rd);
            b.s(m, b"\"}");
            write_body_site(&mut b, m, tm);
            if r.surfaces != 0 {
                write_surface_vcc(&mut b, m, r.surfaces);
            } else {
                b.s(m, b",\"valueCodeableConcept\":{\"coding\":[");
                write_coding(&mut b, m, CS, b"full-tooth", b"Whole tooth / unspecified surfaces");
                b.s(m, b"],\"text\":\"Whole tooth\"}");
            }
            b.s(m, b"}}");
        }
    }

    b.s(m, b"]}");
    b.into_slice()
}
