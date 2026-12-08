//! Dual-mode v3 dispatcher for `cycle-log`:
//!
//! 1. **Canonical Closed-Profile Mode (`0x00..=0xBF`, `0xC0`, `0xC1`):**
//!    Dispatches directly to `cycle_log_v2_core` (KT range coder + Deflate32k string pool),
//!    preserving 100% byte-identical wire output for all canonical `cycle-log` records,
//!    `{ shlink }` (`0xC0`), `{ bundle, shlink }` (`0xC1`), `cycle-log-tools.wasm`, and
//!    the `/lab/`, `/explain/`, `/import/` pages.
//! 2. **Open-World Zero-Coercion Mode (lead byte `0xC2`):**
//!    Dispatches non-cycle-log FHIR R4 Bundles to `shc2-fhir-engine` + `CycleLogTermHook`
//!    (100% lossless zero-coercion round-trip) prefixed by lead byte `0xC2`.
//! 3. **Reserved (`0xC3..=0xFF`):**
//!    Rejected as `UNSUPPORTED` by `cycle_log_v2_core::decode`.

#![forbid(unsafe_code)]

use alloc::vec;
use alloc::vec::Vec;
use core::cell::OnceCell;

use cycle_log_v2_core::vocab::{
    BUILTIN_CONDS, BUILTIN_MEDS, BUILTIN_SYMPTOMS, COND_STATUS_NAMES, CS_V2, ENERGY_CODES,
    EXCLUDE_REASON_CODES, FLOW_CODES, INTERVAL_PAIRS, MOOD_CODES, MUCUS_CODES, OBS_CODES,
    PROCEDURE_CODES, Q0_ANS, Q3_ANS, Q4_ANS, QUESTION_LOINC, SYS_COND_CLIN, SYS_LOINC,
    SYS_OBS_CAT, SYS_OBS_VAL, SYS_SCT,
};
use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::tpk2::{
    Tpk2Pack, TPK2_DISP_NONE, TPK2_DISP_PT_ONLY, TPK2_FORMAT_VERSION, TPK2_HEADER_SIZE,
    TPK2_MAGIC, TPK2_SYS_DIR_ENTRY_SIZE,
};
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, parse_json, EngineConfig, JsonValue, Result,
    TerminologyPackHook, Tier1Assets,
};

/// Lead byte introducing an open-world `shc2-fhir-engine` v3 payload.
pub const HDR_OPEN_WORLD: u8 = 0xC2;

const SHC2_CYCLE_LOG_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle";
const LEGACY_CYCLE_LOG_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle";

const CYCLE_LOG_DOMAIN_URIS: &[&str] = &[
    CS_V2,
    SYS_OBS_VAL,
    SYS_OBS_CAT,
    SYS_COND_CLIN,
];

const CYCLE_LOG_DOMAIN_PREFIXES: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-",
    "https://lab.smarthealth.cards/StructureDefinition/cycle-log-",
];

fn push_uvar(out: &mut Vec<u8>, mut v: usize) {
    loop {
        let mut b = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
        }
        out.push(b);
        if v == 0 {
            break;
        }
    }
}

