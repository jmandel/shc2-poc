//! `dental-chart` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`DentalInvariantHook`)**: Dual-mode closed-profile validator + invariant stripper +
//!   32-tooth / 192-site 2D Arch-Walk `SampledData` Flat-Tuple Projection (with 100% open-world
//!   zero-coercion lossless fallback!).
//! - **Hook 2 (`DentalTermHook`)**: Domain-local ADA Universal / HL7 THO `ex-tooth` / ADA CDT /
//!   `dental-chart` exact URIs & prefixes stacked ahead of Tier-1 HL7 Core + THO 7.5.0.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod hook;
pub mod tooth;

use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, EngineConfig, TerminologyPackHook, Tier1Assets,
};

use crate::hook::DentalInvariantHook;

/// Domain-local exact URIs stacked ahead of Tier-1's 18 universal roots (1-byte IDs).
const DENTAL_DOMAIN_URIS: &[&str] = &[
    "http://terminology.hl7.org/CodeSystem/ex-tooth",
    "http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem",
    "http://www.ada.org/cdt",
    "https://lab.smarthealth.cards/CodeSystem/dental-chart",
    "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
];

/// Domain-local URL prefixes stacked ahead of Tier-1's universal prefixes.
const DENTAL_DOMAIN_PREFIXES: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-",
];

static DENTAL_HOOK: DentalInvariantHook = DentalInvariantHook;
static DENTAL_TERM_HOOK: DentalTermHook = DentalTermHook;

/// Lazily decompressed Tier-1 assets (decompressed at most ONCE per WASM instance).
pub struct DentalChartAssets {
    pub tier1: Tier1Assets,
}

impl Default for DentalChartAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl DentalChartAssets {
    pub const fn new() -> Self {
        Self {
            tier1: Tier1Assets::new(),
        }
    }
}

struct DentalTermHook;

impl TerminologyPackHook for DentalTermHook {
    fn extra_exact_uris(&self) -> &[&str] {
        DENTAL_DOMAIN_URIS
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        DENTAL_DOMAIN_PREFIXES
    }
}

fn make_config() -> EngineConfig<'static> {
    EngineConfig {
        invariant_hook: Some(&DENTAL_HOOK),
        term_hook: Some(&DENTAL_TERM_HOOK),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &DentalChartAssets, inp: &[u8]) -> Out {
    let cfg = make_config();
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &DentalChartAssets, inp: &[u8]) -> Out {
    let cfg = make_config();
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

    fn run_rt(
        assets: &DentalChartAssets,
        inp: &[u8],
    ) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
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
    fn closed_profile_empty_chart_and_negative_rejection() {
        let assets = DentalChartAssets::new();
        let valid = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle"]},"type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-patient"]},"active":true}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","id":"perio-summary","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary"],"tag":[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Computed deterministically by WASM codec from charted tooth findings"}]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam","display":"Exam"}]}],"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-04-18","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"perio-summary","display":"Periodontal examination summary"}],"text":"Periodontal examination summary"},"component":[{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"teeth-present","display":"Teeth present"}]},"valueQuantity":{"value":0,"unit":"{teeth}","system":"http://unitsofmeasure.org","code":"{teeth}"}},{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"teeth-missing","display":"Teeth missing"}]},"valueQuantity":{"value":0,"unit":"{teeth}","system":"http://unitsofmeasure.org","code":"{teeth}"}},{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"teeth-implants","display":"Dental implants"}]},"valueQuantity":{"value":0,"unit":"{teeth}","system":"http://unitsofmeasure.org","code":"{teeth}"}},{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"sites-probed","display":"Periodontal sites probed"}]},"valueQuantity":{"value":0,"unit":"{sites}","system":"http://unitsofmeasure.org","code":"{sites}"}},{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"bop-percent","display":"Bleeding on probing percentage"}]},"valueQuantity":{"value":0,"unit":"%","system":"http://unitsofmeasure.org","code":"%"}},{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"sites-ge-4mm","display":"Probing sites >= 4 mm"}]},"valueQuantity":{"value":0,"unit":"{sites}","system":"http://unitsofmeasure.org","code":"{sites}"}},{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"sites-ge-6mm","display":"Probing sites >= 6 mm"}]},"valueQuantity":{"value":0,"unit":"{sites}","system":"http://unitsofmeasure.org","code":"{sites}"}},{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"max-probing-depth","display":"Maximum probing depth"}]},"valueQuantity":{"value":0,"unit":"mm","system":"http://unitsofmeasure.org","code":"mm"}},{"code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/dental-chart","code":"active-caries-teeth","display":"Teeth with active caries"}]},"valueQuantity":{"value":0,"unit":"{teeth}","system":"http://unitsofmeasure.org","code":"{teeth}"}}]}}]}}"#;

        let (_wire, dec) = run_rt(&assets, valid);
        assert_eq!(
            core::str::from_utf8(&dec).unwrap(),
            core::str::from_utf8(valid).unwrap()
        );

        // Tampered perio-summary rejected in closed profile
        let bad = alloc::string::String::from_utf8_lossy(valid)
            .replace(r#""value":0,"unit":"{teeth}""#, r#""value":1,"unit":"{teeth}""#);
        let mut m = TestMem { pos: 0 };
        let enc_bad = encode(&mut m, &assets, bad.as_bytes());
        assert_ne!(enc_bad.status, St::Ok as u32);
    }

    #[test]
    fn open_world_dental_and_shlink_only_lossless_roundtrip() {
        let assets = DentalChartAssets::new();
        let open_world = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://example.org/StructureDefinition/open-dental-exchange"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-1","telecom":[{"system":"phone","value":"+1-555-0100"}],"name":[{"family":"OpenDental","given":["Dana"]}]}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"Procedure","id":"proc-1","status":"completed","code":{"coding":[{"system":"http://www.ada.org/cdt","code":"D2740","display":"Crown - porcelain/ceramic"}]},"subject":{"reference":"urn:uuid:11111111-1111-4111-8111-111111111111"}}}]}}"#;

        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(hook::json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        let shl_only = br#"{"shlink":{"url":"http://clinic.local/shl/dental-archive","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8","flag":"LPX","label":"Local dental archive"}}"#;
        let (_wire2, dec2) = run_rt(&assets, shl_only);
        assert!(hook::json_eq(
            &parse_json(shl_only).unwrap(),
            &parse_json(&dec2).unwrap()
        ));
    }
}
