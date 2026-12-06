#!/usr/bin/env bun
/**
 * tools/enum-lint.ts — Automated AST-based Enum, Escape-Hatch & `shlink` CI Lint Gate.
 *
 * Enforces the normative SHC2 codec schema laws across `codecs/<name>/model.d.ts`:
 *   1. Universal `shlink` support: every codec's `model.d.ts` MUST declare `shlink`
 *      (`shlink?: ShlInput` / `shlink?: ShLink` / `shlink: ShlInput`) on an input type.
 *   2. FHIR R4 `required` ValueSet completeness (Rule A): any string-literal union
 *      referencing a canonical FHIR R4 `required` CodeSystem MUST include 100% of its
 *      required codes unless explicitly annotated `@profile-fixed`.
 *   3. Natural escape hatches for open / `CodeableConcept` clinical enums (Rule B):
 *      any exported non-required clinical string-literal union NOT annotated `@wire-only`,
 *      `@profile-fixed`, `@derived-only`, or `@fhir-required` (and not a pure unit/wire-mode
 *      selector) MUST carry an escape hatch (`CodeableConcept`, `*Escape`, `CodedInterval`,
 *      `string`, or `(string & {})`) either in the union itself or on every referencing
 *      input property / wrapper alias. Bare `"other"` is never an escape hatch.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/* ── Canonical FHIR R4 `required` ValueSet table ── */

export const REQUIRED_FHIR_VALUESETS: Record<string, readonly string[]> = {
  "http://hl7.org/fhir/administrative-gender": ["male", "female", "other", "unknown"],
  "http://terminology.hl7.org/CodeSystem/condition-clinical": [
    "active",
    "recurrence",
    "relapse",
    "inactive",
    "remission",
    "resolved",
  ],
  "http://terminology.hl7.org/CodeSystem/condition-ver-status": [
    "unconfirmed",
    "provisional",
    "differential",
    "confirmed",
    "refuted",
    "entered-in-error",
  ],
  "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical": [
    "active",
    "inactive",
    "resolved",
  ],
  "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification": [
    "unconfirmed",
    "confirmed",
    "refuted",
    "entered-in-error",
  ],
  "http://hl7.org/fhir/allergy-intolerance-type": ["allergy", "intolerance"],
  "http://hl7.org/fhir/allergy-intolerance-category": [
    "food",
    "medication",
    "environment",
    "biologic",
  ],
  "http://hl7.org/fhir/allergy-intolerance-criticality": ["low", "high", "unable-to-assess"],
  "http://hl7.org/fhir/reaction-event-severity": ["mild", "moderate", "severe"],
  "http://hl7.org/fhir/CodeSystem/medication-statement-status": [
    "active",
    "completed",
    "entered-in-error",
    "intended",
    "stopped",
    "on-hold",
    "unknown",
    "not-taken",
  ],
  "http://hl7.org/fhir/event-status": [
    "preparation",
    "in-progress",
    "not-done",
    "on-hold",
    "stopped",
    "completed",
    "entered-in-error",
    "unknown",
  ],
  "http://hl7.org/fhir/immunization-status": ["completed", "entered-in-error", "not-done"],
  "http://hl7.org/fhir/device-statement-status": [
    "active",
    "completed",
    "entered-in-error",
    "intended",
    "stopped",
    "on-hold",
  ],
  "http://hl7.org/fhir/consent-state-codes": [
    "draft",
    "proposed",
    "active",
    "rejected",
    "inactive",
    "entered-in-error",
  ],
  "http://hl7.org/fhir/flag-status": ["active", "inactive", "entered-in-error"],
  "http://hl7.org/fhir/fm-status": ["active", "cancelled", "draft", "entered-in-error"],
  "http://terminology.hl7.org/CodeSystem/applicability": [
    "in-network",
    "out-of-network",
    "other",
  ],
  "http://hl7.org/fhir/vision-eye-codes": ["right", "left"],
  "http://hl7.org/fhir/vision-base-codes": ["up", "down", "in", "out"],
  "http://hl7.org/fhir/history-status": [
    "partial",
    "completed",
    "entered-in-error",
    "health-unknown",
  ],
  "http://hl7.org/fhir/detectedissue-severity": ["high", "moderate", "low"],
};

/**
 * Pure unit selectors, wire-mode flags, and binary LOINC observation-code discriminators
 * that do not map to an open FHIR `CodeableConcept` value.
 */
const PURE_UNIT_OR_MODE_SETS: readonly (readonly string[])[] = [
  // Timestamp / wire precision & compression modes
  ["minute", "second"],
  ["zstd", "none"],
  ["deviation", "absolute"],
  // Physical & UCUM measurement units
  ["mmHg"],
  ["mg/dL", "mmol/L"],
  ["cm", "in"],
  ["kg", "lb"],
  ["Cel", "[degF]"],
  ["d", "wk", "mo", "a"],
  // QR error-correction levels
  ["L", "M", "Q", "H"],
  // Numeric cost-sharing valuation/unit mode selector (controls interpretation of numeric `value`)
  ["copay-cents", "coinsurance-pct", "amount-dollars", "no-charge", "deductible-then-coinsurance"],
  // Binary LOINC observation-code discriminators (choose between 2 fixed LOINC profiles, not a CodeableConcept value)
  ["clinical", "pathologic"],
  ["recumbent", "standing"],
];

