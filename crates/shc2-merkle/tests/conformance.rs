//! Comprehensive conformance, round-trip, integrity, and static hygiene/zero-leakage tests
//! for `shc2-merkle` (`spec/merkle-v1/SPEC.md`).

use serde_json::{json, Value};
use shc2_merkle::cbor::{cbor_to_json, decode_canonical, decode_cbor, encode_canonical, json_to_cbor, to_cbor_bytes, CborVal};
use shc2_merkle::range::{AdaptiveModel, BitModel, HierKt, IntModel, RangeDecoder, RangeEncoder};
use shc2_merkle::schema::{
    ELEM_FLAG_HAS_VS, ELEM_FLAG_IS_ARRAY, ELEM_FLAG_IS_CHOICE, TYPE_KIND_BACKBONE,
    TYPE_KIND_COMPLEX, TYPE_KIND_RESOURCE,
};
use shc2_merkle::vocab::{classify_display, reconstruct_display};
use shc2_merkle::{
    apply_patch, canon_eq, hex_encode, sha256_bytes, structural_diff, AblationConfig,
    DisplayTransform, Error, FhirElemDef, FhirTypeDef, HashMode, ManifestObj, MerkleEngine,
    MerkleStore, PriorObj, SchemaObj, TableObj, TableRule, ValueSetDef, ViewObj, VocabConcept,
    VocabObj, VocabSystem,
};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "shc2_merkle_conf_{}_{}_{}",
        tag,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn mini_schema() -> SchemaObj {
    SchemaObj {
        id: "mini-fhir-r4-test".into(),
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
                codes: vec!["collection".into(), "document".into(), "transaction".into()],
            },
            ValueSetDef {
                codes: vec!["final".into(), "preliminary".into(), "amended".into()],
            },
            ValueSetDef {
                codes: vec!["female".into(), "male".into(), "other".into(), "unknown".into()],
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
                        types: vec!["Quantity".into(), "CodeableConcept".into(), "string".into(), "boolean".into()],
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
    }
}

#[test]
fn cbor_rfc8949_determinism_and_key_order() {
    // RFC 8949 §4.2.1: map keys sorted by bytewise lexicographic order of CBOR encodings.
    // "a" -> 0x61 0x61, "b" -> 0x61 0x62, "aa" -> 0x62 0x61 0x61
    // Note: "aa" (len 2, 0x62...) MUST sort AFTER "b" (len 1, 0x61...) in canonical CBOR!
    let v1 = CborVal::Map(vec![
        (CborVal::Text("aa".into()), CborVal::Int(1)),
        (CborVal::Text("b".into()), CborVal::Int(2)),
        (CborVal::Text("a".into()), CborVal::Int(3)),
    ]);
    let v2 = CborVal::Map(vec![
        (CborVal::Text("a".into()), CborVal::Int(3)),
        (CborVal::Text("aa".into()), CborVal::Int(1)),
        (CborVal::Text("b".into()), CborVal::Int(2)),
    ]);
    let b1 = to_cbor_bytes(&v1).unwrap();
    let b2 = to_cbor_bytes(&v2).unwrap();
    assert_eq!(b1, b2, "canonical CBOR must be insertion-order independent");

    // Verify exact expected wire bytes: a3 (map len 3), 61 61 03, 61 62 02, 62 61 61 01
    assert_eq!(b1, vec![0xa3, 0x61, b'a', 0x03, 0x61, b'b', 0x02, 0x62, b'a', b'a', 0x01]);

    // Trailing bytes rejected
    let mut with_trailing = b1.clone();
    with_trailing.push(0x00);
    assert!(decode_cbor(&with_trailing).is_err());

    // Int vs Float preservation through JSON <-> CBOR
    let doc = json!({"int": 1, "float": 1.5, "neg": -42, "big": 1000000000000i64, "zero": 0});
    let bytes = encode_canonical(&doc).unwrap();
    let decoded: Value = decode_canonical(&bytes).unwrap();
    assert!(canon_eq(&doc, &decoded));
    assert_eq!(cbor_to_json(&json_to_cbor(&doc)).unwrap(), doc);
}

