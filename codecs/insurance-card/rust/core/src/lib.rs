//! `insurance-card` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`InsuranceInvariantHook`)**: Dual-mode closed-profile validator + invariant
//!   stripper + 4-level `InsurancePlan` cost-tree Canonical Flat-Tuple Projection (with 100%
//!   open-world zero-coercion lossless fallback!).
//! - **Hook 2 (`InsuranceTermHook`)**: ~1.7 KiB Br11 CARIN C4DIC `TPK2` Domain Pack (100 concepts,
//!   1-byte ordinals `0..99`) + `C4DIC-*-extension` & local CodeSystem URIs ahead of Tier-1 THO.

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

use crate::hook::InsuranceInvariantHook;

/// Embedded Tier-3 CARIN C4DIC `TPK2` v2 Domain Pack (~1.7 KiB Br11).
pub static EMBEDDED_C4DIC_DOMAIN_TPK_BR: &[u8] = include_bytes!("../assets/c4dic.tpk.br");

/// Domain-local exact URIs stacked ahead of Tier-1's 18 universal roots (1-byte IDs!).
const C4DIC_DOMAIN_URIS: &[&str] = &[
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-ColorPalette-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BackgroundColor-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-ForegroundColor-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-HighlightColor-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Logo-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-CardIssueDate-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-PlanBeneficiary-extension",
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Barcode-extension",
    "https://lab.smarthealth.cards/sid/member-id",
    "https://lab.smarthealth.cards/sid/digital-card-bundle",
    "https://lab.smarthealth.cards/sid/c4dic-digital-card-bundle",
    "urn:iso:std:iso:4217",
    "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS",
    "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS",
    "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType",
    "http://hl7.org/fhir/us/davinci-drug-formulary/CodeSystem/usdf-DrugTierCS-TEMPORARY-TRIAL-USE",
    "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-type",
    "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-category",
    "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-cost-kind",
    "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-plan-type",
    "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-contact-purpose",
];

static INS_HOOK: InsuranceInvariantHook = InsuranceInvariantHook;

/// Lazily decompressed Tier-1 + Tier-3 CARIN C4DIC assets (decompressed at most ONCE per instance).
pub struct InsuranceAssets {
    pub tier1: Tier1Assets,
    domain_pack: OnceCell<Tpk2Pack>,
}

impl Default for InsuranceAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl InsuranceAssets {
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
        let raw = decompress_asset_br(EMBEDDED_C4DIC_DOMAIN_TPK_BR)?;
        let pack = Tpk2Pack::from_bytes(raw)?;
        let _ = self.domain_pack.set(pack);
        Ok(self.domain_pack.get().unwrap())
    }
}

struct InsuranceTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for InsuranceTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        C4DIC_DOMAIN_URIS
    }
}

fn make_config<'a>(term_hook: &'a InsuranceTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&INS_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &InsuranceAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = InsuranceTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &InsuranceAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = InsuranceTermHook { packs: [pack] };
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

    fn run_rt(assets: &InsuranceAssets, inp: &[u8]) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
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
        let assets = InsuranceAssets::new();
        let valid = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle"]},"type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","meta":{"lastUpdated":"2026-01-01T00:00:00Z","profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-patient","http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient"]},"identifier":[{"type":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0203","code":"MB","display":"Member Number"}]},"system":"https://lab.smarthealth.cards/sid/member-id","value":"PRN-772104"}],"name":[{"family":"Rivera","given":["Elena"]}],"birthDate":"1988-04-12"}},{"fullUrl":"resource:1","resource":{"resourceType":"Organization","id":"1","meta":{"lastUpdated":"2026-01-01T00:00:00Z","profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-organization","http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization"]},"active":true,"type":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/organization-type","code":"pay","display":"Payer"}]}],"name":"Pacific Health"}},{"fullUrl":"resource:2","resource":{"resourceType":"Coverage","id":"2","meta":{"lastUpdated":"2026-01-01T00:00:00Z","profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-coverage","http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage"]},"identifier":[{"type":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0203","code":"MB","display":"Member Number"}]},"system":"https://lab.smarthealth.cards/sid/member-id","value":"PRN-772104","assigner":{"reference":"resource:1"}}],"status":"active","type":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-ActCode","code":"PPO","display":"preferred provider organization policy"},{"system":"https://lab.smarthealth.cards/CodeSystem/shc2-insurance-plan-type","code":"ppo","display":"PPO"}],"text":"PPO"},"subscriber":{"reference":"resource:0"},"subscriberId":"PRN-772104","beneficiary":{"reference":"resource:0"},"relationship":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/subscriber-relationship","code":"self","display":"Self"}]},"period":{"start":"2026-01-01"},"payor":[{"reference":"resource:1"}]}}]}}"#;

        let (_wire, dec) = run_rt(&assets, valid);
        assert!(hook::json_eq(
            &parse_json(valid).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // entered-in-error Coverage.status rejected in closed profile
        let bad = alloc::string::String::from_utf8_lossy(valid)
            .replace(r#""status":"active""#, r#""status":"entered-in-error""#);
        let mut m = TestMem { pos: 0 };
        let enc_bad = encode(&mut m, &assets, bad.as_bytes());
        assert_ne!(enc_bad.status, St::Ok as u32);
    }

    #[test]
    fn open_world_c4dic_lossless_roundtrip() {
        let assets = InsuranceAssets::new();
        // Open-world upstream CARIN C4DIC 2.0 bundle (NO shc2-insurance-card-bundle profile!)
        // Includes C4DIC-ColorPalette-extension, Patient.telecom, and extra Observation — 100% lossless!
        let open_world = br##"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Document"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:aaaa-1","resource":{"resourceType":"Patient","id":"pat-1","telecom":[{"system":"phone","value":"555-0100"}],"name":[{"family":"Upstream","given":["Carol"]}]}},{"fullUrl":"urn:uuid:aaaa-2","resource":{"resourceType":"Coverage","id":"cov-1","extension":[{"url":"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-ColorPalette-extension","extension":[{"url":"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BackgroundColor-extension","valueString":"#1a365d"}]}],"status":"active","beneficiary":{"reference":"urn:uuid:aaaa-1"}}}]}}"##;

        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(hook::json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // Open-world bundle WITHOUT Bundle.meta
        let no_meta = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Coverage","status":"active"}}]}}"#;
        let (_wire2, dec2) = run_rt(&assets, no_meta);
        assert!(hook::json_eq(
            &parse_json(no_meta).unwrap(),
            &parse_json(&dec2).unwrap()
        ));
    }
}