function setsEqual(a: ReadonlySet<string>, b: readonly string[]): boolean {
  if (a.size !== b.length) return false;
  for (const item of b) {
    if (!a.has(item)) return false;
  }
  return true;
}

function isPureUnitOrModeEnum(values: ReadonlySet<string>): boolean {
  for (const preset of PURE_UNIT_OR_MODE_SETS) {
    if (setsEqual(values, preset)) return true;
  }
  return false;
}

/* ── Lexer for TypeScript `.d.ts` files ── */

type TokenKind = "jsdoc" | "block-comment" | "string" | "number" | "ident" | "punct" | "eof";

interface Token {
  kind: TokenKind;
  value: string;
  line: number;
}

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  const n = src.length;

  while (i < n) {
    const ch = src[i]!;

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }

    // Line comment
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }

    // Block comment or JSDoc comment
    if (ch === "/" && src[i + 1] === "*") {
      const startLine = line;
      const isJsdoc = src[i + 2] === "*" && src[i + 3] !== "/";
      i += 2;
      const start = i;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") line++;
        i++;
      }
      const body = src.slice(start, i);
      if (i < n) i += 2; // consume */
      tokens.push({ kind: isJsdoc ? "jsdoc" : "block-comment", value: body, line: startLine });
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      i++;
      let out = "";
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < n) {
          const next = src[i + 1]!;
          if (next === "n") out += "\n";
          else if (next === "r") out += "\r";
          else if (next === "t") out += "\t";
          else out += next;
          if (next === "\n") line++;
          i += 2;
        } else {
          if (src[i] === "\n") line++;
          out += src[i]!;
          i++;
        }
      }
      if (i < n) i++; // consume closing quote
      tokens.push({ kind: "string", value: out, line: startLine });
      continue;
    }

    // Number literal (including optional leading minus when followed by digit)
    if (
      (ch >= "0" && ch <= "9") ||
      (ch === "-" && i + 1 < n && src[i + 1]! >= "0" && src[i + 1]! <= "9")
    ) {
      const start = i;
      if (ch === "-") i++;
      while (i < n && ((src[i]! >= "0" && src[i]! <= "9") || src[i] === ".")) i++;
      tokens.push({ kind: "number", value: src.slice(start, i), line });
      continue;
    }

    // Identifier
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_" || ch === "$") {
      const start = i;
      i++;
      while (
        i < n &&
        ((src[i]! >= "A" && src[i]! <= "Z") ||
          (src[i]! >= "a" && src[i]! <= "z") ||
          (src[i]! >= "0" && src[i]! <= "9") ||
          src[i] === "_" ||
          src[i] === "$")
      ) {
        i++;
      }
      tokens.push({ kind: "ident", value: src.slice(start, i), line });
      continue;
    }

    // Arrow =>
    if (ch === "=" && src[i + 1] === ">") {
      tokens.push({ kind: "punct", value: "=>", line });
      i += 2;
      continue;
    }

    // Single-character punctuation
    tokens.push({ kind: "punct", value: ch, line });
    i++;
  }

  tokens.push({ kind: "eof", value: "", line });
  return tokens;
}

/* ── Recursive-Descent AST Parser for `.d.ts` ── */

type TypeExpr =
  | { kind: "string-lit"; value: string; jsdoc: string }
  | { kind: "number-lit"; value: string; jsdoc: string }
  | { kind: "ref"; name: string; typeArgs: TypeExpr[]; jsdoc: string }
  | { kind: "union"; members: TypeExpr[] }
  | { kind: "intersection"; members: TypeExpr[] }
  | { kind: "object"; props: PropDecl[] }
  | { kind: "array"; element: TypeExpr }
  | { kind: "tuple"; elements: TypeExpr[] }
  | { kind: "paren"; inner: TypeExpr }
  | { kind: "other"; text: string; jsdoc: string };

interface PropDecl {
  name: string;
  optional: boolean;
  type: TypeExpr;
  jsdoc: string;
  line: number;
}

interface InterfaceDecl {
  name: string;
  props: PropDecl[];
  jsdoc: string;
  line: number;
  inHelperSection: boolean;
}

interface TypeAliasDecl {
  name: string;
  typeParams: string[];
  expr: TypeExpr;
  jsdoc: string;
  line: number;
  inHelperSection: boolean;
}

interface ParsedDts {
  interfaces: InterfaceDecl[];
  typeAliases: TypeAliasDecl[];
}

class DtsParser {
  private pos = 0;
  private inHelperSection = false;
  private lastJsdoc = "";

