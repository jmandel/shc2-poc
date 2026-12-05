#!/usr/bin/env bun
/**
 * Fetches and verifies real official HL7 FHIR IPS terminologies from:
 *   - https://r4.ontoserver.csiro.au/fhir (SNOMED CT IPS Free Set ValueSets, LOINC, IPS absent-unknown)
 *   - https://tx.fhir.org/r4 (International SNOMED CT, EDQM Dose Forms & Routes, IPS Vaccines, LOINC)
 *
 * Outputs:
 *   - scripts/vocab-snapshot.json (verified canonical concepts grouped by subset)
 *   - rust/core/src/vocab_data.rs (blocked front-coded + recursive BPE compressed #![no_std] Rust table)
 *
 * Usage:
 *   bun codecs/ips-summary/scripts/fetch-ips-vocab.ts           # fetch live + generate vocab_data.rs
 *   bun codecs/ips-summary/scripts/fetch-ips-vocab.ts --gen     # regenerate vocab_data.rs from snapshot
 */

import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

const SCRIPT_DIR = dirname(new URL(import.meta.url).pathname);
const SNAPSHOT_PATH = join(SCRIPT_DIR, "vocab-snapshot.json");
const RUST_OUT_PATH = join(SCRIPT_DIR, "..", "rust", "core", "src", "vocab_data.rs");

const ONTO = "https://r4.ontoserver.csiro.au/fhir";
const TX = "https://tx.fhir.org/r4";

export const SYSTEMS = [
  "http://snomed.info/sct",                                          // 0
  "http://standardterms.edqm.eu",                                    // 1
  "http://loinc.org",                                                // 2
  "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",     // 3
] as const;

export interface Concept {
  system: string;
  code: string;
  display: string;
}

export interface Snapshot {
  fetchedAt: string;
  subsets: Record<string, Concept[]>;
}

async function fetchJson(url: string, retries = 3): Promise<any> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: "application/fhir+json" } });
      if (!res.ok) {
        if (attempt < retries && (res.status >= 500 || res.status === 429)) {
          await Bun.sleep(500 * attempt);
          continue;
        }
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await res.json();
    } catch (err) {
      if (attempt === retries) throw err;
      await Bun.sleep(500 * attempt);
    }
  }
}

async function expandValueSet(base: string, vsUrl: string, pageSize = 10000): Promise<Concept[]> {
  const out: Concept[] = [];
  let offset = 0;
  let total = Infinity;
  while (offset < total) {
    const url = `${base}/ValueSet/$expand?url=${encodeURIComponent(vsUrl)}&count=${pageSize}&offset=${offset}`;
    const json = await fetchJson(url);
    const exp = json?.expansion;
    if (!exp) throw new Error(`No expansion in response for ${vsUrl}`);
    if (typeof exp.total === "number") total = exp.total;
    const contains: any[] = exp.contains ?? [];
    for (const c of contains) {
      if (c.system && c.code && c.display) {
        out.push({ system: String(c.system), code: String(c.code), display: String(c.display).trim() });
      }
    }
    if (contains.length < pageSize) break;
    offset += contains.length;
  }
  return out;
}

async function lookupCode(base: string, system: string, code: string): Promise<Concept | null> {
  const url = `${base}/CodeSystem/$lookup?system=${encodeURIComponent(system)}&code=${encodeURIComponent(code)}`;
  try {
    const res = await fetch(url, { headers: { accept: "application/fhir+json" } });
    if (!res.ok) return null;
    const json = await res.json();
    const params: any[] = json?.parameter ?? [];
    const disp = params.find((p) => p.name === "display")?.valueString;
    if (!disp) return null;
    return { system, code, display: String(disp).trim() };
  } catch {
    return null;
  }
}

async function searchSnomedEcl(base: string, ecl: string, filter: string, count = 5): Promise<Concept[]> {
  const vs = `http://snomed.info/sct?fhir_vs=ecl/${ecl}`;
  const url = `${base}/ValueSet/$expand?url=${encodeURIComponent(vs)}&filter=${encodeURIComponent(filter)}&count=${count}`;
  try {
    const json = await fetchJson(url, 2);
    const contains: any[] = json?.expansion?.contains ?? [];
    return contains
      .filter((c) => c.system === SYSTEMS[0] && c.code && c.display)
      .map((c) => ({ system: SYSTEMS[0], code: String(c.code), display: String(c.display).trim() }));
  } catch {
    return [];
  }
}

async function mapConcurrent<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

