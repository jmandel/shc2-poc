//! Explicit issuer operations for a cycle log. Both use the written local day.
use chrono::{Days, NaiveDate};
use serde_json::Value;

mod order;
pub use order::order;

// YYYY-MM and YYYY lack a day. Neither a UTC conversion nor an inferred
// first day of the month is appropriate for this policy.
fn written_day(date: &str) -> Option<&str> {
    let day = date.get(..10)?;
    if !matches!(date.as_bytes().get(10), None | Some(b'T')) {
        return None;
    }
    day.bytes()
        .enumerate()
        .all(|(i, c)| match i {
            4 | 7 => c == b'-',
            _ => c.is_ascii_digit(),
        })
        .then_some(day)
}

fn event_day(entry: &Value) -> Result<Option<NaiveDate>, String> {
    let r = &entry["resource"];
    if !matches!(
        r["resourceType"].as_str(),
        Some("Observation" | "MedicationStatement")
    ) {
        return Ok(None);
    }
    r["effectiveDateTime"]
        .as_str()
        .and_then(written_day)
        .map(|day| {
            NaiveDate::parse_from_str(day, "%Y-%m-%d")
                .map_err(|_| "Invalid calendar day in effectiveDateTime".to_string())
        })
        .transpose()
}

pub fn apply(bundle: &mut Value, op: &str, params: &Value) -> Result<String, String> {
    if op != "retain-last-days" {
        return Err("Unknown cycle operation".into());
    }
    let days = params["days"]
        .as_u64()
        .filter(|&d| d > 0)
        .ok_or("Expected positive day count")?;
    let entries = bundle["entry"]
        .as_array()
        .ok_or("Expected Bundle entries")?;
    let dates = entries
        .iter()
        .map(event_day)
        .collect::<Result<Vec<_>, _>>()?;
    let Some(start) = dates
        .iter()
        .flatten()
        .max()
        .and_then(|latest| latest.checked_sub_days(Days::new(days - 1)))
    else {
        return Ok(String::new());
    };
    let count = dates.iter().flatten().filter(|&&d| d < start).count();
    if count == 0 {
        return Ok(String::new());
    }
    crate::subsetted(bundle)?;
    // Retain the original fullUrl/id pairs, including any gaps.
    let mut dates = dates.into_iter();
    bundle["entry"]
        .as_array_mut()
        .unwrap()
        .retain(|_| dates.next().flatten().is_none_or(|d| d >= start));
    Ok(format!(
        "Omitted {count} dated observations or medication statements before {start}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn window_preserves_written_days_gaps_and_partial_precision() {
        let mut bundle = json!({"resourceType":"Bundle","type":"collection","entry":[
            {"fullUrl":"resource:0","resource":{"resourceType":"Observation","id":"0","effectiveDateTime":"2024-02-28T23:30:00-08:00"}},
            {"fullUrl":"resource:1","resource":{"resourceType":"Observation","id":"1","effectiveDateTime":"2024-02-29"}},
            {"fullUrl":"resource:2","resource":{"resourceType":"MedicationStatement","id":"2","effectiveDateTime":"2024-03-01T00:00:00+12:00"}},
            {"resource":{"resourceType":"Observation","effectiveDateTime":"2023-12"}},
            {"resource":{"resourceType":"Patient"}}
        ]});
        let p = json!({"days":2});
        let original = bundle.clone();
        assert!(apply(&mut bundle, "retain-last-days", &json!({"days":0})).is_err());
        assert_eq!(bundle, original);
        assert_eq!(
            apply(&mut bundle, "retain-last-days", &p).unwrap(),
            "Omitted 1 dated observations or medication statements before 2024-02-29"
        );
        assert_eq!(
            bundle["entry"].as_array().unwrap(),
            &original["entry"].as_array().unwrap()[1..]
        );
        assert_eq!(bundle["meta"]["tag"][0]["code"], "SUBSETTED");
        assert!(apply(&mut bundle, "retain-last-days", &p)
            .unwrap()
            .is_empty());
    }
}
