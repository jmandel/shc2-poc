"""Review-only pilot on Observation packs. Candidate sources are pinned, never arbitrary examples."""

from collections import defaultdict
import argparse
import json
import subprocess
from pathlib import Path

from controls import HERE, ROOT, R4, CACHE, read_obj, put, measure, variant as model

US = CACHE / "hl7.fhir.us.core#8.0.1/package"
PILOTS = {"bp-smbp": ["blood-pressure"], "growth-chart": ["body-height", "body-weight"]}


def load(folder, name):
    if json.loads((folder / "package.json").read_text())["license"] != "CC0-1.0":
        raise ValueError("Unreviewed license")
    return json.loads((folder / (name + ".json")).read_text())


def codes():
    obs = {e["path"]: e for e in load(R4, "StructureDefinition-Observation")["snapshot"]["element"]}
    vs = load(R4, "ValueSet-observation-status")
    cs = load(R4, "CodeSystem-observation-status")
    binding = obs["Observation.status"]["binding"]
    if (
        binding["strength"] != "required"
        or binding["valueSet"] != vs["url"] + "|" + vs["version"]
        or vs["compose"] != {"include": [{"system": cs["url"]}]}
        or cs["content"] != "complete"
    ):
        raise ValueError("Binding is not a full required system")

    def expand(nodes):
        for c in nodes:
            yield c["code"]
            yield from expand(c.get("concept", []))

    result = list(expand(cs["concept"]))
    if not result or len(set(result)) != len(result) or len(result) != cs.get("count", len(result)):
        raise ValueError("Incomplete expansion")
    targets = obs["Observation.subject"]["type"][0]["targetProfile"]
    if "http://hl7.org/fhir/StructureDefinition/Patient" not in targets:
        raise ValueError("No reviewed Patient target")
    paths = [
        k.split(".")[1]
        for k, e in obs.items()
        if k.count(".") == 1 and not e["min"] and k not in ("Observation.id", "Observation.identifier")
    ]
    return dict(codes=result, paths=paths)


def candidates(family, stats):
    pack = json.loads(subprocess.check_output(["git", "show", "835ef8f:packs/" + family + ".json"], cwd=ROOT))
    if pack["roles"]["patient"] != "Patient":
        raise ValueError("Role changed")
    cases = {}
    provenance = {}

    def propose(tag, values, source):
        patch = {"predict": values}
        cases[tag] = patch
        provenance[tag] = source

    propose(
        "role", {"Observation.subject": [{"$ref": "patient"}]}, "R4 Observation.subject + reviewed Pack roles"
    )
    patterns = defaultdict(list)
    for profile in PILOTS[family]:
        for e in load(US, "StructureDefinition-us-core-" + profile)["differential"]["element"]:
            path = e["path"]
            if (
                path not in ("Observation.code", "Observation.component.code")
                or "patternCodeableConcept" not in e
            ):
                continue
            (coding,) = e["patternCodeableConcept"]["coding"]
            if coding["system"] != "http://loinc.org" or coding["code"] not in (
                "85354-9",
                "8480-6",
                "8462-4",
                "8302-2",
                "29463-7",
            ):
                raise ValueError("Unexpected pattern")
            patterns[path].append({"coding": [{"system": coding["system"], "code": coding["code"]}]})
    for path, options in patterns.items():
        propose("pattern-" + path, {path: options}, "US Core " + ", ".join(PILOTS[family]))
    if family == "bp-smbp":
        units = {}
        for e in load(R4, "StructureDefinition-bp")["differential"]["element"]:
            path = e["path"]
            for suffix, key, expected in [
                ("code", "fixedCode", "mm[Hg]"),
                ("system", "fixedUri", "http://unitsofmeasure.org"),
            ]:
                if path == "Observation.component.valueQuantity." + suffix and e.get(key) == expected:
                    units[path] = [expected]
        if len(units) != 2:
            raise ValueError("Unreviewed fixed pair")
        propose("units", units, "R4 bp component fixed system and code")
    # Symmetric half-count smoothing. Presence is an estimate of P(absent).
    mask = {
        "any:Observation."
        + k.removesuffix("[x]"): round(65535 * (stats["count"] - x + 0.5) / (stats["count"] + 1))
        for k, x in stats["presence"].items()
    }
    cases["presence"] = {"prior": {"presence_p0": mask}}
    counts = {k: 1 + n for k, n in stats["status"].items()}
    cases["status"] = {"prior": {"enum_weights": {"Observation.status": counts}}}
    provenance.update(
        presence="R4 Observation optional fields + training counts",
        status="R4 required observation-status binding + training counts",
    )
    # Existing predictions are priced by withdrawing them. Others are priced as additions.
    for name, patch in cases.items():
        for path, values in patch.get("predict", {}).items():
            overlap = [x in pack["predict"].get(path, []) for x in values]
            if any(overlap):
                if not all(overlap):
                    raise ValueError("Partially overlapping candidate")
                patch["remove"] = patch.pop("predict")
                break
    return cases, provenance


