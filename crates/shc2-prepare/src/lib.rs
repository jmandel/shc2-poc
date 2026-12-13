//! Issuer-only operations. Each published wasm build enables just one family.
use serde_json::{json, Value};
use shc2_merkle::json_text::{parse_json_exact, to_json_exact};

#[cfg(feature = "cgm")]
mod cgm;
#[cfg(feature = "cycle")]
mod cycle;
#[cfg(feature = "ecg")]
mod ecg;
#[cfg(feature = "ips")]
mod ips;

#[cfg(any(feature = "cycle", feature = "ips"))]
fn subsetted(bundle: &mut Value) -> Result<(), String> {
    let meta = bundle
        .as_object_mut()
        .ok_or("Expected Bundle")?
        .entry("meta")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("Invalid meta")?;
    let tags = meta
        .entry("tag")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("Invalid tags")?;
    let system = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
    if !tags
        .iter()
        .any(|t| t["code"] == "SUBSETTED" && t["system"] == system)
    {
        tags.push(json!({"system":system, "code":"SUBSETTED"}));
    }
    Ok(())
}

#[cfg(feature = "bp")]
mod bp;
#[cfg(feature = "eye")]
mod eye;
#[cfg(feature = "generic")]
mod generic;
#[cfg(feature = "growth")]
mod growth;

// Native tests can link every operation. A published module contains one family.
type Step = fn(&mut Value, &str, &Value) -> Result<String, String>;
const FAMILIES: &[(&str, Step)] = &[
    #[cfg(feature = "cycle")]
    (include_str!("../definitions/cycle-log.json"), cycle::apply),
    #[cfg(feature = "ips")]
    (include_str!("../definitions/ips-full.json"), ips::apply),
    #[cfg(feature = "cgm")]
    (include_str!("../definitions/cgm-agp.json"), cgm::apply),
    #[cfg(feature = "ecg")]
    (include_str!("../definitions/ecg-strip.json"), ecg::apply),
    #[cfg(feature = "bp")]
    (include_str!("../definitions/bp-smbp.json"), bp::apply),
    #[cfg(feature = "eye")]
    (include_str!("../definitions/eye-exam.json"), eye::apply),
    #[cfg(feature = "growth")]
    (
        include_str!("../definitions/growth-chart.json"),
        growth::apply,
    ),
    #[cfg(feature = "generic")]
    (
        include_str!("../definitions/fhir-generic.json"),
        generic::apply,
    ),
];

fn check_bundle(bundle: &Value) -> Result<(), String> {
    if bundle["resourceType"] != "Bundle" || bundle.get("signature").is_some() {
        return Err("Expected a FHIR Bundle without a signature".into());
    }
    let mut urls = std::collections::BTreeSet::new();
    for e in bundle["entry"]
        .as_array()
        .ok_or("Expected Bundle entries")?
    {
        if !e["resource"].is_object() {
            return Err("Missing entry resource".into());
        }
        let Some(url) = e["fullUrl"].as_str() else {
            continue;
        };
        if !urls.insert(url) {
            return Err("Ambiguous fullUrl".into());
        }
        if let Some((scheme, n)) = url.split_once(':') {
            if scheme.eq_ignore_ascii_case("resource")
                && (scheme != "resource"
                    || !(1..=64).contains(&n.len())
                    || !n.bytes().all(|b| b.is_ascii_digit())
                    || (n.len() > 1 && n.starts_with('0'))
                    || e["resource"]["id"].as_str() != Some(n))
            {
                return Err("Invalid resource:N address or mismatched resource.id".into());
            }
        }
    }
    Ok(())
}

/// Apply one explicitly selected step. Hosts retain the surrounding envelope,
/// run their clinical and reference checks and decide which result to issue.
pub fn prepare(input: &str) -> Result<String, String> {
    let mut request = parse_json_exact(input).map_err(|e| e.to_string())?;
    let fields = request.as_object_mut().ok_or("Expected request object")?;
    let mut bundle = fields.remove("bundle").ok_or("Expected Bundle")?;
    let op = fields.remove("operation").ok_or("Missing operation")?;
    let params = fields.remove("parameters").unwrap_or(json!({}));
    if !fields.is_empty() {
        return Err("Unexpected request member".into());
    }
    let (definition, apply) = FAMILIES
        .iter()
        .find_map(|(text, step)| {
            let meta: Value = serde_json::from_str(text).ok()?;
            meta["operations"]
                .as_array()?
                .iter()
                .find(|d| d["id"] == op)
                .map(|d| (d.clone(), step))
        })
        .ok_or("Unsupported operation")?;
    let op = op.as_str().ok_or("Invalid operation")?;
    let keys = params.as_object().ok_or("Expected parameter object")?;
    let expected = definition["parameters"].as_object();
    if keys.len() != expected.map_or(0, |m| m.len())
        || keys
            .keys()
            .any(|k| definition["parameters"].get(k).is_none())
    {
        return Err("Unexpected or missing operation parameters".into());
    }
    check_bundle(&bundle)?;
    let before = to_json_exact(&bundle);
    let receipt = match op {
        #[cfg(feature = "cycle")]
        "cycle-log/v1" => cycle::order(&mut bundle, &params)?,
        #[cfg(feature = "ips")]
        "compact-ips" => {
            if !params["clearProfiles"].is_boolean() {
                return Err("Expected clearProfiles boolean".into());
            }
            ips::compact(&mut bundle, &params)?
        }
        _ => Value::String(apply(&mut bundle, op, &params)?),
    };
    check_bundle(&bundle)?;
    let text = to_json_exact(&bundle);
    let changed = text != before;
    let mut result = json!({"changed":changed, "receipt":receipt, "warnings":[]});
    if changed && definition["lossKind"] != "lossless-semantic" {
        result["warnings"] = json!([
            "Review omitted or altered content, references and profile claims before issuance."
        ]);
    }
    if changed
        && definition["setsSubsetted"] == false
        && definition["lossKind"] != "lossless-semantic"
    {
        result["warnings"].as_array_mut().unwrap().push(json!("This operation does not add a SUBSETTED tag. Review the target profile and communicate omissions."));
    }
    result["bundle"] = bundle;
    Ok(to_json_exact(&result))
}

#[cfg(target_arch = "wasm32")]
mod abi {
    use super::*;
    use std::cell::RefCell;
    const _: () = assert!(FAMILIES.len() == 1);
    thread_local! {
        static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
        static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }
    fn output(bytes: Vec<u8>) -> usize {
        let n = bytes.len();
        OUTPUT.replace(bytes);
        n
    }
    #[no_mangle]
    pub extern "C" fn describe() -> usize {
        output(FAMILIES[0].0.as_bytes().to_owned())
    }
    #[no_mangle]
    pub extern "C" fn input(len: usize) -> usize {
        if !(1..=16 * 1024 * 1024).contains(&len) {
            return 0;
        }
        INPUT.with_borrow_mut(|v| {
            v.resize(len, 0);
            v.as_mut_ptr() as usize
        })
    }
    #[no_mangle]
    pub extern "C" fn apply() -> usize {
        let bytes = INPUT.take();
        let result = std::str::from_utf8(&bytes)
            .map_err(|_| "Invalid UTF-8".to_string())
            .and_then(prepare)
            .unwrap_or_else(|error| json!({"error":error}).to_string());
        output(result.into_bytes())
    }
    #[no_mangle]
    pub extern "C" fn output_ptr() -> usize {
        OUTPUT.with_borrow(|v| v.as_ptr() as usize)
    }
}
