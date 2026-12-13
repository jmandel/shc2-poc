//! CGM trace thinning and AGP summary generation. Retained entries keep their
//! original order, addresses and FHIR decimal precision.
use chrono::{DateTime, Datelike, FixedOffset};
use serde_json::{json, Value};
use std::collections::BTreeSet;

const READING: &str = "99504-3";
const UCUM: &str = "http://unitsofmeasure.org";
const LOINC: &str = "http://loinc.org";
const METRICS: [(&str, &str, &str); 7] = [
    (
        "107931-8",
        "summary",
        "Continuous glucose monitoring summary panel - Reporting Period",
    ),
    (
        "97507-8",
        "mean-glucose",
        "Average glucose [Mass/volume] in Interstitial fluid during Reporting Period",
    ),
    (
        "106793-3",
        "times-in-ranges",
        "Continuous glucose monitoring time in ranges panel",
    ),
    ("97506-0", "gmi", "Glucose management indicator"),
    (
        "104638-2",
        "cv",
        "Glucose standard deviation/Glucose mean in Reporting Period Interstitial fluid by calculation",
    ),
    (
        "104636-6",
        "days-of-wear",
        "Days continuous glucose monitor device worn [#] Reporting Period Estimated",
    ),
    (
        "104637-4",
        "sensor-active-percentage",
        "Percentage of time continuous glucose monitor device worn Reporting Period Calculated",
    ),
];
const BANDS: [(&str, &str); 5] = [
    (
        "104642-4",
        "Time below range, very low in Reporting Period Interstitial fluid by calculation",
    ),
    (
        "104641-6",
        "Time below range, low in Reporting Period Interstitial fluid by calculation",
    ),
    (
        "97510-2",
        "Glucose measurements in range out of Total glucose measurements during reporting period",
    ),
    (
        "104640-8",
        "Time above range, high in Reporting Period Interstitial fluid by calculation",
    ),
    (
        "104639-0",
        "Time above range, very high in Reporting Period Interstitial fluid by calculation",
    ),
];

struct Reading {
    idx: usize,
    time: DateTime<FixedOffset>,
    mgdl: u64,
}

fn loinc(entry: &Value) -> Option<&str> {
    let obs = &entry["resource"];
    if obs["resourceType"] != "Observation" {
        return None;
    }
    obs["code"]["coding"].as_array()?.iter().find_map(|c| {
        let code = c["code"].as_str()?;
        (c["system"] == LOINC && (code == READING || METRICS.iter().any(|m| m.0 == code)))
            .then_some(code)
    })
}

fn mgdl(q: &Value) -> Result<u64, String> {
    if q["system"] != UCUM || q["code"] != "mg/dL" || q.get("comparator").is_some() {
        return Err("CGM preparation requires exact UCUM mg/dL measurements".into());
    }
    let n = q["value"]
        .as_number()
        .ok_or("Missing glucose measurement")?
        .to_string();
    let (whole, fraction) = n.split_once('.').unwrap_or((&n, ""));
    whole
        .parse()
        .ok()
        .filter(|v| (20..=600).contains(v) && fraction.trim_matches('0').is_empty())
        .ok_or_else(|| "Expected whole glucose measurements from 20 through 600 mg/dL".into())
}

fn quantize(v: u64) -> u64 {
    match v {
        ..=89 => v,
        90..=180 => 90 + ((v - 90 + 1) / 3) * 3,
        181..=250 => 181 + ((v - 181 + 2) / 4) * 4,
        _ => 251 + ((v - 251 + 2) / 5).min(69) * 5,
    }
}

fn band(v: u64) -> usize {
    [54, 70, 181, 251].partition_point(|&edge| edge <= v)
}

fn coding(code: &str, display: &str) -> Value {
    json!({"coding":[{"system":LOINC,"code":code,"display":display}]})
}

