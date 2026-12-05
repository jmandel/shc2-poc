//! Comprehensive tests for `shc2_codec_kit::deflate`, `shc2_codec_kit::strpool`,
//! and pooled SHLink helpers.

use shc2_codec_kit::strpool::{
    huff_decode_exact, huff_encode, huff_encoded_len, read_pool_section, read_versioned_pooled,
    write_versioned_pooled_into, write_versioned_pooled_payload, PoolProfile, StrPoolReader,
    StrPoolWriter, MODE_DEFLATE, MODE_HUFF, MODE_RAW,
};
#[cfg(all(feature = "dict-8k", feature = "dict-32k"))]
use shc2_codec_kit::strpool::write_pool_section;
use shc2_codec_kit::strpool_tables::HUFF_LENGTHS;
use shc2_codec_kit::{
    base64url_decode_32, decode_shlink_pooled, encode_shlink_pooled, BitReader, BitWriter, Buf,
    Mem, Pod, ShlInput, St,
};

#[cfg(feature = "deflate")]
use shc2_codec_kit::deflate::{deflate_raw_with_dict, inflate_raw, inflate_raw_exact};
#[cfg(feature = "dict-8k")]
use shc2_codec_kit::strpool_tables::{CLINICAL_DICT_8K_DEFLATED, CLINICAL_DICT_8K_LEN};
#[cfg(feature = "dict-32k")]
use shc2_codec_kit::strpool_tables::{CLINICAL_DICT_32K_DEFLATED, CLINICAL_DICT_32K_LEN};

struct TestArena {
    buf: Vec<u8>,
}

impl TestArena {
    fn new(cap: usize) -> Self {
        Self { buf: Vec::with_capacity(cap) }
    }
}

impl Mem for TestArena {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        let align = core::mem::align_of::<T>().max(8);
        let pad = (align - (self.buf.len() % align)) % align;
        let bytes = n.checked_mul(core::mem::size_of::<T>())?;
        let start = self.buf.len().checked_add(pad)?;
        let end = start.checked_add(bytes)?;
        if end > self.buf.capacity() {
            return None;
        }
        self.buf.resize(end, 0);
        let ptr = self.buf.as_mut_ptr().wrapping_add(start) as *mut T;
        // SAFETY: TestArena lives for the duration of the test and never reallocates (checked capacity).
        Some(unsafe { core::slice::from_raw_parts_mut(ptr, n) })
    }
    fn used(&self) -> usize {
        self.buf.len()
    }
}

#[cfg(feature = "deflate")]
fn lcg_bytes(seed: u32, len: usize) -> Vec<u8> {
    let mut s = seed;
    let mut out = Vec::with_capacity(len);
    for _ in 0..len {
        s = s.wrapping_mul(1664525).wrapping_add(1013904223);
        out.push((s >> 24) as u8);
    }
    out
}

#[test]
fn huff_table_kraft_complete() {
    let mut kraft: u32 = 0;
    for &l in &HUFF_LENGTHS {
        assert!((1..=15).contains(&l), "invalid huff len {l}");
        kraft += 1u32 << (15 - l);
    }
    assert_eq!(kraft, 1 << 15);
}

