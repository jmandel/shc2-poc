//! `eye-exam` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`EyeExamInvariantHook`)**: Dual-mode closed-profile validator + invariant stripper +
//!   Canonical Longitudinal Visit / Optical Rx Flat-Tuple Projection (with 100% open-world
//!   zero-coercion lossless fallback for real upstream HL7 Eyes on FHIR bundles!).
//! - **Hook 2 (`EyeExamTermHook`)**: Domain-local exact URIs & Eyes on FHIR prefixes stacked ahead
//!   of Tier-1 HL7 Core + THO 7.5.0.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod hook;

use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, EngineConfig, TerminologyPackHook, Tier1Assets,
};

use crate::hook::EyeExamInvariantHook;

/// Domain-local exact URIs stacked ahead of Tier-1's 18 universal roots (1-byte IDs).
const EYE_EXAM_DOMAIN_URIS: &[&str] = &[
    "http://hl7.org/fhir/uv/eyecare/CodeSystem/iop-methods",
    "http://hl7.org/fhir/uv/eyecare/CodeSystem/visual-field-observations",
    "http://hl7.org/fhir/StructureDefinition/bodySite",
    "http://hl7.org/fhir/sid/us-npi",
    "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct",
    "https://lab.smarthealth.cards/CodeSystem/eye-exam",
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration",
];

/// Domain-local URL prefixes stacked ahead of Tier-1's universal prefixes.
const EYE_EXAM_DOMAIN_PREFIXES: &[&str] = &[
    "http://hl7.org/fhir/uv/eyecare/StructureDefinition/",
    "http://hl7.org/fhir/uv/eyecare/CodeSystem/",
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-",
];

static EYE_HOOK: EyeExamInvariantHook = EyeExamInvariantHook;
static EYE_TERM_HOOK: EyeExamTermHook = EyeExamTermHook;

/// Lazily decompressed Tier-1 assets (decompressed at most ONCE per WASM instance).
pub struct EyeExamAssets {
    pub tier1: Tier1Assets,
}

impl Default for EyeExamAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl EyeExamAssets {
    pub const fn new() -> Self {
        Self {
            tier1: Tier1Assets::new(),
        }
    }
}

struct EyeExamTermHook;

impl TerminologyPackHook for EyeExamTermHook {
    fn extra_exact_uris(&self) -> &[&str] {
        EYE_EXAM_DOMAIN_URIS
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        EYE_EXAM_DOMAIN_PREFIXES
    }
}

fn make_config() -> EngineConfig<'static> {
    EngineConfig {
        invariant_hook: Some(&EYE_HOOK),
        term_hook: Some(&EYE_TERM_HOOK),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &EyeExamAssets, inp: &[u8]) -> Out {
    let cfg = make_config();
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &EyeExamAssets, inp: &[u8]) -> Out {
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

    fn run_rt(assets: &EyeExamAssets, inp: &[u8]) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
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
    fn closed_profile_and_negative_rejection() {
        let assets = EyeExamAssets::new();
        let valid = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle"]},"type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-patient"]},"name":[{"family":"Doe"}]}},{"fullUrl":"resource:1","resource":{"resourceType":"BodyStructure","id":"1","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-body-structure"]},"location":{"coding":[{"system":"http://snomed.info/sct","code":"244486005","display":"Entire eye"}]},"locationQualifier":[{"coding":[{"system":"http://snomed.info/sct","code":"24028007","display":"Right"}]}],"patient":{"reference":"resource:0"}}},{"fullUrl":"resource:2","resource":{"resourceType":"Observation","id":"2","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-iop-obs"]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"exam","display":"Exam"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"79892-6","display":"Right eye Intraocular pressure"},{"system":"http://snomed.info/sct","code":"41633001","display":"Intraocular pressure"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-03-14T09:10:00-07:00","bodySite":{"extension":[{"url":"http://hl7.org/fhir/StructureDefinition/bodySite","valueReference":{"reference":"resource:1"}}],"coding":[{"system":"http://snomed.info/sct","code":"1290032005","display":"Structure of right eye proper"}]},"valueQuantity":{"value":16.5,"unit":"mmHg","system":"http://unitsofmeasure.org","code":"mm[Hg]"}}}]}}"#;

        let (_wire, dec) = run_rt(&assets, valid);
        assert_eq!(core::str::from_utf8(&dec).unwrap(), core::str::from_utf8(valid).unwrap());

        // entered-in-error Observation rejected in closed profile
        let bad = alloc::string::String::from_utf8_lossy(valid)
            .replace(r#""status":"final""#, r#""status":"entered-in-error""#);
        let mut m = TestMem { pos: 0 };
        let enc_bad = encode(&mut m, &assets, bad.as_bytes());
        assert_ne!(enc_bad.status, St::Ok as u32);
    }

    #[test]
    fn open_world_eyecare_and_shlink_only_lossless_roundtrip() {
        let assets = EyeExamAssets::new();
        // Open-world upstream Eyes on FHIR bundle (NO shc2-eye-exam-bundle profile!)
        let open_world = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/uv/eyecare/StructureDefinition/observation-iop"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-eye","telecom":[{"system":"phone","value":"+1-555-0199"}],"name":[{"family":"Upstream","given":["Eve"]}]}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"DiagnosticReport","id":"dr-vf","status":"final","code":{"text":"Humphrey Visual Field 24-2"},"subject":{"reference":"urn:uuid:11111111-1111-4111-8111-111111111111"}}}]}}"#;

        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(hook::json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // Open-world bundle WITHOUT Bundle.meta
        let no_meta = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","name":[{"family":"NoMeta"}]}}]}}"#;
        let (_wire2, dec2) = run_rt(&assets, no_meta);
        assert!(hook::json_eq(
            &parse_json(no_meta).unwrap(),
            &parse_json(&dec2).unwrap()
        ));

        // SHLink-only envelope
        let shl_only = br#"{"shlink":{"url":"https://eyecare.example.org/shl/1","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}"#;
        let (_wire3, dec3) = run_rt(&assets, shl_only);
        assert!(hook::json_eq(
            &parse_json(shl_only).unwrap(),
            &parse_json(&dec3).unwrap()
        ));
    }
}