// Curated core clinical LOINC lab, vital, obstetric, and IPS document codes (verified live via Ontoserver)
const CURATED_LOINC_CODES: string[] = [
  // CBC
  "6690-2", "789-8", "718-7", "4544-3", "787-2", "785-6", "786-4", "788-0", "777-3", "32623-1",
  "770-8", "736-9", "5905-5", "713-8", "706-2", "751-8", "731-0", "742-7", "711-2", "704-7",
  // BMP / CMP / Electrolytes / Renal
  "2951-2", "2823-3", "2075-0", "2028-9", "3094-0", "2160-0", "2345-7", "2339-0", "17861-6",
  "2885-2", "1751-7", "1975-2", "1968-7", "6768-6", "1920-8", "1742-6", "2324-2",
  "33914-3", "48642-3", "48643-1", "62238-1", "98979-8", "19123-9", "2777-1", "3084-1", "2524-7",
  // Glycemic / Diabetes
  "4548-4", "17856-6", "1558-6", "14749-6", "15074-8", "20438-8", "14959-1", "9318-7",
  // Lipids
  "2093-3", "2085-9", "2089-1", "13457-7", "18262-6", "2571-8", "43396-1", "9830-1",
  // Thyroid
  "3016-3", "3024-7", "3026-2", "3051-0", "3053-6",
  // Coagulation
  "6301-6", "34714-6", "5902-2", "3173-2", "3255-7", "48065-7", "48066-5",
  // Cardiac & Acute
  "10839-9", "6598-7", "89579-7", "30934-4", "33762-6", "2157-6", "49563-0",
  // Iron / Anemia / Vitamins
  "2498-4", "2500-7", "2502-3", "2276-4", "2132-9", "2284-8", "1989-3", "62292-8", "17855-8",
  // Inflammatory / Autoimmune / Endocrine
  "1988-5", "30522-7", "4537-7", "30341-2", "2143-6", "2731-8", "2857-1", "11572-5", "5048-4",
  // Urinalysis
  "5811-5", "5803-2", "5804-0", "5792-7", "5797-6", "5794-3", "5802-4", "5799-2", "5770-3", "5778-6",
  // Blood Bank / Immunohematology
  "882-1", "883-9", "10331-7", "890-4", "14585-4",
  // Pregnancy / OB / Pediatric
  "2118-8", "21198-7", "11884-4", "11778-8", "11779-6", "11996-6", "11977-6", "82810-3", "1504-0", "1554-5",
  // Infectious / Microbiology
  "94500-6", "94558-4", "5195-3", "16935-9", "16128-1", "7917-8", "56888-1", "22587-0", "65750-2",
  "20475-0", "6463-4", "630-4",
  // Vital Signs & Anthropometrics
  "85354-9", "8480-6", "8462-4", "8867-4", "9279-1", "2708-6", "59408-5", "8310-5", "8331-1",
  "8302-2", "29463-7", "39156-5", "9843-4", "59576-9", "77606-2", "8287-5", "72514-3",
  // Pulmonary / Spirometry
  "33452-4", "19935-6", "20150-9", "19868-9", "19926-5",
  // Toxicology / Therapeutic Drug Monitoring / Arterial Blood Gas
  "2744-1", "2019-8", "2703-7", "1960-4", "2708-6", "10535-3", "35668-3", "3968-5", "4086-5",
  // IPS Document & Section codes
  "60591-5", "11450-4", "48765-2", "10160-0", "11369-6", "47519-4", "30954-2", "46264-8",
  "8716-3", "29762-2", "10162-6", "47420-5", "18776-5", "42348-3", "10157-6",
];

// Curated core International SNOMED CT medication search terms (verified via tx.fhir.org ECL < 763158003)
const CURATED_MED_TERMS: string[] = [
  // Anticoagulants & Antiplatelets
  "apixaban", "rivaroxaban", "dabigatran", "edoxaban", "warfarin", "enoxaparin", "heparin",
  "aspirin", "clopidogrel", "prasugrel", "ticagrelor",
  // Antihypertensives & Cardiac
  "lisinopril", "ramipril", "enalapril", "perindopril", "losartan", "valsartan", "irbesartan", "candesartan", "telmisartan",
  "amlodipine", "nifedipine", "diltiazem", "verapamil",
  "metoprolol", "bisoprolol", "atenolol", "carvedilol", "propranolol", "nebivolol", "labetalol",
  "furosemide", "hydrochlorothiazide", "chlorthalidone", "indapamide", "spironolactone", "torsemide",
  "amiodarone", "digoxin", "isosorbide mononitrate", "glyceryl trinitrate", "hydralazine", "methyldopa", "sacubitril",
  // Lipids
  "atorvastatin", "rosuvastatin", "simvastatin", "pravastatin", "ezetimibe", "fenofibrate",
  // Diabetes & Endocrine
  "metformin", "insulin glargine", "insulin lispro", "insulin aspart", "insulin detemir", "insulin degludec", "insulin human",
  "empagliflozin", "dapagliflozin", "canagliflozin", "semaglutide", "liraglutide", "dulaglutide",
  "sitagliptin", "linagliptin", "glipizide", "glimepiride", "gliclazide", "pioglitazone",
  "levothyroxine", "carbimazole", "methimazole", "propylthiouracil",
  // Respiratory & Allergy
  "salbutamol", "albuterol", "fluticasone", "budesonide", "beclometasone", "formoterol", "salmeterol",
  "tiotropium", "ipratropium", "montelukast", "epinephrine", "cetirizine", "loratadine", "fexofenadine", "diphenhydramine",
  // Antibiotics, Antivirals, Antifungals
  "amoxicillin", "amoxicillin + clavulanic acid", "azithromycin", "clarithromycin", "doxycycline",
  "cephalexin", "ceftriaxone", "cefuroxime", "ciprofloxacin", "levofloxacin", "metronidazole",
  "nitrofurantoin", "trimethoprim", "sulfamethoxazole", "clindamycin", "vancomycin", "penicillin V",
  "acyclovir", "valacyclovir", "oseltamivir", "fluconazole", "nystatin", "terbinafine",
  // GI
  "omeprazole", "pantoprazole", "esomeprazole", "lansoprazole", "famotidine", "ondansetron",
  "metoclopramide", "loperamide", "polyethylene glycol", "lactulose", "docusate", "mesalazine",
  // Analgesics, Anti-inflammatories, Steroids, Rheumatology
  "paracetamol", "ibuprofen", "naproxen", "diclofenac", "celecoxib", "meloxicam", "indomethacin",
  "prednisone", "prednisolone", "dexamethasone", "methylprednisolone", "hydrocortisone",
  "morphine", "oxycodone", "tramadol", "codeine", "fentanyl", "gabapentin", "pregabalin",
  "allopurinol", "colchicine", "methotrexate", "hydroxychloroquine", "alendronate",
  // Neuro & Psych
  "sertraline", "escitalopram", "fluoxetine", "citalopram", "venlafaxine", "duloxetine", "bupropion", "mirtazapine", "trazodone",
  "amitriptyline", "lorazepam", "diazepam", "alprazolam", "clonazepam", "zolpidem", "melatonin",
  "quetiapine", "risperidone", "olanzapine", "aripiprazole", "lithium", "lamotrigine",
  "levetiracetam", "valproate", "carbamazepine", "phenytoin", "topiramate", "sumatriptan",
  "levodopa", "donepezil", "methylphenidate",
  // Prenatal, Vitamins, Minerals, OB/GYN, Urology
  "folic acid", "ferrous sulfate", "ferrous fumarate", "cholecalciferol", "cyanocobalamin", "calcium carbonate",
  "potassium chloride", "magnesium oxide", "ascorbic acid", "thiamine", "pyridoxine", "multivitamin",
  "ethinylestradiol", "levonorgestrel", "progesterone", "estradiol", "tamsulosin", "finasteride", "sildenafil",
  // Dermatology / Ophthalmology / Emergency
  "mupirocin", "triamcinolone", "clobetasol", "latanoprost", "timolol", "naloxone", "glucagon", "atropine",
];