  constructor(private readonly tokens: Token[]) {}

  private peekRaw(): Token {
    return this.tokens[this.pos] ?? { kind: "eof", value: "", line: 0 };
  }

  /** Advance past comments, tracking section dividers and the most recent JSDoc. */
  private skipTrivia(): void {
    while (true) {
      const t = this.peekRaw();
      if (t.kind === "jsdoc") {
        this.lastJsdoc = t.value;
        this.pos++;
      } else if (t.kind === "block-comment") {
        if (/helper,\s*derived|not part of codec input/i.test(t.value)) {
          this.inHelperSection = true;
        } else if (/──/.test(t.value)) {
          this.inHelperSection = false;
        }
        this.pos++;
      } else {
        break;
      }
    }
  }

  private peek(): Token {
    this.skipTrivia();
    return this.peekRaw();
  }

  private consume(): Token {
    this.skipTrivia();
    const t = this.peekRaw();
    if (t.kind !== "eof") this.pos++;
    return t;
  }

  private takeJsdoc(): string {
    this.skipTrivia();
    const doc = this.lastJsdoc;
    this.lastJsdoc = "";
    return doc;
  }

  private matchPunct(val: string): boolean {
    const t = this.peek();
    if (t.kind === "punct" && t.value === val) {
      this.pos++;
      return true;
    }
    return false;
  }

  private matchIdent(val: string): boolean {
    const t = this.peek();
    if (t.kind === "ident" && t.value === val) {
      this.pos++;
      return true;
    }
    return false;
  }

  parse(): ParsedDts {
    const interfaces: InterfaceDecl[] = [];
    const typeAliases: TypeAliasDecl[] = [];

    while (this.peek().kind !== "eof") {
      const jsdoc = this.takeJsdoc();
      const inHelper = this.inHelperSection;
      const t = this.peek();

      if (t.kind === "ident" && t.value === "export") {
        this.consume();
      }

      const kw = this.peek();
      if (kw.kind === "ident" && kw.value === "interface") {
        this.consume();
        const decl = this.parseInterface(jsdoc, inHelper);
        if (decl) interfaces.push(decl);
      } else if (kw.kind === "ident" && kw.value === "type") {
        this.consume();
        const decl = this.parseTypeAlias(jsdoc, inHelper);
        if (decl) typeAliases.push(decl);
      } else if (kw.kind === "ident" && (kw.value === "declare" || kw.value === "import")) {
        this.skipStatement();
      } else {
        this.consume();
      }
    }

    return { interfaces, typeAliases };
  }

  private skipStatement(): void {
    let braceDepth = 0;
    while (this.peek().kind !== "eof") {
      const t = this.consume();
      if (t.kind === "punct" && t.value === "{") braceDepth++;
      else if (t.kind === "punct" && t.value === "}") {
        if (braceDepth > 0) braceDepth--;
        if (braceDepth === 0) {
          this.matchPunct(";");
          return;
        }
      } else if (t.kind === "punct" && t.value === ";" && braceDepth === 0) {
        return;
      }
    }
  }

  private parseTypeParams(): string[] {
    const params: string[] = [];
    if (!this.matchPunct("<")) return params;
    let depth = 1;
    let current = "";
    while (this.peek().kind !== "eof" && depth > 0) {
      const t = this.consume();
      if (t.kind === "punct" && t.value === "<") {
        depth++;
      } else if (t.kind === "punct" && t.value === ">") {
        depth--;
        if (depth === 0) {
          if (current) params.push(current);
          break;
        }
      } else if (t.kind === "punct" && t.value === "," && depth === 1) {
        if (current) params.push(current);
        current = "";
      } else if (depth === 1 && !current && t.kind === "ident") {
        current = t.value;
      }
    }
    return params;
  }

  private parseInterface(jsdoc: string, inHelperSection: boolean): InterfaceDecl | null {
    const nameTok = this.consume();
    if (nameTok.kind !== "ident") return null;
    this.parseTypeParams();

    // Optional `extends ...` clause
    if (this.matchIdent("extends")) {
      while (this.peek().kind !== "eof" && !(this.peek().kind === "punct" && this.peek().value === "{")) {
        this.consume();
      }
    }

    const props = this.parseObjectBody();
    return {
      name: nameTok.value,
      props,
      jsdoc,
      line: nameTok.line,
      inHelperSection,
    };
  }

