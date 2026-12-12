//! Paths with selection steps (`SPEC.md` §3.7.1).
//!
//! A path is a `.`-separated list of steps. A step names an object member and may carry any number
//! of selections `[@rel=token]`, each keeping only the elements whose value at the relative path
//! `rel` matches `token`. There are no positional steps: `coding.0` is not a path.
//!
//! ```text
//! code.coding[@system=http://loinc.org].code
//! class[@type=plan].value
//! component[@code=http://loinc.org|8480-6].valueQuantity
//! ```
//!
//! Two evaluations share one step machinery:
//! - [`items`]: the sequence of values the path reaches, every array member flattened, in document
//!   order. Used for existence tests and for the target objects of a slice default.
//! - [`value`]: one value — the last step applied to the first item of the prefix sequence that
//!   yields something; a final plain step returns the member as it is (an array stays an array).

use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cond {
    pub rel: Vec<String>,
    pub token: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub name: String,
    pub conds: Vec<Cond>,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Path {
    pub steps: Vec<Step>,
}

fn valid_name(s: &str) -> bool {
    !s.is_empty() && !s.bytes().all(|b| b.is_ascii_digit()) && !s.contains(['.', '[', ']', '@', '='])
}

impl Path {
    /// Parses a path; `None` when it is not well formed (an empty step, an all-digit member name,
    /// an unterminated or malformed selection). An ill-formed path addresses nothing.
    pub fn parse(src: &str) -> Option<Path> {
        let mut steps = Vec::new();
        if src.is_empty() {
            return Some(Path { steps });
        }
        let b = src.as_bytes();
        let mut i = 0usize;
        loop {
            let start = i;
            while i < b.len() && b[i] != b'.' && b[i] != b'[' { i += 1; }
            let name = &src[start..i];
            if !valid_name(name) { return None; }
            let mut conds = Vec::new();
            while i < b.len() && b[i] == b'[' {
                let close = src[i..].find(']').map(|o| i + o)?;
                let inner = src[i + 1..close].strip_prefix('@')?;
                let (rel, token) = inner.split_once('=')?;
                let rel: Vec<String> = rel.split('.').map(ToOwned::to_owned).collect();
                if rel.iter().any(|r| !valid_name(r)) || token.is_empty() { return None; }
                conds.push(Cond { rel, token: token.to_owned() });
                i = close + 1;
            }
            steps.push(Step { name: name.to_owned(), conds });
            if i == b.len() { break; }
            if b[i] != b'.' { return None; }
            i += 1;
            if i == b.len() { return None; }
        }
        Some(Path { steps })
    }

    /// True when every step is a plain member step (no selection); such a path names one object
    /// chain, which reconstruction may create when it is missing.
    pub fn is_plain(&self) -> bool { self.steps.iter().all(|s| s.conds.is_empty()) }
}

thread_local! {
    /// Code-system aliases of the manifest being coded (alias URI → system URI, SPEC §3.3), so
    /// view matching sees `urn:oid:2.16.840.1.113883.6.1` as `http://loinc.org`. Set for the
    /// duration of one encode or decode (`AliasScope`); empty otherwise.
    static ALIASES: std::cell::RefCell<std::collections::BTreeMap<String, String>> = const { std::cell::RefCell::new(std::collections::BTreeMap::new()) };
}

/// Installs a manifest's code-system aliases for view matching until dropped.
pub struct AliasScope(std::collections::BTreeMap<String, String>);

impl AliasScope {
    pub fn new(aliases: std::collections::BTreeMap<String, String>) -> Self {
        Self(ALIASES.with(|a| std::mem::replace(&mut *a.borrow_mut(), aliases)))
    }
}

impl Drop for AliasScope {
    fn drop(&mut self) { ALIASES.with(|a| *a.borrow_mut() = std::mem::take(&mut self.0)); }
}

/// The system URI a code-system URI or alias names (SPEC §3.3): itself unless it is an alias.
pub fn canonical_system(s: &str) -> String {
    ALIASES.with(|a| a.borrow().get(s).cloned()).unwrap_or_else(|| s.to_owned())
}

/// Two strings that are equal, or that name the same code system.
pub fn same_text_or_system(a: &str, b: &str) -> bool {
    a == b || (a.contains(':') && b.contains(':') && canonical_system(a) == canonical_system(b))
}

/// Text form of a primitive (`val_str`, §3.7.1).
pub fn val_str(v: &Value) -> String {
    match v { Value::String(s) => s.clone(), Value::Null => String::new(), o => o.to_string() }
}

/// Token match (§3.7.1): a primitive whose text is `token`; a Coding whose `code` is `token`, or
/// whose `system` and `code` are the two halves of `token` split at its first `|`; a
/// CodeableConcept with such a Coding in `coding`.
pub fn token_matches(x: &Value, token: &str) -> bool {
    match x {
        Value::Object(m) => {
            let coding_hit = |c: &Value| -> bool {
                let Some(code) = c.get("code").and_then(Value::as_str) else { return false; };
                if code == token { return true; }
                match token.split_once('|') {
                    Some((sys, cd)) => cd == code && c.get("system").and_then(Value::as_str).is_some_and(|s| same_text_or_system(s, sys)),
                    None => false,
                }
            };
            if coding_hit(x) { return true; }
            m.get("coding").and_then(Value::as_array).is_some_and(|a| a.iter().any(coding_hit))
        }
        Value::Array(_) => false,
        prim => same_text_or_system(&val_str(prim), token),
    }
}

fn elem_ok(e: &Value, conds: &[Cond]) -> bool {
    conds.iter().all(|c| {
        let mut cur: Vec<&Value> = vec![e];
        for r in &c.rel { cur = step_plain(&cur, r); }
        cur.iter().any(|x| token_matches(x, &c.token))
    })
}

fn step_plain<'a>(cur: &[&'a Value], name: &str) -> Vec<&'a Value> {
    let mut out = Vec::new();
    for x in cur {
        if let Some(m) = x.as_object().and_then(|o| o.get(name)) {
            match m { Value::Array(a) => out.extend(a.iter()), o => out.push(o) }
        }
    }
    out
}