#[test]
fn range_coder_all_models_bit_exact() {
    let mut enc = RangeEncoder::new();

    // 1. Raw enc_bit across extreme probabilities
    let bits = [false, true, false, false, true, true, false, true];
    let probs = [1u16, 65535, 32768, 128, 65400, 1000, 50000, 32768];
    for (&b, &p) in bits.iter().zip(probs.iter()) {
        enc.enc_bit(b, p);
    }

    // 2. BitModel + HierKt
    let mut bm_e = BitModel::default();
    let mut hk_e = HierKt::new(None);
    for i in 0..64u64 {
        let b = (i % 5) == 0;
        bm_e.enc(&mut enc, b);
        hk_e.enc(&mut enc, i % 4, b);
    }

    // 3. AdaptiveModel
    let mut am_e = AdaptiveModel::uniform(16, 4);
    for i in 0..80usize {
        am_e.enc(&mut enc, (i * 7) % 16);
    }

    // 4. IntModel across wide dynamic range including edge values
    let mut im_e = IntModel::new();
    let vals: Vec<i64> = vec![
        0, 1, -1, 2, -2, 3, -3, 7, -8, 15, -16, 127, -128, 255, -256, 4095, -4096, 65535, -65536,
        1_000_000, -1_000_000, i32::MAX as i64, i32::MIN as i64,
    ];
    for (idx, &v) in vals.iter().enumerate() {
        im_e.enc(&mut enc, v, idx % 3);
    }

    // 5. enc_uniform both <= 65535 and > 65535
    let uniforms = [(0u32, 1u32), (3, 7), (65534, 65535), (0, 65536), (65535, 65536), (123456, 350000), (349999, 350000)];
    for &(v, lim) in &uniforms {
        enc.enc_uniform(v, lim);
    }

    let bytes = enc.finish();
    let mut dec = RangeDecoder::new(&bytes).unwrap();

    for (&b, &p) in bits.iter().zip(probs.iter()) {
        assert_eq!(dec.dec_bit(p), b);
    }
    let mut bm_d = BitModel::default();
    let mut hk_d = HierKt::new(None);
    for i in 0..64u64 {
        let b = (i % 5) == 0;
        assert_eq!(bm_d.dec(&mut dec), b);
        assert_eq!(hk_d.dec(&mut dec, i % 4), b);
    }
    let mut am_d = AdaptiveModel::uniform(16, 4);
    for i in 0..80usize {
        assert_eq!(am_d.dec(&mut dec), (i * 7) % 16);
    }
    let mut im_d = IntModel::new();
    for (idx, &v) in vals.iter().enumerate() {
        assert_eq!(im_d.dec(&mut dec, idx % 3), v);
    }
    for &(v, lim) in &uniforms {
        assert_eq!(dec.dec_uniform(lim), v);
    }
}

