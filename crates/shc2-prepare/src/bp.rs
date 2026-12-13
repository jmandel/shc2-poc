//! Issuer-selected omissions for a home blood pressure log. Supplied averages
//! retain their original period and count. Never recompute them from a subset.
use chrono::{DateTime, FixedOffset, Timelike};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const LOINC: &str = "http://loinc.org";
const BP: &str = "https://lab.smarthealth.cards/CodeSystem/bp-smbp";
const PROVENANCE: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

fn coded(concept: &Value, system: &str, code: &str) -> bool {
    concept["coding"].as_array().is_some_and(|items| {
        items.iter().any(|c| {
            c["code"] == code
                && c["system"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s == system)
        })
    })
}

fn observation(r: &Value, system: &str, code: &str) -> bool {
    r["resourceType"] == "Observation" && coded(&r["code"], system, code)
}

fn category(r: &Value) -> bool {
    observation(r, BP, "acc-aha-2017-bp-category")
}

fn summary(r: &Value) -> bool {
    category(r)
        || observation(r, LOINC, "96607-7")
        || (r["resourceType"] == "Observation"
            && r["meta"]["tag"].as_array().is_some_and(|tags| {
                tags.iter()
                    .any(|t| t["system"] == PROVENANCE && t["code"] == "codec-derived")
            }))
}

fn time(r: &Value) -> Result<DateTime<FixedOffset>, String> {
    DateTime::parse_from_rfc3339(r["effectiveDateTime"].as_str().unwrap_or_default())
        .map_err(|_| "Expected a reading timestamp with UTC offset".to_owned())
}

// Absent posture counts as sitting. Preserve non-sitting and irregular-pulse
// readings independently, even when they have the largest systolic value.
fn sitting_pressures(r: &Value) -> Result<Option<(f64, f64)>, String> {
    let components = r["component"].as_array().ok_or("Expected BP components")?;
    for c in components {
        if coded(&c["code"], BP, "irregular-pulse") && c["valueBoolean"] == true {
            return Ok(None);
        }
        if let Some(value) = c
            .get("valueCodeableConcept")
            .filter(|_| coded(&c["code"], LOINC, "8361-8"))
        {
            if value["text"].as_str().is_some_and(|s| !s.is_empty())
                || !value["coding"].as_array().is_some_and(|a| a.len() == 1)
                || !coded(value, "http://snomed.info/sct", "33586001")
            {
                return Ok(None);
            }
        }
    }
    let pressure = |code: &str| {
        components
            .iter()
            .find(|c| c.get("valueQuantity").is_some() && coded(&c["code"], LOINC, code))
            .and_then(|c| c["valueQuantity"]["value"].as_f64())
            .filter(|v| v.is_finite())
            .ok_or_else(|| format!("Expected BP quantity for {code}"))
    };
    Ok(Some((pressure("8480-6")?, pressure("8462-4")?)))
}

fn targets(entries: &[Value]) -> BTreeSet<String> {
    let mut targets = BTreeSet::new();
    for entry in entries {
        if let Some(url) = entry["fullUrl"].as_str() {
            targets.insert(url.to_owned());
        }
        let r = &entry["resource"];
        if let (Some(kind), Some(id)) = (r["resourceType"].as_str(), r["id"].as_str()) {
            targets.insert(format!("{kind}/{id}"));
        }
    }
    targets
}

fn repair_summaries(entries: &mut Vec<Value>) -> String {
    let mut removed = Vec::new();
    let mut refs = 0;
    // A category has a required source. Its removal may invalidate a second
    // category, so rebuild the reference set whenever a row was removed.
    loop {
        let live = targets(entries);
        let count = entries.len();
        entries.retain_mut(|entry| {
            let r = &mut entry["resource"];
            if r["resourceType"] != "Observation" {
                return true;
            }
            let required = category(r);
            let Some(sources) = r.get_mut("derivedFrom").and_then(Value::as_array_mut) else {
                return true;
            };
            let n = sources.len();
            sources.retain(|s| {
                s["reference"]
                    .as_str()
                    .is_some_and(|url| live.contains(url))
            });
            if n == sources.len() {
                return true;
            }
            if required && sources.is_empty() {
                removed.push(
                    entry["resource"]["id"]
                        .as_str()
                        .or_else(|| entry["fullUrl"].as_str())
                        .unwrap_or_default()
                        .to_owned(),
                );
                return false;
            }
            refs += n - sources.len();
            if sources.is_empty() {
                r.as_object_mut().unwrap().shift_remove("derivedFrom");
            }
            true
        });
        if count == entries.len() {
            break;
        }
    }
    let kept = entries
        .iter()
        .filter(|entry| summary(&entry["resource"]))
        .count();
    let mut note = String::new();
    if kept > 0 {
        note.push_str(&format!("; kept {kept} supplied average/category Observation(s) unchanged; they still describe the full logged period"));
    }
    if refs > 0 {
        note.push_str(&format!(
            "; removed {refs} derivedFrom reference(s) to dropped readings"
        ));
    }
    if !removed.is_empty() {
        note.push_str(&format!(
            "; removed category Observation(s) {} whose required derivedFrom target was dropped",
            removed.join(", ")
        ));
    }
    note
}