fn quantity(tenths: u64, unit: &str, code: &str) -> Value {
    let value = if tenths.is_multiple_of(10) {
        json!(tenths / 10)
    } else {
        json!(tenths as f64 / 10.0)
    };
    json!({"value":value,"unit":unit,"system":UCUM,"code":code})
}

fn summary(
    readings: &[Reading],
    patient: &str,
    ids: &[String],
) -> Result<(Vec<Value>, String), String> {
    let first = &readings[0].time;
    let last = &readings[readings.len() - 1].time;
    let n = readings.len() as u64;
    let mut bands = [0u64; 5];
    let mut gaps = [0; 61];
    let mut days = 1u64;
    let (mut sum, mut sum_sq) = (0u64, 0u64);
    for r in readings {
        if r.time.offset() != first.offset()
            || r.time.timestamp_subsec_nanos() != 0
            || !(1970..=2099).contains(&r.time.year())
        {
            return Err("CGM summary requires whole-second timestamps in 1970–2099 with a common UTC offset".into());
        }
        sum += r.mgdl;
        sum_sq += r.mgdl * r.mgdl;
        bands[band(r.mgdl)] += 1;
    }
    for pair in readings.windows(2) {
        let (a, b) = (pair[0].time, pair[1].time);
        if a.date_naive() != b.date_naive() {
            days += 1;
        }
        let minutes = ((b.timestamp() - a.timestamp() + 30) / 60).max(1);
        if minutes <= 60 {
            gaps[minutes as usize] += 1;
        }
    }
    // Shortest modal interval, falling back to 60 minutes for sparse records.
    let mut nominal = if n == 1 { 5 } else { 60 };
    let mut most = 0;
    for (minutes, &count) in gaps.iter().enumerate().skip(1) {
        if count > most {
            most = count;
            nominal = minutes as u64;
        }
    }
    let span = (last.timestamp() - first.timestamp()) as u64;
    let slots = (span + nominal * 30) / (nominal * 60) + 1;
    let active = ((n * 1000 + slots / 2) / slots).min(1000);
    let pct = bands.map(|count| (count * 1000 + n / 2) / n);
    let mean = (sum * 10 + n / 2) / n;
    let gmi = (331_000 * n + 2392 * sum + 5000 * n) / (10_000 * n);
    let variance = u128::from(n * sum_sq - sum * sum);
    let cv = ((4_000_000 * variance).isqrt() as u64 + sum) / (2 * sum);

    let period = json!({"start":first.to_rfc3339_opts(chrono::SecondsFormat::Secs,false),
                        "end":last.to_rfc3339_opts(chrono::SecondsFormat::Secs,false)});
    let urls: Vec<_> = ids.iter().map(|id| format!("resource:{id}")).collect();
    let mut out = Vec::new();
    for (i, (code, profile, display)) in METRICS.iter().copied().enumerate() {
        let mut obs = json!({
            "resourceType":"Observation", "id":ids[i],
            "meta":{"profile":[format!("https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-{profile}")],
                    "tag":[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance",
                            "code":"codec-derived","display":"Computed by the sender's software from raw CGM readings"}]},
            "status":"final",
            "category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category",
                                      "code":"laboratory","display":"Laboratory"}]}],
            "code":coding(code,display), "subject":{"reference":patient}, "effectivePeriod":period,
        });
        match code {
            "107931-8" => obs["hasMember"] = Value::Array(urls[1..].iter().map(|url|json!({"reference":url})).collect()),
            "97507-8" => obs["valueQuantity"] = quantity(mean,"mg/dl","mg/dL"),
            "106793-3" => obs["component"] = Value::Array(BANDS.iter().zip(pct).map(|(&(c,label),value)|
                json!({"code":coding(c,label),"valueQuantity":quantity(value,"%","%")})).collect()),
            "97506-0" => obs["valueQuantity"] = quantity(gmi,"%","%"),
            "104638-2" => obs["valueQuantity"] = quantity(cv,"%","%"),
            "104636-6" => obs["valueQuantity"] = quantity(days*10,"days","d"),
            "104637-4" => obs["valueQuantity"] = quantity(active,"%","%"),
            _ => unreachable!(),
        }
        out.push(json!({"fullUrl":urls[i],"resource":obs}));
    }
    let info = format!(
        "{days}d, mean {}.{} mg/dL, TIR {}.{}%",
        mean / 10,
        mean % 10,
        pct[2] / 10,
        pct[2] % 10
    );
    Ok((out, info))
}

