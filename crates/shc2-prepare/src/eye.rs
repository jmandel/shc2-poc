//! Eye visits and prescriptions have independent timelines. A prescription may
//! have one paired pupillary-distance observation on its written date.
use chrono::{DateTime, NaiveDate};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

fn visit(obs: &Value) -> Option<&str> {
    if obs["resourceType"] != "Observation" {
        return None;
    }
    let eye = obs["bodySite"]["coding"].as_array()?.iter().any(|c| {
        c["system"] == "http://snomed.info/sct"
            && matches!(c["code"].as_str(), Some("1290032005" | "1290031003"))
    });
    // Baseline parameters have no effectiveDateTime.
    if eye {
        obs["effectiveDateTime"].as_str()
    } else {
        None
    }
}

fn pd(obs: &Value) -> bool {
    obs["resourceType"] == "Observation"
        && obs["code"]["coding"].as_array().is_some_and(|codes| {
            codes.iter().any(|c| {
                c["system"] == "http://loinc.org"
                    && matches!(c["code"].as_str(), Some("8639-7" | "79886-8"))
            })
        })
}

fn drop_notes(bundle: &mut Value) -> Result<String, String> {
    let entries = bundle["entry"]
        .as_array()
        .ok_or("Expected eye exam entries")?;
    let mut visits = Vec::new();
    let mut specs = Vec::new();
    for (idx, e) in entries.iter().enumerate() {
        let r = &e["resource"];
        if visit(r).is_some() && r.get("note").is_some() {
            visits.push(idx);
        } else if r["resourceType"] == "VisionPrescription" {
            let lenses = r["lensSpecification"]
                .as_array()
                .ok_or("Missing lens specifications")?;
            for (k, spec) in lenses.iter().enumerate() {
                if spec.get("note").is_some() {
                    specs.push((idx, k));
                }
            }
        }
    }
    if visits.is_empty() && specs.is_empty() {
        return Ok(String::new());
    }

    for &i in &visits {
        bundle["entry"][i]["resource"]
            .as_object_mut()
            .unwrap()
            .remove("note");
    }
    for &(i, k) in &specs {
        bundle["entry"][i]["resource"]["lensSpecification"][k]
            .as_object_mut()
            .unwrap()
            .remove("note");
    }
    Ok(format!(
        "Dropped {} visit note(s) and {} lens specification note(s)",
        visits.len(),
        specs.len()
    ))
}

// Prefer adjacent pairs, then pair remaining observations in source order by
// exact date. Do not consume a PD twice when two prescriptions share a day.
fn pair_pd(entries: &[Value], prescriptions: &BTreeMap<usize, &str>) -> BTreeMap<usize, usize> {
    let mut pairs = BTreeMap::new();
    let mut unmatched = Vec::new();
    for (idx, e) in entries.iter().enumerate() {
        let r = &e["resource"];
        if !pd(r) {
            continue;
        }
        let Some(date) = r["effectiveDateTime"].as_str() else {
            continue;
        };
        if idx > 0 && prescriptions.get(&(idx - 1)) == Some(&date) {
            pairs.insert(idx - 1, idx);
        } else {
            unmatched.push((idx, date));
        }
    }
    let mut candidates = BTreeMap::<&str, VecDeque<usize>>::new();
    for (&idx, &date) in prescriptions {
        if !pairs.contains_key(&idx) {
            candidates.entry(date).or_default().push_back(idx);
        }
    }
    for (idx, date) in unmatched {
        if let Some(rx) = candidates.get_mut(date).and_then(VecDeque::pop_front) {
            pairs.insert(rx, idx);
        }
    }
    pairs
}

// Include extension references as well as performer and prescriber. Preserve
// resources used by retained open-world content even if the eye no longer uses them.
fn references<'a>(node: &'a Value, used: &mut BTreeSet<&'a str>) {
    match node {
        Value::Object(obj) => {
            if let Some(reference) = node["reference"].as_str() {
                used.insert(reference);
            }
            for v in obj.values() {
                references(v, used);
            }
        }
        Value::Array(items) => {
            for v in items {
                references(v, used);
            }
        }
        _ => {}
    }
}

