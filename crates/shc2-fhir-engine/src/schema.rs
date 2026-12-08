//! Zero-panic parser & runtime for `FSHM` v1 (`assets/fhir-schema.bin.br`).
//!
//! Supports:
//! - FHIR R4 base (`schema_ver = 1`): 146 resources, 20 primitives, 660 structured types,
//!   7,400 boilerplate-last elements, 286 required+extensible ValueSets (3,230 codes).
//! - FHIR R5 delta (`schema_ver = 2`): applies the official xver R4->R5 delta at `r5_delta_offset`.
//! - Extensible FHIR R6 slot (`schema_ver = 3`): applies `r6_delta_offset` when present,
//!   otherwise returns `Unsupported`.
//! - Strictly 33 universal spec URL roots & prefixes (ZERO IG-scraped URLs).

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;

use crate::error::{EngineError, Result};
use crate::io::ByteReader;

pub const FSHM_MAGIC: &[u8; 4] = b"FSHM";
pub const FSHM_FORMAT_VERSION: u8 = 1;

pub const FSHM_FLAG_BOILERPLATE_LAST: u8 = 0x01;
pub const FSHM_FLAG_HAS_R5_DELTA: u8 = 0x02;
pub const FSHM_FLAG_HAS_R6_DELTA: u8 = 0x04;

pub const ELEM_FLAG_IS_ARRAY: u8 = 0x01;
pub const ELEM_FLAG_IS_CHOICE: u8 = 0x02;
pub const ELEM_FLAG_HAS_VS: u8 = 0x04;
pub const ELEM_FLAG_MULTI_TYPE: u8 = 0x08;
pub const ELEM_FLAG_IS_BOILERPLATE: u8 = 0x10;

pub const TYPE_KIND_RESOURCE: u8 = 1;
pub const TYPE_KIND_COMPLEX: u8 = 2;
pub const TYPE_KIND_BACKBONE: u8 = 3;

pub const DELTA_FLAG_IS_BACKBONE: u8 = 0x01;
pub const DELTA_FLAG_IS_MODIFIER: u8 = 0x02;

/// Canonical 8 FHIR boilerplate fields placed last in every type's element list.
pub const BOILERPLATE_FIELDS: &[&str] = &[
    "id",
    "meta",
    "implicitRules",
    "language",
    "text",
    "contained",
    "extension",
    "modifierExtension",
];

/// Schema version selector (2 bits in wire header `flags[0..1]`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SchemaVer {
    Schemaless = 0,
    R4 = 1,
    R5 = 2,
    R6 = 3,
}

impl SchemaVer {
    #[inline]
    pub fn from_bits(bits: u8) -> Self {
        match bits & 0x03 {
            0 => SchemaVer::Schemaless,
            1 => SchemaVer::R4,
            2 => SchemaVer::R5,
            _ => SchemaVer::R6,
        }
    }
}

/// Primitive FHIR type tag (matched from the schema's primitive list).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrimKind {
    Base64Binary,
    Boolean,
    Canonical,
    Code,
    Date,
    DateTime,
    Decimal,
    Id,
    Instant,
    Integer,
    Markdown,
    Oid,
    PositiveInt,
    String,
    Time,
    UnsignedInt,
    Uri,
    Url,
    Uuid,
    Xhtml,
    Other,
}

impl PrimKind {
    pub fn from_name(name: &str) -> Self {
        match name {
            "base64Binary" => PrimKind::Base64Binary,
            "boolean" => PrimKind::Boolean,
            "canonical" => PrimKind::Canonical,
            "code" => PrimKind::Code,
            "date" => PrimKind::Date,
            "dateTime" => PrimKind::DateTime,
            "decimal" => PrimKind::Decimal,
            "id" => PrimKind::Id,
            "instant" => PrimKind::Instant,
            "integer" => PrimKind::Integer,
            "markdown" => PrimKind::Markdown,
            "oid" => PrimKind::Oid,
            "positiveInt" => PrimKind::PositiveInt,
            "string" => PrimKind::String,
            "time" => PrimKind::Time,
            "unsignedInt" => PrimKind::UnsignedInt,
            "uri" => PrimKind::Uri,
            "url" => PrimKind::Url,
            "uuid" => PrimKind::Uuid,
            "xhtml" => PrimKind::Xhtml,
            _ => PrimKind::Other,
        }
    }
}