// Curated core International SNOMED CT allergen substances (verified via tx.fhir.org ECL < 105590001)
const CURATED_ALLERGEN_TERMS: string[] = [
  // Drug allergens
  "penicillin", "amoxicillin", "ampicillin", "cephalosporin", "sulfonamide", "sulfamethoxazole",
  "aspirin", "ibuprofen", "naproxen", "non-steroidal anti-inflammatory", "paracetamol",
  "codeine", "morphine", "oxycodone", "tramadol", "lidocaine", "novocaine",
  "iodinated contrast media", "gadolinium", "iodine", "chlorhexidine", "vancomycin",
  "erythromycin", "azithromycin", "tetracycline", "doxycycline", "ciprofloxacin", "metronidazole",
  "nitrofurantoin", "trimethoprim", "clindamycin", "gentamicin", "heparin", "insulin",
  "angiotensin-converting enzyme inhibitor", "lisinopril", "statin", "atorvastatin", "allopurinol",
  "carbamazepine", "phenytoin", "lamotrigine", "neomycin", "bacitracin", "benzocaine",
  "succinylcholine", "rocuronium", "propofol", "thimerosal", "gelatin", "polyethylene glycol",
  // Food allergens
  "peanut", "tree nut", "walnut", "almond", "cashew", "hazelnut", "pistachio", "pecan", "macadamia",
  "shellfish", "shrimp", "crab", "lobster", "oyster", "clam", "mussel", "squid", "fish", "salmon", "tuna", "cod",
  "egg", "egg white", "cow's milk", "milk protein", "lactose", "soy", "wheat", "gluten", "sesame",
  "mustard", "celery", "lupin", "kiwi", "strawberry", "banana", "avocado", "peach", "apple", "tomato",
  "citrus", "chocolate", "coffee", "corn", "garlic", "onion", "sulfite", "monosodium glutamate", "red meat",
  // Environmental & Contact allergens
  "latex", "bee venom", "wasp venom", "hornet venom", "fire ant venom", "insect venom",
  "house dust mite", "dust", "grass pollen", "tree pollen", "ragweed pollen", "birch pollen", "pollen",
  "cat dander", "dog dander", "horse dander", "feather", "mold", "aspergillus", "alternaria",
  "nickel", "cobalt", "chromium", "fragrance", "formaldehyde", "lanolin", "adhesive", "wool", "poison ivy",
];

// Extra key allergy reactions (verified via tx.fhir.org ECL < 404684003)
const CURATED_REACTION_TERMS: string[] = [
  "anaphylaxis", "anaphylactic shock", "urticaria", "angioedema", "bronchospasm", "laryngeal edema",
  "erythematous rash", "maculopapular rash", "eruption of skin", "pruritus", "wheezing", "dyspnea",
  "stridor", "cough", "rhinitis", "allergic conjunctivitis", "nausea", "vomiting", "diarrhea",
  "abdominal pain", "hypotension", "syncope", "tachycardia", "dizziness", "headache", "flushing",
  "contact dermatitis", "eczema", "stevens-johnson syndrome", "toxic epidermal necrolysis",
  "drug reaction with eosinophilia", "serum sickness", "erythema multiforme", "hemolytic anemia",
  "thrombocytopenia", "hepatotoxicity", "acute kidney injury", "swelling of lip", "swelling of tongue",
  "throat tightness", "hives", "chest tightness",
];