  private parseObjectBody(): PropDecl[] {
    const props: PropDecl[] = [];
    if (!this.matchPunct("{")) return props;

    while (this.peek().kind !== "eof") {
      if (this.matchPunct("}")) break;
      const propJsdoc = this.takeJsdoc();
      if (this.matchPunct("}")) break;

      // Optional `readonly` modifier
      if (this.peek().kind === "ident" && this.peek().value === "readonly") {
        // Distinguish `readonly foo: T` from a property literally named `readonly`
        const saved = this.pos;
        this.consume();
        const after = this.peek();
        if (!(after.kind === "punct" && (after.value === ":" || after.value === "?"))) {
          // It was a modifier
        } else {
          this.pos = saved;
        }
      }

      // Index signature: `[key: string]: T`
      if (this.peek().kind === "punct" && this.peek().value === "[") {
        let bracketDepth = 0;
        while (this.peek().kind !== "eof") {
          const t = this.consume();
          if (t.kind === "punct" && t.value === "[") bracketDepth++;
          else if (t.kind === "punct" && t.value === "]") {
            bracketDepth--;
            if (bracketDepth === 0) break;
          }
        }
        if (this.matchPunct(":")) {
          this.parseTypeExpr();
        }
        this.matchPunct(";");
        this.matchPunct(",");
        continue;
      }

      const keyTok = this.consume();
      if (keyTok.kind !== "ident" && keyTok.kind !== "string") {
        this.matchPunct(";");
        continue;
      }

      const optional = this.matchPunct("?");
      if (!this.matchPunct(":")) {
        // Method signature or malformed; skip to `;` or `,` or `}`
        while (
          this.peek().kind !== "eof" &&
          !(this.peek().kind === "punct" && (this.peek().value === ";" || this.peek().value === "}"))
        ) {
          this.consume();
        }
        this.matchPunct(";");
        continue;
      }

      const type = this.parseTypeExpr();
      this.matchPunct(";");
      this.matchPunct(",");

      props.push({
        name: keyTok.value,
        optional,
        type,
        jsdoc: propJsdoc,
        line: keyTok.line,
      });
    }

    return props;
  }

  private parseTypeAlias(jsdoc: string, inHelperSection: boolean): TypeAliasDecl | null {
    const nameTok = this.consume();
    if (nameTok.kind !== "ident") return null;
    const typeParams = this.parseTypeParams();
    if (!this.matchPunct("=")) {
      this.skipStatement();
      return null;
    }
    const expr = this.parseTypeExpr();
    this.matchPunct(";");
    return {
      name: nameTok.value,
      typeParams,
      expr,
      jsdoc,
      line: nameTok.line,
      inHelperSection,
    };
  }

  private parseTypeExpr(): TypeExpr {
    return this.parseUnion();
  }

  private parseUnion(): TypeExpr {
    // Capture JSDoc placed BEFORE a leading `|` (e.g. `/** doc */ | "foo"`)
    let prePipeJsdoc = this.takeJsdoc();
    const hadLeadingPipe = this.matchPunct("|");
    const first = this.parseIntersection(prePipeJsdoc);
    const members: TypeExpr[] = [first];

    while (true) {
      const nextPrePipeJsdoc = this.takeJsdoc();
      if (!this.matchPunct("|")) {
        // Restore unused JSDoc for subsequent declaration/property
        if (nextPrePipeJsdoc) this.lastJsdoc = nextPrePipeJsdoc;
        break;
      }
      members.push(this.parseIntersection(nextPrePipeJsdoc));
    }

    if (members.length === 1 && !hadLeadingPipe) return members[0]!;
    return { kind: "union", members };
  }

  private parseIntersection(inheritedJsdoc = ""): TypeExpr {
    const first = this.parsePostfix(inheritedJsdoc);
    const members: TypeExpr[] = [first];
    while (this.matchPunct("&")) {
      members.push(this.parsePostfix(""));
    }
    if (members.length === 1) return members[0]!;
    return { kind: "intersection", members };
  }

  private parsePostfix(inheritedJsdoc = ""): TypeExpr {
    let expr = this.parsePrimary(inheritedJsdoc);
    while (true) {
      const t = this.peek();
      if (t.kind === "punct" && t.value === "[") {
        // Check for `[]` array postfix vs indexed access `T[K]`
        const saved = this.pos;
        this.consume();
        if (this.matchPunct("]")) {
          expr = { kind: "array", element: expr };
          continue;
        } else {
          // Indexed access `T[...]` — consume until matching `]`
          let depth = 1;
          while (this.peek().kind !== "eof" && depth > 0) {
            const x = this.consume();
            if (x.kind === "punct" && x.value === "[") depth++;
            else if (x.kind === "punct" && x.value === "]") depth--;
          }
          continue;
        }
      }
      break;
    }
    return expr;
  }