fn push_u16_le(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn push_u32_le(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn build_local_tpk2(
    pack_name: &str,
    pack_version: &str,
    systems: &[(&str, Vec<(&str, &str)>)],
) -> Result<Tpk2Pack> {
    let block_size: u16 = 64;
    let mut sys_sorted: Vec<(&str, Vec<(&str, &str)>)> = Vec::with_capacity(systems.len());
    for (uri, entries) in systems {
        let mut list: Vec<(&str, &str)> = entries.clone();
        list.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        list.dedup_by(|a, b| a.0 == b.0);
        sys_sorted.push((*uri, list));
    }
    sys_sorted.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));

    let mut total_concepts = 0u32;
    for (_, list) in &sys_sorted {
        total_concepts += list.len() as u32;
    }

    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    buf.resize(TPK2_HEADER_SIZE, 0);

    push_uvar(&mut buf, pack_name.len());
    buf.extend_from_slice(pack_name.as_bytes());
    push_uvar(&mut buf, pack_version.len());
    buf.extend_from_slice(pack_version.as_bytes());

    let sys_count = sys_sorted.len();
    let systems_dir_off = buf.len();
    buf.resize(systems_dir_off + sys_count * TPK2_SYS_DIR_ENTRY_SIZE, 0);

    let uri_order_off = buf.len();
    for sid in 0..sys_count {
        push_u32_le(&mut buf, sid as u32);
    }

    let mut base_ordinal = 0u32;
    for (sid, (uri, list)) in sys_sorted.iter().enumerate() {
        let uri_off = buf.len() as u32;
        let uri_len = uri.len() as u16;
        buf.extend_from_slice(uri.as_bytes());

        let concept_count = list.len() as u32;
        let bs = block_size as usize;
        let block_count = if list.is_empty() {
            0
        } else {
            list.len().div_ceil(bs)
        } as u32;

        let block_offsets_off = buf.len() as u32;
        buf.resize(buf.len() + (block_count as usize) * 4, 0);
        let block_data_off = buf.len() as u32;

        for blk in 0..(block_count as usize) {
            let rel = (buf.len() as u32) - block_data_off;
            let bo_pos = (block_offsets_off as usize) + blk * 4;
            buf[bo_pos..bo_pos + 4].copy_from_slice(&rel.to_le_bytes());

            let start = blk * bs;
            let end = (start + bs).min(list.len());
            let slice = &list[start..end];

            let mut prev: &[u8] = &[];
            for &(code, _) in slice {
                let cb = code.as_bytes();
                let mut shared = 0usize;
                let max_shared = prev.len().min(cb.len()).min(255);
                while shared < max_shared && prev[shared] == cb[shared] {
                    shared += 1;
                }
                let suf = &cb[shared..];
                buf.push(shared as u8);
                push_uvar(&mut buf, suf.len());
                buf.extend_from_slice(suf);
                prev = cb;
            }
            for &(_, disp) in slice {
                if disp.is_empty() {
                    buf.push(TPK2_DISP_NONE);
                } else {
                    buf.push(TPK2_DISP_PT_ONLY);
                    push_uvar(&mut buf, disp.len());
                    buf.extend_from_slice(disp.as_bytes());
                }
            }
        }

        let dir_pos = systems_dir_off + sid * TPK2_SYS_DIR_ENTRY_SIZE;
        let mut entry = Vec::with_capacity(TPK2_SYS_DIR_ENTRY_SIZE);
        push_u32_le(&mut entry, uri_off);
        push_u16_le(&mut entry, uri_len);
        push_u16_le(&mut entry, 0);
        push_u32_le(&mut entry, base_ordinal);
        push_u32_le(&mut entry, concept_count);
        push_u32_le(&mut entry, block_count);
        push_u32_le(&mut entry, block_offsets_off);
        push_u32_le(&mut entry, block_data_off);
        buf[dir_pos..dir_pos + TPK2_SYS_DIR_ENTRY_SIZE].copy_from_slice(&entry);

        base_ordinal += concept_count;
    }

    buf[0..4].copy_from_slice(TPK2_MAGIC);
    buf[4] = TPK2_FORMAT_VERSION;
    buf[5] = 0;
    buf[6..8].copy_from_slice(&block_size.to_le_bytes());
    buf[8..12].copy_from_slice(&(sys_count as u32).to_le_bytes());
    buf[12..16].copy_from_slice(&total_concepts.to_le_bytes());
    buf[16..20].copy_from_slice(&(systems_dir_off as u32).to_le_bytes());
    buf[20..24].copy_from_slice(&(uri_order_off as u32).to_le_bytes());

    Tpk2Pack::from_bytes(buf)
}