function dedupeByCode(items: Concept[]): Concept[] {
  const seen = new Map<string, Concept>();
  for (const c of items) {
    const k = `${c.system}|${c.code}`;
    if (!seen.has(k)) seen.set(k, c);
  }
  return [...seen.values()];
}

async function fetchAll(): Promise<Snapshot> {
  console.log("Fetching official HL7 IPS ValueSets from Ontoserver & tx.fhir.org...");

  const [
    problems,
    procedures,
    devices,
    bloodGroup,
    presenceAbsence,
    targetDiseases,
    vaccinesFreeSet,
    vaccinesUvIps,
    allergyReactionGps,
    pregnancyStatus,
    smokingStatus,
    absentAllergies,
    absentProblems,
    absentMeds,
    absentProcs,
    absentDevices,
    absentImms,
    edqmDoseForms,
    edqmRoutes,
  ] = await Promise.all([
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/problems-snomed-ct-ips-free-set"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/procedures-snomed-ct-ips-free-set"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/medical-devices-snomed-ct-ips-free-set"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/results-blood-group-snomed-ct-ips-free-set"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/results-presence-absence-snomed-ct-ips-free-set"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/target-diseases-snomed-ct-ips-free-set"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/vaccines-snomed-ct-ips-free-set"),
    expandValueSet(TX, "http://hl7.org/fhir/uv/ips/ValueSet/vaccines-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/allergy-reaction-gps-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/pregnancy-status-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/current-smoking-status-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/absent-or-unknown-allergies-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/absent-or-unknown-problems-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/absent-or-unknown-medications-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/absent-or-unknown-procedures-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/absent-or-unknown-devices-uv-ips"),
    expandValueSet(ONTO, "http://hl7.org/fhir/uv/ips/ValueSet/absent-or-unknown-immunizations-uv-ips"),
    expandValueSet(TX, "http://hl7.org/fhir/uv/ips/ValueSet/medicine-doseform"),
    expandValueSet(TX, "http://hl7.org/fhir/uv/ips/ValueSet/medicine-route-of-administration"),
  ]);

  const vaccines = dedupeByCode([...vaccinesUvIps, ...vaccinesFreeSet]);
  const absentUnknown = dedupeByCode([
    ...absentAllergies,
    ...absentProblems,
    ...absentMeds,
    ...absentProcs,
    ...absentDevices,
    ...absentImms,
  ]);

  console.log(`Official ValueSets fetched:
  problems:        ${problems.length}
  procedures:      ${procedures.length}
  vaccines:        ${vaccines.length} (uv-ips=${vaccinesUvIps.length}, free-set=${vaccinesFreeSet.length})
  devices:         ${devices.length}
  bloodGroup:      ${bloodGroup.length}
  presenceAbsence: ${presenceAbsence.length}
  targetDiseases:  ${targetDiseases.length}
  reactionGps:     ${allergyReactionGps.length}
  pregnancy/smoke: ${pregnancyStatus.length} + ${smokingStatus.length}
  absentUnknown:   ${absentUnknown.length}
  edqmDoseForms:   ${edqmDoseForms.length}
  edqmRoutes:      ${edqmRoutes.length}`);

  // Verify curated LOINC codes via Ontoserver
  console.log(`Verifying ${CURATED_LOINC_CODES.length} LOINC lab/vital/IPS codes...`);
  const uniqueLoinc = [...new Set(CURATED_LOINC_CODES)];
  const loincHits = (await mapConcurrent(uniqueLoinc, 12, async (code) => {
    return (await lookupCode(ONTO, SYSTEMS[2], code)) ?? (await lookupCode(TX, SYSTEMS[2], code));
  })).filter((c): c is Concept => c !== null);
  console.log(`  verified LOINC:  ${loincHits.length} / ${uniqueLoinc.length}`);

  // Verify curated SNOMED International Medications via tx.fhir.org ECL (< 763158003)
  console.log(`Fetching & verifying SNOMED CT medications for ${CURATED_MED_TERMS.length} drugs...`);
  const medLists = await mapConcurrent(CURATED_MED_TERMS, 10, async (term) => {
    const hits = await searchSnomedEcl(TX, "< 763158003", term, 3);
    // Prefer exact/shortest containing product or only product
    return hits.slice(0, 2);
  });
  const medications = dedupeByCode(medLists.flat());
  console.log(`  verified meds:   ${medications.length}`);

  // Verify curated SNOMED International Allergen Substances via tx.fhir.org ECL (< 105590001)
  console.log(`Fetching & verifying SNOMED CT allergens for ${CURATED_ALLERGEN_TERMS.length} substances...`);
  const allergenLists = await mapConcurrent(CURATED_ALLERGEN_TERMS, 10, async (term) => {
    const hits = await searchSnomedEcl(TX, "< 105590001", term, 2);
    return hits.slice(0, 2);
  });
  const allergens = dedupeByCode(allergenLists.flat());
  console.log(`  verified allergens: ${allergens.length}`);

  // Verify curated SNOMED International Allergy Reactions via tx.fhir.org ECL (< 404684003)
  console.log(`Fetching & verifying SNOMED CT reactions for ${CURATED_REACTION_TERMS.length} findings...`);
  const reactionLists = await mapConcurrent(CURATED_REACTION_TERMS, 10, async (term) => {
    const hits = await searchSnomedEcl(TX, "< 404684003", term, 2);
    return hits.slice(0, 1);
  });
  const reactions = dedupeByCode([...allergyReactionGps, ...reactionLists.flat()]);
  console.log(`  verified reactions: ${reactions.length}`);

  // Also add key SNOMED severity / clinical concepts & blood group / pregnancy / smoking into results/general
  const extraFindings = dedupeByCode([...bloodGroup, ...presenceAbsence, ...pregnancyStatus, ...smokingStatus, ...targetDiseases]);

  const snapshot: Snapshot = {
    fetchedAt: new Date().toISOString(),
    subsets: {
      problems: dedupeByCode(problems),
      procedures: dedupeByCode(procedures),
      vaccines: dedupeByCode(vaccines),
      devices: dedupeByCode(devices),
      blood_group: dedupeByCode(bloodGroup),
      presence_absence: dedupeByCode(presenceAbsence),
      target_diseases: dedupeByCode(targetDiseases),
      pregnancy_smoking: dedupeByCode([...pregnancyStatus, ...smokingStatus]),
      reactions: dedupeByCode(reactions),
      allergens: dedupeByCode(allergens),
      medications: dedupeByCode(medications),
      edqm_doseforms: dedupeByCode(edqmDoseForms),
      edqm_routes: dedupeByCode(edqmRoutes),
      loinc: dedupeByCode(loincHits),
      absent_unknown: dedupeByCode(absentUnknown),
    },
  };

  writeFileSync(SNAPSHOT_PATH, JSON.stringify(snapshot, null, 2));
  console.log(`Saved verified snapshot to ${SNAPSHOT_PATH}`);
  return snapshot;
}

