//! `bp-smbp` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`BpSmbpInvariantHook`)**: Dual-mode strict closed-profile validator +
//!   flat-tuple `SampledData` FHIR projection (eliding profile scaffolding & deterministically
//!   re-derived CardX SMBP averages and ACC/AHA 2017 category), with 100% open-world
//!   zero-coercion lossless fallback.
//! - **Hook 2 (`BpSmbpTermHook`)**: Pure-Rust domain-local `TPK2` v2 pack (~55 CardX HTN /
//!   SMBP / LOINC / UCUM / SNOMED / PHD concepts) + domain exact URIs & URL prefixes ahead
//!   of Tier-1 HL7 Core + THO 7.5.0.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod hook;
pub mod tpk2_local;

use core::cell::OnceCell;

use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, EngineConfig, Result, TerminologyPackHook,
    Tier1Assets, Tpk2Pack,
};

use crate::hook::BpSmbpInvariantHook;
use crate::tpk2_local::build_bp_smbp_tpk2;

const BP_DOMAIN_URIS: &[&str] = &[
    "https://lab.smarthealth.cards/CodeSystem/bp-smbp",
    "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
    "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt",
    "urn:iso:std:iso:11073:10101",
    "http://terminology.hl7.org/CodeSystem/observation-category",
    "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
    "http://hl7.org/fhir/administrative-gender",
];

const BP_DOMAIN_PREFIXES: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-",
    "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/",
];

static BP_HOOK: BpSmbpInvariantHook = BpSmbpInvariantHook;

/// Lazily initialized Tier-1 + Tier-3 `bp-smbp` assets (initialized at most ONCE per WASM instance).
pub struct BpSmbpAssets {
    pub tier1: Tier1Assets,
    domain_pack: OnceCell<Tpk2Pack>,
}

impl Default for BpSmbpAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl BpSmbpAssets {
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
        let pack = build_bp_smbp_tpk2()?;
        let _ = self.domain_pack.set(pack);
        Ok(self.domain_pack.get().unwrap())
    }
}

struct BpSmbpTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for BpSmbpTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        BP_DOMAIN_URIS
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        BP_DOMAIN_PREFIXES
    }
}

fn make_config<'a>(term_hook: &'a BpSmbpTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&BP_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &BpSmbpAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = BpSmbpTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &BpSmbpAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = BpSmbpTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match encode_card_envelope(m, &assets.tier1, &cfg, inp) {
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

    fn json_eq(a: &JsonValue, b: &JsonValue) -> bool {
        match (a, b) {
            (JsonValue::Null, JsonValue::Null) => true,
            (JsonValue::Bool(x), JsonValue::Bool(y)) => x == y,
            (JsonValue::String(x), JsonValue::String(y)) => x == y,
            (JsonValue::Number(x), JsonValue::Number(y)) => x == y,
            (JsonValue::Array(x), JsonValue::Array(y)) => {
                x.len() == y.len() && x.iter().zip(y.iter()).all(|(u, v)| json_eq(u, v))
            }
            (JsonValue::Object(x), JsonValue::Object(y)) => {
                x.len() == y.len()
                    && x.iter()
                        .all(|(k, v)| b.get(k).is_some_and(|bv| json_eq(v, bv)))
            }
            _ => false,
        }
    }

    fn run_rt(assets: &BpSmbpAssets, inp: &[u8]) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
        let mut m = TestMem { pos: 0 };
        let enc = encode(&mut m, assets, inp);
        assert_eq!(
            enc.status,
            St::Ok as u32,
            "encode failed: {}",
            core::str::from_utf8(enc.data).unwrap_or("?")
        );
        let wire = enc.data.to_vec();
        let dec = decode(&mut m, assets, &wire);
        assert_eq!(
            dec.status,
            St::Ok as u32,
            "decode failed: {}",
            core::str::from_utf8(dec.data).unwrap_or("?")
        );
        let decoded = dec.data.to_vec();
        let re = encode(&mut m, assets, &decoded);
        assert_eq!(re.status, St::Ok as u32);
        assert_eq!(re.data, wire.as_slice(), "wire not idempotent");
        (wire, decoded)
    }

    #[test]
    fn all_four_examples_roundtrip_and_meet_budgets() {
        let assets = BpSmbpAssets::new();
        let samples: &[(&str, &[u8], usize)] = &[
            (
                "minimal-7d",
                include_bytes!("../../../examples/minimal-7d.json"),
                260,
            ),
            (
                "controlled-30d",
                include_bytes!("../../../examples/controlled-30d.json"),
                550,
            ),
            (
                "pregnancy-preeclampsia-watch",
                include_bytes!("../../../examples/pregnancy-preeclampsia-watch.json"),
                620,
            ),
            (
                "stage2-90d",
                include_bytes!("../../../examples/stage2-90d.json"),
                950,
            ),
        ];
        for &(name, bytes, max_card) in samples {
            let (wire, dec) = run_rt(&assets, bytes);
            let card_len = wire.len() + 35;
            assert!(
                card_len <= max_card,
                "{name} card too large: wire={} card={} > max={}",
                wire.len(),
                card_len,
                max_card
            );
            assert!(
                json_eq(&parse_json(bytes).unwrap(), &parse_json(&dec).unwrap()),
                "{name} did not round-trip identically"
            );
        }
    }

    #[test]
    fn open_world_zero_coercion_and_shlink_only_roundtrip() {
        let assets = BpSmbpAssets::new();
        let open_world = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-bp-1","telecom":[{"system":"phone","value":"555-0142"}],"name":[{"family":"Reyes","given":["Carlos"]}]}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"Observation","id":"bp-subsec","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"85354-9","display":"Blood pressure panel with all children optional"}]},"subject":{"reference":"Patient/pat-bp-1"},"effectiveDateTime":"2026-05-01T08:15:42-04:00","component":[{"code":{"coding":[{"system":"http://loinc.org","code":"8480-6","display":"Systolic blood pressure"}]},"valueQuantity":{"value":132.5,"unit":"mmHg","system":"http://unitsofmeasure.org","code":"mm[Hg]"}},{"code":{"coding":[{"system":"http://loinc.org","code":"8462-4","display":"Diastolic blood pressure"}]},"valueQuantity":{"value":84,"unit":"mmHg","system":"http://unitsofmeasure.org","code":"mm[Hg]"}}],"extension":[{"url":"http://example.org/ext/protocol","valueString":"clinic-3x"}]}},{"fullUrl":"urn:uuid:33333333-3333-4333-8333-333333333333","resource":{"resourceType":"MedicationStatement","id":"med-1","status":"active","medicationCodeableConcept":{"text":"Lisinopril 10 mg daily"},"subject":{"reference":"Patient/pat-bp-1"}}}]}}"#;
        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        let shl_only = br#"{"shlink":{"url":"https://lab.smarthealth.cards/demo-shl/bp.jwe","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}"#;
        let (_w2, d2) = run_rt(&assets, shl_only);
        assert!(json_eq(
            &parse_json(shl_only).unwrap(),
            &parse_json(&d2).unwrap()
        ));
    }
}