fn prune(entries: &[Value], remove: &mut [bool]) {
    let mut used = BTreeSet::new();
    for (e, drop) in entries.iter().zip(remove.iter()) {
        if !drop {
            references(&e["resource"], &mut used);
        }
    }
    for (e, drop) in entries.iter().zip(remove.iter_mut()) {
        let r = &e["resource"];
        if let Some(kind @ ("Practitioner" | "BodyStructure")) = r["resourceType"].as_str() {
            let by_url = e["fullUrl"].as_str().is_some_and(|url| used.contains(url));
            let by_id = r["id"]
                .as_str()
                .is_some_and(|id| used.contains(format!("{kind}/{id}").as_str()));
            *drop = !(by_url || by_id);
        }
    }
}

fn valid_date(s: &str) -> bool {
    if s.len() == 10 {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
    } else {
        s.as_bytes().get(10) == Some(&b'T') && DateTime::parse_from_rfc3339(s).is_ok()
    }
}

pub fn apply(bundle: &mut Value, op: &str, _params: &Value) -> Result<String, String> {
    let limit = match op {
        "drop-visit-and-rx-notes" => return drop_notes(bundle),
        "keep-last-3-visits" => 3,
        "keep-latest-visit-and-rx" => 1,
        _ => return Err(format!("Unknown eye exam operation: {op}")),
    };
    let entries = bundle["entry"]
        .as_array()
        .ok_or("Expected eye exam entries")?;
    // The closed profile uses local date or minute-precision timestamp with
    // seconds fixed to 00. Lexical order puts date-only before timed visits.
    let mut visits = BTreeSet::new();
    let mut prescriptions = BTreeMap::new();
    for (i, e) in entries.iter().enumerate() {
        let r = &e["resource"];
        if let Some(date) = visit(r) {
            if !valid_date(date) {
                return Err("Invalid visit effectiveDateTime".into());
            }
            visits.insert(date);
        } else if limit == 1 && r["resourceType"] == "VisionPrescription" {
            let date = r["dateWritten"]
                .as_str()
                .filter(|s| valid_date(s))
                .ok_or("Invalid prescription dateWritten")?;
            prescriptions.insert(i, date);
        }
    }
    let omitted = visits.len().saturating_sub(limit);
    let dropped_rx = prescriptions.len().saturating_sub(1);
    if omitted + dropped_rx == 0 {
        return Ok(String::new());
    }
    let mut remove = vec![false; entries.len()];
    if omitted > 0 {
        let cutoff = *visits.iter().nth(omitted).unwrap();
        for (i, e) in entries.iter().enumerate() {
            remove[i] = visit(&e["resource"]).is_some_and(|s| s < cutoff);
        }
    }
    if dropped_rx > 0 {
        let pairs = pair_pd(entries, &prescriptions);
        // On ties the last prescription in source order wins.
        let (&latest, _) = prescriptions.iter().max_by_key(|(_, date)| **date).unwrap();
        for &idx in prescriptions.keys() {
            if idx != latest {
                remove[idx] = true;
                if let Some(&pd) = pairs.get(&idx) {
                    remove[pd] = true;
                }
            }
        }
    }
    prune(entries, &mut remove);

    let mut mask = remove.into_iter();
    bundle["entry"]
        .as_array_mut()
        .unwrap()
        .retain(|_| !mask.next().unwrap());
    if limit == 3 {
        Ok(format!(
            "Retained last 3 visits (dropped {omitted} older visit(s))"
        ))
    } else {
        Ok(format!("Retained latest visit and prescription (dropped {omitted} older visit(s) and {dropped_rx} older prescription(s))"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn same_day_adjacent_pair_takes_precedence_over_fallback() {
        let rx =
            json!({"resource":{"resourceType":"VisionPrescription","dateWritten":"2026-02-10"}});
        let pd = json!({"resource":{"resourceType":"Observation","effectiveDateTime":"2026-02-10",
            "code":{"coding":[{"system":"http://loinc.org","code":"8639-7"}]}}});
        let mut bundle = json!({"entry":[pd,rx,rx,pd]});
        bundle["entry"][3]["fullUrl"] = json!("resource:3");
        apply(&mut bundle, "keep-latest-visit-and-rx", &Value::Null).unwrap();
        assert_eq!(bundle["entry"].as_array().unwrap().len(), 2);
        assert_eq!(bundle["entry"][1]["fullUrl"], "resource:3");
        assert!(apply(&mut bundle, "keep-latest-visit-and-rx", &Value::Null)
            .unwrap()
            .is_empty());
    }
}
