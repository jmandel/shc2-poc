// Why a Bundle has more or fewer entries than another: count the entries by kind (resource type and
// code) and, for coded values, by value; then list the kinds whose counts differ. Used to explain
// the receiver's Bundle against the untouched card's (a step such as flow "none" read as "no
// bleeding" removes one entry per day). No DOM.

type Json = any;
/** kind → { label, n, values: value label → n } */
export type Kinds = Record<string, { label: string; n: number; values: Record<string, number> }>;

const codingText = (c: Json) => {
  const k = c?.coding?.[0];
  return k ? k.display ?? k.code ?? "" : c?.text ?? "";
};

export function entryKinds(bundle: Json): Kinds {
  const out: Kinds = {};
  for (const e of bundle?.entry ?? []) {
    const r = e?.resource;
    if (!r?.resourceType) continue;
    const code = r.code ?? r.medicationCodeableConcept ?? r.vaccineCode;
    const k0 = code?.coding?.[0];
    const key = `${r.resourceType}|${k0?.system ?? ""}|${k0?.code ?? code?.text ?? ""}`;
    const label = `${r.resourceType}${codingText(code) ? ` “${codingText(code)}”` : ""}`;
    const g = (out[key] ??= { label, n: 0, values: {} });
    g.n++;
    const v = r.valueCodeableConcept ? codingText(r.valueCodeableConcept) : typeof r.valueBoolean === "boolean" ? String(r.valueBoolean) : null;
    if (v != null) g.values[v] = (g.values[v] ?? 0) + 1;
  }
  return out;
}

const num = new Intl.NumberFormat("en-US");
const signed = (d: number) => (d > 0 ? `+${num.format(d)}` : `−${num.format(-d)}`);

/** The kinds whose counts differ, largest change first: "Observation “Menstrual flow”: 1,100 → 840 (−260; value “none” 260 → 0)". */
export function entryDiff(before: Kinds, after: Kinds, max = 8): { total: [number, number]; lines: string[] } {
  const total = (k: Kinds) => Object.values(k).reduce((a, g) => a + g.n, 0);
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changes = keys.map((k) => {
    const b = before[k], a = after[k];
    const nb = b?.n ?? 0, na = a?.n ?? 0;
    const vals = [...new Set([...Object.keys(b?.values ?? {}), ...Object.keys(a?.values ?? {})])]
      .map((v) => ({ v, b: b?.values[v] ?? 0, a: a?.values[v] ?? 0 })).filter((x) => x.a !== x.b).sort((x, y) => Math.abs(y.a - y.b) - Math.abs(x.a - x.b));
    return { label: (b ?? a)!.label, nb, na, vals };
  }).filter((c) => c.nb !== c.na).sort((x, y) => Math.abs(y.na - y.nb) - Math.abs(x.na - x.nb));
  const lines = changes.slice(0, max).map((c) => `${c.label}: ${num.format(c.nb)} → ${num.format(c.na)} (${signed(c.na - c.nb)}${c.vals.length && c.vals.length <= 3 ? `; ${c.vals.map((x) => `value “${x.v}” ${num.format(x.b)} → ${num.format(x.a)}`).join(", ")}` : ""})`);
  if (changes.length > max) lines.push(`and ${num.format(changes.length - max)} more kinds of entry`);
  return { total: [total(before), total(after)], lines };
}
