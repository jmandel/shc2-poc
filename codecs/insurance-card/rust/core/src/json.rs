//! Strict `#![no_std]`, zero-float, zero-panic closed FHIR R4 `Bundle` parser for `insurance-card`
//! (Full FHIR Lockdown on `{ "bundle": Shc2InsuranceCardBundle, "shlink"?: ShlInput }`).

use crate::bundle::*;
use crate::model::*;
use shc2_codec_kit::fhir_bundle::{
    check_keys, check_no_unexpected_primitive_exts, is_valid_fhir_id, parse_bundle_envelope,
    parse_card_input, parse_codeable_concept, parse_coding, parse_identifier, parse_reference,
    CardInput, JsonDoc, NodeId, ParsedBundle,
};
use shc2_codec_kit::{at, limit, malformed, put, Buf, Mem, StrRef, R};

fn push_checked<M: Mem>(m: &mut M, text_buf: &mut Buf, s: &str, max_len: usize) -> R<StrRef> {
    let b = s.as_bytes();
    validate_text(b, max_len)?;
    text_buf.push_str(m, b)
}

fn check_allowed_resource_keys(
    doc: &JsonDoc,
    obj: NodeId,
    allowed_fields: &[&str],
) -> R<()> {
    let fields = doc
        .as_object(obj)
        .ok_or(malformed("FHIR resource must be a JSON object"))?;
    for &f in fields {
        let k = doc.field_key(f);
        match k {
            "resourceType" => {
                let rt = doc
                    .as_str(f.val)
                    .ok_or(malformed("resourceType must be a string"))?;
                if rt.is_empty() {
                    return Err(malformed("resourceType must not be empty"));
                }
            }
            "id" => {
                let id = doc
                    .as_str(f.val)
                    .ok_or(malformed("resource.id must be a string"))?;
                if !is_valid_fhir_id(id) {
                    return Err(malformed("invalid resource.id"));
                }
            }
            "meta" => {}
            _ => {
                let mut ok = false;
                for &a in allowed_fields {
                    if a == k {
                        ok = true;
                        break;
                    }
                }
                if !ok {
                    return Err(malformed("unknown or disallowed field in closed FHIR resource"));
                }
            }
        }
    }
    check_no_unexpected_primitive_exts(doc, obj, &[])?;
    Ok(())
}

/// Validates C4DIC `meta` (`lastUpdated` required FHIR instant, `profile` 1..2 containing required
/// `c4dic_profile` and optionally `shc2_profile`). Returns `lastUpdated` string slice.
fn check_c4dic_meta<'a>(
    doc: &'a JsonDoc,
    res: NodeId,
    shc2_profile: &[u8],
    c4dic_profile: &[u8],
) -> R<&'a str> {
    let meta = doc
        .get_object(res, "meta")
        .ok_or(malformed("C4DIC resource requires meta"))?;
    check_keys(doc, meta, &["lastUpdated", "profile"])?;

    let lu = doc
        .req_str(meta, "lastUpdated", MAX_INSTANT_LEN)?;
    if !is_valid_fhir_instant(lu.as_bytes()) {
        return Err(malformed("invalid C4DIC meta.lastUpdated instant"));
    }

    let profs = doc
        .get_array(meta, "profile")
        .ok_or(malformed("C4DIC meta.profile is required"))?;
    if profs.is_empty() || profs.len() > 2 {
        return Err(malformed("C4DIC meta.profile must have 1..2 entries"));
    }
    let mut has_c4dic = false;
    let mut has_shc2 = false;
    for &p in profs {
        let s = doc
            .as_str(p)
            .ok_or(malformed("meta.profile entries must be strings"))?;
        let sb = s.as_bytes();
        if sb == c4dic_profile {
            if has_c4dic {
                return Err(malformed("duplicate C4DIC meta.profile"));
            }
            has_c4dic = true;
        } else if sb == shc2_profile {
            if has_shc2 {
                return Err(malformed("duplicate SHC2 meta.profile"));
            }
            has_shc2 = true;
        } else {
            return Err(malformed("unauthorized meta.profile URL"));
        }
    }
    if !has_c4dic {
        return Err(malformed("missing required C4DIC meta.profile"));
    }
    Ok(lu)
}

/// Validates base closed resource `meta` (optional; if present, `profile` 1..1 == `expected_profile`).
fn check_base_meta(doc: &JsonDoc, res: NodeId, expected_profile: &[u8]) -> R<()> {
    let Some(meta) = doc.get(res, "meta") else {
        return Ok(());
    };
    check_keys(doc, meta, &["profile"])?;
    let profs = doc
        .get_array(meta, "profile")
        .ok_or(malformed("meta.profile is required when meta is present"))?;
    if profs.len() != 1 {
        return Err(malformed("meta.profile must have exactly 1 entry"));
    }
    let s = doc
        .as_str(at(profs, 0))
        .ok_or(malformed("meta.profile entry must be a string"))?;
    if s.as_bytes() != expected_profile {
        return Err(malformed("unauthorized meta.profile URL"));
    }
    Ok(())
}

fn check_bundle_meta(doc: &JsonDoc, bundle_node: NodeId) -> R<()> {
    let Some(meta) = doc.get(bundle_node, "meta") else {
        return Ok(());
    };
    check_keys(doc, meta, &["profile"])?;
    let profs = doc
        .get_array(meta, "profile")
        .ok_or(malformed("Bundle.meta.profile is required when meta is present"))?;
    if profs.len() != 1 {
        return Err(malformed("Bundle.meta.profile must have exactly 1 entry"));
    }
    let s = doc
        .as_str(at(profs, 0))
        .ok_or(malformed("Bundle.meta.profile entry must be a string"))?;
    if s.as_bytes() != SHC2_BUNDLE_PROFILE {
        return Err(malformed("unauthorized Bundle.meta.profile URL"));
    }
    Ok(())
}

fn parse_custom_cc_node<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text_buf: &mut Buf,
) -> R<CustomCC> {
    let parsed = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CODING_SYSTEM_LEN)?;
    let mut cc = CustomCC {
        ncoding: parsed.coding_len() as u8,
        ..CustomCC::default()
    };
    for i in 0..parsed.coding_len() {
        let c = parsed
            .coding(doc, i)
            .ok_or(malformed("invalid Coding"))?;
        let mut out = CustomCoding::default();
        if let Some(sys) = c.system {
            out.system = push_checked(m, text_buf, sys, MAX_CODING_SYSTEM_LEN)?;
        }
        if let Some(code) = c.code {
            out.code = push_checked(m, text_buf, code, MAX_CODING_CODE_LEN)?;
        }
        if let Some(disp) = c.display {
            out.display = push_checked(m, text_buf, disp, MAX_CODING_DISPLAY_LEN)?;
        }
        put(&mut cc.codings, i, out);
    }
    if let Some(t) = parsed.text {
        cc.text = push_checked(m, text_buf, t, MAX_CC_TEXT_LEN)?;
    }
    Ok(cc)
}

fn parse_plan_type_cc_node<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text_buf: &mut Buf,
) -> R<(u8, CustomCC)> {
    let parsed = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CODING_SYSTEM_LEN)?;
    // Check if this matches one of the 10 built-in SHC2 plan types
    for i in 0..parsed.coding_len() {
        if let Some(c) = parsed.coding(doc, i) {
            if c.system == Some(core::str::from_utf8(CS_PLAN_TYPE).unwrap_or("")) {
                if let Some(code) = c.code {
                    let pt = parse_plan_type(code.as_bytes())?;
                    // Ensure no extra unrecognized codings or mismatched v3-ActCode
                    let (_, disp, act_code, _) = plan_type_meta(pt);
                    for j in 0..parsed.coding_len() {
                        if let Some(cj) = parsed.coding(doc, j) {
                            let sys_b = cj.system.unwrap_or("").as_bytes();
                            let code_b = cj.code.unwrap_or("").as_bytes();
                            if sys_b == CS_PLAN_TYPE {
                                if code_b != code.as_bytes() {
                                    return Err(malformed("conflicting plan-type coding"));
                                }
                            } else if sys_b == CS_V3_ACT {
                                if code_b != act_code {
                                    return Err(malformed("mismatched v3-ActCode for planType"));
                                }
                            } else {
                                return Err(malformed("unexpected extra coding on built-in planType"));
                            }
                        }
                    }
                    if let Some(t) = parsed.text {
                        if t.as_bytes() != disp {
                            return Err(malformed("mismatched text on built-in planType"));
                        }
                    }
                    return Ok((pt, CustomCC::default()));
                }
            }
        }
    }
    // Check if a single v3-ActCode unambiguously identifies a built-in planType
    if parsed.coding_len() == 1 {
        if let Some(c) = parsed.coding(doc, 0) {
            if c.system == Some(core::str::from_utf8(CS_V3_ACT).unwrap_or("")) {
                if let Some(code) = c.code {
                    let matched: Option<u8> = match code {
                        "PPO" => Some(0),
                        "HMO" => Some(1),
                        "EHCPOL" => Some(2),
                        "POS" => Some(3),
                        "HIP" => Some(4),
                        "MCPOL" => Some(5),
                        "SUBSIDIZ" => Some(6),
                        "MILITARY" => Some(7),
                        "DENTAL" => Some(8),
                        "VISPOL" => Some(9),
                        _ => None,
                    };
                    if let Some(pt) = matched {
                        let (_, disp, _, _) = plan_type_meta(pt);
                        if parsed.text.is_none() || parsed.text.map(|t| t.as_bytes()) == Some(disp) {
                            return Ok((pt, CustomCC::default()));
                        }
                    }
                }
            }
        }
    }
    let cc = parse_custom_cc_node(doc, node, m, text_buf)?;
    Ok((PLAN_TYPE_CUSTOM, cc))
}