fn build_cycle_log_tpk2() -> Result<Tpk2Pack> {
    let bd = |sys: &str, code: &str| cycle_log_v2_core::vocab::builtin_display(sys.as_bytes(), code.as_bytes()).unwrap_or("");
    let mut cied_local: Vec<(&str, &str)> = vec![
        ("reading-excluded", bd(CS_V2, "reading-excluded")),
        ("reading-exclusion-reason", bd(CS_V2, "reading-exclusion-reason")),
        ("estrogen-surge", bd(CS_V2, "estrogen-surge")),
        ("no-sexual-intercourse", bd(CS_V2, "no-sexual-intercourse")),
        ("hot-flash", bd(CS_V2, "hot-flash")),
    ];
    let mut loincs: Vec<(&str, &str)> = vec![
        ("85354-9", "Blood pressure panel with all children optional"),
        ("8480-6", "Systolic blood pressure"),
        ("8462-4", "Diastolic blood pressure"),
        ("8867-4", "Heart rate"),
        ("8310-5", "Body temperature"),
        ("29463-7", "Body weight"),
    ];
    let mut snomeds: Vec<(&str, &str)> = vec![
        ("260385009", bd(SYS_SCT, "260385009")),
        ("10828004", bd(SYS_SCT, "10828004")),
        ("82334004", bd(SYS_SCT, "82334004")),
        ("63537005", bd(SYS_SCT, "63537005")),
        ("2314005", bd(SYS_SCT, "2314005")),
        ("70256003", bd(SYS_SCT, "70256003")),
    ];

    for &(sys, code, disp) in &OBS_CODES {
        let d = disp.unwrap_or_else(|| bd(sys, code));
        if sys == CS_V2 {
            cied_local.push((code, d));
        } else if sys == SYS_LOINC {
            loincs.push((code, d));
        } else if sys == SYS_SCT {
            snomeds.push((code, d));
        }
    }
    for &c in &FLOW_CODES {
        cied_local.push((c, bd(CS_V2, c)));
    }
    for &c in &MUCUS_CODES {
        cied_local.push((c, bd(CS_V2, c)));
    }
    for &c in &MOOD_CODES {
        cied_local.push((c, bd(CS_V2, c)));
    }
    for &c in &ENERGY_CODES {
        cied_local.push((c, bd(CS_V2, c)));
    }
    for &(_, c) in &EXCLUDE_REASON_CODES {
        cied_local.push((c, bd(CS_V2, c)));
    }
    for &(sys, code) in &BUILTIN_SYMPTOMS {
        if sys == SYS_SCT {
            snomeds.push((code, bd(SYS_SCT, code)));
        } else if sys == CS_V2 {
            cied_local.push((code, bd(CS_V2, code)));
        }
    }
    for &c in &BUILTIN_MEDS {
        snomeds.push((c, bd(SYS_SCT, c)));
    }
    for &c in &BUILTIN_CONDS {
        snomeds.push((c, bd(SYS_SCT, c)));
    }
    for &c in &PROCEDURE_CODES {
        snomeds.push((c, bd(SYS_SCT, c)));
    }
    for &(q, a) in &INTERVAL_PAIRS {
        loincs.push((q, bd(SYS_LOINC, q)));
        loincs.push((a, bd(SYS_LOINC, a)));
    }
    for &q in &QUESTION_LOINC {
        loincs.push((q, bd(SYS_LOINC, q)));
    }
    for &(_, a) in Q0_ANS.iter().chain(Q3_ANS.iter()).chain(Q4_ANS.iter()) {
        loincs.push((a, bd(SYS_LOINC, a)));
    }

    let cond_clin: Vec<(&str, &str)> = COND_STATUS_NAMES
        .iter()
        .map(|&c| (c, cycle_log_v2_core::vocab::cond_status_display(c.as_bytes()).unwrap_or("")))
        .collect();

    build_local_tpk2(
        "shc2-cycle-log-local",
        "3.0.0",
        &[
            (CS_V2, cied_local),
            (SYS_LOINC, loincs),
            (SYS_SCT, snomeds),
            (
                SYS_OBS_CAT,
                vec![
                    ("vital-signs", "Vital Signs"),
                    ("laboratory", "Laboratory"),
                    ("procedure", "Procedure"),
                    ("exam", "Exam"),
                    ("survey", "Survey"),
                ],
            ),
            (SYS_COND_CLIN, cond_clin),
            (SYS_OBS_VAL, vec![("SUBSETTED", "subsetted")]),
        ],
    )
}

/// Lazily initialized Tier-1 + `cycle-log` open-world terminology assets.
/// Untouched on the canonical closed-profile KT-range-coder fast path!
pub struct CycleLogAssets {
    pub tier1: Tier1Assets,
    domain_pack: OnceCell<Tpk2Pack>,
}