#[test]
fn vocab_front_coding_and_all_display_transforms() {
    let sys = VocabSystem::from_concepts(
        "http://snomed.info/sct",
        vec![
            VocabConcept {
                code: "38341003".into(),
                pt: "Hypertensive disorder".into(),
                fsn: Some("Hypertensive disorder (disorder)".into()),
            },
            VocabConcept {
                code: "38341009".into(),
                pt: "Blood pressure finding".into(),
                fsn: Some("Blood pressure finding (finding)".into()),
            },
            VocabConcept {
                code: "73211009".into(),
                pt: "Diabetes mellitus".into(),
                fsn: Some("Diabetes mellitus - custom FSN".into()),
            },
        ],
    );
    let vocab = VocabObj {
        id: "test-vocab".into(),
        exact_uris: vec!["http://snomed.info/sct".into()],
        url_prefixes: vec!["http://".into()],
        systems: vec![sys],
        hot_weights: BTreeMap::new(),
        hot_lists: BTreeMap::new(),
    };
    let bytes = vocab.to_canonical_cbor().unwrap();
    let rt = VocabObj::from_canonical_cbor(&bytes).unwrap();
    assert_eq!(vocab, rt);

    // Test display transforms against pt="Hypertensive disorder", fsn="Hypertensive disorder (disorder)"
    let pt = "Hypertensive disorder";
    let fsn = Some("Hypertensive disorder (disorder)");
    let cases: &[(Option<&str>, DisplayTransform)] = &[
        (None, DisplayTransform::Absent),
        (Some("Hypertensive disorder"), DisplayTransform::ExactPt),
        (Some("hypertensive disorder"), DisplayTransform::LowerPt),
        (Some("Hypertensive Disorder"), DisplayTransform::CaseFlip(vec![13])),
        (Some("Hypertensive disorder (disorder)"), DisplayTransform::ExactFsn),
        (Some("Hypertensive disorder (finding)"), DisplayTransform::SnomedTag(1)),
        (Some("Custom clinician text"), DisplayTransform::Literal),
    ];
    for (disp, expected_kind) in cases {
        let tr = classify_display(*disp, pt, fsn);
        assert_eq!(&tr, expected_kind, "display={disp:?}");
        let lit = if matches!(tr, DisplayTransform::Literal) {
            disp.map(ToOwned::to_owned)
        } else {
            None
        };
        let rec = reconstruct_display(&tr, pt, fsn, lit);
        assert_eq!(rec.as_deref(), *disp);
    }
}

#[test]
fn structural_diff_and_apply_patch_exact_lossless() {
    let pairs = vec![
        (json!({"a": 1, "b": "x"}), json!({"a": 1, "b": "x"})),
        (json!({"a": 1, "b": 2}), json!({"a": 1, "c": 3})),
        (json!({"n": 1}), json!({"n": 1.0})),
        (json!({"arr": [1, 2, 3]}), json!({"arr": [1, 9, 3, 4]})),
        (json!({"nested": {"k": null, "v": [true, false]}}), json!({"nested": {"k": "hi"}})),
        (json!([{"id": "1"}, {"id": "2"}]), json!([{"id": "1"}])),
    ];
    for (actual, pred) in pairs {
        let patch = structural_diff(&actual, &pred);
        if canon_eq(&actual, &pred) {
            assert_eq!(patch, Value::Null);
        }
        let rebuilt = apply_patch(&pred, &patch);
        assert!(
            canon_eq(&rebuilt, &actual),
            "patch failed: actual={actual} pred={pred} patch={patch} rebuilt={rebuilt}"
        );
    }
}

