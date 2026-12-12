"""Check exported examples against the actual independently published profiles."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

demo = Path(sys.argv[1]).resolve()
jar = Path(os.environ["FHIR_VALIDATOR_JAR"]).resolve()
with TemporaryDirectory() as work:
    root = Path(work)
    ig = root / "ig"
    records = root / "records"
    ig.mkdir()
    records.mkdir()
    for name in ["Immunization.json", "kinds.json"]:
        shutil.copy(Path(__file__).with_name(name), ig)
    expected = {}
    for profile in (demo / "publication").glob("StructureDefinition-*.json"):
        shutil.copy(profile, ig)
        url = json.loads(profile.read_text())["url"]
        mode = url.rsplit("-", 1)[1]
        for name in ["strict", "open", "second", "generic"]:
            bundle = json.loads((demo / (name + ".json")).read_text())["bundle"]
            bundle.setdefault("meta", {})["profile"] = [url]
            filename = f"{mode}-{name}.json"
            (records / filename).write_text(json.dumps(bundle))
            expected[filename] = name == "strict" or (mode == "open" and name != "generic")
    result = subprocess.run(["java", "-Djava.io.tmpdir=" + work, "-Xmx2304m", "-jar", str(jar), "records", "-ig", "ig",
                             "-version", "4.0.1", "-tx", "n/a", "-extension", "any",
                             "-output", "result.json"], cwd=root)
    if result.returncode not in (0, 1) or len(expected) != 8:
        raise SystemExit("Validator or input failure")
    for entry in json.loads((root / "result.json").read_text())["entry"]:
        outcome = entry["resource"]
        filename = Path(next(e["valueString"] for e in outcome["extension"]
                             if e["url"].endswith("operationoutcome-file"))).name
        errors = [i.get("details", {}).get("text", i.get("diagnostics", ""))
                  for i in outcome["issue"] if i["severity"] in ("fatal", "error")]
        failures = [e for e in errors if "Constraint failed: card-vaccination-history-" in e]
        print(filename, errors)
        if expected.pop(filename) != (not failures):
            raise SystemExit("Shape mismatch " + filename)
    if expected:
        raise SystemExit("Missing validation results")