// ---------------------------------------------------------------------------
// Compression & Rust Code Generation (Blocked Front-Coding + Recursive BPE)
// ---------------------------------------------------------------------------

function encodeUleb(v: bigint, out: number[]) {
  let x = v;
  do {
    let b = Number(x & 0x7fn);
    x >>= 7n;
    if (x > 0n) b |= 0x80;
    out.push(b);
  } while (x > 0n);
}

/**
 * Recursive Byte-Pair Encoding (BPE) using 158 symbol bytes:
 *   - rules 0..126   -> bytes 0x80..0xFE
 *   - rules 127..157 -> bytes 0x01..0x1F
 * Any literal byte < 0x20 or >= 0x80 in input UTF-8 is escaped as [0xFF, byte].
 */
interface BpeResult {
  left: Uint8Array;   // length numRules
  right: Uint8Array;  // length numRules
  encoded: Uint8Array[];
}

function ruleToSym(r: number): number {
  return r < 127 ? 0x80 + r : 1 + (r - 127);
}

function trainAndApplyBpe(strings: Uint8Array[], maxRules = 158): BpeResult {
  // Escape any byte < 0x20 or >= 0x80 with [0xFF, b]
  let seqs: number[][] = strings.map((s) => {
    const out: number[] = [];
    for (const b of s) {
      if (b < 0x20 || b >= 0x80) {
        out.push(0xff, b);
      } else {
        out.push(b);
      }
    }
    return out;
  });

  const left: number[] = [];
  const right: number[] = [];

  for (let r = 0; r < maxRules; r++) {
    const counts = new Int32Array(256 * 256);
    for (const seq of seqs) {
      let i = 0;
      while (i + 1 < seq.length) {
        const a = seq[i]!;
        if (a === 0xff) {
          i += 2;
          continue;
        }
        const b = seq[i + 1]!;
        if (b === 0xff) {
          i += 1;
          continue;
        }
        counts[(a << 8) | b]!++;
        i += 1;
      }
    }

    let bestPair = -1;
    let bestCount = 3;
    for (let p = 0; p < counts.length; p++) {
      if (counts[p]! > bestCount) {
        bestCount = counts[p]!;
        bestPair = p;
      }
    }
    if (bestPair < 0) break;

    const a = (bestPair >> 8) & 0xff;
    const b = bestPair & 0xff;
    const sym = ruleToSym(r);
    left.push(a);
    right.push(b);

    for (let sIdx = 0; sIdx < seqs.length; sIdx++) {
      const seq = seqs[sIdx]!;
      const next: number[] = [];
      let i = 0;
      while (i < seq.length) {
        if (seq[i] === 0xff && i + 1 < seq.length) {
          next.push(0xff, seq[i + 1]!);
          i += 2;
        } else if (i + 1 < seq.length && seq[i] === a && seq[i + 1] === b) {
          next.push(sym);
          i += 2;
        } else {
          next.push(seq[i]!);
          i += 1;
        }
      }
      seqs[sIdx] = next;
    }
  }

  return {
    left: Uint8Array.from(left),
    right: Uint8Array.from(right),
    encoded: seqs.map((s) => Uint8Array.from(s)),
  };
}

