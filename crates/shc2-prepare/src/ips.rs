//! Issuer-selected IPS preparation. Clinical shape checks are caller policy.
mod compact;
mod fields;
pub use compact::compact;

use chrono::{Datelike, NaiveDate};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const LOINC: &str = "http://loinc.org";
const OBS_CATEGORY: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const PRIORITY: [&str; 7] = [
    "http://snomed.info/sct",
    LOINC,
    "http://www.whocc.no/atc",
    "http://www.nlm.nih.gov/research/umls/rxnorm",
    "http://hl7.org/fhir/sid/cvx",
    "http://unitsofmeasure.org",
    "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
];

fn items(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn has_code(concept: &Value, system: &str, code: &str) -> bool {
    items(&concept["coding"]).iter().any(|coding| {
        coding["code"] == code
            && coding["system"]
                .as_str()
                .is_none_or(|s| s.is_empty() || s == system)
    })
}

// Dates in both recipes are calendar dates as written, never instants converted
// across time zones. Partial vaccine dates and 12-month dates sort at their start.
fn day(value: &Value, full: bool) -> Option<NaiveDate> {
    let date = value.as_str()?;
    let year = date.get(..4)?.parse().ok()?;
    let month = date
        .get(4..)?
        .strip_prefix('-')
        .and_then(|s| s.get(..2))
        .and_then(|s| s.parse().ok());
    let day = month.and_then(|_| date.get(7..)?.strip_prefix('-')?.get(..2)?.parse().ok());
    if full && day.is_none() {
        return None;
    }
    NaiveDate::from_ymd_opt(year, month.unwrap_or(1), day.unwrap_or(1))
}

fn nonempty(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}

fn vaccine_key(concept: &Value) -> String {
    let codings = items(&concept["coding"]);
    let best = fields::canonical(codings, false);
    if let Some(coding) = best {
        if let Some(code) = nonempty(&coding["code"]) {
            return format!("{}|{code}", coding["system"].as_str().unwrap_or_default());
        }
        if let Some(display) = nonempty(&coding["display"]) {
            return format!("disp:{}", display.trim().to_lowercase());
        }
    }
    format!(
        "text:{}",
        concept["text"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_lowercase()
    )
}

// The demo recipes accept both exact fullUrls and Type/id. Prefer fullUrls.
struct Index<'a> {
    entries: &'a [Value],
    by_name: HashMap<String, usize>,
}

impl<'a> Index<'a> {
    fn new(entries: &'a [Value]) -> Self {
        let mut by_name = HashMap::new();
        for (i, entry) in entries.iter().enumerate() {
            if let Some(url) = entry["fullUrl"].as_str() {
                by_name.entry(url.to_owned()).or_insert(i);
            }
        }
        for (i, entry) in entries.iter().enumerate() {
            let r = &entry["resource"];
            if let (Some(kind), Some(id)) = (r["resourceType"].as_str(), r["id"].as_str()) {
                by_name.entry(format!("{kind}/{id}")).or_insert(i);
            }
        }
        Self { entries, by_name }
    }

    fn resolve(&self, reference: &Value) -> Option<usize> {
        self.by_name.get(reference["reference"].as_str()?).copied()
    }

    fn target(&self, reference: &Value) -> Option<&'a Value> {
        Some(&self.entries[self.resolve(reference)?]["resource"])
    }

    fn label(&self, reference: &Value) -> Option<&'a str> {
        let r = self.target(reference)?;
        let concept = match r["resourceType"].as_str()? {
            "AllergyIntolerance" | "Condition" | "Procedure" | "Observation" | "Flag" => &r["code"],
            "Immunization" => &r["vaccineCode"],
            "MedicationStatement" | "MedicationRequest" => {
                if let Some(cc) = r.get("medicationCodeableConcept") {
                    cc
                } else {
                    let med = self.target(&r["medicationReference"])?;
                    if med["resourceType"] != "Medication" {
                        return None;
                    }
                    &med["code"]
                }
            }
            "DeviceUseStatement" => {
                let device = self.target(&r["device"])?;
                if device["resourceType"] != "Device" {
                    return None;
                }
                &device["type"]
            }
            "Consent" => &r["category"][0],
            _ => return None,
        };
        nonempty(&concept["text"])
            .or_else(|| nonempty(&concept["coding"][0]["display"]))
            .or_else(|| nonempty(&concept["coding"][0]["code"]))
    }

    fn vaccine_drops(&self, refs: &[Value]) -> HashSet<usize> {
        // Later section position breaks a tie, including two undated doses.
        let mut best = HashMap::<String, (Option<NaiveDate>, usize)>::new();
        let mut remove = HashSet::new();
        for reference in refs {
            let Some(i) = self.resolve(reference) else {
                continue;
            };
            let r = &self.entries[i]["resource"];
            if r["resourceType"] != "Immunization" {
                continue;
            }
            let date = day(&r["occurrenceDateTime"], false);
            let winner = best
                .entry(vaccine_key(&r["vaccineCode"]))
                .or_insert((date, i));
            if date >= winner.0 {
                if winner.1 != i {
                    remove.insert(winner.1);
                }
                *winner = (date, i);
                remove.remove(&i);
            } else {
                remove.insert(i);
            }
        }
        remove
    }

    fn lab_drops(&self, refs: &[Value], latest: bool) -> HashSet<usize> {
        let labs = refs.iter().filter_map(|reference| {
            let i = self.resolve(reference)?;
            let r = &self.entries[i]["resource"];
            if r["resourceType"] != "Observation"
                || !items(&r["category"])
                    .iter()
                    .any(|c| has_code(c, OBS_CATEGORY, "laboratory"))
            {
                return None;
            }
            Some((i, day(&r["effectiveDateTime"], latest)?))
        });
        let Some(last) = labs.clone().map(|(_, date)| date).max() else {
            return HashSet::new();
        };
        let cutoff = if latest {
            last
        } else {
            // Date.UTC(year - 1, month, day) rolls Feb 29 into March 1.
            last.with_year(last.year() - 1)
                .unwrap_or_else(|| NaiveDate::from_ymd_opt(last.year() - 1, 3, 1).unwrap())
        };
        labs.filter_map(|(i, date)| (date < cutoff).then_some(i))
            .collect()
    }
}

