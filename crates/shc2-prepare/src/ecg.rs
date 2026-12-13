//! Preparation of single-channel FHIR ECG observations, including synchronized limb leads.
use serde_json::{json, Value};
use std::fmt::Write;

const MDC: &str = "urn:iso:std:iso:11073:10101";
const DERIVED: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

fn lead_code(obs: &Value) -> Option<&str> {
    if obs["resourceType"] != "Observation" || !obs["valueSampledData"].is_object() {
        return None;
    }
    obs["code"]["coding"].as_array()?.iter().find_map(|coding| {
        let code = coding["code"].as_str()?;
        (coding["system"] == MDC
            && matches!(
                code,
                "131329"
                    | "131330"
                    | "131331"
                    | "131332"
                    | "131333"
                    | "131334"
                    | "131335"
                    | "131336"
                    | "131389"
                    | "131390"
                    | "131391"
                    | "131392"
            ))
        .then_some(code)
    })
}

fn derived(obs: &Value) -> bool {
    obs.get("derivedFrom").is_some()
        || obs["meta"]["tag"].as_array().is_some_and(|tags| {
            tags.iter()
                .any(|tag| tag["system"] == DERIVED && tag["code"] == "codec-derived")
        })
}

// Exact conversion from milliseconds/millivolts to microseconds/microvolts.
// Do not round a fractional ADC scale or a non-representable sample interval.
fn micros(value: &Value) -> Option<i32> {
    let n = value.as_number()?.to_string();
    let (whole, fraction) = n.split_once('.').unwrap_or((&n, ""));
    let fraction = fraction.trim_end_matches('0');
    if fraction.len() > 3 || whole.starts_with('-') {
        return None;
    }
    let milli: i32 = whole.parse().ok()?;
    milli
        .checked_mul(1000)?
        .checked_add(format!("{fraction:0<3}").parse().ok()?)
}

fn period_us(hz: i32) -> i32 {
    (1_000_000 + hz / 2) / hz
}

fn rate(period: i32) -> Option<i32> {
    if !(1000..=20000).contains(&period) {
        return None;
    }
    let approx = period_us(period);
    (approx - 1..=approx + 1).find(|&hz| (50..=1000).contains(&hz) && period_us(hz) == period)
}

// Math.round breaks exact ties towards positive infinity, including negative samples.
fn rounded(n: i32, d: i32) -> i32 {
    (n + d / 2).div_euclid(d).clamp(-32768, 32767)
}

fn decimate(data: &[i32]) -> Vec<i32> {
    // [1 2 1]/4 zero-phase filter with replicated endpoints, then keep even indices.
    (0..data.len())
        .step_by(2)
        .map(|i| {
            let sum = data[i.saturating_sub(1)] + 2 * data[i] + data[(i + 1).min(data.len() - 1)];
            rounded(sum, 4)
        })
        .collect()
}

fn sample_text(samples: impl Iterator<Item = i32>) -> String {
    let mut text = String::new();
    for sample in samples {
        if !text.is_empty() {
            text.push(' ');
        }
        write!(text, "{sample}").unwrap();
    }
    text
}

fn derived_text(code: &str, lead_i: &[i32], lead_ii: &[i32]) -> Result<String, String> {
    // Einthoven and Goldberger use truncation toward zero, not ADC rounding.
    let compute: fn(i32, i32) -> i32 = match code {
        "131389" => |a, b| b - a,
        "131390" => |a, b| -(a + b) / 2,
        "131391" => |a, b| (2 * a - b) / 2,
        "131392" => |a, b| (2 * b - a) / 2,
        _ => return Err("Unsupported derived ECG lead".into()),
    };
    Ok(sample_text(
        lead_i.iter().zip(lead_ii).map(|(&a, &b)| compute(a, b)),
    ))
}