#[test]
fn huff_roundtrip_and_strict_padding() {
    let samples: &[&[u8]] = &[
        b"",
        b"A",
        b"Kowalski\0Hannah\0Beacon Eye Clinic\0OD\0US\0",
        "Müller-Schäfer\0東京大学医学部附属病院\0حساسية شديدة\0".as_bytes(),
        &(0u8..=255).collect::<Vec<u8>>(),
    ];
    let mut enc = vec![0u8; 2048];
    let mut dec = vec![0u8; 2048];
    for &s in samples {
        let expected_len = huff_encoded_len(s);
        let n = huff_encode(s, &mut enc).expect("huff_encode");
        assert_eq!(n, expected_len);
        let d = huff_decode_exact(&enc[..n], &mut dec).expect("huff_decode_exact");
        assert_eq!(&dec[..d], s);

        // Trailing extra byte must fail
        let mut with_trail = enc[..n].to_vec();
        with_trail.push(0x00);
        assert_eq!(huff_decode_exact(&with_trail, &mut dec).unwrap_err().st, St::Malformed);

        // Truncated stream must fail
        if n > 0 {
            assert_eq!(huff_decode_exact(&enc[..n - 1], &mut dec).unwrap_err().st, St::Malformed);
        }
    }

    // Explicitly verify non-zero trailing pad bits are rejected:
    // Encode b"A" and flip LSB of last byte if not exact byte-aligned.
    let n = huff_encode(b"A", &mut enc).unwrap();
    let total_bits = HUFF_LENGTHS[b'A' as usize] as usize + HUFF_LENGTHS[256] as usize;
    if total_bits % 8 != 0 {
        let mut bad = enc[..n].to_vec();
        bad[n - 1] |= 0x01;
        assert_eq!(huff_decode_exact(&bad, &mut dec).unwrap_err().st, St::Malformed);
    }
}

#[cfg(feature = "deflate")]
#[test]
fn deflate_inflate_roundtrip_variants() {
    #[allow(unused_mut)]
    let mut dicts: Vec<Vec<u8>> = vec![vec![]];
    #[cfg(feature = "dict-8k")]
    {
        let mut d8 = vec![0u8; CLINICAL_DICT_8K_LEN];
        let n = inflate_raw_exact(CLINICAL_DICT_8K_DEFLATED, &[], &mut d8).unwrap();
        assert_eq!(n, CLINICAL_DICT_8K_LEN);
        dicts.push(d8);
    }
    #[cfg(feature = "dict-32k")]
    {
        let mut d32 = vec![0u8; CLINICAL_DICT_32K_LEN];
        let n = inflate_raw_exact(CLINICAL_DICT_32K_DEFLATED, &[], &mut d32).unwrap();
        assert_eq!(n, CLINICAL_DICT_32K_LEN);
        dicts.push(d32.clone());
        // Oversized > 32 KiB dict (40 KiB): verify tail 32 KiB slicing matches!
        let mut d40 = vec![0x5a; 8192];
        d40.extend_from_slice(&d32);
        dicts.push(d40);
    }

    let cases: Vec<Vec<u8>> = vec![
        vec![],
        vec![b'X'],
        b"aaaa".to_vec(),
        vec![b'A'; 512],
        b"Take 1 tablet (500 mg) by mouth twice daily with meals\0".repeat(8),
        b"Mass General Brigham Primary Care\0Metformin HCl 500 mg Oral Tablet ER\0Lisinopril 10 mg Oral Tablet\0".to_vec(),
        "Müller-Schäfer\0François-René\0Hôpital Universitaire de Genève\0Κέντρο Υγείας Αθηνών\0東京大学医学部附属病院\0حساسية شديدة من البنسلين\0Аспирин 100 мг вечером\0".as_bytes().to_vec(),
        lcg_bytes(0x1234_5678, 64),
        lcg_bytes(0xdead_beef, 512),
        lcg_bytes(0xcafe_babe, 5000), // multi-block incompressible!
        b"Patient Summary Link - Clinical Notes and Medication Dosage Instructions. ".repeat(120), // multi-block > 8 KiB compressible!
    ];

    for dict in &dicts {
        for input in &cases {
            let mut comp = vec![0u8; input.len() + 256];
            let clen = deflate_raw_with_dict(input, dict, &mut comp).expect("deflate");
            let mut out = vec![0u8; input.len() + 64];
            let dlen = inflate_raw_exact(&comp[..clen], dict, &mut out).expect("inflate_exact");
            assert_eq!(&out[..dlen], input.as_slice());

            let dlen2 = inflate_raw(&comp[..clen], dict, &mut out).expect("inflate");
            assert_eq!(&out[..dlen2], input.as_slice());

            // Trailing byte rejected by inflate_raw_exact
            let mut bad = comp[..clen].to_vec();
            bad.push(0);
            assert!(inflate_raw_exact(&bad, dict, &mut out).is_none());
        }
    }
}

