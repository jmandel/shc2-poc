//! `adi-polst` Core: Advance Directives, Healthcare Proxy & Portable Medical Orders (ADI / POLST).
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics, strict canonicality,
//! Full FHIR Lockdown (`{ "bundle": Shc2AdiPolstBundle, "shlink"?: ShlInput }`).

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod sha256;
pub mod wire;

use shc2_codec_kit::{fail, malformed, Mem, Out};

pub fn encode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let mut model = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    // Deterministic UUID v5 Bundle.identifier folding:
    // If input supplies `{ "system": "urn:ietf:rfc:3986", "value": "urn:uuid:<uuid>" }` matching
    // the deterministic RFC 4122 UUID v5 derived from `SHA-256(wire)` with
    // `has_bundle_identifier = false`, fold to `has_bundle_identifier = false` so
    // `shc_encode(shc_decode(wire)) === wire` bit-for-bit at 0 extra wire bytes.
    if model.has_bundle_identifier
        && model.pool.slice_ref(model.bundle_identifier_system) == b"urn:ietf:rfc:3986"
    {
        let id_val = model.pool.slice_ref(model.bundle_identifier_value);
        if id_val.len() == 45 && id_val.starts_with(b"urn:uuid:") {
            let target_uuid = id_val.get(9..45).unwrap_or(&[]);
            model.has_bundle_identifier = false;
            if let Ok(candidate) = wire::encode_wire(mem, &model) {
                let digest = sha256::sha256(candidate);
                let derived = sha256::format_uuid_v5(&digest);
                if target_uuid == derived.as_slice() {
                    return Out { status: 0, data: candidate };
                }
            }
            model.has_bundle_identifier = true;
        }
    }
    match wire::encode_wire(mem, &model) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let model = match wire::decode_wire(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    // Strict canonicality check: re-encoding the decoded model MUST match input bit-for-bit.
    match wire::encode_wire(mem, &model) {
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

    fn minimal_proxy_bundle(extra_bundle_fields: &str) -> String {
        std::format!(
            r#"{{
              "resourceType": "Bundle",
              "meta": {{ "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle"] }},
              {extra_bundle_fields}
              "type": "document",
              "timestamp": "2026-04-01T00:00:00Z",
              "entry": [
                {{
                  "fullUrl": "resource:0",
                  "resource": {{
                    "resourceType": "Composition",
                    "id": "0",
                    "meta": {{ "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-composition"] }},
                    "status": "final",
                    "type": {{ "coding": [{{ "system": "http://loinc.org", "code": "42348-3", "display": "Advance Healthcare Directives" }}] }},
                    "category": [{{ "coding": [{{ "system": "http://loinc.org", "code": "42348-3", "display": "Advance Healthcare Directives" }}] }}],
                    "subject": {{ "reference": "resource:1" }},
                    "date": "2026-04-01T00:00:00Z",
                    "author": [{{ "reference": "resource:1" }}],
                    "title": "Advance Healthcare Directive",
                    "section": [
                      {{
                        "title": "Healthcare Agents",
                        "code": {{ "coding": [{{ "system": "http://loinc.org", "code": "81335-2", "display": "Patient Healthcare agent" }}] }},
                        "text": {{ "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>Priority 1: Carlos Rivera</li></ul></div>" }},
                        "entry": [{{ "reference": "resource:2" }}]
                      }},
                      {{
                        "title": "Advance Directive Consent and Authority",
                        "code": {{ "coding": [{{ "system": "http://loinc.org", "code": "42348-3", "display": "Advance Healthcare Directives" }}] }},
                        "text": {{ "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>Effective 2026-04-01</li></ul></div>" }},
                        "entry": [{{ "reference": "resource:3" }}]
                      }}
                    ]
                  }}
                }},
                {{
                  "fullUrl": "resource:1",
                  "resource": {{
                    "resourceType": "Patient",
                    "id": "1",
                    "meta": {{ "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-patient"] }},
                    "name": [{{ "family": "Rivera", "given": ["Elena"] }}],
                    "birthDate": "1979-04-12"
                  }}
                }},
                {{
                  "fullUrl": "resource:2",
                  "resource": {{
                    "resourceType": "RelatedPerson",
                    "id": "2",
                    "meta": {{ "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-proxy"] }},
                    "active": true,
                    "patient": {{ "reference": "resource:1" }},
                    "relationship": [
                      {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/v3-RoleCode", "code": "HPOWATT", "display": "healthcare power of attorney" }}], "text": "Priority 1: Full healthcare authority" }},
                      {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/v3-RoleCode", "code": "SPS", "display": "spouse" }}] }}
                    ],
                    "name": [{{ "text": "Carlos Rivera" }}],
                    "telecom": [{{ "system": "phone", "value": "+1-617-555-0192", "use": "mobile", "rank": 1 }}]
                  }}
                }},
                {{
                  "fullUrl": "resource:3",
                  "resource": {{
                    "resourceType": "Consent",
                    "id": "3",
                    "meta": {{ "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-consent"] }},
                    "status": "active",
                    "scope": {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/consentscope", "code": "adr", "display": "Advanced Care Directive" }}] }},
                    "category": [{{ "coding": [{{ "system": "http://loinc.org", "code": "42348-3", "display": "Advance Healthcare Directives" }}] }}],
                    "patient": {{ "reference": "resource:1" }},
                    "dateTime": "2026-04-01",
                    "policyRule": {{ "text": "Unspecified jurisdiction" }},
                    "provision": {{
                      "type": "permit",
                      "period": {{ "start": "2026-04-01" }},
                      "actor": [
                        {{
                          "role": {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/v3-RoleCode", "code": "HPOWATT", "display": "healthcare power of attorney" }}], "text": "Full healthcare authority" }},
                          "reference": {{ "reference": "resource:2" }}
                        }}
                      ]
                    }}
                  }}
                }}
              ]
            }}"#
        )
    }

    #[test]
    fn minimal_proxy_and_deterministic_uuid_v5_folding() {
        let input = std::format!(r#"{{"bundle":{}}}"#, minimal_proxy_bundle(""));
        let (_wire, decoded) = run_roundtrip(&input);
        assert!(decoded.starts_with("{\"bundle\":{"));
        assert!(decoded.contains("\"https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle\""));
        assert!(decoded.contains("\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:"));
        assert!(decoded.contains("\"policyRule\":{\"text\":\"Unspecified jurisdiction\"}"));
    }

    #[test]
    fn explicit_bundle_identifier_and_timestamp_roundtrip() {
        let b = minimal_proxy_bundle(
            r#""identifier":{"system":"urn:ietf:rfc:3986","value":"urn:uuid:11111111-2222-4333-8444-555555555555"},"#,
        )
        .replace(
            r#""timestamp": "2026-04-01T00:00:00Z""#,
            r#""timestamp": "2026-04-01T14:30:00Z""#,
        );
        let (_wire, decoded) = run_roundtrip(&std::format!(r#"{{"bundle":{b}}}"#));
        assert!(decoded.contains("\"identifier\":{\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:11111111-2222-4333-8444-555555555555\"}"));
        assert!(decoded.contains("\"timestamp\":\"2026-04-01T14:30:00Z\""));
    }

    #[test]
    fn rejects_invalid_envelope_and_closed_profile_violations() {
        expect_encode_err("{}");
        expect_encode_err(&minimal_proxy_bundle(""));
        // Missing policyRule (ppc-1)
        let no_pr = minimal_proxy_bundle("").replace(r#""policyRule": { "text": "Unspecified jurisdiction" },"#, "");
        expect_encode_err(&std::format!(r#"{{"bundle":{no_pr}}}"#));
        // entered-in-error Consent
        let eie = minimal_proxy_bundle("").replace(r#""status": "active""#, r#""status": "entered-in-error""#);
        expect_encode_err(&std::format!(r#"{{"bundle":{eie}}}"#));
        // Primitive extension
        let pext = minimal_proxy_bundle("").replace(
            r#""birthDate": "1979-04-12""#,
            r#""birthDate": "1979-04-12", "_birthDate": {"extension":[{"url":"https://example.org/x","valueString":"y"}]}"#,
        );
        expect_encode_err(&std::format!(r#"{{"bundle":{pext}}}"#));
    }
}
