//! Pack builder checks: every key, path and name a Pack piece declares must be able to take
//! effect. A prior key that no context can ever hash to, a view path that is ill-formed, a table or
//! role that does not exist, or a positional reference is a build error, so a dead key cannot creep
//! back into the pieces (SPEC §3.4 "Context keys", §3.6, §3.7.1).

use crate::merkle::{ResolvedManifest, SeriesRef};
use crate::path::Path;
use crate::schema::CompiledSchema;
use crate::view::{ResourceRule, Selector, ViewProfile};
use serde_json::Value;

/// The schema element `e` of type `t` (by element name; for a choice element, the stem).
fn elem<'s>(schema: &'s CompiledSchema, t: &str, e: &str) -> Option<&'s crate::schema::FhirElemDef> {
    let ti = *schema.type_by_name.get(t)?;
    schema.obj.types[ti].elements.iter().find(|x| x.name == e)
}

/// Splits an element path `{T}.{e}` at its last `.` (type names such as `Bundle.entry` contain dots).
fn split_path(p: &str) -> Option<(&str, &str)> { p.rsplit_once('.') }

fn check_path(errs: &mut Vec<String>, what: &str, p: &str) {
    if Path::parse(p).is_none() { errs.push(format!("{what}: ill-formed path {p:?} (SPEC §3.7.1)")); }
}

/// A `{system}|{code}` key that names a concept of the resolved vocabulary.
fn known_code_key(r: &ResolvedManifest, k: &str) -> bool {
    k.split_once('|').is_some_and(|(s, c)| r.vocab.knows(s, c))
}

/// Walks a default spec / template value: checks operator arguments and rejects positional
/// references (`resource:{i}` literals: an entry's identity is never a fixed position).
fn check_value(errs: &mut Vec<String>, what: &str, v: &Value, prof: &ViewProfile, r: &ResolvedManifest) {
    match v {
        Value::String(s) => {
            if s.starts_with("resource:") { errs.push(format!("{what}: positional reference {s:?}; use a role (`$ref`)")); }
        }
        Value::Array(a) => for x in a { check_value(errs, what, x, prof, r); },
        Value::Object(m) => {
            if m.len() == 1 {
                let (k, a) = m.iter().next().expect("one member");
                let role = |errs: &mut Vec<String>, n: &str| if !prof.roles.contains_key(n) { errs.push(format!("{what}: unknown role {n:?}")); };
                match k.as_str() {
                    "$ref" => { if let Some(n) = a.as_str() { role(errs, n); } return; }
                    "$copyFromRole" => {
                        if let Some(n) = a.get("role").and_then(Value::as_str) { role(errs, n); }
                        if let Some(p) = a.get("path").and_then(Value::as_str) { check_path(errs, what, p); }
                        return;
                    }
                    "$copySelf" | "$copySource" => { if let Some(p) = a.as_str() { check_path(errs, what, p); } return; }
                    "$tableLookup" => {
                        if let Some(t) = a.get("table").and_then(Value::as_str) { if !r.tables.contains_key(t) { errs.push(format!("{what}: unknown table {t:?}")); } }
                        for f in ["keyPath", "field"] { if let Some(p) = a.get(f).and_then(Value::as_str) { check_path(errs, what, p); } }
                        return;
                    }
                    _ => {}
                }
            }
            for x in m.values() { check_value(errs, what, x, prof, r); }
        }
        _ => {}
    }
}

fn check_selector(errs: &mut Vec<String>, what: &str, s: &Selector, r: &ResolvedManifest) {
    for t in s.resource_type.iter().chain(&s.resource_type_in) {
        if !r.schema.resource_idx.contains_key(t) { errs.push(format!("{what}: unknown resourceType {t:?}")); }
    }
    for p in s.when.keys() { check_path(errs, what, p); }
}

fn check_rule(errs: &mut Vec<String>, what: &str, rule: &ResourceRule, prof: &ViewProfile, r: &ResolvedManifest) {
    check_selector(errs, what, &rule.selector, r);
    if let Some(Value::Object(_)) = rule.defaults.get("meta") {
        errs.push(format!("{what}: whole-`meta` default; predict `meta` member-wise (`defaultMetaProfile`, `sliceDefaults.meta`)"));
    }
    for v in rule.defaults.values() { check_value(errs, what, v, prof, r); }
    for map in [&rule.slice_defaults, &rule.nested_defaults] {
        for (p, v) in map {
            check_path(errs, what, p);
            if !v.is_object() { errs.push(format!("{what}: target path {p:?} declares no slots (value is not an object)")); }
            check_value(errs, what, v, prof, r);
        }
    }
}