#[test]
fn strpool_all_profiles_and_error_checks() {
    #[allow(unused_mut)]
    let mut profiles = vec![PoolProfile::HuffOnly];
    #[cfg(feature = "deflate")]
    profiles.push(PoolProfile::DeflateNoDict);
    #[cfg(feature = "dict-8k")]
    profiles.push(PoolProfile::Deflate8k);
    #[cfg(feature = "dict-32k")]
    profiles.push(PoolProfile::Deflate32k);

    let test_sets: &[&[&str]] = &[
        &[],
        &[""],
        &["a", "", "b"],
        &["Kowalski", "Hannah", "Beacon Eye Clinic", "OD", "US"],
        &[
            "Martinez",
            "Elena",
            "Rosa",
            "MRN-8841209",
            "Mass General Brigham Primary Care",
            "US",
            "Take 1 tablet (500 mg) by mouth twice daily with morning and evening meals",
            "Take 1 tablet (10 mg) by mouth once daily in the morning; hold if SBP < 100",
            "Take 1 tablet (40 mg) by mouth once daily at bedtime",
        ],
        &[
            "Müller-Schäfer",
            "François-René",
            "東京大学医学部附属病院",
            "حساسية شديدة من البنسلين",
            "Аспирин 100 мг вечером",
        ],
    ];

    for &profile in &profiles {
        for &strings in test_sets {
            let mut raw_buf = vec![0u8; 4096];
            let mut writer = StrPoolWriter::new(&mut raw_buf);
            for s in strings {
                writer.push(s.as_bytes()).unwrap();
            }
            assert_eq!(writer.count(), strings.len());
            assert_eq!(writer.is_empty(), strings.is_empty());

            let mut scratch = vec![0u8; profile.encode_scratch_bytes(4096).max(16)];
            let mut section = vec![0u8; 4096];
            let structured = b"\xde\xad\xbe\xef";
            let total = write_versioned_pooled_into(
                &mut section,
                0x02,
                &writer,
                structured,
                profile,
                &mut scratch,
            )
            .unwrap();

            // Decode via read_versioned_pooled
            let mut dec_out = vec![0u8; 4096];
            let mut dec_scratch = vec![0u8; profile.decode_scratch_bytes()];
            let (mut reader, rest) =
                read_versioned_pooled(&section[..total], 0x02, profile, &mut dec_out, &mut dec_scratch)
                    .unwrap();
            assert_eq!(rest, structured);
            for s in strings {
                assert_eq!(reader.next().unwrap(), s.as_bytes());
            }
            assert!(reader.is_finished());
            reader.finish().unwrap();

            // Extra next() after finish must fail
            assert_eq!(reader.next().unwrap_err().st, St::Malformed);

            // Wrong version must return Unsupported
            assert_eq!(
                read_versioned_pooled(&section[..total], 0x03, profile, &mut dec_out, &mut dec_scratch)
                    .err()
                    .unwrap()
                    .st,
                St::Unsupported
            );

            // Unconsumed string check
            if !strings.is_empty() {
                let (reader2, _) = read_versioned_pooled(
                    &section[..total],
                    0x02,
                    profile,
                    &mut dec_out,
                    &mut dec_scratch,
                )
                .unwrap();
                assert_eq!(reader2.finish().unwrap_err().st, St::Malformed);
            }

            // Mutation / truncation zero-panic check
            for trunc in 0..total {
                let _ = read_versioned_pooled(
                    &section[..trunc],
                    0x02,
                    profile,
                    &mut dec_out,
                    &mut dec_scratch,
                );
            }
        }
    }

    // NUL byte rejection
    let mut raw_buf = [0u8; 64];
    let mut w = StrPoolWriter::new(&mut raw_buf);
    assert_eq!(w.push(b"abc\0def").unwrap_err().st, St::Unsupported);

    // Invalid UTF-8 rejection
    assert_eq!(w.push(&[0xff, 0xfe]).unwrap_err().st, St::Malformed);

    // Mode 3 reserved rejection
    let mut dec_out = [0u8; 64];
    let mut scratch = [];
    assert_eq!(
        StrPoolReader::decode(3, b"x", PoolProfile::HuffOnly, &mut dec_out, &mut scratch)
            .err()
            .unwrap()
            .st,
        St::Unsupported
    );
    assert_eq!(
        read_pool_section(&[0b11_000001, b'x'], PoolProfile::HuffOnly, &mut dec_out, &mut scratch)
            .err()
            .unwrap()
            .st,
        St::Unsupported
    );

    // Mode 2 rejected under HuffOnly
    assert_eq!(
        StrPoolReader::decode(
            MODE_DEFLATE,
            &[0x03, 0x00],
            PoolProfile::HuffOnly,
            &mut dec_out,
            &mut scratch
        )
        .err()
        .unwrap()
        .st,
        St::Unsupported
    );

    // Non-canonical empty encoded pool with mode != 0
    assert_eq!(
        read_pool_section(&[MODE_HUFF << 6], PoolProfile::HuffOnly, &mut dec_out, &mut scratch)
            .err()
            .unwrap()
            .st,
        St::Malformed
    );
    assert_eq!(
        StrPoolReader::decode(MODE_HUFF, b"", PoolProfile::HuffOnly, &mut dec_out, &mut scratch)
            .err()
            .unwrap()
            .st,
        St::Malformed
    );

    // Mode 0 raw without trailing NUL rejected
    assert_eq!(
        StrPoolReader::decode(MODE_RAW, b"abc", PoolProfile::HuffOnly, &mut dec_out, &mut scratch)
            .err()
            .unwrap()
            .st,
        St::Malformed
    );
}