function formatU8Array(name: string, data: Uint8Array | number[]): string {
  const arr = Array.from(data);
  const lines: string[] = [`pub static ${name}: &[u8] = &[`];
  for (let i = 0; i < arr.length; i += 24) {
    lines.push("    " + arr.slice(i, i + 24).join(",") + ",");
  }
  lines.push("];");
  return lines.join("\n");
}

function formatU16Array(name: string, data: number[]): string {
  const lines: string[] = [`pub static ${name}: &[u16] = &[`];
  for (let i = 0; i < data.length; i += 16) {
    lines.push("    " + data.slice(i, i + 16).join(",") + ",");
  }
  lines.push("];");
  return lines.join("\n");
}

function formatU32Array(name: string, data: number[]): string {
  const lines: string[] = [`pub static ${name}: &[u32] = &[`];
  for (let i = 0; i < data.length; i += 12) {
    lines.push("    " + data.slice(i, i + 12).join(",") + ",");
  }
  lines.push("];");
  return lines.join("\n");
}

function formatU64Array(name: string, data: bigint[]): string {
  const lines: string[] = [`pub static ${name}: &[u64] = &[`];
  for (let i = 0; i < data.length; i += 6) {
    lines.push("    " + data.slice(i, i + 6).map((v) => `${v}u64`).join(",") + ",");
  }
  lines.push("];");
  return lines.join("\n");
}

