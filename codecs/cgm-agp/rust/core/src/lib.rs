//! `cgm-agp` v3 — Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`CgmInvariantHook`):** Dual-mode strict closed-profile (`shc2-cgm-agp-bundle`,
//!   verifying & eliding the 7 `codec-derived` ATTD AGP summaries + summary-only mode) AND
//!   100% open-world zero-coercion lossless mode (mixed `99504-3` + `41653-7` / `2339-0` / any resource).
//! - **Hook 2 (`CgmTermHook`):** Tier-1 THO 7.5.0 + tiny ~25-code CGM LOINC/UCUM local `TPK2` pack.
//! - **Hook 3:** Generic `damped-d2` + `stride-RLE` + `step-anchor` + `Act6F-Rng` from `shc2-fhir-engine`.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod hook;
pub mod stats;
pub mod tpk2_local;

use core::cell::OnceCell;
use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, EngineConfig, TerminologyPackHook, Tier1Assets,
    Tpk2Pack,
};

use crate::hook::CgmInvariantHook;
use crate::tpk2_local::build_cgm_tpk2;

static CGM_INVARIANT_HOOK: CgmInvariantHook = CgmInvariantHook;

const CGM_EXTRA_URL_PREFIXES: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-",
    "http://hl7.org/fhir/uv/cgm/StructureDefinition/",
    "https://lab.smarthealth.cards/CodeSystem/",
];

struct CgmTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for CgmTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        CGM_EXTRA_URL_PREFIXES
    }
}

/// Lazily cached CGM Tier-1 + local Tier-3 `TPK2` assets.
pub struct CgmAssets {
    pub tier1: Tier1Assets,
    local_tpk2: OnceCell<Tpk2Pack>,
}

impl Default for CgmAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl CgmAssets {
    pub const fn new() -> Self {
        Self {
            tier1: Tier1Assets::new(),
            local_tpk2: OnceCell::new(),
        }
    }

    pub fn local_pack(&self) -> shc2_fhir_engine::Result<&Tpk2Pack> {
        if let Some(p) = self.local_tpk2.get() {
            return Ok(p);
        }
        let pack = build_cgm_tpk2()?;
        let _ = self.local_tpk2.set(pack);
        Ok(self.local_tpk2.get().unwrap())
    }
}

fn make_config<'a>(term_hook: &'a CgmTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&CGM_INVARIANT_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &CgmAssets, inp: &[u8]) -> Out {
    let pack = match assets.local_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = CgmTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match encode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &CgmAssets, inp: &[u8]) -> Out {
    let pack = match assets.local_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = CgmTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;
    use shc2_codec_kit::mem::Pod;
    use shc2_fhir_engine::parse_json;

    struct TestMem {
        pos: usize,
    }

    impl TestMem {
        fn new() -> Self {
            Self { pos: 0 }
        }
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
    fn closed_profile_roundtrip_and_tamper_rejection() {
        let assets = CgmAssets::new();
        let mut m = TestMem::new();
        let inp = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle"]},"type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-patient"]}}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","id":"g-0","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading"]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"laboratory","display":"Laboratory"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"99504-3","display":"Glucose [Mass/volume] in Interstitial fluid"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-05-01T08:00:00-05:00","valueQuantity":{"value":100,"unit":"mg/dl","system":"http://unitsofmeasure.org","code":"mg/dL"}}},{"fullUrl":"resource:2","resource":{"resourceType":"Observation","id":"g-1","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading"]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"laboratory","display":"Laboratory"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"99504-3","display":"Glucose [Mass/volume] in Interstitial fluid"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-05-01T08:05:00-05:00","valueQuantity":{"value":110,"unit":"mg/dl","system":"http://unitsofmeasure.org","code":"mg/dL"}}}]}}"#;

        let enc = encode(&mut m, &assets, inp);
        assert_eq!(enc.status, St::Ok as u32);
        let dec = decode(&mut m, &assets, enc.data);
        assert_eq!(dec.status, St::Ok as u32);

        // Decoded bundle has 1 Patient + 7 derived summaries + 2 readings = 10 entries
        let dec_json = parse_json(dec.data).unwrap();
        let entries = dec_json
            .get("bundle")
            .unwrap()
            .get("entry")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(entries.len(), 10);

        // Bit-for-bit idempotent re-encode
        let reenc = encode(&mut m, &assets, dec.data);
        assert_eq!(reenc.status, St::Ok as u32);
        assert_eq!(reenc.data, enc.data);

        // Tamper mean glucose 105 -> 150 must fail MALFORMED
        let dec_str = core::str::from_utf8(dec.data).unwrap();
        let tampered = dec_str.replace("\"value\":105,", "\"value\":150,");
        assert_ne!(tampered, dec_str);
        let bad = encode(&mut m, &assets, tampered.as_bytes());
        assert_eq!(bad.status, St::Malformed as u32);
    }

    #[test]
    fn open_world_zero_coercion_mixed_interstitial_and_capillary() {
        let assets = CgmAssets::new();
        let mut m = TestMem::new();
        let mixed = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"Patient/p1","resource":{"resourceType":"Patient","id":"p1"}},{"fullUrl":"Observation/cgm1","resource":{"resourceType":"Observation","id":"cgm1","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"99504-3","display":"Glucose [Mass/volume] in Interstitial fluid"}]},"subject":{"reference":"Patient/p1"},"effectiveDateTime":"2026-05-01T08:00:00Z","valueQuantity":{"value":110,"unit":"mg/dL","system":"http://unitsofmeasure.org","code":"mg/dL"}}},{"fullUrl":"Observation/bgm1","resource":{"resourceType":"Observation","id":"bgm1","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"41653-7","display":"Glucose [Mass/volume] in Capillary blood by Glucometer"}]},"subject":{"reference":"Patient/p1"},"effectiveDateTime":"2026-05-01T08:02:00Z","valueQuantity":{"value":250,"unit":"mg/dL","system":"http://unitsofmeasure.org","code":"mg/dL"}}}]}}"#;

        let enc = encode(&mut m, &assets, mixed);
        assert_eq!(enc.status, St::Ok as u32);
        let dec = decode(&mut m, &assets, enc.data);
        assert_eq!(dec.status, St::Ok as u32);

        let orig = parse_json(mixed).unwrap();
        let back = parse_json(dec.data).unwrap();
        assert!(json_eq_unordered(&orig, &back));
        // Bit-for-bit idempotent re-encode
        let reenc = encode(&mut m, &assets, dec.data);
        assert_eq!(reenc.status, St::Ok as u32);
        assert_eq!(reenc.data, enc.data);
    }

    fn json_eq_unordered(a: &shc2_fhir_engine::JsonValue, b: &shc2_fhir_engine::JsonValue) -> bool {
        use shc2_fhir_engine::JsonValue;
        match (a, b) {
            (JsonValue::Array(aa), JsonValue::Array(bb)) => {
                aa.len() == bb.len() && aa.iter().zip(bb.iter()).all(|(x, y)| json_eq_unordered(x, y))
            }
            (JsonValue::Object(ao), JsonValue::Object(bo)) => {
                ao.len() == bo.len()
                    && ao
                        .iter()
                        .all(|(k, v)| b.get(k).is_some_and(|bv| json_eq_unordered(v, bv)))
            }
            _ => a == b,
        }
    }
}