fn check_profile(errs: &mut Vec<String>, id: &str, prof: &ViewProfile, r: &ResolvedManifest) {
    let what = |s: &str| format!("{id}/{}: {s}", prof.id);
    for (n, role) in &prof.roles {
        if !r.schema.resource_idx.contains_key(&role.resource_type) { errs.push(format!("{}: role {n:?} names unknown resourceType", what("roles"))); }
    }
    if let Some(es) = &prof.entry_sort {
        for p in &es.date_paths { check_path(errs, &what("entrySort"), p); }
        for t in es.rank_table.iter().chain(&es.code_tie_table) {
            if !r.tables.contains_key(t) { errs.push(format!("{}: unknown table {t:?}", what("entrySort"))); }
        }
    }
    for it in &prof.indexed_tables {
        let w = what(&format!("indexedTables/{}", it.id));
        if !r.tables.contains_key(&it.table) { errs.push(format!("{w}: unknown table {:?}", it.table)); }
        for sf in &it.shared_fields { check_path(errs, &w, &sf.path); }
        for l in &it.layers {
            check_selector(errs, &w, &l.selector, r);
            check_path(errs, &w, &l.key_extract.path);
            for c in &l.columns {
                if let Some(p) = &c.path { check_path(errs, &w, p); }
                if let Some(t) = &c.table { if !r.tables.contains_key(t) { errs.push(format!("{w}: column {} unknown table {t:?}", c.name)); } }
            }
            check_value(errs, &w, &l.template, prof, r);
        }
    }
    for cv in &prof.companion_views {
        let w = what(&format!("companionViews/{}", cv.id));
        check_selector(errs, &w, &cv.source_selector, r);
        check_selector(errs, &w, &cv.target_selector, r);
        check_path(errs, &w, &cv.join_path);
        check_path(errs, &w, &cv.key_path);
        if !r.tables.contains_key(&cv.table) { errs.push(format!("{w}: unknown table {:?}", cv.table)); }
        check_value(errs, &w, &cv.template, prof, r);
    }
    if let Some(n) = prof.section_templates.get("role").and_then(Value::as_str) {
        if !prof.roles.contains_key(n) { errs.push(format!("{}: unknown role {n:?}", what("sectionTemplates"))); }
    }
    for (k, v) in &prof.bundle_defaults {
        if k == "timestampCopyFrom" {
            if let Some(n) = v.get("role").and_then(Value::as_str) { if !prof.roles.contains_key(n) { errs.push(format!("{}: unknown role {n:?}", what("bundleDefaults"))); } }
            if let Some(p) = v.get("path").and_then(Value::as_str) { check_path(errs, &what("bundleDefaults"), p); }
        } else if k != "metaProfile" {
            check_value(errs, &what("bundleDefaults"), v, prof, r);
        }
    }
    for (i, rule) in prof.resource_rules.iter().enumerate() { check_rule(errs, &what(&format!("resourceRules[{i}]")), rule, prof, r); }
}

/// Checks one resolved manifest; returns every problem found.
pub fn check_manifest(r: &ResolvedManifest) -> Vec<String> {
    let mut errs = Vec::new();
    let id = &r.manifest_id;
    let p = &r.prior;
    for k in p.presence_p0.keys() {
        let body = k.strip_prefix("any:").or_else(|| k.strip_prefix("p:"));
        let ok = body.and_then(split_path).is_some_and(|(t, e)| elem(&r.schema, t, e).is_some());
        if !ok { errs.push(format!("{id}: presence_p0 key {k:?} never matches (`any:`/`p:` + schema `Type.element`, choice elements by stem)")); }
        if k.strip_prefix("any:").and_then(split_path).is_some_and(|(t, _)| t == "Bundle") { errs.push(format!("{id}: presence_p0 key {k:?}: the card's Bundle is a single object; use `p:`")); }
    }
    for k in p.markov_2level.keys() {
        let ok = split_path(k).and_then(|(t, e)| elem(&r.schema, t, e)).is_some_and(|e| e.types.iter().any(|t| t == "boolean"));
        if !ok { errs.push(format!("{id}: markov_2level key {k:?} is not a boolean element path `Type.element`")); }
    }
    for k in p.enum_weights.keys() {
        let ok = split_path(k).and_then(|(t, e)| elem(&r.schema, t, e)).is_some_and(|e| e.vs_idx.is_some() && e.types.iter().any(|t| t == "code"));
        if !ok { errs.push(format!("{id}: enum_weights key {k:?} is not a value-set-bound `code` element path")); }
    }
    for sp in &p.series_predictors {
        for (rf, _) in &sp.terms {
            if let SeriesRef::Key(k) = rf { if !known_code_key(r, k) { errs.push(format!("{id}: series predictor {} names {k:?}, not a `system|code` of the vocabulary", sp.name)); } }
        }
    }
    if let Some(cg) = &p.calendar_grid {
        let ok = |k: &str| known_code_key(r, k) || r.schema.resource_idx.contains_key(k);
        for (k, cp) in &cg.cohort_priors {
            if !ok(k) { errs.push(format!("{id}: calendar cohort key {k:?} is neither a vocabulary `system|code` nor a resource type")); }
            if let Some(c) = &cp.cond_on_cohort { if !ok(c) { errs.push(format!("{id}: cond_on_cohort {c:?} is neither a vocabulary `system|code` nor a resource type")); } }
        }
    }
    for rule in &r.table_rules {
        if !r.tables.contains_key(&rule.table) { errs.push(format!("{id}: table rule {} names unknown table {:?}", rule.id, rule.table)); }
        if !r.schema.type_by_name.contains_key(&rule.target_type) { errs.push(format!("{id}: table rule {} targets unknown type {:?}", rule.id, rule.target_type)); }
    }
    for prof in &r.view_profiles { check_profile(&mut errs, id, prof, r); }
    if !r.view_profiles.is_empty() && !r.view_profiles.iter().any(|p| p.match_rule.always) {
        errs.push(format!("{id}: no structural open-world view profile (`match.always`)"));
    }
    errs
}
