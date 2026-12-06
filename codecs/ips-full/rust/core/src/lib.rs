//! `ips-full` Core: 732,411-concept HL7 FHIR R4 IPS 2.0.1 + SHC2 Closed Profiles + `shlink` Codec.
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics, strict canonicality.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod sha256;
pub mod wire;

use shc2_codec_kit::{fail, malformed, Mem, Out};
use shc2_termpack::TermPack;

/// Embedded Tier T7 `TPK1` terminology pack (SNOMED CT US, LOINC 2.83, RxNorm 2026,
/// ICD-10-CM 2026, WHO ATC, EDQM, UCUM Common, CVX, HCPCS 2025, IPS Absent/Unknown).
pub static TERMPACK_BYTES: &[u8] = include_bytes!("termpack.tpk");

pub fn termpack() -> Option<TermPack<'static>> {
    TermPack::parse(TERMPACK_BYTES)
}

pub fn encode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let Some(tp) = termpack() else {
        return fail(mem, malformed("embedded termpack corrupt"));
    };
    let mut model = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    // Deterministic UUID v5 Bundle.identifier folding:
    // If input provides `{ "system": "urn:ietf:rfc:3986", "value": "urn:uuid:<uuid>" }` where
    // `<uuid>` matches the deterministic UUID v5 of the `has_bundle_identifier = false` wire
    // payload, fold to `has_bundle_identifier = false` so `shc_encode(shc_decode(wire)) === wire`
    // bit-for-bit without wasting string-pool bytes.
    if model.has_clinical
        && model.has_bundle_identifier
        && model.has_bundle_identifier_system
        && model.pool.slice_ref(model.bundle_identifier_system) == b"urn:ietf:rfc:3986"
    {
        let id_val = model.pool.slice_ref(model.bundle_identifier_value);
        if id_val.len() == 45 && id_val.starts_with(b"urn:uuid:") {
            let target_uuid = id_val.get(9..45).unwrap_or(&[]);
            model.has_bundle_identifier = false;
            if let Ok(candidate) = wire::encode_model(mem, &tp, &model) {
                let digest = sha256::sha256(candidate);
                let derived = sha256::format_uuid_v5(&digest);
                if target_uuid == derived.as_slice() {
                    return Out { status: 0, data: candidate };
                }
            }
            model.has_bundle_identifier = true;
        }
    }
    match wire::encode_model(mem, &tp, &model) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let Some(tp) = termpack() else {
        return fail(mem, malformed("embedded termpack corrupt"));
    };
    let model = match wire::decode_model(mem, &tp, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    // Strict canonicality check: re-encoding the decoded model MUST match input bit-for-bit.
    match wire::encode_model(mem, &tp, &model) {
        Ok(re) => {
            if re != input {
                return fail(mem, malformed("card is not in canonical form"));
            }
        }
        Err(e) => return fail(mem, e),
    }
    let digest = sha256::sha256(input);
    match bundle::emit_output(mem, &model, &digest) {
        Ok(json_bytes) => Out { status: 0, data: json_bytes },
        Err(e) => fail(mem, e),
    }
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use shc2_codec_kit::Pod;
    use std::boxed::Box;
    use std::string::String;
    use std::vec;
    use std::vec::Vec;

    struct SafeTestMem {
        used: usize,
    }

    impl Mem for SafeTestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            let slice = Box::leak(vec![T::default(); n].into_boxed_slice());
            self.used += n * core::mem::size_of::<T>();
            Some(slice)
        }
        fn used(&self) -> usize {
            self.used
        }
    }

    fn run_roundtrip(json_in: &str) -> (Vec<u8>, String) {
        let mut mem_enc = SafeTestMem { used: 0 };
        let enc = encode(&mut mem_enc, json_in.as_bytes());
        assert_eq!(
            enc.status,
            0,
            "encode failed: {}",
            core::str::from_utf8(enc.data).unwrap_or("?")
        );
        let wire_bytes = enc.data.to_vec();

        let mut mem_dec = SafeTestMem { used: 0 };
        let dec = decode(&mut mem_dec, &wire_bytes);
        assert_eq!(
            dec.status,
            0,
            "decode failed: {}",
            core::str::from_utf8(dec.data).unwrap_or("?")
        );
        let out_str = String::from_utf8(dec.data.to_vec()).expect("valid utf8");

        // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
        let mut mem_re = SafeTestMem { used: 0 };
        let re = encode(&mut mem_re, out_str.as_bytes());
        assert_eq!(
            re.status,
            0,
            "re-encode failed: {}",
            core::str::from_utf8(re.data).unwrap_or("?")
        );
        assert_eq!(re.data, wire_bytes.as_slice(), "wire2 !== wire1 (not idempotent)");

        (wire_bytes, out_str)
    }

    fn expect_encode_err(json_in: &str) {
        let mut mem = SafeTestMem { used: 0 };
        let enc = encode(&mut mem, json_in.as_bytes());
        assert_ne!(enc.status, 0, "expected encode error for: {json_in}");
    }

    fn minimal_bundle_json(extra_bundle_fields: &str) -> String {
        std::format!(
            r#"{{
              "resourceType": "Bundle",
              "meta": {{ "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle"] }},
              {extra_bundle_fields}
              "type": "document",
              "timestamp": "2026-04-02T00:00:00Z",
              "entry": [
                {{
                  "fullUrl": "resource:0",
                  "resource": {{
                    "resourceType": "Composition",
                    "id": "0",
                    "status": "final",
                    "type": {{ "coding": [{{ "system": "http://loinc.org", "code": "60591-5" }}] }},
                    "subject": {{ "reference": "resource:1" }},
                    "date": "2026-04-02T00:00:00Z",
                    "author": [{{ "reference": "resource:2" }}],
                    "title": "International Patient Summary",
                    "custodian": {{ "reference": "resource:2" }},
                    "section": [
                      {{
                        "title": "Allergies and Intolerances",
                        "code": {{ "coding": [{{ "system": "http://loinc.org", "code": "48765-2" }}] }},
                        "text": {{ "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">Unavailable</div>" }},
                        "emptyReason": {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "unavailable" }}] }}
                      }},
                      {{
                        "title": "Medication List",
                        "code": {{ "coding": [{{ "system": "http://loinc.org", "code": "10160-0" }}] }},
                        "text": {{ "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">Not asked</div>" }},
                        "emptyReason": {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "notasked" }}] }}
                      }},
                      {{
                        "title": "Problem List",
                        "code": {{ "coding": [{{ "system": "http://loinc.org", "code": "11450-4" }}] }},
                        "text": {{ "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">Nil known</div>" }},
                        "emptyReason": {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "nilknown" }}] }}
                      }}
                    ]
                  }}
                }},
                {{
                  "fullUrl": "resource:1",
                  "resource": {{
                    "resourceType": "Patient",
                    "id": "1",
                    "identifier": [{{ "system": "http://hospital.example.org/mrn", "value": "MRN-1" }}],
                    "name": [{{ "family": "Doe", "given": ["Jane"] }}],
                    "gender": "female",
                    "birthDate": "1980-05-12"
                  }}
                }},
                {{
                  "fullUrl": "resource:2",
                  "resource": {{
                    "resourceType": "Organization",
                    "id": "2",
                    "name": "Example Clinic",
                    "address": [{{ "country": "US" }}]
                  }}
                }}
              ]
            }}"#
        )
    }

    #[test]
    fn sha256_known_vector_and_uuid_v5() {
        let digest = sha256::sha256(b"abc");
        let expected: [u8; 32] = [
            0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d, 0xae,
            0x22, 0x23, 0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10, 0xff, 0x61,
            0xf2, 0x00, 0x15, 0xad,
        ];
        assert_eq!(digest, expected);
        let uuid = sha256::format_uuid_v5(&digest);
        let s = core::str::from_utf8(&uuid).unwrap();
        assert_eq!(s, "ba7816bf-8f01-5fea-8141-40de5dae2223");
    }

    #[test]
    fn minimal_empty_reasons_and_deterministic_uuid_v5_folding() {
        let input = std::format!(r#"{{"bundle":{}}}"#, minimal_bundle_json(""));
        let (_wire, decoded) = run_roundtrip(&input);
        assert!(decoded.starts_with("{\"bundle\":{"));
        assert!(decoded.contains("\"https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle\""));
        assert!(decoded.contains("\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:"));
        assert!(decoded.contains("\"code\":\"unavailable\",\"display\":\"Unavailable\""));
        assert!(decoded.contains("\"code\":\"notasked\",\"display\":\"Not Asked\""));
        assert!(decoded.contains("\"code\":\"nilknown\",\"display\":\"Nil Known\""));
        assert!(decoded.contains("\"system\":\"http://hospital.example.org/mrn\",\"value\":\"MRN-1\""));
    }

    #[test]
    fn explicit_bundle_identifier_and_distinct_timestamp_roundtrip() {
        let b = minimal_bundle_json(
            r#""identifier":{"system":"urn:ietf:rfc:3986","value":"urn:uuid:11111111-2222-4333-8444-555555555555"},"#,
        )
        .replace(
            r#""timestamp": "2026-04-02T00:00:00Z""#,
            r#""timestamp": "2026-04-02T14:30:00Z""#,
        );
        let input = std::format!(r#"{{"bundle":{b}}}"#);
        let (_wire, decoded) = run_roundtrip(&input);
        assert!(decoded.contains("\"identifier\":{\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:11111111-2222-4333-8444-555555555555\"}"));
        assert!(decoded.contains("\"timestamp\":\"2026-04-02T14:30:00Z\""));
        assert!(decoded.contains("\"date\":\"2026-04-02T00:00:00Z\""));
    }

    #[test]
    fn shlink_only_and_bundle_with_shlink_roundtrip() {
        let shl = r#"{"url":"https://shl.example.org/m/abc","key":"dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA","flag":"LP","exp":1798761600,"label":"Full IPS"}"#;
        let (_w1, d1) = run_roundtrip(&std::format!(r#"{{"shlink":{shl}}}"#));
        assert!(d1.starts_with("{\"shlink\":{"));
        assert!(!d1.contains("\"bundle\""));

        let (_w2, d2) = run_roundtrip(&std::format!(
            r#"{{"bundle":{},"shlink":{shl}}}"#,
            minimal_bundle_json("")
        ));
        assert!(d2.starts_with("{\"bundle\":{"));
        assert!(d2.contains(",\"shlink\":{"));
    }

    #[test]
    fn rejects_invalid_envelope_and_closed_fhir_violations() {
        // Empty object rejected
        expect_encode_err("{}");
        // Bare Bundle rejected (must be wrapped in { "bundle": ... })
        expect_encode_err(&minimal_bundle_json(""));
        // Unknown top-level key rejected
        expect_encode_err(&std::format!(
            r#"{{"bundle":{},"extra":1}}"#,
            minimal_bundle_json("")
        ));
        // Patient.telecom rejected
        let pat_telecom = minimal_bundle_json("").replace(
            r#""gender": "female""#,
            r#""gender": "female", "telecom": [{"system":"phone","value":"555-1234"}]"#,
        );
        expect_encode_err(&std::format!(r#"{{"bundle":{pat_telecom}}}"#));
        // Primitive extension rejected
        let prim_ext = minimal_bundle_json("").replace(
            r#""status": "final""#,
            r#""status": "final", "_status": {"extension":[{"url":"https://example.org/x","valueString":"y"}]}"#,
        );
        expect_encode_err(&std::format!(r#"{{"bundle":{prim_ext}}}"#));
        // Unsupported Plan of Care section rejected
        let plan_of_care = minimal_bundle_json("").replace(
            r#""code": "11450-4""#,
            r#""code": "18776-5""#,
        );
        expect_encode_err(&std::format!(r#"{{"bundle":{plan_of_care}}}"#));
    }
}
