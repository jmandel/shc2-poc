use super::*;

fn section(code: &str, records: Vec<Value>) -> Value {
    let mut entries = vec![json!({"fullUrl":"resource:0","resource":{
        "resourceType":"Composition", "id":"0",
        "section":[{"code":{"coding":[{"code":code}]},"entry":[],
            "text":{"status":"generated","div":"original"}}]
    }})];
    for mut record in records {
        let url = format!("resource:{}", entries.len());
        record["id"] = Value::String(entries.len().to_string());
        entries[0]["resource"]["section"][0]["entry"]
            .as_array_mut()
            .unwrap()
            .push(json!({"reference":url}));
        entries.push(json!({"fullUrl":url,"resource":record}));
    }
    json!({"resourceType":"Bundle","entry":entries})
}

#[test]
fn filtering_does_not_assert_absence() {
    let problem =
        json!({"resourceType":"Condition","clinicalStatus":{"coding":[{"code":"resolved"}]}});
    let medication = json!({"resourceType":"MedicationStatement","status":"completed"});
    for (op, code, record) in [
        ("keep-active-problems-only", "11450-4", problem),
        ("keep-active-medications-only", "10160-0", medication),
    ] {
        let original = section(code, vec![record]);
        let mut b = original.clone();
        assert!(apply(&mut b, op, &Value::Null)
            .unwrap_err()
            .contains("mandatory"));
        assert_eq!(b, original);
    }
}

#[test]
fn calendar_day_preserves_partial_dates_and_sparse_ids() {
    let records = [
        "2024",
        "2024-02-28",
        "2024-02-29T23:59:00-08:00",
        "2024-02-29T00:10:00+01:00",
    ]
    .into_iter()
    .map(|d| {
        json!({"resourceType":"Observation", "effectiveDateTime":d,
            "category":[{"coding":[{"code":"laboratory"}]}],"code":{"text":"A & B"}})
    })
    .collect();
    let mut b = section("30954-2", records);
    b["meta"] = json!({"tag":[{"code":"source"}]});
    let op = "keep-latest-lab-day";
    assert_eq!(apply(&mut b, op, &Value::Null).unwrap(), "Dropped 1 laboratory result(s) older than the latest calendar day (3 recent/non-lab retained)");
    assert_eq!(b["entry"][2]["resource"]["id"], "3");
    assert_eq!(b["meta"]["tag"][0]["code"], "source");
    assert_eq!(b["meta"]["tag"][1]["code"], "SUBSETTED");
    let sec = &b["entry"][0]["resource"]["section"][0];
    assert_eq!(sec["entry"][1]["reference"], "resource:3");
    assert_eq!(
        sec["text"]["div"]
            .as_str()
            .unwrap()
            .matches("A &amp; B")
            .count(),
        3
    );
    assert!(apply(&mut b, op, &Value::Null).unwrap().is_empty());
}

#[test]
fn latest_dose_uses_priority_and_section_order() {
    let records = ["a", "b"].into_iter().map(|code| json!({"resourceType":"Immunization",
        "occurrenceDateTime":"2024-03-04",
        "vaccineCode":{"coding":[{"system":"local","code":code},{"system":"http://hl7.org/fhir/sid/cvx","code":"5"}]}})).collect();
    let mut b = section("11369-6", records);
    apply(&mut b, "keep-latest-per-vaccine", &Value::Null).unwrap();
    assert_eq!(b["entry"][1]["fullUrl"], "resource:2");
    assert_eq!(items(&b["entry"]).len(), 2);
}

#[test]
fn embedded_links_require_explicit_review() {
    let mut b = json!({"resourceType":"Bundle","entry":[
        {"fullUrl":"https://s/fhir/Composition/1","resource":{"resourceType":"Composition",
            "subject":{"reference":"Patient/2"},"section":[{"text":{"status":"generated","div":"<a HREF = 'x'>"}}]}},
        {"fullUrl":"https://s/fhir/Patient/2","resource":{"resourceType":"Patient"}}
    ]});
    let params = json!({"step":"both","clearProfiles":false});
    assert!(compact(&mut b, &params)
        .unwrap_err()
        .contains("embedded links"));
}