  private parsePrimary(inheritedJsdoc = ""): TypeExpr {
    const localJsdoc = this.takeJsdoc();
    const jsdoc = [inheritedJsdoc, localJsdoc].filter(Boolean).join("\n");
    const t = this.peek();

    // `readonly T`
    if (t.kind === "ident" && t.value === "readonly") {
      this.consume();
      return this.parsePostfix(jsdoc);
    }

    // String literal
    if (t.kind === "string") {
      this.consume();
      return { kind: "string-lit", value: t.value, jsdoc };
    }

    // Number literal
    if (t.kind === "number") {
      this.consume();
      return { kind: "number-lit", value: t.value, jsdoc };
    }

    // Object type literal `{ ... }`
    if (t.kind === "punct" && t.value === "{") {
      const props = this.parseObjectBody();
      return { kind: "object", props };
    }

    // Tuple type `[A, B, ...]`
    if (t.kind === "punct" && t.value === "[") {
      this.consume();
      const elements: TypeExpr[] = [];
      while (this.peek().kind !== "eof" && !(this.peek().kind === "punct" && this.peek().value === "]")) {
        elements.push(this.parseTypeExpr());
        if (!this.matchPunct(",")) break;
      }
      this.matchPunct("]");
      return { kind: "tuple", elements };
    }

    // Parenthesized type `(T)` OR function type `(a: T) => R`
    if (t.kind === "punct" && t.value === "(") {
      if (this.looksLikeFunctionType()) {
        return this.parseFunctionType(jsdoc);
      }
      this.consume(); // (
      const inner = this.parseTypeExpr();
      this.matchPunct(")");
      return { kind: "paren", inner };
    }

    // `typeof X` or `keyof X`
    if (t.kind === "ident" && (t.value === "typeof" || t.value === "keyof")) {
      const kw = this.consume().value;
      const next = this.consume();
      return { kind: "other", text: `${kw} ${next.value}`, jsdoc };
    }

    // Type reference `Foo` or `Foo<A, B>` or qualified `A.B`
    if (t.kind === "ident") {
      let name = this.consume().value;
      while (this.matchPunct(".")) {
        const part = this.consume();
        name += "." + part.value;
      }
      const typeArgs: TypeExpr[] = [];
      if (this.matchPunct("<")) {
        while (this.peek().kind !== "eof" && !(this.peek().kind === "punct" && this.peek().value === ">")) {
          typeArgs.push(this.parseTypeExpr());
          if (!this.matchPunct(",")) break;
        }
        this.matchPunct(">");
      }
      return { kind: "ref", name, typeArgs, jsdoc };
    }

    // Fallback
    this.consume();
    return { kind: "other", text: t.value, jsdoc };
  }

  private looksLikeFunctionType(): boolean {
    let i = this.pos;
    let depth = 0;
    while (i < this.tokens.length) {
      const tok = this.tokens[i]!;
      if (tok.kind === "punct" && tok.value === "(") depth++;
      else if (tok.kind === "punct" && tok.value === ")") {
        depth--;
        if (depth === 0) {
          // Skip comments after `)`
          let j = i + 1;
          while (
            j < this.tokens.length &&
            (this.tokens[j]!.kind === "jsdoc" || this.tokens[j]!.kind === "block-comment")
          ) {
            j++;
          }
          return this.tokens[j]?.kind === "punct" && this.tokens[j]?.value === "=>";
        }
      } else if (tok.kind === "eof") {
        return false;
      }
      i++;
    }
    return false;
  }