fn apply_step<'a>(cur: &[&'a Value], st: &Step) -> Vec<&'a Value> {
    let mut out = step_plain(cur, &st.name);
    if !st.conds.is_empty() { out.retain(|e| elem_ok(e, &st.conds)); }
    out
}

/// The sequence of values the path reaches from `v` (arrays flattened, document order).
pub fn items<'a>(v: &'a Value, path: &Path) -> Vec<&'a Value> {
    let mut cur = vec![v];
    for st in &path.steps { cur = apply_step(&cur, st); if cur.is_empty() { break; } }
    cur
}

/// The single value at `path` (see the module docs).
pub fn value<'a>(v: &'a Value, path: &Path) -> Option<&'a Value> {
    let Some((last, prefix)) = path.steps.split_last() else { return Some(v); };
    let mut cur = vec![v];
    for st in prefix { cur = apply_step(&cur, st); if cur.is_empty() { return None; } }
    for x in cur {
        let Some(m) = x.as_object().and_then(|o| o.get(&last.name)) else { continue; };
        if last.conds.is_empty() { return Some(m); }
        match m {
            Value::Array(a) => { if let Some(e) = a.iter().find(|e| elem_ok(e, &last.conds)) { return Some(e); } }
            o => { if elem_ok(o, &last.conds) { return Some(o); } }
        }
    }
    None
}

/// `value` of a path given as text; an ill-formed path yields `None`.
pub fn value_at<'a>(v: &'a Value, path: &str) -> Option<&'a Value> { value(v, &Path::parse(path)?) }

/// `items` of a path given as text; an ill-formed path yields nothing.
pub fn items_at<'a>(v: &'a Value, path: &str) -> Vec<&'a Value> {
    Path::parse(path).map(|p| items(v, &p)).unwrap_or_default()
}

/// A location inside a resource: object member names and array indices.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Ptr { Key(String), Idx(usize) }

/// Locations of the objects among `items(v, path)`, in the same order.
pub fn object_ptrs(v: &Value, path: &Path) -> Vec<Vec<Ptr>> {
    let mut cur: Vec<(Vec<Ptr>, &Value)> = vec![(Vec::new(), v)];
    for st in &path.steps {
        let mut next = Vec::new();
        for (p, x) in &cur {
            let Some(m) = x.as_object().and_then(|o| o.get(&st.name)) else { continue; };
            let mut base = p.clone();
            base.push(Ptr::Key(st.name.clone()));
            match m {
                Value::Array(a) => for (i, e) in a.iter().enumerate() {
                    if elem_ok(e, &st.conds) { let mut q = base.clone(); q.push(Ptr::Idx(i)); next.push((q, e)); }
                },
                o => if elem_ok(o, &st.conds) { next.push((base, o)); },
            }
        }
        cur = next;
        if cur.is_empty() { break; }
    }
    cur.into_iter().filter(|(_, x)| x.is_object()).map(|(p, _)| p).collect()
}

/// The value at a location.
pub fn get_ptr<'a>(v: &'a Value, ptr: &[Ptr]) -> Option<&'a Value> {
    let mut cur = v;
    for p in ptr {
        cur = match p { Ptr::Key(k) => cur.as_object()?.get(k)?, Ptr::Idx(i) => cur.as_array()?.get(*i)? };
    }
    Some(cur)
}