fn derived_uuid(id: &Value) -> bool {
    if id["system"] != "urn:ietf:rfc:3986" {
        return false;
    }
    let Some(s) = id["value"].as_str() else {
        return false;
    };
    let s = s.to_ascii_lowercase();
    let Some(uuid) = s.strip_prefix("urn:uuid:") else {
        return false;
    };
    uuid.len() == 36
        && uuid.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            14 => b == b'5',
            19 => matches!(b, b'8' | b'9' | b'a' | b'b'),
            _ => b.is_ascii_hexdigit(),
        })
}

fn refresh_narratives(entries: &mut [Value]) {
    let Some(comp) = entries
        .iter()
        .position(|e| e["resource"]["resourceType"] == "Composition")
    else {
        return;
    };
    let index = Index::new(entries);
    let mut updates = Vec::new();
    for (i, sec) in items(&entries[comp]["resource"]["section"])
        .iter()
        .enumerate()
    {
        let refs = items(&sec["entry"]);
        if sec["text"]["status"] != "generated" || refs.is_empty() {
            continue;
        }
        let mut div = String::from("<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul>");
        for reference in refs {
            let label = index.label(reference).unwrap_or_default();
            div.push_str("<li>");
            div.push_str(
                &label
                    .replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;"),
            );
            div.push_str("</li>");
        }
        div.push_str("</ul></div>");
        updates.push((i, div));
    }
    for (i, div) in updates {
        entries[comp]["resource"]["section"][i]["text"] = json!({"status":"generated","div":div});
    }
}

fn inactive(resource: &Value, medications: bool) -> bool {
    if medications {
        return matches!(
            resource["resourceType"].as_str(),
            Some("MedicationStatement" | "MedicationRequest")
        ) && !matches!(
            resource["status"].as_str(),
            None | Some("active" | "intended" | "on-hold")
        );
    }
    let clinical = resource["clinicalStatus"]["coding"][0]["code"].as_str();
    let verification = resource["verificationStatus"]["coding"][0]["code"].as_str();
    resource["resourceType"] == "Condition"
        && (matches!(verification, Some("entered-in-error" | "refuted"))
            || !matches!(clinical, None | Some("active" | "recurrence" | "relapse")))
}

