//! `genetic-pedigree` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`PedigreeInvariantHook`)**: Dual-mode closed-profile validator + canonical
//!   flat-tuple FHIR projection (with 100% open-world zero-coercion lossless fallback!).
//! - **Hook 2 (`PedigreeTermHook`)**: Pure-Rust domain-local `TPK2` v2 pack (~115 CG Genomics /
//!   Pedigree / FamilyMemberHistory / SNOMED / LOINC / HGNC concepts, 1-byte ordinals) +
//!   domain-local exact URIs & URL prefixes ahead of Tier-1 HL7 Core + THO 7.5.0.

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

use crate::hook::PedigreeInvariantHook;
use crate::tpk2_local::build_pedigree_tpk2;

/// Domain-local exact URIs stacked ahead of Tier-1's 18 universal roots (1-byte IDs).
const PEDIGREE_DOMAIN_URIS: &[&str] = &[
    "http://www.genenames.org/geneId",
    "http://varnomen.hgvs.org",
    "http://www.ncbi.nlm.nih.gov/clinvar",
    "https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status",
    "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs",
    "http://terminology.hl7.org/CodeSystem/v3-RoleCode",
    "http://hl7.org/fhir/administrative-gender",
    "http://terminology.hl7.org/CodeSystem/condition-clinical",
    "http://terminology.hl7.org/CodeSystem/condition-ver-status",
    "http://terminology.hl7.org/CodeSystem/observation-category",
    "http://terminology.hl7.org/CodeSystem/v2-0074",
];

/// Domain-local URL prefixes stacked ahead of Tier-1's 15 universal prefixes.
const PEDIGREE_DOMAIN_PREFIXES: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-",
    "https://lab.smarthealth.cards/StructureDefinition/pedigree-",
    "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/",
];

static PEDIGREE_HOOK: PedigreeInvariantHook = PedigreeInvariantHook;

/// Lazily initialized Tier-1 + Tier-3 `genetic-pedigree` assets (initialized at most ONCE per WASM instance).
pub struct PedigreeAssets {
    pub tier1: Tier1Assets,
    domain_pack: OnceCell<Tpk2Pack>,
}

impl Default for PedigreeAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl PedigreeAssets {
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
        let pack = build_pedigree_tpk2()?;
        let _ = self.domain_pack.set(pack);
        Ok(self.domain_pack.get().unwrap())
    }
}

struct PedigreeTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for PedigreeTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        PEDIGREE_DOMAIN_URIS
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        PEDIGREE_DOMAIN_PREFIXES
    }
}

fn make_config<'a>(term_hook: &'a PedigreeTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&PEDIGREE_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &PedigreeAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = PedigreeTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &PedigreeAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = PedigreeTermHook { packs: [pack] };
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

    fn run_rt(assets: &PedigreeAssets, inp: &[u8]) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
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
    fn closed_profile_trio_and_cycle_rejection() {
        let assets = PedigreeAssets::new();
        let trio = include_bytes!("../../../examples/minimal-nuclear-trio.json");
        let (wire, dec) = run_rt(&assets, trio);
        assert!(wire.len() < 200, "minimal trio wire too large: {}", wire.len());
        assert!(hook::json_eq(
            &parse_json(trio).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // Inject parent cycle: member-1 mother = 0 (0 -> 1 -> 0)
        let bad_cycle = alloc::string::String::from_utf8_lossy(trio).replace(
            r#"{"url":"https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index","valueInteger":1}"#,
            r#"{"url":"https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index","valueInteger":1},{"url":"https://lab.smarthealth.cards/StructureDefinition/pedigree-mother-index","valueInteger":0}"#,
        );
        // Pretty-printed example has spaces, test minified form too:
        let bad_min = alloc::string::String::from_utf8(dec)
            .unwrap()
            .replace(
                r#"{"url":"https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index","valueInteger":1}"#,
                r#"{"url":"https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index","valueInteger":1},{"url":"https://lab.smarthealth.cards/StructureDefinition/pedigree-mother-index","valueInteger":0}"#,
            );
        let mut m = TestMem { pos: 0 };
        let enc_bad = encode(&mut m, &assets, bad_min.as_bytes());
        assert_eq!(enc_bad.status, St::Malformed as u32);
        assert!(
            core::str::from_utf8(enc_bad.data)
                .unwrap_or("")
                .contains("cycle"),
            "expected cycle error"
        );
        let _ = bad_cycle;
    }

    #[test]
    fn all_four_examples_roundtrip_bit_for_bit() {
        let assets = PedigreeAssets::new();
        let samples: &[(&str, &[u8])] = &[
            (
                "minimal-nuclear-trio",
                include_bytes!("../../../examples/minimal-nuclear-trio.json"),
            ),
            (
                "hcm-cardiomyopathy-family",
                include_bytes!("../../../examples/hcm-cardiomyopathy-family.json"),
            ),
            (
                "lynch-syndrome-4gen",
                include_bytes!("../../../examples/lynch-syndrome-4gen.json"),
            ),
            (
                "brca1-hboc-3gen",
                include_bytes!("../../../examples/brca1-hboc-3gen.json"),
            ),
        ];
        for (name, bytes) in samples {
            let (_wire, dec) = run_rt(&assets, bytes);
            assert!(
                hook::json_eq(&parse_json(bytes).unwrap(), &parse_json(&dec).unwrap()),
                "{name} did not round-trip identically"
            );
        }
    }

    #[test]
    fn open_world_genomics_and_shlink_only_lossless_roundtrip() {
        let assets = PedigreeAssets::new();
        // Open-world HL7 Genomics Reporting + FamilyMemberHistory bundle (NO shc2-genetic-pedigree-bundle!)
        // Includes modifierExtension, arbitrary extra resource (DiagnosticReport), custom extensions, urn:uuid fullUrls!
        let open_world = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-bundle"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-1","name":[{"family":"Kowalski","given":["Maya"]}],"birthDate":"1986-04-12"}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"FamilyMemberHistory","id":"fmh-1","status":"entered-in-error","patient":{"reference":"Patient/pat-1"},"bornDate":"1958-11-02","ageAge":{"value":67,"unit":"yr","system":"http://unitsofmeasure.org","code":"a"},"relationship":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-RoleCode","code":"NMTH","display":"natural mother"}]},"extension":[{"url":"http://example.org/ext/pedigree-x","valueString":"preserved"}]}},{"fullUrl":"urn:uuid:33333333-3333-4333-8333-333333333333","resource":{"resourceType":"DiagnosticReport","id":"dr-1","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"81247-9","display":"Master HL7 genetic variant reporting panel"}]},"subject":{"reference":"Patient/pat-1"}}}]}}"#;
        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(hook::json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // Open-world without Bundle.meta at all!
        let no_meta = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","name":[{"family":"OpenWorld"}]}}]}}"#;
        let (_wire2, dec2) = run_rt(&assets, no_meta);
        assert!(hook::json_eq(
            &parse_json(no_meta).unwrap(),
            &parse_json(&dec2).unwrap()
        ));

        // SHLink-only card envelope
        let shl_only = br#"{"shlink":{"url":"https://lab.smarthealth.cards/demo-shl/x.jwe","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}"#;
        let (_wire3, dec3) = run_rt(&assets, shl_only);
        assert!(hook::json_eq(
            &parse_json(shl_only).unwrap(),
            &parse_json(&dec3).unwrap()
        ));
    }
}