impl Default for CycleLogAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl CycleLogAssets {
    pub const fn new() -> Self {
        Self {
            tier1: Tier1Assets::new(),
            domain_pack: OnceCell::new(),
        }
    }

    pub fn domain_pack(&self) -> Result<&Tpk2Pack> {
        if let Some(p) = self.domain_pack.get() {
            return Ok(p);
        }
        let pack = build_cycle_log_tpk2()?;
        let _ = self.domain_pack.set(pack);
        Ok(self.domain_pack.get().unwrap())
    }
}

struct CycleLogTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for CycleLogTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        CYCLE_LOG_DOMAIN_URIS
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        CYCLE_LOG_DOMAIN_PREFIXES
    }
}

fn make_open_world_config<'a>(term_hook: &'a CycleLogTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: None,
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

fn has_dup_keys(v: &JsonValue, depth: usize) -> bool {
    if depth > 64 {
        return true;
    }
    match v {
        JsonValue::Array(arr) => arr.iter().any(|x| has_dup_keys(x, depth + 1)),
        JsonValue::Object(entries) => {
            for (i, (k, val)) in entries.iter().enumerate() {
                if entries[..i].iter().any(|(pk, _)| pk == k) {
                    return true;
                }
                if has_dup_keys(val, depth + 1) {
                    return true;
                }
            }
            false
        }
        _ => false,
    }
}

fn is_closed_cycle_log_profile(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| {
            arr.iter().any(|u| {
                matches!(
                    u.as_str(),
                    Some(SHC2_CYCLE_LOG_PROFILE) | Some(LEGACY_CYCLE_LOG_PROFILE)
                )
            })
        })
}

/// True iff `bundle` has no explicit `meta.profile`, starts with the canonical anonymous
/// `cycle-log` Patient (`fullUrl: "resource:0"`, `resourceType: "Patient"`, `id: "0"`),
/// and contains only closed-profile `cycle-log` resource types — indicating a malformed
/// closed-profile `cycle-log` attempt rather than an open-world FHIR R4 bundle.
fn looks_like_malformed_closed_cycle_log(bundle: &JsonValue) -> bool {
    if bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .is_some()
    {
        return false;
    }
    let Some(entries) = bundle.get("entry").and_then(|e| e.as_array()) else {
        return false;
    };
    let Some(e0) = entries.first() else {
        return false;
    };
    if e0.get("fullUrl").and_then(|x| x.as_str()) != Some("resource:0") {
        return false;
    }
    let Some(r0) = e0.get("resource") else {
        return false;
    };
    if r0.get("resourceType").and_then(|x| x.as_str()) != Some("Patient") {
        return false;
    }
    let pat_is_closed = match r0.get("id") {
        Some(idv) => idv.as_str() == Some("0"),
        None => {
            // Canonical named cycle-log Patient carries no id and only closed keys (resourceType, name, birthDate)
            r0.as_object().is_some_and(|obj| {
                obj.iter()
                    .all(|(k, _)| matches!(k.as_str(), "resourceType" | "name" | "birthDate"))
            })
        }
    };
    if !pat_is_closed {
        return false;
    }
    entries.iter().all(|e| {
        let Some(r) = e.get("resource") else {
            return false;
        };
        if r.get("extension").is_some()
            || r.get("modifierExtension").is_some()
            || r.get("contained").is_some()
        {
            return false;
        }
        matches!(
            r.get("resourceType").and_then(|x| x.as_str()),
            Some("Patient" | "Device" | "Observation" | "Condition" | "Procedure" | "MedicationStatement")
        )
    })
}

/// Determine whether an input that failed `cycle_log_v2_core::encode` with `MALFORMED`
/// should be dispatched to the v3 open-world zero-coercion `shc2-fhir-engine` path (`0xC2`).
fn should_dispatch_open_world(inp: &[u8]) -> bool {
    let Ok(root) = parse_json(inp) else {
        return false;
    };
    if has_dup_keys(&root, 0) {
        return false;
    }
    let Some(root_entries) = root.as_object() else {
        return false;
    };
    let mut bundle_val: Option<&JsonValue> = None;
    for (k, v) in root_entries {
        if k == "bundle" {
            if !matches!(v, JsonValue::Null) {
                bundle_val = Some(v);
            }
        } else if k != "shlink" {
            return false;
        }
    }
    let Some(bundle) = bundle_val else {
        return false;
    };
    if bundle.get("resourceType").and_then(|x| x.as_str()) != Some("Bundle") {
        return false;
    }
    if is_closed_cycle_log_profile(bundle) || looks_like_malformed_closed_cycle_log(bundle) {
        return false;
    }
    true
}

