use serde_json::Value;
use std::collections::BTreeSet;

fn visit(e: &Value) -> Option<&str> {
    let r = &e["resource"];
    if r["resourceType"] != "Observation"
        || !r["code"]["coding"].as_array()?.iter().any(|c| {
            c["system"] == "http://loinc.org"
                && matches!(
                    c["code"].as_str(),
                    Some("8302-2" | "29463-7" | "9843-4" | "85151-9")
                )
        })
    {
        return None;
    }
    r["effectiveDateTime"].as_str()
}

pub fn apply(bundle: &mut Value, op: &str, _: &Value) -> Result<String, String> {
    let entries = bundle["entry"].as_array_mut().ok_or("Expected entries")?;
    if op == "drop-visit-notes" {
        let mut count = 0;
        for e in entries {
            let r = &mut e["resource"];
            if r["resourceType"] == "Observation"
                && r.as_object_mut()
                    .and_then(|m| m.shift_remove("note"))
                    .is_some()
            {
                count += 1;
            }
        }
        return Ok(if count > 0 {
            format!("Dropped {count} observation note(s)")
        } else {
            String::new()
        });
    }
    let dates = entries
        .iter()
        .filter_map(visit)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    if dates.len() <= 12 {
        return Ok(String::new());
    }
    let year = |day: &str| day.chars().take(4).collect::<String>();
    let (earlier, recent) = dates.split_at(dates.len() - 6);
    let mut keep = BTreeSet::from([dates[0]]);
    keep.extend(recent.iter().copied());
    let mut years = keep.iter().map(|d| year(d)).collect::<BTreeSet<_>>();
    for &day in earlier {
        if years.insert(year(day)) {
            keep.insert(day);
        }
    }
    let mut omitted = BTreeSet::new();
    let mut remove = Vec::new();
    for e in entries.iter() {
        let drop = visit(e).is_some_and(|d| !keep.contains(d));
        remove.push(drop);
        if drop {
            if let Some(u) = e["fullUrl"].as_str() {
                omitted.insert(u.to_owned());
            }
            if let Some(id) = e["resource"]["id"].as_str() {
                omitted.insert(format!("Observation/{id}"));
            }
        }
    }
    let retained = keep.len();
    if retained == dates.len() {
        return Ok(String::new());
    }
    let mut derived = 0;
    for (flag, e) in remove.iter_mut().zip(entries.iter()) {
        let r = &e["resource"];
        if !*flag
            && r["resourceType"] == "Observation"
            && r["derivedFrom"].as_array().is_some_and(|refs| {
                refs.iter()
                    .any(|x| x["reference"].as_str().is_some_and(|s| omitted.contains(s)))
            })
        {
            derived += 1;
            *flag = true;
        }
    }
    let mut flags = remove.into_iter();
    entries.retain(|_| !flags.next().unwrap());
    Ok(format!("Retained {retained} visit(s), omitted {derived} derived BMI Observation(s) computed from them"))
}
