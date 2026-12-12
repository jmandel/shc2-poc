//! Seeded property tests: random FHIR-like Bundles with every number, date/time and coding form
//! the codec must keep exactly, encoded and decoded under every built Pack manifest.
//!
//! Each case checks (1) the decoded JSON text equals the input JSON text (number lexemes, all
//! date/time precisions and offsets, any Unicode), and (2) the encoder's Pass-1 view equals the
//! decoder's, i.e. both directions held the same state throughout.
//!
//! The Pack pieces are build products (`bun run packs:build` writes `web/generated/packs`); the
//! Pack-backed test reports and skips when they are absent. The synthetic-manifest test always runs.

use crate::engine::{AblationConfig, MerkleEngine};
use crate::json_text::{parse_json_exact, to_json_exact};
use crate::merkle::{hex_decode_hash, MerkleStore};
use serde_json::Value;

/// xorshift64* — deterministic, dependency-free.
pub(crate) struct Rng(u64);

impl Rng {
    pub(crate) fn new(seed: u64) -> Self { Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1) }
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: u64) -> u64 { self.next() % n.max(1) }
    fn chance(&mut self, pct: u64) -> bool { self.below(100) < pct }
    fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T { &xs[self.below(xs.len() as u64) as usize] }
}

/// A JSON value written as text, so number lexemes are exactly what the test chose.
pub(crate) enum J {
    Num(String),
    Str(String),
    Bool(bool),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl J {
    fn text(&self, out: &mut String) {
        match self {
            J::Num(n) => out.push_str(n),
            J::Str(s) => out.push_str(&serde_json::to_string(s).unwrap()),
            J::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            J::Arr(a) => {
                out.push('[');
                for (i, x) in a.iter().enumerate() { if i > 0 { out.push(','); } x.text(out); }
                out.push(']');
            }
            J::Obj(m) => {
                out.push('{');
                for (i, (k, x)) in m.iter().enumerate() {
                    if i > 0 { out.push(','); }
                    out.push_str(&serde_json::to_string(k).unwrap());
                    out.push(':');
                    x.text(out);
                }
                out.push('}');
            }
        }
    }
    pub(crate) fn to_text(&self) -> String { let mut s = String::new(); self.text(&mut s); s }
}

fn s(x: &str) -> J { J::Str(x.into()) }
fn obj(kv: Vec<(&str, J)>) -> J { J::Obj(kv.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()) }

/// Number lexemes: plain and trailing-zero decimals, `-0`, exponent spellings, big integers.
pub(crate) fn gen_number(r: &mut Rng) -> String {
    match r.below(14) {
        0 => r.below(300).to_string(),
        1 => format!("-{}", 1 + r.below(5000)),
        2 => format!("{}.{:02}", r.below(200), r.below(100)),
        3 => format!("{}.50", r.below(100)),
        4 => r.pick(&["-0", "-0.0", "0.0", "0.000", "-0.000001"]).to_string(),
        5 => r.pick(&["1e2", "1E2", "1e+2", "1E+2", "2.5e-3", "-7.25E-10", "1e0", "6.02214076e23"]).to_string(),
        6 => r.pick(&["12345678901234567890123", "-9223372036854775809", "18446744073709551616", "9007199254740993"]).to_string(),
        7 => format!("0.{}", (0..1 + r.below(20)).map(|_| char::from(b'0' + r.below(10) as u8)).collect::<String>()),
        8 => format!("{}.{}", 1 + r.below(9), "0".repeat(1 + r.below(8) as usize)),
        9 => i64::MAX.to_string(),
        10 => i64::MIN.to_string(),
        11 => format!("{}.{:04}", r.below(10_000), r.below(10_000)),
        _ => format!("{}", 30 + r.below(10)),
    }
}

fn gen_tz(r: &mut Rng) -> String {
    match r.below(8) {
        0 | 1 | 2 => "Z".into(),
        3 => "+00:00".into(),
        4 => "-00:00".into(),
        5 => String::new(),
        _ => {
            let off = *r.pick(&[60i32, -300, 330, 345, -210, 840, -720, 525, -59]);
            format!("{}{:02}:{:02}", if off < 0 { '-' } else { '+' }, off.abs() / 60, off.abs() % 60)
        }
    }
}

/// Date/time strings of every precision and offset, plus invalid ones (which must survive as text).
pub(crate) fn gen_date(r: &mut Rng, day: u64) -> String {
    let (y, m, d) = (2020 + (day / 360) % 8, 1 + (day / 30) % 12, 1 + day % 28);
    match r.below(16) {
        0 => format!("{y:04}"),
        1 => format!("{y:04}-{m:02}"),
        2 | 3 => format!("{y:04}-{m:02}-{d:02}"),
        4 => format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}{}", r.below(24), r.below(60), gen_tz(r)),
        5..=9 => format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}{}", r.below(24), r.below(60), r.below(61), gen_tz(r)),
        10 | 11 => {
            let frac: String = (0..1 + r.below(12)).map(|_| char::from(b'0' + r.below(10) as u8)).collect();
            format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{frac}{}", r.below(24), r.below(60), r.below(60), gen_tz(r))
        }
        12 => format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:00.000{}", r.below(24), r.below(60), gen_tz(r)),
        _ => r.pick(&[
            "2026-02-30", "2026-13-01", "2026-01-0\u{e9}", "2026-01-01T10:0\u{e9}Z", "20260101",
            "2026-01-01T25:00:00Z", "2026-1-1", "2026-01-01T10:00:00+5:30", "2026-01-01T10:00:00.Z",
            "2016-12-31T23:59:60Z", "", "0000", "9999-12-31T23:59:59.999999999+14:00",
        ]).to_string(),
    }
}

