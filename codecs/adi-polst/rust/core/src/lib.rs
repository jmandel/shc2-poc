//! `adi-polst` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`AdiInvariantHook`)**: Dual-mode closed-profile validator + invariant stripper +
//!   Canonical POLST Flat-Tuple Projection (with 100% open-world zero-coercion lossless fallback!).
//! - **Hook 2 (`AdiTermHook`)**: ~1.3 KiB Br11 PACIO ADI / POLST `TPK2` Domain Pack (59 concepts,
//!   1-byte ordinals `0..58`) + `adi-*` extension URIs ahead of Tier-1 HL7 Core + THO 7.5.0.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod hook;

use core::cell::OnceCell;

use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::entropy::brotli_wrap::decompress_asset_br;
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, EngineConfig, Result, TerminologyPackHook,
    Tier1Assets, Tpk2Pack,
};

use crate::hook::AdiInvariantHook;

/// Embedded Tier-3 PACIO ADI / POLST `TPK2` v2 Domain Pack (~1.3 KiB Br11).
pub static EMBEDDED_ADI_DOMAIN_TPK_BR: &[u8] = include_bytes!("../assets/pacio-adi.tpk.br");

/// Domain-local exact URIs stacked ahead of Tier-1's 18 universal roots (1-byte IDs!).
const ADI_DOMAIN_URIS: &[&str] = &[
    "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
    "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension",
    "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-participant-extension",
    "http://hl7.org/fhir/us/pacio-adi/CodeSystem/ADIPreferenceCategoryCS",
    "urn:ietf:rfc:3986",
    "urn:iso-astm:E1762-95:2013",
];

static ADI_HOOK: AdiInvariantHook = AdiInvariantHook;

/// Lazily decompressed Tier-1 + Tier-3 PACIO ADI assets (decompressed at most ONCE per WASM instance).
pub struct AdiAssets {
    pub tier1: Tier1Assets,
    domain_pack: OnceCell<Tpk2Pack>,
}

impl Default for AdiAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl AdiAssets {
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
        let raw = decompress_asset_br(EMBEDDED_ADI_DOMAIN_TPK_BR)?;
        let pack = Tpk2Pack::from_bytes(raw)?;
        let _ = self.domain_pack.set(pack);
        Ok(self.domain_pack.get().unwrap())
    }
}

struct AdiTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for AdiTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        ADI_DOMAIN_URIS
    }
}

