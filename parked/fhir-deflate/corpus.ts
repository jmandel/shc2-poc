// The SMART Health Cards example Bundles used to build and measure the codecs.
//
// Distinct files only: example-01-a is byte-identical to example-00-a,
// reference-implementation/examples/bundle.json to example-vnext-a, and
// carin-ins-card-raw.json to CARIN_INS_CD-bundle-01.json.
//
// "train" files are the only ones the dictionary builder (../fhir-deflate-dict/build-dict.ts)
// reads. "holdout" files are never shown to it. Caveats on independence:
//   - example-03-a and example-vnext-a are COVID immunization cards built from the same
//     template as example-00-a (same element layout, CVX system), so they are in-distribution;
//   - example-02-a is the Health Cards rendering of an IPS document and shares structure and
//     some codes with IPS_IG-bundle-01 (train), but different text, ids and dates;
//   - the CARIN insurance card (Coverage resources) is the only out-of-distribution file.
// CARIN_INS_CD-bundle-01.json is a bare entry array; it is wrapped here as
// {"resourceType":"Bundle","type":"collection","entry":[...]}.

const IMAGES = new URL("../../../specs/smart-health-cards-and-links/input/images/", import.meta.url);

export interface CorpusFile {
  name: string;
  role: "train" | "holdout";
  json: string; // minified (JSON.stringify of the parsed file)
  bytes: Uint8Array;
}

const FILES: [string, CorpusFile["role"]][] = [
  ["example-00-a-fhirBundle.json", "train"],
  ["IPS_IG-bundle-01.json", "train"],
  ["example-03-a-fhirBundle.json", "holdout"],
  ["example-vnext-a-fhirBundle.json", "holdout"],
  ["example-02-a-fhirBundle.json", "holdout"],
  ["CARIN_INS_CD-bundle-01.json", "holdout"],
];

export async function loadCorpus(): Promise<CorpusFile[]> {
  const out: CorpusFile[] = [];
  for (const [name, role] of FILES) {
    let v = JSON.parse(await Bun.file(new URL(name, IMAGES)).text());
    if (Array.isArray(v)) v = { resourceType: "Bundle", type: "collection", entry: v };
    const json = JSON.stringify(v);
    out.push({ name, role, json, bytes: new TextEncoder().encode(json) });
  }
  return out;
}