pub fn apply(bundle: &mut Value, op: &str, _params: &Value) -> Result<String, String> {
    let entries = bundle
        .get_mut("entry")
        .and_then(Value::as_array_mut)
        .ok_or("Expected Bundle entries")?;
    let days = match op {
        "drop-reading-notes" => {
            let mut count = 0;
            for entry in entries {
                if observation(&entry["resource"], LOINC, "85354-9")
                    && entry["resource"]
                        .as_object_mut()
                        .unwrap()
                        .shift_remove("note")
                        .is_some()
                {
                    count += 1;
                }
            }
            return Ok(if count == 0 {
                String::new()
            } else {
                format!("Removed the note from {count} reading(s)")
            });
        }
        "keep-last-14d" => Some(14),
        "keep-last-30d" => Some(30),
        "keep-one-am-pm-per-day" => None,
        _ => return Err("Unknown BP operation".into()),
    };

    let mut readings = Vec::new();
    for (i, entry) in entries.iter().enumerate() {
        let r = &entry["resource"];
        if observation(r, LOINC, "85354-9") {
            readings.push((i, time(r)?));
        }
    }
    let total = readings.len();
    if total < 2 {
        return Ok(String::new());
    }
    let mut keep = vec![true; entries.len()];
    if let Some(days) = days {
        // Rolling windows use elapsed time, unlike the written AM/PM blocks.
        let latest = readings
            .iter()
            .map(|(_, t)| t.timestamp_millis())
            .max()
            .unwrap();
        let start = latest - days * 86_400_000i64;
        for &(i, t) in &readings {
            keep[i] = t.timestamp_millis() >= start;
        }
    } else {
        let mut winners = BTreeMap::new();
        for &(i, t) in &readings {
            let Some(pressures) = sitting_pressures(&entries[i]["resource"])? else {
                continue;
            };
            let key = (t.date_naive(), t.hour() < 12);
            // Higher systolic wins, then higher diastolic, then later source row.
            let winner = winners.entry(key).or_insert((pressures, i));
            if pressures >= winner.0 {
                *winner = (pressures, i);
            }
            keep[i] = false;
        }
        for (_, i) in winners.into_values() {
            keep[i] = true;
        }
    }
    let minutes: BTreeSet<_> = readings
        .iter()
        .filter(|(i, _)| keep[*i])
        .map(|(_, t)| t.timestamp().div_euclid(60))
        .collect();
    let kept = readings.iter().filter(|(i, _)| keep[*i]).count();
    let dropped = total - kept;
    if dropped == 0 {
        return Ok(String::new());
    }
    for (i, entry) in entries.iter().enumerate() {
        let r = &entry["resource"];
        if summary(r) {
            keep[i] = true;
        } else if observation(r, LOINC, "8867-4") && !observation(r, LOINC, "85354-9") {
            keep[i] = minutes.contains(&time(r)?.timestamp().div_euclid(60));
        }
    }
    let mut selected = keep.into_iter();
    entries.retain(|_| selected.next().unwrap());
    let mut receipt = if let Some(days) = days {
        format!("Kept readings from the last {days} days ({kept} of {total}; dropped {dropped})")
    } else {
        format!("Dropped {dropped} sitting reading(s), keeping the highest-systolic sitting reading per AM/PM block ({kept} readings kept; irregular-pulse and non-sitting readings kept)")
    };
    receipt.push_str(&repair_summaries(entries));
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn reading(id: &str, date: &str, sys: i32, dia: i32) -> Value {
        json!({"fullUrl": format!("resource:{id}"),"resource":{
            "resourceType":"Observation","id":id,"effectiveDateTime":date,
            "code":{"coding":[{"code":"85354-9"}]},
            "component":[
                {"code":{"coding":[{"code":"8480-6"}]},"valueQuantity":{"value":sys}},
                {"code":{"coding":[{"code":"8462-4"}]},"valueQuantity":{"value":dia}}
            ]
        }})
    }

    #[test]
    fn block_keeps_last_highest_pair_and_independent_readings() {
        let morning = "2025-01-01T08:00:00-07:00";
        let mut pulse = reading("4", morning, 145, 81);
        pulse["resource"]["component"]
            .as_array_mut()
            .unwrap()
            .push(json!({"code":{"coding":[{"code":"irregular-pulse"}]},"valueBoolean":true}));
        let mut standing = reading("5", morning, 140, 81);
        standing["resource"]["component"].as_array_mut().unwrap().push(
            json!({"code":{"coding":[{"code":"8361-8"}]},"valueCodeableConcept":{"text":"standing"}}));
        let mut b = json!({"entry":[
            reading("0",morning,117,91),
            reading("1",morning,118,77),
            reading("2",morning,118,80),
            reading("3",morning,118,80),
            pulse, standing,
            reading("6","2025-01-01T12:00:00-07:00",110,70)
        ]});
        let op = "keep-one-am-pm-per-day";
        let receipt = apply(&mut b, op, &Value::Null).unwrap();
        assert!(receipt.starts_with("Dropped 3 sitting"));
        let ids: Vec<_> = b["entry"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["resource"]["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["3", "4", "5", "6"]);
        assert!(apply(&mut b, op, &Value::Null).unwrap().is_empty());
    }

    #[test]
    fn inclusive_window_matches_hr_by_utc_minute_and_repairs_summary_links() {
        let cat = |id: &str, target: &str| {
            json!({"fullUrl":format!("resource:{id}"),"resource":{
                "resourceType":"Observation","id":id,"code":{"coding":[{"system":BP,"code":"acc-aha-2017-bp-category"}]},
                "derivedFrom":[{"reference":target}]
            }})
        };
        let mut b = json!({"entry":[
            reading("0","2025-01-01T03:59:59-04:00",120,80),
            reading("1","2025-01-01T04:00:00-04:00",121,81),
            reading("2","2025-01-15T08:00:00Z",122,82),
            {"resource":{"resourceType":"Observation","code":{"coding":[{"code":"8867-4"}]},"effectiveDateTime":"2025-01-01T08:00:55Z"}},
            {"resource":{"resourceType":"Observation","code":{"coding":[{"code":"8867-4"}]},"effectiveDateTime":"2025-01-01T07:59:55Z"}},
            {"resource":{"resourceType":"Observation","code":{"coding":[{"code":"96607-7"}]},
                "derivedFrom":[{"reference":"resource:0"},{"reference":"Observation/1"}]}},
            cat("3","resource:0"), cat("4","Observation/3")
        ]});
        let receipt = apply(&mut b, "keep-last-14d", &Value::Null).unwrap();
        assert!(receipt.contains("removed category Observation(s) 3, 4"));
        assert!(receipt.contains("removed 1 derivedFrom"));
        assert_eq!(b["entry"].as_array().unwrap().len(), 4);
        assert_eq!(
            b["entry"][2]["resource"]["effectiveDateTime"],
            "2025-01-01T08:00:55Z"
        );
        assert_eq!(
            b["entry"][3]["resource"]["derivedFrom"],
            json!([{"reference":"Observation/1"}])
        );
    }

    #[test]
    fn note_removal_preserves_summary_notes() {
        let mut b = json!({"entry":[
            reading("0","2025-01-01T08:00:00Z",120,80),
            {"resource":{"resourceType":"Observation","code":{"coding":[{"code":"96607-7"}]},"note":[{"text":"keep"}]}}
        ]});
        b["entry"][0]["resource"]["note"] = json!([{"text":"omit"}]);
        assert_eq!(
            apply(&mut b, "drop-reading-notes", &Value::Null).unwrap(),
            "Removed the note from 1 reading(s)"
        );
        assert_eq!(b["entry"][1]["resource"]["note"][0]["text"], "keep");
        assert!(apply(&mut b, "drop-reading-notes", &Value::Null)
            .unwrap()
            .is_empty());
    }
}