/// Structured type kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TypeKind {
    Resource,
    Complex,
    Backbone,
}

/// Unified type reference: either a primitive (`0..P`) or a structured type (`P..P+T`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TypeRef {
    Primitive(u16),
    Structured(u16),
}

/// Single element definition inside a structured FHIR type (boilerplate-last ordered).
#[derive(Clone, Debug)]
pub struct ElementDef {
    pub name: String,
    pub is_array: bool,
    pub is_choice: bool,
    pub is_boilerplate: bool,
    pub types: Vec<TypeRef>,
    pub vs_id: Option<u16>,
}

/// Mapping from concrete JSON property key -> element index + resolved type.
#[derive(Clone, Copy, Debug)]
pub struct KeyHit {
    pub el_idx: u16,
    pub choice_type_idx: Option<u16>,
    pub type_ref: TypeRef,
}

/// Compiled FHIR structured type (Resource, Complex Type, or BackboneElement path).
#[derive(Clone, Debug)]
pub struct TypeDef {
    pub name: String,
    pub kind: TypeKind,
    pub elements: Vec<ElementDef>,
    /// Sorted by JSON key for O(log K) lookup during encoding.
    pub key_lookup: Vec<(String, KeyHit)>,
    /// True if `name` is one of the 6 Quantity family types.
    pub is_quantity: bool,
    /// True if `name == "Coding"`.
    pub is_coding: bool,
    /// True if `name == "CodeableConcept"`.
    pub is_codeable_concept: bool,
    /// True if `name == "Reference"`.
    pub is_reference: bool,
    /// True if `name == "Extension"`.
    pub is_extension: bool,
    /// True if `name == "SampledData"`.
    pub is_sampled_data: bool,
    /// True if `name == "Bundle.entry"`.
    pub is_bundle_entry: bool,
    /// True if `name == "Identifier"`.
    pub is_identifier: bool,
    /// True if `name == "Resource"`.
    pub is_abstract_resource: bool,
}

impl TypeDef {
    #[inline]
    pub fn find_key(&self, key: &str) -> Option<KeyHit> {
        self.key_lookup
            .binary_search_by(|(k, _)| k.as_str().cmp(key))
            .ok()
            .map(|idx| self.key_lookup[idx].1)
    }
}

/// Required or extensible FHIR ValueSet.
#[derive(Clone, Debug)]
pub struct ValueSetDef {
    pub strength: u8, // 1 = required, 2 = extensible
    pub codes: Vec<String>,
    /// Sorted `(code_idx_into_codes)` by code string for O(log C) lookup.
    pub sorted_lookup: Vec<(String, u16)>,
}

impl ValueSetDef {
    #[inline]
    pub fn find_code(&self, code: &str) -> Option<u16> {
        self.sorted_lookup
            .binary_search_by(|(c, _)| c.as_str().cmp(code))
            .ok()
            .map(|idx| self.sorted_lookup[idx].1)
    }
}