fn make_config<'a>(term_hook: &'a AdiTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&ADI_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &AdiAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = AdiTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &AdiAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = AdiTermHook { packs: [pack] };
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

    fn run_rt(assets: &AdiAssets, inp: &[u8]) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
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
        // Bit-for-bit idempotence
        let re = encode(&mut m, assets, &decoded);
        assert_eq!(re.status, St::Ok as u32);
        assert_eq!(re.data, wire.as_slice(), "wire not idempotent");
        (wire, decoded)
    }

    #[test]
    fn closed_profile_and_negative_rejection() {
        let assets = AdiAssets::new();
        let valid = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle"]},"identifier":{"system":"urn:ietf:rfc:3986","value":"urn:uuid:11111111-2222-4333-8444-555555555555"},"type":"document","timestamp":"2026-04-01T00:00:00Z","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Composition","id":"0","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-composition"]},"status":"final","type":{"coding":[{"system":"http://loinc.org","code":"42348-3","display":"Advance Healthcare Directives"}]},"category":[{"coding":[{"system":"http://loinc.org","code":"42348-3","display":"Advance Healthcare Directives"}]}],"subject":{"reference":"resource:1"},"date":"2026-04-01T00:00:00Z","author":[{"reference":"resource:1"}],"title":"Advance Healthcare Directives","section":[{"title":"Healthcare Agents","code":{"coding":[{"system":"http://loinc.org","code":"81335-2","display":"Patient Healthcare agent"}]},"text":{"status":"generated","div":"<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>Priority 1: Carlos Rivera (spouse, +1-617-555-0192)</li></ul></div>"},"entry":[{"reference":"resource:2"}]},{"title":"Advance Directive Consent and Authority","code":{"coding":[{"system":"http://loinc.org","code":"42348-3","display":"Advance Healthcare Directives"}]},"text":{"status":"generated","div":"<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>Effective 2026-04-01</li></ul></div>"},"entry":[{"reference":"resource:3"}]}]}},{"fullUrl":"resource:1","resource":{"resourceType":"Patient","id":"1","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-patient"]},"name":[{"family":"Rivera","given":["Elena"]}],"birthDate":"1979-04-12"}},{"fullUrl":"resource:2","resource":{"resourceType":"RelatedPerson","id":"2","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-proxy"]},"text":{"status":"generated","div":"<div xmlns=\"http://www.w3.org/1999/xhtml\">Priority 1: Carlos Rivera</div>"},"active":true,"patient":{"reference":"resource:1"},"relationship":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-RoleCode","code":"HPOWATT","display":"healthcare power of attorney"}],"text":"Priority 1: Full healthcare authority"},{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-RoleCode","code":"SPS","display":"spouse"}]}],"name":[{"text":"Carlos Rivera"}],"telecom":[{"system":"phone","value":"+1-617-555-0192","use":"mobile","rank":1}]}},{"fullUrl":"resource:3","resource":{"resourceType":"Consent","id":"3","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-consent"]},"status":"active","scope":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/consentscope","code":"adr","display":"Advanced Care Directive"}]},"category":[{"coding":[{"system":"http://loinc.org","code":"42348-3","display":"Advance Healthcare Directives"}]}],"patient":{"reference":"resource:1"},"dateTime":"2026-04-01","policyRule":{"text":"Unspecified jurisdiction"},"provision":{"type":"permit","period":{"start":"2026-04-01"},"actor":[{"role":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-RoleCode","code":"HPOWATT","display":"healthcare power of attorney"}],"text":"Full healthcare authority"},"reference":{"reference":"resource:2"}}]}}}]}}"#;

        let (_wire, dec) = run_rt(&assets, valid);
        assert!(parse_json(&dec).is_ok());

        // Missing policyRule in closed profile -> rejected
        let bad = alloc::string::String::from_utf8_lossy(valid)
            .replace(r#""policyRule":{"text":"Unspecified jurisdiction"},"#, "");
        let mut m = TestMem { pos: 0 };
        let enc_bad = encode(&mut m, &assets, bad.as_bytes());
        assert_ne!(enc_bad.status, St::Ok as u32);
    }

    #[test]
    fn open_world_pacio_adi_lossless_roundtrip() {
        let assets = AdiAssets::new();
        // Open-world upstream PACIO ADI 2.0 bundle (NO shc2-adi-polst-bundle profile!)
        // Includes additional narrative, custom extension, and extra resource (Condition) — MUST round-trip 100% losslessly!
        let open_world = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/us/pacio-adi/StructureDefinition/ADI-PersonalAdvanceCarePlan"]},"type":"document","timestamp":"2024-03-29T14:25:34.001-05:00","entry":[{"fullUrl":"urn:uuid:11111111-1111-1111-1111-111111111111","resource":{"resourceType":"Composition","id":"comp-1","extension":[{"url":"http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status","valueCode":"active"}],"status":"final","type":{"coding":[{"system":"http://loinc.org","code":"81334-5","display":"Patient Personal advance care plan"}]},"text":{"status":"additional","div":"<div xmlns=\"http://www.w3.org/1999/xhtml\">Custom upstream narrative</div>"},"title":"PACP"}},{"fullUrl":"urn:uuid:22222222-2222-2222-2222-222222222222","resource":{"resourceType":"Condition","id":"cond-1","code":{"text":"Open-world comorbidity"}}}]}}"#;

        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(hook::json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // Also test open-world bundle WITHOUT Bundle.meta at all!
        let no_meta = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","name":[{"family":"OpenWorld"}]}}]}}"#;
        let (_wire2, dec2) = run_rt(&assets, no_meta);
        assert!(hook::json_eq(
            &parse_json(no_meta).unwrap(),
            &parse_json(&dec2).unwrap()
        ));
    }
}
