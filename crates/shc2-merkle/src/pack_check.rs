//! Pack builder checks: every key, path and name a Pack piece declares must be able to take
//! effect. A prior key that no context can ever hash to, a view path that is ill-formed, a table or
//! role that does not exist, or a positional reference is a build error, so a dead key cannot creep
//! back into the pieces (SPEC §3.4 "Context keys", §3.6, §3.7.1).

use crate::merkle::{ResolvedManifest, SeriesRef};
use crate::path::Path;
use crate::schema::CompiledSchema;
use crate::view::{RoleDef, Selector, ViewObj};
use std::collections::BTreeMap;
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
fn check_value(errs: &mut Vec<String>, what: &str, v: &Value, roles: &BTreeMap<String, RoleDef>, r: &ResolvedManifest) {
    match v {
        Value::String(s) => {
            if s.starts_with("resource:") { errs.push(format!("{what}: positional reference {s:?}; use a role (`$ref`)")); }
        }
        Value::Array(a) => for x in a { check_value(errs, what, x, roles, r); },
        Value::Object(m) => {
            if m.len() == 1 {
                let (k, a) = m.iter().next().expect("one member");
                let role = |errs: &mut Vec<String>, n: &str| if !roles.contains_key(n) { errs.push(format!("{what}: unknown role {n:?}")); };
                match k.as_str() {
                    "$allEntriesOfType" => {
                        if !a.as_str().is_some_and(|rt| r.schema.resource_idx.contains_key(rt)) {
                            errs.push(format!("{what}: expected a known resource type"));
                        }
                        return;
                    }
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
            for x in m.values() { check_value(errs, what, x, roles, r); }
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

/// Whether `member` (member names from the resource, `meta.profile`) names an element of the
/// schema reachable from `rt`, so a prediction for it can ever be consulted.
fn member_resolves(schema: &CompiledSchema, rt: &str, member: &str) -> bool {
    let mut t = rt.to_owned();
    let steps: Vec<&str> = member.split('.').collect();
    for (k, st) in steps.iter().enumerate() {
        let Some(&ti) = schema.type_by_name.get(&t) else { return false; };
        let found = schema.obj.types[ti].elements.iter().find_map(|e| {
            (0..e.types.len().max(1)).find(|&j| crate::dremel::elem_jname(e, j) == *st).map(|j| (e, j))
        });
        let Some((e, j)) = found else { return false; };
        if k + 1 == steps.len() { return true; }
        let Some(tn) = e.types.get(j) else { return false; };
        // A BackboneElement's type name is `{Parent}.{element}` in the schema.
        t = if schema.type_by_name.contains_key(tn.as_str()) && tn != "BackboneElement" { tn.clone() } else { format!("{t}.{}", e.name) };
    }
    false
}

fn check_view(errs: &mut Vec<String>, id: &str, view: &ViewObj, r: &ResolvedManifest) {
    let what = |s: &str| format!("{id}/{}: {s}", view.id);
    for (n, role) in &view.roles {
        if !r.schema.resource_idx.contains_key(&role.resource_type) { errs.push(format!("{}: role {n:?} names unknown resourceType", what("roles"))); }
    }
    if let Some(es) = &view.entry_sort {
        for p in &es.date_paths { check_path(errs, &what("entrySort"), p); }
        for t in es.rank_table.iter().chain(&es.code_tie_table) {
            if !r.tables.contains_key(t) { errs.push(format!("{}: unknown table {t:?}", what("entrySort"))); }
        }
    }
    for it in &view.indexed_tables {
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
            check_value(errs, &w, &l.template, &view.roles, r);
        }
    }
    for cv in &view.companion_views {
        let w = what(&format!("companionViews/{}", cv.id));
        check_selector(errs, &w, &cv.source_selector, r);
        check_selector(errs, &w, &cv.target_selector, r);
        check_path(errs, &w, &cv.join_path);
        check_path(errs, &w, &cv.key_path);
        if !r.tables.contains_key(&cv.table) { errs.push(format!("{w}: unknown table {:?}", cv.table)); }
        check_value(errs, &w, &cv.template, &view.roles, r);
    }
    if let Some(n) = view.section_templates.get("role").and_then(Value::as_str) {
        if !view.roles.contains_key(n) { errs.push(format!("{}: unknown role {n:?}", what("sectionTemplates"))); }
    }
    for (i, p) in view.predictions.iter().enumerate() {
        let w = what(&format!("predictions[{i}] {}.{}", p.resource_type, p.member));
        if !r.schema.resource_idx.contains_key(&p.resource_type) { errs.push(format!("{w}: unknown resourceType")); continue; }
        if p.member.is_empty() || p.member.contains(['[', ']', '@', '=']) { errs.push(format!("{w}: a prediction's member is a path of member names")); continue; }
        if p.member == "meta" { errs.push(format!("{w}: whole-`meta` prediction; predict `meta` member-wise")); }
        if !member_resolves(&r.schema, &p.resource_type, &p.member) { errs.push(format!("{w}: no schema element; the prediction could never be consulted")); }
        if !crate::predict::spec_supported(&p.value) { errs.push(format!("{w}: an operator the coder cannot compute while coding")); }
        check_value(errs, &w, &p.value, &view.roles, r);
    }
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
    if let Some(v) = &r.view { check_view(&mut errs, id, v, r); }
    errs
}