/// Text with ASCII, other scripts, U+001F and strings that look like the codec's slots.
pub(crate) fn gen_text(r: &mut Rng) -> String {
    r.pick(&[
        "x", "Heart rate", "heart rate", "HEART RATE", "naïve café", "日本語テキスト", "emoji 🙂 ok",
        "a\u{1F}b", "\u{1F}\u{2}0\u{1F}\u{3}", "\u{1F}\u{7}0\u{1F}\u{3}", "\u{1F}#12", "\u{1F}\u{1F}x",
        "tab\tand\nnewline", "quote\"back\\slash", "", " ", "urn:uuid:123e4567-e89b-12d3-a456-426614174000",
    ]).to_string()
}

const CODINGS: &[(&str, &str, &str)] = &[
    ("http://loinc.org", "8310-5", "Body temperature"),
    ("http://loinc.org", "8867-4", "Heart rate"),
    ("http://loinc.org", "2106-3", "Choriogonadotropin (pregnancy test) [Presence] in Urine"),
    ("http://loinc.org", "85354-9", "Blood pressure panel"),
    ("https://lab.smarthealth.cards/CodeSystem/cycle-log", "menstrual-flow", "Menstrual flow"),
    ("https://lab.smarthealth.cards/CodeSystem/cycle-log", "symptom", "Symptom"),
    ("http://snomed.info/sct", "386661006", "Fever"),
    ("urn:oid:1.2.840.114350.1.13.0.1.7.5.737384.1", "L123", "Local thing"),
    ("http://www.nlm.nih.gov/research/umls/rxnorm", "1049630", "diphenhydramine"),
];

/// Other spellings of a system URI (vocabulary aliases, SPEC §3.3), or the URI itself.
fn gen_system(r: &mut Rng, sys: &str) -> String {
    match (r.below(10), sys) {
        (0, "http://loinc.org") => "urn:oid:2.16.840.1.113883.6.1".into(),
        (0, "http://snomed.info/sct") => "urn:oid:2.16.840.1.113883.6.96".into(),
        (1, _) if sys.starts_with("http://") => format!("{sys}/"),
        (2, _) if sys.starts_with("http://") => sys.replacen("http://", "https://", 1),
        (3, _) if sys.starts_with("https://") => format!("{}/", sys.replacen("https://", "http://", 1)),
        _ => sys.into(),
    }
}

fn gen_coding(r: &mut Rng) -> J {
    let (sys, code, disp) = *r.pick(CODINGS);
    let sys = gen_system(r, sys);
    let mut kv: Vec<(&str, J)> = vec![("system", s(&sys)), ("code", s(code))];
    match r.below(8) {
        0 => {}
        1 => kv.push(("display", s(&disp.to_lowercase()))),
        2 => kv.push(("display", J::Str(gen_text(r)))),
        3 => kv.push(("display", s(&disp.to_uppercase()))),
        4 => kv.push(("display", s(&format!(" {}  ", disp.replace(' ', "\t"))))),
        5 => kv.push(("display", s(&disp.chars().enumerate().map(|(i, c)| if i % 3 == 0 { c.to_ascii_uppercase() } else { c }).collect::<String>()))),
        _ => kv.push(("display", s(disp))),
    }
    if r.chance(20) { kv.push(("userSelected", J::Bool(r.chance(50)))); }
    if r.chance(10) { kv.push(("id", s("c1"))); }
    if r.chance(8) { kv.push(("extension", J::Arr(vec![obj(vec![("url", s("http://acme.example/x")), ("valueString", J::Str(gen_text(r)))])]))); }
    if r.chance(5) { kv.push(("version", s("2.77"))); }
    obj(kv)
}