#[test]
fn pooled_shlink_roundtrip() {
    let mut arena = TestArena::new(64 * 1024);
    let mut text = Buf::new(&mut arena, 1024).unwrap();

    let key = base64url_decode_32(b"0123456789abcdef0123456789abcdef0123456789A").unwrap();
    let cases = [
        ShlInput {
            present: true,
            url: text.push_str(&mut arena, b"https://shl.mgb.org/v1/m/9c4a7e1f").unwrap(),
            key,
            has_exp: true,
            exp: 1_800_000_000,
            has_flag: true,
            flag: text.push_str(&mut arena, b"LP").unwrap(),
            has_label: true,
            label: text.push_str(&mut arena, b"Mass General Brigham Full Chart").unwrap(),
        },
        ShlInput {
            present: true,
            url: text.push_str(&mut arena, b"http://local.clinic/shl/123").unwrap(),
            key,
            has_exp: false,
            exp: 0,
            has_flag: true,
            flag: text.push_str(&mut arena, b"CUSTOM").unwrap(),
            has_label: false,
            label: Default::default(),
        },
    ];

    for shl in &cases {
        let mut pool_buf = [0u8; 1024];
        let mut pool_w = StrPoolWriter::new(&mut pool_buf);
        let mut bw = BitWriter::new(&mut arena, 256).unwrap();
        encode_shlink_pooled(&mut bw, &text, shl, &mut pool_w).unwrap();
        let structured = bw.finish();

        // Confirm raw 32-byte key is NOT inside the string pool!
        assert!(!pool_w.raw_bytes().windows(32).any(|w| w == shl.key));

        let mut scratch = [];
        let payload = write_versioned_pooled_payload(
            &mut arena,
            0x01,
            &pool_w,
            structured,
            PoolProfile::HuffOnly,
            &mut scratch,
        )
        .unwrap();

        let mut dec_out = [0u8; 1024];
        let (mut pool_r, rest) =
            read_versioned_pooled(payload, 0x01, PoolProfile::HuffOnly, &mut dec_out, &mut scratch)
                .unwrap();
        let mut br = BitReader::new(rest);
        let mut dec_text = Buf::new(&mut arena, 1024).unwrap();
        let decoded = decode_shlink_pooled(&mut br, &mut arena, &mut dec_text, &mut pool_r).unwrap();
        br.finish().unwrap();
        pool_r.finish().unwrap();

        assert_eq!(dec_text.slice_ref(decoded.url), text.slice_ref(shl.url));
        assert_eq!(decoded.key, shl.key);
        assert_eq!(decoded.has_exp, shl.has_exp);
        assert_eq!(decoded.exp, shl.exp);
        assert_eq!(decoded.has_flag, shl.has_flag);
        if shl.has_flag {
            assert_eq!(dec_text.slice_ref(decoded.flag), text.slice_ref(shl.flag));
        }
        assert_eq!(decoded.has_label, shl.has_label);
        if shl.has_label {
            assert_eq!(dec_text.slice_ref(decoded.label), text.slice_ref(shl.label));
        }
    }
}