fn copy_to_arena<M: Mem>(m: &mut M, data: &[u8]) -> Out {
    match alloc::<M, u8>(m, data.len()) {
        Ok(dst) => {
            dst.copy_from_slice(data);
            Out {
                status: St::Ok as u32,
                data: dst,
            }
        }
        Err(e) => fail(m, e),
    }
}

/// Dual-mode `shc_encode`:
/// - Valid closed-profile `cycle-log` inputs & `{ shlink }` only -> byte-identical KT-range-coder.
/// - Invalid closed-profile `cycle-log` inputs & oversized (`LIMIT`) cards -> exact `cycle_log_v2_core` error.
/// - Open-world FHIR R4 Bundles -> `0xC2 || shc2_fhir_engine::encode_card_envelope` (100% lossless).
pub fn encode_dual<M: Mem>(mem: &mut M, assets: &CycleLogAssets, inp: &[u8]) -> Out {
    let closed_out = cycle_log_v2_core::encode(mem, inp);
    if closed_out.status == St::Ok as u32 || closed_out.status == St::Limit as u32 {
        return closed_out;
    }
    if !should_dispatch_open_world(inp) {
        return closed_out;
    }

    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(mem, e.to_kit_error()),
    };
    let term_hook = CycleLogTermHook { packs: [pack] };
    let cfg = make_open_world_config(&term_hook);
    match encode_card_envelope(mem, &assets.tier1, &cfg, inp) {
        Ok(engine_wire) => {
            let mut framed = Vec::with_capacity(1 + engine_wire.len());
            framed.push(HDR_OPEN_WORLD);
            framed.extend_from_slice(&engine_wire);
            copy_to_arena(mem, &framed)
        }
        Err(e) => fail(mem, e.to_kit_error()),
    }
}

