//! Clean canonical FHIR Schema object (`kind = 2`) and compiled runtime index.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const ELEM_FLAG_IS_ARRAY: u8 = 0x01;
pub const ELEM_FLAG_IS_CHOICE: u8 = 0x02;
pub const ELEM_FLAG_HAS_VS: u8 = 0x04;
pub const ELEM_FLAG_IS_BOILERPLATE: u8 = 0x08;

pub const TYPE_KIND_RESOURCE: u8 = 1;
pub const TYPE_KIND_COMPLEX: u8 = 2;
pub const TYPE_KIND_BACKBONE: u8 = 3;

pub const BOILERPLATE_FIELDS: &[&str] = &[
    "id", "meta", "implicitRules", "language", "text", "contained", "extension", "modifierExtension",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PrimKind {
    Base64Binary, Boolean, Canonical, Code, Date, DateTime, Decimal, Id, Instant,
    Integer, Markdown, Oid, PositiveInt, String, Time, UnsignedInt, Uri, Url, Uuid, Xhtml, Other,
}

impl PrimKind {
    pub fn from_name(name: &str) -> Self {
        match name {
            "base64Binary" => Self::Base64Binary, "boolean" => Self::Boolean,
            "canonical" => Self::Canonical, "code" => Self::Code, "date" => Self::Date,
            "dateTime" => Self::DateTime, "decimal" => Self::Decimal, "id" => Self::Id,
            "instant" => Self::Instant, "integer" => Self::Integer, "markdown" => Self::Markdown,
            "oid" => Self::Oid, "positiveInt" => Self::PositiveInt, "string" => Self::String,
            "time" => Self::Time, "unsignedInt" => Self::UnsignedInt, "uri" => Self::Uri,
            "url" => Self::Url, "uuid" => Self::Uuid, "xhtml" => Self::Xhtml, _ => Self::Other,
        }
    }
    pub fn is_date_like(self) -> bool { matches!(self, Self::Date | Self::DateTime | Self::Instant) }
    pub fn is_uri_like(self) -> bool { matches!(self, Self::Uri | Self::Url | Self::Canonical | Self::Oid | Self::Uuid) }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ValueSetDef { pub codes: Vec<String> }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct FhirElemDef {
    pub name: String,
    pub flags: u8,
    pub types: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vs_idx: Option<u16>,
}

impl FhirElemDef {
    #[inline] pub fn is_array(&self) -> bool { (self.flags & ELEM_FLAG_IS_ARRAY) != 0 }
    #[inline] pub fn is_choice(&self) -> bool { (self.flags & ELEM_FLAG_IS_CHOICE) != 0 }
    #[inline] pub fn is_boilerplate(&self) -> bool { (self.flags & ELEM_FLAG_IS_BOILERPLATE) != 0 }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct FhirTypeDef {
    pub name: String,
    pub kind: u8,
    pub elements: Vec<FhirElemDef>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemaObj {
    pub id: String,
    pub fhir_version: String,
    #[serde(default)] pub primitives: Vec<String>,
    #[serde(default)] pub url_prefixes: Vec<String>,
    #[serde(default)] pub valuesets: Vec<ValueSetDef>,
    #[serde(default)] pub types: Vec<FhirTypeDef>,
}

#[derive(Clone, Debug, Default)]
pub struct CompiledSchema {
    pub obj: SchemaObj,
    pub type_by_name: BTreeMap<String, usize>,
    pub resource_names: Vec<String>,
    pub resource_idx: BTreeMap<String, usize>,
    pub prim_set: BTreeMap<String, PrimKind>,
    pub field_lookup: Vec<BTreeMap<String, (usize, Option<usize>)>>,
    pub vs_lookup: Vec<BTreeMap<String, usize>>,
}

impl CompiledSchema {
    pub fn compile(obj: SchemaObj) -> Self {
        let (mut type_by_name, mut resource_names, mut resource_idx) = (BTreeMap::new(), Vec::new(), BTreeMap::new());
        for (i, t) in obj.types.iter().enumerate() {
            type_by_name.insert(t.name.clone(), i);
            if t.kind == TYPE_KIND_RESOURCE {
                resource_idx.insert(t.name.clone(), resource_names.len());
                resource_names.push(t.name.clone());
            }
        }
        let prim_set = obj.primitives.iter().map(|p| (p.clone(), PrimKind::from_name(p))).collect();
        let field_lookup = obj.types.iter().map(|t| {
            let mut m = BTreeMap::new();
            for (ei, e) in t.elements.iter().enumerate() {
                if e.is_choice() {
                    for (ti, tn) in e.types.iter().enumerate() { m.insert(Self::choice_json_name(&e.name, tn), (ei, Some(ti))); }
                } else { m.insert(e.name.clone(), (ei, None)); }
            }
            m
        }).collect();
        let vs_lookup = obj.valuesets.iter().map(|vs| {
            vs.codes.iter().enumerate().map(|(ci, c)| (c.clone(), ci)).collect()
        }).collect();
        Self { obj, type_by_name, resource_names, resource_idx, prim_set, field_lookup, vs_lookup }
    }

    pub fn is_primitive(&self, type_name: &str) -> bool { self.prim_set.contains_key(type_name) }
    pub fn prim_kind(&self, type_name: &str) -> PrimKind {
        self.prim_set.get(type_name).copied().unwrap_or_else(|| PrimKind::from_name(type_name))
    }
    pub fn choice_json_name(stem: &str, type_name: &str) -> String { format!("{stem}{}", capitalize_ascii(type_name)) }
}

pub fn capitalize_ascii(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => format!("{}{}", f.to_ascii_uppercase(), c.as_str()),
    }
}