#[cfg(all(feature = "dict-8k", feature = "dict-32k"))]
#[test]
fn clinical_pools_compression_sanity_and_report() {
    let pools: &[(&str, &[&str])] = &[
        ("01-shlink-only", &["shl.example.org/m/k9x2v4p8q1r7n5m3", "Patient Summary Link"]),
        (
            "02-hybrid-ips-shl",
            &[
                "Okafor", "Chidi", "PAT-902411", "Cleveland Clinic Cardiology", "US",
                "BID", "BID", "shl.example.org/m/8f2c9a71b4e04d3c9f1a6b2e",
                "Full ML-DSA-65 Cardiology EHR Record",
            ],
        ),
        (
            "03-us-polypharm",
            &[
                "Martinez", "Elena", "Rosa", "MRN-8841209",
                "Mass General Brigham Primary Care", "US",
                "Mass General Brigham Health Information Exchange", "US",
                "BID with meals", "QD", "QHS", "BID", "QD", "PF8821A",
                "shl.mgb.org/v1/m/9c4a7e1f2b804d5e91a3c6f0",
                "Mass General Brigham Full Chart",
            ],
        ),
        (
            "04-ed-trauma",
            &[
                "Kowalski", "Marcus", "J", "TRAUMA-2026-4418",
                "Harborview Regional Trauma Center ED", "US",
                "IV bolus over 10 min", "Held on trauma admission",
                "Right 4th-6th rib fractures, no pneumothorax",
            ],
        ),
        (
            "05-oncology",
            &[
                "Chen", "Wei-Lin", "ONC-773019", "Dana-Farber Thoracic Oncology", "US",
                "Q21D Cycle 4", "AUC 5 Q21D", "175 mg/m2 Q21D", "Q8H PRN nausea",
                "Pre-chemo days 1-3",
            ],
        ),
        (
            "06-rich-med-sigs",
            &[
                "Martinez", "Elena", "Rosa", "MRN-8841209",
                "Mass General Brigham Primary Care", "US", "PF8821A",
                "Take 1 tablet (500 mg) by mouth twice daily with morning and evening meals",
                "Take 1 tablet (10 mg) by mouth once daily in the morning; hold if SBP < 100",
                "Take 1 tablet (40 mg) by mouth once daily at bedtime",
                "Take 1 tablet (5 mg) by mouth twice daily for atrial fibrillation",
                "Take 1 tablet (10 mg) by mouth once daily in the morning",
                "Inject 10 units subcutaneously once daily at bedtime; titrate by 2 units every 3 days if fasting glucose > 130 mg/dL",
            ],
        ),
        (
            "07-clinical-notes",
            &[
                "Martinez", "Elena", "Rosa", "MRN-8841209",
                "Mass General Brigham Primary Care", "US",
                "Mass General Brigham Health Information Exchange", "US",
                "Severe anaphylaxis with facial angioedema, wheezing, and hypotension within 15 minutes of oral amoxicillin; treated with IM epinephrine in ED.",
                "Pruritic maculopapular rash over trunk and extremities developing 48 hours after starting trimethoprim-sulfamethoxazole.",
                "Long-standing type 2 diabetes complicated by stage 3a CKD and mild peripheral neuropathy; recent HbA1c 7.4%.",
                "Paroxysmal atrial fibrillation on apixaban 5 mg BID; CHA2DS2-VASc score 4; rate controlled on metoprolol.",
                "Chest radiograph: Mild cardiomegaly without pulmonary edema, pleural effusion, or acute focal consolidation.",
                "Full code. Healthcare proxy: Carlos Martinez (spouse), tel +1-617-555-0194.",
                "Discharge follow-up: Return to primary care in 2 weeks for repeat BMP and potassium check after ACE inhibitor dose adjustment. Return to ED for chest pain, syncope, or melena.",
            ],
        ),
        (
            "08-custom-displays",
            &[
                "Martinez", "Elena", "Rosa", "MRN-8841209",
                "Mass General Brigham Primary Care", "US",
                "Type 2 DM w/ hyperglycemia (uncontrolled)",
                "HTN - Essential (benign)",
                "Atrial fibrillation, paroxysmal",
                "CKD Stage 3a (eGFR 45-59 mL/min)",
                "Hyperlipidemia, mixed",
                "Penicillin / Beta-Lactam Antibiotic",
                "Sulfonamide Antibiotics",
                "Metformin HCl 500 mg Oral Tablet ER",
                "Lisinopril 10 mg Oral Tablet",
                "Atorvastatin Calcium 40 mg Oral Tablet",
                "Apixaban 5 mg Oral Tablet (Eliquis)",
                "Empagliflozin 10 mg Oral Tablet (Jardiance)",
                "HbA1c (Point-of-Care Capillary)",
                "Serum Creatinine - BMP",
                "eGFR (CKD-EPI 2021)",
                "http://ehr.mgb.org/local-codes",
                "LOC-FALL-RISK-HI",
                "High Fall Risk - Gait Instability",
            ],
        ),
        (
            "09-multilingual",
            &[
                "Müller-Schäfer", "François-René", "CHE-756.1234.5678",
                "Hôpital Universitaire de Genève", "CH",
                "Κέντρο Υγείας Αθηνών", "GR",
                "東京大学医学部附属病院", "JP",
                "حساسية شديدة من البنسلين",
                "Аспирин 100 мг вечером",
                "Take 1 tablet by mouth twice daily",
                "Take 1 tablet daily in the morning",
            ],
        ),
        ("10-tiny-minimal", &["Kowalski", "Hannah", "Beacon Eye Clinic", "OD", "US"]),
    ];

    let mut scratch = vec![0u8; 40_000];
    let mut out = vec![0u8; 4096];
    let mut dec = vec![0u8; 4096];

    for (name, strs) in pools {
        let mut raw_buf = vec![0u8; 4096];
        let mut pw = StrPoolWriter::new(&mut raw_buf);
        for s in *strs {
            pw.push(s.as_bytes()).unwrap();
        }
        let raw_len = pw.len();

        let (m_huff, n_huff) = pw.encode_best(PoolProfile::HuffOnly, &mut out, &mut scratch).unwrap();
        let (m_nod, n_nod) = pw.encode_best(PoolProfile::DeflateNoDict, &mut out, &mut scratch).unwrap();
        let (m_8k, n_8k) = pw.encode_best(PoolProfile::Deflate8k, &mut out, &mut scratch).unwrap();
        let (m_32k, n_32k) = pw.encode_best(PoolProfile::Deflate32k, &mut out, &mut scratch).unwrap();

        // Also test write_pool_section roundtrip for Deflate32k
        let sec_len = write_pool_section(&mut out, &pw, PoolProfile::Deflate32k, &mut scratch).unwrap();
        let (mut r, rest) =
            read_pool_section(&out[..sec_len], PoolProfile::Deflate32k, &mut dec, &mut scratch).unwrap();
        assert!(rest.is_empty());
        for s in *strs {
            assert_eq!(r.next().unwrap(), s.as_bytes());
        }
        r.finish().unwrap();

        eprintln!(
            "{name:<18} raw={raw_len:>4}  huff={n_huff:>3}(m{m_huff})  def0={n_nod:>3}(m{m_nod})  def8k={n_8k:>3}(m{m_8k})  def32k={n_32k:>3}(m{m_32k})  sec32k={sec_len:>3}"
        );
        assert!(n_32k <= raw_len);
    }
}