function generateRustVocab(snapshot: Snapshot) {
  const enc = new TextEncoder();

  // Deduplicate ALL concepts globally, grouped by system_id
  const allBySystem: Map<number, Map<string, string>> = new Map([
    [0, new Map()],
    [1, new Map()],
    [2, new Map()],
    [3, new Map()],
  ]);

  const sysIndex = new Map<string, number>(SYSTEMS.map((s, i) => [s, i]));

  for (const [subsetName, list] of Object.entries(snapshot.subsets)) {
    for (const c of list) {
      const sid = sysIndex.get(c.system);
      if (sid === undefined) continue;
      // Validate numeric codes for SNOMED (0) and EDQM (1)
      if ((sid === 0 || sid === 1) && !/^\d+$/.test(c.code)) continue;
      const m = allBySystem.get(sid)!;
      if (!m.has(c.code)) {
        m.set(c.code, c.display);
      }
    }
  }

  // Build unified global concept list, sorted within each system:
  //   sys 0 (SNOMED CT): sorted numerically by BigInt(code)
  //   sys 1 (EDQM):      sorted numerically by BigInt(code)
  //   sys 2 (LOINC):     sorted lexicographically by UTF-8 bytes
  //   sys 3 (ABSENT):    sorted lexicographically by UTF-8 bytes
  interface GlobalEntry {
    gid: number;
    sid: number;
    code: string;
    display: string;
  }

  const globals: GlobalEntry[] = [];
  const sysOffsets: number[] = [];
  const sysCounts: number[] = [];
  const gidByKey = new Map<string, number>();

  for (let sid = 0; sid < 4; sid++) {
    sysOffsets.push(globals.length);
    const entries = [...allBySystem.get(sid)!.entries()];
    if (sid === 0 || sid === 1) {
      entries.sort((a, b) => (BigInt(a[0]) < BigInt(b[0]) ? -1 : BigInt(a[0]) > BigInt(b[0]) ? 1 : 0));
    } else {
      entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    }
    sysCounts.push(entries.length);
    for (const [code, display] of entries) {
      const gid = globals.length;
      globals.push({ gid, sid, code, display });
      gidByKey.set(`${sid}|${code}`, gid);
    }
  }

  const N = globals.length;
  console.log(`\nGlobal unique embedded concepts: ${N}`);
  console.log(`  SNOMED CT (sys 0):    ${sysCounts[0]}`);
  console.log(`  EDQM      (sys 1):    ${sysCounts[1]}`);
  console.log(`  LOINC     (sys 2):    ${sysCounts[2]}`);
  console.log(`  IPS Abs   (sys 3):    ${sysCounts[3]}`);

  const BLOCK = 64;

  // 1. Encode SNOMED CT codes (sys 0): blocked u64 delta varints
  const snomedCount = sysCounts[0]!;
  const snomedBlockFirst: bigint[] = [];
  const snomedBlockOff: number[] = [];
  const snomedDeltaData: number[] = [];
  for (let i = 0; i < snomedCount; i += BLOCK) {
    const first = BigInt(globals[sysOffsets[0]! + i]!.code);
    snomedBlockFirst.push(first);
    snomedBlockOff.push(snomedDeltaData.length);
    let prev = first;
    const end = Math.min(i + BLOCK, snomedCount);
    for (let j = i + 1; j < end; j++) {
      const cur = BigInt(globals[sysOffsets[0]! + j]!.code);
      encodeUleb(cur - prev, snomedDeltaData);
      prev = cur;
    }
  }

  // 2. Encode EDQM codes (sys 1): blocked u32 delta varints
  const edqmCount = sysCounts[1]!;
  const edqmBlockFirst: number[] = [];
  const edqmBlockOff: number[] = [];
  const edqmDeltaData: number[] = [];
  for (let i = 0; i < edqmCount; i += BLOCK) {
    const first = Number(globals[sysOffsets[1]! + i]!.code);
    edqmBlockFirst.push(first);
    edqmBlockOff.push(edqmDeltaData.length);
    let prev = BigInt(first);
    const end = Math.min(i + BLOCK, edqmCount);
    for (let j = i + 1; j < end; j++) {
      const cur = BigInt(globals[sysOffsets[1]! + j]!.code);
      encodeUleb(cur - prev, edqmDeltaData);
      prev = cur;
    }
  }

  // 3. Encode LOINC (sys 2) & IPS Absent (sys 3) string codes as length-prefixed flat arrays
  function encodeStrTable(start: number, count: number): { offsets: number[]; data: number[] } {
    const offsets: number[] = [];
    const data: number[] = [];
    for (let i = 0; i < count; i++) {
      offsets.push(data.length);
      const bytes = enc.encode(globals[start + i]!.code);
      for (const b of bytes) data.push(b);
    }
    offsets.push(data.length);
    return { offsets, data };
  }
  const loincCodes = encodeStrTable(sysOffsets[2]!, sysCounts[2]!);
  const absentCodes = encodeStrTable(sysOffsets[3]!, sysCounts[3]!);

  // 4. Encode ALL displays using display-sorted blocked front-coding (block=64) + recursive BPE!
  //    Sort all N displays lexicographically by UTF-8 bytes so consecutive entries share long prefixes!
  const dispOrder = Array.from({ length: N }, (_, gid) => gid);
  const dispBytesArr = globals.map((g) => enc.encode(g.display));
  dispOrder.sort((a, b) => {
    const ba = dispBytesArr[a]!;
    const bb = dispBytesArr[b]!;
    const len = Math.min(ba.length, bb.length);
    for (let i = 0; i < len; i++) {
      if (ba[i]! !== bb[i]!) return ba[i]! - bb[i]!;
    }
    return ba.length - bb.length;
  });

  // Map gid -> disp_pos (0..N-1)
  const gidToDispPos = new Array<number>(N);
  for (let pos = 0; pos < N; pos++) {
    gidToDispPos[dispOrder[pos]!] = pos;
  }

  // Front-code in blocks of 64: for each entry in block, store (prefix_len, suffix_bytes)
  const prefixes: number[] = [];
  const rawSuffixes: Uint8Array[] = [];
  for (let pos = 0; pos < N; pos++) {
    const cur = dispBytesArr[dispOrder[pos]!]!;
    if (pos % BLOCK === 0) {
      prefixes.push(0);
      rawSuffixes.push(cur);
    } else {
      const prev = dispBytesArr[dispOrder[pos - 1]!]!;
      let p = 0;
      const maxP = Math.min(prev.length, cur.length, 255);
      while (p < maxP && prev[p] === cur[p]) p++;
      prefixes.push(p);
      rawSuffixes.push(cur.subarray(p));
    }
  }

  const rawDispTotal = dispBytesArr.reduce((s, b) => s + b.length, 0);
  const frontCodedRawTotal = rawSuffixes.reduce((s, b) => s + b.length + 2, 0);

  // Apply recursive BPE (158 symbols) to all front-coded suffixes!
  const bpe = trainAndApplyBpe(rawSuffixes, 158);

  const dispBlockOff: number[] = [];
  const dispData: number[] = [];
  for (let pos = 0; pos < N; pos++) {
    if (pos % BLOCK === 0) {
      dispBlockOff.push(dispData.length);
    }
    const pfx = prefixes[pos]!;
    const suf = bpe.encoded[pos]!;
    if (pos % BLOCK !== 0) {
      dispData.push(pfx);
    }
    // Suffix length as varint (1 byte for <128, 2 bytes for >=128)
    encodeUleb(BigInt(suf.length), dispData);
    for (const b of suf) dispData.push(b);
  }

  // 5. Build compact domain subset tables (sorted u16 global IDs for ultra-short wire indices!)
  function makeSubsetGids(names: string[]): number[] {
    const set = new Set<number>();
    for (const name of names) {
      for (const c of snapshot.subsets[name] ?? []) {
        const sid = sysIndex.get(c.system);
        if (sid === undefined) continue;
        const gid = gidByKey.get(`${sid}|${c.code}`);
        if (gid !== undefined) set.add(gid);
      }
    }
    return [...set].sort((a, b) => a - b);
  }

  const subProcs = makeSubsetGids(["procedures"]);
  const subVaccines = makeSubsetGids(["vaccines"]);
  const subDevices = makeSubsetGids(["devices"]);
  const subMeds = makeSubsetGids(["medications"]);
  const subAllergens = makeSubsetGids(["allergens"]);
  const subReactions = makeSubsetGids(["reactions"]);
  const subResultVals = makeSubsetGids(["blood_group", "presence_absence", "pregnancy_smoking", "target_diseases"]);
  const subEdqmRoutes = makeSubsetGids(["edqm_routes"]);
  const subEdqmForms = makeSubsetGids(["edqm_doseforms"]);
  // Problems = SNOMED sys 0 (direct 13-bit index!)
  // Results code = LOINC sys 2 (direct 8-bit index!)

  const totalDataBytes =
    snomedBlockFirst.length * 8 +
    snomedBlockOff.length * 4 +
    snomedDeltaData.length +
    edqmBlockFirst.length * 4 +
    edqmBlockOff.length * 4 +
    edqmDeltaData.length +
    loincCodes.offsets.length * 2 +
    loincCodes.data.length +
    absentCodes.offsets.length * 2 +
    absentCodes.data.length +
    gidToDispPos.length * 2 +
    dispBlockOff.length * 4 +
    dispData.length +
    bpe.left.length * 2 +
    (subProcs.length + subVaccines.length + subDevices.length + subMeds.length +
      subAllergens.length + subReactions.length + subResultVals.length +
      subEdqmRoutes.length + subEdqmForms.length) * 2;

  console.log(`\nCompression report:`);
  console.log(`  Raw display bytes:       ${rawDispTotal.toLocaleString()} B`);
  console.log(`  Front-coded display B:   ${frontCodedRawTotal.toLocaleString()} B`);
  console.log(`  Front-coded + BPE B:     ${dispData.length.toLocaleString()} B (${bpe.left.length} BPE rules)`);
  console.log(`  SNOMED delta codes B:    ${(snomedDeltaData.length + snomedBlockFirst.length * 8 + snomedBlockOff.length * 4).toLocaleString()} B`);
  console.log(`  DISP_POS map B:          ${(gidToDispPos.length * 2).toLocaleString()} B`);
  console.log(`  Domain subset indices B: ${((subProcs.length + subVaccines.length + subDevices.length + subMeds.length + subAllergens.length + subReactions.length + subResultVals.length + subEdqmRoutes.length + subEdqmForms.length) * 2).toLocaleString()} B`);
  console.log(`  TOTAL embedded table B:  ${totalDataBytes.toLocaleString()} B (~${(totalDataBytes / 1024).toFixed(1)} KiB)`);

  console.log(`\nDomain subset sizes (for short wire indices):`);
  console.log(`  SUB_PROCS:      ${subProcs.length}`);
  console.log(`  SUB_VACCINES:   ${subVaccines.length}`);
  console.log(`  SUB_DEVICES:    ${subDevices.length}`);
  console.log(`  SUB_MEDS:       ${subMeds.length}`);
  console.log(`  SUB_ALLERGENS:  ${subAllergens.length}`);
  console.log(`  SUB_REACTIONS:  ${subReactions.length}`);
  console.log(`  SUB_RESULTVALS: ${subResultVals.length}`);
  console.log(`  SUB_ROUTES:     ${subEdqmRoutes.length}`);
  console.log(`  SUB_DOSEFORMS:  ${subEdqmForms.length}`);

  const rs = `//! Auto-generated by scripts/fetch-ips-vocab.ts from official HL7 FHIR IPS terminologies.
//! Do not edit by hand. Contains ${N} verified concepts compressed with blocked front-coding + recursive BPE.

pub const TOTAL_CONCEPTS: usize = ${N};
pub const BLOCK_SIZE: usize = ${BLOCK};

pub const SYS_OFFSETS: [usize; 4] = [${sysOffsets.join(", ")}];
pub const SYS_COUNTS: [usize; 4] = [${sysCounts.join(", ")}];

${formatU64Array("SNOMED_BLOCK_FIRST", snomedBlockFirst)}

${formatU32Array("SNOMED_BLOCK_OFF", snomedBlockOff)}

${formatU8Array("SNOMED_DELTA_DATA", snomedDeltaData)}

${formatU32Array("EDQM_BLOCK_FIRST", edqmBlockFirst)}

${formatU32Array("EDQM_BLOCK_OFF", edqmBlockOff)}

${formatU8Array("EDQM_DELTA_DATA", edqmDeltaData)}

${formatU16Array("LOINC_CODE_OFF", loincCodes.offsets)}

${formatU8Array("LOINC_CODE_DATA", loincCodes.data)}

${formatU16Array("ABSENT_CODE_OFF", absentCodes.offsets)}

${formatU8Array("ABSENT_CODE_DATA", absentCodes.data)}

${formatU16Array("GID_TO_DISP_POS", gidToDispPos)}

${formatU32Array("DISP_BLOCK_OFF", dispBlockOff)}

${formatU8Array("DISP_DATA", dispData)}

${formatU8Array("BPE_LEFT", bpe.left)}

${formatU8Array("BPE_RIGHT", bpe.right)}

${formatU16Array("SUB_PROCS", subProcs)}

${formatU16Array("SUB_VACCINES", subVaccines)}

${formatU16Array("SUB_DEVICES", subDevices)}

${formatU16Array("SUB_MEDS", subMeds)}

${formatU16Array("SUB_ALLERGENS", subAllergens)}

${formatU16Array("SUB_REACTIONS", subReactions)}

${formatU16Array("SUB_RESULTVALS", subResultVals)}

${formatU16Array("SUB_ROUTES", subEdqmRoutes)}

${formatU16Array("SUB_DOSEFORMS", subEdqmForms)}
`;

  mkdirSync(dirname(RUST_OUT_PATH), { recursive: true });
  writeFileSync(RUST_OUT_PATH, rs);
  console.log(`\nWrote ${RUST_OUT_PATH} (${(rs.length / 1024).toFixed(1)} KiB source)`);
}

async function main() {
  const genOnly = process.argv.includes("--gen");
  let snapshot: Snapshot;
  if (genOnly && existsSync(SNAPSHOT_PATH)) {
    snapshot = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8"));
  } else {
    snapshot = await fetchAll();
  }
  generateRustVocab(snapshot);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
