//! Hook 1 (`InsuranceInvariantHook`) for `insurance-card` v3:
//!
//! - **Dual-Mode Contract:**
//!   1. **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-insurance-card-bundle`):
//!      - Enforces strict closed-profile validation (rejecting all 10 negative fixtures and
//!        all invalid dates/statuses/lastUpdated/mismatched costs/duplicate keys/primitive exts).
//!      - Canonicalizes entry order `[Patient, Organization, Coverage, RelatedPerson?, Practitioner?,
//!        InsurancePlan?]` and `urn:uuid:` / `Type/id` references to `resource:0..N-1` when needed.
//!      - Exact-match strips profile-fixed invariants, duplicate `Coverage`/`InsurancePlan` headers,
//!        deterministic `Coverage.costToBeneficiary` elision from `InsurancePlan`, and projects
//!        matching 4-level `plan[0].{generalCost[], specificCost[].benefit[].cost[]}` subtrees into
//!        ONE flat 1-level `cost[]` table so `shc2-fhir-engine`'s `minLen >= 8` nested columnarizer
//!        compresses the entire cost-sharing table automatically (100% open-world fallback for
//!        custom CodeableConcepts, non-default categories, or unexpected extensions!).
//!   2. **Open-World Lossless Mode** (`Bundle.meta.profile` does NOT declare
//!      `shc2-insurance-card-bundle`):
//!      - Zero closed-profile rejections, zero coercion, zero reordering, 100% bit-for-bit
//!        lossless round-trip for real upstream CARIN C4DIC 1.1 / 2.0 SBC bundles!

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

pub const SHC2_INS_BUNDLE_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle";
const SHC2_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/";
const C4DIC_PROF: &str = "http://hl7.org/fhir/us/insurance-card/StructureDefinition/";

const EXT_C4DIC_COST_STRING: &str =
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension";
const EXT_C4DIC_ADDL_INFO: &str =
    "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension";
const DEFAULT_MEMBER_ID_SYS: &str = "https://lab.smarthealth.cards/sid/member-id";

const CS_COPAY_TYPE: &str = "http://terminology.hl7.org/CodeSystem/coverage-copay-type";
const CS_C4DIC_COPAY: &str =
    "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS";
const CS_C4DIC_ID: &str =
    "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType";
const CS_USDF_TIER: &str =
    "http://hl7.org/fhir/us/davinci-drug-formulary/CodeSystem/usdf-DrugTierCS-TEMPORARY-TRIAL-USE";
const CS_BENEFIT_TYPE: &str =
    "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-type";
const CS_BENEFIT_CAT: &str =
    "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-category";
const CS_COST_KIND: &str = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-cost-kind";
const CS_PLAN_TYPE: &str = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-plan-type";
const CS_APPLICABILITY: &str = "http://terminology.hl7.org/CodeSystem/applicability";
const CS_V2_0203: &str = "http://terminology.hl7.org/CodeSystem/v2-0203";
const CS_ORG_TYPE: &str = "http://terminology.hl7.org/CodeSystem/organization-type";
const CS_V3_ACT: &str = "http://terminology.hl7.org/CodeSystem/v3-ActCode";
const CS_ISO_4217: &str = "urn:iso:std:iso:4217";
const CS_UCUM: &str = "http://unitsofmeasure.org";

// ---------------------------------------------------------------------------
// JSON Helpers (order-insensitive equality + exact decimal formatting)
// ---------------------------------------------------------------------------

fn js(s: &str) -> JsonValue {
    JsonValue::String(String::from(s))
}

fn jobj(pairs: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        pairs
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn jcoding(system: &str, code: &str, display: Option<&str>) -> JsonValue {
    let mut fields = vec![("system", js(system)), ("code", js(code))];
    if let Some(d) = display {
        fields.push(("display", js(d)));
    }
    jobj(fields)
}

fn jref(r: &str) -> JsonValue {
    jobj(vec![("reference", js(r))])
}

pub fn json_eq(a: &JsonValue, b: &JsonValue) -> bool {
    match (a, b) {
        (JsonValue::Null, JsonValue::Null) => true,
        (JsonValue::Bool(x), JsonValue::Bool(y)) => x == y,
        (JsonValue::Number(x), JsonValue::Number(y)) => x == y,
        (JsonValue::String(x), JsonValue::String(y)) => x == y,
        (JsonValue::Array(x), JsonValue::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(u, v)| json_eq(u, v))
        }
        (JsonValue::Object(x), JsonValue::Object(y)) => {
            if x.len() != y.len() {
                return false;
            }
            for (k, v) in x {
                match y.iter().find(|(yk, _)| yk == k) {
                    Some((_, yv)) => {
                        if !json_eq(v, yv) {
                            return false;
                        }
                    }
                    None => return false,
                }
            }
            true
        }
        _ => false,
    }
}

fn obj_is_empty(v: &JsonValue) -> bool {
    v.as_object().is_some_and(|o| o.is_empty())
}

/// Exact integer-only dollar formatting (zero floats): `"25"` -> `"$25"`, `"20.5"` -> `"$20.50"`, `"0.99"` -> `"$0.99"`.
fn fmt_dollar_str(num_str: &str) -> String {
    let mut parts = num_str.splitn(2, '.');
    let whole = parts.next().unwrap_or("0");
    let frac = parts.next().unwrap_or("");
    if frac.is_empty() {
        return format!("${whole}");
    }
    let fbytes = frac.as_bytes();
    let d1 = fbytes.first().copied().filter(|b| b.is_ascii_digit()).unwrap_or(b'0') - b'0';
    let d2 = fbytes.get(1).copied().filter(|b| b.is_ascii_digit()).unwrap_or(b'0') - b'0';
    let cents = (d1 as u32) * 10 + (d2 as u32);
    if cents == 0 {
        format!("${whole}")
    } else {
        format!("${whole}.{cents:02}")
    }
}

fn is_closed_ins_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|u| u.as_str() == Some(SHC2_INS_BUNDLE_PROFILE))
        })
}

fn ins_profiles_for_rt(rt: &str) -> Option<Vec<String>> {
    match rt {
        "Patient" => Some(vec![
            format!("{SHC2_PROF}shc2-insurance-card-patient"),
            format!("{C4DIC_PROF}C4DIC-Patient"),
        ]),
        "Organization" => Some(vec![
            format!("{SHC2_PROF}shc2-insurance-card-organization"),
            format!("{C4DIC_PROF}C4DIC-Organization"),
        ]),
        "Coverage" => Some(vec![
            format!("{SHC2_PROF}shc2-insurance-card-coverage"),
            format!("{C4DIC_PROF}C4DIC-Coverage"),
        ]),
        "RelatedPerson" => Some(vec![format!("{SHC2_PROF}shc2-insurance-card-subscriber")]),
        "Practitioner" => Some(vec![format!("{SHC2_PROF}shc2-insurance-card-pcp")]),
        "InsurancePlan" => Some(vec![format!("{SHC2_PROF}shc2-insurance-card-plan")]),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Domain Tables (Benefit Types, Plan Types, Network Tiers, Cost Kinds)
// ---------------------------------------------------------------------------

struct BenefitMeta {
    slug: &'static str,
    disp: &'static str,
    is_limit: bool,
    cat: &'static str,
    ord: usize,
}

const BENEFIT_TABLE: &[BenefitMeta] = &[
    BenefitMeta { slug: "pcp", disp: "Primary Care Visit", is_limit: false, cat: "medical", ord: 0 },
    BenefitMeta { slug: "specialist", disp: "Specialist Visit", is_limit: false, cat: "medical", ord: 1 },
    BenefitMeta { slug: "urgent-care", disp: "Urgent Care", is_limit: false, cat: "medical", ord: 2 },
    BenefitMeta { slug: "er", disp: "Emergency Room", is_limit: false, cat: "medical", ord: 3 },
    BenefitMeta { slug: "inpatient", disp: "Inpatient Hospital", is_limit: false, cat: "medical", ord: 4 },
    BenefitMeta { slug: "generic-rx", disp: "Generic Rx", is_limit: false, cat: "pharmacy", ord: 5 },
    BenefitMeta { slug: "preferred-rx", disp: "Preferred Brand Rx", is_limit: false, cat: "pharmacy", ord: 6 },
    BenefitMeta { slug: "specialty-rx", disp: "Specialty Rx", is_limit: false, cat: "pharmacy", ord: 7 },
    BenefitMeta { slug: "preventive", disp: "Preventive Care", is_limit: false, cat: "medical", ord: 8 },
    BenefitMeta { slug: "mental-health", disp: "Mental Health", is_limit: false, cat: "medical", ord: 9 },
    BenefitMeta { slug: "deductible-ind", disp: "Individual Deductible", is_limit: true, cat: "medical", ord: 10 },
    BenefitMeta { slug: "deductible-fam", disp: "Family Deductible", is_limit: true, cat: "medical", ord: 11 },
    BenefitMeta { slug: "oop-max-ind", disp: "Individual Out-of-Pocket Maximum", is_limit: true, cat: "medical", ord: 12 },
    BenefitMeta { slug: "oop-max-fam", disp: "Family Out-of-Pocket Maximum", is_limit: true, cat: "medical", ord: 13 },
];

fn find_benefit_meta(slug: &str) -> Option<&'static BenefitMeta> {
    BENEFIT_TABLE.iter().find(|b| b.slug == slug)
}

fn c4dic_coding_for_benefit(slug: &str, net: &str) -> Option<(&'static str, &'static str, Option<&'static str>)> {
    match slug {
        "pcp" => Some((CS_COPAY_TYPE, "gpvisit", Some("GP Office Visit"))),
        "specialist" => Some((CS_COPAY_TYPE, "spvisit", Some("Specialist Office Visit"))),
        "urgent-care" => Some((CS_COPAY_TYPE, "urgentcare", Some("Urgent Care"))),
        "er" => Some((CS_COPAY_TYPE, "emergency", Some("Emergency"))),
        "inpatient" => Some((CS_COPAY_TYPE, "inpthosp", Some("Inpatient Hospital"))),
        "generic-rx" => Some((CS_USDF_TIER, "generic", Some("Generic"))),
        "preferred-rx" => Some((CS_USDF_TIER, "preferred-brand", Some("Preferred Brand"))),
        "specialty-rx" => Some((CS_USDF_TIER, "specialty", Some("Specialty"))),
        "deductible-ind" => match net {
            "in-network" => Some((CS_C4DIC_COPAY, "IndInDed", Some("Individual In Network Deductible"))),
            "out-of-network" => Some((CS_C4DIC_COPAY, "IndOutDed", Some("Invidual Out of Network Deductible"))),
            _ => Some((CS_COPAY_TYPE, "deductible", Some("Deductible"))),
        },
        "deductible-fam" => match net {
            "in-network" => Some((CS_C4DIC_COPAY, "FamInDed", Some("Family In Network Deductible"))),
            "out-of-network" => Some((CS_C4DIC_COPAY, "FamOutDed", Some("Family Out of Network Deductible"))),
            _ => Some((CS_COPAY_TYPE, "deductible", Some("Deductible"))),
        },
        "oop-max-ind" => match net {
            "in-network" => Some((CS_C4DIC_COPAY, "IndInMax", Some("Individual In Network Out of Pocket Maximum"))),
            "out-of-network" => Some((CS_C4DIC_COPAY, "IndOutMax", Some("Individual Out of Network Out of Pocket Maximum"))),
            _ => Some((CS_COPAY_TYPE, "maxoutofpocket", Some("Maximum out of pocket"))),
        },
        "oop-max-fam" => match net {
            "in-network" => Some((CS_C4DIC_COPAY, "FamInMax", Some("Family In Network Out of Pocket Maximum"))),
            "out-of-network" => Some((CS_C4DIC_COPAY, "FamOutMax", Some("Family Out of Network Out of Pocket Maximum"))),
            _ => Some((CS_COPAY_TYPE, "maxoutofpocket", Some("Maximum out of pocket"))),
        },
        _ => None,
    }
}

fn net_disp(net: &str) -> Option<&'static str> {
    match net {
        "in-network" => Some("In Network"),
        "out-of-network" => Some("Out of Network"),
        "other" => Some("Other"),
        _ => None,
    }
}

