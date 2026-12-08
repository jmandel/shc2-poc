//! `ecg-strip` v3 — Clean 3-Hook Pocket Card over `shc2-fhir-engine` (`EinthovenLeadHook` Proof!).
//!
//! Strictly `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`EcgInvariantHook`):** Dual-mode strict closed-profile (`shc2-ecg-strip-bundle`,
//!   verifying & eliding `codec-derived` Einthoven/Goldberger limb leads) AND 100% open-world
//!   zero-coercion lossless mode (arbitrary upstream 1-lead, 6-lead, and 12-lead ECG bundles!).
//! - **Hook 2 (`EcgTermHook`):** Tier-1 THO 7.5.0 + tiny ~35-code ECG MDC/LOINC/SNOMED `TPK2` pack.
//! - **Hook 3 (`EinthovenLeadHook`):** 15-LOC cross-lead integer predictor (`III = II - I`,
//!   `aVR = -(I+II)/2`, `aVL = (2*I-II)/2`, `aVF = (2*II-I)/2`, exact integer residuals) + `Act6F-Rng`!

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod einthoven;
pub mod hook;
pub mod tpk2_local;

use core::cell::OnceCell;
use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, ColumnPredictorHook, EngineConfig,
    TerminologyPackHook, Tier1Assets, Tpk2Pack,
};

use crate::einthoven::EinthovenLeadHook;
use crate::hook::EcgInvariantHook;
use crate::tpk2_local::build_ecg_tpk2;

static ECG_INVARIANT_HOOK: EcgInvariantHook = EcgInvariantHook;
static EINTHOVEN_HOOK: EinthovenLeadHook = EinthovenLeadHook;

const ECG_EXTRA_URL_PREFIXES: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-",
    "urn:iso:std:iso:11073:",
    "https://lab.smarthealth.cards/CodeSystem/",
];

struct EcgTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for EcgTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        ECG_EXTRA_URL_PREFIXES
    }
}

/// Lazily cached ECG Tier-1 + local Tier-3 `TPK2` assets.
pub struct EcgAssets {
    pub tier1: Tier1Assets,
    local_tpk2: OnceCell<Tpk2Pack>,
}

impl Default for EcgAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl EcgAssets {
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
        let pack = build_ecg_tpk2()?;
        let _ = self.local_tpk2.set(pack);
        Ok(self.local_tpk2.get().unwrap())
    }
}

fn make_config<'a>(
    term_hook: &'a EcgTermHook<'a>,
    predictor_hooks: &'a [&'a dyn ColumnPredictorHook],
) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&ECG_INVARIANT_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks,
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &EcgAssets, inp: &[u8]) -> Out {
    let pack = match assets.local_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = EcgTermHook { packs: [pack] };
    let pred_hooks: [&dyn ColumnPredictorHook; 1] = [&EINTHOVEN_HOOK];
    let cfg = make_config(&term_hook, &pred_hooks);
    match encode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &EcgAssets, inp: &[u8]) -> Out {
    let pack = match assets.local_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = EcgTermHook { packs: [pack] };
    let pred_hooks: [&dyn ColumnPredictorHook; 1] = [&EINTHOVEN_HOOK];
    let cfg = make_config(&term_hook, &pred_hooks);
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
    use shc2_fhir_engine::{parse_json, JsonValue};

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

    fn json_eq_unordered(a: &JsonValue, b: &JsonValue) -> bool {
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

    #[test]
    fn einthoven_hook_exact_and_noisy_residuals() {
        let l1 = [0i64, 10, 40, -20, 5, 0, -15, 80];
        let l2 = [0i64, 15, 65, -30, 12, 2, -22, 110];
        let prev: [&[i64]; 2] = [&l1, &l2];
        // Lead III with +/-1 ADC quantization jitter
        let l3_noisy: alloc::vec::Vec<i64> = l1
            .iter()
            .zip(l2.iter())
            .enumerate()
            .map(|(i, (&a, &b))| (b - a) + if i % 3 == 0 { 1 } else { 0 })
            .collect();
        let (tag, res) = EINTHOVEN_HOOK.encode(&l3_noisy, &prev).unwrap();
        assert_eq!(tag, 1);
        let back = EINTHOVEN_HOOK.decode(tag, &res, &prev).unwrap();
        assert_eq!(back, l3_noisy);
    }

    #[test]
    fn open_world_6lead_with_einthoven_hook_lossless() {
        let assets = EcgAssets::new();
        let mut m = TestMem::new();
        // Open-world bundle (no shc2-ecg-strip-bundle profile) with I, II, III (slightly noisy) + extra Condition
        let inp = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"Patient/p1","resource":{"resourceType":"Patient","id":"p1"}},{"fullUrl":"Observation/l1","resource":{"resourceType":"Observation","id":"l1","status":"final","code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131329","display":"MDC_ECG_ELEC_POTL_I"}]},"subject":{"reference":"Patient/p1"},"valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.005,"dimensions":1,"data":"0 10 25 60 -15 4 0 -5 12 30 70 -18 5 0"}}},{"fullUrl":"Observation/l2","resource":{"resourceType":"Observation","id":"l2","status":"final","code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131330","display":"MDC_ECG_ELEC_POTL_II"}]},"subject":{"reference":"Patient/p1"},"valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.005,"dimensions":1,"data":"0 16 40 95 -25 6 1 -8 18 45 105 -28 8 1"}}},{"fullUrl":"Observation/l3","resource":{"resourceType":"Observation","id":"l3","status":"final","code":{"coding":[{"system":"urn:iso:std:iso:11073:10101","code":"131389","display":"MDC_ECG_ELEC_POTL_III"}]},"subject":{"reference":"Patient/p1"},"valueSampledData":{"origin":{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"},"period":4,"factor":0.005,"dimensions":1,"data":"0 6 15 35 -10 2 1 -3 6 15 36 -10 3 1"}}},{"fullUrl":"Condition/c1","resource":{"resourceType":"Condition","id":"c1","subject":{"reference":"Patient/p1"},"code":{"text":"Palpitations"}}}]}}"#;

        let enc = encode(&mut m, &assets, inp);
        assert_eq!(enc.status, St::Ok as u32);
        let dec = decode(&mut m, &assets, enc.data);
        assert_eq!(dec.status, St::Ok as u32);
        assert!(json_eq_unordered(
            &parse_json(inp).unwrap(),
            &parse_json(dec.data).unwrap()
        ));
    }
}