fn thin_section(entries: &mut Vec<Value>, code: &str, op: &str) -> Result<String, String> {
    let Some(comp) = entries
        .iter()
        .position(|e| e["resource"]["resourceType"] == "Composition")
    else {
        return Ok(String::new());
    };
    let sections = items(&entries[comp]["resource"]["section"]);
    let Some(sec) = sections
        .iter()
        .position(|s| has_code(&s["code"], LOINC, code))
    else {
        return Ok(String::new());
    };
    let refs = items(&sections[sec]["entry"]);
    let index = Index::new(entries);
    let medications = op == "keep-active-medications-only";
    let latest = op == "keep-latest-lab-day";
    let mut drop = match op {
        "keep-latest-per-vaccine" => index.vaccine_drops(refs),
        "keep-latest-lab-day" | "keep-recent-labs-12m" => index.lab_drops(refs, latest),
        _ => refs
            .iter()
            .filter_map(|r| index.resolve(r))
            .filter(|&i| inactive(&entries[i]["resource"], medications))
            .collect(),
    };
    let dropped = drop.len();
    if dropped == 0 {
        return Ok(String::new());
    }
    let kept: Vec<_> = refs
        .iter()
        .filter(|r| !index.resolve(r).is_some_and(|i| drop.contains(&i)))
        .cloned()
        .collect();
    let count = kept.len();
    if kept.is_empty() {
        return Err("Cannot empty a mandatory IPS section. Omitting entries cannot establish that none are known.".into());
    }
    if medications {
        // Retain shared Medication definitions that are still in use.
        let used: HashSet<_> = kept
            .iter()
            .filter_map(|r| index.target(r))
            .filter_map(|r| index.resolve(&r["medicationReference"]))
            .collect();
        for (i, e) in entries.iter().enumerate() {
            if e["resource"]["resourceType"] == "Medication" && !used.contains(&i) {
                drop.insert(i);
            }
        }
    }
    entries[comp]["resource"]["section"][sec]["entry"] = Value::Array(kept);
    let mut i = 0;
    entries.retain(|_| {
        let keep = !drop.contains(&i);
        i += 1;
        keep
    });
    Ok(match op {
        "keep-active-medications-only" => format!(
            "Dropped {dropped} non-active medication(s) ({count} active/intended/on-hold retained)"
        ),
        "keep-active-problems-only" => {
            format!("Dropped {dropped} non-active problem(s) ({count} active/unspecified retained)")
        }
        "keep-latest-per-vaccine" => {
            format!("Kept {count} latest vaccine dose(s), dropped {dropped} earlier repeat dose(s)")
        }
        _ => {
            let window = if latest {
                "the latest calendar day"
            } else {
                "12 months"
            };
            format!("Dropped {dropped} laboratory result(s) older than {window} ({count} recent/non-lab retained)")
        }
    })
}

pub fn apply(bundle: &mut Value, op: &str, _params: &Value) -> Result<String, String> {
    let entries = bundle
        .get_mut("entry")
        .and_then(Value::as_array_mut)
        .ok_or("Expected entries")?;
    let (receipt, subset) = match op {
        "keep-latest-per-vaccine" => (thin_section(entries, "11369-6", op)?, true),
        "keep-latest-lab-day" | "keep-recent-labs-12m" => {
            (thin_section(entries, "30954-2", op)?, true)
        }
        "keep-active-problems-only" => (thin_section(entries, "11450-4", op)?, true),
        "keep-active-medications-only" => (thin_section(entries, "10160-0", op)?, true),
        _ => fields::apply(entries, op)?,
    };
    if !receipt.is_empty() {
        refresh_narratives(entries);
        if derived_uuid(&bundle["identifier"]) {
            bundle.as_object_mut().unwrap().shift_remove("identifier");
        }
        if subset {
            crate::subsetted(bundle)?;
        }
    }
    Ok(receipt)
}

#[cfg(test)]
mod tests;