  private parseFunctionType(jsdoc: string): TypeExpr {
    let depth = 0;
    while (this.peek().kind !== "eof") {
      const t = this.consume();
      if (t.kind === "punct" && t.value === "(") depth++;
      else if (t.kind === "punct" && t.value === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    this.matchPunct("=>");
    this.parseTypeExpr();
    return { kind: "other", text: "function", jsdoc };
  }
}

export function parseDts(source: string): ParsedDts {
  return new DtsParser(tokenize(source)).parse();
}

/* ── AST Analysis Helpers ── */

function unwrapParen(expr: TypeExpr): TypeExpr {
  let cur = expr;
  while (cur.kind === "paren") cur = cur.inner;
  return cur;
}

function flattenUnion(expr: TypeExpr): TypeExpr[] {
  const e = unwrapParen(expr);
  if (e.kind === "union") {
    const out: TypeExpr[] = [];
    for (const m of e.members) out.push(...flattenUnion(m));
    return out;
  }
  return [e];
}

function hasAnnotation(jsdoc: string, tag: string): boolean {
  const re = new RegExp(`@${tag}\\b`);
  return re.test(jsdoc);
}

function isDerivedOnlyJsdoc(jsdoc: string): boolean {
  return (
    hasAnnotation(jsdoc, "derived-only") ||
    /not accepted as (?:codec |`?shc_encode`? )?input/i.test(jsdoc)
  );
}

/** True when a type expression is itself an open escape type (not a bare string literal). */
function isEscapeMember(expr: TypeExpr, codedGenericAliases: ReadonlySet<string>): boolean {
  const e = unwrapParen(expr);
  if (e.kind === "ref") {
    if (
      e.name === "CodeableConcept" ||
      e.name === "FhirCodeableConcept" ||
      e.name === "CodedInterval" ||
      e.name === "string" ||
      e.name.endsWith("Escape") ||
      codedGenericAliases.has(e.name)
    ) {
      return true;
    }
    return false;
  }
  if (e.kind === "intersection") {
    // `(string & {})`
    const hasString = e.members.some((m) => {
      const u = unwrapParen(m);
      return u.kind === "ref" && u.name === "string";
    });
    if (hasString) return true;
  }
  return false;
}

/** True when a union expression directly includes an escape member. */
function unionHasEscape(expr: TypeExpr, codedGenericAliases: ReadonlySet<string>): boolean {
  return flattenUnion(expr).some((m) => isEscapeMember(m, codedGenericAliases));
}

/** Extracts all FHIR CodeSystem URIs referenced in a type's JSDoc or its members' JSDoc. */
function extractCodeSystemUris(typeJsdoc: string, memberJsdocs: string[]): string[] {
  const uris = new Set<string>();
  const allText = [typeJsdoc, ...memberJsdocs];

  for (const text of allText) {
    // Explicit `@code <system>|<code>` or `@code <system>`
    for (const m of text.matchAll(/@code\s+([^\s`*]+)/g)) {
      const raw = m[1]!.split("|")[0]!.replace(/[),.;]+$/, "");
      if (/^(?:https?:\/\/|urn:)/.test(raw)) uris.add(raw);
    }
    // Canonical HL7/FHIR URIs mentioned in prose
    for (const m of text.matchAll(
      /https?:\/\/(?:hl7\.org\/fhir|terminology\.hl7\.org\/CodeSystem)\/[A-Za-z0-9/_-]+/g,
    )) {
      uris.add(m[0].replace(/[),.;`]+$/, ""));
    }
  }

  return [...uris];
}

/** Recursively checks whether any object literal inside `expr` declares a property named `propName`. */
function typeExprHasObjectProp(expr: TypeExpr, propName: string): boolean {
  switch (expr.kind) {
    case "object":
      return expr.props.some((p) => p.name === propName);
    case "union":
    case "intersection":
      return expr.members.some((m) => typeExprHasObjectProp(m, propName));
    case "paren":
      return typeExprHasObjectProp(expr.inner, propName);
    case "array":
      return typeExprHasObjectProp(expr.element, propName);
    case "tuple":
      return expr.elements.some((el) => typeExprHasObjectProp(el, propName));
    case "ref":
      return expr.typeArgs.some((a) => typeExprHasObjectProp(a, propName));
    default:
      return false;
  }
}

/** Collects all object-literal properties inside a TypeExpr along with owner label. */
function collectObjectProps(
  expr: TypeExpr,
  owner: string,
  out: Array<{ owner: string; prop: PropDecl }>,
): void {
  switch (expr.kind) {
    case "object":
      for (const prop of expr.props) {
        out.push({ owner, prop });
        collectObjectProps(prop.type, `${owner}.${prop.name}`, out);
      }
      break;
    case "union":
    case "intersection":
      for (const m of expr.members) collectObjectProps(m, owner, out);
      break;
    case "paren":
      collectObjectProps(expr.inner, owner, out);
      break;
    case "array":
      collectObjectProps(expr.element, owner, out);
      break;
    case "tuple":
      for (const el of expr.elements) collectObjectProps(el, owner, out);
      break;
    case "ref":
      for (const a of expr.typeArgs) collectObjectProps(a, owner, out);
      break;
  }
}

/**
 * Checks every occurrence of type name `target` inside `expr`.
 * Returns `{ found: boolean; allEscaped: boolean }` where `allEscaped` is true iff
 * every occurrence of `target` is inside a union that also carries an escape member
 * (or inside a generic wrapper like `Coded<target>`).
 */
function checkRefEscapeInExpr(
  expr: TypeExpr,
  target: string,
  codedGenericAliases: ReadonlySet<string>,
  escapedByParentUnion = false,
): { found: boolean; allEscaped: boolean } {
  const e = unwrapParen(expr);
  switch (e.kind) {
    case "ref": {
      let found = false;
      let allEscaped = true;
      if (e.name === target) {
        found = true;
        if (!escapedByParentUnion) allEscaped = false;
      }
      const childEscaped = codedGenericAliases.has(e.name);
      for (const arg of e.typeArgs) {
        const sub = checkRefEscapeInExpr(arg, target, codedGenericAliases, childEscaped);
        if (sub.found) {
          found = true;
          if (!sub.allEscaped) allEscaped = false;
        }
      }
      return { found, allEscaped };
    }
    case "union": {
      const hasEsc = unionHasEscape(e, codedGenericAliases) || escapedByParentUnion;
      let found = false;
      let allEscaped = true;
      for (const m of e.members) {
        const sub = checkRefEscapeInExpr(m, target, codedGenericAliases, hasEsc);
        if (sub.found) {
          found = true;
          if (!sub.allEscaped) allEscaped = false;
        }
      }
      return { found, allEscaped };
    }
    case "intersection": {
      let found = false;
      let allEscaped = true;
      for (const m of e.members) {
        const sub = checkRefEscapeInExpr(m, target, codedGenericAliases, escapedByParentUnion);
        if (sub.found) {
          found = true;
          if (!sub.allEscaped) allEscaped = false;
        }
      }
      return { found, allEscaped };
    }
    case "array":
      return checkRefEscapeInExpr(e.element, target, codedGenericAliases, false);
    case "tuple": {
      let found = false;
      let allEscaped = true;
      for (const el of e.elements) {
        const sub = checkRefEscapeInExpr(el, target, codedGenericAliases, false);
        if (sub.found) {
          found = true;
          if (!sub.allEscaped) allEscaped = false;
        }
      }
      return { found, allEscaped };
    }
    case "object": {
      let found = false;
      let allEscaped = true;
      for (const p of e.props) {
        const sub = checkRefEscapeInExpr(p.type, target, codedGenericAliases, false);
        if (sub.found) {
          found = true;
          if (!sub.allEscaped) allEscaped = false;
        }
      }
      return { found, allEscaped };
    }
    default:
      return { found: false, allEscaped: true };
  }
}

/* ── Main Single-File & Repo Linting API ── */

export interface EnumLintOptions {
  codecs?: string[];
}

export interface EnumLintResult {
  violations: string[];
  checkedCodecs: number;
  checkedEnums: number;
}

export function lintModelDtsSource(
  codecName: string,
  source: string,
  relPath = `codecs/${codecName}/model.d.ts`,
): { violations: string[]; checkedEnums: number } {
  const ast = parseDts(source);
  const violations: string[] = [];
  let checkedEnums = 0;

  const inputInterfaces = ast.interfaces.filter(
    (iface) => !iface.inHelperSection && !isDerivedOnlyJsdoc(iface.jsdoc),
  );
  const inputAliases = ast.typeAliases.filter(
    (alias) => !alias.inHelperSection && !isDerivedOnlyJsdoc(alias.jsdoc),
  );

  // ---------------------------------------------------------------------------
  // 1. Universal `shlink` declaration check
  // ---------------------------------------------------------------------------
  const hasShlink =
    inputInterfaces.some((iface) => iface.props.some((p) => p.name === "shlink")) ||
    inputAliases.some((alias) => typeExprHasObjectProp(alias.expr, "shlink"));

  if (!hasShlink) {
    violations.push(
      `${codecName} (${relPath}): missing required \`shlink\` declaration (every SHC2 codec MUST declare optional \`shlink?: ShlInput\`)`,
    );
  }

  // Identify generic escape-wrapper aliases such as `export type Coded<T extends string> = T | CodeableConcept;`
  const codedGenericAliases = new Set<string>();
  for (const alias of inputAliases) {
    if (alias.typeParams.length >= 1 && unionHasEscape(alias.expr, codedGenericAliases)) {
      codedGenericAliases.add(alias.name);
    }
  }

  // Identify interfaces that are ONLY used inside an escaped discriminated union
  // (e.g. `export type Interval = BuiltinInterval | CodedInterval;`)
  const parentEscapedInterfaces = new Set<string>();
  for (const alias of inputAliases) {
    const members = flattenUnion(alias.expr);
    if (members.length >= 2 && members.some((m) => isEscapeMember(m, codedGenericAliases))) {
      for (const m of members) {
        const u = unwrapParen(m);
        if (u.kind === "ref" && !isEscapeMember(u, codedGenericAliases)) {
          parentEscapedInterfaces.add(u.name);
        }
      }
    }
  }

  // Collect all input properties (from input interfaces and object literals in input type aliases)
  const allInputProps: Array<{ owner: string; prop: PropDecl }> = [];
  for (const iface of inputInterfaces) {
    for (const prop of iface.props) {
      allInputProps.push({ owner: iface.name, prop });
      collectObjectProps(prop.type, `${iface.name}.${prop.name}`, allInputProps);
    }
  }
  for (const alias of inputAliases) {
    collectObjectProps(alias.expr, alias.name, allInputProps);
  }

  // ---------------------------------------------------------------------------
  // 2 & 3. Enum completeness (Rule A) and escape-hatch (Rule B) checks
  // ---------------------------------------------------------------------------
  for (const alias of inputAliases) {
    const members = flattenUnion(alias.expr);
    const stringMembers = members.filter(
      (m): m is Extract<TypeExpr, { kind: "string-lit" }> => m.kind === "string-lit",
    );
    if (stringMembers.length < 2) continue;

    const nonStringMembers = members.filter((m) => m.kind !== "string-lit");
    const isPureStringUnion = nonStringMembers.length === 0;
    const hasInlineEscape =
      nonStringMembers.length > 0 &&
      nonStringMembers.every((m) => isEscapeMember(m, codedGenericAliases));

    // Only lint pure string-literal unions or string-literal unions with inline escapes
    if (!isPureStringUnion && !hasInlineEscape) continue;

    checkedEnums++;
    const literalSet = new Set(stringMembers.map((m) => m.value));
    const memberJsdocs = stringMembers.map((m) => m.jsdoc);
    const isProfileFixed = hasAnnotation(alias.jsdoc, "profile-fixed");
    const isWireOnly = hasAnnotation(alias.jsdoc, "wire-only");
    const isFhirRequiredTag = hasAnnotation(alias.jsdoc, "fhir-required");

    // --- Rule A: FHIR R4 `required` ValueSet completeness ---
    const uris = extractCodeSystemUris(alias.jsdoc, memberJsdocs);
    let matchedRequiredUri: string | null = null;
    let requiredMissing: string[] = [];

    for (const uri of uris) {
      let lookupUri = uri;
      if (
        uri === "http://hl7.org/fhir/event-status" &&
        (/immunization/i.test(alias.name) || /immunization-status|Immunization\.status/i.test(alias.jsdoc))
      ) {
        lookupUri = "http://hl7.org/fhir/immunization-status";
      }
      const requiredCodes = REQUIRED_FHIR_VALUESETS[lookupUri];
      if (requiredCodes) {
        matchedRequiredUri = lookupUri;
        requiredMissing = requiredCodes.filter((code) => !literalSet.has(code));
        break;
      }
    }

    if (matchedRequiredUri) {
      if (!isProfileFixed && requiredMissing.length > 0) {
        violations.push(
          `${codecName} (${relPath}): enum \`${alias.name}\` references FHIR R4 required ValueSet \`${matchedRequiredUri}\` but is missing required code(s): ${requiredMissing.map((c) => JSON.stringify(c)).join(", ")} (include all required codes or annotate \`@profile-fixed\` with rationale in MAPPING.md)`,
        );
      }
      // Whether complete or reported as truncated required ValueSet, do not also ask for a CodeableConcept escape.
      continue;
    }

    // --- Rule B: Escape-hatch check for non-required clinical enums ---
    if (hasInlineEscape) continue;
    if (isWireOnly || isProfileFixed || isFhirRequiredTag) continue;
    if (isPureUnitOrModeEnum(literalSet)) continue;

    // Check if wrapped by an escaped type alias (e.g., `export type X = BuiltinX | (string & {})`)
    const wrappedInEscapedAlias = inputAliases.some(
      (other) =>
        other.name !== alias.name &&
        checkRefEscapeInExpr(other.expr, alias.name, codedGenericAliases, false).found &&
        checkRefEscapeInExpr(other.expr, alias.name, codedGenericAliases, false).allEscaped,
    );

    let propRefCount = 0;
    for (const { owner, prop } of allInputProps) {
      const refCheck = checkRefEscapeInExpr(prop.type, alias.name, codedGenericAliases, false);
      if (!refCheck.found) continue;
      propRefCount++;
      if (!refCheck.allEscaped && !parentEscapedInterfaces.has(owner)) {
        violations.push(
          `${codecName} (${relPath}): property \`${owner}.${prop.name}\` uses closed clinical enum \`${alias.name}\` without an escape hatch (type as \`${alias.name} | CodeableConcept\`, include \`| CodeableConcept\` in \`${alias.name}\`, or annotate \`@wire-only\` / \`@profile-fixed\`)`,
        );
      }
    }

    if (propRefCount === 0 && !wrappedInEscapedAlias) {
      violations.push(
        `${codecName} (${relPath}): exported closed clinical enum \`${alias.name}\` has no escape hatch (include \`| CodeableConcept\`, wrap in \`${alias.name} | CodeableConcept\`, or annotate \`@wire-only\` / \`@profile-fixed\`)`,
      );
    }
  }

  return { violations, checkedEnums };
}

export function lintCodecEnums(repoRoot: string, opts?: EnumLintOptions): EnumLintResult {
  const codecsDir = join(repoRoot, "codecs");
  const codecNames =
    opts?.codecs ??
    (existsSync(codecsDir)
      ? readdirSync(codecsDir)
          .filter((name) => existsSync(join(codecsDir, name, "model.d.ts")))
          .sort()
      : []);

  const violations: string[] = [];
  let checkedCodecs = 0;
  let checkedEnums = 0;

  for (const name of codecNames) {
    const modelPath = join(codecsDir, name, "model.d.ts");
    if (!existsSync(modelPath)) {
      violations.push(`${name}: missing codecs/${name}/model.d.ts`);
      continue;
    }
    checkedCodecs++;
    const source = readFileSync(modelPath, "utf8");
    const relPath = relative(repoRoot, modelPath);
    const res = lintModelDtsSource(name, source, relPath);
    violations.push(...res.violations);
    checkedEnums += res.checkedEnums;
  }

  return { violations, checkedCodecs, checkedEnums };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const root = join(import.meta.dir, "..");
  const res = lintCodecEnums(root, args.length > 0 ? { codecs: args } : undefined);
  if (res.violations.length > 0) {
    console.error(
      `enum-lint FAILED (${res.violations.length} violation(s) across ${res.checkedCodecs} codec(s), ${res.checkedEnums} enum(s)):`,
    );
    for (const v of res.violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log(
    `enum-lint OK: ${res.checkedCodecs} codec(s), ${res.checkedEnums} enum(s) verified with 0 violations.`,
  );
}
