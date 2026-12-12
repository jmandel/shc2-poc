// JSON comparison that keeps number lexemes (`1.50` stays distinct from `1.5`).
//
// The codec's decoder emits object members in bytewise key order (SPEC §3.7), so member order
// is not compared. Everything else is: array order, string values, and the exact spelling of
// every number. A difference only in number spelling is reported separately (`numberForm`),
// because a JSON.parse-based check cannot see it but FHIR treats decimal precision as data.

export type Lex =
  | { k: "num"; raw: string }
  | { k: "str"; v: string }
  | { k: "lit"; v: true | false | null }
  | { k: "arr"; v: Lex[] }
  | { k: "obj"; v: Map<string, Lex> };

export function parseLex(text: string): Lex {
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i]!)) i++;
  };
  const val = (): Lex => {
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      const m = new Map<string, Lex>();
      ws();
      if (text[i] === "}") {
        i++;
        return { k: "obj", v: m };
      }
      for (;;) {
        ws();
        const key = str();
        ws();
        if (text[i++] !== ":") throw new Error(`expected ':' at ${i - 1}`);
        if (m.has(key)) throw Error("Duplicate JSON member");
        m.set(key, val());
        ws();
        const d = text[i++];
        if (d === "}") return { k: "obj", v: m };
        if (d !== ",") throw new Error(`expected ',' or '}' at ${i - 1}`);
      }
    }
    if (c === "[") {
      i++;
      const a: Lex[] = [];
      ws();
      if (text[i] === "]") {
        i++;
        return { k: "arr", v: a };
      }
      for (;;) {
        a.push(val());
        ws();
        const d = text[i++];
        if (d === "]") return { k: "arr", v: a };
        if (d !== ",") throw new Error(`expected ',' or ']' at ${i - 1}`);
      }
    }
    if (c === '"') return { k: "str", v: str() };
    if (text.startsWith("true", i)) return (i += 4), { k: "lit", v: true };
    if (text.startsWith("false", i)) return (i += 5), { k: "lit", v: false };
    if (text.startsWith("null", i)) return (i += 4), { k: "lit", v: null };
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 64));
    if (!m) throw new Error(`unexpected character at ${i}: ${text.slice(i, i + 20)}`);
    i += m[0].length;
    return { k: "num", raw: m[0] };
  };
  const str = (): string => {
    if (text[i] !== '"') throw new Error(`expected string at ${i}`);
    const start = i;
    i++;
    while (text[i] !== '"') {
      if (text[i] === "\\") i++;
      i++;
      if (i >= text.length) throw new Error("unterminated string");
    }
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const out = val();
  ws();
  if (i !== text.length) throw new Error(`trailing data at ${i}`);
  return out;
}

export interface LexDiff {
  path: string;
  expected: string;
  actual: string;
  numberForm: boolean;
}

function show(x: Lex | undefined): string {
  if (!x) return "(absent)";
  switch (x.k) {
    case "num":
      return x.raw;
    case "str":
      return JSON.stringify(x.v.length > 120 ? x.v.slice(0, 117) + "..." : x.v);
    case "lit":
      return String(x.v);
    case "arr":
      return `[array len=${x.v.length}]`;
    case "obj":
      return `{${[...x.v.keys()].slice(0, 8).join(",")}${x.v.size > 8 ? ",..." : ""}}`;
  }
}

/** Lists up to `limit` differences between expected and actual, with JSON-path-like locations. */
export function diffLex(expected: Lex, actual: Lex, limit = 25): LexDiff[] {
  const out: LexDiff[] = [];
  const rec = (e: Lex | undefined, a: Lex | undefined, path: string) => {
    if (out.length >= limit) return;
    if (!e || !a || e.k !== a.k) {
      out.push({ path, expected: show(e), actual: show(a), numberForm: false });
      return;
    }
    if (e.k === "num" && a.k === "num") {
      if (e.raw !== a.raw) out.push({ path, expected: e.raw, actual: a.raw, numberForm: Number(e.raw) === Number(a.raw) });
      return;
    }
    if (e.k === "str" && a.k === "str") {
      if (e.v !== a.v) out.push({ path, expected: show(e), actual: show(a), numberForm: false });
      return;
    }
    if (e.k === "lit" && a.k === "lit") {
      if (e.v !== a.v) out.push({ path, expected: show(e), actual: show(a), numberForm: false });
      return;
    }
    if (e.k === "arr" && a.k === "arr") {
      if (e.v.length !== a.v.length) {
        out.push({ path: `${path}.length`, expected: String(e.v.length), actual: String(a.v.length), numberForm: false });
      }
      const n = Math.min(e.v.length, a.v.length);
      for (let j = 0; j < n; j++) rec(e.v[j], a.v[j], `${path}[${j}]`);
      return;
    }
    if (e.k === "obj" && a.k === "obj") {
      const keys = new Set([...e.v.keys(), ...a.v.keys()]);
      for (const key of [...keys].sort()) rec(e.v.get(key), a.v.get(key), path ? `${path}.${key}` : key);
    }
  };
  rec(expected, actual, "");
  return out;
}