def variant(family, patches):
    def change(domain, m, o):
        if domain != family:
            return
        view = read_obj(o, m["view"][0])
        prior = read_obj(o, m["prior"][-1])
        for patch in patches:
            for op in ["predict", "remove"]:
                for path, options in patch.get(op, {}).items():
                    rt, member = path.split(".", 1)
                    for value in options:
                        p = dict(resourceType=rt, member=member, value=value)
                        if op == "remove":
                            view["predictions"].remove(p)
                        else:
                            view["predictions"].append(p)
            for key, fields in patch.get("prior", {}).items():
                for path, value in fields.items():
                    prior.setdefault(key, {})[path] = value
                    if key == "presence_p0":
                        prior[key]["p:" + path[4:]] = value
        m["view"][0] = put(o, 6, view)
        m["prior"][-1] = put(o, 4, prior)

    return change


def price(before, after, family, train):
    prices = {}
    for a, b in zip(before["rows"], after["rows"], strict=True):
        if a["sha"] != b["sha"]:
            raise ValueError("Unpaired row")
        if a["family"] != family:
            continue
        split = "training" if a["sha"] == train else "related" if a["mode"] == "samples" else a["mode"]
        row = prices.setdefault(split, defaultdict(int))
        row["n"] += 1
        for k in ("size", "hits", "misses", "pred", "escape"):
            row[k] += b[k] - a[k]
        for t in (769, 1179, 1633, 2197, 2839):
            row["gains"] += b["size"] <= t < a["size"]
            row["losses"] += a["size"] <= t < b["size"]
    return prices


def main():
    import os

    os.environ["PACK_PILOT"] = "1"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("scratch", type=Path)
    parser.add_argument("review", type=Path)
    args = parser.parse_args()
    root = args.root.resolve()
    dest = args.scratch.resolve()
    dest.mkdir(parents=True, exist_ok=True)
    train = json.loads(
        subprocess.check_output(["bun", HERE / "train.ts"], input=json.dumps(codes()).encode(), cwd=ROOT)
    )
    modes = ["samples", "independent", "boundary"]
    before = measure(root, dest, "pilot", modes)
    report = {
        "sources": [
            "hl7.fhir.r4.core#4.0.1 (CC0-1.0)",
            "hl7.fhir.us.core#8.0.1 (CC0-1.0)",
            "Pack roles and synthetic records (MIT)",
        ],
        "pilots": {},
    }
    for s in train:
        family = s["family"]
        cases, provenance = candidates(family, s)
        patches = {k: [v] for k, v in cases.items()}
        patches["joint"] = [c for c in cases.values() if "remove" not in c]
        if family == "bp-smbp":
            compact = cases["pattern-Observation.component.code"]
            patches["compact"] = [cases["units"], compact]
            # Common LOINC displays as literal alternatives. Never read patient text.
            display = json.loads(json.dumps(compact))
            for item, name in zip(
                display["predict"]["Observation.component.code"],
                ["Systolic blood pressure", "Diastolic blood pressure"],
                strict=True,
            ):
                item["coding"][0]["display"] = name
            patches["displays"] = [*patches["compact"], display]
            patches["expanded"] = [
                *patches["displays"],
                {"predict": {"Observation.component.valueQuantity.unit": ["mmHg"]}},
            ]
        mask = cases["presence"]["prior"]["presence_p0"]
        vals = list(mask.values())
        patches["rotated"] = [{"prior": {"presence_p0": dict(zip(mask, vals[1:] + vals[:1]))}}]
        # Same datatype but an unrelated standard unit, an intentional miss.
        unit = (
            "Observation.component.valueQuantity.code"
            if family == "bp-smbp"
            else "Observation.valueQuantity.code"
        )
        patches["negative"] = [{"predict": {unit: ["[in_i]"]}}]
        results = {}
        for tag, changes in patches.items():
            after = measure(root, dest, family + "-" + tag, modes, variant(family, changes))
            results[tag] = price(before, after, family, s["sha"])
        if family == "bp-smbp":
            # Recheck the public-only patch after the independently selected
            # shared phrases and vocabulary. Include every extra-coding stress.
            common = model(root, None, "common0,base-loinc+ucum+cvx")
            compact = variant(family, patches["compact"])

            def together(domain, m, o):
                common(domain, m, o)
                compact(domain, m, o)

            broader = [*modes, "coding"]
            a = measure(root, dest, "common", broader, common)
            b = measure(root, dest, "combined", broader, together)
            results["compactAfterCommon"] = price(a, b, family, s["sha"])
        for split in results.values():
            for row in split.values():
                for key in ("pred", "escape"):
                    row[key] = round(row[key], 3)
        report["pilots"][family] = {
            "trainingSha256": s["sha"],
            "patches": cases,
            "sources": provenance,
            "controls": {k: v[-1] for k, v in patches.items() if k in ("negative", "expanded", "displays")},
            "delta": results,
        }
    args.review.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