/// The object at a location, creating missing objects along member steps; `None` when a step
/// meets a non-object or a missing array element.
pub fn ensure_obj_ptr<'a>(v: &'a mut Value, ptr: &[Ptr]) -> Option<&'a mut serde_json::Map<String, Value>> {
    let mut cur = v;
    for p in ptr {
        cur = match p {
            Ptr::Key(k) => {
                let m = cur.as_object_mut()?;
                m.entry(k.clone()).or_insert_with(|| Value::Object(serde_json::Map::new()))
            }
            Ptr::Idx(i) => cur.as_array_mut()?.get_mut(*i)?,
        };
    }
    cur.as_object_mut()
}

/// The location a plain path names (member steps only).
pub fn plain_ptr(path: &Path) -> Vec<Ptr> { path.steps.iter().map(|s| Ptr::Key(s.name.clone())).collect() }

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_selection_steps_and_rejects_positions() {
        let p = Path::parse("code.coding[@system=http://loinc.org].code").unwrap();
        assert_eq!(p.steps.len(), 3);
        assert_eq!(p.steps[1].conds, vec![Cond { rel: vec!["system".into()], token: "http://loinc.org".into() }]);
        let q = Path::parse("component[@code=http://loinc.org|8480-6][@value.x=1].valueQuantity").unwrap();
        assert_eq!(q.steps[0].conds.len(), 2);
        assert_eq!(q.steps[0].conds[1].rel, vec!["value".to_string(), "x".to_string()]);
        for bad in ["code.coding.0.code", "a..b", "a.", ".a", "a[@b=c", "a[b=c]", "a[@=c]", "a[@b=]", "a[@b=c]x"] {
            assert!(Path::parse(bad).is_none(), "{bad}");
        }
        assert_eq!(Path::parse("").unwrap().steps.len(), 0);
    }

    #[test]
    fn selection_is_order_free() {
        let a = json!({"code": {"coding": [{"system": "urn:local", "code": "L1"}, {"system": "http://loinc.org", "code": "8480-6"}]}});
        let b = json!({"code": {"coding": [{"system": "http://loinc.org", "code": "8480-6"}, {"system": "urn:local", "code": "L1"}]}});
        for d in [&a, &b] {
            assert_eq!(value_at(d, "code.coding[@system=http://loinc.org].code"), Some(&json!("8480-6")));
            assert_eq!(items_at(d, "code.coding.code").len(), 2);
        }
        let cov = json!({"class": [
            {"type": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/coverage-class", "code": "group"}]}, "value": "G1"},
            {"type": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/coverage-class", "code": "plan"}]}, "value": "P9"}]});
        assert_eq!(value_at(&cov, "class[@type=plan].value"), Some(&json!("P9")));
        assert_eq!(value_at(&cov, "class[@type=http://terminology.hl7.org/CodeSystem/coverage-class|group].value"), Some(&json!("G1")));
        assert_eq!(value_at(&cov, "class[@type=urn:x|plan].value"), None);
        let obs = json!({"component": [{"code": {"coding": [{"code": "8462-4"}]}, "valueQuantity": {"value": 80}},
                                        {"code": {"coding": [{"code": "8480-6"}]}, "valueQuantity": {"value": 120}}]});
        assert_eq!(value_at(&obs, "component[@code=8480-6].valueQuantity.value"), Some(&json!(120)));
        // A final plain step returns the member as is; arrays stay arrays.
        assert!(value_at(&obs, "component").unwrap().is_array());
        assert_eq!(object_ptrs(&obs, &Path::parse("component.valueQuantity").unwrap()).len(), 2);
        assert_eq!(value_at(&json!({"valueInteger": 2}), "valueInteger"), Some(&json!(2)));
    }

    #[test]
    fn pointers_and_creation() {
        let mut v = json!({"a": [{"b": {"k": 1}}, {"c": 2}]});
        let p = Path::parse("a.b").unwrap();
        let ptrs = object_ptrs(&v, &p);
        assert_eq!(ptrs, vec![vec![Ptr::Key("a".into()), Ptr::Idx(0), Ptr::Key("b".into())]]);
        assert_eq!(get_ptr(&v, &ptrs[0]), Some(&json!({"k": 1})));
        ensure_obj_ptr(&mut v, &[Ptr::Key("m".into()), Ptr::Key("n".into())]).unwrap().insert("x".into(), json!(true));
        assert_eq!(v["m"]["n"]["x"], json!(true));
        assert!(ensure_obj_ptr(&mut v, &[Ptr::Key("a".into()), Ptr::Idx(5)]).is_none());
    }
}