fn gen_cc(r: &mut Rng) -> J {
    let mut codings: Vec<J> = (0..1 + r.below(3)).map(|_| gen_coding(r)).collect();
    if r.chance(10) { codings.clear(); }
    let mut kv = vec![("coding", J::Arr(codings))];
    if r.chance(25) { kv.push(("text", J::Str(gen_text(r)))); }
    obj(kv)
}

fn gen_observation(r: &mut Rng, day: u64, cc: Option<J>, kind: Option<u64>) -> J {
    let mut kv: Vec<(&str, J)> = vec![
        ("resourceType", s("Observation")),
        ("status", s(if r.chance(90) { "final" } else { "amended" })),
        ("code", cc.unwrap_or_else(|| gen_cc(r))),
        ("subject", obj(vec![("reference", s("resource:0"))])),
    ];
    if r.chance(85) { kv.push(("effectiveDateTime", J::Str(gen_date(r, day)))); }
    match kind.unwrap_or_else(|| r.below(6)) {
        0 | 1 => kv.push(("valueQuantity", obj(vec![("value", J::Num(gen_number(r))), ("unit", s("mg")), ("system", s("http://unitsofmeasure.org")), ("code", s("mg"))]))),
        2 => kv.push(("valueInteger", J::Num(gen_number(r)))),
        3 => kv.push(("valueString", J::Str(gen_text(r)))),
        4 => kv.push(("valueBoolean", J::Bool(r.chance(50)))),
        _ => kv.push(("valueCodeableConcept", gen_cc(r))),
    }
    if r.chance(10) { kv.push(("_effectiveDateTime", obj(vec![("extension", J::Arr(vec![obj(vec![("url", s("http://acme.example/tz")), ("valueCode", s("x"))])]))]))); }
    if r.chance(15) { kv.push(("_status", obj(vec![("id", s("st")), ("extension", J::Arr(vec![obj(vec![("url", s("http://acme.example/src")), ("valueString", J::Str(gen_text(r)))])]))]))); }
    if r.chance(3) { kv.push(("_unknownThing", obj(vec![("url", s("x"))]))); }
    if r.chance(20) {
        // Contained resources of different shapes (H1: `resourceType` must survive).
        let mut c = vec![obj(vec![("resourceType", s("Practitioner")), ("id", s("pr")), ("name", J::Arr(vec![obj(vec![("text", J::Str(gen_text(r)))])]))])];
        if r.chance(60) { c.push(obj(vec![("resourceType", s("Device")), ("id", s("dv")), ("status", s("active"))])); }
        if r.chance(40) { c.push(obj(vec![("resourceType", s("Organization")), ("name", J::Str(gen_text(r)))])); }
        if r.chance(10) { c.push(obj(vec![("resourceType", s("NotAType")), ("x", J::Num(gen_number(r)))])); }
        kv.push(("contained", J::Arr(c)));
    }
    if r.chance(8) { kv.push(("unknownMember", J::Arr(vec![J::Num(gen_number(r)), J::Str(gen_text(r))]))); }
    if r.chance(10) { kv.push(("component", J::Arr((0..2).map(|_| obj(vec![("code", gen_cc(r)), ("valueQuantity", obj(vec![("value", J::Num(gen_number(r))), ("unit", s("mm[Hg]"))]))])).collect()))); }
    obj(kv)
}