fn cat_disp(cat: &str) -> Option<&'static str> {
    match cat {
        "medical" => Some("Medical"),
        "pharmacy" => Some("Pharmacy"),
        "other" => Some("Other"),
        _ => None,
    }
}

fn kind_disp_matches(kind: &str, disp: &str) -> bool {
    match kind {
        "copay" => disp == "Copay",
        "coinsurance" => disp == "Coinsurance",
        "deductible-then-coinsurance" => {
            disp == "Deductible then Coinsurance" || disp == "Coinsurance After Deductible"
        }
        "no-charge" => disp == "No Charge",
        "amount" => disp == "Amount",
        "text" => disp == "Text" || disp == "Description",
        _ => false,
    }
}

struct PlanTypeMeta {
    slug: &'static str,
    disp: &'static str,
    act_code: &'static str,
    act_disp: &'static str,
}

const PLAN_TYPE_TABLE: &[PlanTypeMeta] = &[
    PlanTypeMeta { slug: "ppo", disp: "PPO", act_code: "PPO", act_disp: "preferred provider organization policy" },
    PlanTypeMeta { slug: "hmo", disp: "HMO", act_code: "HMO", act_disp: "health maintenance organization policy" },
    PlanTypeMeta { slug: "epo", disp: "EPO", act_code: "EHCPOL", act_disp: "extended healthcare" },
    PlanTypeMeta { slug: "pos", disp: "POS", act_code: "POS", act_disp: "point of service policy" },
    PlanTypeMeta { slug: "hdhp", disp: "HDHP", act_code: "HIP", act_disp: "health insurance plan policy" },
    PlanTypeMeta { slug: "medicare-advantage", disp: "Medicare Advantage", act_code: "MCPOL", act_disp: "managed care policy" },
    PlanTypeMeta { slug: "medicaid", disp: "Medicaid", act_code: "SUBSIDIZ", act_disp: "subsidized health program" },
    PlanTypeMeta { slug: "tricare", disp: "TRICARE", act_code: "MILITARY", act_disp: "military health program" },
    PlanTypeMeta { slug: "dental", disp: "Dental", act_code: "DENTAL", act_disp: "dental care policy" },
    PlanTypeMeta { slug: "vision", disp: "Vision", act_code: "VISPOL", act_disp: "vision care policy" },
];

fn find_plan_type(slug: &str) -> Option<&'static PlanTypeMeta> {
    PLAN_TYPE_TABLE.iter().find(|p| p.slug == slug)
}

fn build_benefit_type_cc(
    slug: &str,
    net: &str,
    include_net: bool,
    custom_cc: Option<&JsonValue>,
) -> JsonValue {
    if let Some(cc) = custom_cc {
        return cc.clone();
    }
    let Some(meta) = find_benefit_meta(slug) else {
        return jobj(vec![("text", js(slug))]);
    };
    let mut codings: Vec<JsonValue> = Vec::new();
    if let Some((sys, code, disp)) = c4dic_coding_for_benefit(slug, net) {
        codings.push(jcoding(sys, code, disp));
    }
    codings.push(jcoding(CS_BENEFIT_TYPE, slug, Some(meta.disp)));
    let txt = if include_net {
        format!("{} ({})", meta.disp, net_disp(net).unwrap_or(net))
    } else {
        String::from(meta.disp)
    };
    jobj(vec![
        ("coding", JsonValue::Array(codings)),
        ("text", js(&txt)),
    ])
}

fn parse_comment_net_note(comment: &str) -> Option<(&'static str, &str)> {
    for (prefix, net) in [
        ("In Network", "in-network"),
        ("Out of Network", "out-of-network"),
        ("Other", "other"),
    ] {
        if let Some(rest) = comment.strip_prefix(prefix) {
            if rest.is_empty() {
                return Some((net, ""));
            }
            if let Some(note) = rest.strip_prefix("; ") {
                return Some((net, note));
            }
            if let Some(note) = rest.strip_prefix(';') {
                return Some((net, note.trim_start()));
            }
        }
    }
    None
}