/// Dual-mode `shc_decode`:
/// - Lead byte `0xC2` -> `shc2_fhir_engine::decode_card_envelope(&inp[1..])` (100% lossless).
/// - All other lead bytes (`0x00..=0xBF`, `0xC0`, `0xC1`, `0xC3..=0xFF`) -> `cycle_log_v2_core::decode`.
pub fn decode_dual<M: Mem>(mem: &mut M, assets: &CycleLogAssets, inp: &[u8]) -> Out {
    if inp.first() == Some(&HDR_OPEN_WORLD) {
        if inp.len() < 2 {
            return fail(mem, shc2_codec_kit::malformed("truncated 0xC2 open-world payload"));
        }
        let pack = match assets.domain_pack() {
            Ok(p) => p,
            Err(e) => return fail(mem, e.to_kit_error()),
        };
        let term_hook = CycleLogTermHook { packs: [pack] };
        let cfg = make_open_world_config(&term_hook);
        return match decode_card_envelope(mem, &assets.tier1, &cfg, &inp[1..]) {
            Ok(json) => copy_to_arena(mem, &json),
            Err(e) => fail(mem, e.to_kit_error()),
        };
    }
    cycle_log_v2_core::decode(mem, inp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use shc2_codec_kit::mem::Pod;

    struct TestMem {
        pos: usize,
    }

    impl Mem for TestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            let v = vec![T::default(); n];
            self.pos += n * core::mem::size_of::<T>();
            Some(alloc::boxed::Box::leak(v.into_boxed_slice()))
        }

        fn used(&self) -> usize {
            self.pos
        }
    }

    #[test]
    fn closed_profile_matches_v2_core_byte_for_byte() {
        let assets = CycleLogAssets::new();
        let closed = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"menstrual-bleeding","display":"Menstrual bleeding"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-03-01","valueBoolean":true}}]}}"#;
        let mut m1 = TestMem { pos: 0 };
        let mut m2 = TestMem { pos: 0 };
        let v2_out = cycle_log_v2_core::encode(&mut m1, closed);
        let v3_out = encode_dual(&mut m2, &assets, closed);
        assert_eq!(v2_out.status, St::Ok as u32);
        assert_eq!(v3_out.status, St::Ok as u32);
        assert_eq!(v2_out.data, v3_out.data);
        assert_ne!(v3_out.data.first(), Some(&HDR_OPEN_WORLD));

        let dec = decode_dual(&mut m2, &assets, v3_out.data);
        assert_eq!(dec.status, St::Ok as u32);
        assert_eq!(dec.data, closed);
    }

    fn json_eq(a: &JsonValue, b: &JsonValue) -> bool {
        match (a, b) {
            (JsonValue::Null, JsonValue::Null) => true,
            (JsonValue::Bool(x), JsonValue::Bool(y)) => x == y,
            (JsonValue::Number(x), JsonValue::Number(y)) => x == y,
            (JsonValue::String(x), JsonValue::String(y)) => x == y,
            (JsonValue::Array(x), JsonValue::Array(y)) => {
                x.len() == y.len() && x.iter().zip(y.iter()).all(|(u, v)| json_eq(u, v))
            }
            (JsonValue::Object(x), JsonValue::Object(y)) => {
                x.len() == y.len()
                    && x.iter()
                        .all(|(k, v)| y.iter().find(|(yk, _)| yk == k).is_some_and(|(_, yv)| json_eq(v, yv)))
            }
            _ => false,
        }
    }

    #[test]
    fn open_world_bundle_uses_0xc2_and_roundtrips_verbatim() {
        let assets = CycleLogAssets::new();
        let open_world = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-1","name":[{"family":"Chen","given":["Mei"]}],"birthDate":"1992-07-14"}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"Observation","id":"obs-hba1c","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"laboratory","display":"Laboratory"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"4548-4","display":"Hemoglobin A1c/Hemoglobin.total in Blood"}]},"subject":{"reference":"Patient/pat-1"},"effectiveDateTime":"2026-03-10","valueQuantity":{"value":5.4,"unit":"%","system":"http://unitsofmeasure.org","code":"%"}}},{"fullUrl":"urn:uuid:33333333-3333-4333-8333-333333333333","resource":{"resourceType":"Condition","id":"cond-1","clinicalStatus":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-clinical","code":"active"}]},"verificationStatus":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-ver-status","code":"confirmed"}]},"code":{"coding":[{"system":"http://snomed.info/sct","code":"44054006","display":"Diabetes mellitus type 2"}]},"subject":{"reference":"Patient/pat-1"}}}]}}"#;
        let mut m = TestMem { pos: 0 };
        let enc = encode_dual(&mut m, &assets, open_world);
        assert_eq!(
            enc.status,
            St::Ok as u32,
            "open-world encode failed: {}",
            core::str::from_utf8(enc.data).unwrap_or("?")
        );
        assert_eq!(enc.data.first(), Some(&HDR_OPEN_WORLD));
        let dec = decode_dual(&mut m, &assets, enc.data);
        assert_eq!(dec.status, St::Ok as u32);
        assert!(json_eq(&parse_json(dec.data).unwrap(), &parse_json(open_world).unwrap()));
    }

    #[test]
    fn reserved_headers_and_malformed_closed_profile_rejected() {
        let assets = CycleLogAssets::new();
        let mut m = TestMem { pos: 0 };
        for h in [0xC3u8, 0xD0, 0xFF] {
            let d = decode_dual(&mut m, &assets, &[h, 0x00]);
            assert_eq!(d.status, St::Unsupported as u32);
        }
        assert_eq!(
            decode_dual(&mut m, &assets, &[0xC2, 0x00]).status,
            St::Malformed as u32
        );
        // Malformed closed-profile attempt (Patient with telecom) must stay MALFORMED
        let bad_closed = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","telecom":[{"system":"phone","value":"555-0100"}]}}]}}"#;
        assert_eq!(
            encode_dual(&mut m, &assets, bad_closed).status,
            St::Malformed as u32
        );
    }
}