/// A FHIR-like Bundle: a Patient, random Observations, sometimes a dense daily cohort sharing one
/// code (the calendar-prior paths) and sometimes daily MedicationStatements.
pub(crate) fn gen_bundle(r: &mut Rng) -> J {
    let mut entries: Vec<J> = Vec::new();
    let mut patient: Vec<(&str, J)> = vec![("resourceType", s("Patient")), ("id", s("p0"))];
    if r.chance(80) { let d = r.below(3000); patient.push(("birthDate", J::Str(gen_date(r, d)))); }
    if r.chance(50) { patient.push(("name", J::Arr(vec![obj(vec![("family", J::Str(gen_text(r))), ("given", J::Arr(vec![s("A")]))])]))); }
    entries.push(obj(patient));
    let n_obs = r.below(8);
    for i in 0..n_obs { let d = i * 3 + r.below(3); entries.push(gen_observation(r, d, None, None)); }
    if r.chance(50) {
        let cc = gen_cc(r);
        let cc_text = cc.to_text();
        let start = r.below(200);
        // 0 = random dates, 1 = regular timestamps (series coder), 2 = ascending days (calendar grid)
        let date_mode = r.below(3);
        let kind = if r.chance(70) { Some(r.below(6)) } else { None };
        let n = 4 + r.below(30);
        for i in 0..n {
            let mut o = gen_observation(r, start + i, Some(serde_to_j(&parse_json_exact(&cc_text).unwrap())), kind);
            let date = match date_mode {
                1 => Some(format!("2026-03-{:02}T{:02}:{:02}:00{}", 1 + (start + i) % 28, (i * 5) / 60 % 24, (i * 5) % 60, if r.chance(90) { ".000Z" } else { "+01:00" })),
                2 => Some(format!("2026-{:02}-{:02}", 1 + (start + i * 2) / 28 % 12, 1 + (start + i * 2) % 28)),
                _ => None,
            };
            if let (Some(d), J::Obj(kv)) = (date, &mut o) {
                kv.retain(|(k, _)| k != "effectiveDateTime");
                kv.push(("effectiveDateTime".into(), s(&d)));
            }
            entries.push(o);
        }
    }
    if r.chance(35) {
        let (sys, code, _) = *r.pick(CODINGS);
        for i in 0..(4 + r.below(40)) {
            entries.push(obj(vec![
                ("resourceType", s("MedicationStatement")),
                ("status", s("completed")),
                ("medicationCodeableConcept", obj(vec![("coding", J::Arr(vec![obj(vec![("system", s(sys)), ("code", s(code))])]))])),
                ("subject", obj(vec![("reference", s("resource:0"))])),
                ("effectiveDateTime", s(&format!("2026-01-{:02}", 1 + i % 28))),
            ]));
        }
    }
    // Entry order: as generated, reversed, shuffled, or one entry moved to the end (SPEC §4.5).
    let n = entries.len();
    let mut order: Vec<usize> = (0..n).collect();
    match r.below(6) {
        0 => order.reverse(),
        1 => for i in (1..n).rev() { let j = r.below(i as u64 + 1) as usize; order.swap(i, j); },
        2 if n > 2 => { let x = order.remove(r.below(n as u64) as usize); order.push(x); }
        _ => {}
    }
    let full_url_mode = r.below(6);
    let ids: Vec<String> = (0..n).map(|i| format!("{:08x}-{:04x}-4{:03x}-{:x}{:03x}-{:012x}", r.below(1 << 32), r.below(1 << 16), r.below(1 << 12), 8 + r.below(4), r.below(1 << 12), r.below(1 << 48) + i as u64)).collect();
    // The fullUrl of generated entry `i`, and the reference string that names it.
    let url = |i: usize| -> Option<String> {
        match full_url_mode {
            0 => Some(format!("resource:{i}")),
            1 => Some(format!("urn:uuid:{}", ids[i])),
            2 => None,
            3 | 4 => Some(format!("https://ehr.example.org/fhir/Thing/{i}")),
            _ => if i % 3 == 0 { None } else { Some(format!("urn:uuid:{}", ids[i])) },
        }
    };
    let refer = |i: usize| -> String {
        match full_url_mode { 2 => format!("resource:{i}"), 4 => format!("Thing/{i}"), _ => url(i).unwrap_or_else(|| format!("resource:{i}")) }
    };
    let search_all = r.chance(15);
    let mut entries: Vec<Option<J>> = entries.into_iter().map(Some).collect();
    let entry_objs: Vec<J> = order.iter().map(|&i| {
        let mut res = entries[i].take().unwrap();
        // References to the Patient (generated entry 0) in the entry's form.
        if let J::Obj(kv) = &mut res {
            for (k, v) in kv.iter_mut() {
                if k == "subject" { *v = obj(vec![("reference", s(&refer(0)))]); }
            }
        }
        let mut kv: Vec<(&str, J)> = Vec::new();
        if let Some(u) = url(i) { kv.push(("fullUrl", s(&u))); }
        kv.push(("resource", res));
        if search_all || (i == n - 1 && r.chance(10)) { kv.push(("search", obj(vec![("mode", s(if i == 0 { "include" } else { "match" }))]))); }
        if r.chance(4) { kv.push(("request", obj(vec![("method", s("PUT")), ("url", s(&format!("Thing/{i}")))]))); }
        if r.chance(2) { kv.push(("response", obj(vec![("status", s("201 Created"))]))); }
        obj(kv)
    }).collect();
    let mut bundle: Vec<(&str, J)> = vec![("resourceType", s("Bundle")), ("type", s("collection"))];
    if r.chance(50) { bundle.push(("timestamp", J::Str(gen_date(r, 100)))); }
    bundle.push(("entry", J::Arr(entry_objs)));
    obj(bundle)
}

fn serde_to_j(v: &Value) -> J {
    match v {
        Value::Null => J::Str(String::new()),
        Value::Bool(b) => J::Bool(*b),
        Value::Number(n) => J::Num(n.to_string()),
        Value::String(x) => J::Str(x.clone()),
        Value::Array(a) => J::Arr(a.iter().map(serde_to_j).collect()),
        Value::Object(m) => J::Obj(m.iter().map(|(k, x)| (k.clone(), serde_to_j(x))).collect()),
    }
}