// A newly generated summary can reuse a discarded reading's address.
// A post-operation dangling-reference check would miss that change of target.
fn references_replaced(node: &Value, addresses: &BTreeSet<String>) -> bool {
    match node {
        Value::Array(items) => items.iter().any(|v| references_replaced(v, addresses)),
        Value::Object(fields) => {
            node["reference"]
                .as_str()
                .is_some_and(|url| addresses.contains(url))
                || fields.values().any(|v| references_replaced(v, addresses))
        }
        _ => false,
    }
}

pub fn apply(bundle: &mut Value, op: &str, _params: &Value) -> Result<String, String> {
    if !matches!(
        op,
        "thin-tir-exact-step3"
            | "thin-15m-uniform"
            | "thin-7d-window"
            | "thin-14d-window"
            | "thin-summary-only"
    ) {
        return Err(format!("Unknown CGM preparation operation: {op}"));
    }
    let entries = bundle["entry"]
        .as_array()
        .ok_or("Expected CGM Bundle entries")?;
    let mut readings = Vec::<Reading>::new();
    let mut summaries = Vec::new();
    let mut supplied = BTreeSet::new();
    let mut subject = None;
    for (idx, e) in entries.iter().enumerate() {
        let Some(code) = loinc(e) else { continue };
        let r = &e["resource"];
        let reference = r["subject"]["reference"]
            .as_str()
            .ok_or("CGM observation missing subject")?;
        if subject
            .replace(reference)
            .is_some_and(|prior| prior != reference)
        {
            return Err("CGM observations must share one subject".into());
        }
        if code != READING {
            summaries.push(idx);
            supplied.insert(code);
            continue;
        }
        let time = r["effectiveDateTime"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .ok_or("Invalid CGM effectiveDateTime")?;
        if readings.last().is_some_and(|p| p.time >= time) {
            return Err("CGM readings must be in increasing chronological order".into());
        }
        readings.push(Reading {
            idx,
            time,
            mgdl: mgdl(&r["valueQuantity"])?,
        });
    }
    let n = readings.len();
    let m = summaries.len();
    if n == 0 {
        return Ok(String::new());
    }
    if n > 16_384 {
        return Err("Too many glucose readings".into());
    }

    if op == "thin-tir-exact-step3" {
        let updates: Vec<_> = readings
            .iter()
            .filter(|r| quantize(r.mgdl) != r.mgdl)
            .collect();
        if updates.is_empty() {
            return Ok(String::new());
        }

        for r in &updates {
            bundle["entry"][r.idx]["resource"]["valueQuantity"]["value"] = json!(quantize(r.mgdl));
        }
        return Ok(format!(
            "Rounded {} of {n} readings of 90 mg/dL or more to band-aligned steps; no reading changed time-in-range band",
            updates.len()
        ));
    }

    let mut drop = vec![false; entries.len()];
    let mut add = Vec::new();
    let mut receipt;
    if op == "thin-summary-only" {
        for r in &readings {
            drop[r.idx] = true;
        }
        if m == 7 && supplied.len() == 7 {
            receipt = format!(
                "Removed {n} glucose readings; kept the 7 supplied AGP summary Observations unchanged"
            );
        } else {
            for idx in summaries {
                drop[idx] = true;
            }
            let kept: Vec<_> = entries
                .iter()
                .enumerate()
                .filter_map(|(idx, e)| (!drop[idx]).then_some(e))
                .collect();
            let patient = subject.unwrap();
            if !kept
                .iter()
                .any(|e| e["resource"]["resourceType"] == "Patient" && e["fullUrl"] == patient)
            {
                return Err(
                    "CGM summary requires an unambiguous in-Bundle patient reference".into(),
                );
            }
            let used: BTreeSet<_> = kept.iter().filter_map(|e| e["fullUrl"].as_str()).collect();
            let ids: Vec<_> = (kept.len()..)
                .filter(|i| !used.contains(format!("resource:{i}").as_str()))
                .take(7)
                .map(|i| i.to_string())
                .collect();
            let addresses = ids
                .iter()
                .flat_map(|id| [format!("resource:{id}"), format!("Observation/{id}")])
                .collect();
            if kept.iter().any(|e| references_replaced(e, &addresses)) {
                return Err(
                    "Replacing glucose readings would change a retained reference target".into(),
                );
            }
            let (new_entries, info) = summary(&readings, patient, &ids)?;
            add = new_entries;
            receipt = format!(
                "Replaced {n} glucose readings with 7 AGP summary Observations computed from them ({info})"
            );
            if m > 0 {
                receipt.push_str(&format!("; removed {m} supplied summary Observation(s) that did not form a complete set of 7"));
            }
        }
    } else {
        let days = if op == "thin-7d-window" { 7 } else { 14 };
        let last = readings[n - 1].time;
        let mut previous = readings[0].time;
        let cadence = op == "thin-15m-uniform";
        for (i, r) in readings.iter().enumerate() {
            drop[r.idx] = if cadence {
                i != 0 && i != n - 1 && (r.time - previous).num_seconds() < 900
            } else {
                last - r.time > chrono::TimeDelta::days(days)
            };
            if !drop[r.idx] {
                previous = r.time;
            }
        }
        let dropped = drop.iter().filter(|&&x| x).count();
        if dropped == 0 {
            return Ok(String::new());
        }
        let kept = n - dropped;
        receipt = if cadence {
            format!(
                "Dropped {dropped} readings so kept readings are at least 15 minutes apart ({kept} kept)"
            )
        } else {
            format!("Kept readings from the last {days} days ({kept} of {n}; dropped {dropped})")
        };
        if m > 0 {
            receipt.push_str(&format!("; kept {m} supplied summary Observation(s) unchanged (they still describe their own effectivePeriod)"));
        }
    }

    let entries = bundle["entry"].as_array_mut().unwrap();
    let mut mask = drop.into_iter();
    entries.retain(|_| !mask.next().unwrap());
    entries.extend(add);
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_counts_local_days_and_preserves_resolvable_links() {
        let card: Value = serde_json::from_str(include_str!(
            "../../../codecs/cgm-agp/examples/libre-7d-exact.json"
        ))
        .unwrap();
        let mut bundle = card["bundle"].clone();
        let receipt = apply(&mut bundle, "thin-summary-only", &Value::Null).unwrap();
        assert!(receipt.contains("8d, mean 104.2 mg/dL, TIR 98.7%"));
        let entries = bundle["entry"].as_array().unwrap();
        let panel = &entries[2]["resource"];
        for (idx, member) in panel["hasMember"].as_array().unwrap().iter().enumerate() {
            assert_eq!(member["reference"], entries[3 + idx]["fullUrl"]);
        }
        assert_eq!(entries[5]["resource"]["valueQuantity"]["value"], json!(5.8));
        assert_eq!(
            entries[6]["resource"]["valueQuantity"]["value"],
            json!(14.6)
        );
        assert!(apply(&mut bundle, "thin-summary-only", &Value::Null)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn quantization_preserves_bands_and_low_values() {
        for v in 20..=600 {
            let q = quantize(v);
            assert_eq!(quantize(q), q);
            assert_eq!(band(v), band(q));
            if v < 90 {
                assert_eq!(q, v);
            }
        }
    }
}