fn plan_types_equal(
    text_buf: &Buf,
    pt1: u8,
    cc1: &CustomCC,
    pt2: u8,
    cc2: &CustomCC,
) -> bool {
    if pt1 != pt2 {
        return false;
    }
    if pt1 == PLAN_TYPE_CUSTOM {
        cmp_cc(text_buf, cc1, cc2) == core::cmp::Ordering::Equal
    } else {
        true
    }
}

fn parse_period_node(doc: &JsonDoc, node: NodeId) -> R<(u32, bool, u32)> {
    check_keys(doc, node, &["start", "end"])?;
    let start_s = doc.req_str(node, "start", 16)?;
    let start_days = parse_iso_date(start_s.as_bytes())?;
    let (has_end, end_days) = if let Some(end_s) = doc.opt_str(node, "end", 16)? {
        let ed = parse_iso_date(end_s.as_bytes())?;
        if ed < start_days {
            return Err(malformed("Period.end must be >= Period.start"));
        }
        (true, ed)
    } else {
        (false, 0)
    };
    Ok((start_days, has_end, end_days))
}

fn parse_single_coding_cc<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    allow_text: bool,
) -> R<(Option<&'a str>, Option<&'a str>)> {
    if allow_text {
        check_keys(doc, node, &["coding", "text"])?;
    } else {
        check_keys(doc, node, &["coding"])?;
    }
    let codings = doc
        .get_array(node, "coding")
        .ok_or(malformed("CodeableConcept.coding is required"))?;
    if codings.len() != 1 {
        return Err(malformed("expected exactly 1 coding"));
    }
    let c = parse_coding(doc, at(codings, 0), MAX_CODING_SYSTEM_LEN)?;
    Ok((c.system, c.code))
}

fn parse_benefit_cc_node<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text_buf: &mut Buf,
) -> R<(u8, CustomCC, Option<u8>)> {
    let parsed = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CODING_SYSTEM_LEN)?;
    let mut shc2_benefit: Option<u8> = None;
    let mut c4dic_net: Option<u8> = None;
    let mut c4dic_benefit: Option<u8> = None;

    for i in 0..parsed.coding_len() {
        let Some(c) = parsed.coding(doc, i) else {
            continue;
        };
        let sys_b = c.system.unwrap_or("").as_bytes();
        let code_b = c.code.unwrap_or("").as_bytes();
        if sys_b == CS_BENEFIT_TYPE {
            let b = parse_benefit(code_b)?;
            if shc2_benefit.is_some() {
                return Err(malformed("duplicate shc2-insurance-benefit-type coding"));
            }
            shc2_benefit = Some(b);
        } else if sys_b == CS_C4DIC_COPAY_TYPE {
            let mapped: Option<(u8, u8)> = match code_b {
                b"IndInDed" => Some((10u8, NET_IN)),
                b"IndOutDed" => Some((10u8, NET_OUT)),
                b"FamInDed" => Some((11u8, NET_IN)),
                b"FamOutDed" => Some((11u8, NET_OUT)),
                b"IndInMax" => Some((12u8, NET_IN)),
                b"IndOutMax" => Some((12u8, NET_OUT)),
                b"FamInMax" => Some((13u8, NET_IN)),
                b"FamOutMax" => Some((13u8, NET_OUT)),
                // Pharmacy deductibles/OOP-max (FamRxInDed, FamRxOutDed, FamRxInMax, FamRxOutMax,
                // IndRxInDed, IndRxOutDed, IndRxInMax, IndRxOutMax) and `rx` pass through cleanly
                // via BENEFIT_CUSTOM so their exact C4DICExtendedCopayTypeCS coding round-trips.
                _ => None,
            };
            if let Some((b, n)) = mapped {
                c4dic_benefit = Some(b);
                c4dic_net = Some(n);
            }
        }
    }

    if let Some(b) = shc2_benefit {
        if let Some(cb) = c4dic_benefit {
            if cb != b {
                return Err(malformed("mismatched C4DIC and SHC2 benefit codings"));
            }
        }
        return Ok((b, CustomCC::default(), c4dic_net));
    }

    if let Some(cb) = c4dic_benefit {
        return Ok((cb, CustomCC::default(), c4dic_net));
    }

    // Check single standard coding from coverage-copay-type or usdf-DrugTierCS
    if parsed.coding_len() == 1 {
        if let Some(c) = parsed.coding(doc, 0) {
            let sys_b = c.system.unwrap_or("").as_bytes();
            let code_b = c.code.unwrap_or("").as_bytes();
            if sys_b == CS_COPAY_TYPE {
                let b = match code_b {
                    b"gpvisit" => Some(0u8),
                    b"spvisit" => Some(1u8),
                    b"urgentcare" => Some(2u8),
                    b"emergency" => Some(3u8),
                    b"inpthosp" => Some(4u8),
                    _ => None,
                };
                if let Some(bv) = b {
                    return Ok((bv, CustomCC::default(), None));
                }
            } else if sys_b == CS_USDF_DRUG_TIER {
                let b = match code_b {
                    b"generic" => Some(5u8),
                    b"preferred-brand" => Some(6u8),
                    b"specialty" => Some(7u8),
                    _ => None,
                };
                if let Some(bv) = b {
                    return Ok((bv, CustomCC::default(), None));
                }
            }
        }
    }

    let cc = parse_custom_cc_node(doc, node, m, text_buf)?;
    Ok((BENEFIT_CUSTOM, cc, None))
}

fn parse_general_cost_comment(comment: &str) -> R<(u8, Option<&str>)> {
    if comment == "In Network" {
        return Ok((NET_IN, None));
    }
    if comment == "Out of Network" {
        return Ok((NET_OUT, None));
    }
    if comment == "Other" {
        return Ok((NET_OTHER, None));
    }
    if let Some(rest) = comment.strip_prefix("In Network; ") {
        if rest.is_empty() {
            return Err(malformed("empty note after generalCost comment prefix"));
        }
        return Ok((NET_IN, Some(rest)));
    }
    if let Some(rest) = comment.strip_prefix("Out of Network; ") {
        if rest.is_empty() {
            return Err(malformed("empty note after generalCost comment prefix"));
        }
        return Ok((NET_OUT, Some(rest)));
    }
    if let Some(rest) = comment.strip_prefix("Other; ") {
        if rest.is_empty() {
            return Err(malformed("empty note after generalCost comment prefix"));
        }
        return Ok((NET_OTHER, Some(rest)));
    }
    Err(malformed(
        "generalCost.comment must begin with 'In Network', 'Out of Network', or 'Other'",
    ))
}

#[derive(Clone, Copy)]
enum ParsedC4dicVal<'a> {
    Money(u32),
    CostString(&'a str),
}

#[derive(Clone, Copy)]
struct ParsedCovCost<'a> {
    benefit: u8,
    benefit_cc: CustomCC,
    c4dic_net: Option<u8>,
    val: ParsedC4dicVal<'a>,
    matched: bool,
}