/// Encodes and decodes one JSON text; returns a description of the first problem, if any.
pub(crate) fn check_case(eng: &mut MerkleEngine, text: &str, mh: Option<[u8; 32]>, cfg: &AblationConfig) -> Option<String> {
    let doc = parse_json_exact(text).expect("generator writes valid JSON");
    let want = to_json_exact(&doc);
    let (enc_view, enc_doc, dec_view, dec_doc) = match eng.encode_decode_views(&doc, mh, cfg) {
        Ok(x) => x,
        Err(e) => return Some(format!("error: {e}")),
    };
    if enc_view != dec_view {
        let (a, b) = (to_json_exact(&enc_view), to_json_exact(&dec_view));
        let i = a.bytes().zip(b.bytes()).position(|(x, y)| x != y).unwrap_or(a.len().min(b.len()));
        let lo = i.saturating_sub(80);
        return Some(format!("encoder and decoder Pass-1 views differ at byte {i}:\n  enc …{}\n  dec …{}", a.get(lo..(i + 80).min(a.len())).unwrap_or(""), b.get(lo..(i + 80).min(b.len())).unwrap_or("")));
    }
    let got = to_json_exact(&dec_doc);
    if got != want {
        let i = got.bytes().zip(want.bytes()).position(|(a, b)| a != b).unwrap_or(got.len().min(want.len()));
        let lo = i.saturating_sub(60);
        return Some(format!("decoded text differs at byte {i}:\n  want …{}\n  got  …{}", want.get(lo..(i + 60).min(want.len())).unwrap_or(""), got.get(lo..(i + 60).min(got.len())).unwrap_or("")));
    }
    if to_json_exact(&enc_doc) != want {
        return Some("encoder's finalized view differs from the input".into());
    }
    // And through the real card bytes.
    match eng.encode_card(&doc, mh, cfg).and_then(|card| eng.decode_card(&card)) {
        Ok(d) if to_json_exact(&d) == want => None,
        Ok(_) => Some("card round trip differs".into()),
        Err(e) => Some(format!("card error: {e}")),
    }
}

fn packs_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/generated/packs")
}

/// Loads every built Pack piece; `None` when `bun run packs:build` has not been run.
pub(crate) fn load_packs() -> Option<(MerkleEngine, Vec<(String, [u8; 32])>)> {
    let dir = packs_dir();
    let idx: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("manifests.json")).ok()?).ok()?;
    let mut store = MerkleStore::new_memory();
    for ent in std::fs::read_dir(dir.join("objects")).ok()?.flatten() {
        store.put_raw(std::fs::read(ent.path()).ok()?).ok()?;
    }
    let manifests = idx["manifests"].as_object()?.iter()
        .filter_map(|(k, v)| Some((k.clone(), hex_decode_hash(v.as_str()?).ok()?)))
        .collect();
    Some((MerkleEngine::new(store), manifests))
}

