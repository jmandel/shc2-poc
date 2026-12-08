//! `cied-implant` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`CiedInvariantHook`)**: Dual-mode closed-profile validator + canonical lean FHIR
//!   projection (with 100% open-world zero-coercion lossless fallback!).
//! - **Hook 2 (`CiedTermHook`)**: Pure-Rust domain-local `TPK2` v2 pack (~95 CIED/CardX/MDC/
//!   SNOMED/LOINC concepts, 1-byte ordinals) + domain-local exact URIs & URL prefixes ahead of
//!   Tier-1 HL7 Core + THO 7.5.0.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod hook;
pub mod tables;
pub mod tpk2_local;

use core::cell::OnceCell;

use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, EngineConfig, Result, TerminologyPackHook,
    Tier1Assets, Tpk2Pack,
};

use crate::hook::CiedInvariantHook;
use crate::tpk2_local::build_cied_tpk2;

/// Domain-local exact URIs stacked ahead of Tier-1's 18 universal roots (1-byte IDs).
const CIED_DOMAIN_URIS: &[&str] = &[
    "urn:iso:std:iso:11073:10101",
    "https://lab.smarthealth.cards/CodeSystem/cied-implant",
    "http://terminology.hl7.org/CodeSystem/observation-category",
    "http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device",
    "http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient",
    "http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization",
];

/// Domain-local URL prefixes stacked ahead of Tier-1's 15 universal prefixes.
const CIED_DOMAIN_PREFIXES: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-",
    "http://hl7.org/fhir/us/core/StructureDefinition/",
    "http://hl7.org/fhir/us/cardx-cied/StructureDefinition/",
];

static CIED_HOOK: CiedInvariantHook = CiedInvariantHook;

/// Lazily initialized Tier-1 + Tier-3 `cied-implant` assets (initialized at most ONCE per WASM instance).
pub struct CiedAssets {
    pub tier1: Tier1Assets,
    domain_pack: OnceCell<Tpk2Pack>,
}

impl Default for CiedAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl CiedAssets {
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
        let pack = build_cied_tpk2()?;
        let _ = self.domain_pack.set(pack);
        Ok(self.domain_pack.get().unwrap())
    }
}

struct CiedTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for CiedTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        CIED_DOMAIN_URIS
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        CIED_DOMAIN_PREFIXES
    }
}

fn make_config<'a>(term_hook: &'a CiedTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&CIED_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &CiedAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = CiedTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &CiedAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = CiedTermHook { packs: [pack] };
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
    use shc2_fhir_engine::parse_json;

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

    fn run_rt(assets: &CiedAssets, inp: &[u8]) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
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
    fn all_four_examples_roundtrip_bit_for_bit() {
        let assets = CiedAssets::new();
        let samples: &[(&str, &[u8], usize)] = &[
            (
                "leadless-micra",
                include_bytes!("../../../examples/leadless-micra.json"),
                245,
            ),
            (
                "dual-chamber-pacemaker",
                include_bytes!("../../../examples/dual-chamber-pacemaker.json"),
                445,
            ),
            (
                "icd-abandoned-lead-mri-unsafe",
                include_bytes!("../../../examples/icd-abandoned-lead-mri-unsafe.json"),
                445,
            ),
            (
                "crt-d-heart-failure",
                include_bytes!("../../../examples/crt-d-heart-failure.json"),
                645,
            ),
        ];
        for (name, bytes, max_wire) in samples {
            let (wire, dec) = run_rt(&assets, bytes);
            assert!(
                wire.len() <= *max_wire,
                "{name} wire too large: {} > {max_wire}",
                wire.len()
            );
            assert!(
                hook::json_eq(&parse_json(bytes).unwrap(), &parse_json(&dec).unwrap()),
                "{name} did not round-trip identically"
            );
        }
    }

    #[test]
    fn open_world_cied_and_shlink_only_lossless_roundtrip() {
        let assets = CiedAssets::new();
        let open_world = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/us/cardx-cied/StructureDefinition/cardx-cied-bundle"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-1","name":[{"family":"Vance","given":["Arthur"]}],"telecom":[{"system":"phone","value":"+1-617-555-0100"}]}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"Device","id":"dev-1","status":"entered-in-error","manufacturer":"Boston Scientific","serialNumber":"BSX-99","extension":[{"url":"https://example.org/ext/custom","valueString":"preserved"}]}},{"fullUrl":"urn:uuid:33333333-3333-4333-8333-333333333333","resource":{"resourceType":"Condition","id":"cond-1","subject":{"reference":"Patient/pat-1"},"code":{"coding":[{"system":"http://snomed.info/sct","code":"49436004","display":"Atrial fibrillation"}]}}}]}}"#;
        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(hook::json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        let no_meta = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","name":[{"family":"OpenWorld"}]}}]}}"#;
        let (_wire2, dec2) = run_rt(&assets, no_meta);
        assert!(hook::json_eq(
            &parse_json(no_meta).unwrap(),
            &parse_json(&dec2).unwrap()
        ));

        let shl_only = br#"{"shlink":{"url":"https://lab.smarthealth.cards/demo-shl/x.jwe","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}"#;
        let (_wire3, dec3) = run_rt(&assets, shl_only);
        assert!(hook::json_eq(
            &parse_json(shl_only).unwrap(),
            &parse_json(&dec3).unwrap()
        ));
    }
}