fn parse_cov_cost_item<'a, M: Mem>(
    doc: &'a JsonDoc,
    node: NodeId,
    m: &mut M,
    text_buf: &mut Buf,
) -> R<ParsedCovCost<'a>> {
    check_keys(doc, node, &["type", "valueMoney"])?;
    let type_node = doc
        .get_object(node, "type")
        .ok_or(malformed("Coverage.costToBeneficiary.type is required"))?;
    let (benefit, benefit_cc, c4dic_net) = parse_benefit_cc_node(doc, type_node, m, text_buf)?;

    let vm = doc
        .get_object(node, "valueMoney")
        .ok_or(malformed("Coverage.costToBeneficiary.valueMoney is required"))?;
    check_keys(doc, vm, &["value", "currency", "extension"])?;

    let has_val = doc.get(vm, "value").is_some();
    let has_cur = doc.get(vm, "currency").is_some();
    let has_ext = doc.get(vm, "extension").is_some();

    let val = if has_ext {
        if has_val || has_cur {
            return Err(malformed(
                "valueMoney must have either (value+currency) or C4DIC-BeneficiaryCostString-extension",
            ));
        }
        let exts = doc
            .get_array(vm, "extension")
            .ok_or(malformed("valueMoney.extension must be an array"))?;
        if exts.len() != 1 {
            return Err(malformed("valueMoney.extension must have 1 entry"));
        }
        let e0 = at(exts, 0);
        check_keys(doc, e0, &["url", "valueString"])?;
        let url = doc.req_str(e0, "url", 256)?;
        if url.as_bytes() != EXT_C4DIC_COST_STRING {
            return Err(malformed("unauthorized extension on valueMoney"));
        }
        let vs = doc.req_str(e0, "valueString", 192)?;
        validate_text(vs.as_bytes(), 192)?;
        ParsedC4dicVal::CostString(vs)
    } else {
        if !has_val || !has_cur {
            return Err(malformed("valueMoney requires both value and currency"));
        }
        let cur = doc.req_str(vm, "currency", 16)?;
        if cur != "USD" {
            return Err(malformed("valueMoney.currency must be USD"));
        }
        let v_node = doc
            .get(vm, "value")
            .ok_or(malformed("valueMoney.value is required"))?;
        let dec = doc
            .as_decimal(v_node)
            .ok_or(malformed("valueMoney.value must be a JSON number"))?;
        let cents = parse_usd_cents(dec, MAX_AMOUNT_CENTS)?;
        ParsedC4dicVal::Money(cents)
    };

    Ok(ParsedCovCost { benefit, benefit_cc, c4dic_net, val, matched: false })
}