pub fn apply(bundle: &mut Value, op: &str, _params: &Value) -> Result<String, String> {
    let entries = bundle
        .get("entry")
        .and_then(Value::as_array)
        .ok_or("Expected ECG Bundle entries")?;
    let quantize = match op {
        "drop-strip-notes" => {
            let notes: Vec<_> = entries
                .iter()
                .enumerate()
                .filter_map(|(idx, entry)| {
                    let obs = &entry["resource"];
                    (lead_code(obs).is_some() && obs.get("note").is_some()).then_some(idx)
                })
                .collect();
            if notes.is_empty() {
                return Ok(String::new());
            }

            for idx in &notes {
                bundle["entry"][*idx]["resource"]
                    .as_object_mut()
                    .unwrap()
                    .remove("note");
            }
            return Ok(if notes.len() == 1 {
                "Dropped 1 strip note".into()
            } else {
                format!("Dropped {} strip notes", notes.len())
            });
        }
        "quantize-10uv" => true,
        "downsample-to-250hz" | "downsample-half-rate" => false,
        _ => return Err(format!("Unknown ECG preparation operation: {op}")),
    };
    let mut direct = Vec::new();
    let mut derived_indices = Vec::new();
    for (idx, entry) in entries.iter().enumerate() {
        let obs = &entry["resource"];
        if lead_code(obs).is_some() {
            if derived(obs) {
                derived_indices.push(idx);
            } else {
                direct.push(idx);
            }
        }
    }
    let Some(&first) = direct.first() else {
        return Ok(String::new());
    };
    let source = &entries[first]["resource"];
    let sd = &source["valueSampledData"];
    let uv = micros(&sd["factor"])
        .filter(|v| (1..=1000).contains(v))
        .ok_or("Invalid ECG amplitude scale")?;
    let Some(hz) = micros(&sd["period"]).and_then(rate) else {
        return Ok(String::new());
    };
    let limit = if op == "downsample-half-rate" {
        249
    } else {
        250
    };
    if (quantize && uv >= 10) || (!quantize && (hz <= limit || hz % 2 != 0)) {
        return Ok(String::new());
    }

    // Validate the complete strip before touching any sample. Aggregating separate
    // strips or using the first two arbitrary leads as I and II would corrupt data.
    let mut signals = Vec::new();
    let mut count = 0;
    for &idx in direct.iter().chain(&derived_indices) {
        let obs = &entries[idx]["resource"];
        let data = &obs["valueSampledData"];
        if !obs["subject"]["reference"].is_string()
            || !obs["effectiveDateTime"].is_string()
            || obs["subject"]["reference"] != source["subject"]["reference"]
            || obs["effectiveDateTime"] != source["effectiveDateTime"]
            || micros(&data["factor"]) != Some(uv)
            || micros(&data["period"]) != micros(&sd["period"])
            || data["dimensions"].as_i64() != Some(1)
            || data["origin"]["system"] != "http://unitsofmeasure.org"
            || data["origin"]["code"] != "mV"
            || data["origin"]["value"].as_f64() != Some(0.0)
        {
            return Err("ECG preparation requires synchronized single-channel leads in mV".into());
        }
        let is_derived = derived(obs);
        let waveform = data["data"].as_str().ok_or("ECG waveform is missing")?;
        let mut samples = Vec::new();
        for token in waveform.split_ascii_whitespace() {
            let value = token
                .parse::<i32>()
                .map_err(|_| "ECG samples must be integers")?;
            if !is_derived && i16::try_from(value).is_err() {
                return Err("Direct ECG samples must fit signed 16 bits".into());
            }
            samples.push(value);
        }
        if samples.is_empty() || (count != 0 && count != samples.len()) {
            return Err("ECG leads require equal, nonempty sample counts".into());
        }
        count = samples.len();
        if !is_derived {
            signals.push(samples);
        }
    }

    let mut new_rate = hz;
    let mut new_count = count;
    if quantize {
        for sample in signals.iter_mut().flatten() {
            *sample = rounded(*sample * uv, 10);
        }
    } else {
        while new_rate > limit && new_count >= 2 && new_rate % 2 == 0 && new_rate / 2 >= 50 {
            for samples in &mut signals {
                *samples = decimate(samples);
            }
            new_count = new_count.div_ceil(2);
            new_rate /= 2;
        }
        if new_rate == hz {
            return Ok(String::new());
        }
    }

    let mut updates = Vec::new();
    if !derived_indices.is_empty() {
        let locate = |code: &str| -> Result<usize, String> {
            let mut matches = direct
                .iter()
                .enumerate()
                .filter(|&(_, &idx)| lead_code(&entries[idx]["resource"]) == Some(code));
            match (matches.next(), matches.next()) {
                (Some((pos, _)), None) => Ok(pos),
                _ => Err("Derived ECG leads require distinct, unambiguous leads I and II".into()),
            }
        };
        let i = locate("131329")?;
        let ii = locate("131330")?;
        for idx in derived_indices {
            let obs = &entries[idx]["resource"];
            if let Some(refs) = obs["derivedFrom"].as_array() {
                if refs.len() != 2
                    || ![i, ii].iter().all(|&p| {
                        refs.iter()
                            .any(|r| r["reference"] == entries[direct[p]]["fullUrl"])
                    })
                {
                    return Err("Derived ECG lead must reference leads I and II".into());
                }
            }
            updates.push((
                idx,
                derived_text(lead_code(obs).unwrap(), &signals[i], &signals[ii])?,
            ));
        }
    }
    updates.extend(
        direct
            .iter()
            .copied()
            .zip(signals.into_iter().map(|v| sample_text(v.into_iter()))),
    );
    let period = period_us(new_rate);

    for (idx, text) in updates {
        let data = &mut bundle["entry"][idx]["resource"]["valueSampledData"];
        data["data"] = Value::String(text);
        if quantize {
            data["factor"] = json!(0.01);
        } else if period % 1000 == 0 {
            data["period"] = json!(period / 1000);
        } else {
            data["period"] = json!(f64::from(period) / 1000.0);
        }
    }
    let n = direct.len();
    if quantize {
        Ok(format!(
            "Rescaled {} samples across {n} lead(s) from {uv} µV/unit to 10 µV/unit",
            n * count
        ))
    } else {
        Ok(format!(
            "Anti-aliased 2x downsample ({}x total) across {n} lead(s) from {hz} Hz to {new_rate} Hz ({count} -> {new_count} samples/lead)",
            hz / new_rate
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limb_math_uses_codes_even_if_entries_are_reordered() {
        let card: Value = serde_json::from_str(include_str!(
            "../../../codecs/ecg-strip/examples/wearable-6lead-limb.json"
        ))
        .unwrap();
        let mut bundle = card["bundle"].clone();
        let entries = bundle["entry"].as_array_mut().unwrap();
        entries.reverse();
        for entry in entries {
            if lead_code(&entry["resource"]).is_some() {
                entry["resource"]["valueSampledData"]["factor"] =
                    serde_json::from_str("0.00500").unwrap();
            }
        }
        for op in ["quantize-10uv", "downsample-half-rate"] {
            assert!(!apply(&mut bundle, op, &Value::Null).unwrap().is_empty());
            assert!(apply(&mut bundle, op, &Value::Null).unwrap().is_empty());
            let samples = |code| -> Vec<i32> {
                let lead = bundle["entry"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|e| lead_code(&e["resource"]) == Some(code))
                    .unwrap();
                lead["resource"]["valueSampledData"]["data"]
                    .as_str()
                    .unwrap()
                    .split(' ')
                    .map(|v| v.parse().unwrap())
                    .collect()
            };
            let (i, ii, iii) = (samples("131329"), samples("131330"), samples("131389"));
            assert_eq!(
                iii,
                ii.iter().zip(i).map(|(b, a)| b - a).collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn exact_rates_and_rounding() {
        assert_eq!(micros(&serde_json::from_str("0.00500").unwrap()), Some(5));
        assert_eq!(micros(&json!(0.0051)), None);
        for hz in 50..=1000 {
            assert_eq!(rate(period_us(hz)), Some(hz));
        }
        assert_eq!(decimate(&[100, -100, 100, -100, 100]), vec![50, 0, 50]);
        assert_eq!(rounded(-5, 10), 0);
        assert_eq!(rounded(-15, 10), -1);
        assert_eq!(derived_text("131390", &[2, -2], &[1, -1]).unwrap(), "-1 1");
    }
}