#[test]
fn exact_round_trip_random_bundles_every_pack() {
    let Some((mut eng, manifests)) = load_packs() else {
        eprintln!("SKIPPED: no built Pack pieces in {} (run `bun run packs:build`)", packs_dir().display());
        return;
    };
    let cases: usize = std::env::var("SHC2_PROPTEST_CASES").ok().and_then(|x| x.parse().ok()).unwrap_or(24);
    let mut failures = Vec::new();
    for (mi, (name, mh)) in manifests.iter().enumerate() {
        for case in 0..cases {
            let seed = (mi as u64) << 32 | case as u64;
            let mut r = Rng::new(seed);
            let text = gen_bundle(&mut r).to_text();
            for cfg in [AblationConfig::a4_full(), AblationConfig::a1_vocab(crate::engine::HashMode::Full32)] {
                if let Some(problem) = check_case(&mut eng, &text, Some(*mh), &cfg) {
                    failures.push(format!("pack {name} seed {seed}: {problem}"));
                    break;
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} failures:\n{}", failures.len(), failures.join("\n"));
}

#[test]
fn exact_numbers_and_dates_every_form() {
    let Some((mut eng, manifests)) = load_packs() else {
        eprintln!("SKIPPED: no built Pack pieces");
        return;
    };
    let mut r = Rng::new(7);
    let nums: Vec<String> = (0..80).map(|_| gen_number(&mut r)).collect();
    let dates: Vec<String> = (0..120).map(|i| gen_date(&mut r, i)).collect();
    // One resource per form (single values), and the same forms as dense columns.
    let mut entries = vec![obj(vec![("resource", obj(vec![("resourceType", s("Patient")), ("birthDate", s("1970"))]))])];
    for (i, n) in nums.iter().enumerate() {
        entries.push(obj(vec![("resource", obj(vec![
            ("resourceType", s("Observation")), ("status", s("final")), ("code", obj(vec![("text", s("n"))])),
            ("effectiveDateTime", s(&dates[i % dates.len()])),
            ("valueQuantity", obj(vec![("value", J::Num(n.clone())), ("unit", s("mg"))])),
        ]))]));
    }
    for d in &dates {
        entries.push(obj(vec![("resource", obj(vec![("resourceType", s("Patient")), ("birthDate", s(d))]))]));
    }
    let text = obj(vec![("resourceType", s("Bundle")), ("type", s("collection")), ("entry", J::Arr(entries))]).to_text();
    for (name, mh) in &manifests {
        if let Some(problem) = check_case(&mut eng, &text, Some(*mh), &AblationConfig::a4_full()) {
            panic!("pack {name}: {problem}");
        }
    }
}

/// Malformed cards (bit flips, truncation, random tails of real cards) must decode to an error or
/// some value, never panic (a panic is a trap in the WASM build, H3).
#[test]
#[cfg_attr(debug_assertions, ignore = "run with --release: the shipped build wraps integer overflow, debug builds trap on it")]
fn malformed_cards_never_panic() {
    let Some((mut eng, manifests)) = load_packs() else {
        eprintln!("SKIPPED: no built Pack pieces");
        return;
    };
    let cases: usize = std::env::var("SHC2_FUZZ_CASES").ok().and_then(|x| x.parse().ok()).unwrap_or(4);
    let mut r = Rng::new(99);
    let mut panics = Vec::new();
    for (mi, (name, mh)) in manifests.iter().enumerate() {
        let text = gen_bundle(&mut Rng::new(1000 + mi as u64)).to_text();
        let doc = parse_json_exact(&text).unwrap();
        let card = eng.encode_card(&doc, Some(*mh), &AblationConfig::a4_full()).unwrap();
        for case in 0..cases {
            let mut c = card.clone();
            match case % 4 {
                0 => { let i = 36 + r.below((c.len() - 36) as u64) as usize; c[i] ^= 1 << r.below(8); }
                1 => { c.truncate(36 + r.below((c.len() - 36) as u64) as usize); }
                2 => { let i = 36 + r.below((c.len() - 36) as u64) as usize; for b in &mut c[i..] { *b = r.below(256) as u8; } }
                _ => { for _ in 0..4 { let i = 36 + r.below((c.len() - 36) as u64) as usize; c[i] = r.below(256) as u8; } }
            }
            if let Ok(p) = std::env::var("SHC2_FUZZ_DUMP") { let _ = std::fs::write(&p, &c); eprintln!("CASE {name} {case}"); }
            let t0 = std::time::Instant::now();
            let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { let _ = eng.decode_card(&c); }));
            if t0.elapsed().as_millis() > 500 { eprintln!("SLOW {name} case {case} {}ms", t0.elapsed().as_millis()); }
            if res.is_err() {
                panics.push(format!("{name} case {case}"));
                eng.clear_cache();
            }
        }
    }
    assert!(panics.is_empty(), "{} panics: {}", panics.len(), panics.join(", "));
}

/// Decodes one card file (`SHC2_DECODE_FILE`), for investigating a fuzz case.
#[test]
fn decode_card_file() {
    let Ok(p) = std::env::var("SHC2_DECODE_FILE") else { return };
    let Some((mut eng, _)) = load_packs() else { return };
    let c = std::fs::read(p).unwrap();
    let t0 = std::time::Instant::now();
    let r = eng.decode_card(&c);
    eprintln!("decoded in {:?}: {:?}", t0.elapsed(), r.map(|v| to_json_exact(&v).len()));
}

/// Size sweep over a directory of card-content JSON files (`SHC2_SWEEP_DIR`, with an `index.tsv`
/// of `pack sample perturbation variant file` rows): encodes each with its Pack, checks the exact
/// round trip, and writes `pack sample perturbation variant bytes status encode_ms` rows to `SHC2_SWEEP_OUT`.
#[test]
fn size_sweep_dir() {
    let Ok(dir) = std::env::var("SHC2_SWEEP_DIR") else { return };
    let out = std::env::var("SHC2_SWEEP_OUT").unwrap_or_else(|_| format!("{dir}/sizes.tsv"));
    let Some((mut eng, manifests)) = load_packs() else { panic!("no packs") };
    let dir = std::path::PathBuf::from(dir);
    let index = std::fs::read_to_string(dir.join("index.tsv")).unwrap();
    let filter = std::env::var("SHC2_SWEEP_FILTER").ok();
    let mut rows = Vec::new();
    for line in index.lines() {
        let f: Vec<&str> = line.split('\t').collect();
        if f.len() < 5 { continue; }
        if let Some(flt) = &filter { if !flt.split(',').any(|x| f[0] == x || f[2] == x) { continue; } }
        let key = match f[0] { "a0-baseline" => "a0_baseline", "ips-full" => "ips", "ips-eu" => "ips_eu", p => p };
        let Some((_, mh)) = manifests.iter().find(|(k, _)| k == key) else { continue };
        let text = std::fs::read_to_string(dir.join(f[4])).unwrap();
        let doc = parse_json_exact(&text).unwrap();
        let want = to_json_exact(&doc);
        let cfg = AblationConfig::a4_full();
        let t0 = std::time::Instant::now();
        let enc = eng.encode_card(&doc, Some(*mh), &cfg);
        let ms = t0.elapsed().as_secs_f64() * 1000.0;
        let (bytes, status) = match enc {
            Ok(card) => {
                let st = match eng.decode_card(&card) {
                    Ok(d) if to_json_exact(&d) == want => "ok".to_owned(),
                    Ok(_) => "mismatch".to_owned(),
                    Err(e) => format!("decode_error {e}"),
                };
                (card.len(), st)
            }
            Err(e) => (0, format!("encode_error {e}")),
        };
        rows.push(format!("{}\t{}\t{}\t{}\t{bytes}\t{status}\t{ms:.1}", f[0], f[1], f[2], f[3]));
    }
    std::fs::write(&out, rows.join("\n") + "\n").unwrap();
    eprintln!("wrote {} rows to {out}", rows.len());
}

/// Every in-repo Pack sample (`codecs/<pack>/examples/*.json`) through its own manifest: exact
/// text round trip and identical encoder/decoder Pass-1 views (these exercise the view profiles).
#[test]
fn pack_samples_exact_and_same_view() {
    let Some((mut eng, manifests)) = load_packs() else {
        eprintln!("SKIPPED: no built Pack pieces");
        return;
    };
    let codecs = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../codecs");
    let mut n = 0;
    for dir in std::fs::read_dir(&codecs).unwrap().flatten() {
        let name = dir.file_name().to_string_lossy().into_owned();
        let key = if name == "ips-full" { "ips".to_owned() } else { name.clone() };
        let Some((_, mh)) = manifests.iter().find(|(k, _)| *k == key) else { continue };
        let Ok(files) = std::fs::read_dir(dir.path().join("examples")) else { continue };
        for f in files.flatten() {
            let fname = f.file_name().to_string_lossy().into_owned();
            if !fname.ends_with(".json") || fname.ends_with(".model.json") { continue; }
            let text = std::fs::read_to_string(f.path()).unwrap();
            let v: Value = serde_json::from_str(&text).unwrap();
            if v.get("resourceType").is_none() && v.get("bundle").is_none() { continue; }
            if let Some(problem) = check_case(&mut eng, &text, Some(*mh), &AblationConfig::a4_full()) {
                panic!("{name}/{fname}: {problem}");
            }
            n += 1;
        }
    }
    assert!(n > 40, "expected the Pack samples, found {n}");
}

/// Every Pack sample with element ids on its codings, identifiers and names (literal text inside
/// what tables, templates and rules predict, so patches carry text slots): exact round trip
/// through the encoder search and the real card bytes.
#[test]
fn pack_samples_with_element_ids_round_trip() {
    let Some((mut eng, manifests)) = load_packs() else { return };
    fn add_ids(v: &mut Value, k: &mut usize, parent_key: Option<&str>) {
        match v {
            Value::Object(m) => {
                if matches!(parent_key, Some("coding" | "identifier" | "name")) && !m.contains_key("id") {
                    m.insert("id".into(), Value::String(format!("e{k}")));
                    *k += 1;
                }
                for (key, x) in m.iter_mut() { add_ids(x, k, Some(key.as_str())); }
            }
            Value::Array(a) => for x in a { add_ids(x, k, parent_key); },
            _ => {}
        }
    }
    let codecs = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../codecs");
    let mut failures = Vec::new();
    for dir in std::fs::read_dir(&codecs).unwrap().flatten() {
        let name = dir.file_name().to_string_lossy().into_owned();
        let key = if name == "ips-full" { "ips".to_owned() } else { name.clone() };
        let Some((_, mh)) = manifests.iter().find(|(k, _)| *k == key) else { continue };
        let Ok(files) = std::fs::read_dir(dir.path().join("examples")) else { continue };
        for f in files.flatten() {
            let fname = f.file_name().to_string_lossy().into_owned();
            if !fname.ends_with(".json") || fname.ends_with(".model.json") { continue; }
            let mut v: Value = match parse_json_exact(&std::fs::read_to_string(f.path()).unwrap()) { Ok(v) => v, Err(_) => continue };
            let Some(b) = v.get_mut("bundle") else { continue };
            if b.to_string().len() > 200_000 { continue; }
            let mut k = 0;
            for e in b.get_mut("entry").and_then(Value::as_array_mut).into_iter().flatten() {
                if let Some(r) = e.get_mut("resource") { add_ids(r, &mut k, None); }
            }
            if let Some(problem) = check_case(&mut eng, &to_json_exact(&v), Some(*mh), &AblationConfig::a4_full()) {
                failures.push(format!("{name}/{fname}: {problem}"));
            }
        }
    }
    assert!(failures.is_empty(), "{} failures:\n{}", failures.len(), failures.join("\n"));
}

/// Explains one card-content file (`SHC2_EXPLAIN_FILE`, Pack `SHC2_EXPLAIN_PACK`): the card size
/// under every profile with and without rule stripping, and the strip data of the smallest.
#[test]
fn explain_card_file() {
    let (Ok(p), Ok(pack)) = (std::env::var("SHC2_EXPLAIN_FILE"), std::env::var("SHC2_EXPLAIN_PACK")) else { return };
    let Some((mut eng, manifests)) = load_packs() else { return };
    let mh = manifests.iter().find(|(k, _)| *k == pack).map(|x| x.1).expect("pack");
    let doc = parse_json_exact(&std::fs::read_to_string(p).unwrap()).unwrap();
    let cfg = AblationConfig::a4_full();
    let n = eng.resolve_cached(Some(mh)).unwrap().resolved.view_profiles.len();
    let mut best = (usize::MAX, 0, 2u8);
    for pnum in 0..=n {
        for rules in [2u8, 1, 0] {
            let r = eng.encode_card_once_with(&doc, Some(mh), &cfg, pnum, rules).map(|c| (c.0.len(), c.1.arith_bytes, c.1.text_bytes, c.1.raw_bytes));
            eprintln!("profile {pnum} rules {rules}: {r:?}");
            if let Ok(l) = r { if l.0 < best.0 { best = (l.0, pnum, rules); } }
        }
    }
    if let Ok(f) = std::env::var("SHC2_EXPLAIN_P") { best.1 = f.parse().unwrap(); }
    // The exact round trip of every candidate.
    let want = to_json_exact(&doc);
    for pnum in 0..=n {
        for rules in [2u8, 1, 0] {
            let Ok((card, _)) = eng.encode_card_once_with(&doc, Some(mh), &cfg, pnum, rules) else { continue };
            let got = eng.decode_card(&card).map(|d| to_json_exact(&d)).unwrap_or_default();
            if got != want {
                if let Ok((ev, ed, dv, _)) = eng.encode_decode_views_as(&doc, Some(mh), &cfg, Some((pnum, rules))) {
                    let (a, b) = (to_json_exact(&ev), to_json_exact(&dv));
                    let j = a.bytes().zip(b.bytes()).position(|(x, y)| x != y).unwrap_or(a.len().min(b.len()));
                    let e = to_json_exact(&ed); let k = e.bytes().zip(want.bytes()).position(|(x, y)| x != y).unwrap_or(0);
                    eprintln!("ENCDOC diff at {k}: want …{} enc …{}", want.get(k.saturating_sub(150)..(k + 60).min(want.len())).unwrap_or(""), e.get(k.saturating_sub(150)..(k + 60).min(e.len())).unwrap_or(""));
                    eprintln!("DECODED rule_patches {} masks {} prof {}", dv["strip"]["rule_patches"], dv["strip"]["rule_masks"], dv["strip"]["profile_idx"]);
                    eprintln!("VIEWS equal={} enc_doc_ok={} first diff at {j}: enc …{} dec …{}", a == b, to_json_exact(&ed) == want, a.get(j.saturating_sub(80)..(j + 80).min(a.len())).unwrap_or(""), b.get(j.saturating_sub(80)..(j + 80).min(b.len())).unwrap_or(""));
                }
                let i = got.bytes().zip(want.bytes()).position(|(a, b)| a != b).unwrap_or(got.len().min(want.len()));
                let lo = i.saturating_sub(100);
                eprintln!("MISMATCH profile {pnum} rules {rules} at {i}:\n  want …{}\n  got  …{}", want.get(lo..(i + 100).min(want.len())).unwrap_or(""), got.get(lo..(i + 100).min(got.len())).unwrap_or(""));
            }
        }
    }
    let cached = eng.resolve_cached(Some(mh)).unwrap();
    let inner = doc.get("bundle").unwrap_or(&doc);
    let mut s = crate::view::view_strip_opts(inner, &cached.resolved.view_profiles, &cached.resolved.tables, best.1, best.2);
    if std::env::var("SHC2_EXPLAIN_DOC").is_err() { s.stripped_doc = Value::Null; }
    eprintln!("best {best:?}\n{}", serde_json::to_string_pretty(&s).unwrap());
}