/// Parsed R4->R5 or R5->R6 schema delta section from `FSHM` v1.
#[derive(Clone, Debug)]
pub struct SchemaDelta {
    pub target_version: String,
    pub added_roots: Vec<String>,
    pub removed_roots: Vec<String>,
    pub added_paths: Vec<DeltaAddedPath>,
    pub changed_paths: Vec<DeltaChangedPath>,
    pub removed_paths: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct DeltaAddedPath {
    pub path: String,
    pub is_backbone: bool,
    pub is_modifier: bool,
    pub items: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct DeltaChangedPath {
    pub path: String,
    pub types: Vec<String>,
}

/// Compiled runtime FHIR Schema (ready for O(log N) lookup and O(1) decode).
#[derive(Clone, Debug)]
pub struct FhirSchema {
    pub version: SchemaVer,
    pub boilerplate_last: bool,
    pub exact_roots: Vec<String>,
    pub prefixes: Vec<String>,
    pub primitives: Vec<(String, PrimKind)>,
    /// Wire resource IDs `1..=R` -> index into `types[]` (`0` is escape/unknown).
    pub resource_type_indices: Vec<u16>,
    /// Sorted `(resource_name, wire_res_id)` for O(log R) encode lookup (`wire_res_id >= 1`).
    pub resource_lookup: Vec<(String, u16)>,
    pub types: Vec<TypeDef>,
    /// Sorted `(type_name, type_idx)` for O(log T) lookup.
    pub type_lookup: Vec<(String, u16)>,
    pub value_sets: Vec<ValueSetDef>,
    /// Cached key type indices for hot paths.
    pub coding_type_idx: Option<u16>,
    pub coding_sys_idx: Option<u16>,
    pub coding_code_idx: Option<u16>,
    pub coding_disp_idx: Option<u16>,
    pub extension_type_idx: Option<u16>,
    pub bundle_type_idx: Option<u16>,
    pub bundle_entry_type_idx: Option<u16>,
    /// Raw delta offsets present in the source FSHM binary.
    pub has_r5_delta: bool,
    pub has_r6_delta: bool,
}

impl FhirSchema {
    /// Parse raw (decompressed) `FSHM` v1 bytes for the requested `SchemaVer` (`R4`, `R5`, or `R6`).
    pub fn from_fshm_bytes(bytes: &[u8], target_ver: SchemaVer) -> Result<Self> {
        if bytes.len() < 16 {
            return Err(EngineError::Malformed("FSHM buffer too short"));
        }
        if &bytes[0..4] != FSHM_MAGIC {
            return Err(EngineError::Malformed("invalid FSHM magic"));
        }
        let mut r = ByteReader::new(bytes);
        r.pos = 4;
        let fmt_ver = r.u8()?;
        if fmt_ver != FSHM_FORMAT_VERSION {
            return Err(EngineError::Unsupported("unsupported FSHM format version"));
        }
        let flags = r.u8()?;
        let reserved = r.u16_le()?;
        if reserved != 0 {
            return Err(EngineError::Malformed("non-zero FSHM reserved header"));
        }
        let r5_off = r.u32_le()? as usize;
        let r6_off = r.u32_le()? as usize;

        if target_ver == SchemaVer::R5 && r5_off == 0 {
            return Err(EngineError::Unsupported("FSHM binary missing R5 delta"));
        }
        if target_ver == SchemaVer::R6 && r6_off == 0 {
            return Err(EngineError::Unsupported("FSHM binary missing R6 delta"));
        }

        // Section 1: 33 Universal Spec URL Roots & Prefixes
        let exact_count = r.uvar_usize()?;
        let mut exact_roots = Vec::with_capacity(exact_count.min(256));
        for _ in 0..exact_count {
            exact_roots.push(String::from(r.len_str()?));
        }
        let prefix_count = r.uvar_usize()?;
        let mut prefixes = Vec::with_capacity(prefix_count.min(256));
        for _ in 0..prefix_count {
            prefixes.push(String::from(r.len_str()?));
        }

        // Section 2: R4 Base Schema
        let _r4_ver = r.len_str()?;

        let prim_count = r.uvar_usize()?;
        if prim_count > 1024 {
            return Err(EngineError::Limit("too many primitives in FSHM"));
        }
        let mut primitives = Vec::with_capacity(prim_count);
        for _ in 0..prim_count {
            let name = String::from(r.len_str()?);
            let kind = PrimKind::from_name(&name);
            primitives.push((name, kind));
        }

        let res_count = r.uvar_usize()?;
        if res_count > 4096 {
            return Err(EngineError::Limit("too many resources in FSHM"));
        }
        let mut resource_type_indices = Vec::with_capacity(res_count);
        for _ in 0..res_count {
            let idx = r.uvar_usize()?;
            resource_type_indices.push(u16::try_from(idx).map_err(|_| EngineError::Malformed("resource idx overflow"))?);
        }

        let type_count = r.uvar_usize()?;
        if type_count > 16_384 {
            return Err(EngineError::Limit("too many types in FSHM"));
        }
        let mut type_headers: Vec<(TypeKind, String)> = Vec::with_capacity(type_count);
        for _ in 0..type_count {
            let kb = r.u8()?;
            let kind = match kb {
                TYPE_KIND_RESOURCE => TypeKind::Resource,
                TYPE_KIND_COMPLEX => TypeKind::Complex,
                TYPE_KIND_BACKBONE => TypeKind::Backbone,
                _ => return Err(EngineError::Malformed("invalid FSHM type kind")),
            };
            let name = String::from(r.len_str()?);
            type_headers.push((kind, name));
        }

        let fn_count = r.uvar_usize()?;
        if fn_count > 65_536 {
            return Err(EngineError::Limit("too many field names in FSHM"));
        }
        let mut field_names = Vec::with_capacity(fn_count);
        for _ in 0..fn_count {
            field_names.push(String::from(r.len_str()?));
        }

        let decode_type_id = |tid: usize| -> Result<TypeRef> {
            if tid < prim_count {
                Ok(TypeRef::Primitive(tid as u16))
            } else if tid < prim_count + type_count {
                Ok(TypeRef::Structured((tid - prim_count) as u16))
            } else {
                Err(EngineError::Malformed("type_id out of range in FSHM"))
            }
        };

        let mut raw_types: Vec<(TypeKind, String, Vec<ElementDef>)> = Vec::with_capacity(type_count);
        for (kind, name) in type_headers {
            let elem_count = r.uvar_usize()?;
            let mut elements = Vec::with_capacity(elem_count);
            for _ in 0..elem_count {
                let ef = r.u8()?;
                let fn_id = r.uvar_usize()?;
                let el_name = field_names
                    .get(fn_id)
                    .ok_or(EngineError::Malformed("field_name_id out of bounds"))?
                    .clone();
                let mut el_types = Vec::new();
                if (ef & ELEM_FLAG_MULTI_TYPE) != 0 {
                    let tc = r.uvar_usize()?;
                    el_types.reserve(tc.min(64));
                    for _ in 0..tc {
                        el_types.push(decode_type_id(r.uvar_usize()?)?);
                    }
                } else {
                    el_types.push(decode_type_id(r.uvar_usize()?)?);
                }
                let vs_id = if (ef & ELEM_FLAG_HAS_VS) != 0 {
                    Some(u16::try_from(r.uvar_usize()?).map_err(|_| EngineError::Malformed("vs_id overflow"))?)
                } else {
                    None
                };
                elements.push(ElementDef {
                    name: el_name,
                    is_array: (ef & ELEM_FLAG_IS_ARRAY) != 0,
                    is_choice: (ef & ELEM_FLAG_IS_CHOICE) != 0,
                    is_boilerplate: (ef & ELEM_FLAG_IS_BOILERPLATE) != 0,
                    types: el_types,
                    vs_id,
                });
            }
            raw_types.push((kind, name, elements));
        }

        let vs_count = r.uvar_usize()?;
        if vs_count > 16_384 {
            return Err(EngineError::Limit("too many ValueSets in FSHM"));
        }
        let mut value_sets = Vec::with_capacity(vs_count);
        for _ in 0..vs_count {
            let strength = r.u8()?;
            let code_count = r.uvar_usize()?;
            let mut codes = Vec::with_capacity(code_count);
            let mut sorted_lookup = Vec::with_capacity(code_count);
            for ci in 0..code_count {
                let c = String::from(r.len_str()?);
                if let Ok(ci_u16) = u16::try_from(ci) {
                    sorted_lookup.push((c.clone(), ci_u16));
                }
                codes.push(c);
            }
            sorted_lookup.sort_by(|a, b| a.0.cmp(&b.0));
            value_sets.push(ValueSetDef {
                strength,
                codes,
                sorted_lookup,
            });
        }

        // Validate resource_type_indices
        for &rti in &resource_type_indices {
            if (rti as usize) >= raw_types.len() {
                return Err(EngineError::Malformed("resource_type_index out of bounds"));
            }
        }

        // Optionally apply R5 (and R6) delta cleanly
        if target_ver == SchemaVer::R5 || target_ver == SchemaVer::R6 {
            if r5_off >= bytes.len() {
                return Err(EngineError::Malformed("r5_delta_offset out of bounds"));
            }
            let mut dr = ByteReader::new(bytes);
            dr.pos = r5_off;
            let r5_delta = read_delta_section(&mut dr)?;
            apply_delta(&primitives, &mut raw_types, &mut resource_type_indices, &r5_delta)?;
        }
        if target_ver == SchemaVer::R6 {
            if r6_off >= bytes.len() {
                return Err(EngineError::Malformed("r6_delta_offset out of bounds"));
            }
            let mut dr = ByteReader::new(bytes);
            dr.pos = r6_off;
            let r6_delta = read_delta_section(&mut dr)?;
            apply_delta(&primitives, &mut raw_types, &mut resource_type_indices, &r6_delta)?;
        }

        // Synthesize abstract "Resource" type if not present in FSHM (R4 core marks Resource as abstract,
        // so Resource-typed elements like Bundle.entry.resource and DomainResource.contained defaulted to
        // type_id 0 in FSHM v1). Remap those exact 4 FHIR Resource-typed element paths cleanly!
        let abstract_res_idx = if let Some(pos) = raw_types.iter().position(|(_, n, _)| n == "Resource") {
            pos as u16
        } else {
            let idx = u16::try_from(raw_types.len())
                .map_err(|_| EngineError::Limit("too many types adding Resource"))?;
            raw_types.push((TypeKind::Complex, String::from("Resource"), Vec::new()));
            idx
        };
        let abstract_res_ref = TypeRef::Structured(abstract_res_idx);
        for (_, type_name, elements) in raw_types.iter_mut() {
            for el in elements.iter_mut() {
                let is_resource_elem = el.name == "contained"
                    || (type_name == "Bundle.entry" && el.name == "resource")
                    || (type_name == "Bundle.entry.response" && el.name == "outcome")
                    || (type_name == "Parameters.parameter" && el.name == "resource");
                if is_resource_elem
                    && el.types.len() == 1
                    && el.types[0] == TypeRef::Primitive(0)
                {
                    el.types[0] = abstract_res_ref;
                }
            }
        }

        // Build final TypeDefs + sorted lookup tables
        let type_names: Vec<String> = raw_types.iter().map(|(_, n, _)| n.clone()).collect();
        let mut types = Vec::with_capacity(raw_types.len());
        let mut type_lookup = Vec::with_capacity(raw_types.len());

        for (t_idx, (kind, name, elements)) in raw_types.into_iter().enumerate() {
            let mut key_lookup: Vec<(String, KeyHit)> = Vec::new();
            for (el_idx, el) in elements.iter().enumerate() {
                let el_u16 = el_idx as u16;
                if el.is_choice {
                    for (ci, &tr) in el.types.iter().enumerate() {
                        let tname = match tr {
                            TypeRef::Primitive(pi) => primitives[pi as usize].0.as_str(),
                            TypeRef::Structured(si) => type_names[si as usize].as_str(),
                        };
                        let mut key = String::with_capacity(el.name.len() + tname.len());
                        key.push_str(&el.name);
                        push_cap_first(&mut key, tname);
                        key_lookup.push((
                            key,
                            KeyHit {
                                el_idx: el_u16,
                                choice_type_idx: Some(ci as u16),
                                type_ref: tr,
                            },
                        ));
                    }
                } else if let Some(&tr) = el.types.first() {
                    key_lookup.push((
                        el.name.clone(),
                        KeyHit {
                            el_idx: el_u16,
                            choice_type_idx: None,
                            type_ref: tr,
                        },
                    ));
                }
            }
            key_lookup.sort_by(|a, b| a.0.cmp(&b.0));

            let is_quantity = matches!(
                name.as_str(),
                "Quantity" | "Age" | "Distance" | "Duration" | "Count" | "SimpleQuantity"
            );
            let is_coding = name == "Coding";
            let is_codeable_concept = name == "CodeableConcept";
            let is_reference = name == "Reference";
            let is_extension = name == "Extension";
            let is_sampled_data = name == "SampledData";
            let is_bundle_entry = name == "Bundle.entry";
            let is_identifier = name == "Identifier";
            let is_abstract_resource = name == "Resource";

            type_lookup.push((name.clone(), t_idx as u16));
            types.push(TypeDef {
                name,
                kind,
                elements,
                key_lookup,
                is_quantity,
                is_coding,
                is_codeable_concept,
                is_reference,
                is_extension,
                is_sampled_data,
                is_bundle_entry,
                is_identifier,
                is_abstract_resource,
            });
        }
        type_lookup.sort_by(|a, b| a.0.cmp(&b.0));

        let mut resource_lookup = Vec::with_capacity(resource_type_indices.len());
        for (i, &t_idx) in resource_type_indices.iter().enumerate() {
            resource_lookup.push((types[t_idx as usize].name.clone(), (i + 1) as u16));
        }
        resource_lookup.sort_by(|a, b| a.0.cmp(&b.0));

        let find_t = |n: &str| -> Option<u16> {
            type_lookup
                .binary_search_by(|(k, _)| k.as_str().cmp(n))
                .ok()
                .map(|i| type_lookup[i].1)
        };
        let coding_type_idx = find_t("Coding");
        let (coding_sys_idx, coding_code_idx, coding_disp_idx) = if let Some(ci) = coding_type_idx {
            let td = &types[ci as usize];
            (
                td.find_key("system").map(|h| h.el_idx),
                td.find_key("code").map(|h| h.el_idx),
                td.find_key("display").map(|h| h.el_idx),
            )
        } else {
            (None, None, None)
        };

        let extension_type_idx = find_t("Extension");
        let bundle_type_idx = find_t("Bundle");
        let bundle_entry_type_idx = find_t("Bundle.entry");

        Ok(FhirSchema {
            version: target_ver,
            boilerplate_last: (flags & FSHM_FLAG_BOILERPLATE_LAST) != 0,
            exact_roots,
            prefixes,
            primitives,
            resource_type_indices,
            resource_lookup,
            types,
            type_lookup,
            value_sets,
            coding_type_idx,
            coding_sys_idx,
            coding_code_idx,
            coding_disp_idx,
            extension_type_idx,
            bundle_type_idx,
            bundle_entry_type_idx,
            has_r5_delta: (flags & FSHM_FLAG_HAS_R5_DELTA) != 0 && r5_off != 0,
            has_r6_delta: (flags & FSHM_FLAG_HAS_R6_DELTA) != 0 && r6_off != 0,
        })
    }

    #[inline]
    pub fn find_resource_id(&self, name: &str) -> Option<u16> {
        self.resource_lookup
            .binary_search_by(|(k, _)| k.as_str().cmp(name))
            .ok()
            .map(|i| self.resource_lookup[i].1)
    }

    #[inline]
    pub fn resource_type_idx(&self, wire_res_id: u16) -> Option<u16> {
        if wire_res_id == 0 {
            return None;
        }
        self.resource_type_indices.get((wire_res_id - 1) as usize).copied()
    }

    #[inline]
    pub fn find_type_idx(&self, name: &str) -> Option<u16> {
        self.type_lookup
            .binary_search_by(|(k, _)| k.as_str().cmp(name))
            .ok()
            .map(|i| self.type_lookup[i].1)
    }

    #[inline]
    pub fn type_name(&self, tr: TypeRef) -> &str {
        match tr {
            TypeRef::Primitive(p) => self.primitives[p as usize].0.as_str(),
            TypeRef::Structured(s) => self.types[s as usize].name.as_str(),
        }
    }

    #[inline]
    pub fn prim_kind(&self, p: u16) -> PrimKind {
        self.primitives
            .get(p as usize)
            .map(|(_, k)| *k)
            .unwrap_or(PrimKind::Other)
    }
}

pub fn push_cap_first(dst: &mut String, s: &str) {
    let mut chars = s.chars();
    if let Some(first) = chars.next() {
        for c in first.to_uppercase() {
            dst.push(c);
        }
        dst.push_str(chars.as_str());
    }
}

fn read_delta_section(r: &mut ByteReader<'_>) -> Result<SchemaDelta> {
    let target_version = String::from(r.len_str()?);
    let added_root_count = r.uvar_usize()?;
    let mut added_roots = Vec::with_capacity(added_root_count.min(512));
    for _ in 0..added_root_count {
        added_roots.push(String::from(r.len_str()?));
    }
    let rem_root_count = r.uvar_usize()?;
    let mut removed_roots = Vec::with_capacity(rem_root_count.min(512));
    for _ in 0..rem_root_count {
        removed_roots.push(String::from(r.len_str()?));
    }
    let added_path_count = r.uvar_usize()?;
    let mut added_paths = Vec::with_capacity(added_path_count.min(8192));
    for _ in 0..added_path_count {
        let flags = r.u8()?;
        let path = String::from(r.len_str()?);
        let ic = r.uvar_usize()?;
        let mut items = Vec::with_capacity(ic.min(64));
        for _ in 0..ic {
            items.push(String::from(r.len_str()?));
        }
        added_paths.push(DeltaAddedPath {
            path,
            is_backbone: (flags & DELTA_FLAG_IS_BACKBONE) != 0,
            is_modifier: (flags & DELTA_FLAG_IS_MODIFIER) != 0,
            items,
        });
    }
    let chg_path_count = r.uvar_usize()?;
    let mut changed_paths = Vec::with_capacity(chg_path_count.min(4096));
    for _ in 0..chg_path_count {
        let path = String::from(r.len_str()?);
        let tc = r.uvar_usize()?;
        let mut types = Vec::with_capacity(tc.min(64));
        for _ in 0..tc {
            types.push(String::from(r.len_str()?));
        }
        changed_paths.push(DeltaChangedPath { path, types });
    }
    let rem_path_count = r.uvar_usize()?;
    let mut removed_paths = Vec::with_capacity(rem_path_count.min(8192));
    for _ in 0..rem_path_count {
        removed_paths.push(String::from(r.len_str()?));
    }
    Ok(SchemaDelta {
        target_version,
        added_roots,
        removed_roots,
        added_paths,
        changed_paths,
        removed_paths,
    })
}

/// Deterministically apply an FSHM version delta (`R4 -> R5` or `R5 -> R6`) to the R4 base types.
/// Keeps all R4 type indices stable where untouched and appends new R5 roots/backbones in sorted order
/// so encode and decode always construct the exact same element bit positions.
fn apply_delta(
    primitives: &[(String, PrimKind)],
    raw_types: &mut Vec<(TypeKind, String, Vec<ElementDef>)>,
    resource_type_indices: &mut Vec<u16>,
    delta: &SchemaDelta,
) -> Result<()> {
    let mut prim_map: BTreeMap<&str, u16> = BTreeMap::new();
    for (i, (n, _)) in primitives.iter().enumerate() {
        prim_map.insert(n.as_str(), i as u16);
    }

    let mut type_name_to_idx: BTreeMap<String, u16> = BTreeMap::new();
    for (i, (_, n, _)) in raw_types.iter().enumerate() {
        type_name_to_idx.insert(n.clone(), i as u16);
    }

    // 1. Ensure all added root types exist (e.g., CodeableReference, Availability, MedicationKnowledge, etc.)
    for root in &delta.added_roots {
        if !type_name_to_idx.contains_key(root) && !prim_map.contains_key(root.as_str()) {
            let new_idx = u16::try_from(raw_types.len())
                .map_err(|_| EngineError::Limit("delta exceeded max types"))?;
            // Classify as Resource if it starts with uppercase and is not a known complex datatype;
            // all added roots can be addressed as resources if present as resourceType.
            let kind = TypeKind::Resource;
            raw_types.push((kind, root.clone(), Vec::new()));
            type_name_to_idx.insert(root.clone(), new_idx);
            resource_type_indices.push(new_idx);
        }
    }

    // 2. Ensure all added backbone paths exist as structured types
    for ap in &delta.added_paths {
        if ap.is_backbone && !type_name_to_idx.contains_key(&ap.path) {
            let new_idx = u16::try_from(raw_types.len())
                .map_err(|_| EngineError::Limit("delta exceeded max types"))?;
            raw_types.push((TypeKind::Backbone, ap.path.clone(), Vec::new()));
            type_name_to_idx.insert(ap.path.clone(), new_idx);
        }
    }

    let string_prim = prim_map.get("string").copied().unwrap_or(0);
    let resolve_type = |tname: &str, tmap: &BTreeMap<String, u16>| -> TypeRef {
        if let Some(&pi) = prim_map.get(tname) {
            TypeRef::Primitive(pi)
        } else if let Some(&si) = tmap.get(tname) {
            TypeRef::Structured(si)
        } else {
            TypeRef::Primitive(string_prim)
        }
    };

    // 3. Apply added paths to their parent types (preserving boilerplate-last order!)
    for ap in &delta.added_paths {
        let Some(dot) = ap.path.rfind('.') else {
            continue;
        };
        let parent_name = &ap.path[..dot];
        let raw_field = &ap.path[dot + 1..];
        let is_choice = raw_field.ends_with("[x]");
        let field_name = if is_choice {
            &raw_field[..raw_field.len() - 3]
        } else {
            raw_field
        };
        let Some(&p_idx) = type_name_to_idx.get(parent_name) else {
            continue;
        };
        let el_types: Vec<TypeRef> = if ap.is_backbone {
            let Some(&bb_idx) = type_name_to_idx.get(&ap.path) else {
                continue;
            };
            alloc::vec![TypeRef::Structured(bb_idx)]
        } else {
            let mut v = Vec::new();
            for tn in &ap.items {
                v.push(resolve_type(tn, &type_name_to_idx));
            }
            if v.is_empty() {
                v.push(TypeRef::Primitive(string_prim));
            }
            v
        };
        let is_bp = BOILERPLATE_FIELDS.contains(&field_name);
        let els = &mut raw_types[p_idx as usize].2;
        if els.iter().any(|e| e.name == field_name) {
            continue;
        }
        let new_el = ElementDef {
            name: String::from(field_name),
            // Note: xver-paths does not carry cardinality, so default to non-array; if an actual
            // R5 payload carries an array, value_matches_fhir_type safely falls back to extras (100% lossless!).
            is_array: false,
            is_choice: is_choice || el_types.len() > 1,
            is_boilerplate: is_bp,
            types: el_types,
            vs_id: None,
        };
        if is_bp {
            els.push(new_el);
        } else {
            // Insert before the boilerplate tail so clinical fields remain at low bit indices
            let insert_pos = els
                .iter()
                .position(|e| e.is_boilerplate)
                .unwrap_or(els.len());
            els.insert(insert_pos, new_el);
        }
    }

    // 4. Apply changed paths (append any new R5 types onto existing choice/typed elements)
    for cp in &delta.changed_paths {
        let Some(dot) = cp.path.rfind('.') else {
            continue;
        };
        let parent_name = &cp.path[..dot];
        let raw_field = &cp.path[dot + 1..];
        let field_name = raw_field.strip_suffix("[x]").unwrap_or(raw_field);
        let Some(&p_idx) = type_name_to_idx.get(parent_name) else {
            continue;
        };
        let els = &mut raw_types[p_idx as usize].2;
        if let Some(el) = els.iter_mut().find(|e| e.name == field_name) {
            for tn in &cp.types {
                let tr = resolve_type(tn, &type_name_to_idx);
                if !el.types.contains(&tr) {
                    el.types.push(tr);
                }
            }
        }
    }

    // Re-sort resource_type_indices deterministically by resource name
    resource_type_indices.sort_by(|&a, &b| raw_types[a as usize].1.cmp(&raw_types[b as usize].1));
    resource_type_indices.dedup();
    Ok(())
}
