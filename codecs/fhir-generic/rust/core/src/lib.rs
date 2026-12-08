//! `fhir-generic` v3 (`id: 1`, strictly Tier 1 Pure-Spec Generic Core).
//!
//! Thin `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]` wrapper over `shc2-fhir-engine`
//! with strictly empty Tier-2/3 hooks:
//! - Official HL7 FHIR R4/R5 Core Schema (`FSHM` v1) + 33 universal spec URLs (0% IG scraping)
//! - Official HL7 Core + THO 7.5.0 terminology pack (`TPK2` v2, 62,508 concepts / 1,254 systems)
//! - Pure-Spec Hot-Last `SpecDict-2M` dictionary (R4 Core + THO 7.5.0 ONLY, 0 example resources)
//! - `Hybrid-B` templates + `minLen >= 8` Nested Backbone + `L2..L5` + `Act6F-Rng` + `Brotli-11` / `LZMA1(lc=0)`

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

use shc2_codec_kit::mem::{alloc, fail, Mem, Out, St};
use shc2_fhir_engine::{decode_card_envelope, encode_card_envelope, EngineConfig, Tier1Assets};

/// Strictly Tier-1 Pure-Spec configuration (empty Tier-2/3 hooks).
pub const TIER1_CONFIG: EngineConfig<'static> = EngineConfig::tier1_generic();

pub fn decode<M: Mem>(m: &mut M, assets: &Tier1Assets, inp: &[u8]) -> Out {
    match decode_card_envelope(m, assets, &TIER1_CONFIG, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn encode<M: Mem>(m: &mut M, assets: &Tier1Assets, inp: &[u8]) -> Out {
    match encode_card_envelope(m, assets, &TIER1_CONFIG, inp) {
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
    use shc2_fhir_engine::{
        parse_json, FLAG_ENTROPY_RAW, FLAG_ENTROPY_RESERVED, FLAG_HAS_SHLINK,
    };

    struct TestMem {
        buf: alloc::vec::Vec<u8>,
        pos: usize,
    }

    impl TestMem {
        fn new() -> Self {
            Self {
                buf: vec![0u8; 4 * 1024 * 1024],
                pos: 0,
            }
        }
    }

    // Safe fixed-buffer Mem for unit testing without unsafe code:
    // Use boxed slice leaked via Box::leak (100% safe Rust!).
    impl Mem for TestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            let _ = (&self.buf, self.pos);
            let v = vec![T::default(); n];
            self.pos += n * core::mem::size_of::<T>();
            Some(alloc::boxed::Box::leak(v.into_boxed_slice()))
        }

        fn used(&self) -> usize {
            self.pos
        }
    }

    #[test]
    fn round_trip_bundle_and_shlink() {
        let assets = Tier1Assets::new();
        let mut m = TestMem::new();
        let inp = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","name":[{"family":"Rivera","given":["Elena"]}],"birthDate":"1988-04-12"}}]},"shlink":{"url":"https://shl.example.org/m/abc","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","flag":"L"}}"#;
        let enc = encode(&mut m, &assets, inp);
        assert_eq!(enc.status, St::Ok as u32);
        assert_ne!(enc.data[0] & FLAG_HAS_SHLINK, 0);

        let dec = decode(&mut m, &assets, enc.data);
        assert_eq!(dec.status, St::Ok as u32);
        let a = parse_json(inp).unwrap();
        let b = parse_json(dec.data).unwrap();
        assert_eq!(a.get("shlink"), b.get("shlink"));
        assert_eq!(
            a.get("bundle").unwrap().get("type"),
            b.get("bundle").unwrap().get("type")
        );
    }

    #[test]
    fn shlink_only_and_raw_and_errors() {
        let assets = Tier1Assets::new();
        let mut m = TestMem::new();

        // SHLink-only
        let shl = br#"{"shlink":{"url":"https://shl.example.org/m/1","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}"#;
        let enc = encode(&mut m, &assets, shl);
        assert_eq!(enc.status, St::Ok as u32);
        assert_eq!(enc.data[0], FLAG_HAS_SHLINK);
        let dec = decode(&mut m, &assets, enc.data);
        assert_eq!(dec.status, St::Ok as u32);
        assert_eq!(dec.data, shl);

        // Raw uncompressed Bundle
        let raw_json = br#"{"resourceType":"Bundle","entry":[]}"#;
        let mut raw_wire = alloc::vec::Vec::with_capacity(1 + raw_json.len());
        raw_wire.push(FLAG_ENTROPY_RAW);
        raw_wire.extend_from_slice(raw_json);
        let dec_raw = decode(&mut m, &assets, &raw_wire);
        assert_eq!(dec_raw.status, St::Ok as u32);
        assert_eq!(dec_raw.data, br#"{"bundle":{"resourceType":"Bundle","entry":[]}}"#);

        // Reserved entropy mode -> UNSUPPORTED
        let unsup = decode(&mut m, &assets, &[FLAG_ENTROPY_RESERVED | 0x01, 0x00]);
        assert_eq!(unsup.status, St::Unsupported as u32);

        // Bare Bundle -> MALFORMED
        let bare = encode(&mut m, &assets, raw_json);
        assert_eq!(bare.status, St::Malformed as u32);
    }
}