#[test]
fn merkle_store_flat_manifest_cold_disk_tamper_and_versioned_stacking() {
    let dir = temp_dir("integrity");
    let mut store = MerkleStore::open_dir(&dir).unwrap();
    let schema_h = store.put_schema(&mini_schema()).unwrap();

    // Two append-only versioned vocab chunks sharing `http://loinc.org`
    let v_base = VocabObj {
        id: "loinc-base-2.78".into(),
        systems: vec![VocabSystem::from_concepts(
            "http://loinc.org",
            vec![
                VocabConcept { code: "8310-5".into(), pt: "Body temperature".into(), fsn: None },
                VocabConcept { code: "8867-4".into(), pt: "Heart rate".into(), fsn: None },
            ],
        )
        .with_version(Some("2.78".into()), Some("intl".into()))],
        ..Default::default()
    };
    let v_delta = VocabObj {
        id: "loinc-delta-2.79".into(),
        systems: vec![VocabSystem::from_concepts(
            "http://loinc.org",
            vec![VocabConcept { code: "9279-1".into(), pt: "Respiratory rate".into(), fsn: None }],
        )
        .with_version(Some("2.79".into()), Some("intl".into()))],
        ..Default::default()
    };
    let vb_h = store.put_vocab(&v_base).unwrap();
    let vd_h = store.put_vocab(&v_delta).unwrap();

    // Prior with compact ordinal `hot_ordinals` (both sorted & ranked)
    let mut prior = PriorObj {
        id: "flat-prior".into(),
        ..Default::default()
    };
    prior.text_dict_chunks.push("Observation".into());
    prior.hot_ordinals.insert("http://loinc.org".into(), vec![0, 2]);
    let prior_h = store.put_prior(&prior).unwrap();

    // Flat single-hop runtime ManifestObj (no `inherits`)
    let m_flat = ManifestObj {
        id: "flat-domain-v1".into(),
        schema: Some(hex_encode(&schema_h)),
        vocab: vec![hex_encode(&vb_h), hex_encode(&vd_h)],
        prior: vec![hex_encode(&prior_h)],
        ..Default::default()
    };
    let flat_h = store.put_manifest(&m_flat).unwrap();

    // Cold-disk resolve succeeds and preserves stable base ordinals across append-only chunks
    let mut cold = MerkleStore::open_dir(&dir).unwrap();
    let resolved = cold.resolve_manifest(flat_h).unwrap();
    assert_eq!(resolved.manifest_id, "flat-domain-v1");
    assert_eq!(resolved.prior.text_dict_chunks, vec!["Observation"]);
    assert_eq!(resolved.prior.hot_ordinals.get("http://loinc.org"), Some(&vec![0, 2]));

    let sys_idx = *resolved.vocab.system_idx.get("http://loinc.org").unwrap();
    let sys = &resolved.vocab.systems[sys_idx];
    assert_eq!(sys.total_count(), 3);
    // Base chunk ordinals 0..2 MUST NOT shift when delta appends ordinal 2
    assert_eq!(sys.lookup("8310-5").map(|(s, o, _)| (s, o)), Some((0, 0)));
    assert_eq!(sys.global_ordinal(0, 0), Some(0));
    assert_eq!(sys.segment_version(0), Some("2.78"));
    assert_eq!(sys.lookup("8867-4").map(|(s, o, _)| (s, o)), Some((0, 1)));
    assert_eq!(sys.global_ordinal(0, 1), Some(1));
    assert_eq!(sys.lookup("9279-1").map(|(s, o, _)| (s, o)), Some((1, 0)));
    assert_eq!(sys.global_ordinal(1, 0), Some(2));
    assert_eq!(sys.segment_version(1), Some("2.79"));
    assert_eq!(sys.resolve_global_ordinal(2), Some((1, 0)));

    // Verify MKV1 envelope magic on disk
    let obj_path = dir.join(format!("{}.bin", hex_encode(&schema_h)));
    let mut raw = std::fs::read(&obj_path).unwrap();
    assert_eq!(&raw[..4], b"MKV1");
    assert_eq!(raw[4], 1);
    assert_eq!(raw[5], 2); // Schema
    assert_eq!(sha256_bytes(&raw), schema_h);

    // Flip 1 bit on disk -> cold-disk read MUST reject with Error::Integrity!
    let last = raw.len() - 1;
    raw[last] ^= 0x01;
    std::fs::write(&obj_path, &raw).unwrap();
    let mut tampered = MerkleStore::open_dir(&dir).unwrap();
    let err = tampered.resolve_manifest(flat_h).unwrap_err();
    assert!(
        matches!(err, Error::Integrity(_)),
        "expected Error::Integrity on tampered object, got {err:?}"
    );

    // Missing child hash in flat manifest returns NotFound
    let mut mem = MerkleStore::new_memory();
    let fake_hash = "0000000000000000000000000000000000000000000000000000000000000001".to_string();
    let m_missing = ManifestObj {
        id: "missing-child".into(),
        vocab: vec![fake_hash],
        ..Default::default()
    };
    let mh = mem.put_manifest(&m_missing).unwrap();
    assert!(matches!(mem.resolve_manifest(mh), Err(Error::NotFound(_))));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn engine_roundtrip_all_hash_modes_ablations_and_open_world() {
    let dir = temp_dir("engine_rt");
    let mut store = MerkleStore::open_dir(&dir).unwrap();
    let schema_h = store.put_schema(&mini_schema()).unwrap();
    let mut tm = shc2_merkle::StaticTextModel::default();
    tm.o0[b'e' as usize] = 32;
    tm.o1_off = vec![0; 257];
    let tm_h = store.put_text_model(&tm).unwrap();

    let vocab = VocabObj {
        id: "mini-vocab".into(),
        exact_uris: vec!["http://loinc.org".into(), "http://unitsofmeasure.org".into()],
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
        hot_lists: BTreeMap::new(),
    };
    let vocab_h = store.put_vocab(&vocab).unwrap();

    let mut prior = PriorObj {
        id: "mini-prior".into(),
        ..Default::default()
    };
    prior.text_dict_chunks.push("Cel".into());
    prior.hot_ordinals.insert("http://loinc.org".into(), vec![0, 1]);
    let prior_h = store.put_prior(&prior).unwrap();

    let mut tbl_rows = BTreeMap::new();
    tbl_rows.insert("temp".into(), json!({"code": "8310-5", "display": "Body temperature"}));
    let table = TableObj {
        id: "mini-table".into(),
        tables: BTreeMap::from([("obs_codes".into(), tbl_rows)]),
        table_rules: vec![TableRule {
            id: "obs_cc".into(),
            target_type: "CodeableConcept".into(),
            table: "obs_codes".into(),
            key_order: vec!["temp".into()],
            template: json!({"coding": [{"system": "http://loinc.org", "code": "{{code}}", "display": "{{display}}"}]}),
        }],
    };
    let table_h = store.put_table(&table).unwrap();

    let view_h = store.put_view(&ViewObj::default()).unwrap();

    let a0_manifest = ManifestObj {
        id: "a0-base".into(),
        schema: Some(hex_encode(&schema_h)),
        text_model: Some(hex_encode(&tm_h)),
        ..Default::default()
    };
    let a0_h = store.put_manifest(&a0_manifest).unwrap();

    let full_manifest = ManifestObj {
        id: "full-test".into(),
        schema: Some(hex_encode(&schema_h)),
        text_model: Some(hex_encode(&tm_h)),
        vocab: vec![hex_encode(&vocab_h)],
        prior: vec![hex_encode(&prior_h)],
        table: vec![hex_encode(&table_h)],
        view: vec![hex_encode(&view_h)],
        ..Default::default()
    };
    let full_h = store.put_manifest(&full_manifest).unwrap();
    store.register_alias(7, full_h).unwrap();

    // Test bundle containing known FHIR resources + unknown open-world resource & unknown fields
    let bundle = json!({
        "resourceType": "Bundle",
        "type": "collection",
        "entry": [
            {
                "fullUrl": "urn:uuid:p1",
                "resource": {
                    "resourceType": "Patient",
                    "gender": "female",
                    "birthDate": "1988-04-12",
                    "unknownCustomField": {"nested": [1, 2.5, null, true]}
                }
            },
            {
                "fullUrl": "urn:uuid:o1",
                "resource": {
                    "resourceType": "Observation",
                    "status": "final",
                    "code": {
                        "coding": [{"system": "http://loinc.org", "version": "2.78", "code": "8310-5", "display": "Body temperature"}]
                    },
                    "effectiveDateTime": "2026-03-01T07:30:00Z",
                    "valueQuantity": {"value": 36.7, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}
                }
            },
            {
                "fullUrl": "urn:uuid:o2",
                "resource": {
                    "resourceType": "Observation",
                    "status": "final",
                    "code": {
                        "coding": [{"system": "http://loinc.org", "version": "custom-2.99", "code": "8867-4", "display": "Heart rate"}]
                    },
                    "effectiveDateTime": "2026-03-01T07:35:00Z",
                    "valueQuantity": {"value": 68, "unit": "/min", "system": "http://unitsofmeasure.org", "code": "/min"}
                }
            },
            {
                "fullUrl": "urn:uuid:custom1",
                "resource": {
                    "resourceType": "AlienOpenWorldResource",
                    "status": "active",
                    "payload": [10, 20, -30, "hello"]
                }
            }
        ]
    });

    let configs = [
        ("A0", None, AblationConfig::a0_flat()),
        ("A1-32B", Some(full_h), AblationConfig::a1_vocab(HashMode::Full32)),
        ("A2-32B", Some(full_h), AblationConfig::a2_prior(HashMode::Full32)),
        ("A3-32B", Some(full_h), AblationConfig::a3_table(HashMode::Full32)),
        ("A4-32B", Some(full_h), AblationConfig::a4_with_mode(HashMode::Full32)),
        ("A4-16B", Some(full_h), AblationConfig::a4_with_mode(HashMode::Prefix16)),
        ("A4-1B", Some(full_h), AblationConfig::a4_with_mode(HashMode::Alias1)),
    ];

    let mut enc_engine = MerkleEngine::new(store);
    enc_engine.set_a0_baseline(a0_h);

    for (label, mh, cfg) in configs {
        let card = enc_engine.encode_card(&bundle, mh, &cfg).unwrap();
        assert_eq!(&card[..3], b"SH2", "{label}: missing SH2 magic");

        // Cold-disk decode from fresh store
        let mut cold_store = MerkleStore::open_dir(&dir).unwrap();
        if cfg.hash_mode == HashMode::Alias1 {
            cold_store.register_alias(7, full_h).unwrap();
        }
        let mut dec_engine = MerkleEngine::new(cold_store);
        dec_engine.set_a0_baseline(a0_h);
        let decoded = dec_engine.decode_card(&card).unwrap();
        assert!(
            canon_eq(&decoded, &bundle),
            "{label}: round-trip mismatch!\nexpected: {bundle}\ngot: {decoded}"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

// ---------------------------------------------------------------------------
// Static Zero-Leakage & Architectural Hygiene Audits
// ---------------------------------------------------------------------------

fn crate_src_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

#[test]
fn audit_zero_domain_branches_in_core_engine() {
    let core_files = [
        "lib.rs",
        "cbor.rs",
        "range.rs",
        "merkle.rs",
        "schema.rs",
        "vocab.rs",
        "numeric.rs",
        "text_ppm.rs",
        "view.rs",
        "dremel.rs",
        "engine.rs",
    ];
    // Forbidden domain-specific identifiers/URLs/clinical constants in non-comment code lines
    let forbidden = [
        "dental-chart",
        "ips-full",
        "cycle-log",
        "ecg-strip",
        "cgm-agp",
        "pgx-cpic",
        "bp-smbp",
        "cied-implant",
        "adi-polst",
        "insurance-card",
        "eye-exam",
        "oncology-mcode",
        "growth-chart",
        "genetic-pedigree",
        "periodont",
        "menstru",
        "ovulat",
        "epatient",
        "mikko",
        "virtanen",
        "scratch/corpus",
        "codecs/",
        "http://hl7.org/fhir/uv/ips",
    ];

    let src_dir = crate_src_dir();
    let mut violations = Vec::new();
    for fname in core_files {
        let path = src_dir.join(fname);
        let content = std::fs::read_to_string(&path).unwrap();
        for (idx, line) in content.lines().enumerate() {
            let trimmed = line.trim();
            if trimmed.starts_with("//") {
                continue;
            }
            let lower = trimmed.to_ascii_lowercase();
            for kw in forbidden {
                if lower.contains(kw) {
                    violations.push(format!("{fname}:{}: forbidden domain token `{kw}`", idx + 1));
                }
            }
        }
    }
    assert!(
        violations.is_empty(),
        "Core engine domain-branch audit FAILED:\n{}",
        violations.join("\n")
    );
}

#[test]
fn audit_zero_leakage_in_pack_builder() {
    let src_dir = crate_src_dir();
    let pack_files = [
        src_dir.join("pack_builder.rs"),
        src_dir.join("packs_signal.rs"),
        src_dir.join("packs_clinical.rs"),
        src_dir.join("bin").join("build_packs.rs"),
    ];
    let forbidden = [
        "scratch/corpus",
        "corpus/",
        "samples/",
        "examples/",
        "vectors/",
        "epatient",
        "mikko",
        "virtanen",
        "power-tracker",
        "wellness-diary",
        "own-vocabulary",
        "stage3-periodontitis",
        "restorative-implants",
        "caries-recall",
        "healthy-adult",
        "us-polypharmacy",
        "oncology-traveler",
        "ed-trauma-transfer",
    ];

    let mut violations = Vec::new();
    for path in pack_files {
        assert!(path.exists(), "expected pack builder source file to exist: {}", path.display());
        let content = std::fs::read_to_string(&path).unwrap();
        let fname = path.file_name().unwrap().to_string_lossy();
        for (idx, line) in content.lines().enumerate() {
            let trimmed = line.trim();
            if trimmed.starts_with("//") {
                continue;
            }
            let lower = trimmed.to_ascii_lowercase();
            for kw in forbidden {
                if lower.contains(kw) {
                    violations.push(format!("{fname}:{}: forbidden corpus/sample token `{kw}`", idx + 1));
                }
            }
        }
    }
    assert!(
        violations.is_empty(),
        "Pack-builder strict zero-leakage audit FAILED:\n{}",
        violations.join("\n")
    );
}

#[test]
fn audit_view_pure_static_zero_expression_language() {
    let view_path = crate_src_dir().join("view.rs");
    let content = std::fs::read_to_string(&view_path).unwrap();
    // Ensure view.rs contains zero expression language / DAG interpreter and zero unsafe code
    assert!(
        !content.contains("unsafe "),
        "view.rs must not contain unsafe code"
    );
    for forbidden_expr in ["fn eval_dag", "struct DagNode", "struct DerivedViewDef", "fn eval_node"] {
        assert!(
            !content.contains(forbidden_expr),
            "view.rs must contain zero expression language (`{forbidden_expr}` found)"
        );
    }
    let mut unbounded_loops = Vec::new();
    for (idx, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with("loop {")
            || (trimmed.starts_with("while ") && !trimmed.contains("rest.find("))
        {
            unbounded_loops.push(format!("view.rs:{}: {trimmed}", idx + 1));
        }
    }
    assert!(
        unbounded_loops.is_empty(),
        "view.rs contains potentially unbounded loop(s):\n{}",
        unbounded_loops.join("\n")
    );
}

#[test]
fn signal_fast_paths_and_header_manifest_inspection() {
    use shc2_merkle::{inspect_card_header, inspect_manifest_bytes, SeriesPredictorSpec};

    let mut schema = mini_schema();
    // Extend mini_schema with SampledData + Observation.id/valueSampledData
    schema.types.push(FhirTypeDef {
        name: "SampledData".into(),
        kind: TYPE_KIND_COMPLEX,
        elements: vec![
            FhirElemDef { name: "period".into(), flags: 0, types: vec!["decimal".into()], vs_idx: None },
            FhirElemDef { name: "dimensions".into(), flags: 0, types: vec!["integer".into()], vs_idx: None },
            FhirElemDef { name: "data".into(), flags: 0, types: vec!["string".into()], vs_idx: None },
        ],
    });
    if let Some(obs) = schema.types.iter_mut().find(|t| t.name == "Observation") {
        obs.elements.push(FhirElemDef { name: "id".into(), flags: 0, types: vec!["id".into()], vs_idx: None });
        if let Some(ve) = obs.elements.iter_mut().find(|e| e.name == "value") {
            ve.types.push("SampledData".into());
        }
    }

    let mut store = MerkleStore::new_memory();
    let schema_h = store.put_schema(&schema).unwrap();
    let prior_h = store.put_prior(&PriorObj {
        id: "sig-test-prior".into(),
        series_predictors: vec![SeriesPredictorSpec {
            name: "diff_1_0".into(),
            terms: vec![(1.into(), 1), (0.into(), -1)],
            divisor: 1,
            rounding: "trunc_zero".into(),
        }],
        ..Default::default()
    }).unwrap();
    let manifest_obj = ManifestObj {
        id: "sig-test-manifest".into(),
        schema: Some(hex_encode(&schema_h)),
        prior: vec![hex_encode(&prior_h)],
        ..Default::default()
    };
    let manifest_h = store.put_manifest(&manifest_obj).unwrap();
    store.register_alias(9, manifest_h).unwrap();

    // Verify inspect_manifest_bytes directly on raw MKV1 bytes
    let raw_manifest = store.get_raw(&manifest_h).unwrap();
    let inspected_m = inspect_manifest_bytes(&raw_manifest).unwrap();
    assert_eq!(inspected_m, manifest_obj);

    // Build synthetic multi-channel SampledData (integer, fixed-dp, minimal-dp, E/L/U, non-canonical)
    let ch0: Vec<i64> = (0..120).map(|i| ((i * 7) % 50) - 25).collect();
    let ch1: Vec<i64> = (0..120).map(|i| ((i * 11) % 60) - 30).collect();
    let ch2: Vec<i64> = ch0.iter().zip(&ch1).map(|(a, b)| b - a).collect(); // exact McolLinear!
    let join_i = |v: &[i64]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(" ");
    let mut entries = vec![
        json!({ "resource": { "resourceType": "Observation", "id": "s-0", "status": "final", "valueSampledData": { "period": 4, "dimensions": 1, "data": join_i(&ch0) } } }),
        json!({ "resource": { "resourceType": "Observation", "id": "s-1", "status": "final", "valueSampledData": { "period": 4, "dimensions": 1, "data": join_i(&ch1) } } }),
        json!({ "resource": { "resourceType": "Observation", "id": "s-2", "status": "final", "valueSampledData": { "period": 4, "dimensions": 1, "data": join_i(&ch2) } } }),
        json!({ "resource": { "resourceType": "Observation", "id": "s-3", "status": "final", "valueSampledData": { "period": 4, "dimensions": 1, "data": "0.10 E 0.15 L -0.05 U 0.00 0.25" } } }),
        json!({ "resource": { "resourceType": "Observation", "id": "s-4", "status": "final", "valueSampledData": { "period": 4, "dimensions": 1, "data": "0 0.5 1.25 -0.5 2 2.5" } } }),
        // Non-canonical whitespace/tokens must still round-trip 100% losslessly via fallback
        json!({ "resource": { "resourceType": "Observation", "id": "s-5", "status": "final", "valueSampledData": { "period": 4, "dimensions": 1, "data": " 1  2 -0 +3 1e2 " } } }),
    ];
    // Add 32 regular 5-minute timestamp + sequential-ID + Quantity observations
    for i in 0..32 {
        let tot_min = i * 5;
        let hh = tot_min / 60;
        let mm = tot_min % 60;
        entries.push(json!({
            "resource": {
                "resourceType": "Observation",
                "id": format!("obs-{i:03}"),
                "status": "final",
                "effectiveDateTime": format!("2025-05-01T{hh:02}:{mm:02}:00Z"),
                "valueQuantity": { "value": 100 + (i % 7) as i64, "unit": "mg/dL", "system": "http://unitsofmeasure.org", "code": "mg/dL" }
            }
        }));
    }
    let doc = json!({ "resourceType": "Bundle", "type": "collection", "entry": entries });

    let mut engine = MerkleEngine::new(store);
    for (hm, expect_name) in [
        (HashMode::Full32, "full32"),
        (HashMode::Prefix16, "prefix16"),
        (HashMode::Alias1, "alias1"),
    ] {
        let cfg = AblationConfig::a4_with_mode(hm);
        let card = engine.encode_card(&doc, Some(manifest_h), &cfg).unwrap();
        let hdr = inspect_card_header(&card).unwrap();
        assert_eq!(hdr.magic, "SH2");
        assert_eq!(hdr.version, 1);
        assert_eq!(hdr.hash_mode_name, expect_name);
        match hm {
            HashMode::Full32 => assert_eq!(hdr.manifest_hash.as_deref(), Some(hex_encode(&manifest_h).as_str())),
            HashMode::Prefix16 => assert_eq!(hdr.manifest_prefix16.as_deref(), Some(&hex_encode(&manifest_h)[..32])),
            HashMode::Alias1 => assert_eq!(hdr.manifest_alias, Some(9)),
            HashMode::None0 => {}
        }
        let dec = engine.decode_card(&card).unwrap();
        assert!(canon_eq(&dec, &doc), "round-trip mismatch for {expect_name}");
    }
}