fn build_cost_to_beneficiary_from_plan(plan_res: &JsonValue) -> Vec<JsonValue> {
    let Some(p0) = plan_res
        .get("plan")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
    else {
        return Vec::new();
    };

    let mut gen_items: Vec<JsonValue> = Vec::new();
    if let Some(gen_arr) = p0.get("generalCost").and_then(|v| v.as_array()) {
        for g in gen_arr {
            let slug = g
                .get("type")
                .and_then(|t| t.get("coding"))
                .and_then(|c| c.as_array())
                .and_then(|a| {
                    a.iter().find(|c| {
                        c.get("system").and_then(|v| v.as_str()) == Some(CS_BENEFIT_TYPE)
                    })
                })
                .and_then(|c| c.get("code"))
                .and_then(|v| v.as_str());
            let comment = g.get("comment").and_then(|v| v.as_str()).unwrap_or("");
            let (net, note) = parse_comment_net_note(comment).unwrap_or(("in-network", ""));
            let val_str = g
                .get("cost")
                .and_then(|c| c.get("value"))
                .and_then(|v| v.as_number_str())
                .unwrap_or("0");
            let type_cc = if let Some(sl) = slug.filter(|s| find_benefit_meta(s).is_some()) {
                build_benefit_type_cc(sl, net, true, None)
            } else {
                g.get("type").cloned().unwrap_or_else(|| jobj(vec![]))
            };
            let value_money = if note.is_empty() {
                jobj(vec![
                    ("value", JsonValue::Number(String::from(val_str))),
                    ("currency", js("USD")),
                ])
            } else {
                jobj(vec![(
                    "extension",
                    JsonValue::Array(vec![jobj(vec![
                        ("url", js(EXT_C4DIC_COST_STRING)),
                        ("valueString", js(&format!("{}; {note}", fmt_dollar_str(val_str)))),
                    ])]),
                )])
            };
            gen_items.push(jobj(vec![("type", type_cc), ("valueMoney", value_money)]));
        }
    }

    let mut spec_items: Vec<(usize, JsonValue)> = Vec::new();
    if let Some(sc_arr) = p0.get("specificCost").and_then(|v| v.as_array()) {
        for sc in sc_arr {
            let Some(bens) = sc.get("benefit").and_then(|v| v.as_array()) else {
                continue;
            };
            for ben in bens {
                let slug = ben
                    .get("type")
                    .and_then(|t| t.get("coding"))
                    .and_then(|c| c.as_array())
                    .and_then(|a| {
                        a.iter().find(|c| {
                            c.get("system").and_then(|v| v.as_str()) == Some(CS_BENEFIT_TYPE)
                        })
                    })
                    .and_then(|c| c.get("code"))
                    .and_then(|v| v.as_str());
                let meta = slug.and_then(find_benefit_meta);
                let custom_cc = if meta.is_some() {
                    None
                } else {
                    ben.get("type")
                };
                let ord = meta.map(|m| m.ord).unwrap_or(99);
                let Some(costs) = ben.get("cost").and_then(|v| v.as_array()) else {
                    continue;
                };
                for c in costs {
                    let kind = c
                        .get("type")
                        .and_then(|t| t.get("coding"))
                        .and_then(|a| a.as_array())
                        .and_then(|a| a.first())
                        .and_then(|x| x.get("code"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("amount");
                    let net = c
                        .get("applicability")
                        .and_then(|a| a.get("coding"))
                        .and_then(|a| a.as_array())
                        .and_then(|a| a.first())
                        .and_then(|x| x.get("code"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("in-network");
                    let note = c
                        .get("qualifiers")
                        .and_then(|q| q.as_array())
                        .and_then(|a| a.first())
                        .and_then(|q0| q0.get("text"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let val_str = c
                        .get("value")
                        .and_then(|v| v.get("value"))
                        .and_then(|v| v.as_number_str())
                        .unwrap_or("0");
                    let type_cc = build_benefit_type_cc(slug.unwrap_or(""), net, false, custom_cc);
                    let value_money = if (kind == "copay" || kind == "amount") && note.is_empty() {
                        jobj(vec![
                            ("value", JsonValue::Number(String::from(val_str))),
                            ("currency", js("USD")),
                        ])
                    } else {
                        let mut s = if kind == "text" {
                            String::from(note)
                        } else {
                            let base = match kind {
                                "copay" => format!("{} copay", fmt_dollar_str(val_str)),
                                "amount" => fmt_dollar_str(val_str),
                                "no-charge" => String::from("$0 (No charge)"),
                                "coinsurance" => format!("{val_str}% coinsurance"),
                                _ => format!("{val_str}% after deductible"),
                            };
                            if note.is_empty() {
                                base
                            } else {
                                format!("{base}; {note}")
                            }
                        };
                        if kind == "text" {
                            // already set
                            let _ = &mut s;
                        }
                        jobj(vec![(
                            "extension",
                            JsonValue::Array(vec![jobj(vec![
                                ("url", js(EXT_C4DIC_COST_STRING)),
                                ("valueString", js(&s)),
                            ])]),
                        )])
                    };
                    spec_items.push((ord, jobj(vec![("type", type_cc), ("valueMoney", value_money)])));
                }
            }
        }
    }

    spec_items.sort_by_key(|(ord, _)| *ord);
    let mut out: Vec<JsonValue> = Vec::with_capacity(spec_items.len() + gen_items.len());
    for (ord, item) in spec_items.iter() {
        if *ord < 99 {
            out.push(item.clone());
        }
    }
    out.extend(gen_items);
    for (ord, item) in spec_items.into_iter() {
        if ord >= 99 {
            out.push(item);
        }
    }
    out
}

fn is_multiset_eq(a: &[JsonValue], b: &[JsonValue]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut used = vec![false; b.len()];
    for item in a {
        let mut found = false;
        for (j, cand) in b.iter().enumerate() {
            if !used[j] && json_eq(item, cand) {
                used[j] = true;
                found = true;
                break;
            }
        }
        if !found {
            return false;
        }
    }
    true
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Validation (Enforces ALL 10 Negative Fixtures + Rules)
// ---------------------------------------------------------------------------

fn check_no_dup_prim_ctrl(v: &JsonValue, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::String(s) => {
            if s.bytes().any(|b| b < 0x20 || b == 0x7f) {
                return Err(EngineError::Malformed(
                    "ASCII control characters are forbidden in closed insurance-card profile",
                ));
            }
        }
        JsonValue::Array(arr) => {
            for item in arr {
                check_no_dup_prim_ctrl(item, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (i, (k, val)) in entries.iter().enumerate() {
                if k.starts_with('_') {
                    return Err(EngineError::Malformed(
                        "primitive extensions (_*) are forbidden in closed insurance-card profile",
                    ));
                }
                for (prev_k, _) in &entries[..i] {
                    if prev_k == k {
                        return Err(EngineError::Malformed("duplicate JSON object key"));
                    }
                }
                check_no_dup_prim_ctrl(val, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn is_valid_calendar_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let parse_num = |sl: &[u8]| -> Option<u32> {
        let mut acc = 0u32;
        for &c in sl {
            if !c.is_ascii_digit() {
                return None;
            }
            acc = acc * 10 + (c - b'0') as u32;
        }
        Some(acc)
    };
    let (Some(y), Some(m), Some(d)) = (
        parse_num(&b[0..4]),
        parse_num(&b[5..7]),
        parse_num(&b[8..10]),
    ) else {
        return false;
    };
    if !(1..=12).contains(&m) || d == 0 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
    let max_d = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if leap { 29 } else { 28 },
        _ => return false,
    };
    d <= max_d
}

fn check_ins_extensions_walk(
    v: &JsonValue,
    rt: &str,
    path_key: &str,
    depth: usize,
) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_ins_extensions_walk(item, rt, path_key, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (k, val) in entries {
                if k == "contained" {
                    return Err(EngineError::Malformed(
                        "contained resources are forbidden in closed insurance-card profile",
                    ));
                }
                if k == "modifierExtension" {
                    return Err(EngineError::Malformed(
                        "modifierExtension is forbidden in closed insurance-card profile",
                    ));
                }
                if k == "extension" {
                    let Some(exts) = val.as_array() else {
                        return Err(EngineError::Malformed("extension must be an array"));
                    };
                    for ext in exts {
                        let url = ext
                            .get("url")
                            .and_then(|u| u.as_str())
                            .ok_or(EngineError::Malformed("extension missing url"))?;
                        let allowed = match (rt, path_key) {
                            ("Coverage", "root") => url == EXT_C4DIC_ADDL_INFO,
                            ("Coverage", "valueMoney") => url == EXT_C4DIC_COST_STRING,
                            _ => false,
                        };
                        if !allowed {
                            return Err(EngineError::Malformed(
                                "unauthorized extension in closed insurance-card profile",
                            ));
                        }
                    }
                } else {
                    check_ins_extensions_walk(val, rt, k, depth + 1)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn check_refs_walk(v: &JsonValue, valid_targets: &BTreeSet<String>, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_refs_walk(item, valid_targets, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (k, val) in entries {
                if k == "reference" {
                    if let Some(r) = val.as_str() {
                        if !valid_targets.contains(r) {
                            return Err(EngineError::Malformed(
                                "dangling internal reference in closed insurance-card bundle",
                            ));
                        }
                    } else {
                        check_refs_walk(val, valid_targets, depth + 1)?;
                    }
                } else {
                    check_refs_walk(val, valid_targets, depth + 1)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn validate_closed_ins_bundle(bundle: &JsonValue) -> Result<()> {
    check_no_dup_prim_ctrl(bundle, 0)?;

    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed(
            "closed insurance-card Bundle.type must be \"collection\"",
        ));
    }

    if let Some(meta) = bundle.get("meta").and_then(|m| m.as_object()) {
        for (k, _) in meta {
            if k != "profile" {
                return Err(EngineError::Malformed(
                    "Bundle.meta only allows profile in closed insurance-card profile",
                ));
            }
        }
    }

    let entries = bundle
        .get("entry")
        .and_then(|e| e.as_array())
        .ok_or(EngineError::Malformed("Bundle.entry must be an array"))?;
    if entries.is_empty() {
        return Err(EngineError::Malformed("Bundle.entry cannot be empty"));
    }

    let mut valid_targets: BTreeSet<String> = BTreeSet::new();
    let mut full_urls: BTreeSet<String> = BTreeSet::new();

    let mut pat_res: Option<&JsonValue> = None;
    let mut org_res: Option<&JsonValue> = None;
    let mut cov_res: Option<&JsonValue> = None;
    let mut plan_res: Option<&JsonValue> = None;
    let mut n_rp = 0usize;
    let mut n_pract = 0usize;

    for entry in entries {
        let full_url = entry
            .get("fullUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or(EngineError::Malformed("Bundle.entry missing fullUrl"))?;
        if !full_urls.insert(String::from(full_url)) {
            return Err(EngineError::Malformed("duplicate Bundle.entry.fullUrl"));
        }
        valid_targets.insert(String::from(full_url));

        let res = entry
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("resource missing resourceType"))?;
        if let Some(id) = res.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                valid_targets.insert(format!("{rt}/{id}"));
            }
        }

        match rt {
            "Patient" => {
                if pat_res.is_some() {
                    return Err(EngineError::Malformed(
                        "closed insurance-card bundle allows at most 1 Patient",
                    ));
                }
                pat_res = Some(res);
            }
            "Organization" => {
                if org_res.is_some() {
                    return Err(EngineError::Malformed(
                        "closed insurance-card bundle allows at most 1 Organization",
                    ));
                }
                org_res = Some(res);
            }
            "Coverage" => {
                if cov_res.is_some() {
                    return Err(EngineError::Malformed(
                        "closed insurance-card bundle allows at most 1 Coverage",
                    ));
                }
                cov_res = Some(res);
            }
            "RelatedPerson" => {
                n_rp += 1;
                if n_rp > 1 {
                    return Err(EngineError::Malformed(
                        "closed insurance-card bundle allows at most 1 RelatedPerson",
                    ));
                }
            }
            "Practitioner" => {
                n_pract += 1;
                if n_pract > 1 {
                    return Err(EngineError::Malformed(
                        "closed insurance-card bundle allows at most 1 Practitioner",
                    ));
                }
            }
            "InsurancePlan" => {
                if plan_res.is_some() {
                    return Err(EngineError::Malformed(
                        "closed insurance-card bundle allows at most 1 InsurancePlan",
                    ));
                }
                plan_res = Some(res);
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in closed insurance-card profile",
                ));
            }
        }

        check_ins_extensions_walk(res, rt, "root", 0)?;
    }

    let pat = pat_res.ok_or(EngineError::Malformed("missing Patient entry"))?;
    let org = org_res.ok_or(EngineError::Malformed("missing Organization entry"))?;
    let cov = cov_res.ok_or(EngineError::Malformed("missing Coverage entry"))?;

    // Patient rules
    if pat.get("telecom").is_some() {
        return Err(EngineError::Malformed(
            "Patient.telecom is forbidden in closed insurance-card profile",
        ));
    }
    if let Some(bd) = pat.get("birthDate").and_then(|v| v.as_str()) {
        if !is_valid_calendar_date(bd) {
            return Err(EngineError::Malformed("invalid Patient.birthDate"));
        }
    }

    // C4DIC meta.lastUpdated required & uniform across Patient, Organization, Coverage
    let pat_lu = pat
        .get("meta")
        .and_then(|m| m.get("lastUpdated"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or(EngineError::Malformed("Patient.meta.lastUpdated is required"))?;
    let org_lu = org
        .get("meta")
        .and_then(|m| m.get("lastUpdated"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or(EngineError::Malformed("Organization.meta.lastUpdated is required"))?;
    let cov_lu = cov
        .get("meta")
        .and_then(|m| m.get("lastUpdated"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or(EngineError::Malformed("Coverage.meta.lastUpdated is required"))?;
    if org_lu != pat_lu || cov_lu != pat_lu {
        return Err(EngineError::Malformed(
            "meta.lastUpdated must match across Patient, Organization, and Coverage",
        ));
    }

    // Coverage status & period
    let status = cov
        .get("status")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed("Coverage.status is required"))?;
    if !matches!(status, "active" | "cancelled" | "draft") {
        return Err(EngineError::Malformed(
            "Coverage.status must be active, cancelled, or draft",
        ));
    }
    if let Some(per) = cov.get("period") {
        let start = per.get("start").and_then(|v| v.as_str());
        let end = per.get("end").and_then(|v| v.as_str());
        if let Some(st) = start {
            if !is_valid_calendar_date(st) {
                return Err(EngineError::Malformed("invalid Coverage.period.start"));
            }
        }
        if let Some(en) = end {
            if !is_valid_calendar_date(en) {
                return Err(EngineError::Malformed("invalid Coverage.period.end"));
            }
            if let Some(st) = start {
                if en < st {
                    return Err(EngineError::Malformed("Coverage.period.end < start"));
                }
            }
        }
    }

    // Coverage.costToBeneficiary requires matching InsurancePlan!
    if let Some(ctb) = cov.get("costToBeneficiary").and_then(|v| v.as_array()) {
        if !ctb.is_empty() {
            let plan = plan_res.ok_or(EngineError::Malformed(
                "Coverage.costToBeneficiary requires InsurancePlan entry",
            ))?;
            let derived = build_cost_to_beneficiary_from_plan(plan);
            if !is_multiset_eq(ctb, &derived) {
                return Err(EngineError::Malformed(
                    "Coverage.costToBeneficiary does not match InsurancePlan costs",
                ));
            }
        }
    }

    // All internal references must resolve
    for entry in entries {
        if let Some(res) = entry.get("resource") {
            check_refs_walk(res, &valid_targets, 0)?;
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Canonical Entry Order & Reference Normalization (Closed-Profile Mode Only)
// ---------------------------------------------------------------------------

fn rt_canonical_rank(rt: &str) -> usize {
    match rt {
        "Patient" => 0,
        "Organization" => 1,
        "Coverage" => 2,
        "RelatedPerson" => 3,
        "Practitioner" => 4,
        "InsurancePlan" => 5,
        _ => 99,
    }
}

fn rewrite_refs_with_map(v: &mut JsonValue, map: &BTreeMap<String, String>) {
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                rewrite_refs_with_map(item, map);
            }
        }
        JsonValue::Object(entries) => {
            for (k, val) in entries.iter_mut() {
                if k == "reference" {
                    if let JsonValue::String(s) = val {
                        if let Some(new_ref) = map.get(s.as_str()) {
                            *s = new_ref.clone();
                        }
                    } else {
                        rewrite_refs_with_map(val, map);
                    }
                } else {
                    rewrite_refs_with_map(val, map);
                }
            }
        }
        _ => {}
    }
}

fn canonicalize_closed_entries_and_refs(bundle: &mut JsonValue) {
    let Some(entries) = bundle.get("entry").and_then(|v| v.as_array()) else {
        return;
    };

    let already_canonical_order = entries
        .windows(2)
        .all(|w| {
            let r0 = w[0]
                .get("resource")
                .and_then(|r| r.get("resourceType"))
                .and_then(|v| v.as_str())
                .map(rt_canonical_rank)
                .unwrap_or(99);
            let r1 = w[1]
                .get("resource")
                .and_then(|r| r.get("resourceType"))
                .and_then(|v| v.as_str())
                .map(rt_canonical_rank)
                .unwrap_or(99);
            r0 <= r1
        });
    let already_canonical_urls = entries.iter().enumerate().all(|(i, e)| {
        let exp_fu = format!("resource:{i}");
        let exp_id = i.to_string();
        e.get("fullUrl").and_then(|v| v.as_str()) == Some(exp_fu.as_str())
            && e.get("resource")
                .and_then(|r| r.get("id"))
                .and_then(|v| v.as_str())
                == Some(exp_id.as_str())
    });

    if already_canonical_order && already_canonical_urls {
        return;
    }

    let mut sorted = entries.to_vec();
    sorted.sort_by_key(|e| {
        e.get("resource")
            .and_then(|r| r.get("resourceType"))
            .and_then(|v| v.as_str())
            .map(rt_canonical_rank)
            .unwrap_or(99)
    });

    let mut ref_map: BTreeMap<String, String> = BTreeMap::new();
    for (i, e) in sorted.iter().enumerate() {
        let target = format!("resource:{i}");
        if let Some(fu) = e.get("fullUrl").and_then(|v| v.as_str()) {
            ref_map.insert(String::from(fu), target.clone());
        }
        if let Some(res) = e.get("resource") {
            if let (Some(rt), Some(id)) = (
                res.get("resourceType").and_then(|v| v.as_str()),
                res.get("id").and_then(|v| v.as_str()),
            ) {
                ref_map.insert(format!("{rt}/{id}"), target);
            }
        }
    }

    for (i, e) in sorted.iter_mut().enumerate() {
        e.obj_set(String::from("fullUrl"), js(&format!("resource:{i}")));
        if let Some(res) = e.get_mut("resource") {
            res.obj_set(String::from("id"), js(&i.to_string()));
            rewrite_refs_with_map(res, &ref_map);
        }
    }

    bundle.obj_set(String::from("entry"), JsonValue::Array(sorted));
}

// ---------------------------------------------------------------------------
// Open-World Marker Escaping (0 bytes on closed-profile & meta-bearing OOD)
// ---------------------------------------------------------------------------

fn strip_open_world(bundle: &JsonValue) -> JsonValue {
    let mut b = bundle.clone();
    if b.get("meta").is_none() {
        b.obj_set(String::from("meta"), jobj(vec![("versionId", js("@ow"))]));
    } else if let Some(meta) = b.get_mut("meta") {
        if let Some(JsonValue::String(vid)) = meta.get_mut("versionId") {
            if vid.starts_with("@ow") || vid.starts_with("@@") {
                vid.insert(0, '@');
            }
        }
    }
    b
}

fn hydrate_open_world(lean: &JsonValue) -> JsonValue {
    let mut b = lean.clone();
    if let Some(meta) = b.get("meta") {
        if json_eq(meta, &jobj(vec![("versionId", js("@ow"))])) {
            b.obj_remove("meta");
            return b;
        }
    }
    if let Some(meta) = b.get_mut("meta") {
        if let Some(JsonValue::String(vid)) = meta.get_mut("versionId") {
            if vid.starts_with("@@ow") || vid.starts_with("@@@") {
                vid.remove(0);
            }
        }
    }
    b
}

// ---------------------------------------------------------------------------
// InsuranceInvariantHook Implementation
// ---------------------------------------------------------------------------

pub struct InsuranceInvariantHook;

impl InvariantHook for InsuranceInvariantHook {
    fn id(&self) -> &'static str {
        "insurance-card-v3-flattuple"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        if !is_closed_ins_bundle(bundle) {
            return Ok(strip_open_world(bundle));
        }

        // Strict closed-profile validation (rejects all 10 negative fixtures!)
        validate_closed_ins_bundle(bundle)?;

        let mut b = bundle.clone();
        canonicalize_closed_entries_and_refs(&mut b);

        // Strip Bundle-level invariants (presence of Bundle.meta distinguishes open-world on decode!)
        b.obj_remove("meta");
        if b.get("type").and_then(|v| v.as_str()) == Some("collection") {
            b.obj_remove("type");
        }
        let b_ts = b.get("timestamp").and_then(|v| v.as_str()).map(String::from);

        // Read coverage period start for default meta.lastUpdated
        let cov_period_start = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.get(2))
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("period"))
            .and_then(|p| p.get("start"))
            .and_then(|v| v.as_str())
            .map(String::from);
        let default_last_upd = b_ts
            .clone()
            .or_else(|| cov_period_start.map(|s| format!("{s}T00:00:00Z")));

        // Locate InsurancePlan index (if any)
        let plan_idx = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| {
                a.iter().position(|e| {
                    e.get("resource")
                        .and_then(|r| r.get("resourceType"))
                        .and_then(|v| v.as_str())
                        == Some("InsurancePlan")
                })
            });

        // 1. Elide redundant Coverage.costToBeneficiary when derivable from InsurancePlan
        if let Some(pi) = plan_idx {
            let plan_snap = b
                .get("entry")
                .and_then(|v| v.as_array())
                .and_then(|a| a.get(pi))
                .and_then(|e| e.get("resource"))
                .cloned();
            if let Some(plan_res) = plan_snap {
                let derived_sg = build_cost_to_beneficiary_from_plan(&plan_res);
                let n_gen = plan_res
                    .get("plan")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|p0| p0.get("generalCost"))
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                let derived_gs = if n_gen > 0 && n_gen <= derived_sg.len() {
                    let split = derived_sg.len() - n_gen;
                    let mut v = Vec::with_capacity(derived_sg.len());
                    v.extend_from_slice(&derived_sg[split..]);
                    v.extend_from_slice(&derived_sg[..split]);
                    v
                } else {
                    derived_sg.clone()
                };

                if let Some(cov) = b
                    .get_mut("entry")
                    .and_then(|v| v.as_array_mut())
                    .and_then(|a| a.get_mut(2))
                    .and_then(|e| e.get_mut("resource"))
                {
                    if let Some(ctb) = cov.get("costToBeneficiary").and_then(|v| v.as_array()) {
                        if json_eq(
                            &JsonValue::Array(ctb.to_vec()),
                            &JsonValue::Array(derived_sg.clone()),
                        ) {
                            cov.obj_remove("costToBeneficiary");
                        } else if json_eq(
                            &JsonValue::Array(ctb.to_vec()),
                            &JsonValue::Array(derived_gs),
                        ) {
                            cov.obj_set(
                                String::from("costToBeneficiary"),
                                JsonValue::Array(vec![jobj(vec![(
                                    "type",
                                    jobj(vec![("text", js("@order:gs"))]),
                                )])]),
                            );
                        } else if is_multiset_eq(ctb, &derived_sg) {
                            // Canonicalize reversed/permuted closed-profile costToBeneficiary
                            cov.obj_remove("costToBeneficiary");
                        }
                    }
                }
            }
        }

        // 2. Strip duplicate Coverage -> InsurancePlan headers & fixed USD/% units
        let cov_snap = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.get(2))
            .and_then(|e| e.get("resource"))
            .cloned();
        let pat_snap = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("resource"))
            .cloned();

        if let (Some(cov), Some(pi)) = (cov_snap.as_ref(), plan_idx) {
            let plan_class_val = cov
                .get("class")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter().find(|c| {
                        c.get("type")
                            .and_then(|t| t.get("coding"))
                            .and_then(|a| a.as_array())
                            .and_then(|a| a.first())
                            .and_then(|x| x.get("code"))
                            .and_then(|v| v.as_str())
                            == Some("plan")
                    })
                })
                .and_then(|c| c.get("value"))
                .and_then(|v| v.as_str())
                .map(String::from);
            let grp_class_val = cov
                .get("class")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter().find(|c| {
                        c.get("type")
                            .and_then(|t| t.get("coding"))
                            .and_then(|a| a.as_array())
                            .and_then(|a| a.first())
                            .and_then(|x| x.get("code"))
                            .and_then(|v| v.as_str())
                            == Some("group")
                    })
                })
                .and_then(|c| c.get("value"))
                .and_then(|v| v.as_str())
                .map(String::from);

            if let Some(plan_res) = b
                .get_mut("entry")
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.get_mut(pi))
                .and_then(|e| e.get_mut("resource"))
            {
                if let Some(cov_type) = cov.get("type") {
                    if plan_res
                        .get("type")
                        .is_some_and(|t| json_eq(t, &JsonValue::Array(vec![cov_type.clone()])))
                    {
                        plan_res.obj_remove("type");
                    }
                }
                if let Some(pv) = plan_class_val.as_deref() {
                    if plan_res.get("name").and_then(|v| v.as_str()) == Some(pv) {
                        plan_res.obj_remove("name");
                    }
                }
                if let Some(cov_per) = cov.get("period") {
                    if plan_res.get("period").is_some_and(|p| json_eq(p, cov_per)) {
                        plan_res.obj_remove("period");
                    }
                }
                if let Some(p0) = plan_res
                    .get_mut("plan")
                    .and_then(|v| v.as_array_mut())
                    .and_then(|a| a.first_mut())
                {
                    if let Some(gv) = grp_class_val.as_deref() {
                        if p0.get("identifier").is_some_and(|id| {
                            json_eq(id, &JsonValue::Array(vec![jobj(vec![("value", js(gv))])]))
                        }) {
                            p0.obj_remove("identifier");
                        }
                    }
                    if let Some(cov_type) = cov.get("type") {
                        if p0.get("type").is_some_and(|t| json_eq(t, cov_type)) {
                            p0.obj_remove("type");
                        }
                    }
                    if let Some(gens) = p0.get_mut("generalCost").and_then(|v| v.as_array_mut()) {
                        for g in gens.iter_mut() {
                            if let Some(cost) = g.get_mut("cost") {
                                if cost.get("currency").and_then(|v| v.as_str()) == Some("USD") {
                                    cost.obj_remove("currency");
                                }
                            }
                        }
                    }
                    if let Some(scs) = p0.get_mut("specificCost").and_then(|v| v.as_array_mut()) {
                        for sc in scs.iter_mut() {
                            if let Some(bens) =
                                sc.get_mut("benefit").and_then(|v| v.as_array_mut())
                            {
                                for ben in bens.iter_mut() {
                                    if let Some(costs) =
                                        ben.get_mut("cost").and_then(|v| v.as_array_mut())
                                    {
                                        for c in costs.iter_mut() {
                                            if let Some(val) = c.get_mut("value") {
                                                let u = val.get("unit").and_then(|v| v.as_str());
                                                let s = val.get("system").and_then(|v| v.as_str());
                                                let cd = val.get("code").and_then(|v| v.as_str());
                                                if (u == Some("USD")
                                                    && s == Some(CS_ISO_4217)
                                                    && cd == Some("USD"))
                                                    || (u == Some("%")
                                                        && s == Some(CS_UCUM)
                                                        && cd == Some("%"))
                                                {
                                                    val.obj_remove("unit");
                                                    val.obj_remove("system");
                                                    val.obj_remove("code");
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 3. Strip duplicate Patient/Coverage member identifier
        if let (Some(pat), Some(cov)) = (pat_snap.as_ref(), cov_snap.as_ref()) {
            let pat_id0 = pat
                .get("identifier")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first());
            let cov_ids = cov.get("identifier").and_then(|v| v.as_array());
            if let (Some(pid0), Some(cids)) = (pat_id0, cov_ids) {
                if cids.len() == 1 {
                    let mut exp_cid = pid0.clone();
                    exp_cid.obj_set(String::from("assigner"), jref("resource:1"));
                    if json_eq(&cids[0], &exp_cid) {
                        if let Some(cov_mut) = b
                            .get_mut("entry")
                            .and_then(|v| v.as_array_mut())
                            .and_then(|a| a.get_mut(2))
                            .and_then(|e| e.get_mut("resource"))
                        {
                            cov_mut.obj_remove("identifier");
                        }
                    }
                }
            }
        }

        // 4. Per-resource fixed profiles, IDs, lastUpdated, statuses, defaults, and plan-type collapse
        if let Some(entries_mut) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
            for (i, entry) in entries_mut.iter_mut().enumerate() {
                let Some(r) = entry.get_mut("resource") else {
                    continue;
                };
                let rt = r
                    .get("resourceType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();

                if r.get("id").and_then(|v| v.as_str()) == Some(i.to_string().as_str()) {
                    r.obj_remove("id");
                }
                if let Some(exp_profs) = ins_profiles_for_rt(&rt) {
                    let exp_arr =
                        JsonValue::Array(exp_profs.iter().map(|p| js(p)).collect());
                    if let Some(meta) = r.get_mut("meta") {
                        if meta.get("profile").is_some_and(|p| json_eq(p, &exp_arr)) {
                            meta.obj_remove("profile");
                        }
                        if let Some(dlu) = default_last_upd.as_deref() {
                            if meta.get("lastUpdated").and_then(|v| v.as_str()) == Some(dlu) {
                                meta.obj_remove("lastUpdated");
                            }
                        }
                    }
                    if r.get("meta").is_some_and(obj_is_empty) {
                        r.obj_remove("meta");
                    }
                }

                match rt.as_str() {
                    "Patient" => {
                        if let Some(ids) = r.get_mut("identifier").and_then(|v| v.as_array_mut()) {
                            if let Some(id0) = ids.first_mut() {
                                let exp_type = jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jcoding(
                                        CS_V2_0203,
                                        "MB",
                                        Some("Member Number"),
                                    )]),
                                )]);
                                if id0.get("type").is_some_and(|t| json_eq(t, &exp_type)) {
                                    id0.obj_remove("type");
                                }
                                if id0.get("system").and_then(|v| v.as_str())
                                    == Some(DEFAULT_MEMBER_ID_SYS)
                                {
                                    id0.obj_remove("system");
                                }
                            }
                        }
                    }
                    "Organization" => {
                        if r.get("active").and_then(|v| v.as_bool()) == Some(true) {
                            r.obj_remove("active");
                        }
                        let exp_type = JsonValue::Array(vec![jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(CS_ORG_TYPE, "pay", Some("Payer"))]),
                        )])]);
                        if r.get("type").is_some_and(|t| json_eq(t, &exp_type)) {
                            r.obj_remove("type");
                        }
                        if let Some(ids) = r.get_mut("identifier").and_then(|v| v.as_array_mut()) {
                            if let Some(id0) = ids.first_mut() {
                                let exp_id_type = jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jcoding(
                                        CS_C4DIC_ID,
                                        "payerid",
                                        Some("Payer ID"),
                                    )]),
                                )]);
                                if id0.get("type").is_some_and(|t| json_eq(t, &exp_id_type)) {
                                    id0.obj_remove("type");
                                }
                            }
                        }
                        if let Some(contacts) =
                            r.get_mut("contact").and_then(|v| v.as_array_mut())
                        {
                            for c in contacts.iter_mut() {
                                if let Some(tels) =
                                    c.get_mut("telecom").and_then(|v| v.as_array_mut())
                                {
                                    for t in tels.iter_mut() {
                                        if t.get("use").and_then(|v| v.as_str()) == Some("work") {
                                            t.obj_remove("use");
                                        }
                                    }
                                }
                            }
                        }
                    }
                    "Coverage" => {
                        if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                            r.obj_remove("status");
                        }
                        if r.get("beneficiary")
                            .is_some_and(|b| json_eq(b, &jref("resource:0")))
                        {
                            r.obj_remove("beneficiary");
                        }
                        if r.get("payor")
                            .is_some_and(|p| json_eq(p, &JsonValue::Array(vec![jref("resource:1")])))
                        {
                            r.obj_remove("payor");
                        }
                        // Collapse dual-coding plan type when exact match
                        let collapse_slug = r
                            .get("type")
                            .and_then(|t| t.get("coding"))
                            .and_then(|v| v.as_array())
                            .filter(|arr| arr.len() == 2)
                            .and_then(|arr| {
                                if arr[1].get("system").and_then(|v| v.as_str())
                                    == Some(CS_PLAN_TYPE)
                                {
                                    arr[1].get("code").and_then(|v| v.as_str())
                                } else {
                                    None
                                }
                            })
                            .and_then(find_plan_type)
                            .filter(|pt| {
                                let exp = jobj(vec![
                                    (
                                        "coding",
                                        JsonValue::Array(vec![
                                            jcoding(CS_V3_ACT, pt.act_code, Some(pt.act_disp)),
                                            jcoding(CS_PLAN_TYPE, pt.slug, Some(pt.disp)),
                                        ]),
                                    ),
                                    ("text", js(pt.disp)),
                                ]);
                                r.get("type").is_some_and(|t| json_eq(t, &exp))
                            });
                        if let Some(pt) = collapse_slug {
                            r.obj_set(
                                String::from("type"),
                                jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jcoding(
                                        CS_PLAN_TYPE,
                                        pt.slug,
                                        Some(pt.disp),
                                    )]),
                                )]),
                            );
                        }
                    }
                    "RelatedPerson" => {
                        if r.get("patient")
                            .is_some_and(|p| json_eq(p, &jref("resource:0")))
                        {
                            r.obj_remove("patient");
                        }
                    }
                    "InsurancePlan" => {
                        if r.get("status").and_then(|v| v.as_str()) == Some("active") {
                            r.obj_remove("status");
                        }
                        if r.get("ownedBy")
                            .is_some_and(|o| json_eq(o, &jref("resource:1")))
                        {
                            r.obj_remove("ownedBy");
                        }
                    }
                    _ => {}
                }
            }
        }

        // 5. Canonical Flat-Tuple Projection of 4-level InsurancePlan.plan[0] cost tree
        //    -> ONE 1-level flat `cost[]` table (with 100% open-world fallback for unexpected rows!)
        if let Some(pi) = plan_idx {
            if let Some(p0) = b
                .get_mut("entry")
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.get_mut(pi))
                .and_then(|e| e.get_mut("resource"))
                .and_then(|r| r.get_mut("plan"))
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.first_mut())
            {
                let mut flat_rows: Vec<JsonValue> = Vec::new();
                let mut rem_general: Vec<JsonValue> = Vec::new();
                let mut rem_specific: Vec<JsonValue> = Vec::new();

                // 5a. Project matching generalCost[] rows
                if let Some(gens) = p0.get("generalCost").and_then(|v| v.as_array()) {
                    for g in gens {
                        let keys_ok = g.as_object().is_some_and(|o| {
                            o.iter()
                                .all(|(k, _)| matches!(k.as_str(), "type" | "cost" | "comment"))
                        });
                        let cost_val = g.get("cost").and_then(|c| {
                            if c.as_object().is_some_and(|o| o.len() == 1) {
                                c.get("value").and_then(|v| v.as_number_str())
                            } else {
                                None
                            }
                        });
                        let slug = g
                            .get("type")
                            .and_then(|t| t.get("coding"))
                            .and_then(|a| a.as_array())
                            .and_then(|arr| {
                                arr.iter().find(|c| {
                                    c.get("system").and_then(|v| v.as_str())
                                        == Some(CS_BENEFIT_TYPE)
                                })
                            })
                            .and_then(|c| c.get("code"))
                            .and_then(|v| v.as_str());
                        let meta = slug.and_then(find_benefit_meta).filter(|m| m.is_limit);
                        let comment = g.get("comment").and_then(|v| v.as_str()).unwrap_or("");
                        let parsed_cn = parse_comment_net_note(comment);

                        let mut matched = false;
                        if let (true, Some(val_s), Some(m), Some((net, note))) =
                            (keys_ok, cost_val, meta, parsed_cn)
                        {
                            let exp_type = build_benefit_type_cc(m.slug, net, true, None);
                            if g.get("type").is_some_and(|t| json_eq(t, &exp_type)) {
                                let mut row_fields = vec![
                                    (
                                        "type",
                                        jobj(vec![(
                                            "coding",
                                            JsonValue::Array(vec![
                                                jcoding(CS_BENEFIT_TYPE, m.slug, Some(m.disp)),
                                                jcoding(CS_COST_KIND, "amount", Some("Amount")),
                                            ]),
                                        )]),
                                    ),
                                    (
                                        "applicability",
                                        jobj(vec![(
                                            "coding",
                                            JsonValue::Array(vec![jcoding(
                                                CS_APPLICABILITY,
                                                net,
                                                net_disp(net),
                                            )]),
                                        )]),
                                    ),
                                    (
                                        "value",
                                        jobj(vec![("value", JsonValue::Number(String::from(val_s)))]),
                                    ),
                                ];
                                if !note.is_empty() {
                                    row_fields.push((
                                        "qualifiers",
                                        JsonValue::Array(vec![jobj(vec![("text", js(note))])]),
                                    ));
                                }
                                flat_rows.push(jobj(row_fields));
                                matched = true;
                            }
                        }
                        if !matched {
                            rem_general.push(g.clone());
                        }
                    }
                }

                // 5b. Project matching specificCost[].benefit[].cost[] rows
                if let Some(scs) = p0.get("specificCost").and_then(|v| v.as_array()) {
                    for sc in scs {
                        let sc_keys_ok = sc.as_object().is_some_and(|o| {
                            o.iter()
                                .all(|(k, _)| matches!(k.as_str(), "category" | "benefit"))
                        });
                        let cat_code = sc
                            .get("category")
                            .and_then(|c| c.get("coding"))
                            .and_then(|a| a.as_array())
                            .and_then(|a| a.first())
                            .and_then(|c0| c0.get("code"))
                            .and_then(|v| v.as_str());
                        let cat_ok = sc_keys_ok
                            && cat_code.and_then(|cc| cat_disp(cc).map(|cd| (cc, cd))).is_some_and(
                                |(cc, cd)| {
                                    let exp = jobj(vec![
                                        (
                                            "coding",
                                            JsonValue::Array(vec![jcoding(
                                                CS_BENEFIT_CAT,
                                                cc,
                                                Some(cd),
                                            )]),
                                        ),
                                        ("text", js(cd)),
                                    ]);
                                    sc.get("category").is_some_and(|c| json_eq(c, &exp))
                                },
                            );

                        let mut rem_bens: Vec<JsonValue> = Vec::new();
                        if let Some(bens) = sc.get("benefit").and_then(|v| v.as_array()) {
                            for ben in bens {
                                let slug = ben
                                    .get("type")
                                    .and_then(|t| t.get("coding"))
                                    .and_then(|a| a.as_array())
                                    .and_then(|a| a.first())
                                    .and_then(|c0| c0.get("code"))
                                    .and_then(|v| v.as_str());
                                let meta = slug.and_then(find_benefit_meta);
                                let ben_ok = cat_ok
                                    && meta.is_some_and(|m| {
                                        !m.is_limit
                                            && Some(m.cat) == cat_code
                                            && ben.as_object().is_some_and(|o| {
                                                o.iter().all(|(k, _)| {
                                                    matches!(k.as_str(), "type" | "cost")
                                                })
                                            })
                                            && ben.get("type").is_some_and(|t| {
                                                json_eq(
                                                    t,
                                                    &jobj(vec![(
                                                        "coding",
                                                        JsonValue::Array(vec![jcoding(
                                                            CS_BENEFIT_TYPE,
                                                            m.slug,
                                                            Some(m.disp),
                                                        )]),
                                                    )]),
                                                )
                                            })
                                    });

                                let mut rem_costs: Vec<JsonValue> = Vec::new();
                                if let Some(costs) = ben.get("cost").and_then(|v| v.as_array()) {
                                    for c in costs {
                                        let kind_coding = c
                                            .get("type")
                                            .and_then(|t| t.get("coding"))
                                            .and_then(|a| a.as_array())
                                            .filter(|a| a.len() == 1)
                                            .and_then(|a| a.first());
                                        let kind_ok = c
                                            .get("type")
                                            .and_then(|t| t.as_object())
                                            .is_some_and(|o| o.len() == 1)
                                            && kind_coding.is_some_and(|kc| {
                                                kc.as_object().is_some_and(|o| o.len() == 3)
                                                    && kc.get("system").and_then(|v| v.as_str())
                                                        == Some(CS_COST_KIND)
                                                    && kc
                                                        .get("code")
                                                        .and_then(|v| v.as_str())
                                                        .zip(
                                                            kc.get("display")
                                                                .and_then(|v| v.as_str()),
                                                        )
                                                        .is_some_and(|(k, d)| kind_disp_matches(k, d))
                                            });

                                        let net = c
                                            .get("applicability")
                                            .and_then(|a| a.get("coding"))
                                            .and_then(|a| a.as_array())
                                            .and_then(|a| a.first())
                                            .and_then(|c0| c0.get("code"))
                                            .and_then(|v| v.as_str());
                                        let net_ok = net
                                            .and_then(|n| net_disp(n).map(|nd| (n, nd)))
                                            .is_some_and(|(n, nd)| {
                                                let exp = jobj(vec![(
                                                    "coding",
                                                    JsonValue::Array(vec![jcoding(
                                                        CS_APPLICABILITY,
                                                        n,
                                                        Some(nd),
                                                    )]),
                                                )]);
                                                c.get("applicability")
                                                    .is_some_and(|a| json_eq(a, &exp))
                                            });

                                        let keys_ok = c.as_object().is_some_and(|o| {
                                            o.iter().all(|(k, _)| {
                                                matches!(
                                                    k.as_str(),
                                                    "type" | "applicability" | "value" | "qualifiers"
                                                )
                                            })
                                        });

                                        let val_ok = match c.get("value") {
                                            None => true,
                                            Some(v) => {
                                                v.as_object().is_some_and(|o| o.len() == 1)
                                                    && v.get("value")
                                                        .and_then(|n| n.as_number_str())
                                                        .is_some()
                                            }
                                        };

                                        let qual_ok = match c.get("qualifiers") {
                                            None => true,
                                            Some(q) => q.as_array().is_some_and(|arr| {
                                                arr.len() == 1
                                                    && arr[0]
                                                        .as_object()
                                                        .is_some_and(|o| o.len() == 1)
                                                    && arr[0]
                                                        .get("text")
                                                        .and_then(|t| t.as_str())
                                                        .is_some()
                                            }),
                                        };

                                        if ben_ok && kind_ok && net_ok && keys_ok && val_ok && qual_ok
                                        {
                                            let m = meta.unwrap();
                                            let n = net.unwrap();
                                            let mut row_fields = vec![
                                                (
                                                    "type",
                                                    jobj(vec![(
                                                        "coding",
                                                        JsonValue::Array(vec![
                                                            jcoding(
                                                                CS_BENEFIT_TYPE,
                                                                m.slug,
                                                                Some(m.disp),
                                                            ),
                                                            kind_coding.unwrap().clone(),
                                                        ]),
                                                    )]),
                                                ),
                                                (
                                                    "applicability",
                                                    jobj(vec![(
                                                        "coding",
                                                        JsonValue::Array(vec![jcoding(
                                                            CS_APPLICABILITY,
                                                            n,
                                                            net_disp(n),
                                                        )]),
                                                    )]),
                                                ),
                                            ];
                                            if let Some(v) = c
                                                .get("value")
                                                .and_then(|v| v.get("value"))
                                                .and_then(|v| v.as_number_str())
                                            {
                                                row_fields.push((
                                                    "value",
                                                    jobj(vec![(
                                                        "value",
                                                        JsonValue::Number(String::from(v)),
                                                    )]),
                                                ));
                                            }
                                            if let Some(qt) = c
                                                .get("qualifiers")
                                                .and_then(|q| q.as_array())
                                                .and_then(|a| a.first())
                                                .and_then(|q0| q0.get("text"))
                                                .and_then(|t| t.as_str())
                                            {
                                                row_fields.push((
                                                    "qualifiers",
                                                    JsonValue::Array(vec![jobj(vec![(
                                                        "text",
                                                        js(qt),
                                                    )])]),
                                                ));
                                            }
                                            flat_rows.push(jobj(row_fields));
                                        } else {
                                            rem_costs.push(c.clone());
                                        }
                                    }
                                }
                                if !rem_costs.is_empty() {
                                    let mut b_rem = ben.clone();
                                    b_rem.obj_set(String::from("cost"), JsonValue::Array(rem_costs));
                                    rem_bens.push(b_rem);
                                }
                            }
                        }
                        if !rem_bens.is_empty() {
                            let mut sc_rem = sc.clone();
                            sc_rem.obj_set(String::from("benefit"), JsonValue::Array(rem_bens));
                            rem_specific.push(sc_rem);
                        }
                    }
                }

                if !flat_rows.is_empty() {
                    if rem_general.is_empty() {
                        p0.obj_remove("generalCost");
                    } else {
                        p0.obj_set(String::from("generalCost"), JsonValue::Array(rem_general));
                    }
                    let mut new_spec = Vec::with_capacity(1 + rem_specific.len());
                    new_spec.push(jobj(vec![
                        ("category", jobj(vec![("text", js("@flat"))])),
                        (
                            "benefit",
                            JsonValue::Array(vec![jobj(vec![
                                ("type", jobj(vec![("text", js("@flat"))])),
                                ("cost", JsonValue::Array(flat_rows)),
                            ])]),
                        ),
                    ]));
                    new_spec.extend(rem_specific);
                    p0.obj_set(String::from("specificCost"), JsonValue::Array(new_spec));
                }
            }
        }

        Ok(b)
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        // Presence of Bundle.meta means Open-World Mode!
        if lean.get("meta").is_some() {
            return Ok(hydrate_open_world(lean));
        }

        let mut b = lean.clone();

        // 1. Expand canonical flat-tuple cost table inside InsurancePlan.plan[0]
        let plan_idx = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| {
                a.iter().position(|e| {
                    e.get("resource")
                        .and_then(|r| r.get("resourceType"))
                        .and_then(|v| v.as_str())
                        == Some("InsurancePlan")
                })
            });

        if let Some(pi) = plan_idx {
            if let Some(p0) = b
                .get_mut("entry")
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.get_mut(pi))
                .and_then(|e| e.get_mut("resource"))
                .and_then(|r| r.get_mut("plan"))
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.first_mut())
            {
                let has_flat = p0
                    .get("specificCost")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|sc0| sc0.get("category"))
                    .and_then(|c| c.get("text"))
                    .and_then(|v| v.as_str())
                    == Some("@flat");

                if has_flat {
                    let sc_arr = p0
                        .get("specificCost")
                        .and_then(|v| v.as_array())
                        .map(|s| s.to_vec())
                        .unwrap_or_default();
                    let flat_rows = sc_arr[0]
                        .get("benefit")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|b0| b0.get("cost"))
                        .and_then(|v| v.as_array())
                        .map(|s| s.to_vec())
                        .unwrap_or_default();
                    let rem_specific: Vec<JsonValue> = sc_arr.into_iter().skip(1).collect();
                    let mut gen_rows: Vec<JsonValue> = p0
                        .get("generalCost")
                        .and_then(|v| v.as_array())
                        .map(|s| s.to_vec())
                        .unwrap_or_default();

                    let mut cat_order: Vec<&'static str> = Vec::new();
                    let mut by_cat: BTreeMap<&'static str, Vec<(&'static str, Vec<JsonValue>)>> =
                        BTreeMap::new();

                    for row in &flat_rows {
                        let codings = row
                            .get("type")
                            .and_then(|t| t.get("coding"))
                            .and_then(|a| a.as_array())
                            .ok_or(EngineError::Malformed("flat cost row missing type.coding"))?;
                        if codings.len() < 2 {
                            return Err(EngineError::Malformed("flat cost row needs 2 codings"));
                        }
                        let slug = codings[0]
                            .get("code")
                            .and_then(|v| v.as_str())
                            .ok_or(EngineError::Malformed("flat cost row missing benefit code"))?;
                        let meta = find_benefit_meta(slug)
                            .ok_or(EngineError::Malformed("unknown benefit slug in flat table"))?;
                        let kind_coding = &codings[1];
                        let net = row
                            .get("applicability")
                            .and_then(|a| a.get("coding"))
                            .and_then(|a| a.as_array())
                            .and_then(|a| a.first())
                            .and_then(|c0| c0.get("code"))
                            .and_then(|v| v.as_str())
                            .ok_or(EngineError::Malformed("flat cost row missing applicability"))?;
                        let nd = net_disp(net)
                            .ok_or(EngineError::Malformed("unknown applicability code"))?;
                        let note = row
                            .get("qualifiers")
                            .and_then(|q| q.as_array())
                            .and_then(|a| a.first())
                            .and_then(|q0| q0.get("text"))
                            .and_then(|v| v.as_str());

                        if meta.is_limit {
                            let val_str = row
                                .get("value")
                                .and_then(|v| v.get("value"))
                                .and_then(|v| v.as_number_str())
                                .ok_or(EngineError::Malformed("limit row missing value"))?;
                            let comment = match note {
                                Some(n) => format!("{nd}; {n}"),
                                None => String::from(nd),
                            };
                            gen_rows.push(jobj(vec![
                                ("type", build_benefit_type_cc(meta.slug, net, true, None)),
                                (
                                    "cost",
                                    jobj(vec![("value", JsonValue::Number(String::from(val_str)))]),
                                ),
                                ("comment", js(&comment)),
                            ]));
                        } else {
                            let cat = meta.cat;
                            if !by_cat.contains_key(cat) {
                                cat_order.push(cat);
                                by_cat.insert(cat, Vec::new());
                            }
                            let ben_list = by_cat.get_mut(cat).unwrap();
                            let pos = if let Some(idx) =
                                ben_list.iter().position(|(s, _)| *s == meta.slug)
                            {
                                idx
                            } else {
                                ben_list.push((meta.slug, Vec::new()));
                                ben_list.len() - 1
                            };

                            let mut c_fields = vec![
                                (
                                    "type",
                                    jobj(vec![("coding", JsonValue::Array(vec![kind_coding.clone()]))]),
                                ),
                                (
                                    "applicability",
                                    jobj(vec![(
                                        "coding",
                                        JsonValue::Array(vec![jcoding(
                                            CS_APPLICABILITY,
                                            net,
                                            Some(nd),
                                        )]),
                                    )]),
                                ),
                            ];
                            if let Some(n) = note {
                                c_fields.push((
                                    "qualifiers",
                                    JsonValue::Array(vec![jobj(vec![("text", js(n))])]),
                                ));
                            }
                            if let Some(v) = row
                                .get("value")
                                .and_then(|v| v.get("value"))
                                .and_then(|v| v.as_number_str())
                            {
                                c_fields.push((
                                    "value",
                                    jobj(vec![("value", JsonValue::Number(String::from(v)))]),
                                ));
                            }
                            ben_list[pos].1.push(jobj(c_fields));
                        }
                    }

                    if !gen_rows.is_empty() {
                        p0.obj_set(String::from("generalCost"), JsonValue::Array(gen_rows));
                    }
                    let mut spec_out: Vec<JsonValue> = Vec::new();
                    for cat in cat_order {
                        let cd = cat_disp(cat).unwrap_or(cat);
                        let ben_list = by_cat.remove(cat).unwrap_or_default();
                        let benefits: Vec<JsonValue> = ben_list
                            .into_iter()
                            .map(|(slug, costs)| {
                                let m = find_benefit_meta(slug).unwrap();
                                jobj(vec![
                                    (
                                        "type",
                                        jobj(vec![(
                                            "coding",
                                            JsonValue::Array(vec![jcoding(
                                                CS_BENEFIT_TYPE,
                                                slug,
                                                Some(m.disp),
                                            )]),
                                        )]),
                                    ),
                                    ("cost", JsonValue::Array(costs)),
                                ])
                            })
                            .collect();
                        spec_out.push(jobj(vec![
                            (
                                "category",
                                jobj(vec![
                                    (
                                        "coding",
                                        JsonValue::Array(vec![jcoding(
                                            CS_BENEFIT_CAT,
                                            cat,
                                            Some(cd),
                                        )]),
                                    ),
                                    ("text", js(cd)),
                                ]),
                            ),
                            ("benefit", JsonValue::Array(benefits)),
                        ]));
                    }
                    spec_out.extend(rem_specific);
                    if spec_out.is_empty() {
                        p0.obj_remove("specificCost");
                    } else {
                        p0.obj_set(String::from("specificCost"), JsonValue::Array(spec_out));
                    }
                }
            }
        }

        // 2. Bundle-level invariants
        b.obj_set(
            String::from("meta"),
            jobj(vec![(
                "profile",
                JsonValue::Array(vec![js(SHC2_INS_BUNDLE_PROFILE)]),
            )]),
        );
        if b.get("type").is_none() {
            b.obj_set(String::from("type"), js("collection"));
        }
        let b_ts = b.get("timestamp").and_then(|v| v.as_str()).map(String::from);
        let cov_period_start = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.get(2))
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("period"))
            .and_then(|p| p.get("start"))
            .and_then(|v| v.as_str())
            .map(String::from);
        let default_last_upd = b_ts
            .or_else(|| cov_period_start.map(|s| format!("{s}T00:00:00Z")));

        // 3. Hydrate per-resource invariants
        if let Some(entries_mut) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
            for (i, entry) in entries_mut.iter_mut().enumerate() {
                let Some(r) = entry.get_mut("resource") else {
                    continue;
                };
                let rt = r
                    .get("resourceType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();

                if r.get("id").is_none() {
                    r.obj_set(String::from("id"), js(&i.to_string()));
                }
                if let Some(exp_profs) = ins_profiles_for_rt(&rt) {
                    if r.get("meta").is_none() {
                        r.obj_set(String::from("meta"), jobj(vec![]));
                    }
                    if let Some(meta) = r.get_mut("meta") {
                        if matches!(rt.as_str(), "Patient" | "Organization" | "Coverage")
                            && meta.get("lastUpdated").is_none()
                        {
                            if let Some(dlu) = default_last_upd.as_deref() {
                                meta.obj_set(String::from("lastUpdated"), js(dlu));
                            }
                        }
                        if meta.get("profile").is_none() {
                            meta.obj_set(
                                String::from("profile"),
                                JsonValue::Array(exp_profs.iter().map(|p| js(p)).collect()),
                            );
                        }
                    }
                }

                match rt.as_str() {
                    "Patient" => {
                        if let Some(ids) = r.get_mut("identifier").and_then(|v| v.as_array_mut()) {
                            if let Some(id0) = ids.first_mut() {
                                if id0.get("type").is_none() {
                                    id0.obj_set(
                                        String::from("type"),
                                        jobj(vec![(
                                            "coding",
                                            JsonValue::Array(vec![jcoding(
                                                CS_V2_0203,
                                                "MB",
                                                Some("Member Number"),
                                            )]),
                                        )]),
                                    );
                                }
                                if id0.get("system").is_none() {
                                    id0.obj_set(String::from("system"), js(DEFAULT_MEMBER_ID_SYS));
                                }
                            }
                        }
                    }
                    "Organization" => {
                        if r.get("active").is_none() {
                            r.obj_set(String::from("active"), JsonValue::Bool(true));
                        }
                        if r.get("type").is_none() {
                            r.obj_set(
                                String::from("type"),
                                JsonValue::Array(vec![jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jcoding(
                                        CS_ORG_TYPE,
                                        "pay",
                                        Some("Payer"),
                                    )]),
                                )])]),
                            );
                        }
                        if let Some(ids) = r.get_mut("identifier").and_then(|v| v.as_array_mut()) {
                            if let Some(id0) = ids.first_mut() {
                                if id0.get("type").is_none() {
                                    id0.obj_set(
                                        String::from("type"),
                                        jobj(vec![(
                                            "coding",
                                            JsonValue::Array(vec![jcoding(
                                                CS_C4DIC_ID,
                                                "payerid",
                                                Some("Payer ID"),
                                            )]),
                                        )]),
                                    );
                                }
                            }
                        }
                        if let Some(contacts) =
                            r.get_mut("contact").and_then(|v| v.as_array_mut())
                        {
                            for c in contacts.iter_mut() {
                                if let Some(tels) =
                                    c.get_mut("telecom").and_then(|v| v.as_array_mut())
                                {
                                    for t in tels.iter_mut() {
                                        if t.get("use").is_none() {
                                            t.obj_set(String::from("use"), js("work"));
                                        }
                                    }
                                }
                            }
                        }
                    }
                    "Coverage" => {
                        if r.get("status").is_none() {
                            r.obj_set(String::from("status"), js("active"));
                        }
                        if r.get("beneficiary").is_none() {
                            r.obj_set(String::from("beneficiary"), jref("resource:0"));
                        }
                        if r.get("payor").is_none() {
                            r.obj_set(
                                String::from("payor"),
                                JsonValue::Array(vec![jref("resource:1")]),
                            );
                        }
                        // Expand collapsed plan-type single coding back to dual-coding + text
                        let expand_pt = r
                            .get("type")
                            .filter(|t| t.get("text").is_none())
                            .and_then(|t| t.get("coding"))
                            .and_then(|v| v.as_array())
                            .filter(|arr| arr.len() == 1)
                            .and_then(|arr| {
                                if arr[0].get("system").and_then(|v| v.as_str())
                                    == Some(CS_PLAN_TYPE)
                                {
                                    arr[0].get("code").and_then(|v| v.as_str())
                                } else {
                                    None
                                }
                            })
                            .and_then(find_plan_type);
                        if let Some(pt) = expand_pt {
                            r.obj_set(
                                String::from("type"),
                                jobj(vec![
                                    (
                                        "coding",
                                        JsonValue::Array(vec![
                                            jcoding(CS_V3_ACT, pt.act_code, Some(pt.act_disp)),
                                            jcoding(CS_PLAN_TYPE, pt.slug, Some(pt.disp)),
                                        ]),
                                    ),
                                    ("text", js(pt.disp)),
                                ]),
                            );
                        }
                    }
                    "RelatedPerson" => {
                        if r.get("patient").is_none() {
                            r.obj_set(String::from("patient"), jref("resource:0"));
                        }
                    }
                    "InsurancePlan" => {
                        if r.get("status").is_none() {
                            r.obj_set(String::from("status"), js("active"));
                        }
                        if r.get("ownedBy").is_none() {
                            r.obj_set(String::from("ownedBy"), jref("resource:1"));
                        }
                    }
                    _ => {}
                }
            }
        }

        // 4. Hydrate Coverage.identifier from Patient.identifier[0]
        let pat_id0 = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("resource"))
            .and_then(|r| r.get("identifier"))
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .cloned();
        if let Some(mut pid0) = pat_id0 {
            if let Some(cov) = b
                .get_mut("entry")
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.get_mut(2))
                .and_then(|e| e.get_mut("resource"))
            {
                if cov.get("identifier").is_none() {
                    pid0.obj_set(String::from("assigner"), jref("resource:1"));
                    cov.obj_set(String::from("identifier"), JsonValue::Array(vec![pid0]));
                }
            }
        }

        // 5. Hydrate InsurancePlan headers + USD/% units + Coverage.costToBeneficiary
        let cov_snap = b
            .get("entry")
            .and_then(|v| v.as_array())
            .and_then(|a| a.get(2))
            .and_then(|e| e.get("resource"))
            .cloned();

        if let (Some(cov), Some(pi)) = (cov_snap.as_ref(), plan_idx) {
            let plan_class_val = cov
                .get("class")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter().find(|c| {
                        c.get("type")
                            .and_then(|t| t.get("coding"))
                            .and_then(|a| a.as_array())
                            .and_then(|a| a.first())
                            .and_then(|x| x.get("code"))
                            .and_then(|v| v.as_str())
                            == Some("plan")
                    })
                })
                .and_then(|c| c.get("value"))
                .and_then(|v| v.as_str())
                .map(String::from);
            let grp_class_val = cov
                .get("class")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter().find(|c| {
                        c.get("type")
                            .and_then(|t| t.get("coding"))
                            .and_then(|a| a.as_array())
                            .and_then(|a| a.first())
                            .and_then(|x| x.get("code"))
                            .and_then(|v| v.as_str())
                            == Some("group")
                    })
                })
                .and_then(|c| c.get("value"))
                .and_then(|v| v.as_str())
                .map(String::from);

            if let Some(plan_res) = b
                .get_mut("entry")
                .and_then(|v| v.as_array_mut())
                .and_then(|a| a.get_mut(pi))
                .and_then(|e| e.get_mut("resource"))
            {
                if plan_res.get("type").is_none() {
                    if let Some(ct) = cov.get("type") {
                        plan_res.obj_set(String::from("type"), JsonValue::Array(vec![ct.clone()]));
                    }
                }
                if plan_res.get("name").is_none() {
                    if let Some(pv) = plan_class_val.as_deref() {
                        plan_res.obj_set(String::from("name"), js(pv));
                    }
                }
                if plan_res.get("period").is_none() {
                    if let Some(cp) = cov.get("period") {
                        plan_res.obj_set(String::from("period"), cp.clone());
                    }
                }
                if let Some(p0) = plan_res
                    .get_mut("plan")
                    .and_then(|v| v.as_array_mut())
                    .and_then(|a| a.first_mut())
                {
                    if p0.get("identifier").is_none() {
                        if let Some(gv) = grp_class_val.as_deref() {
                            p0.obj_set(
                                String::from("identifier"),
                                JsonValue::Array(vec![jobj(vec![("value", js(gv))])]),
                            );
                        }
                    }
                    if p0.get("type").is_none() {
                        if let Some(ct) = cov.get("type") {
                            p0.obj_set(String::from("type"), ct.clone());
                        }
                    }
                    if let Some(gens) = p0.get_mut("generalCost").and_then(|v| v.as_array_mut()) {
                        for g in gens.iter_mut() {
                            if let Some(cost) = g.get_mut("cost") {
                                if cost.get("currency").is_none() {
                                    cost.obj_set(String::from("currency"), js("USD"));
                                }
                            }
                        }
                    }
                    if let Some(scs) = p0.get_mut("specificCost").and_then(|v| v.as_array_mut()) {
                        for sc in scs.iter_mut() {
                            if let Some(bens) =
                                sc.get_mut("benefit").and_then(|v| v.as_array_mut())
                            {
                                for ben in bens.iter_mut() {
                                    if let Some(costs) =
                                        ben.get_mut("cost").and_then(|v| v.as_array_mut())
                                    {
                                        for c in costs.iter_mut() {
                                            let kind = c
                                                .get("type")
                                                .and_then(|t| t.get("coding"))
                                                .and_then(|a| a.as_array())
                                                .and_then(|a| a.first())
                                                .and_then(|x| x.get("code"))
                                                .and_then(|v| v.as_str())
                                                .unwrap_or("")
                                                .to_string();
                                            if let Some(val) = c.get_mut("value") {
                                                if val.get("unit").is_none() {
                                                    if kind == "coinsurance"
                                                        || kind == "deductible-then-coinsurance"
                                                    {
                                                        val.obj_set(String::from("unit"), js("%"));
                                                        val.obj_set(
                                                            String::from("system"),
                                                            js(CS_UCUM),
                                                        );
                                                        val.obj_set(String::from("code"), js("%"));
                                                    } else {
                                                        val.obj_set(
                                                            String::from("unit"),
                                                            js("USD"),
                                                        );
                                                        val.obj_set(
                                                            String::from("system"),
                                                            js(CS_ISO_4217),
                                                        );
                                                        val.obj_set(
                                                            String::from("code"),
                                                            js("USD"),
                                                        );
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Reconstruct Coverage.costToBeneficiary from hydrated InsurancePlan
            let hydrated_plan = b
                .get("entry")
                .and_then(|v| v.as_array())
                .and_then(|a| a.get(pi))
                .and_then(|e| e.get("resource"))
                .cloned();
            if let Some(hp) = hydrated_plan {
                let derived_sg = build_cost_to_beneficiary_from_plan(&hp);
                let n_gen = hp
                    .get("plan")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|p0| p0.get("generalCost"))
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                if let Some(cov_mut) = b
                    .get_mut("entry")
                    .and_then(|v| v.as_array_mut())
                    .and_then(|a| a.get_mut(2))
                    .and_then(|e| e.get_mut("resource"))
                {
                    let is_order_gs = cov_mut
                        .get("costToBeneficiary")
                        .and_then(|v| v.as_array())
                        .is_some_and(|arr| {
                            arr.len() == 1
                                && arr[0]
                                    .get("type")
                                    .and_then(|t| t.get("text"))
                                    .and_then(|v| v.as_str())
                                    == Some("@order:gs")
                        });
                    if cov_mut.get("costToBeneficiary").is_none() && !derived_sg.is_empty() {
                        cov_mut.obj_set(
                            String::from("costToBeneficiary"),
                            JsonValue::Array(derived_sg),
                        );
                    } else if is_order_gs {
                        let split = derived_sg.len().saturating_sub(n_gen);
                        let mut ordered = Vec::with_capacity(derived_sg.len());
                        ordered.extend_from_slice(&derived_sg[split..]);
                        ordered.extend_from_slice(&derived_sg[..split]);
                        cov_mut.obj_set(
                            String::from("costToBeneficiary"),
                            JsonValue::Array(ordered),
                        );
                    }
                }
            }
        }

        Ok(b)
    }
}
