//! `pgx-cpic` v3 Core: Clean 3-Hook Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`:
//! - **Hook 1 (`PgxInvariantHook`)**: Dual-mode closed-profile validator + CPIC Genomics Reporting
//!   3.0.0 deterministic expander + canonical flat-component projection (with 100% open-world
//!   zero-coercion lossless fallback!).
//! - **Hook 2 (`PgxTermHook`)**: ~1.8 KiB Br11 CPIC Pharmacogenomics `TPK2` Domain Pack (203
//!   concepts across CPIC diplotypes, HGNC, LOINC, Genomics Reporting TBD codes, RxNorm) +
//!   domain-local exact URIs ahead of Tier-1 THO 7.5.0.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod cpic;
pub mod hook;

use core::cell::OnceCell;

use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::entropy::brotli_wrap::decompress_asset_br;
use shc2_fhir_engine::{
    decode_card_envelope, encode_card_envelope, EngineConfig, Result, TerminologyPackHook,
    Tier1Assets, Tpk2Pack,
};

use crate::hook::PgxInvariantHook;

/// Embedded Tier-3 CPIC Pharmacogenomics `TPK2` v2 Domain Pack (~1.8 KiB Br11).
pub static EMBEDDED_PGX_DOMAIN_TPK_BR: &[u8] = include_bytes!("../assets/pgx-cpic.tpk.br");

/// Domain-local exact URIs stacked ahead of Tier-1's universal roots (1-byte IDs!).
const PGX_DOMAIN_URIS: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle",
    "https://cpicpgx.org/diplotype",
    "http://www.genenames.org",
    "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs",
    "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report",
    "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genotype",
    "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/therapeutic-implication",
    "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
];

static PGX_HOOK: PgxInvariantHook = PgxInvariantHook;

/// Lazily decompressed Tier-1 + Tier-3 CPIC assets (decompressed at most ONCE per instance).
pub struct PgxAssets {
    pub tier1: Tier1Assets,
    domain_pack: OnceCell<Tpk2Pack>,
}

impl Default for PgxAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl PgxAssets {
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
        let raw = decompress_asset_br(EMBEDDED_PGX_DOMAIN_TPK_BR)?;
        let pack = Tpk2Pack::from_bytes(raw)?;
        let _ = self.domain_pack.set(pack);
        Ok(self.domain_pack.get().unwrap())
    }
}

struct PgxTermHook<'a> {
    packs: [&'a Tpk2Pack; 1],
}

impl<'a> TerminologyPackHook for PgxTermHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        PGX_DOMAIN_URIS
    }
}

fn make_config<'a>(term_hook: &'a PgxTermHook<'a>) -> EngineConfig<'a> {
    EngineConfig {
        invariant_hook: Some(&PGX_HOOK),
        term_hook: Some(term_hook),
        predictor_hooks: &[],
        min_template_group_size: 4,
        nested_col_min_len: 8,
        enable_lzma1: true,
        enable_act6f: true,
        custom_dict: None,
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &PgxAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = PgxTermHook { packs: [pack] };
    let cfg = make_config(&term_hook);
    match decode_card_envelope(m, &assets.tier1, &cfg, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &PgxAssets, inp: &[u8]) -> Out {
    let pack = match assets.domain_pack() {
        Ok(p) => p,
        Err(e) => return fail(m, e.to_kit_error()),
    };
    let term_hook = PgxTermHook { packs: [pack] };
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

    fn run_rt(assets: &PgxAssets, inp: &[u8]) -> (alloc::vec::Vec<u8>, alloc::vec::Vec<u8>) {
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
        assert_eq!(
            re.status,
            St::Ok as u32,
            "re-encode failed: {}",
            core::str::from_utf8(re.data).unwrap_or("?")
        );
        assert_eq!(re.data, wire.as_slice(), "wire not idempotent");
        (wire, decoded)
    }

    #[test]
    fn closed_profile_and_negative_rejection() {
        let assets = PgxAssets::new();
        let valid = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle"]},"type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-patient"]},"name":[{"family":"Rivera","given":["Elena"]}],"birthDate":"1985-04-12"}},{"fullUrl":"resource:1","resource":{"resourceType":"DiagnosticReport","id":"pgx-report","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genomic-report"]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0074","code":"GE","display":"Genetics"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"51969-4","display":"Genetic analysis report"}],"text":"CPIC Pharmacogenomics Diplotype Panel"},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-03-15","result":[{"reference":"resource:2"}]}},{"fullUrl":"resource:2","resource":{"resourceType":"Observation","id":"geno-cyp2c19","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genotype"]},"status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"laboratory","display":"Laboratory"}]},{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0074","code":"GE","display":"Genetics"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"84413-4","display":"Genotype display name"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-03-15","valueCodeableConcept":{"text":"*2/*2"},"component":[{"code":{"coding":[{"system":"http://loinc.org","code":"48018-6","display":"Gene studied [ID]"}]},"valueCodeableConcept":{"coding":[{"system":"http://www.genenames.org","code":"HGNC:2621","display":"CYP2C19"}],"text":"CYP2C19"}}]}}]}}"#;

        let (_wire, dec) = run_rt(&assets, valid);
        let parsed = parse_json(&dec).unwrap();
        let entries = parsed
            .get("bundle")
            .unwrap()
            .get("entry")
            .unwrap()
            .as_array()
            .unwrap();
        // Patient + DiagnosticReport + Genotype + Phenotype + 6 CYP2C19 PM implications = 10 entries
        assert_eq!(entries.len(), 10);

        // Invalid date in closed profile -> rejected
        let bad = alloc::string::String::from_utf8_lossy(valid).replace("2026-03-15", "2026-02-30");
        let mut m = TestMem { pos: 0 };
        let enc_bad = encode(&mut m, &assets, bad.as_bytes());
        assert_ne!(enc_bad.status, St::Ok as u32);
    }

    #[test]
    fn open_world_genomics_reporting_lossless_roundtrip() {
        let assets = PgxAssets::new();
        let open_world = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-pgx-1","telecom":[{"system":"phone","value":"+1-555-0100"}],"name":[{"family":"OpenWorld","given":["Ada"]}]}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"DetectedIssue","id":"di-1","status":"final","code":{"text":"Open-world clinical decision support alert"}}}]}}"#;

        let (_wire, dec) = run_rt(&assets, open_world);
        assert!(hook::json_eq(
            &parse_json(open_world).unwrap(),
            &parse_json(&dec).unwrap()
        ));

        // Link-only envelope works in v3
        let shl_only = br#"{"shlink":{"url":"https://shl.example.org/pgx/1","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}"#;
        let (_w2, d2) = run_rt(&assets, shl_only);
        assert!(hook::json_eq(
            &parse_json(shl_only).unwrap(),
            &parse_json(&d2).unwrap()
        ));
    }
}
