//! Compile author data to flat, independently resolvable Merkle manifests.
use crate::{assets::*, view::*, *};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
/// Summary of all content-addressed base and flat domain manifests emitted into a `MerkleStore`.
#[derive(Clone, Debug)]
pub struct BuiltPacks {
    pub a0_baseline: Sha256Hash,
    /// Domain name -> flat root manifest SHA-256.
    pub manifests: BTreeMap<String, Sha256Hash>,
    /// Domain name -> list of domain-specific overlay object hashes (for `.br` download sizing).
    pub overlay_objects: BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
    /// Shared asset name -> object hash (for reporting shared download sizes).
    pub shared_objects: Vec<(String, Sha256Hash)>,
}

/// Every catalog uses this same public foundation. A specialty explicitly
/// selects its systems in author order, independently of the generic fallback.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Foundation {
    base_only_systems: Vec<String>,
    shared_phrases: Vec<String>,
}

/// Human-facing format. A minimal Pack needs only an id and some predictions.
/// No executable expressions, inferred clinical rules or training inputs.
#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct Source {
    id: String,
    extends: Option<String>,
    systems: Vec<String>,
    predict: BTreeMap<String, Vec<Value>>,
    roles: BTreeMap<String, String>,
    entry_sort: Option<EntrySortDef>,
    indexed_tables: Vec<IndexedTableDef>,
    companion_views: Vec<CompanionViewDef>,
    section_templates: BTreeMap<String, Value>,
    prior: Value,
    phrases: Vec<String>,
    urls: Vec<String>,
    prefixes: Vec<String>,
    concepts: Vec<Concepts>,
    weights: BTreeMap<String, BTreeMap<String, u16>>,
    tables: BTreeMap<String, Table>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Concepts {
    system: String,
    terms: Vec<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Table {
    #[serde(rename = "type")]
    target: Option<String>,
    template: Option<Value>,
    #[serde(default)]
    columns: Vec<String>,
    rows: Vec<Vec<Value>>,
}

fn unique<T: Ord>(xs: &[T]) -> bool {
    xs.iter().collect::<BTreeSet<_>>().len() == xs.len()
}

fn table_piece(id: &str, tables: BTreeMap<String, Table>) -> Result<TableObj> {
    let mut piece = TableObj {
        id: format!("{id}-tables"),
        ..Default::default()
    };
    for (name, t) in tables {
        let mut data = BTreeMap::new();
        let mut keys = vec![];
        if !unique(&t.columns) || t.rows.is_empty() || (t.template.is_some() && t.target.is_none())
        {
            return Err(Error::Format(format!("invalid table {name}")));
        }
        for row in t.rows {
            let mut items = row.into_iter();
            let names = match items.next() {
                Some(v @ Value::String(_)) => vec![v],
                Some(Value::Array(a)) if !a.is_empty() && t.target.is_none() => a,
                _ => return Err(Error::Format(format!("invalid key in {name}"))),
            };
            let value = match items.len() {
                0 if t.columns.is_empty() && t.template.is_some() => {
                    Value::Object(Default::default())
                }
                1 if t.columns.is_empty() => items.next().unwrap(),
                n if n == t.columns.len() && n > 0 => {
                    Value::Object(t.columns.iter().cloned().zip(items).collect())
                }
                _ => return Err(Error::Format(format!("bad row width in {name}"))),
            };
            for key in names {
                let Value::String(key) = key else {
                    return Err(Error::Format(format!("non-string key in {name}")));
                };
                if data.insert(key.clone(), value.clone()).is_some() {
                    return Err(Error::Format(format!("duplicate key in {name}: {key}")));
                }
                keys.push(key);
            }
        }
        if let Some(target_type) = t.target {
            piece.table_rules.push(TableRule {
                id: name.clone(),
                target_type,
                table: name.clone(),
                key_order: keys,
                template: t
                    .template
                    .unwrap_or_else(|| Value::String("{{row}}".into())),
            });
        }
        piece.tables.insert(name, data);
    }
    Ok(piece)
}

impl Concepts {
    fn compile(self) -> Result<VocabSystem> {
        let mut seen = BTreeSet::new();
        let mut codes = Vec::new();
        for term in self.terms {
            if !(2..=3).contains(&term.len()) || !seen.insert(term[0].clone()) {
                return Err(Error::Format(format!(
                    "invalid or duplicate term in {}",
                    self.system
                )));
            }
            codes.push(VocabConcept {
                code: term[0].clone(),
                pt: term[1].clone(),
                fsn: term.get(2).cloned(),
            });
        }
        Ok(VocabSystem::from_concepts(self.system, codes))
    }
}

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let bytes = std::fs::read(path).map_err(|e| Error::Io(format!("{}: {e}", path.display())))?;
    serde_json::from_slice(&bytes).map_err(|e| Error::Format(format!("{}: {e}", path.display())))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id != "a0_baseline"
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

type Pieces = Vec<(&'static str, Sha256Hash)>;

impl Source {
    fn compile(
        self,
        store: &mut MerkleStore,
        mut manifest: ManifestObj,
        atomic: &BTreeMap<String, Sha256Hash>,
    ) -> Result<(Sha256Hash, Pieces)> {
        let id = &self.id;
        if !valid_id(id)
            || !unique(&self.systems)
            || (self.extends.is_some() && !self.systems.is_empty())
        {
            return Err(Error::Format(format!(
                "invalid id or system selection for {id}"
            )));
        }
        manifest.id = id.clone();
        let mut pieces = vec![];
        for (i, slug) in self.systems.iter().enumerate() {
            let h = atomic
                .get(slug)
                .ok_or_else(|| Error::NotFound(slug.clone()))?;
            manifest.vocab.insert(i + 1, hex_encode(h));
        }
        if !(self.concepts.is_empty()
            && self.urls.is_empty()
            && self.prefixes.is_empty()
            && self.weights.is_empty())
        {
            let vocab = VocabObj {
                id: format!("{id}-vocab"),
                systems: self
                    .concepts
                    .into_iter()
                    .map(Concepts::compile)
                    .collect::<Result<_>>()?,
                exact_uris: self.urls,
                url_prefixes: self.prefixes,
                hot_weights: self.weights,
                ..Default::default()
            };
            let h = store.put_vocab(&vocab)?;
            manifest.vocab.push(hex_encode(&h));
            pieces.push(("vocab", h));
        }
        let mut prior = PriorObj::default();
        if !self.prior.is_null() {
            let mut obj = self.prior;
            let fields = obj
                .as_object_mut()
                .ok_or_else(|| Error::Format("expected prior map".into()))?;
            for key in fields.keys() {
                if !matches!(
                    key.as_str(),
                    "calendar_grid"
                        | "series_predictors"
                        | "neighbor_predictors"
                        | "enum_weights"
                        | "presence_p0"
                ) {
                    return Err(Error::Format(format!("unknown prior {key}")));
                }
            }
            fields.insert("id".into(), Value::String(String::new()));
            prior = serde_json::from_value(obj).map_err(|e| Error::Format(e.to_string()))?;
            for (k, p) in prior.presence_p0.clone() {
                if let Some(path) = k.strip_prefix("any:") {
                    prior.presence_p0.entry(format!("p:{path}")).or_insert(p);
                }
            }
        }
        if !self.phrases.is_empty() {
            prior.text_dict_chunks.push(self.phrases.join("\n"));
        }
        if prior != PriorObj::default() {
            prior.id = format!("{id}-prior");
            let h = store.put_prior(&prior)?;
            manifest.prior.push(hex_encode(&h));
            pieces.push(("prior", h));
        }
        if !self.tables.is_empty() {
            let h = store.put_table(&table_piece(id, self.tables)?)?;
            manifest.table.push(hex_encode(&h));
            pieces.push(("table", h));
        }
        let mut view = ViewObj {
            roles: self
                .roles
                .into_iter()
                .map(|(n, resource_type)| (n, RoleDef { resource_type }))
                .collect(),
            entry_sort: self.entry_sort,
            indexed_tables: self.indexed_tables,
            companion_views: self.companion_views,
            section_templates: self.section_templates,
            ..Default::default()
        };
        for (path, choices) in self.predict {
            let (rt, member) = path
                .split_once('.')
                .ok_or_else(|| Error::Format(format!("expected Resource.member: {path}")))?;
            if choices.is_empty() {
                return Err(Error::Format(format!("empty prediction: {path}")));
            }
            for value in choices {
                view.predictions.push(Prediction::new(rt, member, value));
            }
        }
        if view != ViewObj::default() {
            view.id = format!("{id}-view");
            let h = store.put_view(&view)?;
            manifest.view.push(hex_encode(&h));
            pieces.push(("view", h));
        }
        if pieces.is_empty() && self.systems.is_empty() {
            return Err(Error::Format(format!("empty Pack {id}")));
        }
        let h = store.put_manifest(&manifest)?;
        let problems = crate::pack_check::check_manifest(&store.resolve_manifest(h)?);
        if !problems.is_empty() {
            return Err(Error::Format(format!("{id}: {}", problems.join("\n"))));
        }
        pieces.push(("manifest", h));
        Ok((h, pieces))
    }
}
pub fn build_packs(
    store: &mut MerkleStore,
    repo_root: &Path,
    sources: &Path,
) -> Result<BuiltPacks> {
    let assets_dir = repo_root.join("assets/merkle-inputs");

    // 1. Canonical FHIR R4 schema + universal spec URIs + zero-leakage public-lexicon TextModelObj
    let (schema_obj, r4_urls_vocab) =
        import_fshm_to_schema(&assets_dir.join("fhir-schema.bin.br"))?;
    let schema_r4 = store.put_schema(&schema_obj)?;
    let vocab_r4_urls = store.put_vocab(&r4_urls_vocab)?;

    let (tm_obj, _tm_sources) = build_public_text_model(repo_root)?;
    let text_model = store.put_text_model(&tm_obj)?;

    // 2. HL7 THO 7.5.0 + Atomic per-CodeSystem versioned standard terminologies
    let tho_raw_br = std::fs::read(assets_dir.join("tho-7.5.0.tpk.br"))
        .map_err(|e| Error::Io(format!("read tho-7.5.0.tpk.br: {e}")))?;
    let tho_data = brotli_decompress(&tho_raw_br, &[])?;
    let tho_vocab_obj =
        parse_tpk2_to_vocab(&tho_data, "hl7-tho-7.5.0", Some(("7.5.0", "HL7 THO")))?;
    let vocab_tho = store.put_vocab(&tho_vocab_obj)?;

    let mut atomic_hashes: BTreeMap<String, Sha256Hash> = BTreeMap::new();
    for rel_path in &[
        "packs/pack-open-clinical.tpk.br",
        "packs/pack-drug-standards.tpk.br",
        "packs/pack-snomed-full.tpk.br",
    ] {
        for (slug, vobj) in split_tpk2_into_atomic_vocabs(&assets_dir.join(rel_path))? {
            let h = store.put_vocab(&vobj)?;
            atomic_hashes.insert(slug.clone(), h);
        }
    }

    // An independently published source directory must not redefine Base.
    let foundation: Foundation = read(&repo_root.join("packs/base.json"))?;
    if !unique(&foundation.base_only_systems) || !unique(&foundation.shared_phrases) {
        return Err(Error::Format("duplicate Base inputs".into()));
    }
    let mut common = ManifestObj {
        id: "shc2-a0-baseline-v1".into(),
        schema: Some(hex_encode(&schema_r4)),
        dict: None,
        text_model: Some(hex_encode(&text_model)),
        vocab: vec![hex_encode(&vocab_r4_urls), hex_encode(&vocab_tho)],
        ..Default::default()
    };
    let mut shared_objects: Vec<(String, Sha256Hash)> = vec![
        ("schema:fhir-r4-core-v1".into(), schema_r4),
        ("text_model:public-lexicon-v1".into(), text_model),
        ("vocab:fhir-r4-spec-uris-v1".into(), vocab_r4_urls),
        ("vocab:hl7-tho-7.5.0".into(), vocab_tho),
    ];
    for (slug, &h) in &atomic_hashes {
        shared_objects.push((format!("vocab:cs-{slug}"), h));
    }
    if !foundation.shared_phrases.is_empty() {
        let prior = store.put_prior(&PriorObj {
            id: "public-fragments".into(),
            text_dict_chunks: vec![foundation.shared_phrases.join("\n")],
            ..Default::default()
        })?;
        common.prior.push(hex_encode(&prior));
        shared_objects.push(("prior:public-fragments".into(), prior));
    }
    let mut generic = common.clone();
    for slug in foundation.base_only_systems {
        let hash = atomic_hashes.get(&slug).ok_or_else(|| Error::NotFound(slug))?;
        generic.vocab.push(hex_encode(hash));
    }
    let a0_baseline = store.put_manifest(&generic)?;
    shared_objects.push(("manifest:shc2-a0-baseline-v1".into(), a0_baseline));

    let mut manifests = BTreeMap::new();
    let mut overlay_objects: BTreeMap<String, Vec<(&'static str, Sha256Hash)>> = BTreeMap::new();
    let catalog: Vec<String> = read(&sources.join("catalog.json"))?;
    if !unique(&catalog) || !catalog.iter().all(|s| valid_id(s)) {
        return Err(Error::Format("invalid catalog names or size".into()));
    }
    for name in catalog {
        let source: Source = read(&sources.join(format!("{name}.json")))?;
        if source.id != name {
            return Err(Error::Format(format!("expected Pack id {name}")));
        }
        let manifest = match &source.extends {
            Some(parent) => store.get_manifest(manifests.get(parent).ok_or_else(|| {
                Error::NotFound(format!("declare {parent} before {name}"))
            })?)?,
            None => common.clone(),
        };
        let (hash, pieces) = source.compile(store, manifest, &atomic_hashes)?;
        manifests.insert(name.clone(), hash);
        overlay_objects.insert(name.clone(), pieces);
    }
    Ok(BuiltPacks {
        a0_baseline,
        manifests,
        overlay_objects,
        shared_objects,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn tables(v: Value) -> Result<TableObj> {
        table_piece("test", serde_json::from_value(v).unwrap())
    }
    #[test]
    fn key_sets_share_facts_but_ordered_rows_have_one_key() {
        let data = tables(json!({"fruit":{"rows":[[["a","b"],"apple"]]}})).unwrap();
        assert_eq!(data.tables["fruit"]["b"], json!("apple"));
        for bad in [
            json!({"rows":[[["a","a"],"apple"]]}),
            json!({"rows":[["a",1,2]],"columns":["a","a"]}),
            json!({"rows":[["a",1]],"columns":["a","b"]}),
            json!({"rows":[[["a","b"],1]],"type":"Coding"}),
        ] {
            assert!(tables(json!({"bad":bad})).is_err());
        }
    }
    #[test]
    fn author_errors_fail_publication() {
        for bad in [
            json!({"id":"x","predictions":{}}),
            json!({"id":"x","predict":{"missingPath":[1]}}),
            json!({"id":"x","systems":["fiction"]}),
            json!({"id":"x","prior":{"numeric_hints":{}}}),
            json!({"id":"x","predict":{"Bundle.type":[]}}),
        ] {
            let parsed = serde_json::from_value::<Source>(bad);
            if let Ok(src) = parsed {
                assert!(src
                    .compile(
                        &mut MerkleStore::new_memory(),
                        ManifestObj::default(),
                        &BTreeMap::new()
                    )
                    .is_err());
            }
        }
    }
}
