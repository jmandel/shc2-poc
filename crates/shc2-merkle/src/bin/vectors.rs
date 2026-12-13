//! Regenerate the self-contained test corpus from an already built store.
use serde_json::{json, Value};
use shc2_merkle::{
    hex_decode_hash, hex_encode,
    json_text::{parse_json_exact, to_json_exact},
    MerkleEngine, MerkleStore, Sha256Hash,
};
use std::{collections::BTreeMap, path::Path};
fn main() {
    let mut args = std::env::args_os().skip(1);
    let out = args.next().expect("vectors OUTPUT.md [PACKS_DIR]");
    let dir = args
        .next()
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/generated/packs"));
    let index: Value =
        serde_json::from_slice(&std::fs::read(dir.join("manifests.json")).unwrap()).unwrap();
    let hash = |name: &str| hex_decode_hash(index["manifests"][name].as_str().unwrap()).unwrap();
    emit_golden_vectors(
        &dir.join("objects"),
        hash("a0_baseline"),
        hash("ips"),
        Path::new(&out),
    );
}

fn emit_golden_vectors(
    objects_dir: &Path,
    a0_hash: Sha256Hash,
    ips_hash: Sha256Hash,
    out_path: &Path,
) {
    use shc2_merkle::cbor::{to_cbor_bytes, CborVal};
    use shc2_merkle::range::{BitModel, RangeEncoder};
    use shc2_merkle::schema::{
        ELEM_FLAG_HAS_VS, ELEM_FLAG_IS_ARRAY, ELEM_FLAG_IS_CHOICE, TYPE_KIND_BACKBONE,
        TYPE_KIND_COMPLEX, TYPE_KIND_RESOURCE,
    };
    use shc2_merkle::{
        FhirElemDef, FhirTypeDef, ManifestObj, PriorObj, SchemaObj, TableObj, TableRule,
        ValueSetDef, ViewObj, VocabConcept, VocabObj, VocabSystem,
    };

    // 1. Canonical RFC 8949 §4.2 CBOR golden vector
    let cbor_val = CborVal::Map(vec![
        (CborVal::Text("aa".into()), CborVal::Int(1)),
        (CborVal::Text("b".into()), CborVal::Int(2)),
        (CborVal::Text("a".into()), CborVal::Int(3)),
    ]);
    let cbor_bytes = to_cbor_bytes(&cbor_val).unwrap();

    // 2. 32-bit Carryless RangeCoder golden vector
    let raw_bits: &[(u8, u16)] = &[
        (0, 32768),
        (1, 16384),
        (0, 50000),
        (1, 1000),
        (0, 65535),
        (1, 1),
    ];
    let kt_bits: &[u8] = &[0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 0];
    let uniforms: &[(u32, u32)] = &[(0, 1), (3, 7), (42, 100), (65534, 65535), (123456, 350000)];
    let mut renc = RangeEncoder::new();
    for &(b, p0) in raw_bits {
        renc.enc_bit(b != 0, p0);
    }
    let mut bm = BitModel::default();
    for &b in kt_bits {
        bm.enc(&mut renc, b != 0);
    }
    for &(v, lim) in uniforms {
        renc.enc_uniform(v, lim);
    }
    let rc_bytes = renc.finish();

    // Separate arithmetic stream for the prediction gate and conditional index.
    let decisions = [1usize, 3, 0, 1, 2, 0, 0, 1, 2, 2, 1, 0];
    let mut gate = shc2_merkle::range::AdaptiveModel::from_weights(&[1, 4], 16);
    let mut index = shc2_merkle::range::AdaptiveModel::uniform(3, 8);
    let mut pred = RangeEncoder::new();
    for decision in decisions {
        gate.enc(&mut pred, usize::from(decision != 0));
        if decision != 0 {
            index.enc(&mut pred, decision - 1);
        }
    }

    // 3. Self-contained MKV1 store.
    let mut mstore = MerkleStore::new_memory();
    let mini_schema = SchemaObj {
        id: "conformance-mini-r4".into(),
        fhir_version: "R4".into(),
        primitives: vec![
            "boolean".into(),
            "code".into(),
            "date".into(),
            "dateTime".into(),
            "decimal".into(),
            "id".into(),
            "integer".into(),
            "string".into(),
            "uri".into(),
        ],
        url_prefixes: vec!["http://hl7.org/fhir/".into()],
        valuesets: vec![
            ValueSetDef {
                codes: vec!["collection".into(), "document".into(), "searchset".into()],
            },
            ValueSetDef {
                codes: vec!["final".into(), "preliminary".into()],
            },
            ValueSetDef {
                codes: vec![
                    "female".into(),
                    "male".into(),
                    "other".into(),
                    "unknown".into(),
                ],
            },
        ],
        types: vec![
            FhirTypeDef {
                name: "Bundle".into(),
                kind: TYPE_KIND_RESOURCE,
                elements: vec![
                    FhirElemDef {
                        name: "type".into(),
                        flags: ELEM_FLAG_HAS_VS,
                        types: vec!["code".into()],
                        vs_idx: Some(0),
                    },
                    FhirElemDef {
                        name: "entry".into(),
                        flags: ELEM_FLAG_IS_ARRAY,
                        types: vec!["Bundle.entry".into()],
                        vs_idx: None,
                    },
                ],
            },
            FhirTypeDef {
                name: "Bundle.entry".into(),
                kind: TYPE_KIND_BACKBONE,
                elements: vec![
                    FhirElemDef {
                        name: "fullUrl".into(),
                        flags: 0,
                        types: vec!["uri".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "resource".into(),
                        flags: 0,
                        types: vec!["Resource".into()],
                        vs_idx: None,
                    },
                ],
            },
            FhirTypeDef {
                name: "Patient".into(),
                kind: TYPE_KIND_RESOURCE,
                elements: vec![
                    FhirElemDef {
                        name: "gender".into(),
                        flags: ELEM_FLAG_HAS_VS,
                        types: vec!["code".into()],
                        vs_idx: Some(2),
                    },
                    FhirElemDef {
                        name: "birthDate".into(),
                        flags: 0,
                        types: vec!["date".into()],
                        vs_idx: None,
                    },
                ],
            },
            FhirTypeDef {
                name: "Observation".into(),
                kind: TYPE_KIND_RESOURCE,
                elements: vec![
                    FhirElemDef {
                        name: "status".into(),
                        flags: ELEM_FLAG_HAS_VS,
                        types: vec!["code".into()],
                        vs_idx: Some(1),
                    },
                    FhirElemDef {
                        name: "code".into(),
                        flags: 0,
                        types: vec!["CodeableConcept".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "effective".into(),
                        flags: ELEM_FLAG_IS_CHOICE,
                        types: vec!["dateTime".into(), "date".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "value".into(),
                        flags: ELEM_FLAG_IS_CHOICE,
                        types: vec!["Quantity".into(), "string".into()],
                        vs_idx: None,
                    },
                ],
            },
            FhirTypeDef {
                name: "CodeableConcept".into(),
                kind: TYPE_KIND_COMPLEX,
                elements: vec![
                    FhirElemDef {
                        name: "coding".into(),
                        flags: ELEM_FLAG_IS_ARRAY,
                        types: vec!["Coding".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "text".into(),
                        flags: 0,
                        types: vec!["string".into()],
                        vs_idx: None,
                    },
                ],
            },
            FhirTypeDef {
                name: "Coding".into(),
                kind: TYPE_KIND_COMPLEX,
                elements: vec![
                    FhirElemDef {
                        name: "system".into(),
                        flags: 0,
                        types: vec!["uri".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "code".into(),
                        flags: 0,
                        types: vec!["code".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "display".into(),
                        flags: 0,
                        types: vec!["string".into()],
                        vs_idx: None,
                    },
                ],
            },
            FhirTypeDef {
                name: "Quantity".into(),
                kind: TYPE_KIND_COMPLEX,
                elements: vec![
                    FhirElemDef {
                        name: "value".into(),
                        flags: 0,
                        types: vec!["decimal".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "unit".into(),
                        flags: 0,
                        types: vec!["string".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "system".into(),
                        flags: 0,
                        types: vec!["uri".into()],
                        vs_idx: None,
                    },
                    FhirElemDef {
                        name: "code".into(),
                        flags: 0,
                        types: vec!["code".into()],
                        vs_idx: None,
                    },
                ],
            },
        ],
    };
    let h_schema = mstore.put_schema(&mini_schema).unwrap();
    let mut mini_tm = shc2_merkle::StaticTextModel {
        o0: [0u16; 256],
        o1_off: vec![0u32; 257],
        o1_pairs: Vec::new(),
        o2_keys: vec![((b't' as u16) << 8) | b'h' as u16],
        o2_off: vec![0, 1],
        o2_pairs: vec![(b'e', 40)],
        o3_keys: vec![((b't' as u32) << 16) | ((b'h' as u32) << 8) | b'e' as u32],
        o3_off: vec![0, 1],
        o3_pairs: vec![(b' ', 50)],
    };
    mini_tm.o0[b'e' as usize] = 32;
    mini_tm.o0[b't' as usize] = 24;
    mini_tm.o0[b' ' as usize] = 28;
    let h_tm = mstore.put_text_model(&mini_tm).unwrap();
    let mini_vocab_base = VocabObj {
        id: "conformance-loinc-base".into(),
        exact_uris: vec![
            "http://loinc.org".into(),
            "http://unitsofmeasure.org".into(),
        ],
        url_prefixes: vec!["http://".into()],
        systems: vec![VocabSystem::from_concepts(
            "http://loinc.org",
            vec![
                VocabConcept {
                    code: "8310-5".into(),
                    pt: "Body temperature".into(),
                    fsn: None,
                },
                VocabConcept {
                    code: "8867-4".into(),
                    pt: "Heart rate".into(),
                    fsn: None,
                },
            ],
        )
        .with_version(Some("2.78".into()), Some("intl".into()))],
        hot_weights: BTreeMap::from([(
            "http://loinc.org".into(),
            BTreeMap::from([("8310-5".into(), 100u16), ("8867-4".into(), 80u16)]),
        )]),
    };
    let h_vocab = mstore.put_vocab(&mini_vocab_base).unwrap();
    let mini_vocab_delta = VocabObj {
        id: "conformance-snomed-chunk".into(),
        systems: vec![VocabSystem::from_concepts(
            "http://snomed.info/sct",
            vec![VocabConcept {
                code: "38341003".into(),
                pt: "Hypertensive disorder".into(),
                fsn: Some("Hypertensive disorder (disorder)".into()),
            }],
        )
        .with_version(
            Some("http://snomed.info/sct/900000000000207008/version/20250101".into()),
            Some("intl".into()),
        )],
        ..Default::default()
    };
    let h_vocab_snomed = mstore.put_vocab(&mini_vocab_delta).unwrap();
    let mut mini_prior = PriorObj {
        id: "conformance-mini-prior".into(),
        ..Default::default()
    };
    mini_prior.text_dict_chunks.push("Cel".into());
    let h_prior = mstore.put_prior(&mini_prior).unwrap();
    let mini_table = TableObj {
        id: "conformance-mini-table".into(),
        tables: BTreeMap::from([(
            "vitals".into(),
            BTreeMap::from([(
                "temp".into(),
                json!({"code": "8310-5", "display": "Body temperature"}),
            )]),
        )]),
        table_rules: vec![TableRule {
            id: "vital_cc".into(),
            target_type: "CodeableConcept".into(),
            table: "vitals".into(),
            key_order: vec!["temp".into()],
            template: json!({"coding": [{"system": "http://loinc.org", "code": "{{code}}", "display": "{{display}}"}]}),
        }],
    };
    let h_table = mstore.put_table(&mini_table).unwrap();
    let h_view = mstore
        .put_view(&ViewObj {
            id: "conformance-mini-view".into(),
            predictions: vec![
                shc2_merkle::view::Prediction::new("Bundle", "type", json!("collection")),
                shc2_merkle::view::Prediction::new("Patient", "gender", json!("female")),
                shc2_merkle::view::Prediction::new("Patient", "gender", json!("male")),
                shc2_merkle::view::Prediction::new("Observation", "status", json!("final")),
            ],
            ..Default::default()
        })
        .unwrap();

    // Flat self-contained runtime manifests (no `inherits`)
    let h_base_m = mstore
        .put_manifest(&ManifestObj {
            id: "conformance-base-v1".into(),
            schema: Some(hex_encode(&h_schema)),
            text_model: Some(hex_encode(&h_tm)),
            ..Default::default()
        })
        .unwrap();
    let h_child_m = mstore
        .put_manifest(&ManifestObj {
            id: "conformance-domain-v1".into(),
            schema: Some(hex_encode(&h_schema)),
            dict: None,
            text_model: Some(hex_encode(&h_tm)),
            vocab: vec![hex_encode(&h_vocab), hex_encode(&h_vocab_snomed)],
            prior: vec![hex_encode(&h_prior)],
            table: vec![hex_encode(&h_table)],
            view: vec![hex_encode(&h_view)],
        })
        .unwrap();

    let all_obj_hashes = [
        h_schema,
        h_tm,
        h_vocab,
        h_vocab_snomed,
        h_prior,
        h_table,
        h_view,
        h_base_m,
        h_child_m,
    ];
    let mut objs_hex = BTreeMap::new();
    for h in all_obj_hashes {
        objs_hex.insert(hex_encode(&h), hex_encode(&mstore.get_raw(&h).unwrap()));
    }

    let mut sample_bundle = json!({
        "bundle": {
            "resourceType": "Bundle",
            "type": "collection",
            "entry": [
                {
                    "fullUrl": "resource:0",
                    "resource": {
                        "id": "0",
                        "resourceType": "Patient",
                        "gender": "female",
                        "birthDate": "1990-05-15"
                    }
                },
                {
                    "fullUrl": "resource:1",
                    "resource": {
                        "id": "1",
                        "resourceType": "Observation",
                        "status": "final",
                        "code": {
                            "coding": [{
                                "system": "http://loinc.org",
                                "code": "8310-5",
                                "display": "Body temperature"
                            }]
                        },
                        "effectiveDateTime": "2026-06-01T08:00:00Z",
                        "valueQuantity": {
                            "value": null,
                            "unit": "Cel",
                            "system": "http://unitsofmeasure.org",
                            "code": "Cel"
                        }
                    }
                }
            ]
        }
    });

    let obs = &mut sample_bundle["bundle"]["entry"][1]["resource"];
    obs["valueQuantity"]["value"] = parse_json_exact("36.800").unwrap();
    let mut varied = sample_bundle.clone();
    varied["bundle"]["entry"][0]["resource"]["gender"] = json!("male");
    let obs = &mut varied["bundle"]["entry"][1]["resource"];
    obs["status"] = json!("preliminary");
    obs["code"]["coding"]
        .as_array_mut()
        .unwrap()
        .insert(0, json!({"system":"urn:example:local","code":"TEMP"}));
    obs["extension"] =
        parse_json_exact(r#"[{"url":"https://example.org/precision","valueDecimal":0.0100}]"#)
            .unwrap();
    let mut meng = MerkleEngine::new(mstore);
    meng.set_a0_baseline(h_base_m);
    let mut cold_store = MerkleStore::new_memory();
    for h in all_obj_hashes {
        assert_eq!(
            cold_store.put_raw(meng.store.get_raw(&h).unwrap()).unwrap(),
            h
        );
    }
    let mut cold = MerkleEngine::new(cold_store);
    cold.set_a0_baseline(h_base_m);
    let tiny_hit = json!({"bundle":{"resourceType":"Bundle","type":"collection"}});
    let tiny_escape = json!({"bundle":{"resourceType":"Bundle","type":"searchset"}});
    let patient = parse_json_exact(r#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"id":"0","resourceType":"Patient","gender":"other","name":[{"text":"The sample patient — Zoë"}],"extension":[{"url":"https://example.org/the-measurement/initial","valueDecimal":0.0100},{"url":"https://example.org/the-measurement/repeated","valueDecimal":1.2300}]}}]}}"#).unwrap();
    let mut cards = Vec::new();
    let mut wires = Vec::new();
    for (name, doc, manifest, hits, misses) in [
        ("base", &sample_bundle, None, 0, 0),
        ("predicted", &sample_bundle, Some(h_child_m), 3, 0),
        ("escape", &varied, Some(h_child_m), 2, 1),
        ("patient", &patient, None, 0, 0),
        ("tiny-hit", &tiny_hit, Some(h_child_m), 1, 0),
        ("tiny-escape", &tiny_escape, Some(h_child_m), 0, 1),
    ] {
        let (wire, stats) = meng.encode_card_with_breakdown(doc, manifest).unwrap();
        let decoded = cold.decode_card(&wire).expect("decode miniature card");
        assert_eq!(to_json_exact(&decoded), to_json_exact(doc));
        assert_eq!(
            (stats.prediction_hits, stats.prediction_misses),
            (hits, misses)
        );
        cards.push(json!({
            "name":name,
            "input_json":to_json_exact(doc),
            "expected_manifest": hex_encode(&manifest.unwrap_or(h_base_m)),
            "expected_hits":hits, "expected_misses":misses,
            "wire_hex":hex_encode(&wire)
        }));
        wires.push(wire);
    }
    let mut invalid = Vec::new();
    let mut reject = |name: &str, wire: Vec<u8>| {
        assert!(cold.decode_card(&wire).is_err(), "accepted {name}");
        invalid.push(json!({"name":name, "wire_hex":hex_encode(&wire)}));
    };
    for (name, pos, byte) in [
        ("bad magic", 0, 0),
        ("reserved identifier 1", 3, 1),
        ("reserved identifier 2", 3, 2),
        ("reserved payload", 3, 8),
        ("reserved frame", 3, 0x14),
        ("nonzero Base marker", 4, 1),
    ] {
        let mut wire = wires[0].clone();
        wire[pos] = byte;
        reject(name, wire);
    }
    reject("short digest", wires[1][..35].to_vec());
    reject("short range stream", wires[1][..39].to_vec());
    let mut missing = wires[1].clone();
    missing[4..36].fill(0);
    reject("unavailable manifest", missing);

    // Same input, real published objects. A separate store verifies reconstruction.
    let mut engine = MerkleEngine::new(MerkleStore::open_dir(objects_dir).unwrap());
    engine.set_a0_baseline(a0_hash);
    let prod_wire_a0 = engine.encode_card(&sample_bundle, None).unwrap();
    let prod_wire_ips_32 = engine.encode_card(&sample_bundle, Some(ips_hash)).unwrap();
    let mut cold_dec = MerkleEngine::new(MerkleStore::open_dir(objects_dir).unwrap());
    cold_dec.set_a0_baseline(a0_hash);
    for wire in [&prod_wire_a0, &prod_wire_ips_32] {
        assert_eq!(
            to_json_exact(&cold_dec.decode_card(wire).unwrap()),
            to_json_exact(&sample_bundle)
        );
    }

    let out = json!({
        "cbor_vector": {
            "expected_json": {"a": 3, "b": 2, "aa": 1},
            "cbor_hex": hex_encode(&cbor_bytes),
        },
        "range_coder_vector": {
            "raw_bits": raw_bits.iter().map(|&(b, p)| json!([b, p])).collect::<Vec<_>>(),
            "kt_bits": kt_bits,
            "uniforms": uniforms.iter().map(|&(v, l)| json!([v, l])).collect::<Vec<_>>(),
            "stream_hex": hex_encode(&rc_bytes),
        },
        "a0_manifest": hex_encode(&h_base_m),
        "child_manifest": hex_encode(&h_child_m),
        "objects": objs_hex,
        "prediction_vector": {"candidates":3, "decisions":decisions, "stream_hex":hex_encode(&pred.finish())},
        "cards": cards,
        "invalid_cards": invalid,
        "production_reference": {
            "a0_manifest": hex_encode(&a0_hash),
            "ips_manifest": hex_encode(&ips_hash),
            "prod_wire_a0_hex": hex_encode(&prod_wire_a0),
            "prod_wire_ips_32_hex": hex_encode(&prod_wire_ips_32),
        }
    });
    let output = serde_json::to_string_pretty(&out).unwrap();
    let text = if out_path.extension().is_some_and(|ext| ext == "md") {
        format!("{INTRO}\n```json\n{output}\n```\n")
    } else {
        format!("{output}\n")
    };
    std::fs::write(out_path, text).expect("write vectors");
}

const INTRO: &str = r#"# FHIR codec conformance vectors

These examples accompany the [wire specification](SPEC.md). The JSON block contains the entire miniature store, including two flat manifests. Hex strings represent bytes. The production references use the installed Base and IPS manifests and the same input as the miniature Base card.

## What to compare

1. Decode the canonical CBOR map and the range stream. The prediction stream exercises three candidates. Zero means escape and skips the index model. A hit selects a one-based candidate.
2. Verify each object hash over its complete MKV1 bytes. Install all objects in a fresh decoder and bind the implicit Base to `a0_manifest`.
3. Decode each SH2 payload in `cards` and compare with `input_json`, preserving number spelling, array order and unknown fields. The miniature Pack predicts Bundle type, Patient gender and Observation status. The second candidate for gender hits in the `escape` example. The status escapes and the card retains a local coding and extension. The decimals `36.800` and `0.0100` must survive.
4. Reject every payload in `invalid_cards` under this store. The missing manifest case exercises offline resolution.
5. Compare the production references with a separate decoder using the named published manifests.

The Python verifier independently checks the primitive streams, object graph, headers, initial card decisions, expected prediction counts and malformed vectors. Python reconstructs both tiny Bundles and the single-Patient Bundle, including open-world extensions and exact decimals, through the final flush byte. The Rust generator checks all cards. The optional WASM replay checks both directions against the published bytes.

## Reproduction

From the repository root, after building the official Packs and WASMs, run

```sh
python3 -B spec/fhir-codec/check_vectors.py
python3 -B spec/fhir-codec/check_vectors.py --wasm
cargo run --release --locked --manifest-path crates/shc2-merkle/Cargo.toml --bin vectors -- /tmp/shc2-vectors.md
diff -u spec/fhir-codec/VECTORS.md /tmp/shc2-vectors.md
```

Use `spec/fhir-codec/VECTORS.md` as the output path to update the examples. A `.json` path writes only the machine-readable block.

<!-- shc2-merkle-v1-vectors -->"#;