fn verify_cov_costs_match<M: Mem>(
    m: &mut M,
    text_buf: &Buf,
    card: &mut InsuranceCard,
    cov_costs: &mut [ParsedCovCost<'_>],
    ncov: usize,
) -> R<()> {
    if ncov != card.ncost as usize {
        return Err(malformed(
            "Coverage.costToBeneficiary count must match InsurancePlan cost entries",
        ));
    }
    let mut tmp = Buf::new(m, 160)?;
    for i in 0..card.ncost as usize {
        let mut e = at_cost(&card.cost_sharing, i);
        // Check if plan limit with $0 is actually KIND_NO_CHARGE via Coverage.costToBeneficiary!
        let mut found_idx: Option<usize> = None;
        for j in 0..ncov {
            let Some(cc) = cov_costs.get(j) else {
                continue;
            };
            if cc.matched {
                continue;
            }
            if cc.benefit != e.benefit {
                continue;
            }
            if e.benefit == BENEFIT_CUSTOM
                && cmp_cc(text_buf, &cc.benefit_cc, &e.benefit_cc) != core::cmp::Ordering::Equal
            {
                continue;
            }
            if let Some(cn) = cc.c4dic_net {
                if cn != e.network {
                    continue;
                }
            }
            // Match valueMoney
            let matches_val = if cost_uses_direct_money(&e) {
                match cc.val {
                    ParsedC4dicVal::Money(cents) => cents == e.value,
                    ParsedC4dicVal::CostString(s) => {
                        // Plan limit parsed from generalCost defaults to KIND_AMOUNT when value == 0;
                        // if Coverage.costToBeneficiary says "$0 (No charge)", upgrade to KIND_NO_CHARGE!
                        if is_plan_limit_benefit(e.benefit) && e.value == 0 && e.note.is_empty() {
                            s == "$0 (No charge)"
                        } else {
                            false
                        }
                    }
                }
            } else {
                match cc.val {
                    ParsedC4dicVal::Money(_) => false,
                    ParsedC4dicVal::CostString(s) => {
                        tmp.n = 0;
                        format_c4dic_cost_string(m, &mut tmp, text_buf, &e);
                        if tmp.oom {
                            return Err(limit("out of memory"));
                        }
                        if s.as_bytes() == tmp.as_slice() {
                            true
                        } else if is_plan_limit_benefit(e.benefit) && e.value == 0 {
                            // Plan limit with $0 + note could be KIND_NO_CHARGE ("$0 (No charge); <note>")
                            let mut alt = e;
                            alt.kind = KIND_NO_CHARGE;
                            tmp.n = 0;
                            format_c4dic_cost_string(m, &mut tmp, text_buf, &alt);
                            if tmp.oom {
                                return Err(limit("out of memory"));
                            }
                            s.as_bytes() == tmp.as_slice()
                        } else {
                            false
                        }
                    }
                }
            };
            if matches_val {
                if is_plan_limit_benefit(e.benefit) && e.value == 0 {
                    if let ParsedC4dicVal::CostString(s) = cc.val {
                        if s.starts_with("$0 (No charge)") {
                            e.kind = KIND_NO_CHARGE;
                            put(&mut card.cost_sharing, i, e);
                        }
                    }
                }
                found_idx = Some(j);
                break;
            }
        }
        let Some(j) = found_idx else {
            return Err(malformed(
                "Coverage.costToBeneficiary does not match InsurancePlan cost schedule",
            ));
        };
        if let Some(slot) = cov_costs.get_mut(j) {
            slot.matched = true;
        }
    }
    Ok(())
}

fn check_ref_target(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    ref_node: NodeId,
    expected_idx: usize,
) -> R<()> {
    let ref_str = parse_reference(doc, ref_node)?;
    let resolved = bundle
        .resolve_ref(doc, ref_str)
        .ok_or(malformed("dangling FHIR Reference"))?;
    if resolved != expected_idx {
        return Err(malformed("FHIR Reference points to unexpected Bundle entry"));
    }
    Ok(())
}

#[inline(never)]
pub fn parse_card_json<M: Mem>(
    m: &mut M,
    input: &[u8],
    text_buf: &mut Buf,
    card: &mut InsuranceCard,
) -> R<()> {
    *card = InsuranceCard::empty();

    let doc = JsonDoc::parse(m, input)?;
    let card_input = parse_card_input(&doc, doc.root, m, text_buf, false)?;
    let bundle_node = match card_input {
        CardInput::BundleOnly(b) => b,
        CardInput::BundleAndShlink(b, shl) => {
            // Validate shlink text fields
            validate_text(text_buf.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
            if shl.has_flag {
                validate_text(
                    text_buf.slice_ref(shl.flag),
                    shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN,
                )?;
            }
            if shl.has_label {
                validate_text(
                    text_buf.slice_ref(shl.label),
                    shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
                )?;
            }
            card.shlink = shl;
            b
        }
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("bundle is required (link-only input not supported)"));
        }
    };

    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;
    check_bundle_meta(&doc, bundle_node)?;

    let bundle = parse_bundle_envelope(&doc, m, bundle_node, "collection", true, true)?;
    if bundle.len() < 3 || bundle.len() > 6 {
        return Err(malformed("insurance-card Bundle must contain 3..6 entries"));
    }

    if let Some(ident_node) = bundle.identifier {
        let (sys, val) = parse_identifier(&doc, ident_node, MAX_IDENT_SYSTEM_LEN)?;
        if let Some(s) = sys {
            card.bundle_ident_system = push_checked(m, text_buf, s, MAX_IDENT_SYSTEM_LEN)?;
        }
        card.bundle_ident_value = push_checked(m, text_buf, val, MAX_IDENT_VALUE_LEN)?;
        card.has_bundle_identifier = true;
    }

    if let Some(ts_ref) = bundle.timestamp {
        let ts_s = doc.str_from_ref(ts_ref);
        if !is_valid_fhir_instant(ts_s.as_bytes()) {
            return Err(malformed("invalid Bundle.timestamp instant"));
        }
        card.bundle_timestamp = push_checked(m, text_buf, ts_s, MAX_INSTANT_LEN)?;
        card.has_bundle_timestamp = true;
    }

    // Partition entries by resourceType (exact cardinalities)
    let mut pat_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut cov_idx: Option<usize> = None;
    let mut sub_idx: Option<usize> = None;
    let mut pcp_idx: Option<usize> = None;
    let mut plan_idx: Option<usize> = None;

    for e in bundle.entries() {
        let rt = doc.str_from_ref(e.resource_type);
        let idx = e.index as usize;
        match rt {
            "Patient" => {
                if pat_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 Patient"));
                }
                pat_idx = Some(idx);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 Organization"));
                }
                org_idx = Some(idx);
            }
            "Coverage" => {
                if cov_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 Coverage"));
                }
                cov_idx = Some(idx);
            }
            "RelatedPerson" => {
                if sub_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 RelatedPerson"));
                }
                sub_idx = Some(idx);
            }
            "Practitioner" => {
                if pcp_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 Practitioner"));
                }
                pcp_idx = Some(idx);
            }
            "InsurancePlan" => {
                if plan_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 InsurancePlan"));
                }
                plan_idx = Some(idx);
            }
            _ => return Err(malformed("unsupported resourceType in insurance-card Bundle")),
        }
    }

    let pat_i = pat_idx.ok_or(malformed("Bundle requires Patient"))?;
    let org_i = org_idx.ok_or(malformed("Bundle requires Organization"))?;
    let cov_i = cov_idx.ok_or(malformed("Bundle requires Coverage"))?;

    let pat_node = bundle.entry(pat_i).ok_or(malformed("missing Patient"))?.resource;
    let org_node = bundle.entry(org_i).ok_or(malformed("missing Organization"))?.resource;
    let cov_node = bundle.entry(cov_i).ok_or(malformed("missing Coverage"))?.resource;

    // -------------------------------------------------------------------------
    // 1. Parse Patient (Shc2InsuranceCardPatient + C4DIC-Patient)
    // -------------------------------------------------------------------------
    check_allowed_resource_keys(
        &doc,
        pat_node,
        &["identifier", "name", "gender", "birthDate", "generalPractitioner"],
    )?;
    let pat_lu = check_c4dic_meta(&doc, pat_node, SHC2_PATIENT_PROFILE, C4DIC_PATIENT_PROFILE)?;

    let pat_ids = doc
        .get_array(pat_node, "identifier")
        .ok_or(malformed("Patient.identifier is required"))?;
    if pat_ids.len() != 1 {
        return Err(malformed("Patient.identifier must have exactly 1 entry"));
    }
    let pat_id0 = at(pat_ids, 0);
    check_keys(&doc, pat_id0, &["type", "system", "value"])?;
    let pat_id_type = doc
        .get_object(pat_id0, "type")
        .ok_or(malformed("Patient.identifier.type is required"))?;
    let (pt_sys, pt_code) = parse_single_coding_cc(&doc, pat_id_type, false)?;
    if pt_sys.map(|s| s.as_bytes()) != Some(CS_V2_0203) || pt_code != Some("MB") {
        return Err(malformed("Patient.identifier.type must be v2-0203#MB"));
    }
    let pat_id_sys = doc.opt_str(pat_id0, "system", MAX_IDENT_SYSTEM_LEN)?;
    let pat_member_id = doc.req_str(pat_id0, "value", MAX_ID_LEN)?;
    card.member.member_id = push_checked(m, text_buf, pat_member_id, MAX_ID_LEN)?;

    let pat_names = doc
        .get_array(pat_node, "name")
        .ok_or(malformed("Patient.name is required"))?;
    if pat_names.len() != 1 {
        return Err(malformed("Patient.name must have exactly 1 entry"));
    }
    let name0 = at(pat_names, 0);
    check_keys(&doc, name0, &["family", "given"])?;
    let fam = doc.req_str(name0, "family", MAX_NAME_LEN)?;
    card.member.family = push_checked(m, text_buf, fam, MAX_NAME_LEN)?;
    let givens = doc
        .get_array(name0, "given")
        .ok_or(malformed("Patient.name.given is required"))?;
    if givens.is_empty() || givens.len() > MAX_GIVEN {
        return Err(malformed("Patient.name.given must have 1..4 entries"));
    }
    card.member.ngiven = givens.len() as u8;
    for (gi, &gn) in givens.iter().enumerate() {
        let gs = doc
            .as_str(gn)
            .ok_or(malformed("Patient.name.given entries must be strings"))?;
        let sr = push_checked(m, text_buf, gs, MAX_NAME_LEN)?;
        put(&mut card.member.given, gi, sr);
    }

    if let Some(g) = doc.opt_str(pat_node, "gender", 16)? {
        card.member.gender = parse_gender(g.as_bytes())?;
    }
    let bd = doc.req_str(pat_node, "birthDate", 16)?;
    card.member.birth_days = parse_iso_date(bd.as_bytes())?;

    if let Some(gps) = doc.get(pat_node, "generalPractitioner") {
        let gp_arr = doc
            .as_array(gps)
            .ok_or(malformed("Patient.generalPractitioner must be an array"))?;
        if gp_arr.len() != 1 {
            return Err(malformed("Patient.generalPractitioner must have exactly 1 entry"));
        }
        let pi = pcp_idx.ok_or(malformed("Patient.generalPractitioner requires Practitioner entry"))?;
        check_ref_target(&doc, &bundle, at(gp_arr, 0), pi)?;
    } else if pcp_idx.is_some() {
        return Err(malformed(
            "Practitioner entry is not referenced by Patient.generalPractitioner",
        ));
    }

    // -------------------------------------------------------------------------
    // 2. Parse Organization (Shc2InsuranceCardOrganization + C4DIC-Organization)
    // -------------------------------------------------------------------------
    check_allowed_resource_keys(
        &doc,
        org_node,
        &["identifier", "active", "type", "name", "contact"],
    )?;
    let org_lu = check_c4dic_meta(&doc, org_node, SHC2_ORG_PROFILE, C4DIC_ORG_PROFILE)?;
    if org_lu != pat_lu {
        return Err(malformed("Organization.meta.lastUpdated must match Patient.meta.lastUpdated"));
    }

    if doc.get_bool(org_node, "active") != Some(true) {
        return Err(malformed("Organization.active must be true"));
    }

    let org_types = doc
        .get_array(org_node, "type")
        .ok_or(malformed("Organization.type is required"))?;
    if org_types.len() != 1 {
        return Err(malformed("Organization.type must have exactly 1 entry"));
    }
    let (ot_sys, ot_code) = parse_single_coding_cc(&doc, at(org_types, 0), false)?;
    if ot_sys.map(|s| s.as_bytes()) != Some(CS_ORG_TYPE) || ot_code != Some("pay") {
        return Err(malformed("Organization.type must be organization-type#pay"));
    }

    let payer_name = doc.req_str(org_node, "name", MAX_PAYER_NAME_LEN)?;
    card.payer_name = push_checked(m, text_buf, payer_name, MAX_PAYER_NAME_LEN)?;

    if let Some(oids_node) = doc.get(org_node, "identifier") {
        let oids = doc
            .as_array(oids_node)
            .ok_or(malformed("Organization.identifier must be an array"))?;
        if oids.len() != 1 {
            return Err(malformed("Organization.identifier must have exactly 1 entry"));
        }
        let oid0 = at(oids, 0);
        check_keys(&doc, oid0, &["type", "value"])?;
        let oid_type = doc
            .get_object(oid0, "type")
            .ok_or(malformed("Organization.identifier.type is required"))?;
        let (isys, icode) = parse_single_coding_cc(&doc, oid_type, false)?;
        if isys.map(|s| s.as_bytes()) != Some(CS_C4DIC_ID_TYPE) || icode != Some("payerid") {
            return Err(malformed("Organization.identifier.type must be C4DICIdentifierType#payerid"));
        }
        let pid = doc.req_str(oid0, "value", MAX_PAYER_ID_LEN)?;
        card.payer_id = push_checked(m, text_buf, pid, MAX_PAYER_ID_LEN)?;
    }

    if let Some(contacts_node) = doc.get(org_node, "contact") {
        let contacts = doc
            .as_array(contacts_node)
            .ok_or(malformed("Organization.contact must be an array"))?;
        if contacts.is_empty() || contacts.len() > 6 {
            return Err(malformed("Organization.contact must have 1..6 entries"));
        }
        for &cn in contacts {
            check_keys(&doc, cn, &["purpose", "telecom", "address"])?;
            let purpose_node = doc
                .get_object(cn, "purpose")
                .ok_or(malformed("Organization.contact.purpose is required"))?;
            let (psys, pcode) = parse_single_coding_cc(&doc, purpose_node, true)?;
            let psys_b = psys.unwrap_or("").as_bytes();
            let pcode_b = pcode.unwrap_or("").as_bytes();

            if psys_b == CS_CONTACT_ENTITY && pcode_b == b"PATINF" {
                if doc.get(cn, "address").is_some() {
                    return Err(malformed("PATINF contact must not carry address"));
                }
                let tarr = doc
                    .get_array(cn, "telecom")
                    .ok_or(malformed("PATINF contact requires telecom"))?;
                if tarr.is_empty() || tarr.len() > 2 {
                    return Err(malformed("PATINF contact telecom must have 1..2 entries"));
                }
                for &tn in tarr {
                    check_keys(&doc, tn, &["system", "value", "use"])?;
                    if let Some(u) = doc.opt_str(tn, "use", 16)? {
                        if u != "work" {
                            return Err(malformed("Organization.contact.telecom.use must be work"));
                        }
                    }
                    let tsys = doc.req_str(tn, "system", 16)?;
                    match tsys {
                        "phone" => {
                            if !card.contacts.member_services_phone.is_empty() {
                                return Err(malformed("duplicate member-services phone"));
                            }
                            let v = doc.req_str(tn, "value", MAX_PHONE_LEN)?;
                            card.contacts.member_services_phone =
                                push_checked(m, text_buf, v, MAX_PHONE_LEN)?;
                        }
                        "url" => {
                            if !card.contacts.payer_website.is_empty() {
                                return Err(malformed("duplicate payer website url"));
                            }
                            let v = doc.req_str(tn, "value", MAX_WEBSITE_LEN)?;
                            card.contacts.payer_website =
                                push_checked(m, text_buf, v, MAX_WEBSITE_LEN)?;
                        }
                        _ => return Err(malformed("PATINF telecom.system must be phone or url")),
                    }
                }
            } else if psys_b == CS_CONTACT_ENTITY && pcode_b == b"PAYOR" {
                if doc.get(cn, "telecom").is_some() {
                    return Err(malformed("PAYOR contact must not carry telecom"));
                }
                if !card.contacts.claims_address.is_empty() {
                    return Err(malformed("duplicate PAYOR claims address"));
                }
                let addr = doc
                    .get_object(cn, "address")
                    .ok_or(malformed("PAYOR contact requires address"))?;
                check_keys(&doc, addr, &["use", "type", "text"])?;
                if let Some(u) = doc.opt_str(addr, "use", 16)? {
                    if !matches!(u, "billing" | "work") {
                        return Err(malformed("PAYOR address.use must be billing or work"));
                    }
                }
                if let Some(t) = doc.opt_str(addr, "type", 16)? {
                    if !matches!(t, "postal" | "physical" | "both") {
                        return Err(malformed("invalid PAYOR address.type"));
                    }
                }
                let atxt = doc.req_str(addr, "text", MAX_ADDRESS_LEN)?;
                card.contacts.claims_address = push_checked(m, text_buf, atxt, MAX_ADDRESS_LEN)?;
            } else {
                if doc.get(cn, "address").is_some() {
                    return Err(malformed("phone contact must not carry address"));
                }
                let tarr = doc
                    .get_array(cn, "telecom")
                    .ok_or(malformed("Organization.contact requires telecom"))?;
                if tarr.len() != 1 {
                    return Err(malformed("Organization.contact telecom must have 1 entry"));
                }
                let tn = at(tarr, 0);
                check_keys(&doc, tn, &["system", "value", "use"])?;
                if doc.req_str(tn, "system", 16)? != "phone" {
                    return Err(malformed("contact telecom.system must be phone"));
                }
                if let Some(u) = doc.opt_str(tn, "use", 16)? {
                    if u != "work" {
                        return Err(malformed("contact telecom.use must be work"));
                    }
                }
                let phone = doc.req_str(tn, "value", MAX_PHONE_LEN)?;
                let sr = push_checked(m, text_buf, phone, MAX_PHONE_LEN)?;
                if psys_b == CS_C4DIC_CONTACT_TYPE && pcode_b == b"provider" {
                    if !card.contacts.provider_services_phone.is_empty() {
                        return Err(malformed("duplicate provider contact"));
                    }
                    card.contacts.provider_services_phone = sr;
                } else if psys_b == CS_C4DIC_CONTACT_TYPE && pcode_b == b"pharma" {
                    if !card.contacts.pharmacy_help_phone.is_empty() {
                        return Err(malformed("duplicate pharma contact"));
                    }
                    card.contacts.pharmacy_help_phone = sr;
                } else if psys_b == CS_CONTACT_PURPOSE && pcode_b == b"behavioral-health" {
                    if !card.contacts.behavioral_health_phone.is_empty() {
                        return Err(malformed("duplicate behavioral-health contact"));
                    }
                    card.contacts.behavioral_health_phone = sr;
                } else if psys_b == CS_C4DIC_CONTACT_TYPE && pcode_b == b"virtual" {
                    if !card.contacts.nurse_line_phone.is_empty() {
                        return Err(malformed("duplicate virtual / nurse-line contact"));
                    }
                    card.contacts.nurse_line_phone = sr;
                } else {
                    return Err(malformed("unsupported Organization.contact.purpose"));
                }
            }
        }
    }

    // -------------------------------------------------------------------------
    // 3. Parse Optional RelatedPerson & Practitioner
    // -------------------------------------------------------------------------
    if let Some(si) = sub_idx {
        let sub_node = bundle.entry(si).ok_or(malformed("missing RelatedPerson"))?.resource;
        check_allowed_resource_keys(&doc, sub_node, &["patient", "name"])?;
        check_base_meta(&doc, sub_node, SHC2_SUBSCRIBER_PROFILE)?;
        let sp = doc
            .get_object(sub_node, "patient")
            .ok_or(malformed("RelatedPerson.patient is required"))?;
        check_ref_target(&doc, &bundle, sp, pat_i)?;
        let snames = doc
            .get_array(sub_node, "name")
            .ok_or(malformed("RelatedPerson.name is required"))?;
        if snames.len() != 1 {
            return Err(malformed("RelatedPerson.name must have 1 entry"));
        }
        let sn0 = at(snames, 0);
        check_keys(&doc, sn0, &["text"])?;
        let snt = doc.req_str(sn0, "text", MAX_SUBSCRIBER_NAME_LEN)?;
        card.member.subscriber_name = push_checked(m, text_buf, snt, MAX_SUBSCRIBER_NAME_LEN)?;
    }

    if let Some(pi) = pcp_idx {
        let pcp_node = bundle.entry(pi).ok_or(malformed("missing Practitioner"))?.resource;
        check_allowed_resource_keys(&doc, pcp_node, &["name", "telecom"])?;
        check_base_meta(&doc, pcp_node, SHC2_PCP_PROFILE)?;
        if let Some(pnames_node) = doc.get(pcp_node, "name") {
            let pnames = doc
                .as_array(pnames_node)
                .ok_or(malformed("Practitioner.name must be an array"))?;
            if pnames.len() != 1 {
                return Err(malformed("Practitioner.name must have 1 entry"));
            }
            let pn0 = at(pnames, 0);
            check_keys(&doc, pn0, &["text"])?;
            let pnt = doc.req_str(pn0, "text", MAX_PCP_NAME_LEN)?;
            card.pcp_name = push_checked(m, text_buf, pnt, MAX_PCP_NAME_LEN)?;
        }
        if let Some(ptel_node) = doc.get(pcp_node, "telecom") {
            let ptels = doc
                .as_array(ptel_node)
                .ok_or(malformed("Practitioner.telecom must be an array"))?;
            if ptels.len() != 1 {
                return Err(malformed("Practitioner.telecom must have 1 entry"));
            }
            let pt0 = at(ptels, 0);
            check_keys(&doc, pt0, &["system", "value", "use"])?;
            if doc.req_str(pt0, "system", 16)? != "phone" {
                return Err(malformed("Practitioner.telecom.system must be phone"));
            }
            if let Some(u) = doc.opt_str(pt0, "use", 16)? {
                if u != "work" {
                    return Err(malformed("Practitioner.telecom.use must be work"));
                }
            }
            let pp = doc.req_str(pt0, "value", MAX_PHONE_LEN)?;
            card.pcp_phone = push_checked(m, text_buf, pp, MAX_PHONE_LEN)?;
        }
        if card.pcp_name.is_empty() && card.pcp_phone.is_empty() {
            return Err(malformed("Practitioner must carry name and/or telecom"));
        }
    }

    // -------------------------------------------------------------------------
    // 4. Parse Coverage (Shc2InsuranceCardCoverage + C4DIC-Coverage)
    // -------------------------------------------------------------------------
    check_allowed_resource_keys(
        &doc,
        cov_node,
        &[
            "extension",
            "identifier",
            "status",
            "type",
            "subscriber",
            "subscriberId",
            "beneficiary",
            "relationship",
            "period",
            "payor",
            "class",
            "costToBeneficiary",
        ],
    )?;
    let cov_lu = check_c4dic_meta(&doc, cov_node, SHC2_COV_PROFILE, C4DIC_COV_PROFILE)?;
    if cov_lu != pat_lu {
        return Err(malformed("Coverage.meta.lastUpdated must match Patient.meta.lastUpdated"));
    }

    if let Some(exts_node) = doc.get(cov_node, "extension") {
        let exts = doc
            .as_array(exts_node)
            .ok_or(malformed("Coverage.extension must be an array"))?;
        if exts.len() != 1 {
            return Err(malformed("Coverage.extension may contain only 1 C4DIC-AdditionalCardInformation-extension"));
        }
        let e0 = at(exts, 0);
        check_keys(&doc, e0, &["url", "valueAnnotation"])?;
        let url = doc.req_str(e0, "url", 256)?;
        if url.as_bytes() != EXT_C4DIC_ADDL_CARD_INFO {
            return Err(malformed("unauthorized extension on Coverage"));
        }
        let ann = doc
            .get_object(e0, "valueAnnotation")
            .ok_or(malformed("C4DIC-AdditionalCardInformation-extension requires valueAnnotation"))?;
        check_keys(&doc, ann, &["text"])?;
        let nt = doc.req_str(ann, "text", MAX_CARD_NOTE_LEN)?;
        card.card_note = push_checked(m, text_buf, nt, MAX_CARD_NOTE_LEN)?;
    }

    // Coverage.identifier:memberid (1..1)
    let cov_ids = doc
        .get_array(cov_node, "identifier")
        .ok_or(malformed("Coverage.identifier is required"))?;
    if cov_ids.len() != 1 {
        return Err(malformed("Coverage.identifier must have exactly 1 memberid entry"));
    }
    let cid0 = at(cov_ids, 0);
    check_keys(&doc, cid0, &["type", "system", "value", "assigner"])?;
    let cid_type = doc
        .get_object(cid0, "type")
        .ok_or(malformed("Coverage.identifier.type is required"))?;
    let (ct_sys, ct_code) = parse_single_coding_cc(&doc, cid_type, false)?;
    if ct_sys.map(|s| s.as_bytes()) != Some(CS_V2_0203) || ct_code != Some("MB") {
        return Err(malformed("Coverage.identifier.type must be v2-0203#MB"));
    }
    let cid_sys = doc.req_str(cid0, "system", MAX_IDENT_SYSTEM_LEN)?;
    validate_text(cid_sys.as_bytes(), MAX_IDENT_SYSTEM_LEN)?;
    if let Some(ps) = pat_id_sys {
        if ps != cid_sys {
            return Err(malformed("Patient.identifier.system must match Coverage.identifier.system"));
        }
    }
    if cid_sys != DEFAULT_MEMBER_ID_SYSTEM {
        card.member_id_system = push_checked(m, text_buf, cid_sys, MAX_IDENT_SYSTEM_LEN)?;
        card.has_member_id_system = true;
    }
    let cid_val = doc.req_str(cid0, "value", MAX_ID_LEN)?;
    if cid_val != pat_member_id {
        return Err(malformed("Coverage.identifier.value must match Patient.identifier.value"));
    }
    let assigner = doc
        .get_object(cid0, "assigner")
        .ok_or(malformed("Coverage.identifier.assigner is required"))?;
    check_ref_target(&doc, &bundle, assigner, org_i)?;

    let status_s = doc.req_str(cov_node, "status", 32)?;
    card.status = parse_status(status_s.as_bytes())?;

    let cov_type_node = doc
        .get_object(cov_node, "type")
        .ok_or(malformed("Coverage.type is required"))?;
    let (pt, pt_cc) = parse_plan_type_cc_node(&doc, cov_type_node, m, text_buf)?;
    card.plan_type = pt;
    card.plan_type_cc = pt_cc;

    // subscriber (1..1) -> RelatedPerson if present, else Patient
    let sub_ref_node = doc
        .get_object(cov_node, "subscriber")
        .ok_or(malformed("Coverage.subscriber is required"))?;
    let expected_sub_target = sub_idx.unwrap_or(pat_i);
    check_ref_target(&doc, &bundle, sub_ref_node, expected_sub_target)?;

    let sub_id = doc.req_str(cov_node, "subscriberId", MAX_ID_LEN)?;
    card.member.subscriber_id = push_checked(m, text_buf, sub_id, MAX_ID_LEN)?;

    let ben_node = doc
        .get_object(cov_node, "beneficiary")
        .ok_or(malformed("Coverage.beneficiary is required"))?;
    check_ref_target(&doc, &bundle, ben_node, pat_i)?;

    let rel_node = doc
        .get_object(cov_node, "relationship")
        .ok_or(malformed("Coverage.relationship is required"))?;
    let (rsys, rcode) = parse_single_coding_cc(&doc, rel_node, true)?;
    if rsys.map(|s| s.as_bytes()) != Some(CS_SUB_REL) {
        return Err(malformed("Coverage.relationship must use subscriber-relationship CodeSystem"));
    }
    let rcode_s = rcode.ok_or(malformed("Coverage.relationship.coding.code is required"))?;
    card.member.relationship = parse_relationship(rcode_s.as_bytes())?;

    let per_node = doc
        .get_object(cov_node, "period")
        .ok_or(malformed("Coverage.period is required"))?;
    let (start_d, has_end_d, end_d) = parse_period_node(&doc, per_node)?;
    card.effective_start_days = start_d;
    card.has_effective_end = has_end_d;
    card.effective_end_days = end_d;

    // Check custom vs default meta.lastUpdated now that effective_start_days is known
    let mut def_lu = [0u8; 20];
    format_default_last_updated(start_d, &mut def_lu)?;
    if pat_lu.as_bytes() != &def_lu[..] {
        card.last_updated = push_checked(m, text_buf, pat_lu, MAX_INSTANT_LEN)?;
        card.has_custom_last_updated = true;
    }

    let payors = doc
        .get_array(cov_node, "payor")
        .ok_or(malformed("Coverage.payor is required"))?;
    if payors.len() != 1 {
        return Err(malformed("Coverage.payor must have exactly 1 entry"));
    }
    check_ref_target(&doc, &bundle, at(payors, 0), org_i)?;

    // Coverage.class (closed slices: group, plan, optional rxbin+rxpcn+rxgroup[+rxid])
    let classes = doc
        .get_array(cov_node, "class")
        .ok_or(malformed("Coverage.class is required"))?;
    if classes.len() < 2 || classes.len() > 6 {
        return Err(malformed("Coverage.class must have 2..6 entries"));
    }
    let mut has_group = false;
    let mut has_plan = false;
    let mut has_rxbin = false;
    let mut has_rxpcn = false;
    let mut has_rxgroup = false;
    let mut has_rxid = false;
    for &cl in classes {
        check_keys(&doc, cl, &["type", "value", "name"])?;
        let ctype = doc
            .get_object(cl, "type")
            .ok_or(malformed("Coverage.class.type is required"))?;
        let (csys, ccode) = parse_single_coding_cc(&doc, ctype, true)?;
        if csys.map(|s| s.as_bytes()) != Some(CS_COV_CLASS) {
            return Err(malformed("Coverage.class.type must use coverage-class CodeSystem"));
        }
        let ccode_s = ccode.ok_or(malformed("Coverage.class.type.code is required"))?;
        match ccode_s {
            "group" => {
                if has_group {
                    return Err(malformed("duplicate Coverage.class[group]"));
                }
                has_group = true;
                let v = doc.req_str(cl, "value", MAX_GROUP_NUM_LEN)?;
                card.group_number = push_checked(m, text_buf, v, MAX_GROUP_NUM_LEN)?;
                if let Some(nm) = doc.opt_str(cl, "name", MAX_GROUP_NAME_LEN)? {
                    card.group_name = push_checked(m, text_buf, nm, MAX_GROUP_NAME_LEN)?;
                }
            }
            "plan" => {
                if has_plan {
                    return Err(malformed("duplicate Coverage.class[plan]"));
                }
                if doc.get(cl, "name").is_some() {
                    return Err(malformed("Coverage.class[plan].name is disallowed"));
                }
                has_plan = true;
                let v = doc.req_str(cl, "value", MAX_PLAN_NAME_LEN)?;
                card.plan_name = push_checked(m, text_buf, v, MAX_PLAN_NAME_LEN)?;
            }
            "rxbin" => {
                if has_rxbin {
                    return Err(malformed("duplicate Coverage.class[rxbin]"));
                }
                has_rxbin = true;
                let v = doc.req_str(cl, "value", 6)?;
                card.pharmacy.rx_bin = parse_rx_bin(v.as_bytes())?;
                if let Some(pbm) = doc.opt_str(cl, "name", MAX_PBM_NAME_LEN)? {
                    card.pharmacy.pbm_name = push_checked(m, text_buf, pbm, MAX_PBM_NAME_LEN)?;
                }
            }
            "rxpcn" => {
                if has_rxpcn {
                    return Err(malformed("duplicate Coverage.class[rxpcn]"));
                }
                if doc.get(cl, "name").is_some() {
                    return Err(malformed("Coverage.class[rxpcn].name is disallowed"));
                }
                has_rxpcn = true;
                let v = doc.req_str(cl, "value", MAX_RX_SHORT_LEN)?;
                card.pharmacy.rx_pcn = push_checked(m, text_buf, v, MAX_RX_SHORT_LEN)?;
            }
            "rxgroup" => {
                if has_rxgroup {
                    return Err(malformed("duplicate Coverage.class[rxgroup]"));
                }
                if doc.get(cl, "name").is_some() {
                    return Err(malformed("Coverage.class[rxgroup].name is disallowed"));
                }
                has_rxgroup = true;
                let v = doc.req_str(cl, "value", MAX_RX_SHORT_LEN)?;
                card.pharmacy.rx_group = push_checked(m, text_buf, v, MAX_RX_SHORT_LEN)?;
            }
            "rxid" => {
                if has_rxid {
                    return Err(malformed("duplicate Coverage.class[rxid]"));
                }
                if doc.get(cl, "name").is_some() {
                    return Err(malformed("Coverage.class[rxid].name is disallowed"));
                }
                has_rxid = true;
                let v = doc.req_str(cl, "value", MAX_ID_LEN)?;
                card.pharmacy.rx_id = push_checked(m, text_buf, v, MAX_ID_LEN)?;
            }
            _ => return Err(malformed("unsupported Coverage.class slice")),
        }
    }
    if !has_group || !has_plan {
        return Err(malformed("Coverage.class requires group and plan"));
    }
    let any_rx = has_rxbin || has_rxpcn || has_rxgroup || has_rxid;
    if any_rx {
        if !(has_rxbin && has_rxpcn) {
            return Err(malformed("pharmacy routing requires rxbin and rxpcn"));
        }
        card.pharmacy.present = true;
    }

    // Parse Coverage.costToBeneficiary (if present)
    let mut cov_costs: [ParsedCovCost<'_>; MAX_COST_SHARING] = [ParsedCovCost {
        benefit: 0,
        benefit_cc: CustomCC::default(),
        c4dic_net: None,
        val: ParsedC4dicVal::Money(0),
        matched: false,
    }; MAX_COST_SHARING];
    let mut ncov = 0usize;
    if let Some(ctb_node) = doc.get(cov_node, "costToBeneficiary") {
        let arr = doc
            .as_array(ctb_node)
            .ok_or(malformed("Coverage.costToBeneficiary must be an array"))?;
        if arr.is_empty() || arr.len() > MAX_COST_SHARING {
            return Err(malformed("Coverage.costToBeneficiary must have 1..16 entries"));
        }
        for (i, &item) in arr.iter().enumerate() {
            let parsed = parse_cov_cost_item(&doc, item, m, text_buf)?;
            if let Some(slot) = cov_costs.get_mut(i) {
                *slot = parsed;
            }
        }
        ncov = arr.len();
    }

    // Enforce Coverage.costToBeneficiary <-> InsurancePlan pairing invariant
    if (ncov > 0) != plan_idx.is_some() {
        return Err(malformed(
            "Coverage.costToBeneficiary and InsurancePlan must be present or absent together",
        ));
    }

    // -------------------------------------------------------------------------
    // 5. Parse Optional InsurancePlan (Shc2InsuranceCardPlan)
    // -------------------------------------------------------------------------
    if let Some(pli) = plan_idx {
        let ip_node = bundle.entry(pli).ok_or(malformed("missing InsurancePlan"))?.resource;
        check_allowed_resource_keys(
            &doc,
            ip_node,
            &["status", "type", "name", "period", "ownedBy", "plan"],
        )?;
        check_base_meta(&doc, ip_node, SHC2_PLAN_PROFILE)?;

        let ip_status = doc.req_str(ip_node, "status", 16)?;
        if ip_status.as_bytes() != insurance_plan_status_str(card.status) {
            return Err(malformed("InsurancePlan.status does not match Coverage.status"));
        }
        let ip_types = doc
            .get_array(ip_node, "type")
            .ok_or(malformed("InsurancePlan.type is required"))?;
        if ip_types.len() != 1 {
            return Err(malformed("InsurancePlan.type must have 1 entry"));
        }
        let (ipt, ipt_cc) = parse_plan_type_cc_node(&doc, at(ip_types, 0), m, text_buf)?;
        if !plan_types_equal(text_buf, card.plan_type, &card.plan_type_cc, ipt, &ipt_cc) {
            return Err(malformed("InsurancePlan.type must match Coverage.type"));
        }

        let ip_name = doc.req_str(ip_node, "name", MAX_PLAN_NAME_LEN)?;
        if ip_name.as_bytes() != text_buf.slice_ref(card.plan_name) {
            return Err(malformed("InsurancePlan.name must match Coverage.class[plan].value"));
        }

        let ip_per = doc
            .get_object(ip_node, "period")
            .ok_or(malformed("InsurancePlan.period is required"))?;
        let (ps, phe, pe) = parse_period_node(&doc, ip_per)?;
        if ps != card.effective_start_days || phe != card.has_effective_end || pe != card.effective_end_days {
            return Err(malformed("InsurancePlan.period must match Coverage.period"));
        }

        let owned_by = doc
            .get_object(ip_node, "ownedBy")
            .ok_or(malformed("InsurancePlan.ownedBy is required"))?;
        check_ref_target(&doc, &bundle, owned_by, org_i)?;

        let plans = doc
            .get_array(ip_node, "plan")
            .ok_or(malformed("InsurancePlan.plan is required"))?;
        if plans.len() != 1 {
            return Err(malformed("InsurancePlan.plan must have 1 entry"));
        }
        let p0 = at(plans, 0);
        check_keys(&doc, p0, &["identifier", "type", "generalCost", "specificCost"])?;

        let pids = doc
            .get_array(p0, "identifier")
            .ok_or(malformed("InsurancePlan.plan.identifier is required"))?;
        if pids.len() != 1 {
            return Err(malformed("InsurancePlan.plan.identifier must have 1 entry"));
        }
        check_keys(&doc, at(pids, 0), &["value"])?;
        let pgrp = doc.req_str(at(pids, 0), "value", MAX_GROUP_NUM_LEN)?;
        if pgrp.as_bytes() != text_buf.slice_ref(card.group_number) {
            return Err(malformed("InsurancePlan.plan.identifier.value must match Coverage groupNumber"));
        }

        let p0_type = doc
            .get_object(p0, "type")
            .ok_or(malformed("InsurancePlan.plan.type is required"))?;
        let (p0t, p0t_cc) = parse_plan_type_cc_node(&doc, p0_type, m, text_buf)?;
        if !plan_types_equal(text_buf, card.plan_type, &card.plan_type_cc, p0t, &p0t_cc) {
            return Err(malformed("InsurancePlan.plan.type must match Coverage.type"));
        }

        let mut count = 0usize;

        // Parse generalCost (deductible-ind, deductible-fam, oop-max-ind, oop-max-fam)
        if let Some(gc_node) = doc.get(p0, "generalCost") {
            let gcs = doc
                .as_array(gc_node)
                .ok_or(malformed("generalCost must be an array"))?;
            if gcs.is_empty() {
                return Err(malformed("generalCost must not be empty"));
            }
            for &gc in gcs {
                if count >= MAX_COST_SHARING {
                    return Err(limit("costSharing entries exceed maximum of 16"));
                }
                check_keys(&doc, gc, &["type", "cost", "comment"])?;
                let gtype = doc
                    .get_object(gc, "type")
                    .ok_or(malformed("generalCost.type is required"))?;
                let (benefit, _, c4dic_net) = parse_benefit_cc_node(&doc, gtype, m, text_buf)?;
                if !is_plan_limit_benefit(benefit) {
                    return Err(malformed(
                        "generalCost only accepts deductible and out-of-pocket max benefits",
                    ));
                }
                let gcost = doc
                    .get_object(gc, "cost")
                    .ok_or(malformed("generalCost.cost is required"))?;
                check_keys(&doc, gcost, &["value", "currency"])?;
                if doc.req_str(gcost, "currency", 16)? != "USD" {
                    return Err(malformed("generalCost.cost.currency must be USD"));
                }
                let val_node = doc
                    .get(gcost, "value")
                    .ok_or(malformed("generalCost.cost.value is required"))?;
                let dec = doc
                    .as_decimal(val_node)
                    .ok_or(malformed("generalCost.cost.value must be a JSON number"))?;
                let cents = parse_usd_cents(dec, MAX_AMOUNT_CENTS)?;

                let comment = doc.req_str(gc, "comment", 128)?;
                let (net, opt_note) = parse_general_cost_comment(comment)?;
                if let Some(cn) = c4dic_net {
                    if cn != net {
                        return Err(malformed("generalCost C4DIC coding network disagrees with comment"));
                    }
                }
                let note = if let Some(n) = opt_note {
                    push_checked(m, text_buf, n, MAX_COST_NOTE_LEN)?
                } else {
                    StrRef::EMPTY
                };
                put(
                    &mut card.cost_sharing,
                    count,
                    CostSharingEntry {
                        benefit,
                        benefit_cc: CustomCC::default(),
                        network: net,
                        kind: KIND_AMOUNT,
                        value: cents,
                        note,
                    },
                );
                count += 1;
            }
        }

        // Parse specificCost (medical, pharmacy, other)
        if let Some(sc_node) = doc.get(p0, "specificCost") {
            let scs = doc
                .as_array(sc_node)
                .ok_or(malformed("specificCost must be an array"))?;
            if scs.is_empty() || scs.len() > 3 {
                return Err(malformed("specificCost must have 1..3 categories"));
            }
            let mut seen_cats = 0u8;
            for &sc in scs {
                check_keys(&doc, sc, &["category", "benefit"])?;
                let cat_node = doc
                    .get_object(sc, "category")
                    .ok_or(malformed("specificCost.category is required"))?;
                let (csys, ccode) = parse_single_coding_cc(&doc, cat_node, true)?;
                if csys.map(|s| s.as_bytes()) != Some(CS_BENEFIT_CAT) {
                    return Err(malformed("specificCost.category must use shc2-insurance-benefit-category"));
                }
                let cat_kind: u8 = match ccode.unwrap_or("") {
                    "medical" => 0,
                    "pharmacy" => 1,
                    "other" => 2,
                    _ => return Err(malformed("invalid specificCost.category code")),
                };
                if (seen_cats & (1 << cat_kind)) != 0 {
                    return Err(malformed("duplicate specificCost category"));
                }
                seen_cats |= 1 << cat_kind;

                let bens = doc
                    .get_array(sc, "benefit")
                    .ok_or(malformed("specificCost.benefit is required"))?;
                if bens.is_empty() || bens.len() > MAX_COST_SHARING {
                    return Err(malformed("specificCost.benefit must have 1..16 entries"));
                }
                for &bn in bens {
                    check_keys(&doc, bn, &["type", "cost"])?;
                    let btype = doc
                        .get_object(bn, "type")
                        .ok_or(malformed("specificCost.benefit.type is required"))?;
                    let (benefit, benefit_cc, _) = parse_benefit_cc_node(&doc, btype, m, text_buf)?;
                    let ok_cat = match cat_kind {
                        0 => benefit <= 4 || benefit == 8 || benefit == 9,
                        1 => (5..=7).contains(&benefit),
                        _ => benefit == BENEFIT_CUSTOM,
                    };
                    if !ok_cat {
                        return Err(malformed("benefit does not match specificCost.category"));
                    }

                    let costs = doc
                        .get_array(bn, "cost")
                        .ok_or(malformed("specificCost.benefit.cost is required"))?;
                    if costs.is_empty() || costs.len() > 3 {
                        return Err(malformed("specificCost.benefit.cost must have 1..3 entries"));
                    }
                    for &cn in costs {
                        if count >= MAX_COST_SHARING {
                            return Err(limit("costSharing entries exceed maximum of 16"));
                        }
                        check_keys(&doc, cn, &["type", "applicability", "qualifiers", "value"])?;

                        let ktype = doc
                            .get_object(cn, "type")
                            .ok_or(malformed("cost.type is required"))?;
                        let (ksys, kcode) = parse_single_coding_cc(&doc, ktype, true)?;
                        if ksys.map(|s| s.as_bytes()) != Some(CS_COST_KIND) {
                            return Err(malformed("cost.type must use shc2-insurance-cost-kind"));
                        }
                        let kind = parse_cost_kind(kcode.unwrap_or("").as_bytes())?;

                        let app = doc
                            .get_object(cn, "applicability")
                            .ok_or(malformed("cost.applicability is required"))?;
                        let (asys, acode) = parse_single_coding_cc(&doc, app, true)?;
                        if asys.map(|s| s.as_bytes()) != Some(CS_APPLICABILITY) {
                            return Err(malformed("cost.applicability must use applicability CodeSystem"));
                        }
                        let network = parse_network(acode.unwrap_or("").as_bytes())?;

                        let note = if let Some(qnode) = doc.get(cn, "qualifiers") {
                            let qarr = doc
                                .as_array(qnode)
                                .ok_or(malformed("cost.qualifiers must be an array"))?;
                            if qarr.len() != 1 {
                                return Err(malformed("cost.qualifiers must have 1 entry"));
                            }
                            let q0 = at(qarr, 0);
                            check_keys(&doc, q0, &["text"])?;
                            let qt = doc.req_str(q0, "text", MAX_COST_NOTE_LEN)?;
                            push_checked(m, text_buf, qt, MAX_COST_NOTE_LEN)?
                        } else {
                            StrRef::EMPTY
                        };

                        let value: u32 = if kind == KIND_TEXT {
                            if note.is_empty() {
                                return Err(malformed("text cost kind requires qualifiers[0].text"));
                            }
                            if doc.get(cn, "value").is_some() {
                                return Err(malformed("text cost kind must omit cost.value"));
                            }
                            0
                        } else {
                            let val_obj = doc
                                .get_object(cn, "value")
                                .ok_or(malformed("cost.value is required"))?;
                            check_keys(&doc, val_obj, &["value", "unit", "system", "code"])?;
                            let v_node = doc
                                .get(val_obj, "value")
                                .ok_or(malformed("cost.value.value is required"))?;
                            let unit = doc.req_str(val_obj, "unit", 16)?;
                            let vsys = doc.req_str(val_obj, "system", 64)?;
                            let vcode = doc.req_str(val_obj, "code", 16)?;

                            match kind {
                                KIND_COPAY => {
                                    if unit != "USD" || vsys.as_bytes() != CS_ISO_4217 || vcode != "USD" {
                                        return Err(malformed("copay cost.value must be USD"));
                                    }
                                    let dec = doc
                                        .as_decimal(v_node)
                                        .ok_or(malformed("cost.value.value must be a JSON number"))?;
                                    parse_usd_cents(dec, MAX_COPAY_CENTS)?
                                }
                                KIND_AMOUNT => {
                                    if unit != "USD" || vsys.as_bytes() != CS_ISO_4217 || vcode != "USD" {
                                        return Err(malformed("amount cost.value must be USD"));
                                    }
                                    let dec = doc
                                        .as_decimal(v_node)
                                        .ok_or(malformed("cost.value.value must be a JSON number"))?;
                                    parse_usd_cents(dec, MAX_AMOUNT_CENTS)?
                                }
                                KIND_NO_CHARGE => {
                                    if unit != "USD" || vsys.as_bytes() != CS_ISO_4217 || vcode != "USD" {
                                        return Err(malformed("no-charge cost.value must be USD"));
                                    }
                                    let dec = doc
                                        .as_decimal(v_node)
                                        .ok_or(malformed("cost.value.value must be a JSON number"))?;
                                    let c = parse_usd_cents(dec, 0)?;
                                    c
                                }
                                KIND_COINSURANCE | KIND_DED_THEN_COINS => {
                                    if unit != "%" || vsys.as_bytes() != CS_UCUM || vcode != "%" {
                                        return Err(malformed("coinsurance cost.value must be UCUM %"));
                                    }
                                    let pct = doc
                                        .as_strict_u64(v_node)
                                        .ok_or(malformed("coinsurance percentage must be an integer"))?;
                                    if pct > MAX_COINSURANCE_PCT as u64 {
                                        return Err(malformed("coinsurance percentage must be 0..=100"));
                                    }
                                    pct as u32
                                }
                                _ => return Err(malformed("invalid cost kind")),
                            }
                        };

                        validate_cost_entry(benefit, kind, value)?;
                        put(
                            &mut card.cost_sharing,
                            count,
                            CostSharingEntry {
                                benefit,
                                benefit_cc,
                                network,
                                kind,
                                value,
                                note,
                            },
                        );
                        count += 1;
                    }
                }
            }
        }

        if count == 0 {
            return Err(malformed("InsurancePlan.plan must carry at least one cost entry"));
        }
        card.ncost = count as u8;

        // Insertion-sort canonically by (benefit, benefit_cc, network) and reject duplicates
        for i in 1..count {
            let key = at_cost(&card.cost_sharing, i);
            let mut j = i;
            while j > 0 {
                let prev = at_cost(&card.cost_sharing, j - 1);
                match cmp_cost_entry(text_buf, &prev, &key) {
                    core::cmp::Ordering::Greater => {
                        put(&mut card.cost_sharing, j, prev);
                        j -= 1;
                    }
                    core::cmp::Ordering::Equal => {
                        return Err(malformed("duplicate (benefit, network) cost-sharing entry"));
                    }
                    core::cmp::Ordering::Less => break,
                }
            }
            put(&mut card.cost_sharing, j, key);
        }

        // Verify Coverage.costToBeneficiary matches InsurancePlan 1-to-1 (and refine $0 plan limits)
        verify_cov_costs_match(m, text_buf, card, &mut cov_costs, ncov)?;
    }

    Ok(())
}
